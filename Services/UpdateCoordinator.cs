using System.Diagnostics;
using System.Globalization;
using OwPotgManager.Models;

namespace OwPotgManager.Services;

public sealed class UpdateCoordinator
{
    private readonly object _gate = new();
    private readonly MetadataStore _store;
    private readonly Action? _onRequestAppClose;
    private UpdateStateResponse _state;
    private UpdateInfo? _release;
    private string? _verifiedPath;
    private Task<UpdateCheckResult>? _check;
    private CancellationTokenSource? _download;
    private bool _installStarted;
    private bool _stopped;

    public UpdateCoordinator(MetadataStore store, Action? onRequestAppClose = null)
    {
        _store = store;
        _onRequestAppClose = onRequestAppClose;
        using var service = new UpdateService();
        _state = new()
        {
            CurrentVersion = service.GetCurrentVersion(),
            Edition = service.Edition,
            IgnoredVersion = store.GetSettings().IgnoredUpdateVersion
        };
    }

    public UpdateStateResponse GetState()
    {
        lock (_gate) return _state;
    }

    public Task<UpdateCheckResult> CheckAsync(bool silent, CancellationToken ct)
    {
        lock (_gate)
        {
            if (_check != null) return _check;
            if (_stopped || _download != null || _installStarted || _state.Status == "ready")
                return Task.FromResult(CreateResult());

            _release = null;
            _verifiedPath = null;
            _state = ResetState("checking", "正在检查更新。");
            _check = Task.Run(() => CheckCoreAsync(silent, ct));
            return _check;
        }
    }

    private async Task<UpdateCheckResult> CheckCoreAsync(bool silent, CancellationToken ct)
    {
        UpdateInfo? release = null;
        Exception? error = null;
        try
        {
            var mirror = _store.GetSettings().GitHubMirrorUrl;
            using var service = new UpdateService(customMirror: mirror);
            release = await service.CheckLatestAsync(ct);
        }
        catch (Exception ex)
        {
            error = ex;
        }

        lock (_gate)
        {
            _check = null;
            if (error != null)
            {
                var cancelled = ct.IsCancellationRequested;
                var message = cancelled ? "已取消检查更新。" : "检查更新失败。";
                _state = ResetState(cancelled ? "idle" : "error", silent ? string.Empty : message) with { Error = error.Message };
                return CreateResult(ok: false);
            }

            _release = release;
            _state = release == null
                ? ResetState("up_to_date", $"当前已是最新版本（v{_state.CurrentVersion} · {_state.Edition}）") with
                  { LatestVersion = _state.CurrentVersion }
                : ResetState("available", $"发现新版本 {release.TagName}。") with
                  {
                      LatestVersion = release.Version, TagName = release.TagName, ReleaseNotes = release.Body,
                      AssetName = release.AssetName, AssetSize = release.AssetSize,
                      IsIgnored = MatchesIgnoredVersion(_state.IgnoredVersion, release.Version)
                  };
            return CreateResult();
        }
    }

    public UpdateStateResponse StartDownload()
    {
        lock (_gate)
        {
            if (_stopped || _release == null || _download != null || _state.Status == "ready")
                return _state;

            var cts = new CancellationTokenSource();
            var release = _release;
            _download = cts;
            _state = _state with
            {
                Status = "downloading", Error = string.Empty, Message = "正在下载更新。",
                ProgressPercent = 0, DownloadedBytes = 0, TotalBytes = release.AssetSize, SpeedBytesPerSec = 0
            };
            _ = Task.Run(() => DownloadAsync(release, cts));
            return _state;
        }
    }

    private async Task DownloadAsync(UpdateInfo release, CancellationTokenSource cts)
    {
        try
        {
            var mirror = _store.GetSettings().GitHubMirrorUrl;
            using var service = new UpdateService(customMirror: mirror);
            var path = await service.DownloadAsync(release, new DownloadProgress(this), cts.Token);
            lock (_gate)
            {
                _verifiedPath = path;
                _state = _state with { Status = "ready", ProgressPercent = 100, SpeedBytesPerSec = 0, Message = "更新已就绪。" };
            }
        }
        catch (OperationCanceledException) when (cts.IsCancellationRequested)
        {
            lock (_gate) _state = _state with
            {
                Status = "available", ProgressPercent = 0, DownloadedBytes = 0, SpeedBytesPerSec = 0, Message = "已取消下载。"
            };
        }
        catch (Exception ex)
        {
            lock (_gate) _state = _state with { Status = "error", SpeedBytesPerSec = 0, Message = "更新下载失败。", Error = ex.Message };
        }
        finally
        {
            lock (_gate)
            {
                _download = null;
                cts.Dispose();
            }
        }
    }

