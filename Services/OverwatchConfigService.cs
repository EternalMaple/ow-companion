using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using OwPotgManager.Models;

namespace OwPotgManager.Services;

public sealed partial class OverwatchConfigService
{
    private readonly object _migrationGate = new();
    private readonly object _iniGate = new();
    private readonly string _documentsPath;
    private readonly string _settingsIniPath;
    private readonly string _defaultVideoPath;

    public OverwatchConfigService(string? customDocumentsPath = null)
    {
        _documentsPath = customDocumentsPath ?? Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        _settingsIniPath = Path.Combine(_documentsPath, "Overwatch", "Settings", "Settings_v0.ini");
        _defaultVideoPath = Path.Combine(_documentsPath, "Overwatch", "videos", "overwatch");
    }

    public string SettingsIniPath => _settingsIniPath;
    public string DefaultVideoPath => _defaultVideoPath;

    public static IReadOnlyList<string> ReadBattleNetSavedAccounts(string? customConfigPath = null)
    {
        var path = customConfigPath ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            "Battle.net",
            "Battle.net.config");
        if (!File.Exists(path)) return Array.Empty<string>();

        try
        {
            // Read-only access with ReadWrite sharing so Battle.net client is never blocked or modified.
            using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            using var doc = JsonDocument.Parse(fs);
            if (doc.RootElement.TryGetProperty("Client", out var client) &&
                client.TryGetProperty("SavedAccountNames", out var saved) &&
                saved.ValueKind == JsonValueKind.String)
            {
                var raw = saved.GetString() ?? string.Empty;
                return raw.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList();
            }
        }
        catch
        {
            // Silently degrade when Battle.net config is unreadable or locked.
        }
        return Array.Empty<string>();
    }

    public static bool IsOverwatchRunning()
    {
        try
        {
            return Process.GetProcessesByName("Overwatch").Length > 0;
        }
        catch
        {
            return false;
        }
    }

    public string ReadIniVideoPath()
    {
        if (!File.Exists(_settingsIniPath)) return string.Empty;
        var lines = File.ReadAllLines(_settingsIniPath, Encoding.UTF8);
        var inMovieExport = false;
        foreach (var raw in lines)
        {
            var line = raw.Trim();
            if (line.StartsWith('[') && line.EndsWith(']'))
            {
                inMovieExport = string.Equals(line, "[MovieExport.1]", StringComparison.OrdinalIgnoreCase);
                continue;
            }
            if (!inMovieExport) continue;
            var m = VideoPathLineRegex().Match(line);
            if (m.Success)
            {
                return m.Groups[1].Value.Trim().Trim('"');
            }
        }
        return string.Empty;
    }

    public string GetActiveVideoPath(AppSettings settings)
    {
        if (!string.IsNullOrWhiteSpace(settings.CustomVideoDir))
            return settings.CustomVideoDir;
        var iniPathValue = ReadIniVideoPath();
        return !string.IsNullOrWhiteSpace(iniPathValue) ? iniPathValue : _defaultVideoPath;
    }

    public static bool IsOverwatchVideoFile(string fullPath, out Mp4HighlightInfo? mp4Info)
    {
        mp4Info = null;
        if (string.IsNullOrWhiteSpace(fullPath)) return false;

        var ext = Path.GetExtension(fullPath);
        if (!ext.Equals(".mp4", StringComparison.OrdinalIgnoreCase) &&
            !ext.Equals(".webm", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        if (ext.Equals(".mp4", StringComparison.OrdinalIgnoreCase))
        {
            mp4Info = OverwatchMp4MetadataParser.TryParse(fullPath);
            if (mp4Info != null) return true;
        }

        return HeroParser.MatchesDefaultOverwatchFileName(Path.GetFileName(fullPath));
    }

    public static IEnumerable<FileInfo> EnumerateVideoFiles(string directoryPath)
    {
        if (!Directory.Exists(directoryPath)) yield break;
        var dir = new DirectoryInfo(directoryPath);
        foreach (var fi in dir.EnumerateFiles("*.*", SearchOption.TopDirectoryOnly))
        {
            if (fi.Extension.Equals(".mp4", StringComparison.OrdinalIgnoreCase) ||
                fi.Extension.Equals(".webm", StringComparison.OrdinalIgnoreCase))
            {
                yield return fi;
            }
        }
    }

    public OverwatchStatus GetStatus(AppSettings settings, FfmpegResolution ffmpeg, bool scanVideos = true)
    {
        var iniPathValue = ReadIniVideoPath();
        var activePath = !string.IsNullOrWhiteSpace(settings.CustomVideoDir)
            ? settings.CustomVideoDir
            : (!string.IsNullOrWhiteSpace(iniPathValue) ? iniPathValue : _defaultVideoPath);

        var exists = Directory.Exists(activePath);
        var count = 0;
        long totalBytes = 0;
        if (exists && scanVideos)
        {
            try
            {
                foreach (var fi in EnumerateVideoFiles(activePath))
                {
                    if (!IsOverwatchVideoFile(fi.FullName, out _)) continue;
                    count++;
                    totalBytes += fi.Length;
                }
            }
            catch
            {
                // Ignore transient IO errors on status summary
            }
        }

        return new OverwatchStatus
        {
            DocumentsPath = _documentsPath,
            SettingsIniPath = _settingsIniPath,
            SettingsIniExists = File.Exists(_settingsIniPath),
            DefaultVideoPath = _defaultVideoPath,
            IniVideoPath = iniPathValue,
            ActiveVideoPath = activePath,
            VideoPathExists = exists,
            VideoCount = count,
            TotalSizeBytes = totalBytes,
            IsGameRunning = IsOverwatchRunning(),
            FfmpegAvailable = ffmpeg.Available,
            FfmpegPath = ffmpeg.Path,
            FfmpegSource = ffmpeg.Source
        };
    }

    private List<string> BackupAndReadIni(out string backupPath)
    {
        backupPath = string.Empty;
        if (!File.Exists(_settingsIniPath)) return new List<string>();

        backupPath = $"{_settingsIniPath}.bak.{DateTime.Now:yyyyMMdd_HHmmss}_{Path.GetRandomFileName()}";
        File.Copy(_settingsIniPath, backupPath);
        return File.ReadAllLines(backupPath, Encoding.UTF8).ToList();
    }

    private void SaveIniLines(IEnumerable<string> lines)
    {
        var tmp = _settingsIniPath + "." + Path.GetRandomFileName();
        try
        {
            File.WriteAllLines(tmp, lines, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
            File.Move(tmp, _settingsIniPath, overwrite: true);
        }
        finally
        {
            File.Delete(tmp);
        }
    }

    public string UpdateVideoPath(string newVideoPath)
    {
        lock (_iniGate)
            return WriteVideoPath(newVideoPath);
    }

    private string WriteVideoPath(string newVideoPath)
    {
        var normalized = Path.TrimEndingDirectorySeparator(Path.GetFullPath(newVideoPath));
        Directory.CreateDirectory(normalized);

        var iniDir = Path.GetDirectoryName(_settingsIniPath)!;
        Directory.CreateDirectory(iniDir);

        var lines = BackupAndReadIni(out var backupPath);

        var newLine = $"VideoPath = \"{normalized}\"";
        var sectionIndex = -1;
        var videoPathLineIndex = -1;

        for (var i = 0; i < lines.Count; i++)
        {
            var trimmed = lines[i].Trim();
            if (trimmed.StartsWith('[') && trimmed.EndsWith(']'))
            {
                if (sectionIndex >= 0) break;
                if (string.Equals(trimmed, "[MovieExport.1]", StringComparison.OrdinalIgnoreCase))
                {
                    sectionIndex = i;
                }
            }
            else if (sectionIndex >= 0 && VideoPathLineRegex().IsMatch(trimmed))
            {
                videoPathLineIndex = i;
                break;
            }
        }

        if (videoPathLineIndex >= 0)
        {
            lines[videoPathLineIndex] = newLine;
        }
        else if (sectionIndex >= 0)
        {
            lines.Insert(sectionIndex + 1, newLine);
        }
        else
        {
            if (lines.Count > 0 && !string.IsNullOrWhiteSpace(lines[^1]))
                lines.Add(string.Empty);
            lines.Add("[MovieExport.1]");
            lines.Add(newLine);
        }

        SaveIniLines(lines);
        return backupPath;
    }

    public MovieExportConfig ReadMovieExportConfig()
    {
        var cfg = new MovieExportConfig
        {
            IniPath = _settingsIniPath,
            IniExists = File.Exists(_settingsIniPath),
            IsGameRunning = IsOverwatchRunning()
        };
        if (!cfg.IniExists) return cfg;

        var inMovieExport = false;
        foreach (var raw in File.ReadAllLines(_settingsIniPath, Encoding.UTF8))
        {
            var line = raw.Trim();
            if (line.StartsWith('[') && line.EndsWith(']'))
            {
                inMovieExport = string.Equals(line, "[MovieExport.1]", StringComparison.OrdinalIgnoreCase);
                continue;
            }
            if (!inMovieExport || string.IsNullOrWhiteSpace(line) || line.StartsWith(';')) continue;
            var m = KeyValueLineRegex().Match(line);
            if (!m.Success) continue;

            var key = m.Groups[1].Value.Trim();
            var val = m.Groups[2].Value.Trim().Trim('"');
            switch (key.ToLowerInvariant())
            {
                case "videopath": cfg.VideoPath = val; break;
                case "height": cfg.Height = val; break;
                case "fps": cfg.Fps = val; break;
                case "quality": cfg.Quality = val; break;
                case "supersample": cfg.SuperSample = val; break;
                case "type": cfg.Type = val; break;
                case "usehardware": cfg.UseHardware = val; break;
            }
        }
        return cfg;
    }

    public SaveMovieExportResult SaveMovieExportConfig(MovieExportConfig req, bool forceWhileRunning = false)
    {
        lock (_iniGate)
            return WriteMovieExportConfig(req, forceWhileRunning);
    }

    private SaveMovieExportResult WriteMovieExportConfig(MovieExportConfig req, bool forceWhileRunning)
    {
        if (IsOverwatchRunning() && !forceWhileRunning)
        {
            return new SaveMovieExportResult
            {
                Success = false,
                Message = "检测到《守望先锋》正在运行，请先关闭游戏再修改导出画质设置，以免游戏退出时覆盖配置文件。",
                Config = ReadMovieExportConfig()
            };
        }

        var iniDir = Path.GetDirectoryName(_settingsIniPath)!;
        Directory.CreateDirectory(iniDir);

        var lines = BackupAndReadIni(out var backupPath);

        var updates = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (!string.IsNullOrWhiteSpace(req.Height)) updates["Height"] = req.Height.Trim();
        if (!string.IsNullOrWhiteSpace(req.Fps)) updates["FPS"] = req.Fps.Trim();
        if (!string.IsNullOrWhiteSpace(req.Quality)) updates["Quality"] = req.Quality.Trim();
        if (!string.IsNullOrWhiteSpace(req.SuperSample)) updates["SuperSample"] = req.SuperSample.Trim();
        if (!string.IsNullOrWhiteSpace(req.Type)) updates["Type"] = req.Type.Trim();
        if (!string.IsNullOrWhiteSpace(req.UseHardware)) updates["UseHardware"] = req.UseHardware.Trim();

        var sectionStart = -1;
        var sectionEnd = lines.Count;
        for (var i = 0; i < lines.Count; i++)
        {
            var trimmed = lines[i].Trim();
            if (trimmed.StartsWith('[') && trimmed.EndsWith(']'))
            {
                if (sectionStart >= 0)
                {
                    sectionEnd = i;
                    break;
                }
                if (string.Equals(trimmed, "[MovieExport.1]", StringComparison.OrdinalIgnoreCase))
                    sectionStart = i;
            }
        }

        if (sectionStart < 0)
        {
            if (lines.Count > 0 && !string.IsNullOrWhiteSpace(lines[^1]))
                lines.Add(string.Empty);
            lines.Add("[MovieExport.1]");
            foreach (var kv in updates)
                lines.Add($"{kv.Key} = \"{kv.Value}\"");
        }
        else
        {
            var handled = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for (var i = sectionStart + 1; i < sectionEnd; i++)
            {
                var m = KeyValueLineRegex().Match(lines[i].Trim());
                if (!m.Success) continue;
                var key = m.Groups[1].Value.Trim();
                if (updates.TryGetValue(key, out var newVal))
                {
                    var canonicalKey = updates.Keys.First(k => string.Equals(k, key, StringComparison.OrdinalIgnoreCase));
                    lines[i] = $"{canonicalKey} = \"{newVal}\"";
                    handled.Add(canonicalKey);
                }
            }

            var insertAt = sectionEnd;
            while (insertAt > sectionStart + 1 && string.IsNullOrWhiteSpace(lines[insertAt - 1]))
                insertAt--;

            foreach (var kv in updates)
            {
                if (handled.Contains(kv.Key)) continue;
                lines.Insert(insertAt++, $"{kv.Key} = \"{kv.Value}\"");
            }
        }

        SaveIniLines(lines);

        return new SaveMovieExportResult
        {
            Success = true,
            Message = "已写入 [MovieExport.1] 游戏导出画质设置并自动备份原配置。",
            BackupIniPath = backupPath,
            Config = ReadMovieExportConfig()
        };
    }

    public MigrateResult MigrateVideos(AppSettings settings, MigrateRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.TargetDir) || !Path.IsPathFullyQualified(req.TargetDir))
            return new MigrateResult { Message = "请选择有效的目标目录（完整路径）。" };

        if (!Monitor.TryEnter(_migrationGate))
            return new MigrateResult { Message = "已有迁移任务正在进行，请等待完成。" };

        try
        {
            if (!req.ForceWhileRunning && IsOverwatchRunning())
                return new MigrateResult { Message = "检测到《守望先锋》正在运行，请先关闭游戏再迁移。" };

            var sourceDir = Path.TrimEndingDirectorySeparator(Path.GetFullPath(GetActiveVideoPath(settings)));
            var targetDir = Path.TrimEndingDirectorySeparator(Path.GetFullPath(req.TargetDir));
            return MigrateDirectory(sourceDir, targetDir, req);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            return new MigrateResult { Message = $"迁移中止，原视频已保留。{ex.Message}" };
        }
        finally
        {
            Monitor.Exit(_migrationGate);
        }
    }

    private MigrateResult MigrateDirectory(string sourceDir, string targetDir, MigrateRequest req)
    {
        Directory.CreateDirectory(targetDir);
        var result = new MigrateResult { SourceDir = sourceDir, TargetDir = targetDir };
        var videos = new List<(string Source, string Target)>();

        if (!string.Equals(sourceDir, targetDir, StringComparison.OrdinalIgnoreCase))
        {
            foreach (var file in EnumerateVideoFiles(sourceDir))
            {
                if (!IsOverwatchVideoFile(file.FullName, out _))
                {
                    result.SkippedCount++;
                    continue;
                }

                var target = Path.Combine(targetDir, file.Name);
                if (File.Exists(target))
                {
                    VerifyVideo(file.FullName, target);
                    result.SkippedCount++;
                }
                else
                {
                    CopyVerifiedVideo(file.FullName, target);
                    result.CopiedCount++;
                }
                videos.Add((file.FullName, target));
            }
        }

        // 复制期间可能启动游戏。确认配置写入成功后才允许清理源目录。
        if (!req.ForceWhileRunning && IsOverwatchRunning())
            throw new IOException("游戏已启动，请关闭后重新迁移。");
        result.BackupIniPath = UpdateVideoPath(targetDir);
        if (!string.Equals(ReadIniVideoPath(), targetDir, StringComparison.OrdinalIgnoreCase))
            throw new IOException("游戏配置中的视频路径校验失败。");

        if (req.DeleteSource)
        {
            foreach (var (source, target) in videos)
            {
                try
                {
                    VerifyVideo(source, target, deleteSource: true);
                    result.DeletedCount++;
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                {
                    // 配置已切换。文件被占用或变动时保留原件，继续处理其余视频。
                }
            }
        }

        result.Success = true;
        result.Message = $"迁移完成：复制 {result.CopiedCount} 个，跳过 {result.SkippedCount} 个，清理原文件 {result.DeletedCount} 个，已更新游戏配置。";
        if (req.DeleteSource && result.DeletedCount < videos.Count)
            result.Message += $"有 {videos.Count - result.DeletedCount} 个原文件未清理，请检查源目录 {sourceDir}。";
        return result;
    }

    private static void CopyVerifiedVideo(string source, string target)
    {
        // 中断只留下临时文件，重试时不会把未写完的视频当作已有成品。
        var temp = Path.Combine(Path.GetDirectoryName(target)!, Path.GetRandomFileName() + ".tmp");
        using var input = File.OpenRead(source);
        var output = File.Open(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        try
        {
            using (output)
            {
                input.CopyTo(output);
                output.Flush(flushToDisk: true);
            }
            File.SetLastWriteTimeUtc(temp, File.GetLastWriteTimeUtc(source));
            VerifyVideo(source, temp);
            File.Move(temp, target);
        }
        finally
        {
            File.Delete(temp);
        }
    }

    private static void VerifyVideo(string source, string target, bool deleteSource = false)
    {
        if ((File.GetAttributes(target) & FileAttributes.ReparsePoint) != 0)
            throw new IOException($"目标文件是链接，请更换目录：{Path.GetFileName(target)}");

        // 锁定目标，避免校验后文件被替换，或目录别名指向同一文件时误删。
        using var targetFile = File.OpenRead(target);
        using var sourceFile = File.Open(source, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
        if (sourceFile.Length != targetFile.Length ||
            !SHA256.HashData(sourceFile).AsSpan().SequenceEqual(SHA256.HashData(targetFile)))
        {
            throw new IOException($"文件内容不一致：{Path.GetFileName(source)}。请检查目标目录的同名文件或更换目录后重试。");
        }

        if (deleteSource)
            File.Delete(source);
    }

    [GeneratedRegex(@"^VideoPath\s*=\s*(.+)$", RegexOptions.IgnoreCase)]
    private static partial Regex VideoPathLineRegex();

    [GeneratedRegex(@"^([A-Za-z0-9_]+)\s*=\s*(.*)$")]
    private static partial Regex KeyValueLineRegex();
}
