using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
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

    private const string StaticPrefix = "OwPotgManager.wwwroot.";
    private static readonly Assembly StaticAssembly = typeof(LocalApiServer).Assembly;
    private static readonly Dictionary<string, string> StaticResources = StaticAssembly.GetManifestResourceNames()
        .Where(name => name.StartsWith(StaticPrefix, StringComparison.OrdinalIgnoreCase))
        .ToDictionary(name => name, StringComparer.OrdinalIgnoreCase);
    private static readonly Dictionary<string, string> StaticContentTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        [".html"] = "text/html; charset=utf-8",
        [".js"] = "application/javascript; charset=utf-8",
        [".mjs"] = "application/javascript; charset=utf-8",
        [".css"] = "text/css; charset=utf-8",
        [".svg"] = "image/svg+xml",
        [".png"] = "image/png",
        [".jpg"] = "image/jpeg",
        [".jpeg"] = "image/jpeg",
        [".webp"] = "image/webp",
        [".woff2"] = "font/woff2",
        [".json"] = "application/json; charset=utf-8",
        [".ico"] = "image/x-icon"
    };

    private readonly FfmpegDownloader _ffmpegDownloader;
    private readonly UpdateCoordinator _updateCoordinator;
    private readonly bool _ownsUpdateCoordinator;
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
    private readonly Action<string>? _copyImageToClipboard;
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
        Action<DashenPlayerWindowRequest>? openPlayerWindow = null,
        Action<string>? copyImageToClipboard = null,
        UpdateCoordinator? updateCoordinator = null)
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
        _ffmpegDownloader = new FfmpegDownloader(customMirrorProvider: () => _store.GetSettings().GitHubMirrorUrl);
        _ownsUpdateCoordinator = updateCoordinator == null;
        _updateCoordinator = updateCoordinator ?? new UpdateCoordinator(store);
        _openPlayerWindow = openPlayerWindow;
        _copyImageToClipboard = copyImageToClipboard;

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

            if (method == "GET")
            {
                var staticPath = Uri.UnescapeDataString(path);
                var rawPath = Uri.UnescapeDataString(req.RawUrl?.Split('?', 2)[0] ?? path);
                if (IsStaticPath(staticPath) || IsStaticPath(rawPath))
                {
                    // 检查 HttpListener 规范化之前的请求路径。
                    if (rawPath.Contains("..", StringComparison.Ordinal) || rawPath.Contains('\\') ||
                        staticPath.Contains("..", StringComparison.Ordinal) || staticPath.Contains('\\'))
                    {
                        res.StatusCode = 400;
                        return;
                    }
                    if (IsStaticPath(staticPath))
                    {
                        await ServeEmbeddedStaticAsync(staticPath == "/" ? "/index.html" : staticPath, res, ct);
                        return;
                    }
                }
            }

            if ((method == "GET" || method == "HEAD") && path == "/media/video")
            {
                await ServeVideoRangeAsync(req, res, method == "HEAD", ct);
                return;
            }

            if ((method == "GET" || method == "HEAD") && path == "/media/export-preview")
            {
                await ServeExportPreviewAsync(req, res, method == "HEAD", ct);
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
        catch (RequestPayloadTooLargeException ex)
        {
            try
            {
                await WriteJsonAsync(res, 413, new { error = ex.Message }, ct);
            }
            catch
            {
                // Ignore response write failures after client abort
            }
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
        if (method == "POST" &&
            (path.StartsWith("/api/update/", StringComparison.Ordinal) || path.StartsWith("/api/ffmpeg/", StringComparison.Ordinal)) &&
            req.Headers["Origin"] is { } origin &&
            !string.Equals(origin, BaseUrl.TrimEnd('/'), StringComparison.OrdinalIgnoreCase))
        {
            await WriteJsonAsync(res, 403, new { error = "请求来源无效。" }, ct);
            return;
        }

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
            case ("GET", "/api/update/state"):
                await WriteJsonAsync(res, 200, _updateCoordinator.GetState(), ct);
                break;
            case ("POST", "/api/update/check"):
            {
                var result = _checkForUpdate != null
                    ? await _checkForUpdate(ct)
                    : await _updateCoordinator.CheckAsync(silent: false, ct);
                await WriteJsonAsync(res, 200, result, ct);
                break;
            }
            case ("POST", "/api/update/download"):
                await WriteJsonAsync(res, 200, _updateCoordinator.StartDownload(), ct);
                break;
            case ("POST", "/api/update/cancel"):
                await WriteJsonAsync(res, 200, _updateCoordinator.CancelDownload(), ct);
                break;
            case ("POST", "/api/update/install"):
                if (!await _updateCoordinator.InstallAndRestart(async () =>
                    {
                        await WriteJsonAsync(res, 200, new { ok = true }, ct);
                        res.Close();
                    }))
                {
                    var error = _updateCoordinator.GetState().Error;
                    await WriteJsonAsync(res, 400, new { error = string.IsNullOrEmpty(error) ? "更新尚未就绪。" : error }, ct);
                }
                break;
            case ("POST", "/api/update/ignore"):
            {
                var body = await ReadJsonAsync<IgnoreVersionRequest>(req, ct);
                if (body?.Version == null)
                {
                    await WriteJsonAsync(res, 400, new { error = "缺少更新版本。" }, ct);
                    break;
                }
                await WriteJsonAsync(res, 200, _updateCoordinator.IgnoreVersion(body.Version), ct);
                break;
            }
            case ("GET", "/api/ffmpeg/download-status"):
                await WriteJsonAsync(res, 200, WithFfmpegResolution(_ffmpegDownloader.GetStatus(), ResolveFfmpeg()), ct);
                break;
            case ("POST", "/api/ffmpeg/download"):
            {
                var body = req.HasEntityBody ? await ReadJsonAsync<DownloadFfmpegRequest>(req, ct) : null;
                var resolution = ResolveFfmpeg();
                var (status, _) = _ffmpegDownloader.StartDownload(resolution, body?.Force == true);
                await WriteJsonAsync(res, 200, WithFfmpegResolution(status, resolution), ct);
                break;
            }
            case ("POST", "/api/ffmpeg/download/cancel"):
                await WriteJsonAsync(res, 200, WithFfmpegResolution(_ffmpegDownloader.CancelDownload(), ResolveFfmpeg()), ct);
                break;
            case ("POST", "/api/ffmpeg/dismiss-prompt"):
            {
                var body = await ReadJsonAsync<DismissFfmpegPromptRequest>(req, ct);
                if (body?.Dismissed is not bool dismissed)
                {
                    await WriteJsonAsync(res, 400, new { error = "缺少 FFmpeg 提示设置。" }, ct);
                    break;
                }
                _store.UpdateSettings(settings => settings.DismissFfmpegPrompt = dismissed);
                await WriteJsonAsync(res, 200, new { ok = true, dismissed }, ct);
                break;
            }
            case ("GET", "/api/videos"):
            {
                var activePath = _owConfig.GetActiveVideoPath(_store.GetSettings());
                var videos = LoadVideos(activePath, out var filteredOutCount);
                await WriteJsonAsync(res, 200, new { videos, filteredOutCount }, ct);
                break;
            }
            case ("GET", "/api/videos/probe"):
            {
                var id = req.QueryString["id"] ?? req.QueryString["name"];
                var fullPath = ResolveSafeVideoPath(id);
                if (fullPath == null || !File.Exists(fullPath))
                {
                    await WriteJsonAsync(res, 404, new { error = "找不到视频文件" }, ct);
                    return;
                }
                var ff = FfmpegService.ResolveFfmpegPath(_store.GetSettings().CustomFfmpegPath);
                if (!ff.Available)
                {
                    await WriteJsonAsync(res, 200, new VideoProbeInfo
                    {
                        Available = false,
                        FileSizeBytes = new FileInfo(fullPath).Length,
                        Message = "未检测到 FFmpeg，无法探测详细参数"
                    }, ct);
                    return;
                }
                var probe = await _ffmpeg.ProbeVideoInfoAsync(ff.Path, fullPath, ct);
                await WriteJsonAsync(res, 200, probe, ct);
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
            case ("POST", "/api/videos/batch-untag"):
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
                var available = ids.Where(id =>
                {
                    var p = ResolveVideoPath(directory, id);
                    return p != null && File.Exists(p);
                }).ToList();
                var updated = _store.RemoveVideoTag(available, tag);
                await WriteJsonAsync(res, 200, new { ok = true, updated, missing = ids.Count - available.Count }, ct);
                break;
            }
            case ("GET", "/api/videos/duplicates"):
            {
                var activePath = _owConfig.GetActiveVideoPath(_store.GetSettings());
                var videos = LoadVideos(activePath, out _);
                var response = new DuplicateScanResponse
                {
                    TotalScanned = videos.Count
                };

                var sizeGroups = videos
                    .Where(v => v.SizeBytes > 0)
                    .GroupBy(v => v.SizeBytes)
                    .Where(g => g.Count() >= 2);

                var groups = new List<DuplicateVideoGroupDto>();
                foreach (var sizeGroup in sizeGroups)
                {
                    var byHash = new Dictionary<string, List<VideoItem>>(StringComparer.OrdinalIgnoreCase);
                    foreach (var v in sizeGroup)
                    {
                        ct.ThrowIfCancellationRequested();
                        if (string.IsNullOrWhiteSpace(v.FullPath) || !File.Exists(v.FullPath))
                            continue;
                        try
                        {
                            using var fs = new FileStream(v.FullPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                            using var sha = SHA256.Create();
                            var hashBytes = await sha.ComputeHashAsync(fs, ct);
                            var hex = Convert.ToHexString(hashBytes).ToLowerInvariant();
                            if (!byHash.TryGetValue(hex, out var bucket))
                            {
                                bucket = new List<VideoItem>();
                                byHash[hex] = bucket;
                            }
                            bucket.Add(v);
                        }
                        catch (OperationCanceledException)
                        {
                            throw;
                        }
                        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                        {
                            // Skip locked or inaccessible files safely
                        }
                    }

                    foreach (var (hex, matches) in byHash)
                    {
                        if (matches.Count < 2) continue;
                        var sorted = matches
                            .OrderByDescending(v => v.Metadata.Favorite)
                            .ThenByDescending(v => !string.IsNullOrWhiteSpace(v.Metadata.Alias))
                            .ThenBy(v => v.LastModified)
                            .Select(v => new DuplicateVideoItemDto
                            {
                                Id = v.Id,
                                FileName = v.FileName,
                                SizeBytes = v.SizeBytes,
                                LastModified = v.LastModified,
                                Hero = !string.IsNullOrWhiteSpace(v.Metadata.Hero) ? v.Metadata.Hero : v.DetectedHero,
                                Map = !string.IsNullOrWhiteSpace(v.Metadata.Map) ? v.Metadata.Map : v.DetectedMap,
                                Alias = v.Metadata.Alias ?? string.Empty,
                                Favorite = v.Metadata.Favorite
                            })
                            .ToList();

                        var wasted = sizeGroup.Key * (sorted.Count - 1);
                        groups.Add(new DuplicateVideoGroupDto
                        {
                            Sha256 = hex,
                            SizeBytes = sizeGroup.Key,
                            WastedBytes = wasted,
                            Videos = sorted
                        });
                    }
                }

                response.Groups = groups.OrderByDescending(g => g.WastedBytes).ToList();
                response.DuplicateGroupCount = response.Groups.Count;
                response.ExtraFileCount = response.Groups.Sum(g => g.Videos.Count - 1);
                response.TotalWastedBytes = response.Groups.Sum(g => g.WastedBytes);
                await WriteJsonAsync(res, 200, response, ct);
                break;
            }
            case ("POST", "/api/videos/batch-meta"):
            {
                var body = await ReadJsonAsync<BatchMetaRequest>(req, ct);
                if (body?.Ids is not { Count: > 0 } ||
                    (!body.Favorite.HasValue && body.Hero == null && body.Map == null))
                {
                    await WriteJsonAsync(res, 400, new { error = "请选择视频并至少指定一个要更新的字段" }, ct);
                    return;
                }
                var directory = _owConfig.GetActiveVideoPath(_store.GetSettings());
                var ids = body.Ids.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
                var available = ids.Where(id =>
                {
                    var p = ResolveVideoPath(directory, id);
                    return p != null && File.Exists(p);
                }).ToList();
                var updated = _store.BatchUpdateMetadata(available, body.Favorite, body.Hero, body.Map);
                await WriteJsonAsync(res, 200, new { ok = true, updated, missing = ids.Count - available.Count }, ct);
                break;
            }
            case ("POST", "/api/videos/batch-rename"):
            {
                var body = await ReadJsonAsync<BatchRenameRequest>(req, ct);
                if (body?.Items is not { Count: > 0 })
                {
                    await WriteJsonAsync(res, 400, new { error = "请至少提供一个待重命名的视频项" }, ct);
                    return;
                }
                if (body.Items.Count > 500)
                {
                    await WriteJsonAsync(res, 400, new { error = "单次批量重命名最多支持 500 个文件" }, ct);
                    return;
                }
                var directory = _owConfig.GetActiveVideoPath(_store.GetSettings());
                if (string.IsNullOrWhiteSpace(directory) || !Directory.Exists(directory))
                {
                    await WriteJsonAsync(res, 400, new { error = "当前视频目录不存在" }, ct);
                    return;
                }

                var response = new BatchRenameResponse();
                var renamedPairs = new List<(string OldId, string NewId)>();
                var seenIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

                foreach (var item in body.Items)
                {
                    ct.ThrowIfCancellationRequested();
                    var rawId = item?.Id?.Trim() ?? string.Empty;
                    if (string.IsNullOrEmpty(rawId) || !seenIds.Add(rawId))
                    {
                        response.Skipped++;
                        response.Results.Add(new BatchRenameResultItemDto
                        {
                            OldId = rawId,
                            NewId = rawId,
                            Status = "skipped",
                            Error = "重复或无效的视频 ID"
                        });
                        continue;
                    }

                    var oldPath = ResolveVideoPath(directory, rawId);
                    if (oldPath == null || !File.Exists(oldPath))
                    {
                        response.Failed++;
                        response.Results.Add(new BatchRenameResultItemDto
                        {
                            OldId = rawId,
                            NewId = rawId,
                            Status = "failed",
                            Error = "找不到源视频文件"
                        });
                        continue;
                    }

                    var oldFileName = Path.GetFileName(oldPath);
                    var origExt = Path.GetExtension(oldFileName);
                    var sanitizedName = SanitizeBatchRenameTarget(item?.NewName, origExt);
                    if (string.IsNullOrEmpty(sanitizedName))
                    {
                        response.Failed++;
                        response.Results.Add(new BatchRenameResultItemDto
                        {
                            OldId = oldFileName,
                            NewId = oldFileName,
                            Status = "failed",
                            Error = "目标文件名无效"
                        });
                        continue;
                    }

                    if (string.Equals(oldFileName, sanitizedName, StringComparison.Ordinal))
                    {
                        response.Skipped++;
                        response.Results.Add(new BatchRenameResultItemDto
                        {
                            OldId = oldFileName,
                            NewId = oldFileName,
                            Status = "skipped"
                        });
                        continue;
                    }

                    try
                    {
                        var origInfo = new FileInfo(oldPath);
                        var origLength = origInfo.Length;
                        var origCreationUtc = File.GetCreationTimeUtc(oldPath);
                        var origWriteUtc = File.GetLastWriteTimeUtc(oldPath);
                        var finalName = sanitizedName;
                        var newPath = Path.Combine(directory, finalName);

                        if (string.Equals(oldFileName, sanitizedName, StringComparison.OrdinalIgnoreCase))
                        {
                            // Windows 文件系统不区分大小写，仅修改大小写时需两步重命名。
                            var tempPath = Path.Combine(directory, $".owtmp_{Guid.NewGuid():N}{origExt}");
                            File.Move(oldPath, tempPath);
                            try
                            {
                                File.Move(tempPath, newPath);
                            }
                            catch
                            {
                                if (File.Exists(tempPath) && !File.Exists(oldPath))
                                {
                                    try { File.Move(tempPath, oldPath); } catch { }
                                }
                                throw;
                            }
                        }
                        else
                        {
                            if (File.Exists(newPath))
                            {
                                if (!body.AllowSuffixOnConflict)
                                {
                                    response.Failed++;
                                    response.Results.Add(new BatchRenameResultItemDto
                                    {
                                        OldId = oldFileName,
                                        NewId = finalName,
                                        Status = "failed",
                                        Error = "目标文件名已存在"
                                    });
                                    continue;
                                }

                                var stem = Path.GetFileNameWithoutExtension(sanitizedName);
                                string? uniqueName = null;
                                for (var seq = 2; seq <= 999; seq++)
                                {
                                    var candidate = $"{stem}_{seq}{origExt}";
                                    if (!File.Exists(Path.Combine(directory, candidate)))
                                    {
                                        uniqueName = candidate;
                                        break;
                                    }
                                }
                                if (uniqueName == null)
                                {
                                    response.Failed++;
                                    response.Results.Add(new BatchRenameResultItemDto
                                    {
                                        OldId = oldFileName,
                                        NewId = finalName,
                                        Status = "failed",
                                        Error = "同名文件过多，无法分配新编号"
                                    });
                                    continue;
                                }
                                finalName = uniqueName;
                                newPath = Path.Combine(directory, finalName);
                            }

                            File.Move(oldPath, newPath);
                        }

                        if (body.PreserveTimestamps)
                        {
                            try
                            {
                                File.SetCreationTimeUtc(newPath, origCreationUtc);
                                File.SetLastWriteTimeUtc(newPath, origWriteUtc);
                            }
                            catch
                            {
                                // 忽略只读属性或文件系统限制导致的还原失败
                            }
                        }

                        var newWriteUtc = body.PreserveTimestamps ? origWriteUtc : File.GetLastWriteTimeUtc(newPath);
                        MigrateThumbCache(oldPath, origLength, origWriteUtc, newPath, origLength, newWriteUtc);

                        renamedPairs.Add((oldFileName, finalName));
                        response.Renamed++;
                        response.Results.Add(new BatchRenameResultItemDto
                        {
                            OldId = oldFileName,
                            NewId = finalName,
                            Status = "renamed"
                        });
                    }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                    {
                        response.Failed++;
                        response.Results.Add(new BatchRenameResultItemDto
                        {
                            OldId = oldFileName,
                            NewId = oldFileName,
                            Status = "failed",
                            Error = ex.Message
                        });
                    }
                }

                if (renamedPairs.Count > 0)
                    _store.RenameMetadataBatch(renamedPairs);

                response.Ok = response.Failed == 0;
                await WriteJsonAsync(res, 200, response, ct);
                break;
            }
            case ("POST", "/api/videos/sync-timestamps"):
            {
                var body = await ReadJsonAsync<SyncTimestampsRequest>(req, ct);
                if (body?.Ids is not { Count: > 0 })
                {
                    await WriteJsonAsync(res, 400, new { error = "请至少选择一个待同步时间的视频" }, ct);
                    return;
                }
                if (body.Ids.Count > 500)
                {
                    await WriteJsonAsync(res, 400, new { error = "单次最多同步 500 个视频的时间戳" }, ct);
                    return;
                }
                var directory = _owConfig.GetActiveVideoPath(_store.GetSettings());
                if (string.IsNullOrWhiteSpace(directory) || !Directory.Exists(directory))
                {
                    await WriteJsonAsync(res, 400, new { error = "当前视频目录不存在" }, ct);
                    return;
                }

                var response = new SyncTimestampsResponse();
                foreach (var id in body.Ids.Distinct(StringComparer.OrdinalIgnoreCase))
                {
                    ct.ThrowIfCancellationRequested();
                    var fullPath = ResolveVideoPath(directory, id);
                    if (fullPath == null || !File.Exists(fullPath))
                    {
                        response.Failed++;
                        continue;
                    }

                    try
                    {
                        var mp4Info = OverwatchMp4MetadataParser.TryParse(fullPath);
                        if (mp4Info?.CapturedLocalTime is not DateTime capturedLocal)
                        {
                            response.Skipped++;
                            continue;
                        }

                        var targetUtc = capturedLocal.ToUniversalTime();
                        var fi = new FileInfo(fullPath);
                        var oldWriteUtc = fi.LastWriteTimeUtc;
                        var oldLen = fi.Length;
                        if (Math.Abs((oldWriteUtc - targetUtc).TotalSeconds) < 2.0)
                        {
                            response.Skipped++;
                            continue;
                        }

                        File.SetLastWriteTimeUtc(fullPath, targetUtc);
                        var newWriteUtc = File.GetLastWriteTimeUtc(fullPath);
                        MigrateThumbCache(fullPath, oldLen, oldWriteUtc, fullPath, oldLen, newWriteUtc);
                        response.Updated++;
                    }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                    {
                        response.Failed++;
                    }
                }

                response.Ok = response.Failed == 0;
                await WriteJsonAsync(res, 200, response, ct);
                break;
            }
            case ("POST", "/api/videos/thumb-frame"):
            {
                var body = await ReadJsonAsync<ThumbFrameRequest>(req, ct);
                var fullPath = ResolveSafeVideoPath(body?.VideoId);
                if (body == null || fullPath == null || !File.Exists(fullPath))
                {
                    await WriteJsonAsync(res, 400, new { error = "找不到源视频文件" }, ct);
                    return;
                }
                if (!double.IsFinite(body.TimeSec) || body.TimeSec < 0)
                {
                    await WriteJsonAsync(res, 400, new { error = "无效的时间戳" }, ct);
                    return;
                }
                var settings = _store.GetSettings();
                var ff = FfmpegService.ResolveFfmpegPath(settings.CustomFfmpegPath);
                if (!ff.Available)
                {
                    await WriteJsonAsync(res, 400, new { error = "未检测到 ffmpeg.exe，无法截取封面帧。" }, ct);
                    return;
                }
                var fi = new FileInfo(fullPath);
                var thumbPath = FfmpegService.GetThumbCachePath(_store.ThumbCacheDir, fi.FullName, fi.Length, fi.LastWriteTimeUtc);
                Directory.CreateDirectory(_store.ThumbCacheDir);
                var ok = await _ffmpeg.CaptureCustomThumbnailAsync(ff.Path, fullPath, thumbPath, body.TimeSec, ct);
                if (!ok)
                {
                    await WriteJsonAsync(res, 500, new { error = "截取封面帧失败" }, ct);
                    return;
                }
                var mediaVersion = $"{Path.GetFileNameWithoutExtension(thumbPath)}_{DateTime.UtcNow.Ticks}";
                await WriteJsonAsync(res, 200, new { ok = true, mediaVersion }, ct);
                break;
            }
            case ("POST", "/api/videos/snapshot"):
            {
                var body = await ReadJsonAsync<VideoSnapshotRequest>(req, ct);
                var fullPath = ResolveSafeVideoPath(body?.VideoId);
                if (body == null || fullPath == null || !File.Exists(fullPath))
                {
                    await WriteJsonAsync(res, 400, new { error = "找不到源视频文件" }, ct);
                    return;
                }
                if (!double.IsFinite(body.TimeSec) || body.TimeSec < 0)
                {
                    await WriteJsonAsync(res, 400, new { error = "无效的时间戳" }, ct);
                    return;
                }
                var settings = _store.GetSettings();
                var ff = FfmpegService.ResolveFfmpegPath(settings.CustomFfmpegPath);
                if (!ff.Available)
                {
                    await WriteJsonAsync(res, 400, new { error = "未检测到 ffmpeg.exe，无法截取高清截图。" }, ct);
                    return;
                }
                var outDir = body.CopyToClipboard
                    ? _ffmpeg.ClipboardTempDir
                    : (!string.IsNullOrWhiteSpace(body.OutputDir)
                        ? body.OutputDir
                        : Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory));
                Directory.CreateDirectory(outDir);
                var stem = Path.GetFileNameWithoutExtension(fullPath);
                var safeName = FfmpegService.SanitizeFileName($"{stem}_{DateTime.Now:yyyyMMdd_HHmmss_fff}", ".png");
                var pngPath = Path.Combine(outDir, safeName);
                var ok = await _ffmpeg.CaptureSnapshotPngAsync(ff.Path, fullPath, pngPath, body.TimeSec, ct);
                if (!ok)
                {
                    await WriteJsonAsync(res, 500, new { error = "截取高清截图失败" }, ct);
                    return;
                }
                if (body.CopyToClipboard)
                {
                    if (_copyImageToClipboard != null)
                        _copyImageToClipboard(pngPath);
                    else
                        _copyFilesToClipboard([pngPath]);
                }
                await WriteJsonAsync(res, 200, new { ok = true, outputPath = pngPath, copiedToClipboard = body.CopyToClipboard }, ct);
                break;
            }
            case ("GET", "/api/metadata/export"):
            {
                var payload = new MetadataBackupPayload
                {
                    SchemaVersion = 1,
                    ExportedAt = DateTime.UtcNow,
                    Videos = _store.GetAllMetadataSnapshot(),
                    Bookmarks = _store.GetDashenBookmarks(),
                    MatchNotes = _store.GetMatchNotes()
                };
                await WriteJsonAsync(res, 200, payload, ct);
                break;
            }
            case ("POST", "/api/metadata/import"):
            {
                var body = await ReadJsonAsync<MetadataImportRequest>(req, ct);
                var hasVideos = body?.Videos is { Count: > 0 };
                var hasBookmarks = body?.Bookmarks is { Count: > 0 };
                var hasMatchNotes = body?.MatchNotes is { Count: > 0 };
                if (body == null || (!hasVideos && !hasBookmarks && !hasMatchNotes))
                {
                    await WriteJsonAsync(res, 400, new { error = "备份数据为空，请至少包含视频标注、战绩书签或对局复盘笔记。" }, ct);
                    return;
                }
                var overwriteQuery = string.Equals(req.QueryString["overwrite"], "true", StringComparison.OrdinalIgnoreCase);
                var overwriteExisting = body.OverwriteExisting || overwriteQuery;
                var backupPayload = new MetadataBackupPayload
                {
                    SchemaVersion = body.SchemaVersion > 0 ? body.SchemaVersion : 1,
                    ExportedAt = body.ExportedAt ?? DateTime.UtcNow,
                    Videos = body.Videos != null
                        ? new Dictionary<string, VideoMetadata>(body.Videos, StringComparer.OrdinalIgnoreCase)
                        : new Dictionary<string, VideoMetadata>(StringComparer.OrdinalIgnoreCase),
                    Bookmarks = body.Bookmarks ?? new List<DashenBookmarkDto>(),
                    MatchNotes = body.MatchNotes
                };
                var (videosImported, bookmarksImported, matchNotesImported) = _store.ImportBackup(backupPayload, overwriteExisting);
                await WriteJsonAsync(res, 200, new { ok = true, videosImported, bookmarksImported, matchNotesImported }, ct);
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
            case ("GET", "/api/cache/thumbs"):
            {
                var count = 0;
                long totalBytes = 0;
                if (Directory.Exists(_store.ThumbCacheDir))
                {
                    foreach (var fi in new DirectoryInfo(_store.ThumbCacheDir).EnumerateFiles())
                    {
                        if (!fi.Extension.Equals(".jpg", StringComparison.OrdinalIgnoreCase) &&
                            !fi.Extension.Equals(".tmp", StringComparison.OrdinalIgnoreCase))
                            continue;
                        count++;
                        totalBytes += fi.Length;
                    }
                }
                await WriteJsonAsync(res, 200, new { count, totalBytes }, ct);
                break;
            }
            case ("POST", "/api/cache/thumbs/clean"):
            {
                var deletedCount = 0;
                long freedBytes = 0;
                if (Directory.Exists(_store.ThumbCacheDir))
                {
                    foreach (var fi in new DirectoryInfo(_store.ThumbCacheDir).EnumerateFiles())
                    {
                        if (!fi.Extension.Equals(".jpg", StringComparison.OrdinalIgnoreCase) &&
                            !fi.Extension.Equals(".tmp", StringComparison.OrdinalIgnoreCase))
                            continue;
                        try
                        {
                            var len = fi.Length;
                            fi.Delete();
                            deletedCount++;
                            freedBytes += len;
                        }
                        catch
                        {
                            // Skip locked or concurrently removed thumbnail cache files
                        }
                    }
                }
                await WriteJsonAsync(res, 200, new { ok = true, deletedCount, freedBytes }, ct);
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
                    _store.UpdateSettings(current => current.CustomVideoDir = result.TargetDir);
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
                if (!GitHubMirror.TryNormalizeCustomMirror(body.GitHubMirrorUrl, out var normalizedMirror, out var mirrorError))
                {
                    await WriteJsonAsync(res, 400, new { error = mirrorError }, ct);
                    return;
                }
                body.GitHubMirrorUrl = normalizedMirror;
                _store.SaveGeneralSettings(body);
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
            case ("POST", "/api/export/concat"):
            {
                var body = await ReadJsonAsync<ConcatExportRequest>(req, ct);
                if (body?.VideoIds == null || body.VideoIds.Count < 2 || body.VideoIds.Count > 15)
                {
                    await WriteJsonAsync(res, 400, new { error = "合集拼接需选择 2 至 15 个视频" }, ct);
                    return;
                }
                if (body.TargetSizeMb is < 1 or > 500)
                {
                    await WriteJsonAsync(res, 400, new { error = "目标体积应为 1 至 500 MB" }, ct);
                    return;
                }
                var paths = new List<string>(body.VideoIds.Count);
                foreach (var id in body.VideoIds)
                {
                    var resolved = ResolveSafeVideoPath(id);
                    if (resolved == null || !File.Exists(resolved))
                    {
                        await WriteJsonAsync(res, 400, new { error = $"找不到源视频文件：{id}" }, ct);
                        return;
                    }
                    paths.Add(resolved);
                }
                var settings = _store.GetSettings();
                var ff = FfmpegService.ResolveFfmpegPath(settings.CustomFfmpegPath);
                if (!ff.Available)
                {
                    await WriteJsonAsync(res, 400, new { error = "未检测到 ffmpeg.exe，无法拼接多段视频。" }, ct);
                    return;
                }
                var job = _ffmpeg.StartConcatJob(
                    paths,
                    body,
                    ff,
                    body.OutputToClipboard ? p => _copyFilesToClipboard([p]) : null);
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
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message, businessRestriction = ex.IsBusinessRestriction }, ct);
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
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message, businessRestriction = ex.IsBusinessRestriction }, ct);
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
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message, businessRestriction = ex.IsBusinessRestriction }, ct);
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
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message, businessRestriction = ex.IsBusinessRestriction }, ct);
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
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message, businessRestriction = ex.IsBusinessRestriction }, ct);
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
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message, businessRestriction = ex.IsBusinessRestriction }, ct);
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
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message, businessRestriction = ex.IsBusinessRestriction }, ct);
                }
                break;
            }
            case ("POST", "/api/dashen/season-ranks"):
            {
                var cred = _dashenStore.Load();
                if (cred == null)
                {
                    await WriteJsonAsync(res, 401, new { error = "请先登录网易大神账号后再查看全赛季段位汇总。" }, ct);
                    return;
                }
                var body = await ReadJsonAsync<DashenSeasonRanksRequest>(req, ct);
                if (body == null)
                {
                    await WriteJsonAsync(res, 400, new { error = "查询参数格式错误" }, ct);
                    return;
                }
                try
                {
                    var seasonRanks = await _dashenClient.QuerySeasonRanksAsync(cred, body, ct);
                    await WriteJsonAsync(res, 200, seasonRanks, ct);
                }
                catch (DashenApiException ex)
                {
                    await WriteJsonAsync(res, MapDashenStatusCode(ex.StatusCode), new { error = ex.Message, businessRestriction = ex.IsBusinessRestriction }, ct);
                }
                break;
            }
            case ("POST", "/api/dashen/reset-cooldown"):
            {
                _dashenClient.ResetGuardCooldown();
                var (blocked403, cooldownSec) = _dashenClient.GetGuardState();
                await WriteJsonAsync(res, 200, new { ok = true, blocked403, cooldownRemainingSec = cooldownSec }, ct);
                break;
            }
            case ("GET", "/api/dashen/encounters"):
            {
                var cred = _dashenStore.Load();
                var rawBnetIds = req.QueryString["bnetIds"];
                if (!string.IsNullOrWhiteSpace(rawBnetIds))
                {
                    var ids = rawBnetIds
                        .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                        .Distinct(StringComparer.OrdinalIgnoreCase)
                        .Take(24)
                        .ToList();
                    var encounters = _dashenClient.QueryEncountersByBnetIds(ids, cred?.RoleId);
                    await WriteJsonAsync(res, 200, new { encounters }, ct);
                }
                else
                {
                    var minMatches = int.TryParse(req.QueryString["minMatches"], out var parsedMin)
                        ? Math.Clamp(parsedMin, 1, 10)
                        : 2;
                    var limit = int.TryParse(req.QueryString["limit"], out var parsedLimit)
                        ? Math.Clamp(parsedLimit, 1, 100)
                        : 50;
                    var items = _dashenClient.GetTopEncounters(cred?.RoleId, minMatches: minMatches, limit: limit);
                    await WriteJsonAsync(res, 200, new { items }, ct);
                }
                break;
            }
            case ("GET", "/api/dashen/bookmarks"):
            {
                var bookmarks = _store.GetDashenBookmarks();
                await WriteJsonAsync(res, 200, new { bookmarks }, ct);
                break;
            }
            case ("POST", "/api/dashen/bookmarks"):
            {
                var body = await ReadJsonAsync<DashenBookmarkDto>(req, ct);
                if (body == null ||
                    (string.IsNullOrWhiteSpace(body.BattleTag) && string.IsNullOrWhiteSpace(body.CustomerToken)))
                {
                    await WriteJsonAsync(res, 400, new { error = "请至少提供战网 ID（BattleTag）或 CustomerToken。" }, ct);
                    return;
                }
                var saved = _store.UpsertDashenBookmark(body);
                await WriteJsonAsync(res, 200, new { ok = true, bookmark = saved }, ct);
                break;
            }
            case ("DELETE", "/api/dashen/bookmarks"):
            {
                var id = req.QueryString["id"] ?? string.Empty;
                var deleted = _store.DeleteDashenBookmark(id);
                await WriteJsonAsync(res, 200, new { ok = deleted }, ct);
                break;
            }
            case ("GET", "/api/dashen/match-notes"):
            {
                await WriteJsonAsync(res, 200, new { notes = _store.GetMatchNotes() }, ct);
                break;
            }
            case ("POST", "/api/dashen/match-notes"):
            {
                var body = await ReadJsonAsync<SaveMatchNoteRequest>(req, ct);
                var matchId = body?.MatchId?.Trim() ?? string.Empty;
                if (string.IsNullOrEmpty(matchId) || matchId.Length > 128)
                {
                    await WriteJsonAsync(res, 400, new { error = "请提供有效的对局 ID（1-128 字符）。" }, ct);
                    return;
                }
                var saved = _store.SaveMatchNote(matchId, body?.Note, body?.Tags);
                await WriteJsonAsync(res, 200, new { ok = true, note = saved, deleted = saved == null }, ct);
                break;
            }
            case ("DELETE", "/api/dashen/match-notes"):
            {
                var matchId = req.QueryString["matchId"] ?? string.Empty;
                var deleted = _store.DeleteMatchNote(matchId);
                await WriteJsonAsync(res, 200, new { ok = true, deleted }, ct);
                break;
            }
            case ("POST", "/api/dashen/cache-clear"):
            {
                var (memoryCleared, diskCleared) = _dashenClient.ClearAllCaches();
                await WriteJsonAsync(res, 200, new { ok = true, memoryCleared, diskCleared }, ct);
                break;
            }
            case ("GET", "/api/dashen/local-analytics"):
            {
                var cred = _dashenStore.Load();
                var analytics = _dashenClient.ComputeLocalAnalytics(cred?.RoleId, cred?.SavedBattleTag);
                await WriteJsonAsync(res, 200, analytics, ct);
                break;
            }
            case ("GET", "/api/dashen/cached-match-ids"):
            {
                await WriteJsonAsync(res, 200, new { ids = _dashenClient.GetCachedMatchIds() }, ct);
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
            var thumbExists = File.Exists(thumbPath);
            var mediaVersion = thumbExists
                ? $"{Path.GetFileNameWithoutExtension(thumbPath)}_{File.GetLastWriteTimeUtc(thumbPath).Ticks}"
                : Path.GetFileNameWithoutExtension(thumbPath);

            var ext = fi.Extension;
            var durationSec = ext.Equals(".mp4", StringComparison.OrdinalIgnoreCase) ||
                              ext.Equals(".mov", StringComparison.OrdinalIgnoreCase) ||
                              ext.Equals(".m4v", StringComparison.OrdinalIgnoreCase)
                ? OverwatchMp4MetadataParser.TryReadDurationSeconds(fi.FullName)
                : 0;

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
                DurationSec = durationSec,
                Metadata = meta,
                MediaVersion = mediaVersion,
                HasThumb = thumbExists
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

    private static readonly HashSet<string> WindowsReservedFileStems = new(StringComparer.OrdinalIgnoreCase)
    {
        "CON", "PRN", "AUX", "NUL",
        "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
    };

    private static string? SanitizeBatchRenameTarget(string? rawName, string originalExt)
    {
        var text = rawName?.Trim() ?? string.Empty;
        if (string.IsNullOrEmpty(text)) return null;
        if (text.Contains('/') || text.Contains('\\')) return null;

        if (text.EndsWith(".mp4", StringComparison.OrdinalIgnoreCase) ||
            text.EndsWith(".webm", StringComparison.OrdinalIgnoreCase))
        {
            text = text[..^Path.GetExtension(text).Length];
        }

        var invalid = Path.GetInvalidFileNameChars();
        var sb = new StringBuilder(text.Length);
        foreach (var ch in text)
        {
            if (Array.IndexOf(invalid, ch) >= 0 || char.IsControl(ch))
                sb.Append('_');
            else
                sb.Append(ch);
        }

        var stem = Regex.Replace(sb.ToString().Trim(), @"\s+", " ").TrimEnd('.', ' ');
        if (string.IsNullOrEmpty(stem) || stem is "." or "..") return null;
        if (WindowsReservedFileStems.Contains(stem)) stem += "_ow";
        if (stem.Length > 140) stem = stem[..140].TrimEnd('.', ' ');
        if (string.IsNullOrEmpty(stem)) return null;

        return stem + originalExt;
    }

    private void MigrateThumbCache(
        string oldPath,
        long oldLength,
        DateTime oldWriteUtc,
        string newPath,
        long newLength,
        DateTime newWriteUtc)
    {
        try
        {
            var oldThumb = FfmpegService.GetThumbCachePath(_store.ThumbCacheDir, oldPath, oldLength, oldWriteUtc);
            var newThumb = FfmpegService.GetThumbCachePath(_store.ThumbCacheDir, newPath, newLength, newWriteUtc);
            if (!File.Exists(oldThumb) || string.Equals(oldThumb, newThumb, StringComparison.OrdinalIgnoreCase))
                return;
            Directory.CreateDirectory(_store.ThumbCacheDir);
            File.Move(oldThumb, newThumb, overwrite: true);
        }
        catch
        {
            // 缩略图迁移失败不影响主文件操作，下次访问时会自动重建
        }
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

    private async Task ServeExportPreviewAsync(HttpListenerRequest req, HttpListenerResponse res, bool isHead, CancellationToken ct)
    {
        var jobId = req.QueryString["jobId"] ?? string.Empty;
        var job = string.IsNullOrWhiteSpace(jobId) ? null : _ffmpeg.GetJobStatus(jobId);
        if (job is not { State: "completed" } ||
            string.IsNullOrWhiteSpace(job.OutputPath) ||
            !File.Exists(job.OutputPath))
        {
            res.StatusCode = 404;
            return;
        }

        var contentType = Path.GetExtension(job.OutputPath).ToLowerInvariant() switch
        {
            ".gif" => "image/gif",
            ".webm" => "video/webm",
            _ => "video/mp4"
        };
        await ServeFileRangeAsync(job.OutputPath, contentType, req, res, isHead, ct);
    }

    private async Task ServeVideoRangeAsync(HttpListenerRequest req, HttpListenerResponse res, bool isHead, CancellationToken ct)
    {
        var fullPath = ResolveSafeVideoPath(req.QueryString["name"]);
        if (fullPath == null || !File.Exists(fullPath))
        {
            res.StatusCode = 404;
            return;
        }

        var contentType = Path.GetExtension(fullPath).Equals(".webm", StringComparison.OrdinalIgnoreCase)
            ? "video/webm"
            : "video/mp4";
        await ServeFileRangeAsync(fullPath, contentType, req, res, isHead, ct);
    }

    private static async Task ServeFileRangeAsync(string fullPath, string contentType, HttpListenerRequest req, HttpListenerResponse res, bool isHead, CancellationToken ct)
    {
        await using var fs = new FileStream(fullPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
        var totalLength = fs.Length;
        res.ContentType = contentType;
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

    private FfmpegResolution ResolveFfmpeg() => FfmpegService.ResolveFfmpegPath(_store.GetSettings().CustomFfmpegPath);

    private static FfmpegDownloadStatus WithFfmpegResolution(FfmpegDownloadStatus status, FfmpegResolution resolution) =>
        status with { Available = resolution.Available, Path = resolution.Path, Source = resolution.Source };

    private sealed record IgnoreVersionRequest(string? Version);
    private sealed record DownloadFfmpegRequest(bool Force = false);
    private sealed record DismissFfmpegPromptRequest(bool? Dismissed);

    private static bool IsStaticPath(string path) =>
        !path.StartsWith("/api/", StringComparison.OrdinalIgnoreCase) &&
        !path.StartsWith("/media/", StringComparison.OrdinalIgnoreCase) &&
        (path == "/" || path.StartsWith("/assets/", StringComparison.OrdinalIgnoreCase) ||
         StaticContentTypes.ContainsKey(Path.GetExtension(path)));

    private static async Task ServeEmbeddedStaticAsync(string path, HttpListenerResponse res, CancellationToken ct)
    {
        var name = StaticPrefix + path.TrimStart('/').Replace('/', '.');
        await using var stream = StaticResources.TryGetValue(name, out var resourceName)
            ? StaticAssembly.GetManifestResourceStream(resourceName)
            : null;
        if (stream == null)
        {
            res.StatusCode = path.Equals("/favicon.ico", StringComparison.OrdinalIgnoreCase) ? 204 : 404;
            return;
        }

        res.StatusCode = 200;
        res.ContentType = StaticContentTypes.GetValueOrDefault(Path.GetExtension(path), "application/octet-stream");
        if (path.StartsWith("/assets/", StringComparison.OrdinalIgnoreCase) &&
            Regex.IsMatch(Path.GetFileName(path), @"-[A-Za-z0-9_-]{8,}\.[^.]+$"))
        {
            res.Headers["Cache-Control"] = "public, max-age=31536000, immutable";
        }
        res.ContentLength64 = stream.Length;
        await stream.CopyToAsync(res.OutputStream, ct);
    }

    private sealed class RequestPayloadTooLargeException(string message) : Exception(message);

    private static string FormatPayloadLimitMessage(int maxBytes) =>
        maxBytes >= 1024 * 1024
            ? $"请求体超过限制（最大 {maxBytes / (1024 * 1024)} MB）"
            : $"请求体超过限制（最大 {maxBytes} 字节）";

    internal static async Task<string> ReadStreamTextLimitedAsync(
        Stream stream,
        Encoding encoding,
        int maxBytes,
        CancellationToken ct)
    {
        if (maxBytes < 0) throw new ArgumentOutOfRangeException(nameof(maxBytes));

        using var ms = new MemoryStream(Math.Min(Math.Max(maxBytes, 0), 4096));
        var buffer = new byte[Math.Min(8192, Math.Max(maxBytes + 1, 1))];
        var total = 0;

        while (true)
        {
            var remainingAllowed = maxBytes + 1 - total;
            var toRead = Math.Min(buffer.Length, remainingAllowed);
            var read = await stream.ReadAsync(buffer.AsMemory(0, toRead), ct);
            if (read == 0) break;

            total += read;
            if (total > maxBytes)
                throw new RequestPayloadTooLargeException(FormatPayloadLimitMessage(maxBytes));

            ms.Write(buffer, 0, read);
        }

        return ms.Length == 0 ? string.Empty : encoding.GetString(ms.GetBuffer(), 0, (int)ms.Length);
    }

    private static async Task<T?> ReadJsonAsync<T>(HttpListenerRequest req, CancellationToken ct, int maxBytes = 10 * 1024 * 1024)
    {
        if (req.ContentLength64 > maxBytes)
            throw new RequestPayloadTooLargeException(FormatPayloadLimitMessage(maxBytes));

        var text = await ReadStreamTextLimitedAsync(req.InputStream, Encoding.UTF8, maxBytes, ct);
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

    private sealed class MetadataImportRequest
    {
        public int SchemaVersion { get; set; } = 1;
        public DateTime? ExportedAt { get; set; }
        public Dictionary<string, VideoMetadata>? Videos { get; set; }
        public List<DashenBookmarkDto>? Bookmarks { get; set; }
        public Dictionary<string, DashenMatchNoteDto>? MatchNotes { get; set; }
        public bool OverwriteExisting { get; set; }
    }

    public void Dispose()
    {
        _cts.Cancel();
        _ffmpegDownloader.Dispose();
        if (_ownsUpdateCoordinator) _updateCoordinator.Stop();
        try { _listener.Stop(); } catch { }
        try { _listener.Close(); } catch { }
        if (_ownsDashenClient) _dashenClient.Dispose();
        _cts.Dispose();
    }
}
