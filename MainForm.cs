using System.Collections.Specialized;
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
    private readonly UpdateCoordinator _updateCoordinator;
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

        _updateCoordinator = new UpdateCoordinator(_store, () => BeginInvoke((Action)Close));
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
            openPlayerWindow: OpenPlayerWindowOnUiThread,
            copyImageToClipboard: CopyImageToClipboardOnUiThread,
            updateCoordinator: _updateCoordinator);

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
        _updateCoordinator.Stop();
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
        var ct = _updateCts.Token;
        try
        {
            await Task.Delay(TimeSpan.FromSeconds(2), ct);
            await _updateCoordinator.CheckAsync(silent: true, ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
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
