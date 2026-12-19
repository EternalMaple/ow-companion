using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using OwPotgManager.Models;

namespace OwPotgManager.Services;

public sealed record FfmpegResolution(bool Available, string Path, string Source);

public sealed partial class FfmpegService
{
    private sealed class ActiveJob
    {
        public ExportJobStatus Status { get; } = new();
        public Process? Process { get; set; }
        public CancellationTokenSource Cts { get; } = new();
    }

    private readonly ConcurrentDictionary<string, ActiveJob> _jobs = new();
    private readonly ConcurrentDictionary<string, AutoCutResult> _autoCutCache = new(StringComparer.OrdinalIgnoreCase);
    private readonly SemaphoreSlim _thumbGate = new(2, 2);
    private static readonly object _extractLock = new();
    private const string EmbeddedFfmpegResourceName = "OwPotgManager.Embedded.ffmpeg.exe.gz";

    [GeneratedRegex(@"Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)")]
    private static partial Regex DurationRegex();

    [GeneratedRegex(@"time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)")]
    private static partial Regex TimeRegex();

    [GeneratedRegex(@"lavfi\.scd\.score:\s*([0-9.]+),\s*lavfi\.scd\.time:\s*([0-9.]+)")]
    private static partial Regex ScdRegex();

    [GeneratedRegex(@"black_start:([0-9.]+)\s+black_end:([0-9.]+)")]
    private static partial Regex BlackDetectRegex();

    public static FfmpegResolution ResolveFfmpegPath(string? customPath)
    {
        var baseDir = AppContext.BaseDirectory;
        var bundledCandidates = new[]
        {
            Path.Combine(baseDir, "ffmpeg", "ffmpeg.exe"),
            Path.Combine(baseDir, "ffmpeg.exe")
        };

        foreach (var candidate in bundledCandidates)
        {
            if (File.Exists(candidate))
                return new FfmpegResolution(true, candidate, "bundled");
        }

        var extracted = EnsureEmbeddedFfmpegExtracted();
        if (!string.IsNullOrWhiteSpace(extracted))
            return new FfmpegResolution(true, extracted, "bundled");

        if (!string.IsNullOrWhiteSpace(customPath) && File.Exists(customPath))
            return new FfmpegResolution(true, Path.GetFullPath(customPath), "custom");

        var pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
        foreach (var dir in pathEnv.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            try
            {
                var candidate = Path.Combine(dir.Trim(), "ffmpeg.exe");
                if (File.Exists(candidate))
                    return new FfmpegResolution(true, candidate, "path");
            }
            catch
            {
                // Ignore invalid PATH entries
            }
        }

        return new FfmpegResolution(false, string.Empty, "none");
    }

    private static string? EnsureEmbeddedFfmpegExtracted()
    {
        var asm = Assembly.GetExecutingAssembly();
        using var resourceStream = asm.GetManifestResourceStream(EmbeddedFfmpegResourceName);
        if (resourceStream == null) return null;

        var targetDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "OwPotgManager",
            "bundled-ffmpeg");
        var targetExe = Path.Combine(targetDir, "ffmpeg.exe");

