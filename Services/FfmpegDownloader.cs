using System.Diagnostics;
using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using OwPotgManager.Models;

namespace OwPotgManager.Services;

public sealed class FfmpegDownloader : IDisposable
{
    private const string RuntimeUrl = "https://github.com/EternalMaple/ow-companion/releases/download/ffmpeg-runtime/";
    private static readonly (string Label, string Url, bool Gzip)[] Sources =
    [
        ("OWCompanion", RuntimeUrl + "ffmpeg.exe.gz", true),
        ("Gyan.dev", "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip", false),
        ("BtbN", "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip", false)
    ];

    private static readonly TimeSpan ConnectTimeout = TimeSpan.FromSeconds(12);
    private static readonly TimeSpan ChecksumTimeout = TimeSpan.FromSeconds(8);

    private readonly object _gate = new();
    private readonly HttpClient _http;
    private readonly string _target;
    private readonly Func<string>? _customMirrorProvider;
    private FfmpegDownloadStatus _status = new();
    private CancellationTokenSource? _active;
    private Task _completion = Task.CompletedTask;
    private bool _disposed;

    public FfmpegDownloader(string? managedDirOverride = null, HttpMessageHandler? handler = null, Func<string>? customMirrorProvider = null)
    {
        _target = Path.GetFullPath(FfmpegService.GetManagedFfmpegPath(managedDirOverride));
        _customMirrorProvider = customMirrorProvider;
        _http = handler == null ? new HttpClient() : new HttpClient(handler);
        _http.Timeout = Timeout.InfiniteTimeSpan;
        _http.DefaultRequestHeaders.UserAgent.ParseAdd("OWCompanion");
    }

    public FfmpegDownloadStatus GetStatus()
    {
        lock (_gate) return _status;
    }

