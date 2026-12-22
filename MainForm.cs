using System.Collections.Specialized;
using System.Diagnostics;
using System.Globalization;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using OwPotgManager.Models;
using OwPotgManager.Services;

namespace OwPotgManager;

public sealed class MainForm : Form
{
    private readonly WebView2 _webView = new() { Dock = DockStyle.Fill };
    private readonly OverwatchConfigService _owConfig = new();
    private readonly MetadataStore _store = new();
    private readonly FfmpegService _ffmpeg = new();
    private readonly DashenCredentialStore _dashenStore = new();
    private readonly DashenStatsClient _dashenClient = new();
    private readonly LocalApiServer _server;
    private readonly CancellationTokenSource _updateCts = new();
    private bool _updateFlowRunning;
    private CoreWebView2Environment? _webViewEnv;
    private PlayerStatsWindow? _playerStatsWindow;

    public MainForm()
    {
        Text = "守望先锋小助手 - OW Companion";
        Width = 1280;
        Height = 840;
        MinimumSize = new Size(960, 640);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(15, 20, 30);

        Controls.Add(_webView);

        _server = new LocalApiServer(
            _owConfig,
            _store,
            _ffmpeg,
            PickFolderOnUiThread,
            PickFileOnUiThread,
            CopyFilesToClipboardOnUiThread,
            _dashenStore,
            _dashenClient,
            OpenDashenAuthOnUiThread,
            CheckForUpdateManuallyAsync,
            OpenPlayerWindowOnUiThread,
            CopyImageToClipboardOnUiThread);

        Load += OnFormLoad;
        FormClosing += OnFormClosing;
    }