        lock (_extractLock)
        {
            if (File.Exists(targetExe) && new FileInfo(targetExe).Length > 0)
                return targetExe;

            Directory.CreateDirectory(targetDir);
            var tmp = targetExe + ".tmp";
            using (var gz = new GZipStream(resourceStream, CompressionMode.Decompress))
            using (var outFs = File.Create(tmp))
            {
                gz.CopyTo(outFs);
            }
            File.Move(tmp, targetExe, overwrite: true);
            return targetExe;
        }
    }

    public static string GetThumbCachePath(string thumbCacheDir, string videoFullPath, long sizeBytes, DateTime lastModifiedUtc)
    {
        var key = $"v2|{videoFullPath}|{sizeBytes}|{lastModifiedUtc.Ticks}";
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key)))[..16];
        return Path.Combine(thumbCacheDir, $"{hash}.jpg");
    }

    public async Task<bool> EnsureThumbnailAsync(string ffmpegPath, string videoPath, string thumbPath, CancellationToken ct)
    {
        if (File.Exists(thumbPath)) return true;
        if (string.IsNullOrWhiteSpace(ffmpegPath) || !File.Exists(ffmpegPath) || !File.Exists(videoPath))
            return false;

        await _thumbGate.WaitAsync(ct);
        try
        {
            if (File.Exists(thumbPath)) return true;
            var attempts = new (string SeekArgs, string Vf)[]
            {
                ("-ss 2.8 -t 1.8", "fps=10,thumbnail=n=18,scale=480:-1"),
                ("-ss 1.2 -t 1.6", "fps=8,thumbnail=n=12,scale=480:-1"),
                ("-ss 00:00:00", "scale=480:-1")
            };
            foreach (var (seekArgs, vf) in attempts)
            {
                if (await RunThumbFrameAsync(ffmpegPath, videoPath, thumbPath, seekArgs, vf, ct) && File.Exists(thumbPath))
                    return true;
            }
            return false;
        }
        finally
        {
            _thumbGate.Release();
        }
    }

    private static async Task<bool> RunThumbFrameAsync(string ffmpegPath, string videoPath, string thumbPath, string seekArgs, string vf, CancellationToken ct)
    {
        var tmp = thumbPath + ".tmp.jpg";
        var psi = new ProcessStartInfo
        {
            FileName = ffmpegPath,
            Arguments = $"-y {seekArgs} -i \"{videoPath}\" -frames:v 1 -vf \"{vf}\" -q:v 4 \"{tmp}\"",
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardError = true,
            RedirectStandardOutput = false
        };

        using var proc = Process.Start(psi);
        if (proc == null) return false;
        var stderrTask = proc.StandardError.ReadToEndAsync(ct);
        await Task.WhenAll(proc.WaitForExitAsync(ct), stderrTask);
        if (proc.ExitCode == 0 && File.Exists(tmp) && new FileInfo(tmp).Length > 0)
        {
            File.Move(tmp, thumbPath, overwrite: true);
            return true;
        }
        if (File.Exists(tmp)) File.Delete(tmp);
        return false;
    }

    private static bool HasTrim(ExportRequest req) =>
        (req.TrimStartSec.HasValue && req.TrimStartSec.Value > 0.05) ||
        (req.TrimEndSec.HasValue && req.TrimEndSec.Value > 0.05) ||
        (req.TrimOutroSec.HasValue && req.TrimOutroSec.Value > 0.05);

    private static async Task<double> ProbeDurationSecondsAsync(string ffmpegPath, string videoPath, CancellationToken ct)
    {
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = ffmpegPath,
                Arguments = $"-hide_banner -i \"{videoPath}\"",
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardError = true,
                RedirectStandardOutput = false,
                StandardErrorEncoding = Encoding.UTF8
            };
            using var proc = Process.Start(psi);
            if (proc == null) return 0;
            var stderrTask = proc.StandardError.ReadToEndAsync(ct);
            await Task.WhenAll(proc.WaitForExitAsync(ct), stderrTask);
            var m = DurationRegex().Match(stderrTask.Result);
            return m.Success ? ParseTimeSpanSeconds(m) : 0;
        }
        catch
        {
            return 0;
        }
    }

    public static string GetClipboardTempDir() =>
        Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "OwPotgManager",
            "clipboard-temp");

    public static int CleanupClipboardTempDir(string? customDir = null)
    {
        var targetDir = string.IsNullOrWhiteSpace(customDir) ? GetClipboardTempDir() : customDir;
        if (!Directory.Exists(targetDir)) return 0;

        var removed = 0;
        try
        {
            foreach (var file in Directory.EnumerateFiles(targetDir))
            {
                try
                {
                    File.Delete(file);
                    removed++;
                }
                catch
                {
                    // Skip locked or in-use temporary files silently
                }
            }
        }
        catch
        {
            // Ignore directory enumeration errors
        }
        return removed;
    }

    public ExportJobStatus StartExportJob(
        string sourceVideoPath,
        ExportRequest req,
        FfmpegResolution ffmpeg,
        Action<string>? onCompletedCopyToClipboard = null)
    {
        var job = new ActiveJob();
        var jobId = Guid.NewGuid().ToString("N")[..12];
        job.Status.JobId = jobId;
        job.Status.State = "running";
        job.Status.Message = "准备导出...";
        job.Status.SourceSizeBytes = File.Exists(sourceVideoPath) ? new FileInfo(sourceVideoPath).Length : 0;

        string outDir;
        if (req.OutputToClipboard)
        {
            outDir = GetClipboardTempDir();
            job.Status.IsTempClipboardFile = true;
        }
        else
        {
            outDir = string.IsNullOrWhiteSpace(req.OutputDir)
                ? Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory)
                : req.OutputDir;
        }
        Directory.CreateDirectory(outDir);

        var targetExt = string.Equals(req.Mode, "gif", StringComparison.OrdinalIgnoreCase) ? ".gif" : ".mp4";
        var outputPath = req.OutputToClipboard
            ? ResolveTempOutputPath(outDir, req.OutputName, req.Overwrite, targetExt)
            : ResolveOutputPath(outDir, req.OutputName, req.Overwrite, targetExt);
        job.Status.OutputPath = outputPath;

        var needsFfmpeg = !string.Equals(req.Mode, "copy", StringComparison.OrdinalIgnoreCase) || HasTrim(req);
        if (needsFfmpeg && !ffmpeg.Available)
        {
            job.Status.State = "failed";
            job.Status.Message = "未检测到 ffmpeg.exe，无法进行视频压制、裁剪或 GIF 导出。请取消裁剪并选择“仅改名无损复制”，或在设置中配置 ffmpeg.exe。";
            _jobs[jobId] = job;
            return CloneStatus(job.Status);
        }

        _jobs[jobId] = job;
        _ = Task.Run(() => ExecuteExportAsync(job, sourceVideoPath, outputPath, req, ffmpeg, onCompletedCopyToClipboard));
        return CloneStatus(job.Status);
    }

    public ExportJobStatus? GetJobStatus(string jobId) =>
        _jobs.TryGetValue(jobId, out var job) ? CloneStatus(job.Status) : null;

    public bool CancelJob(string jobId)
    {
        if (!_jobs.TryGetValue(jobId, out var job)) return false;
        job.Cts.Cancel();
        try
        {
            if (job.Process is { HasExited: false })
                job.Process.Kill(entireProcessTree: true);
        }
        catch
        {
            // Ignore process kill race
        }
        job.Status.State = "cancelled";
        job.Status.Message = "已取消导出。";
        return true;
    }

    public void CancelAll()
    {
        foreach (var id in _jobs.Keys)
            CancelJob(id);
    }

    public async Task<AutoCutResult> DetectAutoCutAsync(string ffmpegPath, string videoPath, CancellationToken ct)
    {
        var fi = new FileInfo(videoPath);
        var cacheKey = $"{fi.FullName}|{fi.Length}|{fi.LastWriteTimeUtc.Ticks}";
        if (_autoCutCache.TryGetValue(cacheKey, out var cached))
            return cached;

        var psi = new ProcessStartInfo
        {
            FileName = ffmpegPath,
            Arguments = $"-hide_banner -an -sn -dn -i \"{videoPath}\" -vf \"scale=320:-1:flags=fast_bilinear,blackdetect=d=0.04:pix_th=0.15,scdet=t=12\" -f null NUL",
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardError = true,
            RedirectStandardOutput = false,
            StandardErrorEncoding = Encoding.UTF8
        };

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("无法启动 ffmpeg 进程。");
        var stderrTask = proc.StandardError.ReadToEndAsync(ct);
        await Task.WhenAll(proc.WaitForExitAsync(ct), stderrTask);
        var stderr = stderrTask.Result;

        var dm = DurationRegex().Match(stderr);
        var duration = dm.Success ? ParseTimeSpanSeconds(dm) : await ProbeDurationSecondsAsync(ffmpegPath, videoPath, ct);
        var result = ParseAutoCutOutput(duration, stderr);
        if (proc.ExitCode == 0 && duration > 0)
            _autoCutCache[cacheKey] = result;
        return result;
    }

    public static AutoCutResult ParseAutoCutOutput(double durationSec, string stderr)
    {
        var scdPoints = new List<(double Score, double Time)>();
        foreach (Match m in ScdRegex().Matches(stderr))
        {
            if (double.TryParse(m.Groups[1].Value, CultureInfo.InvariantCulture, out var score) &&
                double.TryParse(m.Groups[2].Value, CultureInfo.InvariantCulture, out var time))
            {
                scdPoints.Add((score, time));
            }
        }

        var blackSpans = new List<(double Start, double End)>();
        foreach (Match m in BlackDetectRegex().Matches(stderr))
        {
            if (double.TryParse(m.Groups[1].Value, CultureInfo.InvariantCulture, out var bs) &&
                double.TryParse(m.Groups[2].Value, CultureInfo.InvariantCulture, out var be))
            {
                blackSpans.Add((bs, be));
            }
        }

        var introMatches = scdPoints.Where(p => p.Time >= 3.2 && p.Time <= 6.8).ToList();
        var detectedIntro = introMatches.Count > 0;
        var introEnd = detectedIntro
            ? introMatches.OrderByDescending(p => p.Score).First().Time
            : 5.2;

        var minOutroStart = Math.Max(10.0, introEnd + 5.0);
        var outroBlack = blackSpans.FirstOrDefault(b => b.Start > minOutroStart && (durationSec <= 0 || b.Start < durationSec - 1.5));
        var detectedOutro = outroBlack.Start > 0;
        var outroStart = detectedOutro
            ? outroBlack.Start
            : Math.Max(introEnd + 1.0, durationSec > 0 ? durationSec - 7.4 : 19.0);
        var outroLogoEnd = detectedOutro
            ? Math.Min(durationSec > 0 ? durationSec : outroBlack.End + 2.0, outroBlack.End + 2.0)
            : Math.Max(outroStart, durationSec > 0 ? durationSec - 4.5 : 22.0);

        var keepLogoTrim = durationSec > 0 ? Math.Max(0, durationSec - outroLogoEnd) : 4.5;
        var fullTrim = durationSec > 0 ? Math.Max(0, durationSec - outroStart) : 7.4;

        var msg = (detectedIntro, detectedOutro) switch
        {
            (true, true) => $"已精准识别：特写结束 {introEnd:F2}s，正文结束 {outroStart:F2}s",
            (true, false) => $"已识别特写结束 {introEnd:F2}s；片尾未检出黑帧，已沿用估算切点",
            (false, true) => $"已识别正文结束 {outroStart:F2}s；特写沿用默认 {introEnd:F2}s",
            _ => "未检出明显转场黑帧，已保持默认参考切点"
        };

        return new AutoCutResult
        {
            DurationSec = Math.Round(durationSec, 2),
            IntroEndSec = Math.Round(introEnd, 2),
            OutroStartSec = Math.Round(outroStart, 2),
            OutroLogoEndSec = Math.Round(outroLogoEnd, 2),
            OutroKeepLogoTrimSec = Math.Round(keepLogoTrim, 2),
            OutroFullTrimSec = Math.Round(fullTrim, 2),
            DetectedIntro = detectedIntro,
            DetectedOutro = detectedOutro,
            Message = msg
        };
    }

    private static async Task ExecuteExportAsync(
        ActiveJob job,
        string src,
        string dst,
        ExportRequest req,
        FfmpegResolution ffmpeg,
        Action<string>? onCompletedCopyToClipboard)
    {
        try
        {
            if (string.Equals(req.Mode, "copy", StringComparison.OrdinalIgnoreCase) && !HasTrim(req))
            {
                job.Status.Message = "正在快速复制重命名...";
                await using (var inStream = File.OpenRead(src))
                await using (var outStream = File.Create(dst))
                {
                    await inStream.CopyToAsync(outStream, job.Cts.Token);
                }
                FinalizeCompletedExport(job, dst, req, onCompletedCopyToClipboard, "导出完成！");
                return;
            }

            var effectiveStart = req.TrimStartSec is > 0.05 ? req.TrimStartSec : null;
            var effectiveEnd = req.TrimEndSec is > 0.05 ? req.TrimEndSec : null;
            double probedDuration = 0;

            var isTargetSizeMode = string.Equals(req.Mode, "target_size", StringComparison.OrdinalIgnoreCase);
            if ((req.TrimOutroSec is > 0.05 && !effectiveEnd.HasValue) || isTargetSizeMode || req.TargetSizeMb is > 0.5)
            {
                probedDuration = await ProbeDurationSecondsAsync(ffmpeg.Path, src, job.Cts.Token);
                if (probedDuration > 0 && req.TrimOutroSec is > 0.05 && !effectiveEnd.HasValue)
                {
                    var startVal = effectiveStart ?? 0;
                    if (probedDuration > startVal + req.TrimOutroSec.Value + 0.5)
                    {
                        effectiveEnd = probedDuration - req.TrimOutroSec.Value;
                    }
                    else if (probedDuration <= startVal + 1.0)
                    {
                        effectiveStart = null;
                        effectiveEnd = null;
                    }
                }
            }

            double? effectiveDurationSec = null;
            if (probedDuration > 0 || effectiveEnd.HasValue)
            {
                var startVal = effectiveStart ?? 0;
                var endVal = effectiveEnd ?? (probedDuration > 0 ? probedDuration : startVal + 15.0);
                effectiveDurationSec = Math.Max(0.5, endVal - startVal);
            }

            var args = BuildFfmpegArgs(src, dst, req, effectiveStart, effectiveEnd, effectiveDurationSec);
            var psi = new ProcessStartInfo
            {
                FileName = ffmpeg.Path,
                Arguments = args,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardError = true,
                RedirectStandardOutput = false,
                StandardErrorEncoding = Encoding.UTF8
            };

            using var proc = Process.Start(psi) ?? throw new InvalidOperationException("无法启动 ffmpeg 进程。");
            job.Process = proc;
            var isGif = string.Equals(req.Mode, "gif", StringComparison.OrdinalIgnoreCase);
            var isGifPalette = isGif && !string.Equals(req.GifQuality, "fast", StringComparison.OrdinalIgnoreCase);
            job.Status.Message = isGifPalette
                ? "正在快速采样调色板并生成 GIF..."
                : (isGif ? "正在极速生成 GIF 动图..." : (string.Equals(req.Mode, "copy", StringComparison.OrdinalIgnoreCase) ? "正在无损裁剪导出..." : "正在压制转码中..."));

            double totalSeconds = 0;
            if (probedDuration > 0)
            {
                var startS = effectiveStart ?? 0;
                var endS = effectiveEnd.HasValue ? Math.Min(effectiveEnd.Value, probedDuration) : probedDuration;
                totalSeconds = Math.Max(0.2, endS - startS);
                if (isGifPalette && job.Status.ProgressPercent < 12)
                    job.Status.ProgressPercent = 12;
            }
            var lastErrors = new Queue<string>(10);

            while (!proc.StandardError.EndOfStream)
            {
                if (job.Cts.IsCancellationRequested) break;
                var line = await proc.StandardError.ReadLineAsync(job.Cts.Token);
                if (line == null) break;

                if (lastErrors.Count >= 10) lastErrors.Dequeue();
                lastErrors.Enqueue(line);

                if (totalSeconds <= 0)
                {
                    var dm = DurationRegex().Match(line);
                    if (dm.Success)
                    {
                        var fullDur = ParseTimeSpanSeconds(dm);
                        var startS = effectiveStart ?? 0;
                        var endS = effectiveEnd.HasValue ? Math.Min(effectiveEnd.Value, fullDur) : fullDur;
                        totalSeconds = Math.Max(0.2, endS - startS);
                        if (isGifPalette && job.Status.ProgressPercent < 12)
                            job.Status.ProgressPercent = 12;
                    }
                }

                var tm = TimeRegex().Match(line);
                if (tm.Success && totalSeconds > 0)
                {
                    var cur = ParseTimeSpanSeconds(tm);
                    var ratio = Math.Clamp(cur / totalSeconds, 0, 1);
                    var pct = isGifPalette ? (15.0 + ratio * 84.5) : Math.Clamp(ratio * 100.0, 0, 99.5);
                    job.Status.ProgressPercent = Math.Round(pct, 1);
                }
            }

            await proc.WaitForExitAsync(job.Cts.Token);
            if (job.Cts.IsCancellationRequested)
            {
                TryDelete(dst);
                job.Status.State = "cancelled";
                job.Status.Message = "已取消导出。";
                return;
            }

            if (proc.ExitCode == 0 && File.Exists(dst))
            {
                FinalizeCompletedExport(job, dst, req, onCompletedCopyToClipboard, "压制导出完成！");
            }
            else
            {
                TryDelete(dst);
                job.Status.State = "failed";
                job.Status.Message = $"压制失败 (ExitCode {proc.ExitCode})：" + string.Join(" | ", lastErrors.TakeLast(3));
            }
        }
        catch (OperationCanceledException)
        {
            TryDelete(dst);
            job.Status.State = "cancelled";
            job.Status.Message = "已取消导出。";
        }
        catch (Exception ex)
        {
            TryDelete(dst);
            job.Status.State = "failed";
            job.Status.Message = $"导出异常：{ex.Message}";
        }
    }

    public static (int VideoKbps, int AudioKbps) ComputeTargetBitrate(double targetMb, double durationSec)
    {
        var safeDur = Math.Max(1.0, durationSec);
        var audioKbps = targetMb <= 12.0 ? 96 : 128;
        // Reserve 8% headroom for MP4 muxing overhead and ABR overshoot so file stays strictly under target.
        var totalKbps = (int)Math.Floor(targetMb * 8192.0 * 0.92 / safeDur);
        var videoKbps = Math.Max(250, totalKbps - audioKbps);
        return (videoKbps, audioKbps);
    }

    private static string BuildFfmpegArgs(
        string src,
        string dst,
        ExportRequest req,
        double? effectiveStart,
        double? effectiveEnd,
        double? effectiveDurationSec = null)
    {
        var trimBefore = new StringBuilder();
        var trimDuration = string.Empty;
        if (effectiveStart is > 0.05)
        {
            trimBefore.Append(CultureInfo.InvariantCulture, $"-ss {effectiveStart.Value:F2} ");
        }
        if (effectiveEnd is > 0.05)
        {
            var start = effectiveStart is > 0.05 ? effectiveStart.Value : 0;
            if (effectiveEnd.Value > start + 0.1)
            {
                trimDuration = string.Create(CultureInfo.InvariantCulture, $"-t {effectiveEnd.Value - start:F2} ");
            }
        }

        var isGif = string.Equals(req.Mode, "gif", StringComparison.OrdinalIgnoreCase);
        var inputSkip = isGif ? "-an -sn -dn " : string.Empty;

        var encodeArgs = req.Mode.ToLowerInvariant() switch
        {
            "copy" => "-c copy -movflags +faststart",
            "wechat" => BuildEncodedVideoArgs(req, "-preset fast -crf 26", "128k", "-r 30 ", "scale='min(1280,iw)':-2"),
            "bilibili" => BuildEncodedVideoArgs(req, "-preset medium -crf 20", "192k", "-r 60 ", "scale='min(1920,iw)':-2"),
            "gif" => BuildGifArgs(req),
            "target_size" => BuildTargetSizeArgs(req, effectiveDurationSec ?? 15.0),
            _ => BuildCustomArgs(req)
        };
        return $"-y {trimBefore}{inputSkip}-i \"{src}\" {trimDuration}{encodeArgs} \"{dst}\"";
    }

    public static bool HasVisualTransform(ExportRequest req) =>
        req.Vertical9x16 || req.BlurTopAuthor || req.BlurBottomBattleTag;

    public static string BuildVideoFilterArgs(ExportRequest req, string defaultScaleExpr, out bool usesFilterComplex)
    {
        if (!HasVisualTransform(req))
        {
            usesFilterComplex = false;
            return $"-vf \"{defaultScaleExpr}\"";
        }

        usesFilterComplex = true;
        var steps = new List<string>();
        var cur = "[0:v]";
        var idx = 0;

        // Apply HUD privacy blur on original 16:9 coordinates BEFORE any 9:16 vertical crop/overlay.
        var regions = new List<(string CropW, string CropH, string CropX, string CropY, string OverX, string OverY)>();
        if (req.BlurTopAuthor)
        {
            regions.Add((
                "trunc(iw*0.155/2)*2", "trunc(ih*0.028/2)*2",
                "trunc(iw*0.014/2)*2", "trunc(ih*0.062/2)*2",
                "trunc(W*0.014/2)*2", "trunc(H*0.062/2)*2"));
        }
        if (req.BlurBottomBattleTag)
        {
            regions.Add((
                "trunc(iw*0.145/2)*2", "trunc(ih*0.055/2)*2",
                "trunc(iw*0.092/2)*2", "trunc(ih*0.900/2)*2",
                "trunc(W*0.092/2)*2", "trunc(H*0.900/2)*2"));
        }

        foreach (var r in regions)
        {
            var baseTag = $"[bbase{idx}]";
            var srcTag = $"[bsrc{idx}]";
            var blurTag = $"[bblur{idx}]";
            var nextTag = $"[vafter{idx}]";
            steps.Add($"{cur}split=2{baseTag}{srcTag}");
            steps.Add($"{srcTag}crop={r.CropW}:{r.CropH}:{r.CropX}:{r.CropY},boxblur=luma_radius=8:chroma_radius=3{blurTag}");
            steps.Add($"{baseTag}{blurTag}overlay={r.OverX}:{r.OverY}{nextTag}");
            cur = nextTag;
            idx++;
        }

        if (req.Vertical9x16)
        {
            var isHd = string.Equals(req.Mode, "bilibili", StringComparison.OrdinalIgnoreCase)
                || req.CustomResolution == "1080";
            var (vw, vh) = isHd ? (1080, 1920) : (req.CustomResolution == "540" ? (540, 960) : (720, 1280));
            if (string.Equals(req.VerticalStyle, "center_crop", StringComparison.OrdinalIgnoreCase))
            {
                steps.Add($"{cur}crop=trunc(ih*9/16/2)*2:trunc(ih/2)*2:trunc((iw-ih*9/16)/2):0,scale={vw}:{vh},setsar=1[vout]");
            }
            else
            {
                steps.Add($"{cur}split=2[vbg][vfg]");
                steps.Add($"[vbg]scale={vw}:{vh}:force_original_aspect_ratio=increase,crop={vw}:{vh},boxblur=18:3,eq=brightness=-0.08[vbgb]");
                steps.Add($"[vfg]scale={vw}:-2[vfgb]");
                steps.Add("[vbgb][vfgb]overlay=(W-w)/2:(H-h)/2,setsar=1[vout]");
            }
        }
        else
        {
            steps.Add($"{cur}{defaultScaleExpr},setsar=1[vout]");
        }

        return $"-filter_complex \"{string.Join(';', steps)}\" -map \"[vout]\" -map 0:a?";
    }

    private static string BuildEncodedVideoArgs(
        ExportRequest req,
        string rateControlArgs,
        string audioBitrate,
        string fpsPart,
        string defaultScaleExpr)
    {
        var filterArg = BuildVideoFilterArgs(req, defaultScaleExpr, out _);
        return $"-c:v libx264 {rateControlArgs} {filterArg} {fpsPart}-pix_fmt yuv420p -c:a aac -b:a {audioBitrate} -movflags +faststart";
    }

    private static string BuildGifArgs(ExportRequest req) =>
        (req.GifQuality ?? "balanced").ToLowerInvariant() switch
        {
            "fast" => "-vf \"fps=10,scale='min(360,iw)':-1:flags=fast_bilinear\" -f gif",
            "hd" => "-filter_complex \"fps=10,scale='min(480,iw)':-1:flags=bilinear,split[s0][s1];[s0]fps=2,palettegen=max_colors=96:stats_mode=diff[p];[s1][p]paletteuse=dither=none:diff_mode=rectangle\"",
            _ => "-filter_complex \"fps=10,scale='min(360,iw)':-1:flags=fast_bilinear,split[s0][s1];[s0]fps=2,palettegen=max_colors=64:stats_mode=diff[p];[s1][p]paletteuse=dither=none:diff_mode=rectangle\""
        };

    private static string BuildScaleExpr(string? resolution) => resolution switch
    {
        "540" => "scale='min(960,iw)':-2",
        "720" => "scale='min(1280,iw)':-2",
        "1080" => "scale='min(1920,iw)':-2",
        _ => "scale='trunc(iw/2)*2':'trunc(ih/2)*2'"
    };

    private static string BuildFpsArg(string? fps) => fps is "30" or "60" ? $"-r {fps} " : string.Empty;

    private static string BuildTargetSizeArgs(ExportRequest req, double durationSec)
    {
        var targetMb = Math.Clamp(req.TargetSizeMb ?? 9.5, 1.0, 500.0);
        var (vKbps, aKbps) = ComputeTargetBitrate(targetMb, durationSec);
        var maxRate = (int)Math.Round(vKbps * 1.15);
        var bufSize = (int)Math.Round(vKbps * 1.5);
        var rateArgs = string.Create(
            CultureInfo.InvariantCulture,
            $"-preset fast -b:v {vKbps}k -maxrate {maxRate}k -bufsize {bufSize}k");
        return BuildEncodedVideoArgs(req, rateArgs, $"{aKbps}k", BuildFpsArg(req.CustomFps), BuildScaleExpr(req.CustomResolution));
    }

    private static string BuildCustomArgs(ExportRequest req)
    {
        var crf = Math.Clamp(req.CustomCrf, 14, 36);
        return BuildEncodedVideoArgs(req, $"-preset fast -crf {crf}", "160k", BuildFpsArg(req.CustomFps), BuildScaleExpr(req.CustomResolution));
    }

    public static string SanitizeFileName(string rawName, string extension = ".mp4")
    {
        var name = string.IsNullOrWhiteSpace(rawName) ? $"OW_Highlight_{DateTime.Now:yyyyMMdd_HHmmss}" : rawName.Trim();
        foreach (var c in Path.GetInvalidFileNameChars())
            name = name.Replace(c, '_');
        foreach (var knownExt in new[] { ".mp4", ".webm", ".gif" })
        {
            if (name.EndsWith(knownExt, StringComparison.OrdinalIgnoreCase))
            {
                name = name[..^knownExt.Length];
                break;
            }
        }
        return name + extension;
    }

    private static string ResolveOutputPath(string outDir, string rawName, bool overwrite, string extension)
    {
        var safeName = SanitizeFileName(rawName, extension);
        var path = Path.Combine(outDir, safeName);
        if (overwrite || !File.Exists(path)) return path;

        var stem = Path.GetFileNameWithoutExtension(safeName);
        var ext = Path.GetExtension(safeName);
        var idx = 1;
        while (File.Exists(path))
        {
            path = Path.Combine(outDir, $"{stem}({idx}){ext}");
            idx++;
        }
        return path;
    }

    private static double ParseTimeSpanSeconds(Match m)
    {
        var h = double.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
        var min = double.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture);
        var s = double.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture);
        return h * 3600 + min * 60 + s;
    }

    private static void TryDelete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { }
    }

    private static void FinalizeCompletedExport(
        ActiveJob job,
        string dst,
        ExportRequest req,
        Action<string>? onCompletedCopyToClipboard,
        string baseMessage)
    {
        job.Status.ProgressPercent = 100;
        job.Status.OutputSizeBytes = new FileInfo(dst).Length;
        job.Status.State = "completed";
        job.Status.Message = baseMessage;

        if (req.OutputToClipboard && File.Exists(dst) && onCompletedCopyToClipboard != null)
        {
            try
            {
                onCompletedCopyToClipboard(dst);
                job.Status.CopiedToClipboard = true;
                job.Status.Message = $"{baseMessage} 已自动复制到剪贴板（关闭软件后自动清理临时文件）";
            }
            catch (Exception ex)
            {
                job.Status.Message = $"{baseMessage} 自动复制到剪贴板失败（{ex.Message}），请手动点击复制按钮。";
            }
        }
    }

    private static string ResolveTempOutputPath(string outDir, string rawName, bool overwrite, string extension)
    {
        var path = ResolveOutputPath(outDir, rawName, overwrite, extension);
        if (File.Exists(path) && IsFileLocked(path))
        {
            var stem = Path.GetFileNameWithoutExtension(path);
            var ext = Path.GetExtension(path);
            var stamp = DateTime.Now.ToString("HHmmssfff", CultureInfo.InvariantCulture);
            path = ResolveOutputPath(outDir, $"{stem}_{stamp}", false, ext);
        }
        return path;
    }

    private static bool IsFileLocked(string path)
    {
        try
        {
            using var fs = File.Open(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
            return false;
        }
        catch (IOException)
        {
            return true;
        }
        catch (UnauthorizedAccessException)
        {
            return true;
        }
    }

    private static ExportJobStatus CloneStatus(ExportJobStatus s) => new()
    {
        JobId = s.JobId,
        State = s.State,
        ProgressPercent = s.ProgressPercent,
        Message = s.Message,
        OutputPath = s.OutputPath,
        SourceSizeBytes = s.SourceSizeBytes,
        OutputSizeBytes = s.OutputSizeBytes,
        CopiedToClipboard = s.CopiedToClipboard,
        IsTempClipboardFile = s.IsTempClipboardFile
    };
}
