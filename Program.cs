using System.Net.Http.Json;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using OwPotgManager.Models;
using OwPotgManager.Services;

namespace OwPotgManager;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Contains("--apply-update", StringComparer.OrdinalIgnoreCase))
        {
            return ApplyUpdate(args);
        }

        if (args.Contains("--smoke-test", StringComparer.OrdinalIgnoreCase))
        {
            return RunSmokeTest();
        }

        var inspectIdx = Array.FindIndex(args, a => string.Equals(a, "--inspect-mp4", StringComparison.OrdinalIgnoreCase));
        if (inspectIdx >= 0 && inspectIdx + 1 < args.Length)
        {
            var target = args[inspectIdx + 1];
            var info = OverwatchMp4MetadataParser.TryParse(target);
            if (info == null)
            {
                Console.WriteLine("MP4_METADATA_NOT_FOUND");
                return 1;
            }
            Console.WriteLine($"Hero={info.Hero} (0x{info.HeroId:X4}), Map={info.Map} (0x{info.MapId:X4}), Date={info.CapturedLocalTime:yyyy-MM-dd HH:mm:ss}, Type={info.HighlightType}");
            return 0;
        }

        ApplicationConfiguration.Initialize();
        Application.Run(new MainForm());
        return 0;
    }

    private static int ApplyUpdate(string[] args)
    {
        try
        {
            var pid = ParseRequiredInt(args, "--pid");
            var source = ParseAbsolutePath(args, "--source");
            var target = ParseAbsolutePath(args, "--target");
            var launchTarget = ParseAbsolutePath(args, "--launch-target");

            if (!File.Exists(source) ||
                !source.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ||
                !target.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ||
                !string.Equals(target, launchTarget, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(source, target, StringComparison.OrdinalIgnoreCase))
            {
                return 2;
            }

            WaitForProcessExit(pid, TimeSpan.FromSeconds(60));
            ReplaceExecutable(source, target);
            Process.Start(new ProcessStartInfo
            {
                FileName = launchTarget,
                UseShellExecute = true,
                WorkingDirectory = Path.GetDirectoryName(launchTarget)
            });
            return 0;
        }
        catch (Exception ex) when (ex is ArgumentException or IOException or UnauthorizedAccessException or InvalidOperationException or TimeoutException)
        {
            Console.Error.WriteLine($"UPDATE_FAILED: {ex.Message}");
            return 1;
        }
    }

    private static int ParseRequiredInt(string[] args, string name)
    {
        var value = ParseRequiredValue(args, name);
        return int.TryParse(value, out var result) && result > 0
            ? result
            : throw new ArgumentException($"Invalid {name}.");
    }

    private static string ParseAbsolutePath(string[] args, string name)
    {
        var value = ParseRequiredValue(args, name);
        if (!Path.IsPathFullyQualified(value))
            throw new ArgumentException($"{name} must be an absolute path.");
        return Path.GetFullPath(value);
    }

    private static string ParseRequiredValue(string[] args, string name)
    {
        var index = Array.FindIndex(args, arg => string.Equals(arg, name, StringComparison.OrdinalIgnoreCase));
        if (index < 0 || index + 1 >= args.Length || string.IsNullOrWhiteSpace(args[index + 1]))
            throw new ArgumentException($"Missing {name}.");
        return args[index + 1];
    }

    private static void WaitForProcessExit(int pid, TimeSpan timeout)
    {
        if (pid == Environment.ProcessId) throw new InvalidOperationException("Updater cannot wait for itself.");
        try
        {
            using var process = Process.GetProcessById(pid);
            if (!process.WaitForExit((int)timeout.TotalMilliseconds))
                throw new TimeoutException("Timed out waiting for the previous process.");
        }
        catch (ArgumentException)
        {
            // The previous process already exited.
        }
    }

    internal static void ReplaceExecutable(string source, string target)
    {
        if (!File.Exists(source))
            throw new FileNotFoundException("更新源文件不存在。", source);

        var backup = target + ".bak";
        var hadTarget = File.Exists(target);
        try
        {
            if (hadTarget)
                RetryFileOp(() => File.Move(target, backup, overwrite: true));
            RetryFileOp(() => File.Copy(source, target, overwrite: true));
        }
        catch
        {
            if (File.Exists(target))
            {
                try { File.Delete(target); } catch { }
            }
            if (hadTarget && File.Exists(backup))
                RetryFileOp(() => File.Move(backup, target, overwrite: true));
            throw;
        }
        finally
        {
            try
            {
                if (File.Exists(backup)) File.Delete(backup);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    private static void RetryFileOp(Action action)
    {
        const int maxAttempts = 25;
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                action();
                return;
            }
            catch (Exception ex) when (
                attempt < maxAttempts &&
                ex is UnauthorizedAccessException or IOException &&
                ex is not FileNotFoundException and not DirectoryNotFoundException)
            {
                Thread.Sleep(120);
            }
        }
    }

    private static void CheckMigrationSafety(string tempRoot)
    {
        var service = new OverwatchConfigService(Path.Combine(tempRoot, "MigrationDocs"));
        var destination = Path.Combine(tempRoot, "MigrationTarget");
        Directory.CreateDirectory(service.DefaultVideoPath);
        Directory.CreateDirectory(destination);
        Directory.CreateDirectory(Path.GetDirectoryName(service.SettingsIniPath)!);
        const string originalIni = "[Render.13]\r\nFullScreenRefresh = \"144\"\r\n";
        File.WriteAllText(service.SettingsIniPath, originalIni);
        const string name = "tracer_26-12-14_19-30-00.mp4";
        var source = Path.Combine(service.DefaultVideoPath, name);
        var target = Path.Combine(destination, name);
        byte[] original = [1, 2, 3, 4];
        File.WriteAllBytes(source, original);
        var settings = new AppSettings();
        var request = new MigrateRequest { TargetDir = destination, ForceWhileRunning = true, DeleteSource = true };

        // 同名同大小和同名不同大小的冲突都不能覆盖，也不能清理源文件。
        foreach (byte[] conflict in new byte[][] { [4, 3, 2, 1], [7, 8] })
        {
            File.WriteAllBytes(target, conflict);
            var result = service.MigrateVideos(settings, request);
            if (result.Success || !File.ReadAllBytes(source).SequenceEqual(original) ||
                !File.ReadAllBytes(target).SequenceEqual(conflict) || File.ReadAllText(service.SettingsIniPath) != originalIni)
                throw new InvalidOperationException("同名冲突时必须保留双方文件和原配置。");
        }

        // 禁止替换配置文件，模拟复制完成后提交配置失败。
        File.Delete(target);
        using (File.OpenRead(service.SettingsIniPath))
        {
            var failed = service.MigrateVideos(settings, request);
            if (failed.Success || !File.ReadAllBytes(source).SequenceEqual(original) ||
                !File.ReadAllBytes(target).SequenceEqual(original) || File.ReadAllText(service.SettingsIniPath) != originalIni)
                throw new InvalidOperationException("配置更新失败时原视频和配置应保持完整。");
        }

        var retry = service.MigrateVideos(settings, request);
        if (!retry.Success || retry.CopiedCount != 0 || retry.DeletedCount != 1 || File.Exists(source) ||
            !File.ReadAllBytes(target).SequenceEqual(original) || service.ReadIniVideoPath() != destination)
            throw new InvalidOperationException($"迁移重试失败：{retry.Message}");

        request.TargetDir = destination + Path.DirectorySeparatorChar;
        var sameDirectory = service.MigrateVideos(settings, request);
        if (!sameDirectory.Success || sameDirectory.DeletedCount != 0 || !File.ReadAllBytes(target).SequenceEqual(original))
            throw new InvalidOperationException("目标与源目录相同时不得删除视频。");
    }

    private static void CheckBatchClipboard(HttpClient http, string baseUrl, FfmpegService exports, List<string[]> writes)
    {
        var request = new ExportRequest
        {
            Mode = "copy",
            VideoId = "tracer_26-12-14_19-30-00.mp4",
            OutputName = "同名高光",
            DeferClipboard = true
        };
        string StartCopy()
        {
            using var response = http.PostAsJsonAsync(baseUrl + "api/export", request).GetAwaiter().GetResult();
            response.EnsureSuccessStatusCode();
            return response.Content.ReadFromJsonAsync<ExportJobStatus>().GetAwaiter().GetResult()!.JobId;
        }

        // 无效参数不能退化为整段导出，也不能生成超出用户要求的文件。
        var invalidRequests = new[]
        {
            new ExportRequest { VideoId = request.VideoId, Mode = "copy", TrimStartSec = 2, TrimEndSec = 1 },
            new ExportRequest { VideoId = request.VideoId, TargetSizeMb = 0.5 }
        };
        foreach (var invalidRequest in invalidRequests)
        {
            using var response = http.PostAsJsonAsync(baseUrl + "api/export", invalidRequest).GetAwaiter().GetResult();
            if (response.StatusCode != System.Net.HttpStatusCode.BadRequest)
                throw new InvalidOperationException("应拒绝无效的裁剪参数或目标体积。");
        }

        var ids = new[] { StartCopy(), StartCopy() };
        if (!SpinWait.SpinUntil(() => ids.All(id => exports.GetJobStatus(id)?.State == "completed"), 5000))
            throw new InvalidOperationException("批量复制未完成。");
        var paths = ids.Select(id => exports.GetJobStatus(id)!.OutputPath).ToArray();
        if (writes.Count != 0 || paths[0] == paths[1] || paths.Any(path => new FileInfo(path).Length != 4) ||
            exports.CancelJob(ids[0]))
            throw new InvalidOperationException("同名输出、延迟复制或任务终态异常。");

        var endpoint = baseUrl + "api/export/copy-clipboard";
        using var invalid = http.PostAsJsonAsync(endpoint, new { jobIds = new[] { ids[0], "missing" } }).GetAwaiter().GetResult();
        if (invalid.StatusCode != System.Net.HttpStatusCode.BadRequest || writes.Count != 0)
            throw new InvalidOperationException("无效任务不能触发部分复制。");
        using var batch = http.PostAsJsonAsync(endpoint, new { jobIds = ids }).GetAwaiter().GetResult();
        batch.EnsureSuccessStatusCode();
        if (writes.Count != 1 || !writes[0].SequenceEqual(paths))
            throw new InvalidOperationException("应按队列次序一次复制全部成品。");

        request.DeferClipboard = false;
        var single = StartCopy();
        if (!SpinWait.SpinUntil(() => exports.GetJobStatus(single)?.CopiedToClipboard == true, 5000) ||
            writes.Count != 2 || !writes[1].SequenceEqual(new[] { exports.GetJobStatus(single)!.OutputPath }))
            throw new InvalidOperationException("单文件导出应自动复制。");

        var webmSource = Path.Combine(exports.ClipboardTempDir, "测试.WEBM");
        File.WriteAllBytes(webmSource, [0x1A, 0x45, 0xDF, 0xA3]);
        var webm = exports.StartExportJob(webmSource, new ExportRequest { Mode = "copy", OutputName = "保留格式" },
            new FfmpegResolution(false, "", ""));
        if (!SpinWait.SpinUntil(() => exports.GetJobStatus(webm.JobId)?.State == "completed", 5000) ||
            !webm.OutputPath.EndsWith(".webm", StringComparison.Ordinal) ||
            !File.ReadAllBytes(webm.OutputPath).SequenceEqual(File.ReadAllBytes(webmSource)))
            throw new InvalidOperationException("WebM 无损复制应保留扩展名和原始内容。");

        var capped = new ExportRequest { TargetSizeMb = 1 };
        FfmpegService.ValidateExportSize(capped, 1048576);
        foreach (var bytes in new long[] { 0, 1048577 })
        {
            try
            {
                FfmpegService.ValidateExportSize(capped, bytes);
                throw new InvalidOperationException("应拒绝空文件和超出目标体积的成品。");
            }
            catch (InvalidDataException) { }
        }
    }

    private static void CheckBatchMetadata(HttpClient http, string baseUrl, MetadataStore store, string directory)
    {
        const string video = "tracer_26-12-14_19-30-00.mp4";
        var duplicate = new { ids = new[] { video, video, "missing.mp4" }, tag = "五杀" };
        using var response = http.PostAsJsonAsync(baseUrl + "api/videos/batch-tag", duplicate).GetAwaiter().GetResult();
        response.EnsureSuccessStatusCode();
        using var result = JsonDocument.Parse(response.Content.ReadAsStringAsync().GetAwaiter().GetResult());
        if (result.RootElement.GetProperty("updated").GetInt32() != 0 || result.RootElement.GetProperty("missing").GetInt32() != 1)
            throw new InvalidOperationException("重复标签或缺失文件计数异常。");

        // 文件锁阻止替换时，已写入的标签与内存副本都应保留。
        using (File.OpenRead(Path.Combine(directory, "metadata.json")))
        {
            try
            {
                store.AddVideoTag([video], "重试");
                throw new InvalidOperationException("锁定标注文件时应报告保存失败。");
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        }
        if (store.GetMetadata(video).Tags.Contains("重试") ||
            store.AddVideoTag([video, video], "重试") != 1 ||
            !new MetadataStore(directory).GetMetadata(video).Tags.SequenceEqual(new[] { "五杀", "重试" }))
            throw new InvalidOperationException("批量标签保存重试或重新加载异常。");
    }

    private static int RunSmokeTest()
    {
        var tempRoot = Path.Combine(Path.GetTempPath(), "OwPotgSmoke_" + Guid.NewGuid().ToString("N")[..8]);
        Directory.CreateDirectory(tempRoot);
        try
        {
            // 1. HeroParser check (including 2026 heroes)
            var (h1, d1) = HeroParser.ParseFileName("源氏_26-12-14_19-30-00.mp4", DateTime.Today);
            var (h2, d2) = HeroParser.ParseFileName("Genji_2026-12-14_highlight.mp4", DateTime.Today);
            var (h3, _) = HeroParser.ParseFileName("Jetpack Cat - Ilios.mp4", DateTime.Today);
            var (h4, _) = HeroParser.ParseFileName("安燃_2026-12-14.mp4", DateTime.Today);
            if (h1 != "源氏" || d1 != "2026-12-14" || h2 != "源氏" || d2 != "2026-12-14" || h3 != "飞天猫" || h4 != "安燃")
                throw new InvalidOperationException($"HeroParser mismatch: ({h1},{d1}) / ({h2},{d2}) / ({h3}) / ({h4})");

            // 2. INI parsing/updating & migration on temp directory
            CheckMigrationSafety(tempRoot);
            var fakeDocs = Path.Combine(tempRoot, "Docs");
            var fakeOldVid = Path.Combine(fakeDocs, "Overwatch", "videos", "overwatch");
            var fakeIniDir = Path.Combine(fakeDocs, "Overwatch", "Settings");
            var fakeNewVid = Path.Combine(tempRoot, "NewOwVideos");
            Directory.CreateDirectory(fakeOldVid);
            Directory.CreateDirectory(fakeIniDir);

            var iniPath = Path.Combine(fakeIniDir, "Settings_v0.ini");
            File.WriteAllText(iniPath, "[Render.13]\r\nFullScreenRefresh = \"144\"\r\n");
            File.WriteAllBytes(Path.Combine(fakeOldVid, "tracer_26-12-14_19-30-00.mp4"), [1, 2, 3, 4]);
            File.WriteAllBytes(Path.Combine(fakeOldVid, "valorant_clip.mp4"), [9, 9, 9]);

            var owConfig = new OverwatchConfigService(fakeDocs);
            var store = new MetadataStore(Path.Combine(tempRoot, "AppData"));
            var mig = owConfig.MigrateVideos(store.GetSettings(), new MigrateRequest
            {
                TargetDir = fakeNewVid,
                DeleteSource = true,
                ForceWhileRunning = true
            });

            if (!mig.Success || mig.CopiedCount != 1 || mig.DeletedCount != 1 || File.Exists(Path.Combine(fakeNewVid, "valorant_clip.mp4")))
                throw new InvalidOperationException($"Migration or OW filter failed: {mig.Message}");

            // Drop a non-OW video into target directory to assert gallery filtering & filteredOutCount
            File.WriteAllBytes(Path.Combine(fakeNewVid, "cs2_replay.mp4"), [5, 6, 7]);

            var readBack = owConfig.ReadIniVideoPath();
            if (!string.Equals(readBack, Path.GetFullPath(fakeNewVid), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException($"INI readback mismatch: {readBack}");

            // 3. LocalApiServer startup & /api/status
            var dashenStore = new DashenCredentialStore(Path.Combine(tempRoot, "DashenAppData"));
            using var dashenClient = new DashenStatsClient(Path.Combine(tempRoot, "DashenAppData"));
            var exports = new FfmpegService(Path.Combine(tempRoot, "ClipboardExports"));
            var clipboardWrites = new List<string[]>();
            DashenPlayerWindowRequest? capturedPlayerWindow = null;
            using var server = new LocalApiServer(
                owConfig,
                store,
                exports,
                _ => null,
                _ => null,
                clipboardWrites.Add,
                dashenStore,
                dashenClient,
                checkForUpdate: _ => Task.FromResult(new UpdateCheckResult
                {
                    Ok = true,
                    HasUpdate = false,
                    CurrentVersion = "1.3.2",
                    Edition = "Lite",
                    LatestVersion = "1.3.2",
                    Message = "当前已是最新版本（v1.3.2 · Lite）"
                }),
                openPlayerWindow: req => capturedPlayerWindow = req);
            server.Start();

            using var http = new HttpClient();
            var statusJson = http.GetStringAsync(server.BaseUrl + "api/status").GetAwaiter().GetResult();
            var videosJson = http.GetStringAsync(server.BaseUrl + "api/videos").GetAwaiter().GetResult();
            if (!statusJson.Contains("NewOwVideos")
                || !statusJson.Contains("\"seasons\"")
                || !statusJson.Contains("\"defaultTrimIntro\":false")
                || !statusJson.Contains("\"defaultTrimOutro\":true")
                || !statusJson.Contains("\"defaultOutroMode\":\"keep_logo\"")
                || !videosJson.Contains("tracer_26-12-14_19-30-00.mp4")
                || videosJson.Contains("cs2_replay.mp4")
                || !videosJson.Contains("\"filteredOutCount\":1"))
                throw new InvalidOperationException($"API response unexpected: {statusJson} | {videosJson}");

            using (var statusDoc = JsonDocument.Parse(statusJson))
            {
                var statusRoot = statusDoc.RootElement;
                var appVersion = statusRoot.GetProperty("appVersion").GetString();
                var appEdition = statusRoot.GetProperty("appEdition").GetString();
                if (appVersion != "1.3.2" || appEdition is not ("Lite" or "Full"))
                    throw new InvalidOperationException($"Unexpected appVersion/appEdition in /api/status: {appVersion} / {appEdition}");
            }

            using (var updateCheckResp = http.PostAsync(
                server.BaseUrl + "api/update/check",
                new StringContent("{}", Encoding.UTF8, "application/json")).GetAwaiter().GetResult())
            {
                updateCheckResp.EnsureSuccessStatusCode();
                var updateCheckJson = updateCheckResp.Content.ReadAsStringAsync().GetAwaiter().GetResult();
                using var updateCheckDoc = JsonDocument.Parse(updateCheckJson);
                var uRoot = updateCheckDoc.RootElement;
                if (!uRoot.GetProperty("ok").GetBoolean() ||
                    uRoot.GetProperty("hasUpdate").GetBoolean() ||
                    uRoot.GetProperty("currentVersion").GetString() != "1.3.2" ||
                    uRoot.GetProperty("message").GetString() != "当前已是最新版本（v1.3.2 · Lite）")
                    throw new InvalidOperationException($"POST /api/update/check response unexpected: {updateCheckJson}");
            }

            using (var library = JsonDocument.Parse(http.GetStringAsync(server.BaseUrl + "api/status?includeVideos=true").GetAwaiter().GetResult()))
            {
                var root = library.RootElement;
                var status = root.GetProperty("status");
                if (root.GetProperty("videos").GetArrayLength() != 1 || root.GetProperty("filteredOutCount").GetInt32() != 1 ||
                    string.IsNullOrWhiteSpace(root.GetProperty("videos")[0].GetProperty("mediaVersion").GetString()) ||
                    status.GetProperty("videoCount").GetInt32() != 1 || status.GetProperty("totalSizeBytes").GetInt64() != 4)
                    throw new InvalidOperationException("视频列表与目录统计不一致。");
            }
            CheckBatchClipboard(http, server.BaseUrl, exports, clipboardWrites);

            // 4. Batch tag & cache info checks
            var tagContent = new StringContent(
                "{\"ids\":[\"tracer_26-12-14_19-30-00.mp4\"],\"tag\":\"五杀\"}",
                System.Text.Encoding.UTF8,
                "application/json");
            var tagResp = http.PostAsync(server.BaseUrl + "api/videos/batch-tag", tagContent).GetAwaiter().GetResult();
            tagResp.EnsureSuccessStatusCode();
            CheckBatchMetadata(http, server.BaseUrl, store, Path.Combine(tempRoot, "AppData"));
            var videosAfterTag = http.GetStringAsync(server.BaseUrl + "api/videos").GetAwaiter().GetResult();
            var cacheJson = http.GetStringAsync(server.BaseUrl + "api/cache/info").GetAwaiter().GetResult();
            if (!videosAfterTag.Contains("\\u4E94\\u6740") && !videosAfterTag.Contains("五杀"))
                throw new InvalidOperationException($"Batch tag not persisted: {videosAfterTag}");
            if (!cacheJson.Contains("thumbCount"))
                throw new InvalidOperationException($"Cache info unexpected: {cacheJson}");

            // 5. V2 [MovieExport.1] read/write + backup preserving other INI sections
            var saveIniRes = owConfig.SaveMovieExportConfig(new MovieExportConfig
            {
                Height = "1440",
                Fps = "60",
                Quality = "3",
                SuperSample = "2",
                Type = "0",
                UseHardware = "1"
            }, forceWhileRunning: true);
            if (!saveIniRes.Success || string.IsNullOrEmpty(saveIniRes.BackupIniPath) || !File.Exists(saveIniRes.BackupIniPath))
                throw new InvalidOperationException($"MovieExport save failed: {saveIniRes.Message}");
            var iniRaw = File.ReadAllText(iniPath);
            var readIniCfg = owConfig.ReadMovieExportConfig();
            if (!iniRaw.Contains("FullScreenRefresh = \"144\"") ||
                readIniCfg.Height != "1440" || readIniCfg.Fps != "60" || readIniCfg.SuperSample != "2" || readIniCfg.UseHardware != "1")
                throw new InvalidOperationException($"MovieExport roundtrip mismatch: {iniRaw}");

            // 6. V2 AccountControlMemo CRUD + ReadBattleNetSavedAccounts read-only check
            var fakeBnetPath = Path.Combine(tempRoot, "Battle.net.config");
            var fakeBnetJson = "{\"Client\":{\"SavedAccountNames\":\"HeroOne#1234, AltTwo#5678, HeroOne#1234\"}}";
            File.WriteAllText(fakeBnetPath, fakeBnetJson);
            var bnetAccounts = OverwatchConfigService.ReadBattleNetSavedAccounts(fakeBnetPath);
            if (bnetAccounts.Count != 2 || bnetAccounts[0] != "HeroOne#1234" || File.ReadAllText(fakeBnetPath) != fakeBnetJson)
                throw new InvalidOperationException($"Battle.net read-only check failed: {string.Join(',', bnetAccounts)}");

            var savedMemo = store.UpsertControlMemo(new AccountControlMemo
            {
                AccountName = "主号",
                MouseDpi = 800,
                GlobalSensitivity = 4.5,
                HeroOverrides = [new HeroControlEntry { Hero = "猎空", Sensitivity = 5.0 }]
            });
            if (store.GetControlMemos().Count != 1 || !store.DeleteControlMemo(savedMemo.Id) || store.GetControlMemos().Count != 0)
                throw new InvalidOperationException("ControlMemo CRUD failed.");

            // 7. V2 Target bitrate, 9:16 + HUD blur filter order, and AutoCut parser check
            var (vKbps, aKbps) = FfmpegService.ComputeTargetBitrate(9.5, 15.0);
            if (aKbps != 96 || vKbps <= 3000 || vKbps > 6000)
                throw new InvalidOperationException($"Bitrate mismatch: v={vKbps}, a={aKbps}");

            var filterStr = FfmpegService.BuildVideoFilterArgs(new ExportRequest
            {
                Mode = "target_size",
                CustomResolution = "720",
                Vertical9x16 = true,
                VerticalStyle = "blur_bg",
                BlurTopAuthor = true,
                BlurBottomBattleTag = true
            }, "scale='min(1280,iw)':-2", out var usesFc);
            var idxBlur = filterStr.IndexOf("boxblur=luma_radius=8:chroma_radius=3", StringComparison.Ordinal);
            var idxVert = filterStr.IndexOf("[vbg][vfg]", StringComparison.Ordinal);
            if (!usesFc || idxBlur < 0 || idxVert < 0 || idxBlur > idxVert || filterStr.Contains("0.265*W"))
                throw new InvalidOperationException($"Filter order unexpected: {filterStr}");

            var fakeStderr = "Duration: 00:00:26.77, start: 0.0\nlavfi.scd.score: 70.824, lavfi.scd.time: 4.9333\nblack_start:19.2166 black_end:20.5499";
            var parsedCut = FfmpegService.ParseAutoCutOutput(26.77, fakeStderr);
            if (!parsedCut.DetectedIntro || !parsedCut.DetectedOutro || Math.Abs(parsedCut.IntroEndSec - 4.93) > 0.02 || Math.Abs(parsedCut.OutroStartSec - 19.22) > 0.02)
                throw new InvalidOperationException($"AutoCut parser unexpected: {parsedCut.Message}");

            var iniHttp = http.GetStringAsync(server.BaseUrl + "api/ini/movie-export").GetAwaiter().GetResult();
            var memoHttp = http.GetStringAsync(server.BaseUrl + "api/memos/controls").GetAwaiter().GetResult();
            if (!iniHttp.Contains("\"superSample\":\"2\"") || !memoHttp.Contains("memos"))
                throw new InvalidOperationException($"V2 HTTP endpoint check failed: {iniHttp} | {memoHttp}");

            // 8. CN Season resolution & /api/open-url HTTPS enforcement check
            var (s15Id, _) = HeroParser.ResolveCnSeason(new DateTime(2025, 2, 20));
            var (s26_5Id, _) = HeroParser.ResolveCnSeason(new DateTime(2026, 11, 27));
            var (s26_6Id, _) = HeroParser.ResolveCnSeason(new DateTime(2026, 12, 10));
            if (s15Id != "ow2-s15" || s26_5Id != "2026-s5" || s26_6Id != "2026-s6")
                throw new InvalidOperationException($"CN season resolve mismatch: {s15Id} / {s26_5Id} / {s26_6Id}");

            var badUrlResp = http.PostAsync(
                server.BaseUrl + "api/open-url",
                new StringContent("{\"url\":\"file:///C:/Windows/win.ini\"}", System.Text.Encoding.UTF8, "application/json")).GetAwaiter().GetResult();
            if ((int)badUrlResp.StatusCode != 400)
                throw new InvalidOperationException($"Unsafe URL scheme was not rejected: {(int)badUrlResp.StatusCode}");

            // 9. Dashen V2 DPAPI store, parser (sport + leisure only), unranked safety, cache, 403/429 guard, and HTTP roundtrip checks
            const string secretToken = "SECRET_DASHEN_TOKEN_987654321";
            dashenStore.Save(new DashenCredential
            {
                RoleId = "role-smoke-1",
                Token = secretToken,
                Dts = 2026,
                Server = 1,
                SavedBattleTag = "Smoke#1234"
            });
            var loadedCred = dashenStore.Load();
            if (loadedCred == null || loadedCred.Token != secretToken || loadedCred.RoleId != "role-smoke-1" || loadedCred.SavedBattleTag != "Smoke#1234")
                throw new InvalidOperationException("DashenCredentialStore DPAPI roundtrip failed.");

            var cipherBytes = File.ReadAllBytes(dashenStore.AuthFilePath);
            if (cipherBytes.AsSpan().IndexOf(Encoding.UTF8.GetBytes(secretToken)) >= 0)
                throw new InvalidOperationException("DashenCredentialStore leaked plaintext token bytes on disk.");

            if (DashenStatsClient.NormalizeGameMode("SportFight") != "sport" ||
                DashenStatsClient.NormalizeGameMode("LeisureFight") != "sport" ||
                DashenStatsClient.NormalizeGameMode("LEISURE") != "leisure" ||
                DashenStatsClient.NormalizeGameMode("") != "sport")
                throw new InvalidOperationException("NormalizeGameMode failed V2 sport/leisure contract.");

            const string mockCardJson = "{\"code\":200,\"data\":{\"battleTag\":\"Smoke#1234\",\"bnetId\":\"bnet-99\",\"customerToken\":\"cust-1\",\"iconUrl\":\"https://img.example/a.png\",\"title\":\"传奇\",\"level\":88,\"gameTimeText\":\"120小时\"}}";
            const string mockCountJson = "{\"code\":200,\"data\":{\"guideCountData\":{\"972777519512029264\":{\"lastRankInfo\":{\"rank_name\":\"unranked\",\"rank_sub_tier\":\"0\",\"rankScore\":2450},\"maxRankInfo\":{\"rank_name\":\"0\",\"rankScore\":2500},\"games\":3,\"wins\":1,\"losses\":2},\"972777519512029262\":{\"lastRankInfo\":{\"rank_name\":\"Diamond\",\"rank_sub_tier\":\"3\",\"rankScore\":3250},\"maxRankInfo\":{\"rank_name\":\"Master\",\"rank_sub_tier\":\"5\"},\"games\":20,\"wins\":12,\"losses\":8},\"972777519512029265\":{\"lastRankInfo\":{\"rank_name\":\"Top 500\",\"rank_sub_tier\":\"42\"},\"games\":10,\"wins\":7,\"losses\":3}},\"heroCountList\":[{\"heroName\":\"Ana\",\"role\":\"support\",\"games\":10,\"wins\":7,\"playTime\":3600,\"kill\":80,\"assist\":140,\"death\":35,\"heroDamage\":42000,\"cure\":95000,\"resistDamage\":1200}]}}";
            const string mockListSportJson = "{\"code\":200,\"data\":{\"hasMore\":true,\"matches\":[{\"matchId\":\"m-sport-1\",\"result\":\"win\",\"gameMode\":\"sport\",\"instanceTypeZh\":\"职责预设\",\"mapName\":\"国王大道\",\"mapMode\":\"Hybrid\",\"heroName\":\"Genji\",\"role\":\"damage\",\"teamScore\":3,\"opponentScore\":2,\"kill\":24,\"death\":5,\"assist\":7,\"finalHit\":11,\"heroDamage\":14200,\"cure\":0,\"resistDamage\":1800,\"damageTaken\":4100,\"healingTaken\":3900,\"beginTs\":1760000000,\"durationSec\":780}]}}";
            const string mockListLeisureJson = "{\"code\":200,\"data\":{\"isEnd\":true,\"matches\":[{\"matchId\":\"m-leisure-1\",\"result\":\"loss\",\"gameMode\":\"leisure\",\"mapId\":1645,\"heroName\":\"Kiriko\",\"role\":\"support\",\"kill\":8,\"death\":4,\"assist\":19,\"finalHit\":3,\"heroDamage\":4200,\"cure\":11800,\"resistDamage\":600,\"damageTaken\":2900,\"healingTaken\":2100,\"beginTs\":1760001000,\"duration\":620}]}}";

            using (var cardDoc = JsonDocument.Parse(mockCardJson))
            using (var countDoc = JsonDocument.Parse(mockCountJson))
            using (var listSportDoc = JsonDocument.Parse(mockListSportJson))
            using (var listLeisureDoc = JsonDocument.Parse(mockListLeisureJson))
            {
                var ovSport = DashenStatsClient.ParsePlayerOverview(
                    "Smoke#1234", "cust-1", "sport", "season1",
                    cardDoc.RootElement, countDoc.RootElement, listSportDoc.RootElement);
                if (ovSport.BnetId != "bnet-99" || ovSport.GameMode != "sport" || ovSport.Season != "season1" ||
                    ovSport.RoleRanks.Count != 3 ||
                    ovSport.RoleRanks[0].RoleKey != "tank" || ovSport.RoleRanks[0].IsRanked || ovSport.RoleRanks[0].CurrentRank != "未定级" ||
                    ovSport.RoleRanks[1].RoleKey != "damage" || !ovSport.RoleRanks[1].IsRanked || ovSport.RoleRanks[1].CurrentRank != "钻石 3" || ovSport.RoleRanks[1].PeakRank != "大师 5" || ovSport.RoleRanks[1].Games != 20 || ovSport.RoleRanks[1].WinRate != 60.0 ||
                    ovSport.RoleRanks[2].RoleKey != "support" || ovSport.RoleRanks[2].CurrentRank != "500强 #42" ||
                    ovSport.HeroStats.Count != 1 || ovSport.HeroStats[0].HeroName != "安娜" || ovSport.HeroStats[0].RoleName != "支援" ||
                    ovSport.HeroStats[0].Healing != 95000 || ovSport.HeroStats[0].ResistDamage != 1200 ||
                    ovSport.Matches.Count != 1 || ovSport.Matches[0].HeroName != "源氏" || ovSport.Matches[0].FinalHits != 11 ||
                    ovSport.Matches[0].ResistDamage != 1800 || ovSport.Matches[0].MapModeZh != "混合模式" || !ovSport.HasMore)
                    throw new InvalidOperationException("DashenStatsClient V2 sport ParsePlayerOverview mismatch.");

                var ovLeisure = DashenStatsClient.ParsePlayerOverview(
                    "Smoke#1234", "cust-1", "leisure", "",
                    null, null, listLeisureDoc.RootElement);
                if (ovLeisure.GameMode != "leisure" || ovLeisure.Matches.Count != 1 ||
                    ovLeisure.Matches[0].MapName != "伊利奥斯" || ovLeisure.Matches[0].HeroName != "雾子" ||
                    ovLeisure.Matches[0].Healing != 11800 || ovLeisure.Matches[0].GameModeZh != "快速游戏" || ovLeisure.HasMore)
                    throw new InvalidOperationException("DashenStatsClient V2 leisure ParsePlayerOverview mismatch.");
            }

            const string mockDetailJson = "{\"code\":200,\"data\":{\"mapName\":\"漓江塔\",\"gameMode\":\"sport\",\"result\":\"win\",\"teamScore\":2,\"opponentScore\":1,\"teammateList\":[{\"battleTag\":\"Smoke#1234\",\"bnetId\":\"bnet-99\",\"customerToken\":\"cust-1\",\"heroName\":\"Tracer\",\"role\":\"damage\",\"rankInfo\":{\"rank_name\":\"Diamond\",\"rank_sub_tier\":\"3\",\"rankScore\":3200},\"kill\":20,\"death\":3,\"assist\":6,\"finalHit\":10,\"heroDamage\":11200,\"cure\":0,\"resistDamage\":0,\"damageTaken\":3200,\"healingTaken\":2800,\"targetCompetingTime\":45,\"isSelf\":true}],\"enemyList\":[{\"battleTag\":\"Foe#9999\",\"customerToken\":\"cust-foe\",\"heroName\":\"Ana\",\"role\":\"support\",\"rankInfo\":{\"rank_name\":\"unranked\",\"rankScore\":2100},\"kill\":4,\"death\":8,\"assist\":12,\"cure\":9500,\"resistDamage\":500,\"targetCompetingTime\":18}]}}";
            const string mockDetailRoundJson = "{\"code\":200,\"data\":{\"mapName\":\"努巴尼\",\"gameMode\":\"sport\",\"result\":\"loss\",\"roundCountList\":[{\"teamScore\":1,\"opponentScore\":2,\"teammateList\":[{\"battleTag\":\"Smoke#1234\",\"customerToken\":\"cust-1\",\"heroName\":\"Kiriko\",\"role\":\"support\",\"rankInfo\":{\"rank_name\":\"Platinum\",\"rank_sub_tier\":\"1\"},\"assist\":15,\"cure\":12000}],\"enemyList\":[{\"battleTag\":\"Rival#1\",\"customerToken\":\"cust-r1\",\"heroName\":\"Reinhardt\",\"role\":\"tank\",\"rankInfo\":{\"rank_name\":\"Diamond\",\"rank_sub_tier\":\"4\"},\"heroDamage\":11000,\"resistDamage\":14000}]}]}}";

            using (var detailDoc = JsonDocument.Parse(mockDetailJson))
            using (var detailRoundDoc = JsonDocument.Parse(mockDetailRoundJson))
            {
                var det1 = DashenStatsClient.ParseMatchDetail("m-sport-1", detailDoc.RootElement, "sport", "cust-1");
                var det2 = DashenStatsClient.ParseMatchDetail("m-round-1", detailRoundDoc.RootElement, "sport", "cust-1");
                if (det1.Allies.Count != 1 || det1.Allies[0].HeroName != "猎空" || !det1.Allies[0].IsSelf ||
                    det1.Allies[0].RankText != "钻石 3" || !det1.Allies[0].IsRanked || det1.Allies[0].ObjectiveTimeSec != 45 ||
                    det1.Enemies.Count != 1 || det1.Enemies[0].HeroName != "安娜" || det1.Enemies[0].IsRanked || det1.Enemies[0].RankText != "未定级" ||
                    det1.Enemies[0].Healing != 9500 || det1.RankRangeText != "钻石 3" ||
                    det2.Allies.Count != 1 || !det2.Allies[0].IsSelf || det2.Enemies.Count != 1 ||
                    det2.Enemies[0].ResistDamage != 14000 || det2.RankRangeText != "白金 1 ~ 钻石 4")
                    throw new InvalidOperationException("DashenStatsClient V2 ParseMatchDetail mismatch.");
            }

            // Verify CustomerToken skip, lowercase upstream query params, 5-min memory cache, and 429/403 guards
            var mockHandler = new MockDashenHttpHandler(url =>
            {
                if (url.Contains("searchBnetAccount", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("searchBnetAccount should be skipped when CustomerToken is provided.");
                if (url.Contains("queryCard", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, mockCardJson);
                if (url.Contains("queryCountInfo", StringComparison.OrdinalIgnoreCase))
                {
                    if (!url.Contains("gameMode=leisure", StringComparison.Ordinal))
                        throw new InvalidOperationException($"Expected lowercase gameMode=leisure in queryCountInfo: {url}");
                    return (System.Net.HttpStatusCode.OK, mockCountJson);
                }
                if (url.Contains("queryMatchList", StringComparison.OrdinalIgnoreCase))
                {
                    if (!url.Contains("gameMode=leisure", StringComparison.Ordinal))
                        throw new InvalidOperationException($"Expected lowercase gameMode=leisure in queryMatchList: {url}");
                    return (System.Net.HttpStatusCode.OK, mockListLeisureJson);
                }
                return (System.Net.HttpStatusCode.NotFound, "{\"code\":404}");
            });

            using (var mockClient = new DashenStatsClient(Path.Combine(tempRoot, "MockDashen"), mockHandler))
            {
                var req = new DashenPlayerRequest { CustomerToken = "cust-1", GameMode = "Leisure", Page = 1 };
                var first = mockClient.QueryPlayerOverviewAsync(loadedCred, req, CancellationToken.None).GetAwaiter().GetResult();
                var second = mockClient.QueryPlayerOverviewAsync(loadedCred, req, CancellationToken.None).GetAwaiter().GetResult();
                if (first.FromCache || !second.FromCache || mockHandler.CallCount != 3 || first.BattleTag != "Smoke#1234")
                    throw new InvalidOperationException($"CustomerToken skip or 5-min cache failed: calls={mockHandler.CallCount}, firstCache={first.FromCache}, secondCache={second.FromCache}");

                req.Refresh = true;
                var refreshed = mockClient.QueryPlayerOverviewAsync(loadedCred, req, CancellationToken.None).GetAwaiter().GetResult();
                req.Refresh = false;
                var cached = mockClient.QueryPlayerOverviewAsync(loadedCred, req, CancellationToken.None).GetAwaiter().GetResult();
                if (refreshed.FromCache || !cached.FromCache || mockHandler.CallCount != 6)
                    throw new InvalidOperationException("手动刷新应请求新数据，后续普通查询应复用缓存。");
            }

            using (var guardClient = new DashenStatsClient(Path.Combine(tempRoot, "GuardDashen"), new MockDashenHttpHandler(_ => (System.Net.HttpStatusCode.TooManyRequests, "{\"code\":429}"))))
            {
                try
                {
                    guardClient.QueryMatchDetailAsync(loadedCred, "cust-1", "m-429", "sport", CancellationToken.None).GetAwaiter().GetResult();
                    throw new InvalidOperationException("Expected 429 DashenApiException.");
                }
                catch (DashenApiException ex) when (ex.StatusCode == 429 && guardClient.GetGuardState().CooldownRemainingSec > 0) { }
            }

            // 9b. Search roleId numeric serialization, sanitized diagnostic error, QueryFriendsAsync, and Self=true fallbacks
            var numericCred = new DashenCredential
            {
                RoleId = "987654321",
                Token = secretToken,
                Dts = 2026,
                Server = 1
            };

            string? capturedSearchBody = null;
            string? capturedContentType = null;
            var diagHandler = new MockDashenHttpHandler((req, bodyText) =>
            {
                var url = req.RequestUri?.ToString() ?? string.Empty;
                if (url.Contains("searchBnetAccount", StringComparison.OrdinalIgnoreCase))
                {
                    capturedSearchBody = bodyText;
                    capturedContentType = req.Content?.Headers.ContentType?.ToString();
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"success\":true,\"msg\":\"ok\",\"data\":null}");
                }
                return (System.Net.HttpStatusCode.NotFound, "{\"code\":404}");
            });

            using (var diagClient = new DashenStatsClient(Path.Combine(tempRoot, "DiagDashen"), diagHandler))
            {
                try
                {
                    diagClient.QueryPlayerOverviewAsync(numericCred, new DashenPlayerRequest { BattleTag = "Missing#1234" }, CancellationToken.None).GetAwaiter().GetResult();
                    throw new InvalidOperationException("Expected 404 DashenApiException on empty search.");
                }
                catch (DashenApiException ex) when (ex.StatusCode == 404)
                {
                    if (!ex.Message.Contains("code=0", StringComparison.Ordinal) || ex.Message.Contains("生涯公开", StringComparison.Ordinal))
                        throw new InvalidOperationException($"Unexpected search diagnostic message: {ex.Message}");
                }

                if (string.IsNullOrEmpty(capturedSearchBody))
                    throw new InvalidOperationException("searchBnetAccount body was not captured.");
                using var bodyDoc = JsonDocument.Parse(capturedSearchBody);
                if (!bodyDoc.RootElement.TryGetProperty("roleId", out var roleIdProp) || roleIdProp.ValueKind != JsonValueKind.Number || roleIdProp.GetInt64() != 987654321)
                    throw new InvalidOperationException($"Expected numeric roleId in searchBnetAccount body: {capturedSearchBody}");
                if (string.IsNullOrEmpty(capturedContentType) || !capturedContentType.Contains("application/json", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException($"Unexpected searchBnetAccount Content-Type: {capturedContentType}");
            }

            const string mockFriendsJson = "{\"code\":0,\"data\":{\"customerTokenMap\":{\"111222\":\"tok-friend-1\",\"987654321\":\"tok-self-from-friends\"},\"friendList\":[{\"bnetAccountName\":\"Ally#1001\",\"bnetId\":\"111222\",\"icon\":\"https://img.example/f1.png\",\"title\":\"好友\",\"rankInfo\":{\"rank_name\":\"Diamond\",\"rank_sub_tier\":\"2\"},\"matchCnt\":25,\"winMatchCnt\":15,\"winRatio\":0.6,\"matchTime\":18,\"maxWinningStreak\":4}]}}";
            var friendsHandler = new MockDashenHttpHandler((req, _) =>
            {
                var url = req.RequestUri?.ToString() ?? string.Empty;
                if (url.Contains("getFriendModule", StringComparison.OrdinalIgnoreCase))
                {
                    if (!url.Contains("mode=SportPreset", StringComparison.Ordinal) || !url.Contains("season=25", StringComparison.Ordinal))
                        throw new InvalidOperationException($"Unexpected getFriendModule query: {url}");
                    return (System.Net.HttpStatusCode.OK, mockFriendsJson);
                }
                return (System.Net.HttpStatusCode.NotFound, "{\"code\":404}");
            });

            using (var friendsClient = new DashenStatsClient(Path.Combine(tempRoot, "FriendsDashen"), friendsHandler))
            {
                var f1 = friendsClient.QueryFriendsAsync(numericCred, "sport", "", CancellationToken.None).GetAwaiter().GetResult();
                var f2 = friendsClient.QueryFriendsAsync(numericCred, "sport", "25", CancellationToken.None).GetAwaiter().GetResult();
                if (f1.FromCache || !f2.FromCache || friendsHandler.CallCount != 1 ||
                    f1.Friends.Count != 1 || f1.Friends[0].BattleTag != "Ally#1001" ||
                    f1.Friends[0].CustomerToken != "tok-friend-1" || f1.Friends[0].WinRate != 60.0 ||
                    f1.Friends[0].PlayTimeSec != 1080 || f1.Friends[0].MaxWinningStreak != 4 ||
                    !f1.Friends[0].IsRanked || f1.Friends[0].RankText != "钻石 2")
                    throw new InvalidOperationException("QueryFriendsAsync parsing or cache check failed.");
            }

            // Self=true fallback (a): exact user.name retry succeeds
            var selfRetryHandler = new MockDashenHttpHandler((req, bodyText) =>
            {
                var url = req.RequestUri?.ToString() ?? string.Empty;
                if (url.Contains("searchBnetAccount", StringComparison.OrdinalIgnoreCase))
                {
                    if (bodyText != null && bodyText.Contains("\"Smoke#1234\"", StringComparison.Ordinal))
                        return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"customerToken\":\"cust-1\"}}");
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"success\":true,\"data\":null}");
                }
                if (url.Contains("share/getReport", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"user\":{\"name\":\"Smoke#1234\",\"icon\":\"https://img.example/u.png\"},\"matches\":[]}}");
                if (url.Contains("queryCard", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, mockCardJson);
                if (url.Contains("queryCountInfo", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, mockCountJson);
                if (url.Contains("queryMatchList", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, mockListSportJson);
                return (System.Net.HttpStatusCode.NotFound, "{\"code\":404}");
            });

            using (var selfRetryClient = new DashenStatsClient(Path.Combine(tempRoot, "SelfRetryDashen"), selfRetryHandler))
            {
                var ovRetry = selfRetryClient.QueryPlayerOverviewAsync(
                    numericCred,
                    new DashenPlayerRequest { BattleTag = "smoke#1234", Self = true, GameMode = "sport" },
                    CancellationToken.None).GetAwaiter().GetResult();
                if (ovRetry.BattleTag != "Smoke#1234" || ovRetry.CustomerToken != "cust-1" || !string.IsNullOrEmpty(ovRetry.Notice) || ovRetry.Matches.Count != 1)
                    throw new InvalidOperationException($"Self=true exact user.name retry failed: tag={ovRetry.BattleTag}, notice={ovRetry.Notice}");
            }

            // Self=true fallback (b): graceful degraded share/getReport when searchBnetAccount stays empty
            var selfDegradedHandler = new MockDashenHttpHandler((req, _) =>
            {
                var url = req.RequestUri?.ToString() ?? string.Empty;
                if (url.Contains("searchBnetAccount", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"success\":true,\"data\":null}");
                if (url.Contains("share/getReport", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"user\":{\"name\":\"Degraded#9999\",\"icon\":\"https://img.example/d.png\",\"title\":\"先驱\"},\"matches\":[{\"matchId\":\"m-share-1\",\"beginTs\":1760002000,\"kill\":15,\"assist\":8,\"death\":3,\"gameMode\":\"sport\",\"heroName\":\"Tracer\",\"result\":\"win\"}]}}");
                if (url.Contains("getFriendModule", StringComparison.OrdinalIgnoreCase) || url.Contains("bnFriend/getBillboard", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"friendList\":[],\"customerTokenMap\":{}}}");
                return (System.Net.HttpStatusCode.NotFound, "{\"code\":404}");
            });

            using (var selfDegradedClient = new DashenStatsClient(Path.Combine(tempRoot, "SelfDegradedDashen"), selfDegradedHandler))
            {
                var ovDegraded = selfDegradedClient.QueryPlayerOverviewAsync(
                    numericCred,
                    new DashenPlayerRequest { BattleTag = "Degraded#9999", Self = true, GameMode = "sport" },
                    CancellationToken.None).GetAwaiter().GetResult();
                if (string.IsNullOrWhiteSpace(ovDegraded.Notice) || !ovDegraded.Notice.Contains("code=0", StringComparison.Ordinal) ||
                    ovDegraded.BattleTag != "Degraded#9999" || ovDegraded.Matches.Count != 1 || ovDegraded.Matches[0].MatchId != "m-share-1" || ovDegraded.HasMore)
                    throw new InvalidOperationException($"Self=true degraded share/getReport fallback failed: notice={ovDegraded.Notice}, matches={ovDegraded.Matches.Count}");
            }

            // Self=true fallback (c): own-account non-/customer/ endpoints & match-detail self CustomerToken discovery
            const string mockSelfDetailJson = "{\"code\":200,\"data\":{\"mapName\":\"漓江塔\",\"gameMode\":\"sport\",\"result\":\"win\",\"teamScore\":2,\"opponentScore\":1,\"teammateList\":[{\"battleTag\":\"Smoke#1234\",\"bnetId\":\"987654321\",\"customerToken\":\"cust-self-discovered\",\"heroName\":\"Tracer\",\"role\":\"damage\",\"rankInfo\":{\"rank_name\":\"Diamond\",\"rank_sub_tier\":\"3\"},\"kill\":20,\"death\":3,\"assist\":6}],\"enemyList\":[{\"battleTag\":\"Foe#9999\",\"customerToken\":\"cust-foe\",\"heroName\":\"Ana\",\"role\":\"support\"}]}}";
            var selfFullHandler = new MockDashenHttpHandler((req, _) =>
            {
                var url = req.RequestUri?.ToString() ?? string.Empty;
                if (url.Contains("searchBnetAccount", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"success\":true,\"data\":null}");
                if (url.Contains("share/getReport", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"user\":{\"name\":\"Smoke#1234\"},\"matches\":[]}}");
                if (url.Contains("getFriendModule", StringComparison.OrdinalIgnoreCase) || url.Contains("bnFriend/getBillboard", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"friendList\":[],\"customerTokenMap\":{}}}");
                if (!url.Contains("/customer/", StringComparison.OrdinalIgnoreCase) &&
                    url.Contains("roleId=987654321", StringComparison.Ordinal) &&
                    url.Contains("token=" + Uri.EscapeDataString(secretToken), StringComparison.Ordinal))
                {
                    if (url.Contains("/queryCard", StringComparison.OrdinalIgnoreCase))
                        return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"battleTag\":\"Smoke#1234\",\"bnetId\":\"987654321\",\"iconUrl\":\"https://img.example/s.png\"}}");
                    if (url.Contains("/queryCountInfo", StringComparison.OrdinalIgnoreCase))
                        return (System.Net.HttpStatusCode.OK, mockCountJson);
                    if (url.Contains("/queryMatchList", StringComparison.OrdinalIgnoreCase))
                        return (System.Net.HttpStatusCode.OK, mockListSportJson);
                    if (url.Contains("/queryMatchInfo", StringComparison.OrdinalIgnoreCase))
                        return (System.Net.HttpStatusCode.OK, mockSelfDetailJson);
                }
                return (System.Net.HttpStatusCode.NotFound, "{\"code\":404}");
            });

            using (var selfFullClient = new DashenStatsClient(Path.Combine(tempRoot, "SelfFullDashen"), selfFullHandler))
            {
                var ovSelfFull = selfFullClient.QueryPlayerOverviewAsync(
                    numericCred,
                    new DashenPlayerRequest { Self = true, GameMode = "sport", Page = 1 },
                    CancellationToken.None).GetAwaiter().GetResult();
                if (!string.IsNullOrEmpty(ovSelfFull.Notice) || ovSelfFull.RoleRanks.Count != 3 || ovSelfFull.Matches.Count != 1)
                    throw new InvalidOperationException($"Self=true own-account full overview failed: notice={ovSelfFull.Notice}, ranks={ovSelfFull.RoleRanks.Count}, matches={ovSelfFull.Matches.Count}");

                var detSelf = selfFullClient.QueryMatchDetailAsync(numericCred, string.Empty, "m-self-1", "sport", CancellationToken.None).GetAwaiter().GetResult();
                if (detSelf.Allies.Count != 1 || detSelf.Allies[0].CustomerToken != "cust-self-discovered")
                    throw new InvalidOperationException("Own-account QueryMatchDetailAsync failed to parse non-/customer/ match detail.");
            }

            // 检查凭证读写、登录隔离、战绩去重和同局好友恢复。
            dashenStore.UpdateSelfProfile(loadedCred, null, "  self-tok-dpapi-1  ");
            var staleLogin = new DashenCredential { RoleId = loadedCred.RoleId, Token = "expired-login" };
            dashenStore.UpdateSelfProfile(staleLogin, "Other#1234", "other-token");
            var afterSelfTokCred = dashenStore.Load();
            if (afterSelfTokCred == null || afterSelfTokCred.SelfCustomerToken != "self-tok-dpapi-1" ||
                afterSelfTokCred.Token != secretToken || afterSelfTokCred.RoleId != "role-smoke-1" ||
                afterSelfTokCred.SavedBattleTag != "Smoke#1234")
                throw new InvalidOperationException("本人凭证写入或过期登录隔离失败。");

            const string realCountJson = "{\"code\":0,\"data\":{\"bnetId\":\"987654321\",\"guideCountData\":[{\"roleType\":\"healer\",\"lastRankInfo\":{\"rank_name\":\"Platinum\",\"rank_sub_tier\":5,\"rankScore\":395},\"maxRankInfo\":{\"rank_name\":\"Platinum\",\"rank_sub_tier\":5},\"matchSum\":67,\"winRate\":\"64.18\"}],\"presetsHeroUseSummaryList\":[{\"heroGuid\":\"207165582859042819\",\"matchSum\":10,\"winRate\":\"60.0\",\"gameTime\":4200,\"statAveCount\":{\"aveKill\":18.5,\"aveDeath\":5.2,\"aveHeroDamage\":8500}}],\"matchList\":[{\"matchId\":\"m-dup-1\",\"mapGuid\":\"576460752303424195\",\"heroGuid\":\"207165582859042819\",\"matchRet\":0,\"gameMode\":\"SportPreset\",\"instanceType\":\"IT_RANKED\",\"beginTs\":1760005000000,\"gameTimeSec\":510}]}}";
            const string realListJson = "{\"code\":0,\"data\":[{\"matchId\":\"m-dup-1\",\"mapGuid\":\"576460752303424195\",\"heroGuid\":\"207165582859042819\",\"matchRet\":0,\"gameMode\":\"SportPreset\",\"instanceType\":\"IT_RANKED\",\"beginTs\":1760005000000,\"gameTimeSec\":510,\"rankInfo\":{\"rank_name\":\"Platinum\",\"rank_sub_tier\":5}},{\"matchId\":\"m-real-loss\",\"mapGuid\":\"576460752303424195\",\"heroGuid\":\"207165582859042819\",\"matchRet\":-1,\"gameMode\":\"SportPreset\",\"instanceType\":\"IT_RANKED\",\"beginTs\":1760003000000,\"gameTimeSec\":480},{\"matchId\":\"m-real-win\",\"mapGuid\":\"576460752303424195\",\"heroGuid\":\"207165582859042819\",\"matchRet\":1,\"gameMode\":\"SportPreset\",\"instanceType\":\"IT_RANKED\",\"beginTs\":1760007000000,\"gameTimeSec\":600}]}";

            using (var rCountDoc = JsonDocument.Parse(realCountJson))
            using (var rListDoc = JsonDocument.Parse(realListJson))
            {
                var ovReal = DashenStatsClient.ParsePlayerOverview(
                    "Real#1234", "cust-real", "sport", "",
                    null, rCountDoc.RootElement, rListDoc.RootElement);
                if (DashenCatalog.HeroCount <= 0 || DashenCatalog.MapCount <= 0 ||
                    ovReal.RoleRanks.Count != 1 || ovReal.RoleRanks[0].RoleName != "支援" ||
                    ovReal.RoleRanks[0].Games != 67 || ovReal.RoleRanks[0].CurrentRank != "白金 5" ||
                    ovReal.HeroStats.Count != 1 || ovReal.HeroStats[0].HeroName != "猎空" ||
                    ovReal.HeroStats[0].Kills != 185 || ovReal.HeroStats[0].Deaths != 52 || ovReal.HeroStats[0].HeroDamage != 85000 ||
                    ovReal.Matches.Count != 3 ||
                    ovReal.Matches[0].MatchId != "m-real-win" || ovReal.Matches[0].Result != "win" ||
                    ovReal.Matches[1].MatchId != "m-dup-1" || ovReal.Matches[1].Result != "draw" ||
                    ovReal.Matches[1].MapName != "多拉多" || ovReal.Matches[1].MapModeZh != "运载目标" ||
                    ovReal.Matches[2].MatchId != "m-real-loss" || ovReal.Matches[2].Result != "loss")
                    throw new InvalidOperationException("Real NetEase schema ParsePlayerOverview verification failed.");
            }

            // Shared-match self recovery via getFriendModule + /customer/queryMatchInfo
            var sharedRecoveryHandler = new MockDashenHttpHandler((req, _) =>
            {
                var url = req.RequestUri?.ToString() ?? string.Empty;
                if (url.Contains("searchBnetAccount", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"success\":true,\"data\":null}");
                if (url.Contains("share/getReport", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"user\":{\"name\":\"Smoke#1234\"},\"partners\":{\"best\":[{\"bnetId\":\"friend-88\"}]},\"matches\":[{\"matchId\":\"m-shared-1\",\"beginTs\":1760008000}]}}");
                if (url.Contains("getFriendModule", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"friendList\":[{\"bnetAccountName\":\"Buddy#8888\",\"bnetId\":\"friend-88\",\"customerToken\":\"tok-friend-88\",\"matchCnt\":15}]}}");
                if (url.Contains("/customer/queryMatchInfo", StringComparison.OrdinalIgnoreCase) &&
                    url.Contains("matchId=m-shared-1", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"nested\":{\"teammateList\":[{\"name\":\"Smoke#1234\",\"bnetId\":\"987654321\",\"customerToken\":\"cust-recovered-shared\",\"heroGuid\":\"207165582859042819\",\"roleType\":\"dps\"}],\"enemyList\":[{\"name\":\"Buddy#8888\",\"bnetId\":\"friend-88\",\"customerToken\":\"tok-friend-88\",\"heroGuid\":\"207165582859042819\"}]}}}");
                if (url.Contains("/customer/queryCard", StringComparison.OrdinalIgnoreCase) && url.Contains("cust-recovered-shared", StringComparison.Ordinal))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"name\":\"Smoke#1234\",\"bnetId\":\"987654321\"}}");
                if (url.Contains("/customer/queryCountInfo", StringComparison.OrdinalIgnoreCase) && url.Contains("cust-recovered-shared", StringComparison.Ordinal))
                    return (System.Net.HttpStatusCode.OK, realCountJson);
                if (url.Contains("/customer/queryMatchList", StringComparison.OrdinalIgnoreCase) && url.Contains("cust-recovered-shared", StringComparison.Ordinal))
                    return (System.Net.HttpStatusCode.OK, realListJson);
                return (System.Net.HttpStatusCode.NotFound, "{\"code\":404}");
            });

            using (var sharedRecoveryClient = new DashenStatsClient(Path.Combine(tempRoot, "SharedRecoveryDashen"), sharedRecoveryHandler))
            {
                var ovRecovered = sharedRecoveryClient.QueryPlayerOverviewAsync(
                    numericCred,
                    new DashenPlayerRequest { Self = true, GameMode = "sport", Page = 1 },
                    CancellationToken.None).GetAwaiter().GetResult();
                if (!string.IsNullOrEmpty(ovRecovered.Notice) ||
                    ovRecovered.CustomerToken != "cust-recovered-shared" ||
                    ovRecovered.RoleRanks.Count != 1 ||
                    sharedRecoveryClient.TryGetCachedSelfCustomerToken("987654321") != "cust-recovered-shared")
                    throw new InvalidOperationException($"Shared-match self recovery failed: tok={ovRecovered.CustomerToken}, notice={ovRecovered.Notice}");
            }

            // Iteration 1: Overview enrichments, multi-queue hero stats, match *Max flags, and match detail extras (DurationSec, bans, SelfHeroSwaps, Perks, HeroIcon, PartyGroup)
            const string iter1CountJson = "{\"code\":0,\"data\":{\"bnetId\":\"987654321\",\"guideCountData\":[{\"roleType\":\"healer\",\"lastRankInfo\":{\"rank_name\":\"Platinum\",\"rank_sub_tier\":5,\"rankScore\":395},\"maxRankInfo\":{\"rank_name\":\"Diamond\",\"rank_sub_tier\":4},\"matchSum\":67,\"winRate\":\"64.18\",\"kda\":3.45,\"maxWinningStreak\":7,\"coreCount\":12}],\"presetsSummaryData\":{\"matchSum\":40,\"matchWinSum\":26,\"matchLossSum\":14,\"winRate\":\"65.0\",\"aveKill\":16.5,\"aveAssist\":12.0,\"aveDeath\":4.5,\"aveHeroDamage\":7200,\"aveCure\":11500,\"aveResistDamage\":3100,\"aveFinalHit\":5.2,\"serverMapCountData\":{\"kill\":14.0,\"death\":5.0,\"damage\":6500,\"cure\":9800,\"resistDamage\":2800,\"maxKill\":38,\"maxDamage\":24500,\"maxCure\":31000,\"maxResistDamage\":14000}},\"recentMatchCount\":{\"roleType\":\"healer\",\"winRate\":\"70.0\",\"aveKill\":17.2,\"aveAssist\":13.4,\"aveDamage\":7600,\"aveCure\":12200,\"aveResistDamage\":3300},\"frequentHeroIds\":[\"207165582859042819\"],\"userProvinceRankList\":[{\"province\":\"广东\",\"areaName\":\"深圳\",\"heroGuid\":\"207165582859042819\",\"rankNum\":18,\"score\":4120,\"title\":\"省级百强\"}],\"gameAction\":{\"like\":25,\"endorse\":14},\"presetsHeroUseSummaryList\":[{\"heroGuid\":\"207165582859042819\",\"matchSum\":10,\"winSum\":6,\"winRate\":\"60.0\",\"gameTime\":3600,\"heroLevel\":25,\"heroRankInfo\":{\"rank_name\":\"Master\",\"rank_sub_tier\":3},\"statAveCount\":{\"aveKill\":18.5,\"aveAssist\":4.0,\"aveDeath\":5.2,\"aveHeroDamage\":8500,\"aveCure\":120,\"aveResistDamage\":300},\"statPerTenMinCount\":{\"kill\":20.5,\"assist\":4.4,\"death\":5.8,\"heroDamage\":9444,\"cure\":133,\"resistDamage\":333}}],\"openHeroUseSummaryList\":[{\"heroGuid\":\"207165582859042819\",\"matchSum\":4,\"winSum\":3,\"winRate\":\"75.0\",\"gameTime\":1200,\"statAveCount\":{\"aveKill\":15.0,\"aveDeath\":4.0,\"aveHeroDamage\":7000}}],\"v6HeroUseSummaryList\":[{\"heroGuid\":\"207165582859042819\",\"matchSum\":2,\"winSum\":1,\"winRate\":\"50.0\",\"gameTime\":600}]}}";
            const string iter1ListJson = "{\"code\":0,\"data\":[{\"matchId\":\"m-i1-1\",\"mapGuid\":\"576460752303424195\",\"heroGuid\":\"207165582859042819\",\"matchRet\":1,\"gameMode\":\"SportPreset\",\"instanceType\":\"IT_RANKED\",\"beginTs\":1760009000000,\"gameTimeSec\":720,\"killMax\":true,\"heroDamageMax\":true,\"cureMax\":false,\"resistDamageMax\":true}]}";
            const string iter1DetailJson = "{\"code\":0,\"data\":{\"mapGuid\":\"576460752303424195\",\"gameMode\":\"SportPreset\",\"matchRet\":1,\"teamScore\":2,\"opponentScore\":1,\"beginTs\":1760009000000,\"gameTimeSec\":720,\"teamBanHeroGuids\":[\"207165582859042819\"],\"enemyBanHeroGuids\":[\"207165582859042819\"],\"heroList\":[{\"heroId\":\"207165582859042819\",\"userTimeSec\":540,\"useTimeRate\":\"75.00\"}],\"teammateList\":[{\"name\":\"MateA#1\",\"bnetId\":\"b1\",\"customerToken\":\"c1\",\"heroGuid\":\"207165582859042819\",\"heroIcon\":\"https://img.example/h1.png\",\"friendBnetIds\":[\"b2\"],\"perks\":[{\"guid\":\"pk-1\",\"perkLevel\":2,\"name\":\"疾风骤雨\"}],\"kill\":22,\"death\":4,\"heroDamage\":9800},{\"name\":\"MateB#2\",\"bnetId\":\"b2\",\"customerToken\":\"c2\",\"heroGuid\":\"207165582859042819\",\"friendBnetIds\":[\"b1\"],\"kill\":18,\"death\":5,\"heroDamage\":8200},{\"name\":\"SoloC#3\",\"bnetId\":\"b3\",\"customerToken\":\"c3\",\"heroGuid\":\"207165582859042819\",\"kill\":12,\"death\":6,\"heroDamage\":5100}],\"enemyList\":[{\"name\":\"EnemyA#1\",\"bnetId\":\"e1\",\"customerToken\":\"ce1\",\"heroGuid\":\"207165582859042819\",\"kill\":14,\"death\":7,\"heroDamage\":6400}]}}";

            using (var i1CountDoc = JsonDocument.Parse(iter1CountJson))
            using (var i1ListDoc = JsonDocument.Parse(iter1ListJson))
            using (var i1DetailDoc = JsonDocument.Parse(iter1DetailJson))
            {
                var ovI1 = DashenStatsClient.ParsePlayerOverview(
                    "Iter1#1234", "cust-i1", "sport", "",
                    null, i1CountDoc.RootElement, i1ListDoc.RootElement);
                if (ovI1.RoleRanks.Count != 1 ||
                    Math.Abs(ovI1.RoleRanks[0].Kda - 3.45) > 0.01 ||
                    ovI1.RoleRanks[0].MaxWinStreak != 7 ||
                    ovI1.RoleRanks[0].CoreCount != 12)
                    throw new InvalidOperationException("Iteration 1 RoleRank enrichments (Kda/MaxWinStreak/CoreCount) failed.");

                if (ovI1.Summary == null ||
                    ovI1.Summary.QueueSource != "preset" ||
                    Math.Abs(ovI1.Summary.ServerDamage - 6500.0) > 0.1 ||
                    ovI1.Summary.MaxKill != 38 ||
                    ovI1.Summary.MaxDamage != 24500 ||
                    ovI1.RecentForm == null ||
                    ovI1.RecentForm.RoleName != "支援" ||
                    Math.Abs(ovI1.RecentForm.WinRate - 70.0) > 0.1 ||
                    ovI1.FrequentHeroes.Count != 1 || ovI1.FrequentHeroes[0].HeroName != "猎空" ||
                    ovI1.ProvinceRanks.Count != 1 || ovI1.ProvinceRanks[0].Province != "广东" || ovI1.ProvinceRanks[0].RankNum != 18 ||
                    !ovI1.SocialStats.TryGetValue("like", out var likeCnt) || likeCnt != 25)
                    throw new InvalidOperationException("Iteration 1 Overview enrichments (Summary/RecentForm/FrequentHeroes/ProvinceRanks/SocialStats) failed.");

                if (ovI1.HeroStats.Count != 3 ||
                    !ovI1.HeroStats.Any(h => h.QueueType == "preset") ||
                    !ovI1.HeroStats.Any(h => h.QueueType == "open") ||
                    !ovI1.HeroStats.Any(h => h.QueueType == "v6"))
                    throw new InvalidOperationException($"Iteration 1 multi-queue HeroStats retention failed: count={ovI1.HeroStats.Count}");

                var presetTracer = ovI1.HeroStats.First(h => h.QueueType == "preset");
                if (presetTracer.HeroLevel != 25 ||
                    presetTracer.HeroRankText != "大师 3" ||
                    Math.Abs(presetTracer.AveKills - 18.5) > 0.01 ||
                    Math.Abs(presetTracer.Per10Kills - 20.5) > 0.01 ||
                    Math.Abs(presetTracer.Per10HeroDamage - 9444.0) > 0.1)
                    throw new InvalidOperationException("Iteration 1 HeroStat Ave*/Per10*/HeroLevel/HeroRankText verification failed.");

                if (ovI1.Matches.Count != 1 ||
                    !ovI1.Matches[0].KillMax ||
                    !ovI1.Matches[0].HeroDamageMax ||
                    ovI1.Matches[0].CureMax ||
                    !ovI1.Matches[0].ResistDamageMax)
                    throw new InvalidOperationException("Iteration 1 MatchSummary *Max flags verification failed.");

                var detI1 = DashenStatsClient.ParseMatchDetail("m-i1-1", i1DetailDoc.RootElement, "sport", "c1");
                if (detI1.DurationSec != 720 ||
                    detI1.TeamBanHeroes.Count != 1 || detI1.TeamBanHeroes[0] != "猎空" ||
                    detI1.EnemyBanHeroes.Count != 1 || detI1.EnemyBanHeroes[0] != "猎空" ||
                    detI1.SelfHeroSwaps.Count != 1 || detI1.SelfHeroSwaps[0].HeroName != "猎空" || detI1.SelfHeroSwaps[0].UseTimeSec != 540 ||
                    detI1.Allies.Count != 3 ||
                    detI1.Allies[0].HeroIcon != "https://img.example/h1.png" ||
                    detI1.Allies[0].Perks.Count != 1 || detI1.Allies[0].Perks[0].Name != "疾风骤雨" ||
                    detI1.Allies[0].PartyGroup != 1 ||
                    detI1.Allies[1].PartyGroup != 1 ||
                    detI1.Allies[2].PartyGroup != 0 ||
                    detI1.Enemies.Count != 1 || detI1.Enemies[0].PartyGroup != 0)
                    throw new InvalidOperationException("Iteration 1 MatchDetail extras (DurationSec/Bans/SelfHeroSwaps/Perks/HeroIcon/PartyGroup) verification failed.");
            }

            // Iteration 2: ParseShareReport, ParseFriendAwards, ParseHeroBillboard, ParseProvinceRank, and ClearAllCaches
            const string iter2ShareJson = "{\"code\":0,\"data\":{\"dateRange\":\"2026-12-09 ~ 2026-12-16\",\"user\":{\"name\":\"Iter2#1234\",\"icon\":\"https://img.example/u2.png\"},\"overview\":{\"matchSum\":20,\"winSum\":13,\"loseSum\":7,\"winRate\":0.65,\"aveKill\":18.4,\"aveDeath\":4.6,\"aveAssist\":9.2,\"aveDamage\":8400,\"aveCure\":5100,\"aveResistDamage\":2900},\"daily\":[{\"date\":\"12-15\",\"winCnt\":4,\"loseCnt\":2,\"drawCnt\":1,\"matchCnt\":7,\"winRate\":\"57.1\"}],\"heroTop3\":[{\"heroGuid\":\"207165582859042819\",\"heroIcon\":\"https://img.example/tracer.png\",\"matchSum\":12,\"winSum\":9,\"winRate\":\"75.0\",\"aveKill\":21.5,\"aveDeath\":4.2,\"aveDamage\":9200,\"aveCure\":0}],\"partners\":{\"best\":[{\"battleTag\":\"BestMate#111\",\"bnetId\":\"b-best\",\"customerToken\":\"tok-best\",\"games\":8,\"wins\":7,\"winRate\":0.875}],\"worst\":[{\"battleTag\":\"WorstMate#222\",\"bnetId\":\"b-worst\",\"games\":5,\"wins\":1,\"losses\":4}]},\"teamSizeList\":[{\"size\":2,\"games\":10,\"wins\":7,\"winRate\":0.7}],\"ratingDist\":[{\"label\":\"MVP\",\"count\":4,\"rate\":0.2}]}}";
            const string iter2FriendsAwardsJson = "{\"code\":0,\"data\":{\"customerTokenMap\":{\"f-1\":\"tok-f1\",\"f-3\":\"tok-f3\"},\"friendList\":[{\"bnetAccountName\":\"Alpha#1\",\"bnetId\":\"f-1\",\"matchCnt\":50,\"winMatchCnt\":35,\"winRatio\":0.7,\"matchTime\":120.5,\"maxWinningStreak\":9}],\"matchTimeFriend\":{\"bnetAccountName\":\"Alpha#1\",\"bnetId\":\"f-1\",\"matchTime\":120.5},\"winRatioFriend\":{\"bnetAccountName\":\"Beta#2\",\"bnetId\":\"f-2\",\"customerToken\":\"tok-f2\",\"winRatio\":0.785},\"maxWinningStreakFriend\":{\"bnetAccountName\":\"Gamma#3\",\"bnetId\":\"f-3\",\"maxWinningStreak\":11},\"rankLevelFriend\":{\"bnetAccountName\":\"Delta#4\",\"bnetId\":\"f-4\",\"rankInfo\":{\"rank_name\":\"Grandmaster\",\"rank_sub_tier\":\"2\"}}}}";
            const string iter2HeroBillboardJson = "{\"code\":0,\"data\":{\"list\":[{\"heroGuid\":\"207165582859042819\",\"heroIcon\":\"https://img.example/tracer.png\",\"rankNum\":12,\"score\":4580,\"rankTitle\":\"省级十强\",\"areaName\":\"上海\",\"winRate\":0.682,\"games\":44,\"updateTime\":\"2026-12-16 12:00\"}]}}";
            const string iter2ProvinceRankJson = "{\"code\":0,\"data\":{\"selfEntry\":{\"rankNum\":18,\"battleTag\":\"Iter2#1234\",\"bnetId\":\"987654321\",\"customerToken\":\"cust-self-2\",\"heroGuid\":\"207165582859042819\",\"score\":4120,\"areaName\":\"深圳\",\"rankInfo\":{\"rank_name\":\"Master\",\"rank_sub_tier\":\"1\"},\"winRate\":0.64,\"games\":35},\"entries\":[{\"rankNum\":1,\"battleTag\":\"TopOne#001\",\"bnetId\":\"b-top1\",\"customerToken\":\"tok-top1\",\"heroGuid\":\"207165582859042819\",\"score\":4990,\"areaName\":\"广州\",\"rankInfo\":{\"rank_name\":\"Champion\",\"rank_sub_tier\":\"3\"},\"winRate\":0.79,\"games\":88}]}}";

            using (var sDoc = JsonDocument.Parse(iter2ShareJson))
            using (var faDoc = JsonDocument.Parse(iter2FriendsAwardsJson))
            using (var hbDoc = JsonDocument.Parse(iter2HeroBillboardJson))
            using (var prDoc = JsonDocument.Parse(iter2ProvinceRankJson))
            {
                var share = DashenStatsClient.ParseShareReport(sDoc.RootElement, "sport", "preset", "sevenDays");
                if (share.BattleTag != "Iter2#1234" || share.TotalGames != 20 || share.Wins != 13 || share.Losses != 7 ||
                    Math.Abs(share.WinRate - 65.0) > 0.1 ||
                    share.Daily.Count != 1 || share.Daily[0].Draws != 1 || share.Daily[0].Total != 7 ||
                    share.HeroTop3.Count != 1 || share.HeroTop3[0].HeroName != "猎空" || share.HeroTop3[0].RoleName != "输出" ||
                    share.BestPartners.Count != 1 || share.BestPartners[0].Losses != 1 || Math.Abs(share.BestPartners[0].WinRate - 87.5) > 0.1 ||
                    share.WorstPartners.Count != 1 || share.WorstPartners[0].BattleTag != "WorstMate#222" ||
                    share.TeamSizes.Count != 1 || share.TeamSizes[0].SizeLabel != "2排" ||
                    share.RatingDist.Count != 1 || share.RatingDist[0].Label != "MVP" || Math.Abs(share.RatingDist[0].Rate - 20.0) > 0.1)
                    throw new InvalidOperationException("Iteration 2 ParseShareReport verification failed.");

                var awards = DashenStatsClient.ParseFriendAwards(faDoc.RootElement);
                if (awards.Count != 4 ||
                    awards[0].AwardKey != "matchTime" || awards[0].AwardTitle != "肝帝之王" || awards[0].CustomerToken != "tok-f1" || awards[0].ValueText != "2 小时" ||
                    awards[1].AwardKey != "winRatio" || awards[1].AwardTitle != "胜率之星" || awards[1].ValueText != "78.5%" ||
                    awards[2].AwardKey != "maxWinningStreak" || awards[2].AwardTitle != "连胜达人" || awards[2].CustomerToken != "tok-f3" || awards[2].ValueText != "11 连胜" ||
                    awards[3].AwardKey != "rankLevel" || awards[3].AwardTitle != "段位天花板" || awards[3].ValueText != "宗师 2")
                    throw new InvalidOperationException("Iteration 2 ParseFriendAwards verification failed.");

                var hb = DashenStatsClient.ParseHeroBillboard(hbDoc.RootElement, "cust-hb-1");
                if (hb.CustomerToken != "cust-hb-1" || hb.Items.Count != 1 ||
                    hb.Items[0].HeroName != "猎空" || hb.Items[0].RoleName != "输出" ||
                    hb.Items[0].RankNum != 12 || hb.Items[0].Score != 4580 ||
                    hb.Items[0].RankTitle != "省级十强" || hb.Items[0].AreaName != "上海" ||
                    Math.Abs(hb.Items[0].WinRate - 68.2) > 0.1 || hb.Items[0].Games != 44)
                    throw new InvalidOperationException("Iteration 2 ParseHeroBillboard verification failed.");

                var pr = DashenStatsClient.ParseProvinceRank(prDoc.RootElement, "广东", "preset");
                if (pr.Province != "广东" || pr.RoleType != "preset" ||
                    pr.SelfEntry == null || pr.SelfEntry.RankNum != 18 || pr.SelfEntry.HeroName != "猎空" || pr.SelfEntry.RankText != "大师 1" ||
                    pr.Entries.Count != 1 || pr.Entries[0].BattleTag != "TopOne#001" || pr.Entries[0].RankText != "英杰 3")
                    throw new InvalidOperationException("Iteration 2 ParseProvinceRank verification failed.");
            }

            var iter2Handler = new MockDashenHttpHandler((req, _) =>
            {
                var url = req.RequestUri?.ToString() ?? string.Empty;
                if (url.Contains("share/getReport", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, iter2ShareJson);
                if (url.Contains("getFriendModule", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, iter2FriendsAwardsJson);
                if (url.Contains("customGetUserHeroBillboard", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, iter2HeroBillboardJson);
                if (url.Contains("queryProvinceRank", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, iter2ProvinceRankJson);
                if (url.Contains("queryMatchInfo", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"mapName\":\"漓江塔\",\"teammateList\":[],\"enemyList\":[]}}");
                return (System.Net.HttpStatusCode.NotFound, "{\"code\":404}");
            });

            using (var iter2Client = new DashenStatsClient(Path.Combine(tempRoot, "Iter2CacheDashen"), iter2Handler))
            {
                var s1 = iter2Client.QueryShareReportAsync(numericCred, "sport", "preset", "sevenDays", CancellationToken.None).GetAwaiter().GetResult();
                var s2 = iter2Client.QueryShareReportAsync(numericCred, "sport", "preset", "sevenDays", CancellationToken.None).GetAwaiter().GetResult();
                if (s1.FromCache || !s2.FromCache)
                    throw new InvalidOperationException("Iteration 2 QueryShareReportAsync cache hit verification failed.");

                var fSort = iter2Client.QueryFriendsAsync(numericCred, "sport", "24", "win_ratio", CancellationToken.None).GetAwaiter().GetResult();
                if (fSort.SortKey != "win_ratio" || fSort.Awards.Count != 4)
                    throw new InvalidOperationException("Iteration 2 QueryFriendsAsync sortKey & Awards verification failed.");

                var hbNoTok = iter2Client.QueryHeroBillboardAsync(numericCred, string.Empty, CancellationToken.None).GetAwaiter().GetResult();
                if (hbNoTok.Items.Count != 0 || string.IsNullOrWhiteSpace(hbNoTok.Notice))
                    throw new InvalidOperationException("Iteration 2 QueryHeroBillboardAsync missing-token fallback failed.");

                var hb1 = iter2Client.QueryHeroBillboardAsync(numericCred, "cust-hb-1", CancellationToken.None).GetAwaiter().GetResult();
                var hb2 = iter2Client.QueryHeroBillboardAsync(numericCred, "cust-hb-1", CancellationToken.None).GetAwaiter().GetResult();
                if (hb1.FromCache || !hb2.FromCache)
                    throw new InvalidOperationException("Iteration 2 QueryHeroBillboardAsync cache hit verification failed.");

                var pr1 = iter2Client.QueryProvinceRankAsync(numericCred, "preset", "全国", CancellationToken.None).GetAwaiter().GetResult();
                var pr2 = iter2Client.QueryProvinceRankAsync(numericCred, "preset", "全国", CancellationToken.None).GetAwaiter().GetResult();
                if (pr1.FromCache || !pr2.FromCache || pr1.Province != "全国")
                    throw new InvalidOperationException("Iteration 2 QueryProvinceRankAsync cache hit verification failed.");

                _ = iter2Client.QueryMatchDetailAsync(numericCred, "cust-hb-1", "m-cache-clear-1", "sport", CancellationToken.None).GetAwaiter().GetResult();
                iter2Client.TripBlocked403ForTest();
                var (memCleared, diskCleared) = iter2Client.ClearAllCaches();
                if (memCleared < 5 || diskCleared < 1 || !iter2Client.GetGuardState().Blocked403)
                    throw new InvalidOperationException($"Iteration 2 ClearAllCaches failed: mem={memCleared}, disk={diskCleared}, blocked403={iter2Client.GetGuardState().Blocked403}");
            }

            // Iteration 3: Security & correctness regression checks
            // (1) Viewing another player's match detail must NOT poison _selfCustomerTokenCache[cred.RoleId] via p.IsSelf
            var iter3DetailHandler = new MockDashenHttpHandler((req, _) =>
            {
                var url = req.RequestUri?.ToString() ?? string.Empty;
                if (url.Contains("matchId=m-other-only", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"mapName\":\"漓江塔\",\"teammateList\":[{\"battleTag\":\"Other#777\",\"bnetId\":\"other-777\",\"customerToken\":\"cust-other-777\",\"heroName\":\"Tracer\",\"isSelf\":true}],\"enemyList\":[]}}");
                if (url.Contains("matchId=m-has-self-id", StringComparison.OrdinalIgnoreCase))
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"mapName\":\"漓江塔\",\"teammateList\":[{\"battleTag\":\"Other#777\",\"bnetId\":\"other-777\",\"customerToken\":\"cust-other-777\",\"heroName\":\"Tracer\",\"isSelf\":true}],\"enemyList\":[{\"battleTag\":\"Smoke#1234\",\"bnetId\":\"987654321\",\"customerToken\":\"cust-true-self\",\"heroName\":\"Ana\"}]}}");
                return (System.Net.HttpStatusCode.NotFound, "{\"code\":404}");
            });
            using (var iter3Client = new DashenStatsClient(Path.Combine(tempRoot, "Iter3HardeningDashen"), iter3DetailHandler))
            {
                _ = iter3Client.QueryMatchDetailAsync(numericCred, "cust-other-777", "m-other-only", "sport", CancellationToken.None).GetAwaiter().GetResult();
                if (iter3Client.TryGetCachedSelfCustomerToken(numericCred.RoleId) != null)
                    throw new InvalidOperationException("Regression 1a failed: viewing another player's match detail poisoned _selfCustomerTokenCache.");

                _ = iter3Client.QueryMatchDetailAsync(numericCred, "cust-other-777", "m-has-self-id", "sport", CancellationToken.None).GetAwaiter().GetResult();
                if (iter3Client.TryGetCachedSelfCustomerToken(numericCred.RoleId) != "cust-true-self")
                    throw new InvalidOperationException("Regression 1b failed: matching cred.RoleId did not harvest true self CustomerToken.");

                // 切号后应重新按当前角色解析磁盘中的对局，延续本人身份校验。
                var detailCalls = iter3DetailHandler.CallCount;
                iter3Client.ClearAuthCaches();
                if (iter3Client.TryGetCachedSelfCustomerToken(numericCred.RoleId) != null)
                    throw new InvalidOperationException("切号未清除本人令牌。");
                foreach (var matchId in new[] { "m-other-only", "m-has-self-id" })
                    _ = iter3Client.QueryMatchDetailAsync(numericCred, "cust-other-777", matchId, "sport").GetAwaiter().GetResult();
                if (iter3DetailHandler.CallCount != detailCalls ||
                    iter3Client.TryGetCachedSelfCustomerToken(numericCred.RoleId) != "cust-true-self")
                    throw new InvalidOperationException("切号后未能从磁盘缓存重新识别本人。");

                // (4) ClearAllCaches must clear _selfCustomerTokenCache while preserving Blocked403
                iter3Client.TripBlocked403ForTest();
                var (i3Mem, _) = iter3Client.ClearAllCaches();
                if (i3Mem < 3 ||
                    iter3Client.TryGetCachedSelfCustomerToken(numericCred.RoleId) != null ||
                    !iter3Client.GetGuardState().Blocked403)
                    throw new InvalidOperationException("Regression 4 failed: ClearAllCaches did not clear _selfCustomerTokenCache or lost Blocked403.");
            }

            // (2) GetDouble NaN/Infinity safety and "0.8%" rate scaling
            using (var numDoc = JsonDocument.Parse("{\"nanStr\":\"NaN\",\"infStr\":\"Infinity\",\"negInfStr\":\"-Infinity\",\"okVal\":\"12.5\"}"))
            {
                var rootNum = numDoc.RootElement;
                if (DashenStatsClient.GetDouble(rootNum, "nanStr") != 0 ||
                    DashenStatsClient.GetDouble(rootNum, 42.0, "infStr") != 42.0 ||
                    DashenStatsClient.GetDouble(rootNum, -1.0, "negInfStr") != -1.0 ||
                    Math.Abs(DashenStatsClient.GetDouble(rootNum, "okVal") - 12.5) > 0.001)
                    throw new InvalidOperationException("Regression 2a failed: GetDouble accepted non-finite value or broke finite parse.");
            }
            using (var pctShareDoc = JsonDocument.Parse("{\"code\":0,\"data\":{\"overview\":{\"matchSum\":125,\"winSum\":1,\"winRate\":\"0.8%\",\"aveKill\":\"NaN\"},\"heroTop3\":[{\"heroGuid\":\"207165582859042819\",\"matchSum\":10,\"winSum\":6,\"winRate\":\"0.6\"}]}}"))
            {
                var pctShare = DashenStatsClient.ParseShareReport(pctShareDoc.RootElement, "sport", "preset", "sevenDays");
                if (Math.Abs(pctShare.WinRate - 0.8) > 0.01 ||
                    !double.IsFinite(pctShare.AveKills) || pctShare.AveKills != 0 ||
                    pctShare.HeroTop3.Count != 1 || Math.Abs(pctShare.HeroTop3[0].WinRate - 60.0) > 0.01)
                    throw new InvalidOperationException($"Regression 2b failed: WinRate={pctShare.WinRate}, AveKills={pctShare.AveKills}");
            }

            // (3) ExtractMatchDetailRoot must NOT hoist enemy player's heroList to SelfHeroSwaps; plus object items in bans/frequentHeroIds & extreme billboard timestamp
            const string enemyHeroListDetailJson = "{\"code\":0,\"data\":{\"mapName\":\"漓江塔\",\"teamBanHeroGuids\":[{\"heroGuid\":\"207165582859042819\"}],\"teammateList\":[{\"battleTag\":\"Ally#1\",\"bnetId\":\"a1\",\"heroGuid\":\"207165582859042819\"}],\"enemyList\":[{\"battleTag\":\"Enemy#1\",\"bnetId\":\"e1\",\"heroGuid\":\"207165582859042819\",\"heroList\":[{\"heroGuid\":\"207165582859042819\",\"userTimeSec\":300,\"useTimeRate\":0.5}]}]}}";
            using (var ehlDoc = JsonDocument.Parse(enemyHeroListDetailJson))
            {
                var detNoHoist = DashenStatsClient.ParseMatchDetail("m-no-hoist", ehlDoc.RootElement, "sport", "c-a1");
                if (detNoHoist.SelfHeroSwaps.Count != 0 ||
                    detNoHoist.TeamBanHeroes.Count != 1 || detNoHoist.TeamBanHeroes[0] != "猎空")
                    throw new InvalidOperationException($"Regression 3 failed: SelfHeroSwaps={detNoHoist.SelfHeroSwaps.Count}, TeamBans={detNoHoist.TeamBanHeroes.Count}");
            }
            using (var edgeCountDoc = JsonDocument.Parse("{\"code\":0,\"data\":{\"frequentHeroIds\":[{\"heroGuid\":\"207165582859042819\"}]}}"))
            using (var edgeHbDoc = JsonDocument.Parse("{\"code\":0,\"data\":{\"list\":[{\"heroGuid\":\"207165582859042819\",\"updateTime\":\"999999999999999999\"}]}}"))
            {
                var ovEdge = DashenStatsClient.ParsePlayerOverview("Edge#1", "c-e", "sport", "", null, edgeCountDoc.RootElement, null);
                var hbEdge = DashenStatsClient.ParseHeroBillboard(edgeHbDoc.RootElement, "c-e");
                if (ovEdge.FrequentHeroes.Count != 1 || ovEdge.FrequentHeroes[0].HeroName != "猎空" ||
                    hbEdge.Items.Count != 1 || hbEdge.Items[0].UpdatedAtText != "999999999999999999")
                    throw new InvalidOperationException("Regression edge-case (frequentHeroIds object / huge timestamp) failed.");
            }

            // Regression: Iteration 4 (decimal hours gameTime, numeric stat GUIDs, share report numeric dateRange/gameTimeMs,
            // match player *Max flags, friend rankInfo & minutes, 6v6 historical rank fallback & 24h cache, open-player-window)
            const string regCardHoursJson = "{\"code\":0,\"data\":{\"battleTag\":\"Hours#1\",\"gameTime\":\"333.74\",\"endorsementLevel\":4}}";
            const string regGuidStatsJson = "{\"code\":0,\"data\":{\"presetsHeroUseSummaryList\":[{\"heroGuid\":\"207165582859042819\",\"matchSum\":10,\"gameTime\":3600,\"statAveCount\":{\"603482350067646495\":16.2,\"603482350067648392\":5.1,\"603482350067646506\":4.3,\"603482350067647671\":7800,\"603482350067646913\":210,\"603482350067648397\":450},\"statPerTenMinCount\":{\"603482350067646495\":19.5,\"603482350067648392\":6.0,\"603482350067646506\":5.2,\"603482350067647671\":9100,\"603482350067646913\":250,\"603482350067648397\":520}}]}}";
            using (var rCardDoc = JsonDocument.Parse(regCardHoursJson))
            using (var rGuidDoc = JsonDocument.Parse(regGuidStatsJson))
            {
                var ovGuid = DashenStatsClient.ParsePlayerOverview("Hours#1", "c-h1", "sport", "", rCardDoc.RootElement, rGuidDoc.RootElement, null);
                if (ovGuid.GameTimeText != "333.7小时" || ovGuid.EndorsementLevel != "4" ||
                    ovGuid.HeroStats.Count != 1 ||
                    Math.Abs(ovGuid.HeroStats[0].AveKills - 16.2) > 0.01 ||
                    Math.Abs(ovGuid.HeroStats[0].AveAssists - 5.1) > 0.01 ||
                    Math.Abs(ovGuid.HeroStats[0].AveDeaths - 4.3) > 0.01 ||
                    Math.Abs(ovGuid.HeroStats[0].AveHeroDamage - 7800.0) > 0.1 ||
                    Math.Abs(ovGuid.HeroStats[0].AveHealing - 210.0) > 0.1 ||
                    Math.Abs(ovGuid.HeroStats[0].AveResistDamage - 450.0) > 0.1 ||
                    Math.Abs(ovGuid.HeroStats[0].Per10Kills - 19.5) > 0.01 ||
                    Math.Abs(ovGuid.HeroStats[0].Per10Assists - 6.0) > 0.01 ||
                    Math.Abs(ovGuid.HeroStats[0].Per10Deaths - 5.2) > 0.01 ||
                    Math.Abs(ovGuid.HeroStats[0].Per10HeroDamage - 9100.0) > 0.1 ||
                    Math.Abs(ovGuid.HeroStats[0].Per10Healing - 250.0) > 0.1 ||
                    Math.Abs(ovGuid.HeroStats[0].Per10ResistDamage - 520.0) > 0.1)
                    throw new InvalidOperationException($"Iteration 4 queryCard decimal hours or numeric stat GUID mapping failed: gameTime={ovGuid.GameTimeText}");
            }

            const string regShareNumJson = "{\"code\":0,\"data\":{\"dateRange\":{\"start\":1797236170878,\"end\":1797840970878},\"overview\":{\"matchSum\":10,\"winSum\":6,\"loseSum\":4,\"gameTimeMs\":7250400},\"heroTop3\":[{\"heroGuid\":\"207165582859042819\",\"matchSum\":5,\"winSum\":3,\"gameTimeSeconds\":2400}],\"partners\":{\"best\":[{\"battleTag\":\"RateOnly#1\",\"games\":10,\"winRate\":0.7}]}}}";
            using (var rShareDoc = JsonDocument.Parse(regShareNumJson))
            {
                var shNum = DashenStatsClient.ParseShareReport(rShareDoc.RootElement, "sport", "preset", "sevenDays");
                if (!shNum.DateRange.Contains(" ~ ", StringComparison.Ordinal) || shNum.DateRange.Contains("1797", StringComparison.Ordinal) ||
                    shNum.GameTimeSec != 7250 ||
                    shNum.HeroTop3.Count != 1 || shNum.HeroTop3[0].PlayTimeSec != 2400 ||
                    shNum.BestPartners.Count != 1 || shNum.BestPartners[0].Wins != 7 || shNum.BestPartners[0].Losses != 3)
                    throw new InvalidOperationException($"Iteration 4 ParseShareReport numeric dateRange/gameTimeMs/partner failed: range={shNum.DateRange}, sec={shNum.GameTimeSec}");
            }

            const string regMatchMaxJson = "{\"code\":0,\"data\":{\"mapName\":\"国王大道\",\"teammateList\":[{\"battleTag\":\"MaxP#1\",\"customerToken\":\"c-max\",\"heroName\":\"Reinhardt\",\"role\":\"tank\",\"killMax\":true,\"heroDamageMax\":true,\"cureMax\":false,\"resistDamageMax\":true,\"damageTaken\":15000.0,\"healingTaken\":12000.6}],\"enemyList\":[]}}";
            using (var rDetDoc = JsonDocument.Parse(regMatchMaxJson))
            {
                var detMax = DashenStatsClient.ParseMatchDetail("m-max-1", rDetDoc.RootElement, "sport", "c-max");
                if (detMax.Allies.Count != 1 || !detMax.Allies[0].KillMax || !detMax.Allies[0].HeroDamageMax ||
                    detMax.Allies[0].CureMax || !detMax.Allies[0].ResistDamageMax ||
                    detMax.Allies[0].DamageTaken != 15000 || detMax.Allies[0].HealingTaken != 12001)
                    throw new InvalidOperationException("Iteration 4 ParseMatchDetail player *Max or taken stats failed.");
            }

            var rankProbeCalls = 0;
            var rankHandler = new MockDashenHttpHandler((req, _) =>
            {
                var url = req.RequestUri?.ToString() ?? string.Empty;
                if (url.Contains("queryCountInfo", StringComparison.OrdinalIgnoreCase))
                {
                    rankProbeCalls++;
                    if (url.Contains("season=24", StringComparison.OrdinalIgnoreCase))
                    {
                        if (url.Contains("token=c-open-fb", StringComparison.OrdinalIgnoreCase))
                            return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"guideCountData\":[{\"roleType\":\"open\",\"lastRankInfo\":{\"rank_name\":\"Platinum\",\"rank_sub_tier\":5}}]}}");
                        if (url.Contains("token=c-hero-hit", StringComparison.OrdinalIgnoreCase))
                            return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"guideCountData\":[{\"roleType\":\"damage\",\"lastRankInfo\":{\"rank_name\":\"Diamond\",\"rank_sub_tier\":2}},{\"roleType\":\"open\",\"lastRankInfo\":{\"rank_name\":\"Gold\",\"rank_sub_tier\":1}}]}}");
                    }
                    return (System.Net.HttpStatusCode.OK, "{\"code\":0,\"data\":{\"guideCountData\":[]}}");
                }
                return (System.Net.HttpStatusCode.NotFound, "{\"code\":404}");
            });
            using (var rankClient = new DashenStatsClient(Path.Combine(tempRoot, "RankProbeDashen"), rankHandler))
            {
                var rReq = new DashenMatchRanksRequest
                {
                    MatchId = "m-6v6-1",
                    GameMode = "sport",
                    Is6v6OrOpen = true,
                    Players =
                    [
                        new DashenMatchRankTargetDto { CustomerToken = "c-open-fb", RoleName = "开放职责", HeroName = "猎空" },
                        new DashenMatchRankTargetDto { CustomerToken = "c-hero-hit", RoleName = "开放职责", HeroName = "猎空" }
                    ]
                };
                var mr1 = rankClient.QueryMatchRanksAsync(numericCred, rReq, CancellationToken.None).GetAwaiter().GetResult();
                var callsAfterFirst = rankProbeCalls;
                var mr2 = rankClient.QueryMatchRanksAsync(numericCred, rReq, CancellationToken.None).GetAwaiter().GetResult();
                if (mr1.FetchedCount != 2 || mr1.FromCacheCount != 0 ||
                    !mr1.Ranks.TryGetValue("c-open-fb", out var openRank) || openRank.RankText != "白金 5" || openRank.RankSeason != "24" ||
                    !mr1.Ranks.TryGetValue("c-hero-hit", out var heroRank) || heroRank.RankText != "钻石 2" || heroRank.RankSeason != "24" ||
                    mr2.FromCacheCount != 2 || mr2.FetchedCount != 0 || rankProbeCalls != callsAfterFirst)
                    throw new InvalidOperationException($"Iteration 4 QueryMatchRanksAsync 6v6 fallback or 24h cache failed: fetched={mr1.FetchedCount}, cached2={mr2.FromCacheCount}, calls1={callsAfterFirst}, calls2={rankProbeCalls}");
            }

            var openWinResp = http.PostAsync(
                server.BaseUrl + "api/dashen/open-player-window",
                new StringContent("{\"customerToken\":\"cust-win-1\",\"battleTag\":\"Win#123\",\"gameMode\":\"sport\",\"season\":\"24\"}", Encoding.UTF8, "application/json")).GetAwaiter().GetResult();
            openWinResp.EnsureSuccessStatusCode();
            if (capturedPlayerWindow == null || capturedPlayerWindow.CustomerToken != "cust-win-1" ||
                capturedPlayerWindow.BattleTag != "Win#123" || capturedPlayerWindow.Season != "24")
                throw new InvalidOperationException("Iteration 4 POST /api/dashen/open-player-window callback capture failed.");

            dashenClient.TripBlocked403ForTest();
            if (!dashenClient.GetGuardState().Blocked403)
                throw new InvalidOperationException("DashenStatsClient TripBlocked403ForTest failed.");

            var cacheClearHttp = http.PostAsync(
                server.BaseUrl + "api/dashen/cache-clear",
                new StringContent("{}", Encoding.UTF8, "application/json")).GetAwaiter().GetResult();
            cacheClearHttp.EnsureSuccessStatusCode();
            var cacheClearBody = cacheClearHttp.Content.ReadAsStringAsync().GetAwaiter().GetResult();
            if (!cacheClearBody.Contains("\"ok\":true", StringComparison.Ordinal))
                throw new InvalidOperationException($"Dashen cache-clear HTTP endpoint failed: {cacheClearBody}");

            var authStatus1 = http.GetStringAsync(server.BaseUrl + "api/dashen/auth-status").GetAwaiter().GetResult();
            if (!authStatus1.Contains("\"authorized\":true") || !authStatus1.Contains("\"blocked403\":true"))
                throw new InvalidOperationException($"Dashen auth-status check 1 unexpected: {authStatus1}");

            var manualSameResp = http.PostAsync(
                server.BaseUrl + "api/dashen/auth-manual",
                new StringContent("{\"roleId\":\"role-smoke-1\",\"token\":\"MANUAL_TOK_SAME\",\"dts\":2026,\"server\":1}", Encoding.UTF8, "application/json")).GetAwaiter().GetResult();
            manualSameResp.EnsureSuccessStatusCode();
            var authStatusSame = http.GetStringAsync(server.BaseUrl + "api/dashen/auth-status").GetAwaiter().GetResult();
            if (!authStatusSame.Contains("\"savedBattleTag\":\"Smoke#1234\"") || !authStatusSame.Contains("\"hasSelfCustomerToken\":true"))
                throw new InvalidOperationException($"Dashen auth-manual same-role preservation failed: {authStatusSame}");

            var manualResp = http.PostAsync(
                server.BaseUrl + "api/dashen/auth-manual",
                new StringContent("{\"roleId\":\"role-manual-2\",\"token\":\"MANUAL_TOK_2\",\"dts\":2026,\"server\":1}", Encoding.UTF8, "application/json")).GetAwaiter().GetResult();
            manualResp.EnsureSuccessStatusCode();

            var authStatus2 = http.GetStringAsync(server.BaseUrl + "api/dashen/auth-status").GetAwaiter().GetResult();
            if (!authStatus2.Contains("\"roleId\":\"role-manual-2\"") ||
                !authStatus2.Contains("\"savedBattleTag\":\"\"") ||
                !authStatus2.Contains("\"hasSelfCustomerToken\":false"))
                throw new InvalidOperationException($"Dashen auth-manual check failed: {authStatus2}");

            var clearResp = http.PostAsync(
                server.BaseUrl + "api/dashen/auth-clear",
                new StringContent("{}", Encoding.UTF8, "application/json")).GetAwaiter().GetResult();
            clearResp.EnsureSuccessStatusCode();

            var authStatus3 = http.GetStringAsync(server.BaseUrl + "api/dashen/auth-status").GetAwaiter().GetResult();
            if (!authStatus3.Contains("\"authorized\":false"))
                throw new InvalidOperationException($"Dashen auth-clear check failed: {authStatus3}");

            // 10. Clipboard-first temporary export defaults, cleanup helper, and HTTP endpoint
            var defaultExportReq = new ExportRequest();
            if (defaultExportReq.Mode != "target_size" || !defaultExportReq.OutputToClipboard)
                throw new InvalidOperationException($"ExportRequest defaults unexpected: Mode={defaultExportReq.Mode}, OutputToClipboard={defaultExportReq.OutputToClipboard}");

            var missingDirRemoved = FfmpegService.CleanupClipboardTempDir(Path.Combine(tempRoot, "no-such-temp-dir"));
            if (missingDirRemoved != 0)
                throw new InvalidOperationException($"CleanupClipboardTempDir missing dir expected 0, got {missingDirRemoved}");

            var dummyTempDir = Path.Combine(tempRoot, "clipboard-temp-test");
            Directory.CreateDirectory(dummyTempDir);
            File.WriteAllBytes(Path.Combine(dummyTempDir, "clip1.mp4"), [1, 2, 3]);
            File.WriteAllBytes(Path.Combine(dummyTempDir, "clip2.gif"), [4, 5]);
            var removedTempCount = FfmpegService.CleanupClipboardTempDir(dummyTempDir);
            if (removedTempCount != 2 || Directory.EnumerateFiles(dummyTempDir).Any())
                throw new InvalidOperationException($"CleanupClipboardTempDir failed: removed={removedTempCount}");

            var cleanupTempResp = http.PostAsync(
                server.BaseUrl + "api/export/cleanup-temp",
                new StringContent("{}", Encoding.UTF8, "application/json")).GetAwaiter().GetResult();
            cleanupTempResp.EnsureSuccessStatusCode();
            var cleanupTempBody = cleanupTempResp.Content.ReadAsStringAsync().GetAwaiter().GetResult();
            if (!cleanupTempBody.Contains("\"ok\":true", StringComparison.Ordinal))
                throw new InvalidOperationException($"POST /api/export/cleanup-temp unexpected: {cleanupTempBody}");

            var updateTestDir = Path.Combine(tempRoot, "update-test");
            Directory.CreateDirectory(updateTestDir);
            var updateSource = Path.Combine(updateTestDir, "download.exe");
            var updateTarget = Path.Combine(updateTestDir, "installed.exe");
            File.WriteAllText(updateSource, "new-version");
            File.WriteAllText(updateTarget, "old-version");
            ReplaceExecutable(updateSource, updateTarget);
            if (!File.Exists(updateSource) ||
                File.ReadAllText(updateTarget) != "new-version" ||
                File.Exists(updateTarget + ".bak"))
                throw new InvalidOperationException("Updater replacement smoke test failed.");

            var missingSource = Path.Combine(updateTestDir, "missing.exe");
            var rollbackThrew = false;
            try
            {
                ReplaceExecutable(missingSource, updateTarget);
            }
            catch (FileNotFoundException)
            {
                rollbackThrew = true;
            }
            if (!rollbackThrew ||
                File.ReadAllText(updateTarget) != "new-version" ||
                File.Exists(updateTarget + ".bak"))
                throw new InvalidOperationException("Updater replacement rollback smoke test failed.");

            var missingUpdatesRemoved = UpdateService.CleanupUpdatesDir(Path.Combine(tempRoot, "no-such-updates-dir"));
            if (missingUpdatesRemoved != 0)
                throw new InvalidOperationException($"CleanupUpdatesDir missing dir expected 0, got {missingUpdatesRemoved}");

            var dummyUpdatesDir = Path.Combine(tempRoot, "updates-cleanup-test");
            Directory.CreateDirectory(dummyUpdatesDir);
            File.WriteAllBytes(Path.Combine(dummyUpdatesDir, "OWCompanion-Lite.exe"), [1, 2, 3]);
            File.WriteAllBytes(Path.Combine(dummyUpdatesDir, "stale.download"), [4, 5]);
            var removedUpdatesCount = UpdateService.CleanupUpdatesDir(dummyUpdatesDir);
            if (removedUpdatesCount != 2 || Directory.EnumerateFiles(dummyUpdatesDir).Any())
                throw new InvalidOperationException($"CleanupUpdatesDir failed: removed={removedUpdatesCount}");

            // Real DownloadAsync -> SHA-256 verify -> File.Move regression test (catches open-stream lock bugs)
            var dlPayload = Encoding.UTF8.GetBytes("FAKE_OWCOMPANION_EXE_PAYLOAD_V131");
            var dlSha256 = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(dlPayload)).ToLowerInvariant();
            var dlDir = Path.Combine(tempRoot, "updates-download-test");
            using (var dlHandler = new MockDashenHttpHandler((req, _) => (System.Net.HttpStatusCode.OK, Encoding.UTF8.GetString(dlPayload))))
            using (var dlSvc = new UpdateService(dlDir, dlHandler))
            {
                var goodUpdate = new UpdateInfo(
                    "v1.3.1", "1.3.1", "notes", "OWCompanion-Lite.exe",
                    new Uri("https://example.invalid/OWCompanion-Lite.exe"),
                    $"sha256:{dlSha256}", dlPayload.Length, "1.3.0", "Lite");
                var dlPath = dlSvc.DownloadAsync(goodUpdate, null, CancellationToken.None).GetAwaiter().GetResult();
                if (!File.Exists(dlPath) ||
                    !File.ReadAllBytes(dlPath).SequenceEqual(dlPayload) ||
                    Directory.EnumerateFiles(dlDir, "*.download").Any())
                    throw new InvalidOperationException("UpdateService.DownloadAsync valid SHA-256 flow failed.");

                var badUpdate = goodUpdate with { AssetDigest = "sha256:0000000000000000000000000000000000000000000000000000000000000000" };
                var badThrew = false;
                try
                {
                    dlSvc.DownloadAsync(badUpdate, null, CancellationToken.None).GetAwaiter().GetResult();
                }
                catch (InvalidDataException)
                {
                    badThrew = true;
                }
                if (!badThrew || Directory.EnumerateFiles(dlDir, "*.download").Any())
                    throw new InvalidOperationException("UpdateService.DownloadAsync invalid SHA-256 rejection or cleanup failed.");
            }

            Console.WriteLine("SMOKE_TEST_PASSED");
            return 0;
        }
        finally
        {
            try { Directory.Delete(tempRoot, recursive: true); } catch { }
        }
    }

    private sealed class MockDashenHttpHandler : HttpMessageHandler
    {
        private readonly Func<HttpRequestMessage, string?, (System.Net.HttpStatusCode Status, string Body)> _responder;
        public int CallCount { get; private set; }

        public MockDashenHttpHandler(Func<string, (System.Net.HttpStatusCode Status, string Body)> responder) =>
            _responder = (req, _) => responder(req.RequestUri?.ToString() ?? string.Empty);

        public MockDashenHttpHandler(Func<HttpRequestMessage, string?, (System.Net.HttpStatusCode Status, string Body)> responder) =>
            _responder = responder;

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            CallCount++;
            var bodyText = request.Content != null ? await request.Content.ReadAsStringAsync(cancellationToken) : null;
            var (status, body) = _responder(request, bodyText);
            return new HttpResponseMessage(status)
            {
                Content = new StringContent(body, Encoding.UTF8, "application/json")
            };
        }
    }
}