    private async void OnFormLoad(object? sender, EventArgs e)
    {
        try
        {
            FfmpegService.CleanupClipboardTempDir();
            UpdateService.CleanupUpdatesDir();
            _server.Start();

            var userDataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "OwPotgManager",
                "WebView2");
            Directory.CreateDirectory(userDataDir);

            var env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
            _webViewEnv = env;
            await _webView.EnsureCoreWebView2Async(env);

            _webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
            _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
            _webView.CoreWebView2.Navigate(_server.BaseUrl);
            _ = CheckForUpdateAsync();
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                $"初始化界面失败，请确认系统已安装 Microsoft Edge WebView2 Runtime。\n\n详细信息：{ex.Message}",
                "启动失败",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            Close();
        }
    }

    private void OnFormClosing(object? sender, FormClosingEventArgs e)
    {
        _updateCts.Cancel();
        try
        {
            if (_playerStatsWindow is { IsDisposed: false })
                _playerStatsWindow.Close();
        }
        catch
        {
            // Ignore errors while tearing down child window
        }
        _ffmpeg.CancelAll();
        FfmpegService.CleanupClipboardTempDir();
        _server.Dispose();
        _dashenClient.Dispose();
        _updateCts.Dispose();
    }

    private async Task CheckForUpdateAsync()
    {
        UpdateInfo? update;
        try
        {
            await Task.Delay(TimeSpan.FromSeconds(2), _updateCts.Token);
            var service = new UpdateService();
            update = await service.CheckLatestAsync(_updateCts.Token);
            if (update == null || !IsHandleCreated || IsDisposed)
                return;
        }
        catch (OperationCanceledException)
        {
            return;
        }
        catch (Exception)
        {
            return;
        }

        await RunUpdateFlowAsync(update);
    }

    private async Task<UpdateCheckResult> CheckForUpdateManuallyAsync(CancellationToken ct)
    {
        using var service = new UpdateService();
        var currentVersion = service.GetCurrentVersion();
        var edition = service.Edition;

        if (Volatile.Read(ref _updateFlowRunning))
        {
            return new UpdateCheckResult
            {
                Ok = true,
                HasUpdate = true,
                CurrentVersion = currentVersion,
                Edition = edition,
                Message = "更新窗口已打开或正在下载更新。"
            };
        }

        try
        {
            using var linkedCts = CancellationTokenSource.CreateLinkedTokenSource(ct, _updateCts.Token);
            var update = await service.CheckLatestAsync(linkedCts.Token);
            if (update == null)
            {
                return new UpdateCheckResult
                {
                    Ok = true,
                    HasUpdate = false,
                    CurrentVersion = currentVersion,
                    Edition = edition,
                    LatestVersion = currentVersion,
                    Message = $"当前已是最新版本（v{currentVersion} · {edition}）"
                };
            }

            if (Volatile.Read(ref _updateFlowRunning))
            {
                return new UpdateCheckResult
                {
                    Ok = true,
                    HasUpdate = true,
                    CurrentVersion = update.CurrentVersion,
                    Edition = update.Edition,
                    LatestVersion = update.Version,
                    TagName = update.TagName,
                    Message = "更新窗口已打开或正在下载更新。"
                };
            }

            if (IsHandleCreated && !IsDisposed)
                BeginInvoke(() => _ = RunUpdateFlowAsync(update));

            return new UpdateCheckResult
            {
                Ok = true,
                HasUpdate = true,
                CurrentVersion = update.CurrentVersion,
                Edition = update.Edition,
                LatestVersion = update.Version,
                TagName = update.TagName,
                Message = $"发现新版本 {update.TagName}，已打开更新提示窗口。"
            };
        }
        catch (OperationCanceledException)
        {
            return new UpdateCheckResult
            {
                Ok = false,
                CurrentVersion = currentVersion,
                Edition = edition,
                Message = "已取消检查更新。"
            };
        }
        catch (Exception ex)
        {
            return new UpdateCheckResult
            {
                Ok = false,
                CurrentVersion = currentVersion,
                Edition = edition,
                Message = $"检查更新失败：{ex.Message}"
            };
        }
    }

    private async Task RunUpdateFlowAsync(UpdateInfo update)
    {
        if (Volatile.Read(ref _updateFlowRunning) || !IsHandleCreated || IsDisposed)
            return;

        Volatile.Write(ref _updateFlowRunning, true);
        try
        {
            using (var prompt = new UpdatePromptForm(update))
            {
                if (prompt.ShowDialog(this) != DialogResult.OK)
                    return;
            }

            using var downloadCts = CancellationTokenSource.CreateLinkedTokenSource(_updateCts.Token);
            using var progressDialog = new UpdatePromptForm(update, downloading: true, downloadCts: downloadCts);
            progressDialog.Show(this);
            var service = new UpdateService();
            var progress = new Progress<double>(value => progressDialog.SetProgress(value));
            string downloadedPath;
            try
            {
                downloadedPath = await service.DownloadAsync(update, progress, downloadCts.Token);
            }
            finally
            {
                progressDialog.CloseWithoutCancel();
            }
            var currentPath = Environment.ProcessPath;
            if (string.IsNullOrWhiteSpace(currentPath) || !File.Exists(currentPath))
                throw new InvalidOperationException("无法定位当前程序文件。");

            var startInfo = new ProcessStartInfo
            {
                FileName = downloadedPath,
                UseShellExecute = true,
                WorkingDirectory = Path.GetDirectoryName(downloadedPath)
            };
            startInfo.ArgumentList.Add("--apply-update");
            startInfo.ArgumentList.Add("--pid");
            startInfo.ArgumentList.Add(Environment.ProcessId.ToString(CultureInfo.InvariantCulture));
            startInfo.ArgumentList.Add("--source");
            startInfo.ArgumentList.Add(downloadedPath);
            startInfo.ArgumentList.Add("--target");
            startInfo.ArgumentList.Add(currentPath);
            startInfo.ArgumentList.Add("--launch-target");
            startInfo.ArgumentList.Add(currentPath);
            Process.Start(startInfo);
            Close();
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception ex)
        {
            if (!_updateCts.IsCancellationRequested && !IsDisposed)
                MessageBox.Show(this, $"更新失败：{ex.Message}", "更新失败", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        finally
        {
            Volatile.Write(ref _updateFlowRunning, false);
        }
    }

    private string? PickFolderOnUiThread(string? initialDir)
    {
        string? result = null;
        Invoke(() =>
        {
            using var dlg = new FolderBrowserDialog
            {
                Description = "选择文件夹",
                UseDescriptionForTitle = true,
                ShowNewFolderButton = true
            };
            if (!string.IsNullOrWhiteSpace(initialDir) && Directory.Exists(initialDir))
                dlg.InitialDirectory = initialDir;
            if (dlg.ShowDialog(this) == DialogResult.OK)
                result = dlg.SelectedPath;
        });
        return result;
    }

    private string? PickFileOnUiThread(string? initialPath)
    {
        string? result = null;
        Invoke(() =>
        {
            using var dlg = new OpenFileDialog
            {
                Title = "选择 ffmpeg.exe",
                Filter = "FFmpeg 可执行文件 (ffmpeg.exe)|ffmpeg.exe|可执行文件 (*.exe)|*.exe",
                CheckFileExists = true
            };
            if (!string.IsNullOrWhiteSpace(initialPath) && Directory.Exists(Path.GetDirectoryName(initialPath)))
                dlg.InitialDirectory = Path.GetDirectoryName(initialPath);
            if (dlg.ShowDialog(this) == DialogResult.OK)
                result = dlg.FileName;
        });
        return result;
    }

    private void CopyFilesToClipboardOnUiThread(string[] filePaths)
    {
        Invoke(() =>
        {
            var files = new StringCollection();
            files.AddRange(filePaths);
            Clipboard.SetFileDropList(files);
        });
    }

    private void CopyImageToClipboardOnUiThread(string imagePath)
    {
        Invoke(() =>
        {
            using var img = Image.FromFile(imagePath);
            using var bmp = new Bitmap(img);
            Clipboard.SetImage(bmp);
        });
    }

    private DashenCredential? OpenDashenAuthOnUiThread()
    {
        DashenCredential? result = null;
        Invoke(() =>
        {
            using var dlg = new DashenAuthForm();
            if (dlg.ShowDialog(this) == DialogResult.OK)
                result = dlg.CapturedCredential;
        });
        return result;
    }

    private void OpenPlayerWindowOnUiThread(DashenPlayerWindowRequest req)
    {
        if (IsDisposed || !IsHandleCreated) return;
        BeginInvoke(() =>
        {
            if (IsDisposed) return;
            if (_playerStatsWindow == null || _playerStatsWindow.IsDisposed)
                _playerStatsWindow = new PlayerStatsWindow(_server.BaseUrl, _webViewEnv);
            _playerStatsWindow.ShowOrUpdatePlayer(req);
        });
    }

}