    private sealed class DownloadProgress(UpdateCoordinator owner) : IProgress<UpdateDownloadProgress>
    {
        public void Report(UpdateDownloadProgress value)
        {
            lock (owner._gate) owner._state = owner._state with
            {
                Status = value.IsVerifying ? "verifying" : "downloading",
                SourceLabel = string.IsNullOrEmpty(value.SourceLabel) ? owner._state.SourceLabel : value.SourceLabel,
                Message = value.IsVerifying ? "正在校验更新。" : "正在下载更新。",
                ProgressPercent = value.Percent, DownloadedBytes = value.DownloadedBytes,
                TotalBytes = value.TotalBytes, SpeedBytesPerSec = value.SpeedBytesPerSec
            };
        }
    }

    public UpdateStateResponse CancelDownload()
    {
        lock (_gate)
        {
            _download?.Cancel();
            return _state;
        }
    }

    public void Stop()
    {
        lock (_gate)
        {
            _stopped = true;
            _download?.Cancel();
        }
    }

    public async Task<bool> InstallAndRestart(Func<Task>? beforeClose = null)
    {
        lock (_gate)
        {
            if (_stopped || _installStarted || _state.Status != "ready" || _onRequestAppClose == null)
                return false;

            try
            {
                var currentPath = Environment.ProcessPath;
                if (!File.Exists(currentPath) || !File.Exists(_verifiedPath))
                    throw new FileNotFoundException("程序或已下载的更新文件不存在。");

                var start = new ProcessStartInfo
                {
                    FileName = _verifiedPath!,
                    UseShellExecute = true,
                    WorkingDirectory = Path.GetDirectoryName(_verifiedPath)!
                };
                start.ArgumentList.Add("--apply-update");
                start.ArgumentList.Add("--pid");
                start.ArgumentList.Add(Environment.ProcessId.ToString(CultureInfo.InvariantCulture));
                start.ArgumentList.Add("--source");
                start.ArgumentList.Add(_verifiedPath!);
                start.ArgumentList.Add("--target");
                start.ArgumentList.Add(currentPath!);
                start.ArgumentList.Add("--launch-target");
                start.ArgumentList.Add(currentPath!);
                using var updater = Process.Start(start) ?? throw new InvalidOperationException("无法启动更新程序。");
                _installStarted = true;
            }
            catch (Exception ex)
            {
                _state = _state with { Status = "error", Message = "无法安装更新。", Error = ex.Message };
                return false;
            }
        }

        try
        {
            // 先发送安装接口的响应，再关闭本地 HTTP 服务。
            if (beforeClose != null) await beforeClose();
        }
        finally
        {
            _onRequestAppClose();
        }
        return true;
    }

    public UpdateStateResponse IgnoreVersion(string version)
    {
        lock (_gate)
        {
            version = version.Trim();
            _store.UpdateSettings(settings => settings.IgnoredUpdateVersion = version);
            _state = _state with
            {
                IgnoredVersion = version,
                IsIgnored = _release != null && MatchesIgnoredVersion(version, _release.Version)
            };
            return _state;
        }
    }

    private static bool MatchesIgnoredVersion(string ignored, string version) =>
        string.Equals(ignored.TrimStart('v', 'V'), version, StringComparison.OrdinalIgnoreCase);

    private UpdateStateResponse ResetState(string status, string message) => new()
    {
        Status = status,
        Message = message,
        CurrentVersion = _state.CurrentVersion,
        Edition = _state.Edition,
        IgnoredVersion = _state.IgnoredVersion
    };

    private UpdateCheckResult CreateResult(bool ok = true) => new()
    {
        Ok = ok,
        HasUpdate = _release != null,
        CurrentVersion = _state.CurrentVersion,
        Edition = _state.Edition,
        LatestVersion = _state.LatestVersion,
        TagName = _state.TagName,
        ReleaseNotes = _state.ReleaseNotes,
        AssetName = _state.AssetName,
        AssetSize = _state.AssetSize,
        Message = _state.Message,
        State = _state
    };
}
