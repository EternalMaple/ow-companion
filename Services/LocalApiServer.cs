using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.VisualBasic.FileIO;
using OwPotgManager.Models;

namespace OwPotgManager.Services;

public sealed class LocalApiServer : IDisposable
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        NumberHandling = JsonNumberHandling.AllowReadingFromString
    };

    private readonly OverwatchConfigService _owConfig;
    private readonly MetadataStore _store;
    private readonly FfmpegService _ffmpeg;
    private readonly Func<string?, string?> _pickFolder;
    private readonly Func<string?, string?> _pickFile;
    private readonly Action<string[]> _copyFilesToClipboard;
    private readonly DashenCredentialStore _dashenStore;
    private readonly DashenStatsClient _dashenClient;
    private readonly bool _ownsDashenClient;
    private readonly Func<DashenCredential?> _openDashenAuth;
    private readonly Func<CancellationToken, Task<UpdateCheckResult>>? _checkForUpdate;
    private readonly Action<DashenPlayerWindowRequest>? _openPlayerWindow;
    private readonly HttpListener _listener = new();
    private readonly CancellationTokenSource _cts = new();
    private Task? _listenTask;

    public int Port { get; }
    public string BaseUrl => $"http://127.0.0.1:{Port}/";

    public LocalApiServer(
        OverwatchConfigService owConfig,
        MetadataStore store,
        FfmpegService ffmpeg,
        Func<string?, string?> pickFolder,
        Func<string?, string?> pickFile,
        Action<string[]> copyFilesToClipboard,
        DashenCredentialStore? dashenStore = null,
        DashenStatsClient? dashenClient = null,
        Func<DashenCredential?>? openDashenAuth = null,
        Func<CancellationToken, Task<UpdateCheckResult>>? checkForUpdate = null,
        Action<DashenPlayerWindowRequest>? openPlayerWindow = null)
    {
        _owConfig = owConfig;
        _store = store;
        _ffmpeg = ffmpeg;
        _pickFolder = pickFolder;
        _pickFile = pickFile;
        _copyFilesToClipboard = copyFilesToClipboard;
        _dashenStore = dashenStore ?? new DashenCredentialStore();
        _ownsDashenClient = dashenClient == null;
        _dashenClient = dashenClient ?? new DashenStatsClient();
        _openDashenAuth = openDashenAuth ?? (() => null);
        _checkForUpdate = checkForUpdate;
        _openPlayerWindow = openPlayerWindow;

        Port = FindFreePort();
        _listener.Prefixes.Add(BaseUrl);
    }

    public void Start()
    {
        _listener.Start();
        _listenTask = Task.Run(() => AcceptLoopAsync(_cts.Token));
    }

    private static int FindFreePort()
    {
        using var tcp = new TcpListener(IPAddress.Loopback, 0);
        tcp.Start();
        return ((IPEndPoint)tcp.LocalEndpoint).Port;
    }

    private async Task AcceptLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested && _listener.IsListening)
        {
            HttpListenerContext ctx;
            try
            {
                ctx = await _listener.GetContextAsync();
            }
            catch (Exception) when (ct.IsCancellationRequested || !_listener.IsListening)
            {
                break;
            }
            catch
            {
                continue;
            }

            _ = Task.Run(() => HandleContextAsync(ctx, ct), ct);
        }
    }

    private async Task HandleContextAsync(HttpListenerContext ctx, CancellationToken ct)
    {
        var req = ctx.Request;
        var res = ctx.Response;
        res.Headers.Add("Cache-Control", "no-store");

        try
        {
            var path = req.Url?.AbsolutePath ?? "/";
            var method = req.HttpMethod.ToUpperInvariant();

            if (method == "GET" && (path == "/" || path == "/index.html" || path == "/style.css" || path == "/app.js"))
            {
                await ServeEmbeddedStaticAsync(path == "/" ? "/index.html" : path, res, ct);
                return;
            }

            if ((method == "GET" || method == "HEAD") && path == "/media/video")
            {
                await ServeVideoRangeAsync(req, res, method == "HEAD", ct);
                return;
            }

            if (method == "GET" && path == "/media/thumb")
            {
                await ServeThumbnailAsync(req, res, ct);
                return;
            }

            await HandleApiAsync(method, path, req, res, ct);
        }
        catch (HttpListenerException)
        {
            // Client closed connection mid-stream (normal for video seeking)
        }
        catch (OperationCanceledException)
        {
            // Server shutting down
        }
        catch (Exception ex)
        {
            try
            {
                await WriteJsonAsync(res, 500, new { error = ex.Message }, ct);
            }
            catch
            {
                // Ignore response write failures after client abort
            }
        }
        finally
        {
            try { res.Close(); } catch { }
        }
    }

    private async Task HandleApiAsync(string method, string path, HttpListenerRequest req, HttpListenerResponse res, CancellationToken ct)
    {
        switch (method, path)
        {
            case ("GET", "/api/status"):
            {
                var settings = _store.GetSettings();
                var ff = FfmpegService.ResolveFfmpegPath(settings.CustomFfmpegPath);
                var includeVideos = string.Equals(req.QueryString["includeVideos"], "true", StringComparison.OrdinalIgnoreCase);
                var status = _owConfig.GetStatus(settings, ff, scanVideos: !includeVideos);
                using var updateSvc = new UpdateService();
                var response = new StatusResponse
                {
                    AppVersion = updateSvc.GetCurrentVersion(),
                    AppEdition = updateSvc.Edition,
                    Status = status,
                    Settings = settings,
                    Heroes = HeroParser.CanonicalHeroes,
                    Maps = HeroParser.AllMaps,
                    PresetTags = HeroParser.PresetTags,
                    Seasons = HeroParser.CnSeasons
                };
                if (includeVideos)
                {
                    // 视频库和顶部统计共用本次扫描，避免重复读取每个 MP4 的元数据。
                    response.Videos = LoadVideos(status.ActiveVideoPath, out var filteredOutCount);
                    response.FilteredOutCount = filteredOutCount;
                    status.VideoCount = response.Videos.Count;
                    status.TotalSizeBytes = response.Videos.Sum(video => video.SizeBytes);
                }
                await WriteJsonAsync(res, 200, response, ct);
                break;
            }
            case ("POST", "/api/update/check"):
            {
                if (_checkForUpdate != null)
                {
                    var checkResult = await _checkForUpdate(ct);
                    await WriteJsonAsync(res, 200, checkResult, ct);
                    return;
                }

                using var updateSvc = new UpdateService();
                var currentVersion = updateSvc.GetCurrentVersion();
                var edition = updateSvc.Edition;
                UpdateCheckResult fallbackResult;
                try
                {
                    var update = await updateSvc.CheckLatestAsync(ct);
                    fallbackResult = update == null
                        ? new UpdateCheckResult
                        {
                            Ok = true,
                            HasUpdate = false,
                            CurrentVersion = currentVersion,
                            Edition = edition,
                            LatestVersion = currentVersion,
                            Message = $"当前已是最新版本（v{currentVersion} · {edition}）"
                        }
                        : new UpdateCheckResult
                        {
                            Ok = true,
                            HasUpdate = true,
                            CurrentVersion = update.CurrentVersion,
                            Edition = update.Edition,
                            LatestVersion = update.Version,
                            TagName = update.TagName,
                            Message = $"发现新版本 {update.TagName}。"
                        };
                }
                catch (OperationCanceledException)
                {
                    fallbackResult = new UpdateCheckResult
                    {
                        Ok = false,
                        CurrentVersion = currentVersion,
                        Edition = edition,
                        Message = "已取消检查更新。"
                    };
                }
                catch (Exception ex)
                {
                    fallbackResult = new UpdateCheckResult
                    {
                        Ok = false,
                        CurrentVersion = currentVersion,
                        Edition = edition,
                        Message = $"检查更新失败：{ex.Message}"
                    };
                }
                await WriteJsonAsync(res, 200, fallbackResult, ct);
                break;
            }
            case ("GET", "/api/videos"):
            {
                var activePath = _owConfig.GetActiveVideoPath(_store.GetSettings());
                var videos = LoadVideos(activePath, out var filteredOutCount);
                await WriteJsonAsync(res, 200, new { videos, filteredOutCount }, ct);
                break;
            }
            case ("POST", "/api/videos/metadata"):
            {
                var body = await ReadJsonAsync<UpdateMetadataRequest>(req, ct);
                if (body == null || string.IsNullOrWhiteSpace(body.Id))
                {
                    await WriteJsonAsync(res, 400, new { error = "无效的视频 ID" }, ct);
                    return;
                }
                _store.SaveMetadata(body.Id, body.Metadata);
                await WriteJsonAsync(res, 200, new { ok = true }, ct);
                break;
            }
            case ("DELETE", "/api/videos"):
            {
                var name = req.QueryString["name"];
                var fullPath = ResolveSafeVideoPath(name);
                if (fullPath == null || !File.Exists(fullPath))
                {
                    await WriteJsonAsync(res, 404, new { error = "视频不存在" }, ct);
                    return;
                }
                SendToRecycleBin(fullPath);
                await WriteJsonAsync(res, 200, new { ok = true }, ct);
                break;
            }
            case ("POST", "/api/videos/batch-delete"):
            {
                var body = await ReadJsonAsync<BatchDeleteRequest>(req, ct);
                if (body?.Ids == null || body.Ids.Count == 0)
                {
                    await WriteJsonAsync(res, 400, new { error = "未选中任何视频" }, ct);
                    return;
                }
                var directory = _owConfig.GetActiveVideoPath(_store.GetSettings());
                var ids = body.Ids.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
                var deleted = 0;
                foreach (var id in ids)
                {
                    var fullPath = ResolveVideoPath(directory, id);
                    if (fullPath == null || !File.Exists(fullPath)) continue;
                    try
                    {
                        SendToRecycleBin(fullPath);
                        deleted++;
                    }
                    catch (OperationCanceledException)
                    {
                        break;
                    }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                    {
                        // 单个文件被占用时继续处理其余文件。
                    }
                }
                var failed = ids.Count - deleted;
                await WriteJsonAsync(res, 200, new { ok = failed == 0, deleted, failed }, ct);
                break;
            }
            case ("POST", "/api/videos/batch-tag"):
            {
                var body = await ReadJsonAsync<BatchTagRequest>(req, ct);
                var tag = body?.Tag?.Trim() ?? string.Empty;
                if (body?.Ids == null || body.Ids.Count == 0 || string.IsNullOrWhiteSpace(tag))
                {
                    await WriteJsonAsync(res, 400, new { error = "请选择视频并输入标签" }, ct);
                    return;
                }
                var directory = _owConfig.GetActiveVideoPath(_store.GetSettings());
                var ids = body.Ids.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
                var available = ids.Where(id => File.Exists(ResolveVideoPath(directory, id))).ToList();
                var updated = _store.AddVideoTag(available, tag);
                await WriteJsonAsync(res, 200, new { ok = true, updated, missing = ids.Count - available.Count }, ct);
                break;
            }
            case ("GET", "/api/cache/info"):
            {
                var info = GetThumbCacheInfo();
                await WriteJsonAsync(res, 200, info, ct);
                break;
            }
            case ("POST", "/api/cache/clear"):
            {
                var removed = ClearThumbCache();
                await WriteJsonAsync(res, 200, new { ok = true, removed }, ct);
                break;
            }
            case ("POST", "/api/migrate"):
            {
                var body = await ReadJsonAsync<MigrateRequest>(req, ct);
                if (body == null)
                {
                    await WriteJsonAsync(res, 400, new { error = "请求格式错误" }, ct);
                    return;
                }
                var settings = _store.GetSettings();
                var result = _owConfig.MigrateVideos(settings, body);
                if (result.Success && !string.IsNullOrWhiteSpace(settings.CustomVideoDir))
                {
                    settings.CustomVideoDir = result.TargetDir;
                    _store.SaveSettings(settings);
                }
                await WriteJsonAsync(res, result.Success ? 200 : 400, result, ct);
                break;
            }
            case ("POST", "/api/settings"):
            {
                var body = await ReadJsonAsync<AppSettings>(req, ct);
                if (body == null)
                {
                    await WriteJsonAsync(res, 400, new { error = "设置格式错误" }, ct);
                    return;
                }
                _store.SaveSettings(body);
                await WriteJsonAsync(res, 200, new { ok = true }, ct);
                break;
            }
            case ("GET", "/api/ini/movie-export"):
            {
                await WriteJsonAsync(res, 200, _owConfig.ReadMovieExportConfig(), ct);
                break;
            }
            case ("POST", "/api/ini/movie-export"):
            {
                var body = await ReadJsonAsync<MovieExportConfig>(req, ct);
                if (body == null)
                {
                    await WriteJsonAsync(res, 400, new { error = "配置格式错误" }, ct);
                    return;
                }
                var result = _owConfig.SaveMovieExportConfig(body);
                await WriteJsonAsync(res, result.Success ? 200 : 400, result, ct);
                break;
            }
            case ("GET", "/api/memos/controls"):
            {
                var memos = _store.GetControlMemos();
                var detected = OverwatchConfigService.ReadBattleNetSavedAccounts();
                await WriteJsonAsync(res, 200, new { memos, detectedAccounts = detected }, ct);
                break;
            }
            case ("POST", "/api/memos/controls"):
            {
                var body = await ReadJsonAsync<AccountControlMemo>(req, ct);
                if (body == null || string.IsNullOrWhiteSpace(body.AccountName))
                {
                    await WriteJsonAsync(res, 400, new { error = "请填写账号名称或代号" }, ct);
                    return;
                }
                var saved = _store.UpsertControlMemo(body);
                await WriteJsonAsync(res, 200, new { ok = true, memo = saved }, ct);
                break;
            }
            case ("DELETE", "/api/memos/controls"):
            {
                var id = req.QueryString["id"] ?? string.Empty;
                var deleted = _store.DeleteControlMemo(id);
                await WriteJsonAsync(res, deleted ? 200 : 404, new { ok = deleted }, ct);
                break;
            }
            case ("POST", "/api/memos/controls/import"):
            {
                var body = await ReadJsonAsync<ImportControlMemosRequest>(req, ct);
                if (body?.Memos == null || body.Memos.Count == 0)
                {
                    await WriteJsonAsync(res, 400, new { error = "导入数据为空" }, ct);
                    return;
                }
                var count = _store.ImportControlMemos(body.Memos);
                await WriteJsonAsync(res, 200, new { ok = true, count }, ct);
                break;
            }
            case ("POST", "/api/export"):
            {
                var body = await ReadJsonAsync<ExportRequest>(req, ct);
                var srcPath = ResolveSafeVideoPath(body?.VideoId);
                if (body == null || srcPath == null || !File.Exists(srcPath))
                {
                    await WriteJsonAsync(res, 400, new { error = "找不到源视频文件" }, ct);
                    return;
                }
                if (body.TrimStartSec < 0 || body.TrimEndSec <= (body.TrimStartSec ?? 0) + 0.1)
                {
                    await WriteJsonAsync(res, 400, new { error = "请检查裁剪起止时间，片段须超过 0.1 秒" }, ct);
                    return;
                }
                if (string.Equals(body.Mode, "target_size", StringComparison.OrdinalIgnoreCase) &&
                    body.TargetSizeMb is < 1 or > 500)
                {
                    await WriteJsonAsync(res, 400, new { error = "目标体积应为 1 至 500 MB" }, ct);
                    return;
                }
                var settings = _store.GetSettings();
                var ff = FfmpegService.ResolveFfmpegPath(settings.CustomFfmpegPath);
                var job = _ffmpeg.StartExportJob(
                    srcPath,
                    body,
                    ff,
                    body.OutputToClipboard && !body.DeferClipboard
                        ? path => _copyFilesToClipboard([path])
                        : null);
                await WriteJsonAsync(res, 200, job, ct);
                break;
            }
            case ("POST", "/api/auto-cut"):
            {
                var body = await ReadJsonAsync<AutoCutRequest>(req, ct);
                var srcPath = ResolveSafeVideoPath(body?.VideoId);
                if (body == null || srcPath == null || !File.Exists(srcPath))
                {
                    await WriteJsonAsync(res, 400, new { error = "找不到源视频文件" }, ct);
                    return;
                }
                var settings = _store.GetSettings();
                var ff = FfmpegService.ResolveFfmpegPath(settings.CustomFfmpegPath);
                if (!ff.Available)
                {
                    await WriteJsonAsync(res, 400, new { error = "未检测到 ffmpeg.exe，无法执行自动切点识别。" }, ct);
                    return;
                }
                var resCut = await _ffmpeg.DetectAutoCutAsync(ff.Path, srcPath, ct);
                await WriteJsonAsync(res, 200, resCut, ct);
                break;
            }
            case ("GET", "/api/export/status"):
            {
                var jobId = req.QueryString["jobId"] ?? string.Empty;
                var status = _ffmpeg.GetJobStatus(jobId);
                if (status == null)
                    await WriteJsonAsync(res, 404, new { error = "导出任务不存在" }, ct);
                else
                    await WriteJsonAsync(res, 200, status, ct);
                break;
            }
            case ("POST", "/api/export/cancel"):
            {
                var jobId = req.QueryString["jobId"] ?? string.Empty;
                var ok = _ffmpeg.CancelJob(jobId);
                await WriteJsonAsync(res, ok ? 200 : 404, new { ok }, ct);
                break;
            }
            case ("POST", "/api/export/copy-clipboard"):
            {
                var body = await ReadJsonAsync<ClipboardExportRequest>(req, ct);
                if (body?.JobIds is not { Count: > 0 } ids)
                {
                    await WriteJsonAsync(res, 400, new { error = "请选择已完成的导出任务" }, ct);
                    return;
                }

                // 全部文件可用后一次写入，避免后续文件覆盖前面的剪贴板内容。
                var paths = new List<string>();
                foreach (var id in ids.Distinct(StringComparer.Ordinal))
                {
                    var job = string.IsNullOrWhiteSpace(id) ? null : _ffmpeg.GetJobStatus(id);
                    if (job is not { State: "completed", IsTempClipboardFile: true } || !File.Exists(job.OutputPath))
                    {
                        await WriteJsonAsync(res, 400, new { error = "有导出任务未完成或临时文件已失效，请重新导出" }, ct);
                        return;
                    }
                    paths.Add(job.OutputPath);
                }
                _copyFilesToClipboard(paths.ToArray());
                await WriteJsonAsync(res, 200, new { ok = true, count = paths.Count }, ct);
                break;
            }
            case ("POST", "/api/export/cleanup-temp"):
            {
                var removed = FfmpegService.CleanupClipboardTempDir(_ffmpeg.ClipboardTempDir);
                await WriteJsonAsync(res, 200, new { ok = true, removed }, ct);
                break;
            }
            case ("POST", "/api/dialog/pick-folder"):
            {
                var body = await ReadJsonAsync<Dictionary<string, string>>(req, ct);
                var initial = body != null && body.TryGetValue("initialDir", out var d) ? d : null;
                var picked = _pickFolder(initial);
                await WriteJsonAsync(res, 200, new { path = picked ?? string.Empty }, ct);
                break;
            }
            case ("POST", "/api/dialog/pick-file"):
            {
                var body = await ReadJsonAsync<Dictionary<string, string>>(req, ct);
                var initial = body != null && body.TryGetValue("initialPath", out var p) ? p : null;
                var picked = _pickFile(initial);
                await WriteJsonAsync(res, 200, new { path = picked ?? string.Empty }, ct);
                break;
            }
            case ("POST", "/api/files/reveal"):
            {
                var body = await ReadJsonAsync<Dictionary<string, string>>(req, ct);
                var target = body != null && body.TryGetValue("path", out var p) ? p : string.Empty;
                if (string.IsNullOrWhiteSpace(target))
                {
                    var name = body != null && body.TryGetValue("videoId", out var vid) ? vid : null;
                    target = ResolveSafeVideoPath(name) ?? string.Empty;
                }
                if (!string.IsNullOrWhiteSpace(target) && (File.Exists(target) || Directory.Exists(target)))
                {
                    var arg = File.Exists(target) ? $"/select,\"{target}\"" : $"\"{target}\"";
                    Process.Start(new ProcessStartInfo("explorer.exe", arg) { UseShellExecute = true });
                    await WriteJsonAsync(res, 200, new { ok = true }, ct);
                }
                else
                {
                    await WriteJsonAsync(res, 404, new { error = "目标路径不存在" }, ct);
                }
                break;
            }
            case ("POST", "/api/files/copy-clipboard"):
            {
                var body = await ReadJsonAsync<Dictionary<string, string>>(req, ct);
                var target = body != null && body.TryGetValue("path", out var p) ? p : string.Empty;
                if (!string.IsNullOrWhiteSpace(target) && File.Exists(target))
                {
                    _copyFilesToClipboard([target]);
                    await WriteJsonAsync(res, 200, new { ok = true }, ct);
                }
                else
                {
                    await WriteJsonAsync(res, 404, new { error = "文件不存在，无法复制" }, ct);
                }
                break;
            }
            case ("POST", "/api/open-url"):
            {
                var body = await ReadJsonAsync<Dictionary<string, string>>(req, ct);
                var rawUrl = body != null && body.TryGetValue("url", out var u) ? u.Trim() : string.Empty;
                if (!Uri.TryCreate(rawUrl, UriKind.Absolute, out var uri) ||
                    !string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
                {
                    await WriteJsonAsync(res, 400, new { error = "仅允许打开安全的 HTTPS 网页链接" }, ct);
                    return;
                }
                Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
                await WriteJsonAsync(res, 200, new { ok = true }, ct);
                break;
            }
            case ("GET", "/api/dashen/auth-status"):
            {
                var cred = _dashenStore.Load();
                var (blocked403, cooldownSec) = _dashenClient.GetGuardState();
                var hasSelfToken = !string.IsNullOrWhiteSpace(cred?.SelfCustomerToken) ||
                                   !string.IsNullOrWhiteSpace(_dashenClient.TryGetCachedSelfCustomerToken(cred?.RoleId));
                await WriteJsonAsync(res, 200, new DashenAuthStatusResponse
                {
                    Authorized = cred != null,
                    RoleId = cred?.RoleId ?? string.Empty,
                    Server = cred?.Server ?? 1,
                    Dts = cred?.Dts ?? 2026,
                    SavedBattleTag = cred?.SavedBattleTag ?? string.Empty,
                    HasSelfCustomerToken = hasSelfToken,
                    Blocked403 = blocked403,
                    CooldownRemainingSec = cooldownSec
                }, ct);
                break;
            }
            case ("POST", "/api/dashen/auth-webview"):
            {
                var captured = _openDashenAuth();
                if (captured == null || string.IsNullOrWhiteSpace(captured.Token) || string.IsNullOrWhiteSpace(captured.RoleId))
                {
                    await WriteJsonAsync(res, 200, new
                    {
                        ok = false,
                        authorized = false,
                        roleId = string.Empty,
                        message = "已取消登录或未捕获到凭证"
                    }, ct);
                    return;
                }
                var existing = _dashenStore.Load();
                var sameRole = existing != null && string.Equals(existing.RoleId, captured.RoleId, StringComparison.Ordinal);
                var tokenChanged = existing == null || !string.Equals(existing.Token, captured.Token, StringComparison.Ordinal);
                if (sameRole)
                {
                    if (string.IsNullOrWhiteSpace(captured.SavedBattleTag))
                        captured.SavedBattleTag = existing!.SavedBattleTag;
                    if (string.IsNullOrWhiteSpace(captured.SelfCustomerToken))
                        captured.SelfCustomerToken = existing!.SelfCustomerToken;
                }
                _dashenStore.Save(captured);
                if (!sameRole || tokenChanged)
                    _dashenClient.ClearAuthCaches();
                await WriteJsonAsync(res, 200, new
                {
                    ok = true,
                    authorized = true,
                    roleId = captured.RoleId,
                    message = "登录成功，已保存网易大神凭证"
                }, ct);
                break;
            }
            case ("POST", "/api/dashen/auth-manual"):
            {
                var body = await ReadJsonAsync<DashenManualAuthRequest>(req, ct);
                if (body == null || string.IsNullOrWhiteSpace(body.RoleId) || string.IsNullOrWhiteSpace(body.Token))
                {
                    await WriteJsonAsync(res, 400, new { error = "请填写完整的 RoleId 和 Token" }, ct);
                    return;
                }
                var roleId = body.RoleId.Trim();
                var token = body.Token.Trim();
                var existing = _dashenStore.Load();
                var sameRole = existing != null && string.Equals(existing.RoleId, roleId, StringComparison.Ordinal);
                var tokenChanged = existing == null || !string.Equals(existing.Token, token, StringComparison.Ordinal);
                var cred = new DashenCredential
                {
                    RoleId = roleId,
                    Token = token,
                    Dts = body.Dts > 0 ? body.Dts : 2026,
                    Server = body.Server > 0 ? body.Server : 1,
                    SavedBattleTag = !string.IsNullOrWhiteSpace(body.SavedBattleTag)
                        ? body.SavedBattleTag.Trim()
                        : (sameRole ? existing!.SavedBattleTag : string.Empty),
                    SelfCustomerToken = sameRole ? existing!.SelfCustomerToken : string.Empty
                };
                _dashenStore.Save(cred);
                if (!sameRole || tokenChanged)
                    _dashenClient.ClearAuthCaches();
                await WriteJsonAsync(res, 200, new
                {
                    ok = true,
                    authorized = true,
                    roleId = cred.RoleId
                }, ct);
                break;
            }
            case ("POST", "/api/dashen/auth-clear"):
            {
                _dashenStore.Clear();
                _dashenClient.ClearAuthCaches();
                await WriteJsonAsync(res, 200, new { ok = true }, ct);
                break;
            }
            case ("POST", "/api/dashen/player"):
            {
                var cred = _dashenStore.Load();
                if (cred == null)
                {
                    await WriteJsonAsync(res, 401, new { error = "请先登录网易大神账号后再查询战绩。" }, ct);
                    return;
                }
                var body = await ReadJsonAsync<DashenPlayerRequest>(req, ct);
                if (body == null)
                {
                    await WriteJsonAsync(res, 400, new { error = "查询参数格式错误" }, ct);
                    return;
                }
                try
                {
                    var overview = await _dashenClient.QueryPlayerOverviewAsync(cred, body, ct);
                    var ownRole = !string.IsNullOrWhiteSpace(cred.RoleId) &&
                        string.Equals(overview.BnetId, cred.RoleId, StringComparison.OrdinalIgnoreCase);
                    if (ownRole || (body.Self && string.IsNullOrWhiteSpace(overview.BnetId)))
                        _dashenStore.UpdateSelfProfile(cred, overview.BattleTag, overview.CustomerToken);
                    await WriteJsonAsync(res, 200, overview, ct);
                }
                catch (DashenApiException ex)
                {
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message }, ct);
                }
                break;
            }
            case ("GET", "/api/dashen/friends"):
            {
                var cred = _dashenStore.Load();
                if (cred == null)
                {
                    await WriteJsonAsync(res, 401, new { error = "请先登录网易大神账号后再查看国服好友。" }, ct);
                    return;
                }
                var gameMode = req.QueryString["gameMode"];
                var season = req.QueryString["season"];
                var sortKey = req.QueryString["sortKey"];
                try
                {
                    var friends = await _dashenClient.QueryFriendsAsync(cred, gameMode, season, sortKey, ct);
                    await WriteJsonAsync(res, 200, friends, ct);
                }
                catch (DashenApiException ex)
                {
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message }, ct);
                }
                break;
            }
            case ("GET", "/api/dashen/match-detail"):
            {
                var cred = _dashenStore.Load();
                if (cred == null)
                {
                    await WriteJsonAsync(res, 401, new { error = "请先登录网易大神账号后再查看对局详情。" }, ct);
                    return;
                }
                var customerToken = req.QueryString["customerToken"] ?? string.Empty;
                var matchId = req.QueryString["matchId"] ?? string.Empty;
                var gameMode = req.QueryString["gameMode"];
                try
                {
                    var detail = await _dashenClient.QueryMatchDetailAsync(cred, customerToken, matchId, gameMode, ct);
                    var discoveredSelf = _dashenClient.TryGetCachedSelfCustomerToken(cred.RoleId);
                    if (!string.IsNullOrWhiteSpace(discoveredSelf))
                        _dashenStore.UpdateSelfProfile(cred, null, discoveredSelf);
                    await WriteJsonAsync(res, 200, detail, ct);
                }
                catch (DashenApiException ex)
                {
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message }, ct);
                }
                break;
            }
            case ("GET", "/api/dashen/share-report"):
            {
                var cred = _dashenStore.Load();
                if (cred == null)
                {
                    await WriteJsonAsync(res, 401, new { error = "请先登录网易大神账号后再查看战报统计。" }, ct);
                    return;
                }
                var gameMode = req.QueryString["gameMode"];
                var roleType = req.QueryString["roleType"];
                var timeType = req.QueryString["timeType"];
                try
                {
                    var report = await _dashenClient.QueryShareReportAsync(cred, gameMode, roleType, timeType, ct);
                    await WriteJsonAsync(res, 200, report, ct);
                }
                catch (DashenApiException ex)
                {
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message }, ct);
                }
                break;
            }
            case ("GET", "/api/dashen/hero-billboard"):
            {
                var cred = _dashenStore.Load();
                if (cred == null)
                {
                    await WriteJsonAsync(res, 401, new { error = "请先登录网易大神账号后再查看英雄榜。" }, ct);
                    return;
                }
                var customerToken = req.QueryString["customerToken"];
                try
                {
                    var billboard = await _dashenClient.QueryHeroBillboardAsync(cred, customerToken, ct);
                    await WriteJsonAsync(res, 200, billboard, ct);
                }
                catch (DashenApiException ex)
                {
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message }, ct);
                }
                break;
            }
            case ("GET", "/api/dashen/province-rank"):
            {
                var cred = _dashenStore.Load();
                if (cred == null)
                {
                    await WriteJsonAsync(res, 401, new { error = "请先登录网易大神账号后再查看省榜排行。" }, ct);
                    return;
                }
                var roleType = req.QueryString["roleType"];
                var province = req.QueryString["province"];
                try
                {
                    var rank = await _dashenClient.QueryProvinceRankAsync(cred, roleType, province, ct);
                    await WriteJsonAsync(res, 200, rank, ct);
                }
                catch (DashenApiException ex)
                {
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message }, ct);
                }
                break;
            }
            case ("POST", "/api/dashen/open-player-window"):
            {
                var body = await ReadJsonAsync<DashenPlayerWindowRequest>(req, ct);
                if (body == null ||
                    (string.IsNullOrWhiteSpace(body.CustomerToken) && string.IsNullOrWhiteSpace(body.BattleTag)))
                {
                    await WriteJsonAsync(res, 400, new { error = "请提供有效的 CustomerToken 或 BattleTag。" }, ct);
                    return;
                }
                _openPlayerWindow?.Invoke(body);
                await WriteJsonAsync(res, 200, new { ok = true }, ct);
                break;
            }
            case ("POST", "/api/dashen/match-ranks"):
            {
                var cred = _dashenStore.Load();
                if (cred == null)
                {
                    await WriteJsonAsync(res, 401, new { error = "请先登录网易大神账号后再查询同局段位。" }, ct);
                    return;
                }
                var body = await ReadJsonAsync<DashenMatchRanksRequest>(req, ct);
                if (body == null)
                {
                    await WriteJsonAsync(res, 400, new { error = "查询参数格式错误" }, ct);
                    return;
                }
                try
                {
                    var ranksResp = await _dashenClient.QueryMatchRanksAsync(cred, body, ct);
                    await WriteJsonAsync(res, 200, ranksResp, ct);
                }
                catch (DashenApiException ex)
                {
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message }, ct);
                }
                break;
            }
            case ("POST", "/api/dashen/cache-clear"):
            {
                var (memoryCleared, diskCleared) = _dashenClient.ClearAllCaches();
                await WriteJsonAsync(res, 200, new { ok = true, memoryCleared, diskCleared }, ct);
                break;
            }
            default:
                await WriteJsonAsync(res, 404, new { error = "Not found" }, ct);
                break;
        }
    }

    private List<VideoItem> LoadVideos(string activePath, out int filteredOutCount)
    {
        filteredOutCount = 0;
        var list = new List<VideoItem>();

        if (!Directory.Exists(activePath)) return list;

        var files = OverwatchConfigService.EnumerateVideoFiles(activePath)
            .OrderByDescending(f => f.LastWriteTimeUtc);

        foreach (var fi in files)
        {
            if (!OverwatchConfigService.IsOverwatchVideoFile(fi.FullName, out var mp4Info))
            {
                filteredOutCount++;
                continue;
            }
            var (nameHero, nameDate) = HeroParser.ParseFileName(fi.Name, fi.LastWriteTime);
            var hero = !string.IsNullOrEmpty(mp4Info?.Hero) ? mp4Info.Hero : nameHero;
            var map = mp4Info?.Map ?? string.Empty;
            var capturedAt = mp4Info?.CapturedLocalTime ?? HeroParser.ParseCapturedTime(fi.Name, fi.LastWriteTime);
            var (seasonId, seasonLabel) = HeroParser.ResolveCnSeason(capturedAt);
            var dateStr = capturedAt.ToString("yyyy-MM-dd");
            var metaSource = mp4Info != null ? "mp4" : (!string.IsNullOrEmpty(nameHero) ? "filename" : string.Empty);

            var meta = _store.GetMetadata(fi.Name);
            var thumbPath = FfmpegService.GetThumbCachePath(_store.ThumbCacheDir, fi.FullName, fi.Length, fi.LastWriteTimeUtc);

            list.Add(new VideoItem
            {
                Id = fi.Name,
                FileName = fi.Name,
                FullPath = fi.FullName,
                SizeBytes = fi.Length,
                LastModified = fi.LastWriteTime,
                DetectedHero = hero,
                DetectedMap = map,
                DetectedDate = dateStr,
                DetectedHighlightType = mp4Info?.HighlightType ?? string.Empty,
                CapturedAt = capturedAt,
                SeasonId = seasonId,
                SeasonLabel = seasonLabel,
                RawHeroId = mp4Info?.HeroId,
                RawMapId = mp4Info?.MapId,
                MetadataSource = metaSource,
                Metadata = meta,
                MediaVersion = Path.GetFileNameWithoutExtension(thumbPath),
                HasThumb = File.Exists(thumbPath)
            });
        }

        return list;
    }

    private string? ResolveSafeVideoPath(string? videoId) =>
        ResolveVideoPath(_owConfig.GetActiveVideoPath(_store.GetSettings()), videoId);

    private static string? ResolveVideoPath(string activePath, string? videoId)
    {
        if (string.IsNullOrWhiteSpace(activePath) || string.IsNullOrWhiteSpace(videoId) ||
            videoId != Path.GetFileName(videoId) || videoId.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
            return null;

        var extension = Path.GetExtension(videoId);
        if (!extension.Equals(".mp4", StringComparison.OrdinalIgnoreCase) &&
            !extension.Equals(".webm", StringComparison.OrdinalIgnoreCase))
            return null;

        return Path.Combine(activePath, videoId);
    }

    private static void SendToRecycleBin(string filePath)
    {
        FileSystem.DeleteFile(
            filePath,
            UIOption.OnlyErrorDialogs,
            RecycleOption.SendToRecycleBin);
    }

    private CacheInfoResponse GetThumbCacheInfo()
    {
        if (!Directory.Exists(_store.ThumbCacheDir)) return new CacheInfoResponse();
        var count = 0;
        long bytes = 0;
        foreach (var fi in new DirectoryInfo(_store.ThumbCacheDir).EnumerateFiles("*.jpg"))
        {
            count++;
            bytes += fi.Length;
        }
        return new CacheInfoResponse { ThumbCount = count, ThumbSizeBytes = bytes };
    }

    private int ClearThumbCache()
    {
        if (!Directory.Exists(_store.ThumbCacheDir)) return 0;
        var removed = 0;
        foreach (var fi in new DirectoryInfo(_store.ThumbCacheDir).EnumerateFiles("*.jpg"))
        {
            try
            {
                fi.Delete();
                removed++;
            }
            catch
            {
                // Ignore transient file lock
            }
        }
        return removed;
    }

    private async Task ServeThumbnailAsync(HttpListenerRequest req, HttpListenerResponse res, CancellationToken ct)
    {
        var fullPath = ResolveSafeVideoPath(req.QueryString["name"]);
        if (fullPath == null || !File.Exists(fullPath))
        {
            res.StatusCode = 404;
            return;
        }

        var fi = new FileInfo(fullPath);
        var thumbPath = FfmpegService.GetThumbCachePath(_store.ThumbCacheDir, fi.FullName, fi.Length, fi.LastWriteTimeUtc);
        if (!File.Exists(thumbPath))
        {
            var settings = _store.GetSettings();
            var ff = FfmpegService.ResolveFfmpegPath(settings.CustomFfmpegPath);
            if (!ff.Available || !await _ffmpeg.EnsureThumbnailAsync(ff.Path, fullPath, thumbPath, ct))
            {
                res.StatusCode = 404;
                return;
            }
        }

        var bytes = await File.ReadAllBytesAsync(thumbPath, ct);
        res.StatusCode = 200;
        res.Headers["Cache-Control"] = "public, max-age=86400";
        res.ContentType = "image/jpeg";
        res.ContentLength64 = bytes.Length;
        await res.OutputStream.WriteAsync(bytes, ct);
    }

    private async Task ServeVideoRangeAsync(HttpListenerRequest req, HttpListenerResponse res, bool isHead, CancellationToken ct)
    {
        var fullPath = ResolveSafeVideoPath(req.QueryString["name"]);
        if (fullPath == null || !File.Exists(fullPath))
        {
            res.StatusCode = 404;
            return;
        }

        await using var fs = new FileStream(fullPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
        var totalLength = fs.Length;
        res.ContentType = Path.GetExtension(fullPath).Equals(".webm", StringComparison.OrdinalIgnoreCase)
            ? "video/webm"
            : "video/mp4";
        res.Headers.Add("Accept-Ranges", "bytes");

        var rangeHeader = req.Headers["Range"];
        long start = 0;
        long end = totalLength - 1;
        var isRange = false;

        if (!string.IsNullOrWhiteSpace(rangeHeader) && rangeHeader.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase))
        {
            isRange = true;
            var spec = rangeHeader["bytes=".Length..].Split(',')[0].Trim();
            var parts = spec.Split('-');
            if (string.IsNullOrEmpty(parts[0]) && parts.Length > 1 && long.TryParse(parts[1], out var suffixLen))
            {
                start = Math.Max(0, totalLength - suffixLen);
            }
            else
            {
                if (!string.IsNullOrEmpty(parts[0]) && long.TryParse(parts[0], out var parsedStart))
                    start = parsedStart;
                if (parts.Length > 1 && !string.IsNullOrEmpty(parts[1]) && long.TryParse(parts[1], out var parsedEnd))
                    end = Math.Min(parsedEnd, totalLength - 1);
            }
        }

        if (start < 0 || start > end || start >= totalLength)
        {
            res.StatusCode = 416;
            res.Headers.Add("Content-Range", $"bytes */{totalLength}");
            return;
        }

        var length = end - start + 1;
        res.StatusCode = isRange ? 206 : 200;
        if (isRange)
            res.Headers.Add("Content-Range", $"bytes {start}-{end}/{totalLength}");
        res.ContentLength64 = length;
        if (isHead) return;

        fs.Position = start;
        var buffer = new byte[64 * 1024];
        var remaining = length;
        while (remaining > 0)
        {
            var toRead = (int)Math.Min(buffer.Length, remaining);
            var read = await fs.ReadAsync(buffer.AsMemory(0, toRead), ct);
            if (read == 0) break;
            await res.OutputStream.WriteAsync(buffer.AsMemory(0, read), ct);
            remaining -= read;
        }
    }

    private static async Task ServeEmbeddedStaticAsync(string path, HttpListenerResponse res, CancellationToken ct)
    {
        var fileName = path.TrimStart('/');
        var resourceName = $"OwPotgManager.wwwroot.{fileName}";
        var asm = Assembly.GetExecutingAssembly();
        await using var stream = asm.GetManifestResourceStream(resourceName);
        if (stream == null)
        {
            res.StatusCode = 404;
            return;
        }

        res.StatusCode = 200;
        res.ContentType = Path.GetExtension(fileName).ToLowerInvariant() switch
        {
            ".html" => "text/html; charset=utf-8",
            ".css" => "text/css; charset=utf-8",
            ".js" => "application/javascript; charset=utf-8",
            _ => "application/octet-stream"
        };
        res.ContentLength64 = stream.Length;
        await stream.CopyToAsync(res.OutputStream, ct);
    }

    private static async Task<T?> ReadJsonAsync<T>(HttpListenerRequest req, CancellationToken ct)
    {
        using var reader = new StreamReader(req.InputStream, Encoding.UTF8);
        var text = await reader.ReadToEndAsync(ct);
        if (string.IsNullOrWhiteSpace(text)) return default;
        return JsonSerializer.Deserialize<T>(text, JsonOpts);
    }

    private static async Task WriteJsonAsync(HttpListenerResponse res, int statusCode, object payload, CancellationToken ct)
    {
        var json = JsonSerializer.Serialize(payload, JsonOpts);
        var bytes = Encoding.UTF8.GetBytes(json);
        res.StatusCode = statusCode;
        res.ContentType = "application/json; charset=utf-8";
        res.ContentLength64 = bytes.Length;
        await res.OutputStream.WriteAsync(bytes, ct);
    }

    private static int MapDashenStatusCode(int statusCode) =>
        statusCode is 400 or 401 or 403 or 404 or 429 ? statusCode : 502;

    public void Dispose()
    {
        _cts.Cancel();
        try { _listener.Stop(); } catch { }
        try { _listener.Close(); } catch { }
        if (_ownsDashenClient) _dashenClient.Dispose();
        _cts.Dispose();
    }
}