    public (FfmpegDownloadStatus Status, Task Completion) StartDownload(FfmpegResolution existing, bool force = false)
    {
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (_active != null) return (_status, _completion);
            if (existing.Available && !force)
            {
                _status = new() { State = "completed", ProgressPercent = 100, InstalledPath = existing.Path, Message = "FFmpeg 已可用。" };
                return (_status, Task.CompletedTask);
            }

            var cts = new CancellationTokenSource();
            _active = cts;
            _status = new() { State = "downloading", SourceLabel = Sources[0].Label, Message = "正在下载 FFmpeg。" };
            _completion = Task.Run(() => RunAsync(cts));
            return (_status, _completion);
        }
    }

    public FfmpegDownloadStatus CancelDownload()
    {
        lock (_gate)
        {
            _active?.Cancel();
            return _status;
        }
    }

    private async Task RunAsync(CancellationTokenSource cts)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(_target)!);
            var customMirror = _customMirrorProvider?.Invoke() ?? string.Empty;
            var errors = new List<string>();
            foreach (var (label, url, gzip) in Sources)
            {
                var candidates = GitHubMirror.BuildCandidates(url, customMirror);
                foreach (var candidate in candidates)
                {
                    cts.Token.ThrowIfCancellationRequested();
                    var sourceLabel = GitHubMirror.IsGitHubUrl(url) ? $"{label} · {candidate.Label}" : label;
                    lock (_gate) _status = new() { State = "downloading", SourceLabel = sourceLabel, Message = "正在下载 FFmpeg。" };
                    using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cts.Token);
                    timeout.CancelAfter(TimeSpan.FromMinutes(10));
                    var archive = _target + "." + Path.GetRandomFileName() + ".archive.tmp";
                    var executable = _target + "." + Path.GetRandomFileName() + ".tmp";
                    try
                    {
                        await DownloadArchiveAsync(candidate.Url, archive, timeout.Token);
                        var hashes = gzip ? await ReadChecksumsAsync(customMirror, timeout.Token) : null;
                        await VerifyHashAsync(archive, hashes?.GetValueOrDefault("ffmpeg.exe.gz"), timeout.Token);

                        lock (_gate) _status = _status with { State = "extracting", Message = "正在解压 FFmpeg。" };
                        await ExtractAsync(archive, executable, gzip, timeout.Token);
                        lock (_gate) _status = _status with { State = "verifying", Message = "正在校验 FFmpeg。" };
                        await VerifyHashAsync(executable, hashes?.GetValueOrDefault("ffmpeg.exe"), timeout.Token);
                        using (var input = File.OpenRead(executable))
                        {
                            if (input.ReadByte() != 'M' || input.ReadByte() != 'Z')
                                throw new InvalidDataException("FFmpeg 文件缺少 MZ 标记。");
                        }

                        lock (_gate)
                        {
                            timeout.Token.ThrowIfCancellationRequested();
                            File.Move(executable, _target, overwrite: true);
                            _status = _status with
                            {
                                State = "completed", ProgressPercent = 100, InstalledPath = _target, Message = "FFmpeg 已安装。"
                            };
                        }
                        return;
                    }
                    catch (Exception ex) when (!cts.IsCancellationRequested)
                    {
                        errors.Add($"{sourceLabel}：{ex.Message}");
                    }
                    finally
                    {
                        DeleteTemp(archive);
                        DeleteTemp(executable);
                    }
                }
            }
            cts.Token.ThrowIfCancellationRequested();
            throw new InvalidDataException(string.Join(" | ", errors.Take(4)));
        }
        catch (Exception) when (cts.IsCancellationRequested)
        {
            lock (_gate) _status = _status with { State = "cancelled", SpeedBytesPerSec = 0, Message = "已取消下载。" };
        }
        catch (Exception ex)
        {
            lock (_gate) _status = _status with { State = "failed", SpeedBytesPerSec = 0, Message = "FFmpeg 安装失败。", Error = ex.Message };
        }
        finally
        {
            lock (_gate)
            {
                _active = null;
                cts.Dispose();
            }
        }
    }

    private async Task DownloadArchiveAsync(string url, string archive, CancellationToken ct)
    {
        using var connectCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        connectCts.CancelAfter(ConnectTimeout);
        using var response = await _http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, connectCts.Token);
        response.EnsureSuccessStatusCode();
        var total = response.Content.Headers.ContentLength ?? 0;
        await using var input = await response.Content.ReadAsStreamAsync(ct);
        await using var output = new FileStream(archive, FileMode.CreateNew, FileAccess.Write, FileShare.None, 128 * 1024, true);
        var timer = Stopwatch.StartNew();
        var buffer = new byte[128 * 1024];
        long received = 0;
        int read;
        while ((read = await input.ReadAsync(buffer, ct)) > 0)
        {
            await output.WriteAsync(buffer.AsMemory(0, read), ct);
            received += read;
            lock (_gate) _status = _status with
            {
                DownloadedBytes = received,
                TotalBytes = total,
                ProgressPercent = total > 0 ? Math.Min(100, received * 100d / total) : 0,
                SpeedBytesPerSec = received / Math.Max(timer.Elapsed.TotalSeconds, 0.001)
            };
        }
        if (received == 0 || (total > 0 && received != total))
            throw new InvalidDataException("FFmpeg 下载文件不完整。");
        lock (_gate) _status = _status with { ProgressPercent = 100, SpeedBytesPerSec = 0 };
    }

    private async Task<Dictionary<string, string>> ReadChecksumsAsync(string customMirror, CancellationToken ct)
    {
        var hashes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var candidates = GitHubMirror.BuildCandidates(RuntimeUrl + "SHA256SUMS.txt", customMirror);
        foreach (var candidate in candidates)
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                using var probeCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                probeCts.CancelAfter(ChecksumTimeout);
                using var response = await _http.GetAsync(candidate.Url, probeCts.Token);
                if (response.StatusCode == HttpStatusCode.NotFound) continue;
                if (!response.IsSuccessStatusCode) continue;

                var text = await response.Content.ReadAsStringAsync(probeCts.Token);
                hashes.Clear();
                foreach (var line in text.Split('\n'))
                {
                    var parts = line.Trim().Split((char[]?)null, 2, StringSplitOptions.RemoveEmptyEntries);
                    if (parts.Length != 2) continue;
                    var name = parts[1].Trim().TrimStart('*');
                    if (!name.Equals("ffmpeg.exe.gz", StringComparison.OrdinalIgnoreCase) &&
                        !name.Equals("ffmpeg.exe", StringComparison.OrdinalIgnoreCase))
                        continue;
                    if (parts[0].Length != 64 || !parts[0].All(Uri.IsHexDigit))
                        throw new InvalidDataException("FFmpeg 的 SHA-256 摘要格式无效。");
                    hashes[name] = parts[0];
                }
                if (hashes.Count > 0)
                    return hashes;
            }
            catch (InvalidDataException)
            {
                throw;
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                // Try next mirror
            }
            catch (HttpRequestException)
            {
                // Try next mirror
            }
        }
        return hashes;
    }

    private static async Task ExtractAsync(string archive, string executable, bool gzip, CancellationToken ct)
    {
        await using var output = new FileStream(executable, FileMode.CreateNew, FileAccess.Write, FileShare.None, 128 * 1024, true);
        if (gzip)
        {
            await using var file = File.OpenRead(archive);
            await using var input = new GZipStream(file, CompressionMode.Decompress);
            await input.CopyToAsync(output, ct);
            return;
        }

        using var zip = ZipFile.OpenRead(archive);
        var entry = zip.Entries.FirstOrDefault(e => e.Name.Equals("ffmpeg.exe", StringComparison.OrdinalIgnoreCase))
            ?? throw new InvalidDataException("压缩包中缺少 ffmpeg.exe。");
        await using var entryStream = entry.Open();
        await entryStream.CopyToAsync(output, ct);
    }

    private static async Task VerifyHashAsync(string path, string? expected, CancellationToken ct)
    {
        if (expected == null) return;
        await using var input = File.OpenRead(path);
        var actual = Convert.ToHexString(await SHA256.HashDataAsync(input, ct));
        if (!actual.Equals(expected, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("FFmpeg 的 SHA-256 校验失败。");
    }

    private static void DeleteTemp(string path)
    {
        try { File.Delete(path); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    public void Dispose()
    {
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            _active?.Cancel();
            _http.Dispose();
        }
    }
}
