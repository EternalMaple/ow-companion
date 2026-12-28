using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using OwPotgManager.Models;

namespace OwPotgManager.Services;

public sealed class DashenApiException : Exception
{
    public int StatusCode { get; }
    public bool IsBusinessRestriction { get; }
    public DashenApiException(string message, int statusCode = 0, bool isBusinessRestriction = false) : base(message)
    {
        StatusCode = statusCode;
        IsBusinessRestriction = isBusinessRestriction;
    }
}

public sealed class DashenStatsClient : IDisposable
{
    private const string ApiRoot = "https://datamsapi.ds.163.com/v1/a19ld5tool";
    private const string ClientType = "60";
    private const string OriginUrl = "https://act.ds.163.com";
    private const string RefererUrl = "https://act.ds.163.com/";
    private const string UserAgent =
        "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36 app/df_client dfVersion/100111";
    private static readonly TimeSpan MinInterval = TimeSpan.FromMilliseconds(400);
    private static readonly TimeSpan BatchThrottleDelay = TimeSpan.FromMilliseconds(350);
    private const int Blocked403CooldownSeconds = 90;
    private static readonly TimeSpan MemoryCacheTtl = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan RankCacheTtl = TimeSpan.FromHours(24);
    private static readonly TimeSpan CurrentSeasonHistoryCacheTtl = TimeSpan.FromHours(6);
    private static readonly string[] AllCnSeasons = ["26", "25", "24", "23", "22", "21", "20", "19", "18", "17", "16", "15"];
    private static readonly string[] MatchRankProbeSeasons = [string.Empty, "25", "24", "23"];
    private static readonly ConcurrentDictionary<string, string> DynamicHeroIcons = new(StringComparer.OrdinalIgnoreCase);

    private static readonly HashSet<string> UnrankedSentinels = new(StringComparer.OrdinalIgnoreCase)
    {
        "", "0", "none", "null", "unranked", "placement", "placements", "placing", "未定级", "定级中"
    };

    private sealed class CachedRoleRank
    {
        public string RankText { get; set; } = string.Empty;
        public string Season { get; set; } = string.Empty;
    }

    private sealed class CachedPlayerRankEntry
    {
        public Dictionary<string, CachedRoleRank> Roles { get; set; } = new(StringComparer.OrdinalIgnoreCase);
        public string LatestRankedSeason { get; set; } = string.Empty;
        public DateTime UpdatedUtc { get; set; } = DateTime.UtcNow;
        public bool HasAnyRank => Roles.Count > 0;
    }

    private sealed class CachedSeasonRankSnapshot
    {
        public string Season { get; set; } = string.Empty;
        public bool HasData { get; set; }
        public int TotalGames { get; set; }
        public int TotalWins { get; set; }
        public double WinRate { get; set; }
        public List<DashenSeasonRoleRankDto> Roles { get; set; } = new();
        public DateTime UpdatedUtc { get; set; } = DateTime.UtcNow;
    }

    private readonly HttpClient _http;
    private readonly bool _isCustomHandler;
    private readonly string _matchCacheDir;
    private readonly string _rankCachePath;
    private readonly string _seasonRankCachePath;
    private readonly object _rankCacheLock = new();
    private Dictionary<string, CachedPlayerRankEntry> _rankCache = new(StringComparer.OrdinalIgnoreCase);
    private readonly object _seasonRankCacheLock = new();
    private Dictionary<string, Dictionary<string, CachedSeasonRankSnapshot>> _seasonRankCache = new(StringComparer.OrdinalIgnoreCase);
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly ConcurrentDictionary<string, string> _customerTokenCache = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, string> _selfCustomerTokenCache = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, string> _knownBattleTagTokens = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, (DateTime ExpiresUtc, DashenPlayerOverview Value)> _playerCache = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, (DateTime ExpiresUtc, DashenFriendsResponse Value)> _friendsCache = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, (DateTime ExpiresUtc, DashenMatchDetailResponse Value)> _matchDetailCache = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, (DateTime ExpiresUtc, DashenShareReportResponse Value)> _shareReportCache = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, (DateTime ExpiresUtc, DashenHeroBillboardResponse Value)> _heroBillboardCache = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, (DateTime ExpiresUtc, DashenProvinceRankResponse Value)> _provinceRankCache = new(StringComparer.Ordinal);

    private readonly object _guardLock = new();
    private DateTime _lastFinishedUtc = DateTime.MinValue;
    private bool _blocked403;
    private DateTime _retryAfterUtc = DateTime.MinValue;

    private readonly object _encounterLock = new();
    private Dictionary<string, DashenEncounterSummaryDto>? _encounterIndex;
    private int _encounterFileCount;
    private long _encounterMaxWriteTicks;

    public DashenStatsClient(string? customDataDir = null, HttpMessageHandler? customHandler = null)
    {
        var dataDir = customDataDir ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "OwPotgManager");
        _matchCacheDir = Path.Combine(dataDir, "dashen-match-cache");
        Directory.CreateDirectory(_matchCacheDir);
        _rankCachePath = Path.Combine(dataDir, "dashen-rank-cache.json");
        _seasonRankCachePath = Path.Combine(dataDir, "dashen-season-ranks-cache.json");
        LoadRankCacheFromDisk();
        LoadSeasonRankCacheFromDisk();

        _isCustomHandler = customHandler != null;
        _http = customHandler != null ? new HttpClient(customHandler) : new HttpClient();
        _http.Timeout = TimeSpan.FromSeconds(15);
    }

    public (bool Blocked403, int CooldownRemainingSec) GetGuardState()
    {
        lock (_guardLock)
        {
            var now = DateTime.UtcNow;
            if (_retryAfterUtc != DateTime.MinValue && _retryAfterUtc <= now)
            {
                _blocked403 = false;
                _retryAfterUtc = DateTime.MinValue;
            }
            var rem = _retryAfterUtc > now
                ? (int)Math.Ceiling((_retryAfterUtc - now).TotalSeconds)
                : 0;
            return (_blocked403, rem);
        }
    }

    public void ResetGuardCooldown()
    {
        lock (_guardLock)
        {
            _blocked403 = false;
            _retryAfterUtc = DateTime.MinValue;
        }
    }

    public (int MemoryCleared, int DiskCleared) ClearAllCaches()
    {
        var mem = _playerCache.Count
                  + _friendsCache.Count
                  + _matchDetailCache.Count
                  + _shareReportCache.Count
                  + _heroBillboardCache.Count
                  + _provinceRankCache.Count
                  + _customerTokenCache.Count
                  + _selfCustomerTokenCache.Count
                  + _knownBattleTagTokens.Count;

        _playerCache.Clear();
        _friendsCache.Clear();
        _matchDetailCache.Clear();
        _shareReportCache.Clear();
        _heroBillboardCache.Clear();
        _provinceRankCache.Clear();
        _customerTokenCache.Clear();
        _selfCustomerTokenCache.Clear();
        _knownBattleTagTokens.Clear();

        var disk = ClearRankCache() + ClearSeasonRankCache();
        if (Directory.Exists(_matchCacheDir))
        {
            foreach (var fi in new DirectoryInfo(_matchCacheDir).EnumerateFiles("v2_*.json"))
            {
                try
                {
                    fi.Delete();
                    disk++;
                }
                catch
                {
                    // Ignore transient file lock
                }
            }
        }
        InvalidateEncounterIndex();

        return (mem, disk);
    }

    public void ClearAuthCaches()
    {
        _selfCustomerTokenCache.Clear();
        _matchDetailCache.Clear();
        _playerCache.Clear();
        _friendsCache.Clear();
        _shareReportCache.Clear();
        _provinceRankCache.Clear();
        _heroBillboardCache.Clear();
        _customerTokenCache.Clear();
        _knownBattleTagTokens.Clear();
        ClearRankCache();
        ClearSeasonRankCache();
        InvalidateEncounterIndex();
    }

    public void TripBlocked403ForTest()
    {
        lock (_guardLock)
        {
            _blocked403 = true;
            _retryAfterUtc = DateTime.UtcNow.AddSeconds(Blocked403CooldownSeconds);
        }
    }

    public string? TryGetCachedSelfCustomerToken(string? roleId)
    {
        if (string.IsNullOrWhiteSpace(roleId)) return null;
        return _selfCustomerTokenCache.TryGetValue(roleId.Trim(), out var tok) && !string.IsNullOrWhiteSpace(tok)
            ? tok
            : null;
    }

    public static string NormalizeGameMode(string? gameMode)
    {
        var m = (gameMode ?? string.Empty).Trim().ToLowerInvariant();
        if (m is "leisure" or "quick" or "quickplay" or "qp" or "leisureopen" or "quickopen" or "快速" or "快速游戏")
            return "leisure";
        return "sport";
    }

    public static string GameModeToZh(string mode) =>
        string.Equals(mode, "leisure", StringComparison.OrdinalIgnoreCase) ? "快速游戏" : "竞技比赛";

    public static string NormalizeSeason(string? season)
    {
        var s = (season ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(s) ||
            string.Equals(s, "current", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(s, "all", StringComparison.OrdinalIgnoreCase) ||
            s == "当前" || s == "当前赛季")
            return string.Empty;
        return s;
    }

    public async Task<DashenPlayerOverview> QueryPlayerOverviewAsync(
        DashenCredential cred,
        DashenPlayerRequest req,
        CancellationToken ct)
    {
        var btag = (req.BattleTag ?? string.Empty).Replace('＃', '#').Trim();
        var customerToken = (req.CustomerToken ?? string.Empty).Trim();
        if (!string.IsNullOrWhiteSpace(cred.RoleId) && !string.IsNullOrWhiteSpace(cred.SelfCustomerToken))
            _selfCustomerTokenCache.TryAdd(cred.RoleId, cred.SelfCustomerToken.Trim());

        var isSelf = req.Self ||
                     (!string.IsNullOrWhiteSpace(btag) &&
                      !string.IsNullOrWhiteSpace(cred.SavedBattleTag) &&
                      string.Equals(btag, cred.SavedBattleTag.Trim(), StringComparison.OrdinalIgnoreCase));

        if (string.IsNullOrWhiteSpace(customerToken) && string.IsNullOrWhiteSpace(btag) && !isSelf)
            throw new DashenApiException("请输入要查询的国服战网 ID（例如 玩家#12345）。", 400);

        var mode = NormalizeGameMode(req.GameMode);
        var season = NormalizeSeason(req.Season);
        var page = Math.Max(1, req.Page);

        if (string.IsNullOrWhiteSpace(customerToken))
        {
            if (isSelf &&
                _selfCustomerTokenCache.TryGetValue(cred.RoleId, out var selfCachedTok) &&
                !string.IsNullOrWhiteSpace(selfCachedTok))
            {
                customerToken = selfCachedTok;
            }

            if (string.IsNullOrWhiteSpace(customerToken) && isSelf && !string.IsNullOrWhiteSpace(cred.RoleId))
            {
                var selfLocalById = TryResolveSelfTokenByBnetIdFromLocalCache(cred.RoleId);
                if (!string.IsNullOrWhiteSpace(selfLocalById))
                {
                    customerToken = selfLocalById;
                    _selfCustomerTokenCache[cred.RoleId] = customerToken;
                }
            }

            JsonElement? lastSearchRoot = null;
            if (string.IsNullOrWhiteSpace(customerToken) && !string.IsNullOrWhiteSpace(btag))
            {
                var tokenKey = $"{cred.RoleId}|{btag}";
                if (!_customerTokenCache.TryGetValue(tokenKey, out customerToken!) || string.IsNullOrWhiteSpace(customerToken))
                {
                    var localHit = TryResolveTokenFromLocalIndex(btag);
                    if (!string.IsNullOrWhiteSpace(localHit))
                    {
                        customerToken = localHit;
                        _customerTokenCache[tokenKey] = customerToken;
                        if (isSelf) _selfCustomerTokenCache[cred.RoleId] = customerToken;
                    }
                    else
                    {
                        using var searchDoc = await SearchBnetAccountAsync(cred, btag, ct);
                        lastSearchRoot = searchDoc.RootElement.Clone();
                        customerToken = ExtractCustomerToken(searchDoc.RootElement, btag);
                        if (!string.IsNullOrWhiteSpace(customerToken))
                        {
                            _customerTokenCache[tokenKey] = customerToken;
                            RegisterKnownBattleTagToken(btag, customerToken);
                            if (isSelf) _selfCustomerTokenCache[cred.RoleId] = customerToken;
                        }
                    }
                }
            }

            if (string.IsNullOrWhiteSpace(customerToken) && isSelf)
            {
                var shareBundle = await FetchBestShareReportAsync(cred, mode, ct);
                var exactName = shareBundle.ExactName;

                if (!string.IsNullOrWhiteSpace(exactName) &&
                    !string.Equals(exactName, btag, StringComparison.Ordinal))
                {
                    using var retryDoc = await SearchBnetAccountAsync(cred, exactName, ct);
                    lastSearchRoot = retryDoc.RootElement.Clone();
                    customerToken = ExtractCustomerToken(retryDoc.RootElement, exactName);
                    if (!string.IsNullOrWhiteSpace(customerToken))
                    {
                        _selfCustomerTokenCache[cred.RoleId] = customerToken;
                        _customerTokenCache[$"{cred.RoleId}|{exactName}"] = customerToken;
                        btag = exactName;
                    }
                }

                if (string.IsNullOrWhiteSpace(customerToken))
                {
                    DashenFriendsResponse? friendsResp = null;
                    try
                    {
                        friendsResp = await QueryFriendsAsync(cred, mode, season, ct);
                        if (_selfCustomerTokenCache.TryGetValue(cred.RoleId, out var tokFromSelfCache) &&
                            !string.IsNullOrWhiteSpace(tokFromSelfCache))
                        {
                            customerToken = tokFromSelfCache;
                        }
                        else
                        {
                            var matchFriend = friendsResp.Friends.FirstOrDefault(f =>
                                !string.IsNullOrWhiteSpace(f.CustomerToken) &&
                                (string.Equals(f.BnetId, cred.RoleId, StringComparison.OrdinalIgnoreCase) ||
                                 (!string.IsNullOrWhiteSpace(exactName) && string.Equals(f.BattleTag, exactName, StringComparison.OrdinalIgnoreCase)) ||
                                 (!string.IsNullOrWhiteSpace(btag) && string.Equals(f.BattleTag, btag, StringComparison.OrdinalIgnoreCase))));
                            if (matchFriend != null)
                            {
                                customerToken = matchFriend.CustomerToken;
                                _selfCustomerTokenCache[cred.RoleId] = customerToken;
                            }
                        }

                        if (!string.IsNullOrWhiteSpace(customerToken) &&
                            string.IsNullOrWhiteSpace(btag) &&
                            !string.IsNullOrWhiteSpace(exactName))
                        {
                            btag = exactName;
                        }
                    }
                    catch (DashenApiException ex) when (ex.StatusCode is not (401 or 403 or 429))
                    {
                        // Ignore non-fatal friends lookup failure during self-report fallback
                    }

                    if (string.IsNullOrWhiteSpace(customerToken) && friendsResp != null)
                    {
                        try
                        {
                            customerToken = await TryDiscoverSelfTokenFromFriendsAsync(
                                cred, btag, exactName, mode, season, shareBundle, friendsResp, ct);
                        }
                        catch (DashenApiException ex) when (ex.IsBusinessRestriction)
                        {
                            // 他人战绩受限时忽略，继续回退本人账号端点或战报概览
                        }
                        if (!string.IsNullOrWhiteSpace(customerToken))
                        {
                            _selfCustomerTokenCache[cred.RoleId] = customerToken;
                            if (string.IsNullOrWhiteSpace(btag) && !string.IsNullOrWhiteSpace(exactName))
                                btag = exactName;
                        }
                    }
                }

                var selfFullKey = $"self:{cred.RoleId}|{mode}|{season}|{page}";
                if (string.IsNullOrWhiteSpace(customerToken))
                {
                    if (!req.Refresh && _playerCache.TryGetValue(selfFullKey, out var selfCachedOverview) && selfCachedOverview.ExpiresUtc > DateTime.UtcNow)
                        return CloneOverview(selfCachedOverview.Value, fromCache: true);

                    var selfFull = await TryQuerySelfFullOverviewAsync(
                        cred,
                        !string.IsNullOrWhiteSpace(btag) ? btag : exactName,
                        mode,
                        season,
                        page,
                        ct);
                    if (selfFull != null)
                    {
                        _playerCache[selfFullKey] = (DateTime.UtcNow.Add(MemoryCacheTtl), selfFull);
                        return selfFull;
                    }
                }

                if (string.IsNullOrWhiteSpace(customerToken) && shareBundle.HasContent)
                {
                    return BuildDegradedShareReportOverview(cred, btag, exactName, mode, season, shareBundle, lastSearchRoot);
                }
            }

            if (string.IsNullOrWhiteSpace(customerToken))
                throw new DashenApiException(BuildSearchNotFoundMessage(btag, lastSearchRoot), 404);
        }

        var cacheKey = $"{cred.RoleId}|{customerToken}|{mode}|{season}|{page}";
        if (!req.Refresh && _playerCache.TryGetValue(cacheKey, out var cached) && cached.ExpiresUtc > DateTime.UtcNow)
            return CloneOverview(cached.Value, fromCache: true);

        using var cardDoc = page == 1 ? await QueryCardAsync(cred, customerToken, ct) : null;
        using var countDoc = page == 1 ? await QueryCountInfoAsync(cred, customerToken, mode, season, ct) : null;
        using var listDoc = await QueryMatchListAsync(cred, customerToken, mode, page, season, ct);

        var overview = ParsePlayerOverview(
            btag,
            customerToken,
            mode,
            season,
            cardDoc?.RootElement,
            countDoc?.RootElement,
            listDoc.RootElement);

        if (overview.RoleRanks.Any(r => r.IsRanked))
        {
            HarvestOverviewRanks(overview);
        }
        else if (page == 1 && string.IsNullOrEmpty(season))
        {
            await TryApplyOverviewRankFallbackAsync(
                cred, overview, customerToken, mode, req.Refresh, useAccountEndpoint: false, ct);
        }

        if (!string.IsNullOrWhiteSpace(overview.BattleTag) && !string.IsNullOrWhiteSpace(overview.CustomerToken))
            RegisterKnownBattleTagToken(overview.BattleTag, overview.CustomerToken);

        _playerCache[cacheKey] = (DateTime.UtcNow.Add(MemoryCacheTtl), overview);
        return overview;
    }

    public Task<DashenMatchDetailResponse> QueryMatchDetailAsync(
        DashenCredential cred,
        string customerToken,
        string matchId,
        CancellationToken ct) =>
        QueryMatchDetailAsync(cred, customerToken, matchId, null, ct);

    public async Task<DashenMatchDetailResponse> QueryMatchDetailAsync(
        DashenCredential cred,
        string customerToken,
        string matchId,
        string? gameMode = null,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(matchId))
            throw new DashenApiException("缺少对局 ID。", 400);

        var mode = NormalizeGameMode(gameMode);
        var cleanToken = (customerToken ?? string.Empty).Trim();
        var useOwnAccount = string.IsNullOrWhiteSpace(cleanToken);
        // 磁盘保留原始响应，内存中的解析结果按当前账号和模式隔离。
        var memKey = $"{cred.RoleId}|{mode}|{cleanToken}|{matchId}";

        if (_matchDetailCache.TryGetValue(memKey, out var memCached) && memCached.ExpiresUtc > DateTime.UtcNow)
        {
            var clonedMem = CloneMatchDetail(memCached.Value, fromCache: true);
            ApplyCachedRanksToMatchDetail(clonedMem);
            ApplyEncountersToMatchDetail(clonedMem, cred.RoleId);
            return clonedMem;
        }

        var rawIdentity = useOwnAccount ? $"self|{cred.RoleId}|{matchId}" : $"{cleanToken}|{matchId}";
        var shortHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(rawIdentity)))[..8].ToLowerInvariant();
        var cachePath = useOwnAccount
            ? Path.Combine(_matchCacheDir, $"v2_self_{SanitizeFilePart(cred.RoleId)}_{SanitizeFilePart(matchId)}_{shortHash}.json")
            : Path.Combine(_matchCacheDir, $"v2_{SanitizeFilePart(cleanToken)}_{SanitizeFilePart(matchId)}_{shortHash}.json");
        if (File.Exists(cachePath))
        {
            try
            {
                var cachedJson = await File.ReadAllTextAsync(cachePath, ct);
                using var cachedDoc = JsonDocument.Parse(cachedJson);
                var parsedCached = ParseMatchDetail(matchId, cachedDoc.RootElement, mode, cleanToken);
                HarvestSelfCustomerToken(cred.RoleId, parsedCached, allowIsSelfFlag: useOwnAccount);
                HarvestMatchKnownTokens(parsedCached);
                HarvestMatchDetailRanks(parsedCached);
                ApplyCachedRanksToMatchDetail(parsedCached);
                _matchDetailCache[memKey] = (DateTime.UtcNow.Add(MemoryCacheTtl), parsedCached);
                var clonedDisk = CloneMatchDetail(parsedCached, fromCache: true);
                ApplyEncountersToMatchDetail(clonedDisk, cred.RoleId);
                return clonedDisk;
            }
            catch
            {
                // Corrupt cache entry will be re-fetched cleanly
            }
        }

        string rawJson;
        if (useOwnAccount)
        {
            using var doc = await SendAccountGetJsonAsync(
                cred,
                "queryMatchInfo",
                new Dictionary<string, string> { ["matchId"] = matchId },
                ct);
            rawJson = doc.RootElement.GetRawText();
        }
        else
        {
            var endpoint = $"{ApiRoot}/customer/queryMatchInfo?matchId={Uri.EscapeDataString(matchId)}&token={Uri.EscapeDataString(cleanToken)}";
            rawJson = await SendRawGetAsync(cred, endpoint, ct);
        }

        using var parsedDoc = JsonDocument.Parse(rawJson);
        var parsed = ParseMatchDetail(matchId, parsedDoc.RootElement, mode, cleanToken);
        HarvestSelfCustomerToken(cred.RoleId, parsed, allowIsSelfFlag: useOwnAccount);
        HarvestMatchKnownTokens(parsed);
        HarvestMatchDetailRanks(parsed);
        ApplyCachedRanksToMatchDetail(parsed);
        _matchDetailCache[memKey] = (DateTime.UtcNow.Add(MemoryCacheTtl), parsed);
        var tmp = cachePath + "." + Path.GetRandomFileName();
        try
        {
            await File.WriteAllTextAsync(tmp, rawJson, ct);
            File.Move(tmp, cachePath, overwrite: true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // 缓存不可写时仍可显示本次查询结果。
        }
        finally
        {
            try { File.Delete(tmp); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        }
        var freshResult = CloneMatchDetail(parsed, fromCache: false);
        ApplyEncountersToMatchDetail(freshResult, cred.RoleId);
        return freshResult;
    }

    private void HarvestSelfCustomerToken(string roleId, DashenMatchDetailResponse detail, bool allowIsSelfFlag)
    {
        if (string.IsNullOrWhiteSpace(roleId)) return;
        foreach (var p in detail.Allies.Concat(detail.Enemies))
        {
            if (string.IsNullOrWhiteSpace(p.CustomerToken)) continue;
            var matchedById = string.Equals(p.BnetId, roleId, StringComparison.OrdinalIgnoreCase);
            if (matchedById || (allowIsSelfFlag && p.IsSelf))
            {
                _selfCustomerTokenCache[roleId] = p.CustomerToken.Trim();
                return;
            }
        }
    }

    private async Task<DashenPlayerOverview?> TryQuerySelfFullOverviewAsync(
        DashenCredential cred,
        string btag,
        string mode,
        string season,
        int page,
        CancellationToken ct)
    {
        var cardParams = new Dictionary<string, string>();
        if (!string.IsNullOrEmpty(season)) cardParams["season"] = season;

        var countParams = new Dictionary<string, string> { ["gameMode"] = mode };
        if (!string.IsNullOrEmpty(season)) countParams["season"] = season;

        var listParams = new Dictionary<string, string>
        {
            ["gameMode"] = mode,
            ["page"] = page.ToString(CultureInfo.InvariantCulture)
        };
        if (!string.IsNullOrEmpty(season)) listParams["season"] = season;

        using var cardDoc = page == 1 ? await TryAccountGetOptionalAsync(cred, "queryCard", cardParams, ct) : null;
        using var countDoc = page == 1 ? await TryAccountGetOptionalAsync(cred, "queryCountInfo", countParams, ct) : null;
        using var listDoc = await TryAccountGetOptionalAsync(cred, "queryMatchList", listParams, ct);

        if (cardDoc == null && countDoc == null && listDoc == null)
            return null;

        _selfCustomerTokenCache.TryGetValue(cred.RoleId, out var knownTok);
        var overview = ParsePlayerOverview(
            btag,
            knownTok ?? string.Empty,
            mode,
            season,
            cardDoc?.RootElement,
            countDoc?.RootElement,
            listDoc?.RootElement);

        if (!string.IsNullOrWhiteSpace(overview.CustomerToken))
            _selfCustomerTokenCache[cred.RoleId] = overview.CustomerToken;

        if (overview.RoleRanks.Any(r => r.IsRanked))
        {
            HarvestOverviewRanks(overview);
        }
        else if (page == 1 && string.IsNullOrEmpty(season))
        {
            await TryApplyOverviewRankFallbackAsync(
                cred, overview, overview.CustomerToken, mode, refresh: false, useAccountEndpoint: true, ct);
        }

        var hasContent = overview.RoleRanks.Count > 0 ||
                         overview.HeroStats.Count > 0 ||
                         overview.Matches.Count > 0 ||
                         !string.IsNullOrWhiteSpace(overview.BnetId);
        return hasContent ? overview : null;
    }

    private async Task<JsonDocument?> TryAccountGetOptionalAsync(
        DashenCredential cred,
        string relativePath,
        IReadOnlyDictionary<string, string> extraParams,
        CancellationToken ct)
    {
        try
        {
            return await SendAccountGetJsonAsync(cred, relativePath, extraParams, ct);
        }
        catch (DashenApiException ex) when (ex.StatusCode is not (401 or 403 or 429))
        {
            return null;
        }
    }

    public Task<DashenFriendsResponse> QueryFriendsAsync(
        DashenCredential cred,
        string? gameMode,
        string? season,
        CancellationToken ct) =>
        QueryFriendsAsync(cred, gameMode, season, "match_cnt", ct);

    public async Task<DashenFriendsResponse> QueryFriendsAsync(
        DashenCredential cred,
        string? gameMode,
        string? season,
        string? sortKey,
        CancellationToken ct)
    {
        var modeParam = string.Equals(gameMode?.Trim(), "leisure", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(NormalizeGameMode(gameMode), "leisure", StringComparison.OrdinalIgnoreCase)
            ? "LeisurePreset"
            : "SportPreset";
        var normSortKey = (sortKey ?? string.Empty).Trim().ToLowerInvariant() switch
        {
            "win_ratio" => "win_ratio",
            "match_time" => "match_time",
            "max_winning_streak" => "max_winning_streak",
            _ => "match_cnt"
        };
        var hasExplicitSeason = int.TryParse(season?.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var sVal) && sVal > 0;
        var seasonsToProbe = hasExplicitSeason ? new[] { sVal } : new[] { 25, 24, 23 };
        var cacheKey = $"{cred.RoleId}|{modeParam}|{(hasExplicitSeason ? sVal.ToString(CultureInfo.InvariantCulture) : "auto")}|{normSortKey}";

        if (_friendsCache.TryGetValue(cacheKey, out var cached) && cached.ExpiresUtc > DateTime.UtcNow)
            return CloneFriendsResponse(cached.Value, fromCache: true);

        DashenFriendsResponse? lastResponse = null;
        foreach (var seasonInt in seasonsToProbe)
        {
            var seasonStr = seasonInt.ToString(CultureInfo.InvariantCulture);
            var seasonCacheKey = $"{cred.RoleId}|{modeParam}|{seasonInt}|{normSortKey}";
            if (_friendsCache.TryGetValue(seasonCacheKey, out var sCached) && sCached.ExpiresUtc > DateTime.UtcNow)
            {
                if (sCached.Value.Friends.Count > 0 || hasExplicitSeason)
                {
                    _friendsCache[cacheKey] = (sCached.ExpiresUtc, sCached.Value);
                    return CloneFriendsResponse(sCached.Value, fromCache: true);
                }
                lastResponse = sCached.Value;
                continue;
            }

            using var doc = await SendAccountGetJsonAsync(
                cred,
                "getFriendModule",
                new Dictionary<string, string>
                {
                    ["season"] = seasonStr,
                    ["mode"] = modeParam,
                    ["page"] = "1",
                    ["size"] = "30",
                    ["sortKey"] = normSortKey,
                    ["sortType"] = "0"
                },
                ct);

            var friends = ParseFriendsFromPayload(doc.RootElement, cred.RoleId, seasonStr);
            var awards = ParseFriendAwards(doc.RootElement);
            if (friends.Count == 0)
            {
                using var bbDoc = await SendAccountGetJsonAsync(
                    cred,
                    "bnFriend/getBillboard",
                    new Dictionary<string, string>
                    {
                        ["season"] = seasonStr,
                        ["mode"] = modeParam
                    },
                    ct);
                friends = ParseFriendsFromPayload(bbDoc.RootElement, cred.RoleId, seasonStr);
                if (awards.Count == 0)
                    awards = ParseFriendAwards(bbDoc.RootElement);
            }

            var response = new DashenFriendsResponse
            {
                Season = seasonInt,
                Mode = modeParam,
                SortKey = normSortKey,
                FromCache = false,
                Friends = friends,
                Awards = awards
            };
            _friendsCache[seasonCacheKey] = (DateTime.UtcNow.Add(MemoryCacheTtl), response);
            lastResponse = response;
            if (friends.Count > 0)
            {
                _friendsCache[cacheKey] = (DateTime.UtcNow.Add(MemoryCacheTtl), response);
                return response;
            }
        }

        lastResponse ??= new DashenFriendsResponse
        {
            Season = seasonsToProbe[0],
            Mode = modeParam,
            SortKey = normSortKey,
            FromCache = false,
            Friends = new List<DashenFriendDto>(),
            Awards = new List<DashenFriendAwardDto>()
        };
        _friendsCache[cacheKey] = (DateTime.UtcNow.Add(MemoryCacheTtl), lastResponse);
        return lastResponse;
    }

    public Task<JsonDocument> QueryShareReportAsync(
        DashenCredential cred,
        string gameMode,
        CancellationToken ct,
        string roleType = "preset")
    {
        var normMode = NormalizeGameMode(gameMode);
        return SendAccountGetJsonAsync(
            cred,
            "share/getReport",
            new Dictionary<string, string>
            {
                ["gameMode"] = normMode,
                ["roleType"] = string.IsNullOrWhiteSpace(roleType) ? "preset" : roleType.Trim(),
                ["timeType"] = "sevenDays"
            },
            ct);
    }

    public async Task<DashenShareReportResponse> QueryShareReportAsync(
        DashenCredential cred,
        string? gameMode,
        string? roleType,
        string? timeType,
        CancellationToken ct)
    {
        var normMode = NormalizeGameMode(gameMode);
        var normRoleType = string.Equals(roleType?.Trim(), "open", StringComparison.OrdinalIgnoreCase)
            ? "open"
            : "preset";
        var normTimeType = string.Equals(timeType?.Trim(), "today", StringComparison.OrdinalIgnoreCase)
            ? "today"
            : "sevenDays";

        var cacheKey = $"{cred.RoleId}|{normMode}|{normRoleType}|{normTimeType}";
        if (_shareReportCache.TryGetValue(cacheKey, out var cached) && cached.ExpiresUtc > DateTime.UtcNow)
            return CloneShareReport(cached.Value, fromCache: true);

        try
        {
            using var doc = await SendAccountGetJsonAsync(
                cred,
                "share/getReport",
                new Dictionary<string, string>
                {
                    ["gameMode"] = normMode,
                    ["roleType"] = normRoleType,
                    ["timeType"] = normTimeType
                },
                ct);

            var parsed = ParseShareReport(doc.RootElement, normMode, normRoleType, normTimeType);
            _shareReportCache[cacheKey] = (DateTime.UtcNow.Add(MemoryCacheTtl), parsed);
            return parsed;
        }
        catch (DashenApiException ex) when (ex.StatusCode == 404)
        {
            return new DashenShareReportResponse
            {
                GameMode = normMode,
                RoleType = normRoleType,
                TimeType = normTimeType,
                FromCache = false,
                Notice = $"当前筛选条件暂无战报数据（{ex.Message}）。"
            };
        }
    }

    public async Task<DashenHeroBillboardResponse> QueryHeroBillboardAsync(
        DashenCredential cred,
        string? customerToken,
        CancellationToken ct)
    {
        var tok = (customerToken ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(tok))
            tok = (cred.SelfCustomerToken ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(tok) &&
            !string.IsNullOrWhiteSpace(cred.RoleId) &&
            _selfCustomerTokenCache.TryGetValue(cred.RoleId, out var cachedSelfTok) &&
            !string.IsNullOrWhiteSpace(cachedSelfTok))
        {
            tok = cachedSelfTok.Trim();
        }

        if (string.IsNullOrWhiteSpace(tok))
        {
            return new DashenHeroBillboardResponse
            {
                CustomerToken = string.Empty,
                FromCache = false,
                Notice = "尚未获取到该玩家的公开查询令牌（customerToken），请先查询一次个人战绩或从国服好友 / 同局玩家进入英雄榜。"
            };
        }

        var cacheKey = $"{cred.RoleId}|{tok}";
        if (_heroBillboardCache.TryGetValue(cacheKey, out var cached) && cached.ExpiresUtc > DateTime.UtcNow)
            return CloneHeroBillboard(cached.Value, fromCache: true);

        try
        {
            var url = $"{ApiRoot}/billboard/customGetUserHeroBillboard?token={Uri.EscapeDataString(tok)}";
            var raw = await SendRawGetAsync(cred, url, ct);
            using var doc = JsonDocument.Parse(raw);
            var parsed = ParseHeroBillboard(doc.RootElement, tok);
            _heroBillboardCache[cacheKey] = (DateTime.UtcNow.Add(MemoryCacheTtl), parsed);
            return parsed;
        }
        catch (DashenApiException ex) when (ex.StatusCode == 404)
        {
            return new DashenHeroBillboardResponse
            {
                CustomerToken = tok,
                FromCache = false,
                Notice = $"该玩家暂无英雄榜上榜记录（{ex.Message}）。"
            };
        }
    }

    public async Task<DashenProvinceRankResponse> QueryProvinceRankAsync(
        DashenCredential cred,
        string? roleType,
        string? province,
        CancellationToken ct)
    {
        var normRoleType = string.Equals(roleType?.Trim(), "open", StringComparison.OrdinalIgnoreCase)
            ? "open"
            : "preset";
        var trimmedProv = (province ?? string.Empty).Trim();
        var isNational = string.IsNullOrEmpty(trimmedProv) || string.Equals(trimmedProv, "全国", StringComparison.Ordinal);
        var displayProvince = isNational ? "全国" : trimmedProv;

        var cacheKey = $"{cred.RoleId}|{normRoleType}|{displayProvince}";
        if (_provinceRankCache.TryGetValue(cacheKey, out var cached) && cached.ExpiresUtc > DateTime.UtcNow)
            return CloneProvinceRank(cached.Value, fromCache: true);

        var query = new Dictionary<string, string>
        {
            ["roleType"] = normRoleType
        };
        if (!isNational)
            query["province"] = trimmedProv;

        try
        {
            using var doc = await SendAccountGetJsonAsync(cred, "queryProvinceRank", query, ct);
            var parsed = ParseProvinceRank(doc.RootElement, displayProvince, normRoleType);
            _provinceRankCache[cacheKey] = (DateTime.UtcNow.Add(MemoryCacheTtl), parsed);
            return parsed;
        }
        catch (DashenApiException ex) when (ex.StatusCode == 404)
        {
            return new DashenProvinceRankResponse
            {
                Province = displayProvince,
                RoleType = normRoleType,
                FromCache = false,
                Notice = $"当前筛选条件暂无省榜数据（{ex.Message}）。"
            };
        }
    }

    private Task<JsonDocument> SearchBnetAccountAsync(DashenCredential cred, string battleTag, CancellationToken ct)
    {
        object roleIdVal = long.TryParse(cred.RoleId, NumberStyles.Integer, CultureInfo.InvariantCulture, out var roleIdLong)
            ? roleIdLong
            : cred.RoleId;
        var body = new
        {
            token = cred.Token,
            roleId = roleIdVal,
            dts = cred.Dts > 0 ? cred.Dts : 2026,
            server = cred.Server > 0 ? cred.Server : 1,
            name = battleTag
        };
        return SendPostJsonAsync(cred, $"{ApiRoot}/searchBnetAccount", body, ct);
    }

    private Task<JsonDocument> QueryCardAsync(DashenCredential cred, string customerToken, CancellationToken ct) =>
        SendGetJsonAsync(cred, $"{ApiRoot}/customer/queryCard?token={Uri.EscapeDataString(customerToken)}", ct);

    private Task<JsonDocument> QueryCountInfoAsync(
        DashenCredential cred,
        string customerToken,
        string mode,
        string season,
        CancellationToken ct)
    {
        var seasonSuffix = !string.IsNullOrEmpty(season) ? $"&season={Uri.EscapeDataString(season)}" : string.Empty;
        var tok = Uri.EscapeDataString(customerToken);
        var url = $"{ApiRoot}/customer/queryCountInfo?gameMode={Uri.EscapeDataString(mode)}&token={tok}{seasonSuffix}";
        return SendGetJsonAsync(cred, url, ct);
    }

    private Task<JsonDocument> QueryMatchListAsync(
        DashenCredential cred,
        string customerToken,
        string mode,
        int page,
        string season,
        CancellationToken ct)
    {
        var seasonSuffix = !string.IsNullOrEmpty(season) ? $"&season={Uri.EscapeDataString(season)}" : string.Empty;
        var tok = Uri.EscapeDataString(customerToken);
        var url = $"{ApiRoot}/customer/queryMatchList?token={tok}&gameMode={Uri.EscapeDataString(mode)}&page={page}{seasonSuffix}";
        return SendGetJsonAsync(cred, url, ct);
    }

    private async Task<JsonDocument> SendAccountGetJsonAsync(
        DashenCredential cred,
        string relativePath,
        IReadOnlyDictionary<string, string>? extraParams,
        CancellationToken ct)
    {
        var queryParts = new List<string>();
        if (extraParams != null)
        {
            foreach (var kv in extraParams)
            {
                if (!string.IsNullOrEmpty(kv.Key))
                    queryParts.Add($"{Uri.EscapeDataString(kv.Key)}={Uri.EscapeDataString(kv.Value ?? string.Empty)}");
            }
        }
        var serverStr = (cred.Server > 0 ? cred.Server : 1).ToString(CultureInfo.InvariantCulture);
        var dtsStr = (cred.Dts > 0 ? cred.Dts : 2026).ToString(CultureInfo.InvariantCulture);
        queryParts.Add($"server={Uri.EscapeDataString(serverStr)}");
        queryParts.Add($"dts={Uri.EscapeDataString(dtsStr)}");
        queryParts.Add($"roleId={Uri.EscapeDataString(cred.RoleId ?? string.Empty)}");
        queryParts.Add($"token={Uri.EscapeDataString(cred.Token ?? string.Empty)}");

        var url = $"{ApiRoot}/{relativePath.TrimStart('/')}?{string.Join("&", queryParts)}";
        return await SendGetJsonAsync(cred, url, ct);
    }

    private async Task<JsonDocument> SendGetJsonAsync(DashenCredential cred, string url, CancellationToken ct) =>
        JsonDocument.Parse(await SendRawGetAsync(cred, url, ct));

    private async Task<JsonDocument> SendPostJsonAsync(DashenCredential cred, string url, object body, CancellationToken ct) =>
        JsonDocument.Parse(await SendRawPostAsync(cred, url, JsonSerializer.Serialize(body), ct));

    public Task<string> SendRawGetAsync(DashenCredential cred, string url, CancellationToken ct) =>
        SendCoreAsync(cred, () => new HttpRequestMessage(HttpMethod.Get, url), ct);

    public Task<string> SendRawPostAsync(DashenCredential cred, string url, string jsonBody, CancellationToken ct) =>
        SendCoreAsync(cred, () =>
        {
            var content = new StringContent(jsonBody, Encoding.UTF8, "application/json");
            content.Headers.ContentType = MediaTypeHeaderValue.Parse("application/json;charset=UTF-8");
            return new HttpRequestMessage(HttpMethod.Post, url) { Content = content };
        }, ct);

    private async Task<string> SendCoreAsync(DashenCredential cred, Func<HttpRequestMessage> reqFactory, CancellationToken ct)
    {
        if (cred == null || string.IsNullOrWhiteSpace(cred.Token) || string.IsNullOrWhiteSpace(cred.RoleId))
            throw new DashenApiException("尚未登录网易大神账号。", 401);

        await _gate.WaitAsync(ct);
        try
        {
            var now = DateTime.UtcNow;
            bool blocked403;
            DateTime retryAfterUtc;
            lock (_guardLock)
            {
                if (_retryAfterUtc != DateTime.MinValue && _retryAfterUtc <= now)
                {
                    _blocked403 = false;
                    _retryAfterUtc = DateTime.MinValue;
                }
                blocked403 = _blocked403;
                retryAfterUtc = _retryAfterUtc;
            }

            if (blocked403)
            {
                var rem = retryAfterUtc > now
                    ? Math.Max(1, (int)Math.Ceiling((retryAfterUtc - now).TotalSeconds))
                    : Blocked403CooldownSeconds;
                throw new DashenApiException($"网易大神接口触发 403 风控保护，自动冷却剩余 {rem} 秒（可稍后重试或手动解除）。", 403);
            }

            if (retryAfterUtc > now)
            {
                var rem = Math.Max(1, (int)Math.Ceiling((retryAfterUtc - now).TotalSeconds));
                throw new DashenApiException($"请求过于频繁 (429)，请在 {rem} 秒后重试。", 429);
            }

            var minGap = _isCustomHandler ? TimeSpan.FromMilliseconds(5) : MinInterval;
            var elapsed = now - _lastFinishedUtc;
            if (elapsed < minGap)
                await Task.Delay(minGap - elapsed, ct);

            using var req = reqFactory();
            ApplyRequiredHeaders(req, cred);

            using var resp = await _http.SendAsync(req, ct);
            var raw = await resp.Content.ReadAsStringAsync(ct);

            if (resp.StatusCode == HttpStatusCode.Forbidden)
            {
                var serverMsg = TryExtractErrorMessage(raw);
                if (IsBusinessRestrictionMessage(serverMsg))
                {
                    throw new DashenApiException(
                        $"网易大神限制：{serverMsg}（本人战绩与本地复盘不受影响）",
                        403,
                        isBusinessRestriction: true);
                }

                var sec = Math.Max(Blocked403CooldownSeconds, ParseRetryAfterSeconds(resp.Headers.RetryAfter));
                lock (_guardLock)
                {
                    _blocked403 = true;
                    _retryAfterUtc = DateTime.UtcNow.AddSeconds(sec);
                }
                var detailSuffix = string.IsNullOrWhiteSpace(serverMsg) ? string.Empty : $"（{serverMsg}）";
                throw new DashenApiException($"网易大神返回 403 风控限制{detailSuffix}，已启动 {sec} 秒自动保护冷却（不自动重试）。", 403);
            }
            if (resp.StatusCode == HttpStatusCode.TooManyRequests)
            {
                var sec = ParseRetryAfterSeconds(resp.Headers.RetryAfter);
                lock (_guardLock) _retryAfterUtc = DateTime.UtcNow.AddSeconds(sec);
                throw new DashenApiException($"网易大神限流 (429)，请在 {sec} 秒后重试。", 429);
            }
            if (resp.StatusCode == HttpStatusCode.Unauthorized)
                throw new DashenApiException("网易大神凭证已失效 (401)，请重新登录。", 401);
            if (!resp.IsSuccessStatusCode)
                throw new DashenApiException($"网易大神接口返回 HTTP {(int)resp.StatusCode}", (int)resp.StatusCode >= 500 ? 502 : (int)resp.StatusCode);

            ValidateJsonEnvelope(raw, resp.Headers.RetryAfter);
            return raw;
        }
        catch (DashenApiException)
        {
            throw;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            throw new DashenApiException($"请求网易大神接口失败：{ex.Message}", 502);
        }
        finally
        {
            _lastFinishedUtc = DateTime.UtcNow;
            _gate.Release();
        }
    }

    private static void ApplyRequiredHeaders(HttpRequestMessage req, DashenCredential cred)
    {
        req.Headers.TryAddWithoutValidation("GL-Bigdata-Auth-Token", cred.Token);
        if (cred.Dts > 0)
            req.Headers.TryAddWithoutValidation("GL-Bigdata-Dts", cred.Dts.ToString(CultureInfo.InvariantCulture));
        else
            req.Headers.TryAddWithoutValidation("GL-Bigdata-Dts", "2026");
        req.Headers.TryAddWithoutValidation("GL-Bigdata-Role-Id", cred.RoleId);
        req.Headers.TryAddWithoutValidation("GL-Bigdata-Server", (cred.Server > 0 ? cred.Server : 1).ToString(CultureInfo.InvariantCulture));
        req.Headers.TryAddWithoutValidation("GL-ClientType", ClientType);
        req.Headers.TryAddWithoutValidation("Origin", OriginUrl);
        req.Headers.TryAddWithoutValidation("Referer", RefererUrl);
        req.Headers.TryAddWithoutValidation("User-Agent", UserAgent);
        req.Headers.TryAddWithoutValidation("Accept", "application/json, text/plain, */*");
    }

    private static int ParseRetryAfterSeconds(RetryConditionHeaderValue? header)
    {
        if (header?.Delta is { } delta)
            return Math.Max(1, (int)Math.Ceiling(delta.TotalSeconds));
        if (header?.Date is { } date)
            return Math.Max(1, (int)Math.Ceiling((date.UtcDateTime - DateTime.UtcNow).TotalSeconds));
        return 60;
    }

    private void ValidateJsonEnvelope(string raw, RetryConditionHeaderValue? retryHeader)
    {
        if (string.IsNullOrWhiteSpace(raw))
            throw new DashenApiException("网易大神接口返回空响应。", 502);

        using var doc = JsonDocument.Parse(raw);
        var root = doc.RootElement;
        if (root.ValueKind != JsonValueKind.Object) return;

        if (TryGetInt(root, out var code, "code", "status") && code != 200 && code != 0)
        {
            var msg = GetStr(root, "errMsg", "errmsg", "msg", "message") ?? $"接口错误码 {code}";
            if (code == 403)
            {
                if (IsBusinessRestrictionMessage(msg))
                {
                    throw new DashenApiException(
                        $"网易大神限制：{msg}（本人战绩与本地复盘不受影响）",
                        403,
                        isBusinessRestriction: true);
                }
                var sec = Math.Max(Blocked403CooldownSeconds, ParseRetryAfterSeconds(retryHeader));
                lock (_guardLock)
                {
                    _blocked403 = true;
                    _retryAfterUtc = DateTime.UtcNow.AddSeconds(sec);
                }
                throw new DashenApiException($"网易大神风控拦截 (403)：{msg}（自动冷却 {sec} 秒）", 403);
            }
            if (code == 429)
            {
                var sec = ParseRetryAfterSeconds(retryHeader);
                lock (_guardLock) _retryAfterUtc = DateTime.UtcNow.AddSeconds(sec);
                throw new DashenApiException($"网易大神限流 (429)：{msg}（请在 {sec} 秒后重试）", 429);
            }
            if (code == 401)
                throw new DashenApiException($"网易大神登录凭证已过期 (401)：{msg}", 401);
            if (code == 404)
                throw new DashenApiException(msg, 404);
            throw new DashenApiException(msg, code == 400 ? 400 : 502);
        }
    }

    private static string ExtractCustomerToken(JsonElement root, string? battleTag = null)
    {
        var payload = UnwrapPayload(root);
        if (payload == null) return string.Empty;
        var el = payload.Value;

        if (el.ValueKind == JsonValueKind.Array)
        {
            JsonElement? first = null;
            foreach (var item in el.EnumerateArray())
            {
                first ??= item;
                var tag = GetStr(item, "battleTag", "bnetTag", "name", "roleName");
                if (!string.IsNullOrWhiteSpace(battleTag) &&
                    string.Equals(tag, battleTag, StringComparison.OrdinalIgnoreCase))
                {
                    var matched = GetStr(item, "customerToken", "customer_token", "token", "userToken");
                    if (!string.IsNullOrWhiteSpace(matched)) return matched;
                }
            }
            if (first.HasValue) el = first.Value;
        }

        return GetStr(el, "customerToken", "customer_token", "token", "userToken") ?? string.Empty;
    }

    public static DashenPlayerOverview ParsePlayerOverview(
        string battleTag,
        string customerToken,
        string gameMode,
        string? season,
        JsonElement? cardRoot,
        JsonElement? countRoot,
        JsonElement? listRoot)
    {
        var normMode = NormalizeGameMode(gameMode);
        var overview = new DashenPlayerOverview
        {
            BattleTag = battleTag,
            CustomerToken = customerToken,
            Season = NormalizeSeason(season),
            GameMode = normMode
        };

        var card = UnwrapPayload(cardRoot);
        if (card is { ValueKind: JsonValueKind.Object } c)
        {
            var cardTag = GetStr(c, "battleTag", "bnetTag", "name", "nickName", "roleName");
            if (string.IsNullOrWhiteSpace(overview.BattleTag) && !string.IsNullOrWhiteSpace(cardTag))
                overview.BattleTag = cardTag.Trim();
            overview.BnetId = GetStr(c, "bnetId", "bnet_id", "battleNetId", "accountId", "uid") ?? string.Empty;
            var cardTok = GetStr(c, "customerToken", "customer_token", "token");
            if (string.IsNullOrWhiteSpace(overview.CustomerToken) && !string.IsNullOrWhiteSpace(cardTok))
                overview.CustomerToken = cardTok;
            overview.IconUrl = GetStr(c, "iconUrl", "avatar", "portrait", "headUrl", "icon", "playerIcon", "avatarUrl") ?? string.Empty;
            overview.Title = GetStr(c, "title", "namecard", "playerTitle", "titleName", "titleText") ?? string.Empty;
            overview.TitleIconUrl = GetStr(c, "titleIcon", "titleIconUrl") ?? string.Empty;
            overview.Level = GetStr(c, "level", "endorsementLevel", "rankLevel", "battlePassLevel", "gameLevel") ?? string.Empty;
            overview.EndorsementLevel = overview.Level;
            overview.GameTimeText = FormatGameTime(c);
        }

        var count = UnwrapPayload(countRoot);
        var seenMatchKeys = new HashSet<string>(StringComparer.Ordinal);
        if (count.HasValue)
        {
            if (count.Value.ValueKind == JsonValueKind.Object)
            {
                if (string.IsNullOrEmpty(overview.GameTimeText))
                    overview.GameTimeText = FormatGameTime(count.Value);
                if (string.IsNullOrEmpty(overview.BnetId))
                    overview.BnetId = GetStr(count.Value, "bnetId", "bnet_id", "battleNetId") ?? string.Empty;
            }
            ParseRoleRanksInto(count.Value, overview.RoleRanks, overview.Season);
            ParseHeroStatsInto(count.Value, overview.HeroStats);
            ParseOverviewEnrichments(count.Value, overview);
            ParseMatchListInto(count.Value, overview, seenMatchKeys, updateHasMore: false);
        }

        var listPayload = UnwrapPayload(listRoot);
        if (listPayload.HasValue)
            ParseMatchListInto(listPayload.Value, overview, seenMatchKeys, updateHasMore: true);

        SortMatchesDesc(overview.Matches);
        return overview;
    }

    public static DashenMatchDetailResponse ParseMatchDetail(
        string matchId,
        JsonElement root,
        string? fallbackGameMode = null,
        string? selfCustomerToken = null)
    {
        var normMode = NormalizeGameMode(fallbackGameMode);
        var detail = new DashenMatchDetailResponse
        {
            MatchId = matchId,
            GameMode = normMode,
            GameModeZh = GameModeToZh(normMode)
        };

        using var extractedDoc = ExtractMatchDetailRoot(root);
        if (extractedDoc == null)
            return detail;
        var obj = extractedDoc.RootElement;
        if (obj.ValueKind != JsonValueKind.Object)
            return detail;

        detail.MapName = ResolveMapName(obj);
        var modeStr = GetStr(obj, "gameMode", "modeName", "mode");
        if (!string.IsNullOrWhiteSpace(modeStr))
        {
            detail.GameMode = NormalizeGameMode(modeStr);
            detail.GameModeZh = GetStr(obj, "gameModeZh", "modeZh") ?? TranslateGameModeZh(modeStr, detail.GameMode);
        }
        else
        {
            var explicitZh = GetStr(obj, "gameModeZh", "modeZh");
            if (!string.IsNullOrWhiteSpace(explicitZh)) detail.GameModeZh = explicitZh;
        }

        var (_, resText) = NormalizeResult(obj);
        detail.ResultText = GetStr(obj, "resultText") ?? resText;
        detail.TeamScore = GetInt(obj, "teamScore", "myScore", "ourScore", "allyScore", "selfScore", "score1");
        detail.OpponentScore = GetInt(obj, "opponentScore", "enemyScore", "rivalScore", "otherScore", "score2");
        detail.BeginTs = NormalizeTimestamp(GetLong(obj, "beginTs", "startTime", "beginTime", "timestamp", "createTime", "ts"));
        detail.DurationSec = GetInt(obj, "gameTimeSec", "durationSec", "duration", "gameTime", "costTime");

        ExtractBanHeroes(obj, detail.TeamBanHeroes, "teamBanHeroGuids", "allyBanHeroGuids", "selfBanHeroGuids");
        ExtractBanHeroes(obj, detail.EnemyBanHeroes, "enemyBanHeroGuids", "opponentBanHeroGuids");
        ExtractSelfHeroSwaps(obj, detail.SelfHeroSwaps);

        ExtractMatchTeams(obj, detail, selfCustomerToken);

        if (detail.Allies.Count == 0 && detail.Enemies.Count == 0 &&
            TryGetArray(obj, out var rounds, "roundCountList", "rounds"))
        {
            foreach (var round in rounds.EnumerateArray())
            {
                if (round.ValueKind != JsonValueKind.Object) continue;
                if (detail.TeamScore == 0 && detail.OpponentScore == 0)
                {
                    detail.TeamScore = GetInt(round, "teamScore", "myScore", "ourScore", "allyScore", "selfScore");
                    detail.OpponentScore = GetInt(round, "opponentScore", "enemyScore", "rivalScore", "otherScore");
                }
                ExtractMatchTeams(round, detail, selfCustomerToken);
                if (detail.Allies.Count > 0 || detail.Enemies.Count > 0) break;
            }
        }

        if (detail.Allies.Count == 0 && detail.Enemies.Count == 0 &&
            TryGetArray(obj, out var allPlayers, "players", "playerList", "members", "list"))
        {
            foreach (var row in allPlayers.EnumerateArray())
            {
                if (row.ValueKind != JsonValueKind.Object) continue;
                var teamRaw = (GetStr(row, "team", "camp", "side") ?? string.Empty).ToLowerInvariant();
                var isAlly = GetBool(row, "isAlly", "isOur", "sameTeam") ??
                             (teamRaw is "ally" or "our" or "1" or "blue" or "self");
                var team = isAlly ? "ally" : "enemy";
                var target = isAlly ? detail.Allies : detail.Enemies;
                target.Add(ParsePlayerDto(row, team, selfCustomerToken));
            }
        }

        AssignPartyGroups(detail.Allies);
        AssignPartyGroups(detail.Enemies);

        detail.RankRangeText = GetStr(obj, "rankRangeText", "rankRange", "avgRank", "tierRange") ?? string.Empty;
        if (string.IsNullOrWhiteSpace(detail.RankRangeText))
            detail.RankRangeText = ComputeRankRangeText(detail.Allies, detail.Enemies);

        return detail;
    }

    private static void ExtractMatchTeams(JsonElement source, DashenMatchDetailResponse detail, string? selfCustomerToken)
    {
        if (TryGetArray(source, out var alliesArr, "teammateList", "allies", "allyTeam", "ourTeam", "team1", "allyPlayers"))
            ParsePlayerRowsInto(alliesArr, "ally", detail.Allies, selfCustomerToken);
        if (TryGetArray(source, out var enemiesArr, "enemyList", "enemies", "enemyTeam", "rivalTeam", "team2", "enemyPlayers"))
            ParsePlayerRowsInto(enemiesArr, "enemy", detail.Enemies, selfCustomerToken);
    }

    private static void ParseRoleRanksInto(JsonElement countEl, List<DashenRoleRankDto> target, string rankSeason = "")
    {
        if (countEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in countEl.EnumerateArray())
                TryAddRoleRank(item, null, target, rankSeason);
            SortRoleRanks(target);
            return;
        }
        if (countEl.ValueKind != JsonValueKind.Object) return;

        if (TryGetProp(countEl, "guideCountData", out var guideEl))
        {
            if (guideEl.ValueKind == JsonValueKind.Object)
            {
                foreach (var prop in guideEl.EnumerateObject())
                {
                    if (prop.Value.ValueKind == JsonValueKind.Object)
                        TryAddRoleRank(prop.Value, prop.Name, target, rankSeason);
                }
            }
            else if (guideEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in guideEl.EnumerateArray())
                    TryAddRoleRank(item, null, target, rankSeason);
            }
            if (target.Count > 0)
            {
                SortRoleRanks(target);
                return;
            }
        }

        if (TryGetArray(countEl, out var arr, "roleRanks", "roleList", "ranks", "rankList", "roles", "competitiveRanks", "tierList", "list"))
        {
            foreach (var item in arr.EnumerateArray())
                TryAddRoleRank(item, null, target, rankSeason);
            if (target.Count > 0)
            {
                SortRoleRanks(target);
                return;
            }
        }

        foreach (var key in new[] { "972777519512029264", "972777519512029262", "972777519512029265", "tank", "damage", "offense", "support", "open" })
        {
            if (TryGetProp(countEl, key, out var sub) && sub.ValueKind == JsonValueKind.Object)
                TryAddRoleRank(sub, key, target, rankSeason);
        }
        SortRoleRanks(target);
    }

    private static readonly HashSet<string> PlayerArrayKeys = new(StringComparer.OrdinalIgnoreCase)
    {
        "teammateList", "teammate_list", "enemyList", "enemy_list",
        "players", "playerList", "teamList", "members"
    };

    private static JsonDocument? ExtractMatchDetailRoot(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object)
            return null;

        var candidates = new List<JsonElement>();
        var stack = new Stack<JsonElement>();
        stack.Push(root);
        while (stack.Count > 0 && candidates.Count < 5000)
        {
            var cur = stack.Pop();
            if (cur.ValueKind == JsonValueKind.Object)
            {
                candidates.Add(cur);
                foreach (var prop in cur.EnumerateObject())
                {
                    if (PlayerArrayKeys.Contains(prop.Name)) continue;
                    if (prop.Value.ValueKind is JsonValueKind.Object or JsonValueKind.Array)
                        stack.Push(prop.Value);
                }
            }
            else if (cur.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in cur.EnumerateArray())
                {
                    if (item.ValueKind is JsonValueKind.Object or JsonValueKind.Array)
                        stack.Push(item);
                }
            }
        }

        static int ScoreNode(JsonElement el)
        {
            if (el.ValueKind != JsonValueKind.Object) return 0;
            var score = 0;
            if (TryGetArray(el, out var tm, "teammateList")) score += 50 + tm.GetArrayLength();
            if (TryGetArray(el, out var en, "enemyList")) score += 50 + en.GetArrayLength();
            if (TryGetArray(el, out var rd, "roundCountList")) score += 60 + rd.GetArrayLength();
            if (TryGetProp(el, "totalCount", out var tc) && tc.ValueKind == JsonValueKind.Object) score += 20;
            if (TryGetArray(el, out var hl, "heroList")) score += 12 + hl.GetArrayLength();
            if (TryGetProp(el, "matchRet", out _)) score += 8;
            if (TryGetProp(el, "mapGuid", out _)) score += 6;
            if (TryGetProp(el, "teamScore", out _)) score += 4;
            return score;
        }

        var unwrapped = UnwrapPayload(root);
        var best = unwrapped is { ValueKind: JsonValueKind.Object } u ? u : root;
        var bestScore = ScoreNode(best);
        foreach (var cand in candidates)
        {
            var s = ScoreNode(cand);
            if (s > bestScore)
            {
                best = cand;
                bestScore = s;
            }
        }

        var merged = new JsonObject();
        static void MergeInto(JsonObject dst, JsonElement src)
        {
            if (src.ValueKind != JsonValueKind.Object) return;
            foreach (var prop in src.EnumerateObject())
                dst[prop.Name] = JsonNode.Parse(prop.Value.GetRawText());
        }

        MergeInto(merged, root);
        if (unwrapped is { ValueKind: JsonValueKind.Object } uObj)
            MergeInto(merged, uObj);
        MergeInto(merged, best);

        foreach (var (canonical, aliases) in new[]
                 {
                     ("teammateList", new[] { "teammateList", "teammate_list" }),
                     ("enemyList", new[] { "enemyList", "enemy_list" }),
                     ("roundCountList", new[] { "roundCountList", "round_count_list" }),
                     ("totalCount", new[] { "totalCount", "total_count" }),
                     ("nameMap", new[] { "nameMap", "name_map" })
                 })
        {
            if (merged.ContainsKey(canonical)) continue;
            foreach (var cand in candidates)
            {
                if (TryGetProp(cand, aliases[0], out var found) ||
                    (aliases.Length > 1 && TryGetProp(cand, aliases[1], out found)))
                {
                    if (found.ValueKind is JsonValueKind.Array or JsonValueKind.Object)
                    {
                        merged[canonical] = JsonNode.Parse(found.GetRawText());
                        break;
                    }
                }
            }
        }

        return JsonDocument.Parse(merged.ToJsonString());
    }

    private static void TryAddRoleRank(JsonElement item, string? keyHint, List<DashenRoleRankDto> target, string rankSeason = "")
    {
        if (item.ValueKind != JsonValueKind.Object) return;
        using var enumerator = item.EnumerateObject();
        if (!enumerator.MoveNext()) return;

        var rawRole = GetStr(item, "roleType", "roleKey", "roleGuid", "guideId", "roleId", "roleName", "role", "position", "name", "job") ?? keyHint;
        var (roleKey, roleName, _) = ResolveRoleInfo(rawRole);
        if (string.IsNullOrEmpty(roleKey) && !string.IsNullOrEmpty(keyHint))
            (roleKey, roleName, _) = ResolveRoleInfo(keyHint);
        if (string.IsNullOrEmpty(roleName)) return;

        var wins = GetInt(item, "winSum", "wins", "winCount", "win", "winNum");
        var losses = GetInt(item, "loseSum", "losses", "lossCount", "lose", "loseCount", "lossNum");
        var games = GetInt(item, "matchSum", "matchCount", "games", "gameCount", "totalGames", "total", "playCount");
        if (games == 0 && wins + losses > 0) games = wins + losses;

        var (currentRank, isRanked) = ExtractFormattedRank(
            item,
            defaultUnranked: "未定级",
            "lastRankInfo", "curRankInfo", "rankInfo", "currentRank", "rank", "tier", "rankText", "curRank");

        var (peakRank, _) = ExtractFormattedRank(
            item,
            defaultUnranked: "无",
            "maxRankInfo", "peakRankInfo", "bestRankInfo", "highestRankInfo", "peakRank", "maxRank", "bestRank", "highestRank", "topRank");

        TryGetRateDouble(item, new[] { "winRate", "winRatio", "winningRate", "rate" }, out var rawRate, out var hadPercent);
        var rate = NormalizePercentRate(rawRate, wins, games, hadPercent);

        if (wins == 0 && losses == 0 && games > 0 && rate > 0)
        {
            wins = (int)Math.Round(games * rate / 100.0, MidpointRounding.AwayFromZero);
            losses = Math.Max(0, games - wins);
        }

        var kda = Math.Round(GetDouble(item, "kda", "kdaRatio"), 2);
        if (kda == 0)
        {
            var k = GetDouble(item, "kill", "kills", "aveKill");
            var a = GetDouble(item, "assist", "assists", "aveAssist");
            var d = GetDouble(item, "death", "deaths", "aveDeath");
            if (d > 0 && (k > 0 || a > 0))
                kda = Math.Round((k + a) / d, 2);
        }

        var coreLabel = roleKey switch
        {
            "tank" => "场均抵挡",
            "damage" => "场均伤害",
            "support" => "场均治疗",
            _ => string.Empty
        };

        var frequentHeroNames = new List<string>();
        if (TryGetArray(item, out var fhArr, "frequentHeroIds"))
        {
            var seenFh = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var fh in fhArr.EnumerateArray())
            {
                var (_, hName, _) = ResolveHeroArrayItem(fh);
                if (!string.IsNullOrWhiteSpace(hName) && seenFh.Add(hName))
                {
                    frequentHeroNames.Add(hName);
                    if (frequentHeroNames.Count >= 5) break;
                }
            }
        }

        target.Add(new DashenRoleRankDto
        {
            RoleKey = roleKey,
            RoleName = roleName,
            CurrentRank = currentRank,
            PeakRank = peakRank,
            IsRanked = isRanked,
            RankSeason = isRanked ? rankSeason : string.Empty,
            CoreLabel = coreLabel,
            Games = games,
            Wins = wins,
            Losses = losses,
            WinRate = rate,
            Kda = kda,
            MaxWinStreak = GetInt(item, "maxWinningStreak", "maxWinStreak", "winStreak", "longestWinStreak"),
            CoreCount = GetInt(item, "coreCount", "mvpCount", "bestCount", "mvpSum"),
            AveKill = Math.Round(GetDouble(item, "aveKill", "kill"), 1),
            AveDeath = Math.Round(GetDouble(item, "aveDeath", "death"), 1),
            AveHeroDamage = Math.Round(GetDouble(item, "aveHeroDamage", "aveDamage"), 0),
            AveFinalHit = Math.Round(GetDouble(item, "aveFinalHit", "finalHit"), 1),
            FrequentHeroNames = frequentHeroNames
        });
    }

    private static DashenSeasonSummaryDto ParseSeasonSummary(JsonElement summaryEl, string queueSource)
    {
        var sMatchSum = GetInt(summaryEl, "matchSum", "matchCount", "games");
        var sWinSum = GetInt(summaryEl, "matchWinSum", "winSum", "winCount", "wins");
        var sLossSum = GetInt(summaryEl, "matchLossSum", "loseSum", "lossCount", "losses");
        if (sMatchSum == 0 && sWinSum + sLossSum > 0) sMatchSum = sWinSum + sLossSum;

        TryGetRateDouble(summaryEl, new[] { "winRate", "winRatio", "winningRate" }, out var sRawRate, out var sHadPercent);
        var sRate = NormalizePercentRate(sRawRate, sWinSum, sMatchSum, sHadPercent);

        var summary = new DashenSeasonSummaryDto
        {
            QueueSource = queueSource,
            MatchSum = sMatchSum,
            WinSum = sWinSum,
            LossSum = sLossSum,
            WinRate = sRate,
            AveKill = Math.Round(GetDouble(summaryEl, "aveKill", "kill"), 2),
            AveAssist = Math.Round(GetDouble(summaryEl, "aveAssist", "assist"), 2),
            AveDeath = Math.Round(GetDouble(summaryEl, "aveDeath", "death"), 2),
            AveHeroDamage = Math.Round(GetDouble(summaryEl, "aveHeroDamage", "aveDamage", "damage"), 1),
            AveCure = Math.Round(GetDouble(summaryEl, "aveCure", "aveHealing", "cure"), 1),
            AveResistDamage = Math.Round(GetDouble(summaryEl, "aveResistDamage", "resistDamage"), 1),
            AveFinalHit = Math.Round(GetDouble(summaryEl, "aveFinalHit", "finalHit"), 2),
            AveIndividualKill = Math.Round(GetDouble(summaryEl, "aveIndividualKill", "individualKill"), 2)
        };

        if (TryGetProp(summaryEl, "serverMapCountData", out var srv) && srv.ValueKind == JsonValueKind.Object)
        {
            summary.ServerKill = Math.Round(GetDouble(srv, "kill", "aveKill"), 2);
            summary.ServerDeath = Math.Round(GetDouble(srv, "death", "aveDeath"), 2);
            summary.ServerDamage = Math.Round(GetDouble(srv, "damage", "heroDamage", "aveDamage"), 1);
            summary.ServerCure = Math.Round(GetDouble(srv, "cure", "healing", "aveCure"), 1);
            summary.ServerResistDamage = Math.Round(GetDouble(srv, "resistDamage", "aveResistDamage"), 1);
            summary.MaxKill = GetInt(srv, "maxKill");
            summary.MaxDamage = GetLong(srv, "maxDamage", "maxHeroDamage");
            summary.MaxCure = GetLong(srv, "maxCure", "maxHealing");
            summary.MaxResistDamage = GetLong(srv, "maxResistDamage");
        }

        return summary;
    }

    private static void ParseOverviewEnrichments(JsonElement countEl, DashenPlayerOverview overview)
    {
        if (countEl.ValueKind != JsonValueKind.Object) return;

        // 6v6 开放职责优先使用新版数据，旧赛季沿用开放职责数据。
        if (TryGetProp(countEl, "presetsSummaryData", out var psd) && psd.ValueKind == JsonValueKind.Object)
            overview.QueueSummaries["preset"] = ParseSeasonSummary(psd, "preset");

        var open = TryGetProp(countEl, "v6SummaryData", out var v6d) && v6d.ValueKind == JsonValueKind.Object
            ? ParseSeasonSummary(v6d, "open")
            : null;
        if (open is { MatchSum: > 0 })
            overview.QueueSummaries["open"] = open;
        else if (TryGetProp(countEl, "openSummaryData", out var osd) && osd.ValueKind == JsonValueKind.Object)
            overview.QueueSummaries["open"] = ParseSeasonSummary(osd, "open");

        if (overview.QueueSummaries.TryGetValue("preset", out var presetSum))
            overview.Summary = presetSum;
        else if (overview.QueueSummaries.TryGetValue("open", out var openSum))
            overview.Summary = openSum;

        // 2. RecentForm (recentMatchCount)
        if (TryGetProp(countEl, "recentMatchCount", out var rmc) && rmc.ValueKind == JsonValueKind.Object)
        {
            var rRoleRaw = GetStr(rmc, "roleType", "roleName", "role", "position");
            var (_, rRoleName, _) = ResolveRoleInfo(rRoleRaw);
            TryGetRateDouble(rmc, new[] { "winRate", "winRatio", "winningRate" }, out var rRawRate, out var rHadPercent);
            var rRate = NormalizePercentRate(rRawRate, 0, 0, rHadPercent);

            overview.RecentForm = new DashenRecentFormDto
            {
                RoleName = rRoleName,
                WinRate = rRate,
                AveKill = Math.Round(GetDouble(rmc, "aveKill", "kill"), 2),
                AveAssist = Math.Round(GetDouble(rmc, "aveAssist", "assist"), 2),
                AveDamage = Math.Round(GetDouble(rmc, "aveDamage", "aveHeroDamage", "damage"), 1),
                AveCure = Math.Round(GetDouble(rmc, "aveCure", "aveHealing", "cure"), 1),
                AveResistDamage = Math.Round(GetDouble(rmc, "aveResistDamage", "resistDamage"), 1)
            };
        }

        // 3. FrequentHeroes (frequentHeroIds)
        if (TryGetArray(countEl, out var freqArr, "frequentHeroIds"))
        {
            foreach (var item in freqArr.EnumerateArray())
            {
                var (heroGuid, heroName, roleName) = ResolveHeroArrayItem(item);
                if (string.IsNullOrWhiteSpace(heroName)) continue;
                overview.FrequentHeroes.Add(new DashenFrequentHeroDto
                {
                    HeroGuid = heroGuid,
                    HeroName = heroName,
                    RoleName = roleName
                });
            }
        }

        // 4. ProvinceRanks (userProvinceRankList)
        if (TryGetArray(countEl, out var provArr, "userProvinceRankList"))
        {
            foreach (var item in provArr.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                var (hName, _) = ResolveHeroInfo(item);
                overview.ProvinceRanks.Add(new DashenProvinceRankDto
                {
                    Province = GetStr(item, "province", "provinceName") ?? string.Empty,
                    AreaName = GetStr(item, "areaName", "cityName", "districtName") ?? string.Empty,
                    HeroName = hName,
                    RankNum = GetInt(item, "rankNum", "rank", "ranking"),
                    Score = GetInt(item, "score", "heroScore", "power"),
                    Title = GetStr(item, "title", "rankTitle", "badgeName") ?? string.Empty
                });
            }
        }

        // 5. SocialStats & structured honor fields (gameAction)
        if (TryGetProp(countEl, "gameAction", out var ga) && ga.ValueKind == JsonValueKind.Object)
        {
            overview.HonorReceived = GetInt(ga, "getHonorsCnt", "honorReceived");
            overview.HonorSent = GetInt(ga, "sendHonorsCnt", "honorSent");
            overview.ReportedCount = GetInt(ga, "reportedCnt", "reportedCount");
            overview.HonorComment = (GetStr(ga, "comment", "honorComment") ?? string.Empty).Trim();
            var rawDt = (GetStr(ga, "dt", "updateDate", "date") ?? string.Empty).Trim();
            overview.HonorUpdatedDate = rawDt.Length == 8 && rawDt.All(char.IsDigit)
                ? $"{rawDt[..4]}-{rawDt[4..6]}-{rawDt[6..8]}"
                : rawDt;

            foreach (var prop in ga.EnumerateObject())
            {
                if (prop.Value.ValueKind == JsonValueKind.Number && prop.Value.TryGetInt32(out var numVal))
                {
                    overview.SocialStats[prop.Name] = numVal;
                }
                else if (prop.Value.ValueKind == JsonValueKind.String &&
                         int.TryParse(prop.Value.GetString()?.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedVal))
                {
                    overview.SocialStats[prop.Name] = parsedVal;
                }
            }
        }
    }

    private static void SortRoleRanks(List<DashenRoleRankDto> list)
    {
        if (list.Count <= 1) return;
        list.Sort((a, b) => GetRoleSortOrder(a.RoleKey).CompareTo(GetRoleSortOrder(b.RoleKey)));
    }

    private static void ParseHeroStatsInto(JsonElement countEl, List<DashenHeroStatDto> target)
    {
        if (countEl.ValueKind != JsonValueKind.Object) return;

        var seenHeroKeys = new HashSet<string>(
            target.Select(h => $"{h.QueueType}|{h.HeroName}").Where(n => !string.IsNullOrWhiteSpace(n)),
            StringComparer.OrdinalIgnoreCase);

        foreach (var (listKey, queueType) in new[]
                 {
                     ("presetsHeroUseSummaryList", "preset"),
                     ("v6HeroUseSummaryList", "open"),
                     ("openHeroUseSummaryList", "open"),
                     ("presetsHeroList", "preset"),
                     ("openHeroList", "open"),
                     ("heroCountList", "all"),
                     ("heroList", "all"),
                     ("careerHeroStats", "all"),
                     ("heroStats", "all"),
                     ("heroes", "all"),
                     ("heroData", "all")
                 })
        {
            if (TryGetArray(countEl, out var arr, listKey))
            {
                foreach (var item in arr.EnumerateArray())
                    TryAddHeroStat(item, null, queueType, target, seenHeroKeys);
            }
        }

        if (TryGetProp(countEl, "heroCountData", out var hcd))
        {
            if (hcd.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in hcd.EnumerateArray())
                    TryAddHeroStat(item, null, "all", target, seenHeroKeys);
            }
            else if (hcd.ValueKind == JsonValueKind.Object)
            {
                foreach (var prop in hcd.EnumerateObject())
                {
                    if (prop.Value.ValueKind == JsonValueKind.Object)
                        TryAddHeroStat(prop.Value, prop.Name, "all", target, seenHeroKeys);
                }
            }
        }

        if (target.Count > 1)
            target.Sort((a, b) =>
            {
                var c = b.PlayTimeSec.CompareTo(a.PlayTimeSec);
                return c != 0 ? c : b.Games.CompareTo(a.Games);
            });
    }

    private static void TryAddHeroStat(
        JsonElement item,
        string? heroKeyHint,
        string queueType,
        List<DashenHeroStatDto> target,
        HashSet<string> seenHeroKeys)
    {
        if (item.ValueKind != JsonValueKind.Object) return;
        var (heroName, catalogRoleName) = ResolveHeroInfo(item);
        if (string.IsNullOrWhiteSpace(heroName) && !string.IsNullOrWhiteSpace(heroKeyHint))
        {
            var hintCat = DashenCatalog.ResolveHero(heroKeyHint, heroKeyHint);
            heroName = !string.IsNullOrWhiteSpace(hintCat.HeroName) ? hintCat.HeroName : MapHeroString(heroKeyHint);
            if (string.IsNullOrWhiteSpace(catalogRoleName)) catalogRoleName = hintCat.RoleName;
        }
        if (string.IsNullOrWhiteSpace(heroName) || !seenHeroKeys.Add($"{queueType}|{heroName}")) return;

        var wins = GetInt(item, "winSum", "wins", "winCount", "win", "winNum");
        var losses = GetInt(item, "loseSum", "losses", "lossCount", "lose", "loseCount", "lossNum");
        var games = GetInt(item, "matchSum", "games", "gameCount", "totalGames", "matchCount", "playCount");
        if (games == 0 && wins + losses > 0) games = wins + losses;

        TryGetRateDouble(item, new[] { "winRate", "winRatio", "winningRate", "rate" }, out var rawRate, out var hadPercent);
        var rate = NormalizePercentRate(rawRate, wins, games, hadPercent);

        if (wins == 0 && losses == 0 && games > 0 && rate > 0)
        {
            wins = (int)Math.Round(games * rate / 100.0, MidpointRounding.AwayFromZero);
        }

        var roleRaw = GetStr(item, "roleType", "roleName", "role", "position", "heroRole", "roleGuid", "guideId");
        var (_, roleName, _) = ResolveRoleInfo(roleRaw);
        if (string.IsNullOrWhiteSpace(roleName))
            roleName = catalogRoleName;

        var playTimeSec = GetInt(item, "gameTime", "playTimeSec", "playTime", "duration", "useTime", "timePlayed");
        var heroLevel = GetInt(item, "heroLevel", "level", "progressionLevel");
        var (heroRankText, _) = ExtractFormattedRank(item, string.Empty, "heroRankInfo", "rankInfo", "heroRankText");
        var heroRankScore = 0;
        if (TryGetProp(item, "heroRankInfo", out var hri) && hri.ValueKind == JsonValueKind.Object)
            heroRankScore = GetInt(hri, "rankedLevel", "rankScore", "score");
        else if (TryGetProp(item, "rankInfo", out var ri2) && ri2.ValueKind == JsonValueKind.Object)
            heroRankScore = GetInt(ri2, "rankedLevel", "rankScore", "score");

        var kills = GetInt(item, "kills", "kill", "eliminations", "elim", "k");
        var assists = GetInt(item, "assists", "assist", "a");
        var deaths = GetInt(item, "deaths", "death", "d");
        var finalHits = GetInt(item, "finalHits", "finalHit", "final_hit");
        var heroDamage = GetLong(item, "heroDamage", "hero_damage", "damage", "dmg", "allDamage", "totalDamage", "outputDamage");
        var healing = GetLong(item, "cure", "healing", "heal", "heals", "totalHealing", "heroCure");
        var resistDamage = GetLong(item, "resistDamage", "resist_damage", "damageBlocked", "blockDamage", "shieldDamage", "mitigatedDamage");

        double aveK = 0, aveA = 0, aveD = 0, aveFinalHit = 0, aveDmg = 0, aveCure = 0, aveRes = 0;
        double weaponAcc = 0, critAcc = 0;
        if (TryGetProp(item, "statAveCount", out var sac) && sac.ValueKind == JsonValueKind.Object)
        {
            aveK = GetDouble(sac, "603482350067646495", "kill", "aveKill", "kills");
            aveA = GetDouble(sac, "603482350067648392", "assist", "aveAssist", "assists");
            aveD = GetDouble(sac, "603482350067646506", "death", "aveDeath", "deaths");
            aveFinalHit = GetDouble(sac, "603482350067646507", "finalHit", "aveFinalHit", "finalHits");
            aveDmg = GetDouble(sac, "603482350067647671", "heroDamage", "aveHeroDamage", "aveDamage", "damage");
            aveCure = GetDouble(sac, "603482350067646913", "cure", "aveCure", "healing", "aveHealing");
            aveRes = GetDouble(sac, "603482350067648397", "resistDamage", "aveResistDamage", "damageBlocked");
            weaponAcc = NormalizeRatioPercent(GetDouble(sac, "603482350067646511", "weaponAccuracy"));
            critAcc = NormalizeRatioPercent(GetDouble(sac, "603482350067647458", "critAccuracy"));
        }
        if (weaponAcc <= 0)
            weaponAcc = NormalizeRatioPercent(GetDouble(item, "603482350067646511", "weaponAccuracy"));
        if (critAcc <= 0)
            critAcc = NormalizeRatioPercent(GetDouble(item, "603482350067647458", "critAccuracy"));

        double p10K = 0, p10A = 0, p10D = 0, p10FinalHit = 0, p10Dmg = 0, p10Cure = 0, p10Res = 0;
        if ((TryGetProp(item, "statPerTenMinCount", out var spt) || TryGetProp(item, "statPer10Count", out spt)) && spt.ValueKind == JsonValueKind.Object)
        {
            p10K = GetDouble(spt, "603482350067646495", "kill", "aveKill", "kills", "killPer10", "perTenMinKill");
            p10A = GetDouble(spt, "603482350067648392", "assist", "aveAssist", "assists", "assistPer10", "perTenMinAssist");
            p10D = GetDouble(spt, "603482350067646506", "death", "aveDeath", "deaths", "deathPer10", "perTenMinDeath");
            p10FinalHit = GetDouble(spt, "603482350067646507", "finalHit", "aveFinalHit", "finalHits", "finalHitPer10", "perTenMinFinalHit");
            p10Dmg = GetDouble(spt, "603482350067647671", "heroDamage", "aveHeroDamage", "aveDamage", "damage", "damagePer10", "perTenMinHeroDamage");
            p10Cure = GetDouble(spt, "603482350067646913", "cure", "aveCure", "healing", "aveHealing", "curePer10", "perTenMinCure");
            p10Res = GetDouble(spt, "603482350067648397", "resistDamage", "aveResistDamage", "damageBlocked", "resistDamagePer10", "perTenMinResistDamage");
        }

        // Derive totals when absent
        if (kills == 0)
        {
            if (aveK > 0 && games > 0) kills = (int)Math.Round(aveK * games, MidpointRounding.AwayFromZero);
            else if (p10K > 0 && playTimeSec > 0) kills = (int)Math.Round(p10K * playTimeSec / 600.0, MidpointRounding.AwayFromZero);
        }
        if (assists == 0)
        {
            if (aveA > 0 && games > 0) assists = (int)Math.Round(aveA * games, MidpointRounding.AwayFromZero);
            else if (p10A > 0 && playTimeSec > 0) assists = (int)Math.Round(p10A * playTimeSec / 600.0, MidpointRounding.AwayFromZero);
        }
        if (deaths == 0)
        {
            if (aveD > 0 && games > 0) deaths = (int)Math.Round(aveD * games, MidpointRounding.AwayFromZero);
            else if (p10D > 0 && playTimeSec > 0) deaths = (int)Math.Round(p10D * playTimeSec / 600.0, MidpointRounding.AwayFromZero);
        }
        if (finalHits == 0)
        {
            if (aveFinalHit > 0 && games > 0) finalHits = (int)Math.Round(aveFinalHit * games, MidpointRounding.AwayFromZero);
            else if (p10FinalHit > 0 && playTimeSec > 0) finalHits = (int)Math.Round(p10FinalHit * playTimeSec / 600.0, MidpointRounding.AwayFromZero);
        }
        if (heroDamage == 0)
        {
            if (aveDmg > 0 && games > 0) heroDamage = (long)Math.Round(aveDmg * games, MidpointRounding.AwayFromZero);
            else if (p10Dmg > 0 && playTimeSec > 0) heroDamage = (long)Math.Round(p10Dmg * playTimeSec / 600.0, MidpointRounding.AwayFromZero);
        }
        if (healing == 0)
        {
            if (aveCure > 0 && games > 0) healing = (long)Math.Round(aveCure * games, MidpointRounding.AwayFromZero);
            else if (p10Cure > 0 && playTimeSec > 0) healing = (long)Math.Round(p10Cure * playTimeSec / 600.0, MidpointRounding.AwayFromZero);
        }
        if (resistDamage == 0)
        {
            if (aveRes > 0 && games > 0) resistDamage = (long)Math.Round(aveRes * games, MidpointRounding.AwayFromZero);
            else if (p10Res > 0 && playTimeSec > 0) resistDamage = (long)Math.Round(p10Res * playTimeSec / 600.0, MidpointRounding.AwayFromZero);
        }

        // Fallback Ave* and Per10* from totals when sub-objects were absent
        if (games > 0)
        {
            if (aveK == 0 && kills > 0) aveK = Math.Round((double)kills / games, 2);
            if (aveA == 0 && assists > 0) aveA = Math.Round((double)assists / games, 2);
            if (aveD == 0 && deaths > 0) aveD = Math.Round((double)deaths / games, 2);
            if (aveFinalHit == 0 && finalHits > 0) aveFinalHit = Math.Round((double)finalHits / games, 2);
            if (aveDmg == 0 && heroDamage > 0) aveDmg = Math.Round((double)heroDamage / games, 1);
            if (aveCure == 0 && healing > 0) aveCure = Math.Round((double)healing / games, 1);
            if (aveRes == 0 && resistDamage > 0) aveRes = Math.Round((double)resistDamage / games, 1);
        }
        if (playTimeSec > 0)
        {
            var factor = 600.0 / playTimeSec;
            if (p10K == 0 && kills > 0) p10K = Math.Round(kills * factor, 2);
            if (p10A == 0 && assists > 0) p10A = Math.Round(assists * factor, 2);
            if (p10D == 0 && deaths > 0) p10D = Math.Round(deaths * factor, 2);
            if (p10FinalHit == 0 && finalHits > 0) p10FinalHit = Math.Round(finalHits * factor, 2);
            if (p10Dmg == 0 && heroDamage > 0) p10Dmg = Math.Round(heroDamage * factor, 1);
            if (p10Cure == 0 && healing > 0) p10Cure = Math.Round(healing * factor, 1);
            if (p10Res == 0 && resistDamage > 0) p10Res = Math.Round(resistDamage * factor, 1);
        }

        var heroGuidRaw = GetStr(item, "heroGuid", "heroId", "hero_id", "guid") ?? heroKeyHint ?? string.Empty;
        var rawIconUrl = GetStr(item, "iconUrl", "heroIcon", "heroImg", "heroAvatar", "icon", "avatar", "headUrl", "imgUrl") ?? string.Empty;
        var resolvedIconUrl = ResolveHeroIconUrl(heroGuidRaw, heroName, rawIconUrl);

        target.Add(new DashenHeroStatDto
        {
            QueueType = queueType,
            HeroName = heroName,
            RoleName = roleName,
            IconUrl = resolvedIconUrl,
            HeroLevel = heroLevel,
            HeroRankText = heroRankText,
            HeroRankScore = heroRankScore,
            Games = games,
            Wins = wins,
            WinRate = rate,
            PlayTimeSec = playTimeSec,
            Kills = kills,
            Assists = assists,
            Deaths = deaths,
            FinalHits = finalHits,
            HeroDamage = heroDamage,
            Healing = healing,
            ResistDamage = resistDamage,
            AveKills = Math.Round(aveK, 2),
            AveAssists = Math.Round(aveA, 2),
            AveDeaths = Math.Round(aveD, 2),
            AveFinalHits = Math.Round(aveFinalHit, 2),
            AveHeroDamage = Math.Round(aveDmg, 1),
            AveHealing = Math.Round(aveCure, 1),
            AveResistDamage = Math.Round(aveRes, 1),
            Per10Kills = Math.Round(p10K, 2),
            Per10Assists = Math.Round(p10A, 2),
            Per10Deaths = Math.Round(p10D, 2),
            Per10FinalHits = Math.Round(p10FinalHit, 2),
            Per10HeroDamage = Math.Round(p10Dmg, 1),
            Per10Healing = Math.Round(p10Cure, 1),
            Per10ResistDamage = Math.Round(p10Res, 1),
            WeaponAccuracy = weaponAcc,
            CritAccuracy = critAcc
        });
    }

    private static void ParseMatchListInto(
        JsonElement listEl,
        DashenPlayerOverview overview,
        HashSet<string>? seenMatchKeys = null,
        bool updateHasMore = true)
    {
        JsonElement arr;
        if (listEl.ValueKind == JsonValueKind.Array)
        {
            arr = listEl;
        }
        else if (listEl.ValueKind == JsonValueKind.Object)
        {
            if (TryGetArray(listEl, out var found, "matchList", "recentMatchList", "matches", "list", "records", "items", "games"))
                arr = found;
            else
                return;
        }
        else
        {
            return;
        }

        seenMatchKeys ??= new HashSet<string>(
            overview.Matches.Select(m => !string.IsNullOrWhiteSpace(m.MatchId) ? $"id:{m.MatchId}" : $"fb:{m.BeginTs}|{m.MapName}|{m.HeroName}"),
            StringComparer.Ordinal);

        var items = new List<JsonElement>();
        foreach (var item in arr.EnumerateArray())
        {
            if (item.ValueKind == JsonValueKind.Object)
                items.Add(item);
        }
        ParseMatchElementsInto(items, overview, seenMatchKeys);

        if (!updateHasMore) return;

        if (listEl.ValueKind == JsonValueKind.Object)
        {
            var hasMore = GetBool(listEl, "hasMore", "hasNext", "more");
            if (hasMore.HasValue)
            {
                overview.HasMore = hasMore.Value;
                return;
            }
            var isEnd = GetBool(listEl, "isEnd", "end");
            if (isEnd.HasValue)
            {
                overview.HasMore = !isEnd.Value;
                return;
            }
        }
        overview.HasMore = arr.GetArrayLength() >= 10;
    }

    private static void ParseMatchElementsInto(
        IEnumerable<JsonElement> items,
        DashenPlayerOverview overview,
        HashSet<string> seenMatchKeys)
    {
        foreach (var item in items)
        {
            if (item.ValueKind != JsonValueKind.Object) continue;
            var matchId = (GetStr(item, "matchId", "id", "gameId", "recordId") ?? string.Empty).Trim();
            var (resCode, resText) = NormalizeResult(item);
            var rawMode = GetStr(item, "gameMode", "modeName", "mode");
            var matchMode = !string.IsNullOrWhiteSpace(rawMode) ? NormalizeGameMode(rawMode) : overview.GameMode;
            var (heroName, heroRoleName) = ResolveHeroInfo(item);
            var (mapName, mapModeFromCat) = ResolveMapInfo(item);
            var beginTs = NormalizeTimestamp(GetLong(item, "beginTs", "startTime", "beginTime", "timestamp", "createTime", "ts"));

            var dedupKey = !string.IsNullOrWhiteSpace(matchId)
                ? $"id:{matchId}"
                : $"fb:{beginTs}|{mapName}|{heroName}|{rawMode}|{resCode}";
            if (!seenMatchKeys.Add(dedupKey))
                continue;

            var roleRaw = GetStr(item, "roleType", "roleName", "role", "position", "roleGuid", "guideId");
            if (string.IsNullOrWhiteSpace(roleRaw) && TryGetProp(item, "rankInfo", out var ri) && ri.ValueKind == JsonValueKind.Object)
                roleRaw = GetStr(ri, "roleType", "role", "position", "roleGuid");
            var (_, roleName, _) = ResolveRoleInfo(roleRaw);
            if (string.IsNullOrWhiteSpace(roleName))
                roleName = heroRoleName;

            var (rankText, _) = ExtractFormattedRank(
                item,
                defaultUnranked: string.Empty,
                "rankInfo", "lastRankInfo", "rankText", "rank", "tier");

            var mapModeZh = TranslateMapMode(GetStr(item, "mapModeZh", "mapModeName", "mapTypeZh", "mapMode", "mapType"));
            if (string.IsNullOrWhiteSpace(mapModeZh))
                mapModeZh = mapModeFromCat;

            overview.Matches.Add(new DashenMatchSummaryDto
            {
                MatchId = matchId,
                Result = resCode,
                ResultText = GetStr(item, "resultText") ?? resText,
                GameMode = matchMode,
                GameModeZh = GetStr(item, "gameModeZh", "modeZh") ?? TranslateGameModeZh(rawMode, matchMode),
                InstanceTypeZh = TranslateInstanceType(GetStr(item, "instanceTypeZh", "instanceTypeName", "instanceType", "queueType", "ruleType")),
                MapName = mapName,
                MapModeZh = mapModeZh,
                HeroName = heroName,
                HeroIcon = ResolveHeroIconUrl(
                    GetStr(item, "heroGuid", "heroId", "hero_id") ?? string.Empty,
                    heroName,
                    GetStr(item, "heroIcon", "heroAvatar", "heroImg", "iconUrl", "avatar") ?? string.Empty),
                RoleName = roleName,
                RankText = rankText,
                TeamScore = GetInt(item, "teamScore", "myScore", "ourScore", "allyScore", "selfScore", "score1"),
                OpponentScore = GetInt(item, "opponentScore", "enemyScore", "rivalScore", "otherScore", "score2"),
                Kills = GetInt(item, "kills", "kill", "eliminations", "elim", "k"),
                Deaths = GetInt(item, "deaths", "death", "d"),
                Assists = GetInt(item, "assists", "assist", "a"),
                FinalHits = GetInt(item, "finalHits", "finalHit", "final_hit", "lastHit", "soloKills"),
                HeroDamage = GetInt(item, "heroDamage", "hero_damage", "damage", "dmg", "allDamage", "totalDamage"),
                Healing = GetInt(item, "cure", "healing", "heal", "heals", "totalHealing"),
                ResistDamage = GetInt(item, "resistDamage", "resist_damage", "damageBlocked", "blockDamage", "mitigatedDamage"),
                DamageTaken = GetInt(item, "damageTaken", "damage_taken", "hurt", "receiveDamage", "beDamage"),
                HealingTaken = GetInt(item, "healingTaken", "healing_taken", "beCure", "receiveCure", "receivedHealing"),
                BeginTs = beginTs,
                DurationSec = GetInt(item, "gameTimeSec", "durationSec", "duration", "gameTime", "costTime", "matchTime"),
                KillMax = GetBool(item, "killMax", "isKillMax") ?? false,
                HeroDamageMax = GetBool(item, "heroDamageMax", "damageMax") ?? false,
                CureMax = GetBool(item, "cureMax", "healingMax") ?? false,
                ResistDamageMax = GetBool(item, "resistDamageMax", "blockMax") ?? false
            });
        }
    }

    private static void SortMatchesDesc(List<DashenMatchSummaryDto> matches)
    {
        if (matches.Count > 1)
            matches.Sort((a, b) => b.BeginTs.CompareTo(a.BeginTs));
    }

    private static void ParsePlayerRowsInto(JsonElement arr, string team, List<DashenMatchPlayerDto> target, string? selfCustomerToken)
    {
        foreach (var item in arr.EnumerateArray())
        {
            if (item.ValueKind == JsonValueKind.Object)
                target.Add(ParsePlayerDto(item, team, selfCustomerToken));
        }
    }

    private static DashenMatchPlayerDto ParsePlayerDto(JsonElement row, string team, string? selfCustomerToken)
    {
        var customerToken = GetStr(row, "customerToken", "customer_token", "token", "userToken") ?? string.Empty;
        var (heroName, heroRoleName) = ResolveHeroInfo(row);

        var roleRaw = GetStr(row, "roleType", "roleName", "role", "position", "roleGuid", "guideId");
        if (string.IsNullOrWhiteSpace(roleRaw) && TryGetProp(row, "rankInfo", out var ri) && ri.ValueKind == JsonValueKind.Object)
            roleRaw = GetStr(ri, "roleType", "role", "position", "roleGuid");
        if (string.IsNullOrWhiteSpace(roleRaw) && TryGetArray(row, out var hArr, "heroList", "heroes"))
        {
            foreach (var h in hArr.EnumerateArray())
            {
                if (h.ValueKind != JsonValueKind.Object) continue;
                roleRaw = GetStr(h, "roleType", "role", "position", "roleGuid");
                if (!string.IsNullOrWhiteSpace(roleRaw)) break;
            }
        }
        var (_, roleName, _) = ResolveRoleInfo(roleRaw);
        if (string.IsNullOrWhiteSpace(roleName))
            roleName = heroRoleName;

        var (rankText, isRanked) = ExtractFormattedRank(
            row,
            defaultUnranked: "未定级",
            "rankInfo", "lastRankInfo", "rankText", "rank", "tier");

        var isSelf = GetBool(row, "isSelf", "self", "isMe", "isCurrent") ?? false;
        if (!isSelf && !string.IsNullOrWhiteSpace(selfCustomerToken) && !string.IsNullOrWhiteSpace(customerToken))
            isSelf = string.Equals(selfCustomerToken.Trim(), customerToken.Trim(), StringComparison.Ordinal);

        var perks = new List<DashenPerkDto>();
        if (TryGetArray(row, out var perkArr, "perkList", "perks", "talents"))
        {
            foreach (var pk in perkArr.EnumerateArray())
            {
                if (pk.ValueKind != JsonValueKind.Object) continue;
                perks.Add(new DashenPerkDto
                {
                    Guid = GetStr(pk, "guid", "perkGuid", "id") ?? string.Empty,
                    Level = GetInt(pk, "level", "perkLevel", "tier"),
                    Name = GetStr(pk, "name", "perkName") ?? string.Empty
                });
            }
        }

        var friendBnetIds = new List<string>();
        if (TryGetArray(row, out var fbArr, "friendBnetIds", "friendIds", "partyIds"))
        {
            foreach (var fb in fbArr.EnumerateArray())
            {
                var idStr = (fb.ValueKind == JsonValueKind.String ? fb.GetString() : fb.ToString())?.Trim();
                if (!string.IsNullOrWhiteSpace(idStr))
                    friendBnetIds.Add(idStr);
            }
        }

        var endorsedCount = 0;
        if (TryGetArray(row, out var endArr, "endorserBnetIds", "endorsers"))
        {
            foreach (var endItem in endArr.EnumerateArray())
            {
                var endStr = (endItem.ValueKind == JsonValueKind.String ? endItem.GetString() : endItem.ToString())?.Trim();
                if (!string.IsNullOrWhiteSpace(endStr))
                    endorsedCount++;
            }
        }
        if (endorsedCount == 0)
            endorsedCount = GetInt(row, "endorsedCount", "endorseCount");

        return new DashenMatchPlayerDto
        {
            BattleTag = GetStr(row, "name", "playerName", "battleTag", "bnetTag", "nickName", "bnetName") ?? string.Empty,
            BnetId = GetStr(row, "bnetId", "battleNetId", "bnet_id", "accountId", "uid") ?? string.Empty,
            CustomerToken = customerToken,
            Team = team,
            HeroName = heroName,
            HeroIcon = ResolveHeroIconUrl(
                GetStr(row, "heroGuid", "heroId", "hero_id") ?? string.Empty,
                heroName,
                GetStr(row, "heroIcon", "heroAvatar", "heroImg", "iconUrl", "avatar") ?? string.Empty),
            RoleName = roleName,
            RankText = rankText,
            IsRanked = isRanked,
            Kills = GetInt(row, "kills", "kill", "eliminations", "elim", "k"),
            Deaths = GetInt(row, "deaths", "death", "d"),
            Assists = GetInt(row, "assists", "assist", "a"),
            FinalHits = GetInt(row, "finalHits", "finalHit", "final_hit", "lastHit", "soloKills"),
            HeroDamage = GetInt(row, "heroDamage", "hero_damage", "damage", "dmg", "allDamage", "totalDamage"),
            Healing = GetInt(row, "cure", "healing", "heal", "heals", "totalHealing"),
            ResistDamage = GetInt(row, "resistDamage", "resist_damage", "damageBlocked", "blockDamage", "mitigatedDamage"),
            DamageTaken = GetInt(row, "damageTaken", "damage_taken", "hurt", "receiveDamage", "beDamage"),
            HealingTaken = GetInt(row, "healingTaken", "healing_taken", "beCure", "receiveCure", "receivedHealing"),
            ObjectiveTimeSec = GetInt(row, "targetCompetingTime", "objectiveTimeSec", "objectiveTime", "targetTime"),
            IsSelf = isSelf,
            KillMax = GetBool(row, "killMax", "isKillMax") ?? false,
            HeroDamageMax = GetBool(row, "heroDamageMax", "damageMax") ?? false,
            CureMax = GetBool(row, "cureMax", "healingMax") ?? false,
            ResistDamageMax = GetBool(row, "resistDamageMax", "blockMax") ?? false,
            Perks = perks,
            FriendBnetIds = friendBnetIds,
            EndorsedCount = endorsedCount
        };
    }

    private static void ExtractBanHeroes(JsonElement obj, List<string> target, params string[] keys)
    {
        if (!TryGetArray(obj, out var arr, keys)) return;
        foreach (var item in arr.EnumerateArray())
        {
            var (_, name, _) = ResolveHeroArrayItem(item);
            if (!string.IsNullOrWhiteSpace(name))
                target.Add(name);
        }
    }

    private static void ExtractSelfHeroSwaps(JsonElement obj, List<DashenHeroSwapDto> target)
    {
        if (!TryGetArray(obj, out var arr, "heroList", "selfHeroUseInfoList", "selfHeroList")) return;
        foreach (var item in arr.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Object) continue;
            var (hName, _) = ResolveHeroInfo(item);
            if (string.IsNullOrWhiteSpace(hName)) continue;
            var useTimeSec = GetInt(item, "userTimeSec", "useTimeSec", "useTime", "gameTime");
            TryGetRateDouble(item, new[] { "useTimeRate", "rate", "ratio" }, out var rawRate, out var hadPercent);
            var rate = NormalizePercentRate(rawRate, 0, 0, hadPercent);
            var swap = new DashenHeroSwapDto
            {
                HeroName = hName,
                UseTimeSec = useTimeSec,
                UseTimeRate = rate
            };
            if (TryGetProp(item, "statMap", out var sm) && sm.ValueKind == JsonValueKind.Object)
            {
                swap.Kills = GetInt(sm, "603482350067646495");
                swap.Assists = GetInt(sm, "603482350067648392");
                swap.Deaths = GetInt(sm, "603482350067646506");
                swap.FinalHits = GetInt(sm, "603482350067646507");
                swap.HeroDamage = GetInt(sm, "603482350067647671");
                swap.Healing = GetInt(sm, "603482350067646913");
                swap.ResistDamage = GetInt(sm, "603482350067648397");
                swap.WeaponAccuracy = NormalizeRatioPercent(GetDouble(sm, "603482350067646511", "weaponAccuracy"));
                swap.CritAccuracy = NormalizeRatioPercent(GetDouble(sm, "603482350067647458", "critAccuracy"));
            }
            target.Add(swap);
        }
    }

    private static void AssignPartyGroups(List<DashenMatchPlayerDto> teamPlayers)
    {
        if (teamPlayers.Count < 2) return;
        var bnetToIdx = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < teamPlayers.Count; i++)
        {
            var bid = teamPlayers[i].BnetId?.Trim();
            if (!string.IsNullOrWhiteSpace(bid))
                bnetToIdx.TryAdd(bid, i);
        }

        var adj = new HashSet<int>[teamPlayers.Count];
        for (var i = 0; i < teamPlayers.Count; i++) adj[i] = new HashSet<int>();

        for (var i = 0; i < teamPlayers.Count; i++)
        {
            foreach (var fid in teamPlayers[i].FriendBnetIds)
            {
                if (bnetToIdx.TryGetValue(fid.Trim(), out var j) && j != i)
                {
                    adj[i].Add(j);
                    adj[j].Add(i);
                }
            }
        }

        var visited = new bool[teamPlayers.Count];
        var nextGroup = 1;
        for (var i = 0; i < teamPlayers.Count; i++)
        {
            if (visited[i] || adj[i].Count == 0) continue;
            var comp = new List<int>();
            var q = new Queue<int>();
            visited[i] = true;
            q.Enqueue(i);
            while (q.Count > 0)
            {
                var cur = q.Dequeue();
                comp.Add(cur);
                foreach (var nb in adj[cur])
                {
                    if (!visited[nb])
                    {
                        visited[nb] = true;
                        q.Enqueue(nb);
                    }
                }
            }
            if (comp.Count >= 2)
            {
                foreach (var idx in comp)
                    teamPlayers[idx].PartyGroup = nextGroup;
                nextGroup++;
            }
        }
    }

    private static (string HeroName, string RoleName) ResolveHeroInfo(JsonElement obj)
    {
        var heroGuid = GetStr(obj, "heroGuid", "hero_guid", "heroId", "hero_id", "heroID");
        var heroNameRaw = GetStr(obj, "heroName", "hero_name", "hero", "heroCn", "roleHero", "name");

        if (string.IsNullOrWhiteSpace(heroGuid) && string.IsNullOrWhiteSpace(heroNameRaw) &&
            TryGetArray(obj, out var arr, "heroList", "heroes"))
        {
            foreach (var h in arr.EnumerateArray())
            {
                if (h.ValueKind == JsonValueKind.Object)
                {
                    heroGuid ??= GetStr(h, "heroGuid", "hero_guid", "heroId", "hero_id", "heroID");
                    heroNameRaw ??= GetStr(h, "heroName", "hero_name", "name", "hero");
                }
                else
                {
                    heroNameRaw ??= h.ToString();
                }
                if (!string.IsNullOrWhiteSpace(heroGuid) || !string.IsNullOrWhiteSpace(heroNameRaw)) break;
            }
        }

        var cat = DashenCatalog.ResolveHero(heroGuid, heroNameRaw);
        if (!string.IsNullOrWhiteSpace(cat.HeroName))
            return (cat.HeroName, cat.RoleName);

        if (!string.IsNullOrWhiteSpace(heroNameRaw))
            return (MapHeroString(heroNameRaw), string.Empty);

        if (TryGetInt(obj, out var heroId, "heroId", "hero_id") && HeroParser.HeroById.TryGetValue(heroId, out var byId))
            return (byId, string.Empty);

        return (string.Empty, string.Empty);
    }

    private static string ResolveHeroName(JsonElement obj) => ResolveHeroInfo(obj).HeroName;

    private static string MapHeroString(string raw)
    {
        var cleaned = raw.Replace('_', ' ').Trim();
        if (int.TryParse(cleaned, NumberStyles.Integer, CultureInfo.InvariantCulture, out var numId) &&
            HeroParser.HeroById.TryGetValue(numId, out var byNum))
            return byNum;
        var (mapped, _) = HeroParser.ParseFileName(cleaned + "_2026-01-01.mp4", DateTime.Today);
        return string.IsNullOrEmpty(mapped) ? raw.Trim() : mapped;
    }

    private static (string MapName, string MapModeZh) ResolveMapInfo(JsonElement obj)
    {
        var mapGuid = GetStr(obj, "mapGuid", "map_guid", "mapId", "map_id");
        var mapNameRaw = GetStr(obj, "mapName", "map_name", "map", "mapCn", "sceneName");
        var cat = DashenCatalog.ResolveMap(mapGuid, mapNameRaw);
        if (!string.IsNullOrWhiteSpace(cat.MapName))
            return (cat.MapName, cat.MapModeZh);
        if (!string.IsNullOrWhiteSpace(mapNameRaw))
            return (mapNameRaw, string.Empty);
        if (TryGetInt(obj, out var mapId, "mapId", "map_id") && HeroParser.MapById.TryGetValue(mapId, out var byId))
            return (byId, string.Empty);
        return (string.Empty, string.Empty);
    }

    private static string ResolveMapName(JsonElement obj) => ResolveMapInfo(obj).MapName;

    private static (string RoleKey, string RoleName, int Order) ResolveRoleInfo(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return (string.Empty, string.Empty, 99);
        var s = raw.Trim();
        var low = s.ToLowerInvariant();
        if (s == "972777519512029264" || low.Contains("tank") || low.Contains("重装") || low.Contains("坦克"))
            return ("tank", "重装", 0);
        if (s == "972777519512029262" || low.Contains("damage") || low.Contains("offense") || low.Contains("dps") || low.Contains("输出"))
            return ("damage", "输出", 1);
        if (s == "972777519512029265" || low.Contains("support") || low.Contains("healer") || low.Contains("支援") || low.Contains("辅助"))
            return ("support", "支援", 2);
        if (low.Contains("open") || low.Contains("开放") || low.Contains("自由"))
            return ("open", "6v6 开放职责", 3);
        return (low, s, 99);
    }

    private static int GetRoleSortOrder(string roleKey) => roleKey switch
    {
        "tank" => 0,
        "damage" => 1,
        "support" => 2,
        "open" => 3,
        _ => 99
    };

    private static string TranslateGameModeZh(string? rawMode, string fallbackNormMode)
    {
        if (string.IsNullOrWhiteSpace(rawMode))
            return GameModeToZh(fallbackNormMode);
        return rawMode.Trim().ToLowerInvariant() switch
        {
            "sportpreset" => "竞技 · 预设职责",
            "sportopen" => "竞技 · 6v6 开放职责",
            "leisurepreset" or "quickpreset" => "快速 · 预设职责",
            "leisureopen" or "quickopen" => "快速 · 6v6 开放职责",
            "open_queue" or "open" => "6v6 开放职责",
            "sportfight" => "角斗竞技",
            "quickfight" or "leisurefight" => "角斗快速",
            _ => GameModeToZh(fallbackNormMode)
        };
    }

    private static string TranslateMapMode(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return string.Empty;
        var t = raw.Trim();
        return t.ToLowerInvariant() switch
        {
            "escort" or "payload" => "运载目标",
            "control" or "koth" => "占领要点",
            "hybrid" => "混合模式",
            "push" => "机动推进",
            "flashpoint" => "闪点作战",
            "clash" => "交锋",
            "assault" or "2cp" => "攻防作战",
            _ => t
        };
    }

    private static string TranslateInstanceType(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return string.Empty;
        var t = raw.Trim();
        return t.ToLowerInvariant() switch
        {
            "it_ranked" => "竞技模式",
            "it_quick" => "快速模式",
            "role_queue" or "role_lock" or "role" => "职责预设",
            "open_queue" or "open" => "6v6 开放职责",
            _ => t
        };
    }

    private static (string Code, string Text) NormalizeResult(JsonElement obj)
    {
        if (TryGetInt(obj, out var matchRet, "matchRet"))
        {
            if (matchRet == 1) return ("win", "胜利");
            if (matchRet == 0) return ("draw", "平局");
            if (matchRet is -1 or 2) return ("loss", "失败");
        }

        var raw = (GetStr(obj, "result", "outcome", "win", "isWin", "status", "gameResult") ?? string.Empty).Trim().ToLowerInvariant();
        return raw switch
        {
            "win" or "victory" or "1" or "true" or "胜" or "胜利" => ("win", "胜利"),
            "loss" or "lose" or "defeat" or "0" or "false" or "负" or "失败" => ("loss", "失败"),
            "draw" or "tie" or "2" or "平" or "平局" => ("draw", "平局"),
            _ => ("unknown", "未知")
        };
    }

    private static string FormatGameTime(JsonElement obj)
    {
        var raw = GetStr(obj, "gameTimeText", "gameTime", "playTime", "totalTime", "timePlayed", "totalGameTime");
        if (string.IsNullOrWhiteSpace(raw)) return string.Empty;
        var trimmed = raw.Trim();
        if (double.TryParse(trimmed, NumberStyles.Float, CultureInfo.InvariantCulture, out var val) &&
            double.IsFinite(val) && val > 0)
        {
            if (!trimmed.Contains('.', StringComparison.Ordinal) && val > 10000)
                return $"{(long)val / 3600}小时";
            return $"{val:0.#}小时";
        }
        return raw;
    }

    private static long NormalizeTimestamp(long ts) => ts > 1_000_000_000_000L ? ts / 1000 : ts;

    private static (string Text, bool IsRanked) ExtractFormattedRank(
        JsonElement obj,
        string defaultUnranked,
        params string[] keys)
    {
        foreach (var k in keys)
        {
            if (!TryGetProp(obj, k, out var val)) continue;
            if (val.ValueKind == JsonValueKind.Object)
            {
                var rankName = GetStr(val, "rank_name", "rankName", "tierName", "tier", "name", "rank", "rankText")?.Trim() ?? string.Empty;
                var subTier = GetStr(val, "rank_sub_tier", "rankSubTier", "subTier", "division", "level", "sub_tier")?.Trim() ?? string.Empty;
                var formatted = FormatTierAndSubTier(rankName, subTier);
                if (formatted.IsRanked) return formatted;
                if (!string.IsNullOrEmpty(rankName)) return (defaultUnranked, false);
            }
            else if (val.ValueKind == JsonValueKind.String)
            {
                var s = val.GetString()?.Trim() ?? string.Empty;
                if (string.IsNullOrEmpty(s)) continue;
                var formatted = FormatTierAndSubTier(s, string.Empty);
                if (formatted.IsRanked) return formatted;
                return (defaultUnranked, false);
            }
        }
        return (defaultUnranked, false);
    }

    private static (string Text, bool IsRanked) FormatTierAndSubTier(string rankName, string subTier)
    {
        var trimmed = rankName.Trim();
        if (UnrankedSentinels.Contains(trimmed))
            return ("未定级", false);

        var sub = subTier.Trim();
        if (UnrankedSentinels.Contains(sub))
            sub = string.Empty;

        // Handle combined strings like "Diamond 3", "Top 500 #42", "大师 3"
        var m = Regex.Match(trimmed, @"^(.*?)\s*[#＃]?\s*(\d+)$");
        var basePart = trimmed;
        if (m.Success && !trimmed.Equals("Top 500", StringComparison.OrdinalIgnoreCase) &&
            !trimmed.Equals("Top500", StringComparison.OrdinalIgnoreCase) &&
            !trimmed.Equals("500强", StringComparison.OrdinalIgnoreCase))
        {
            basePart = m.Groups[1].Value.Trim();
            if (string.IsNullOrEmpty(sub)) sub = m.Groups[2].Value.Trim();
        }

        if (UnrankedSentinels.Contains(basePart))
            return ("未定级", false);

        var tierCn = MapTierName(basePart);
        if (string.IsNullOrEmpty(sub))
            return (tierCn, true);

        if (tierCn == "500强")
            return ($"500强 #{sub.TrimStart('#', '＃')}", true);

        return ($"{tierCn} {sub}", true);
    }

    private static string MapTierName(string rawTier) => rawTier.Trim().ToLowerInvariant() switch
    {
        "bronze" or "青铜" => "青铜",
        "silver" or "白银" => "白银",
        "gold" or "黄金" => "黄金",
        "platinum" or "plat" or "白金" or "铂金" => "白金",
        "emerald" or "翡翠" => "翡翠",
        "diamond" or "钻石" => "钻石",
        "master" or "大师" => "大师",
        "grandmaster" or "gm" or "宗师" => "宗师",
        "champion" or "英杰" => "英杰",
        "top 500" or "top500" or "top_500" or "500强" => "500强",
        _ => rawTier.Trim()
    };

    private static string ComputeRankRangeText(List<DashenMatchPlayerDto> allies, List<DashenMatchPlayerDto> enemies)
    {
        DashenMatchPlayerDto? minP = null;
        DashenMatchPlayerDto? maxP = null;
        int minScore = int.MaxValue;
        int maxScore = int.MinValue;

        foreach (var p in allies.Concat(enemies))
        {
            if (!p.IsRanked || string.IsNullOrWhiteSpace(p.RankText)) continue;
            var score = ComputeRankOrderScore(p.RankText);
            if (score <= 0) continue;
            if (score < minScore) { minScore = score; minP = p; }
            if (score > maxScore) { maxScore = score; maxP = p; }
        }

        if (minP == null || maxP == null) return string.Empty;
        return string.Equals(minP.RankText, maxP.RankText, StringComparison.Ordinal)
            ? minP.RankText
            : $"{minP.RankText} ~ {maxP.RankText}";
    }

    private static int ComputeRankOrderScore(string rankText)
    {
        if (rankText.StartsWith("500强", StringComparison.Ordinal))
        {
            var m = Regex.Match(rankText, @"#(\d+)");
            var pos = m.Success && int.TryParse(m.Groups[1].Value, out var n) ? Math.Clamp(n, 1, 500) : 500;
            return 1000 + (501 - pos);
        }

        var parts = rankText.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        var tier = parts[0] switch
        {
            "青铜" => 1,
            "白银" => 2,
            "黄金" => 3,
            "白金" => 4,
            "翡翠" => 5,
            "钻石" => 6,
            "大师" => 7,
            "宗师" => 8,
            "英杰" => 9,
            _ => 0
        };
        if (tier == 0) return 0;
        var div = parts.Length > 1 && int.TryParse(parts[1], out var d) ? Math.Clamp(d, 1, 5) : 3;
        return tier * 10 + (6 - div);
    }

    private static string FormatSearchSummary(JsonElement? searchRoot)
    {
        var codeStr = "unknown";
        var successStr = "unknown";
        var msgStr = "empty";
        var dataState = "unknown";

        if (searchRoot is { ValueKind: JsonValueKind.Object } root)
        {
            if (TryGetInt(root, out var code, "code", "status"))
                codeStr = code.ToString(CultureInfo.InvariantCulture);

            var succ = GetBool(root, "success");
            if (succ.HasValue)
                successStr = succ.Value ? "true" : "false";

            var rawMsg = GetStr(root, "msg", "message", "errmsg")?.Trim();
            if (!string.IsNullOrWhiteSpace(rawMsg))
                msgStr = rawMsg.Length > 80 ? rawMsg[..80] + "..." : rawMsg;

            if (!TryGetProp(root, "data", out var dataEl) && !TryGetProp(root, "result", out dataEl))
                dataState = "missing";
            else if (dataEl.ValueKind == JsonValueKind.Null || dataEl.ValueKind == JsonValueKind.Undefined)
                dataState = "null";
            else if (dataEl.ValueKind == JsonValueKind.Object)
            {
                using var objEnum = dataEl.EnumerateObject();
                dataState = objEnum.MoveNext() ? "missing_customerToken" : "empty_object";
            }
            else if (dataEl.ValueKind == JsonValueKind.Array)
                dataState = dataEl.GetArrayLength() == 0 ? "empty_array" : "missing_customerToken";
            else
                dataState = dataEl.ValueKind.ToString().ToLowerInvariant();
        }

        return $"code={codeStr}, success={successStr}, msg={msgStr}, data={dataState}";
    }

    private static string BuildSearchNotFoundMessage(string btag, JsonElement? searchRoot)
    {
        var displayTag = string.IsNullOrWhiteSpace(btag) ? "(当前登录账号)" : btag;
        return $"未能通过搜索接口解析玩家 \"{displayTag}\"（上游返回 {FormatSearchSummary(searchRoot)}）。请核对 BattleTag 大小写与 # 后数字；网易大神搜索库可能未收录部分账号，建议通过“查询当前登录账号 / 国服好友 / 同局玩家”入口直接查询。";
    }

    private sealed class ShareReportBundle
    {
        public string ExactName { get; set; } = string.Empty;
        public string IconUrl { get; set; } = string.Empty;
        public string Title { get; set; } = string.Empty;
        public List<JsonElement> RawMatches { get; } = new();
        public List<string> PartnerBnetIds { get; } = new();
        public bool HasContent =>
            !string.IsNullOrWhiteSpace(ExactName) ||
            !string.IsNullOrWhiteSpace(IconUrl) ||
            !string.IsNullOrWhiteSpace(Title) ||
            RawMatches.Count > 0;
    }

    private async Task<ShareReportBundle> FetchBestShareReportAsync(
        DashenCredential cred,
        string preferredMode,
        CancellationToken ct)
    {
        var bundle = new ShareReportBundle();
        var seenMatchKeys = new HashSet<string>(StringComparer.Ordinal);
        var seenPartnerIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        async Task CollectOneAsync(string mode, string roleType)
        {
            try
            {
                using var doc = await QueryShareReportAsync(cred, mode, ct, roleType);
                var payload = UnwrapPayload(doc.RootElement);
                if (payload is not { ValueKind: JsonValueKind.Object } obj) return;

                if (TryGetProp(obj, "user", out var userEl) && userEl.ValueKind == JsonValueKind.Object)
                {
                    if (string.IsNullOrWhiteSpace(bundle.ExactName))
                        bundle.ExactName = (GetStr(userEl, "name", "battleTag", "bnetTag", "nickName", "roleName") ?? string.Empty).Trim();
                    if (string.IsNullOrWhiteSpace(bundle.IconUrl))
                        bundle.IconUrl = (GetStr(userEl, "icon", "iconUrl", "avatar", "portrait", "headUrl", "avatarUrl") ?? string.Empty).Trim();
                    if (string.IsNullOrWhiteSpace(bundle.Title))
                        bundle.Title = (GetStr(userEl, "title", "titleName", "namecard", "playerTitle") ?? string.Empty).Trim();
                }

                if (TryGetProp(obj, "partners", out var partnersEl) && partnersEl.ValueKind == JsonValueKind.Object)
                {
                    foreach (var pKey in new[] { "best", "worst" })
                    {
                        if (!TryGetProp(partnersEl, pKey, out var partnerVal)) continue;
                        if (partnerVal.ValueKind == JsonValueKind.Object)
                        {
                            var bid = GetStr(partnerVal, "bnetId", "bnet_id", "battleNetId", "roleId", "uid");
                            if (!string.IsNullOrWhiteSpace(bid) && seenPartnerIds.Add(bid))
                                bundle.PartnerBnetIds.Add(bid);
                        }
                        else if (partnerVal.ValueKind == JsonValueKind.Array)
                        {
                            foreach (var pItem in partnerVal.EnumerateArray())
                            {
                                if (pItem.ValueKind != JsonValueKind.Object) continue;
                                var bid = GetStr(pItem, "bnetId", "bnet_id", "battleNetId", "roleId", "uid");
                                if (!string.IsNullOrWhiteSpace(bid) && seenPartnerIds.Add(bid))
                                    bundle.PartnerBnetIds.Add(bid);
                            }
                        }
                    }
                }

                if (TryGetArray(obj, out var matchesEl, "matches", "matchList", "list", "records"))
                {
                    foreach (var item in matchesEl.EnumerateArray())
                    {
                        if (item.ValueKind != JsonValueKind.Object) continue;
                        var matchId = (GetStr(item, "matchId", "id", "gameId", "recordId") ?? string.Empty).Trim();
                        var dedupKey = !string.IsNullOrWhiteSpace(matchId)
                            ? $"id:{matchId}"
                            : $"fb:{GetLong(item, "beginTs", "startTime")}|{GetStr(item, "mapGuid", "mapId")}|{GetStr(item, "heroGuid", "heroId")}|{GetStr(item, "gameMode")}|{GetStr(item, "matchRet")}";
                        if (seenMatchKeys.Add(dedupKey))
                            bundle.RawMatches.Add(item.Clone());
                    }
                }
            }
            catch (DashenApiException ex) when (ex.StatusCode is not (401 or 403 or 429))
            {
                // Non-fatal share report fetch failure
            }
        }

        await CollectOneAsync(preferredMode, "preset");
        await CollectOneAsync(preferredMode, "open");

        if (bundle.RawMatches.Count == 0)
        {
            var altMode = string.Equals(preferredMode, "sport", StringComparison.OrdinalIgnoreCase) ? "leisure" : "sport";
            await CollectOneAsync(altMode, "preset");
            await CollectOneAsync(altMode, "open");
        }

        return bundle;
    }

    private async Task<string> TryDiscoverSelfTokenFromFriendsAsync(
        DashenCredential cred,
        string btag,
        string exactName,
        string mode,
        string season,
        ShareReportBundle shareBundle,
        DashenFriendsResponse friendsResp,
        CancellationToken ct)
    {
        if (friendsResp.Friends.Count == 0) return string.Empty;

        var partnerOrder = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < shareBundle.PartnerBnetIds.Count; i++)
            partnerOrder.TryAdd(shareBundle.PartnerBnetIds[i], i);

        var candidates = friendsResp.Friends
            .Where(f => !string.IsNullOrWhiteSpace(f.CustomerToken))
            .OrderBy(f => !string.IsNullOrWhiteSpace(f.BnetId) && partnerOrder.TryGetValue(f.BnetId, out var idx) ? idx : int.MaxValue)
            .ThenByDescending(f => f.MatchCount)
            .Take(2)
            .ToList();

        if (candidates.Count == 0) return string.Empty;

        string? MatchSelfInDetail(DashenMatchDetailResponse detail)
        {
            var selfTag = !string.IsNullOrWhiteSpace(cred.SavedBattleTag) ? cred.SavedBattleTag.Trim() : btag;
            foreach (var p in detail.Allies.Concat(detail.Enemies))
            {
                if (string.IsNullOrWhiteSpace(p.CustomerToken)) continue;
                var idMatch = !string.IsNullOrWhiteSpace(cred.RoleId) &&
                              string.Equals(p.BnetId, cred.RoleId, StringComparison.OrdinalIgnoreCase);
                var nameMatch = (!string.IsNullOrWhiteSpace(exactName) && string.Equals(p.BattleTag, exactName, StringComparison.OrdinalIgnoreCase)) ||
                                (!string.IsNullOrWhiteSpace(selfTag) && string.Equals(p.BattleTag, selfTag, StringComparison.OrdinalIgnoreCase));
                if (idMatch || nameMatch)
                    return p.CustomerToken.Trim();
            }
            return null;
        }

        var extraCalls = 0;
        var shareMatchIds = shareBundle.RawMatches
            .Select(m => (GetStr(m, "matchId", "id", "gameId", "recordId") ?? string.Empty).Trim())
            .Where(id => !string.IsNullOrWhiteSpace(id))
            .Distinct(StringComparer.Ordinal)
            .Take(2)
            .ToList();

        // Stage 1: up to 2 queryMatchInfo calls on share/getReport matchIds using friend token
        for (var i = 0; i < shareMatchIds.Count && extraCalls < 2; i++)
        {
            var friendTok = candidates[Math.Min(i, candidates.Count - 1)].CustomerToken;
            extraCalls++;
            try
            {
                var detail = await QueryMatchDetailAsync(cred, friendTok, shareMatchIds[i], mode, ct);
                var found = MatchSelfInDetail(detail);
                if (!string.IsNullOrWhiteSpace(found))
                    return found;
            }
            catch (DashenApiException ex) when (ex.StatusCode is not (401 or 403 or 429))
            {
                // Try next match/stage
            }
        }

        // Stage 2: up to 2 calls max (queryMatchList on top 1 friend, then queryMatchInfo on overlapping/recent match)
        if (extraCalls < 4)
        {
            var topFriend = candidates[0];
            try
            {
                extraCalls++;
                using var listDoc = await QueryMatchListAsync(cred, topFriend.CustomerToken, mode, 1, season, ct);
                var listPayload = UnwrapPayload(listDoc.RootElement);
                var friendMatchIds = new List<string>();
                if (listPayload.HasValue)
                {
                    JsonElement arr = default;
                    var hasArr = listPayload.Value.ValueKind == JsonValueKind.Array
                        ? (arr = listPayload.Value).ValueKind == JsonValueKind.Array
                        : listPayload.Value.ValueKind == JsonValueKind.Object &&
                          TryGetArray(listPayload.Value, out arr, "matchList", "matches", "list", "records", "items", "games");
                    if (hasArr)
                    {
                        foreach (var item in arr.EnumerateArray())
                        {
                            if (item.ValueKind != JsonValueKind.Object) continue;
                            var mid = (GetStr(item, "matchId", "id", "gameId", "recordId") ?? string.Empty).Trim();
                            if (!string.IsNullOrWhiteSpace(mid)) friendMatchIds.Add(mid);
                        }
                    }
                }

                var shareSet = new HashSet<string>(shareMatchIds, StringComparer.Ordinal);
                var targetMatchId = friendMatchIds.FirstOrDefault(id => shareSet.Contains(id))
                                    ?? friendMatchIds.FirstOrDefault();

                if (!string.IsNullOrWhiteSpace(targetMatchId) && extraCalls < 4)
                {
                    extraCalls++;
                    var detail = await QueryMatchDetailAsync(cred, topFriend.CustomerToken, targetMatchId, mode, ct);
                    var found = MatchSelfInDetail(detail);
                    if (!string.IsNullOrWhiteSpace(found))
                        return found;
                }
            }
            catch (DashenApiException ex) when (ex.StatusCode is not (401 or 403 or 429))
            {
                // Ignore non-fatal discovery failure
            }
        }

        return string.Empty;
    }

    private static DashenPlayerOverview BuildDegradedShareReportOverview(
        DashenCredential cred,
        string btag,
        string exactName,
        string mode,
        string season,
        ShareReportBundle shareBundle,
        JsonElement? lastSearchRoot)
    {
        var searchNote = lastSearchRoot.HasValue ? $" (搜索返回: {FormatSearchSummary(lastSearchRoot)})" : string.Empty;
        var overview = new DashenPlayerOverview
        {
            BattleTag = !string.IsNullOrWhiteSpace(exactName) ? exactName : btag,
            BnetId = cred.RoleId,
            IconUrl = shareBundle.IconUrl,
            Title = shareBundle.Title,
            GameMode = mode,
            Season = season,
            HasMore = false,
            Notice = $"网易大神搜索接口未返回该账号的公开查询令牌，当前已自动切换为账号直属近 7 天战报（不含完整赛季段位）；也可通过下方国服好友或同局玩家继续查看。{searchNote}"
        };

        var seenIds = new HashSet<string>(StringComparer.Ordinal);
        ParseMatchElementsInto(shareBundle.RawMatches, overview, seenIds);
        SortMatchesDesc(overview.Matches);
        overview.HasMore = false;
        return overview;
    }

    private List<DashenFriendDto> ParseFriendsFromPayload(JsonElement root, string selfRoleId, string season = "")
    {
        var result = new List<DashenFriendDto>();
        var payload = UnwrapPayload(root);
        if (payload is not { ValueKind: JsonValueKind.Object } obj) return result;

        var tokenMap = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (TryGetProp(obj, "customerTokenMap", out var mapEl) && mapEl.ValueKind == JsonValueKind.Object)
        {
            foreach (var kv in mapEl.EnumerateObject())
            {
                var tok = kv.Value.ValueKind == JsonValueKind.String ? kv.Value.GetString()?.Trim() : kv.Value.ToString().Trim();
                if (!string.IsNullOrWhiteSpace(kv.Name) && !string.IsNullOrWhiteSpace(tok))
                {
                    tokenMap[kv.Name] = tok;
                    if (!string.IsNullOrWhiteSpace(selfRoleId) &&
                        string.Equals(kv.Name, selfRoleId, StringComparison.OrdinalIgnoreCase))
                    {
                        _selfCustomerTokenCache[selfRoleId] = tok;
                    }
                }
            }
        }

        if (!TryGetArray(obj, out var listEl, "friendList", "billboardList", "list", "friends"))
            return result;

        foreach (var item in listEl.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Object) continue;
            var battleTag = GetStr(item, "bnetAccountName", "battleTag", "bnetTag", "name", "nickName") ?? string.Empty;
            var bnetId = GetStr(item, "bnetId", "bnet_id", "battleNetId", "roleId", "uid") ?? string.Empty;
            var customerToken = GetStr(item, "customerToken", "customer_token", "token") ?? string.Empty;

            if (string.IsNullOrWhiteSpace(customerToken) && !string.IsNullOrWhiteSpace(bnetId) &&
                tokenMap.TryGetValue(bnetId, out var tokById))
            {
                customerToken = tokById;
            }
            if (string.IsNullOrWhiteSpace(customerToken) && !string.IsNullOrWhiteSpace(battleTag) &&
                tokenMap.TryGetValue(battleTag, out var tokByTag))
            {
                customerToken = tokByTag;
            }

            if (!string.IsNullOrWhiteSpace(selfRoleId) &&
                !string.IsNullOrWhiteSpace(customerToken) &&
                string.Equals(bnetId, selfRoleId, StringComparison.OrdinalIgnoreCase))
            {
                _selfCustomerTokenCache[selfRoleId] = customerToken;
            }

            var matchCnt = GetInt(item, "matchCnt", "matchCount", "games", "gameCount", "totalGames");
            var winCnt = GetInt(item, "winMatchCnt", "winCount", "wins", "winNum");
            TryGetRateDouble(item, new[] { "winRatio", "winRate", "rate" }, out var rawRate, out var hadPercent);
            var rate = NormalizePercentRate(rawRate, winCnt, matchCnt, hadPercent);

            var playTimeSec = GetInt(item, "playTimeSec");
            if (playTimeSec <= 0)
            {
                var rawTime = GetDouble(item, "matchTime", "playTime", "gameTime", "totalTime");
                if (rawTime > 0)
                    playTimeSec = (int)Math.Round(rawTime * 60.0);
            }

            var (rankText, isRanked) = ExtractFormattedRank(
                item, string.Empty, "rankInfo", "lastRankInfo", "maxRankInfo");

            if (isRanked && !string.IsNullOrWhiteSpace(rankText))
            {
                var roleRaw = GetStr(item, "roleType", "roleName", "role", "position", "roleGuid");
                if (string.IsNullOrWhiteSpace(roleRaw) && TryGetProp(item, "rankInfo", out var fRi) && fRi.ValueKind == JsonValueKind.Object)
                    roleRaw = GetStr(fRi, "roleType", "role", "position", "roleGuid");
                var (fRoleKey, _, _) = ResolveRoleInfo(roleRaw);
                var isKnownRole = fRoleKey is "tank" or "damage" or "support" or "open";
                SaveFriendRankToCache(customerToken, bnetId, isKnownRole ? fRoleKey : "open", rankText, season, allowOverwriteExisting: isKnownRole);
            }

            result.Add(new DashenFriendDto
            {
                BattleTag = battleTag,
                BnetId = bnetId,
                CustomerToken = customerToken,
                IconUrl = GetStr(item, "icon", "iconUrl", "avatar", "portrait", "headUrl", "avatarUrl") ?? string.Empty,
                Title = GetStr(item, "title", "titleName", "namecard", "playerTitle") ?? string.Empty,
                RankText = rankText,
                IsRanked = isRanked,
                MatchCount = matchCnt,
                WinCount = winCnt,
                WinRate = rate,
                PlayTimeSec = playTimeSec,
                MaxWinningStreak = GetInt(item, "maxWinningStreak", "maxWinStreak", "winStreak")
            });
        }

        return result;
    }

    public static List<DashenFriendAwardDto> ParseFriendAwards(JsonElement root)
    {
        var awards = new List<DashenFriendAwardDto>();
        var payload = UnwrapPayload(root);
        if (payload is not { ValueKind: JsonValueKind.Object } obj) return awards;

        var tokenMap = BuildCustomerTokenMap(obj);
        var friendLookup = new Dictionary<string, (string BattleTag, string IconUrl, string CustomerToken)>(StringComparer.OrdinalIgnoreCase);
        if (TryGetArray(obj, out var listEl, "friendList", "billboardList", "list", "friends"))
        {
            foreach (var item in listEl.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                var bid = GetStr(item, "bnetId", "bnet_id", "battleNetId", "roleId", "uid") ?? string.Empty;
                if (string.IsNullOrWhiteSpace(bid)) continue;
                var tag = GetStr(item, "bnetAccountName", "battleTag", "bnetTag", "name", "nickName") ?? string.Empty;
                var icon = GetStr(item, "icon", "iconUrl", "avatar", "portrait", "headUrl", "avatarUrl") ?? string.Empty;
                var tok = GetStr(item, "customerToken", "customer_token", "token") ?? string.Empty;
                if (string.IsNullOrWhiteSpace(tok) && tokenMap.TryGetValue(bid, out var mappedTok))
                    tok = mappedTok;
                friendLookup.TryAdd(bid, (tag, icon, tok));
            }
        }

        var defs = new (string JsonKey, string AwardKey, string AwardTitle)[]
        {
            ("matchTimeFriend", "matchTime", "肝帝之王"),
            ("winRatioFriend", "winRatio", "胜率之星"),
            ("maxWinningStreakFriend", "maxWinningStreak", "连胜达人"),
            ("rankLevelFriend", "rankLevel", "段位天花板")
        };

        foreach (var (jsonKey, awardKey, awardTitle) in defs)
        {
            if (!TryGetProp(obj, jsonKey, out var el) || el.ValueKind != JsonValueKind.Object)
                continue;

            var battleTag = GetStr(el, "bnetAccountName", "battleTag", "bnetTag", "name", "nickName") ?? string.Empty;
            var bnetId = GetStr(el, "bnetId", "bnet_id", "battleNetId", "roleId", "uid") ?? string.Empty;
            var customerToken = GetStr(el, "customerToken", "customer_token", "token") ?? string.Empty;
            var iconUrl = GetStr(el, "icon", "iconUrl", "avatar", "portrait", "headUrl", "avatarUrl") ?? string.Empty;

            if (!string.IsNullOrWhiteSpace(bnetId) && friendLookup.TryGetValue(bnetId, out var fl))
            {
                if (string.IsNullOrWhiteSpace(battleTag)) battleTag = fl.BattleTag;
                if (string.IsNullOrWhiteSpace(iconUrl)) iconUrl = fl.IconUrl;
                if (string.IsNullOrWhiteSpace(customerToken)) customerToken = fl.CustomerToken;
            }
            if (string.IsNullOrWhiteSpace(customerToken) && !string.IsNullOrWhiteSpace(bnetId) &&
                tokenMap.TryGetValue(bnetId, out var tokById))
            {
                customerToken = tokById;
            }
            if (string.IsNullOrWhiteSpace(customerToken) && !string.IsNullOrWhiteSpace(battleTag) &&
                tokenMap.TryGetValue(battleTag, out var tokByTag))
            {
                customerToken = tokByTag;
            }

            if (string.IsNullOrWhiteSpace(battleTag) && string.IsNullOrWhiteSpace(bnetId))
                continue;

            var valueText = FormatFriendAwardValue(awardKey, el);
            awards.Add(new DashenFriendAwardDto
            {
                AwardKey = awardKey,
                AwardTitle = awardTitle,
                BattleTag = battleTag,
                BnetId = bnetId,
                CustomerToken = customerToken,
                IconUrl = iconUrl,
                ValueText = valueText
            });
        }

        return awards;
    }

    private static string FormatFriendAwardValue(string awardKey, JsonElement el)
    {
        switch (awardKey)
        {
            case "matchTime":
            {
                var sec = GetInt(el, "playTimeSec");
                if (sec <= 0)
                {
                    var rawTime = GetDouble(el, "matchTime", "playTime", "gameTime", "totalTime");
                    if (rawTime > 0)
                        sec = (int)Math.Round(rawTime * 60.0);
                }
                if (sec >= 3600) return $"{sec / 3600.0:0.#} 小时";
                if (sec > 0) return $"{Math.Max(1, (int)Math.Round(sec / 60.0))} 分钟";
                return GetStr(el, "valueText", "value") ?? string.Empty;
            }
            case "winRatio":
            {
                TryGetRateDouble(el, new[] { "winRatio", "winRate", "rate" }, out var rawRate, out var hadPercent);
                var rate = NormalizePercentRate(
                    rawRate,
                    GetInt(el, "winMatchCnt", "winCount", "wins", "winNum"),
                    GetInt(el, "matchCnt", "matchCount", "games", "gameCount"),
                    hadPercent);
                return rate > 0 ? $"{rate:0.#}%" : (GetStr(el, "valueText", "value") ?? string.Empty);
            }
            case "maxWinningStreak":
            {
                var streak = GetInt(el, "maxWinningStreak", "maxWinStreak", "winStreak", "streak");
                return streak > 0 ? $"{streak} 连胜" : (GetStr(el, "valueText", "value") ?? string.Empty);
            }
            case "rankLevel":
            {
                var (rankText, isRanked) = ExtractFormattedRank(
                    el, string.Empty, "rankInfo", "lastRankInfo", "maxRankInfo", "rankLevel", "rank");
                if (isRanked && !string.IsNullOrWhiteSpace(rankText)) return rankText;
                var rawRank = GetStr(el, "rankName", "rankText", "rankLevel", "rank", "title", "valueText");
                if (!string.IsNullOrWhiteSpace(rawRank))
                {
                    var formatted = FormatTierAndSubTier(rawRank, string.Empty);
                    return formatted.IsRanked ? formatted.Text : rawRank.Trim();
                }
                return string.Empty;
            }
            default:
                return GetStr(el, "valueText", "value") ?? string.Empty;
        }
    }

    public static DashenShareReportResponse ParseShareReport(
        JsonElement root,
        string mode,
        string roleType,
        string timeType)
    {
        var resp = new DashenShareReportResponse
        {
            GameMode = NormalizeGameMode(mode),
            RoleType = string.Equals(roleType?.Trim(), "open", StringComparison.OrdinalIgnoreCase) ? "open" : "preset",
            TimeType = string.Equals(timeType?.Trim(), "today", StringComparison.OrdinalIgnoreCase) ? "today" : "sevenDays"
        };

        var payload = UnwrapPayload(root);
        if (payload is not { ValueKind: JsonValueKind.Object } obj)
        {
            resp.Notice = "当前时间范围内暂无战报数据。";
            return resp;
        }

        var tokenMap = BuildCustomerTokenMap(obj);

        if (TryGetProp(obj, "user", out var userEl) && userEl.ValueKind == JsonValueKind.Object)
        {
            resp.BattleTag = (GetStr(userEl, "name", "battleTag", "bnetTag", "nickName", "roleName") ?? string.Empty).Trim();
            resp.IconUrl = (GetStr(userEl, "icon", "iconUrl", "avatar", "portrait", "headUrl", "avatarUrl") ?? string.Empty).Trim();
        }
        if (string.IsNullOrWhiteSpace(resp.BattleTag))
            resp.BattleTag = (GetStr(obj, "battleTag", "bnetTag", "name", "userName") ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(resp.IconUrl))
            resp.IconUrl = (GetStr(obj, "iconUrl", "icon", "avatar", "headUrl") ?? string.Empty).Trim();

        if (TryGetProp(obj, "dateRange", out var drEl) && drEl.ValueKind == JsonValueKind.Object)
        {
            var start = FormatDateRangeEndpoint(drEl, "startDate", "beginDate", "start", "begin");
            var end = FormatDateRangeEndpoint(drEl, "endDate", "end", "finish");
            if (!string.IsNullOrWhiteSpace(start) || !string.IsNullOrWhiteSpace(end))
                resp.DateRange = $"{start} ~ {end}".Trim(' ', '~');
        }
        if (string.IsNullOrWhiteSpace(resp.DateRange))
            resp.DateRange = (GetStr(obj, "dateRange", "dateText", "timeRange", "period") ?? string.Empty).Trim();

        var ovSrc = TryGetProp(obj, "overview", out var ovEl) && ovEl.ValueKind == JsonValueKind.Object
            ? ovEl
            : TryGetProp(obj, "summary", out var sumEl) && sumEl.ValueKind == JsonValueKind.Object
                ? sumEl
                : obj;

        resp.TotalGames = GetInt(ovSrc, "totalGames", "matchSum", "matchCnt", "matchCount", "games", "total", "playCount");
        var gameTimeMs = GetDouble(ovSrc, "gameTimeMs");
        if (gameTimeMs <= 0) gameTimeMs = GetDouble(obj, "gameTimeMs");
        if (gameTimeMs > 0)
            resp.GameTimeSec = (int)Math.Round(gameTimeMs / 1000.0);
        else
            resp.GameTimeSec = GetInt(ovSrc, "gameTimeSec", "gameTimeSeconds");
        if (resp.GameTimeSec <= 0)
            resp.GameTimeSec = GetInt(obj, "gameTimeSec", "gameTimeSeconds");
        resp.Wins = GetInt(ovSrc, "wins", "winSum", "winCnt", "winMatchCnt", "winCount", "win");
        resp.Losses = GetInt(ovSrc, "losses", "loseSum", "loseCnt", "lossCount", "loseCount", "lose");
        if (resp.TotalGames == 0 && resp.Wins + resp.Losses > 0)
            resp.TotalGames = resp.Wins + resp.Losses;
        TryGetRateDouble(ovSrc, new[] { "winRate", "winRatio", "winningRate", "rate" }, out var ovRawRate, out var ovHadPercent);
        resp.WinRate = NormalizePercentRate(
            ovRawRate,
            resp.Wins,
            resp.TotalGames,
            ovHadPercent);
        resp.AveKills = Math.Round(GetDouble(ovSrc, "aveKill", "aveKills", "avgKill", "avgKills", "killAve"), 1);
        resp.AveDeaths = Math.Round(GetDouble(ovSrc, "aveDeath", "aveDeaths", "avgDeath", "avgDeaths", "deathAve"), 1);
        resp.AveAssists = Math.Round(GetDouble(ovSrc, "aveAssist", "aveAssists", "avgAssist", "avgAssists", "assistAve"), 1);
        resp.AveDamage = Math.Round(GetDouble(ovSrc, "aveDamage", "aveHeroDamage", "avgDamage", "avgHeroDamage", "damageAve"), 1);
        resp.AveHealing = Math.Round(GetDouble(ovSrc, "aveCure", "aveHealing", "aveHeal", "avgCure", "avgHealing", "cureAve"), 1);
        resp.AveResistDamage = Math.Round(GetDouble(ovSrc, "aveResistDamage", "aveBlockDamage", "avgResistDamage", "resistDamageAve"), 1);

        if (TryGetArray(obj, out var dailyArr, "daily", "dailyList", "dayList", "days", "dailyStats"))
        {
            foreach (var item in dailyArr.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                var wins = GetInt(item, "wins", "winSum", "winCnt", "winCount", "win");
                var losses = GetInt(item, "losses", "loseSum", "loseCnt", "lossCount", "loseCount", "lose");
                var draws = GetInt(item, "draws", "drawSum", "drawCnt", "drawCount", "draw", "ties");
                var total = GetInt(item, "total", "totalGames", "matchSum", "matchCnt", "matchCount", "games");
                if (total == 0 && wins + losses + draws > 0) total = wins + losses + draws;
                TryGetRateDouble(item, new[] { "winRate", "winRatio", "rate" }, out var dRawRate, out var dHadPercent);
                resp.Daily.Add(new DashenShareDailyDto
                {
                    Date = GetStr(item, "date", "day", "dateStr", "statDate", "label") ?? string.Empty,
                    Wins = wins,
                    Losses = losses,
                    Draws = draws,
                    Total = total,
                    WinRate = NormalizePercentRate(dRawRate, wins, total, dHadPercent)
                });
            }
        }

        if (TryGetArray(obj, out var heroArr, "heroTop3", "topHeroes", "heroList", "heroTop", "heroes"))
        {
            foreach (var item in heroArr.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                var (_, heroName, roleName) = ResolveCatalogHero(item);
                var games = GetInt(item, "games", "matchSum", "matchCnt", "matchCount", "total", "playCount");
                var wins = GetInt(item, "wins", "winSum", "winCnt", "winCount", "win");
                TryGetRateDouble(item, new[] { "winRate", "winRatio", "rate" }, out var hRawRate, out var hHadPercent);
                resp.HeroTop3.Add(new DashenShareHeroTopDto
                {
                    HeroName = heroName,
                    HeroIcon = GetStr(item, "heroIcon", "icon", "iconUrl", "avatar", "headUrl") ?? string.Empty,
                    RoleName = roleName,
                    Games = games,
                    Wins = wins,
                    PlayTimeSec = GetInt(item, "gameTimeSeconds", "gameTimeSec", "playTimeSec", "gameTime"),
                    WinRate = NormalizePercentRate(hRawRate, wins, games, hHadPercent),
                    AveKills = Math.Round(GetDouble(item, "aveKill", "aveKills", "avgKill", "avgKills"), 1),
                    AveDeaths = Math.Round(GetDouble(item, "aveDeath", "aveDeaths", "avgDeath", "avgDeaths"), 1),
                    AveDamage = Math.Round(GetDouble(item, "aveDamage", "aveHeroDamage", "avgDamage", "avgHeroDamage"), 1),
                    AveHealing = Math.Round(GetDouble(item, "aveCure", "aveHealing", "aveHeal", "avgCure", "avgHealing"), 1)
                });
            }
        }

        if (TryGetProp(obj, "partners", out var partnersEl) && partnersEl.ValueKind == JsonValueKind.Object)
        {
            if (TryGetProp(partnersEl, "best", out var bestVal) || TryGetProp(partnersEl, "bestPartners", out bestVal))
                ParseSharePartnersInto(bestVal, tokenMap, resp.BestPartners);
            if (TryGetProp(partnersEl, "worst", out var worstVal) || TryGetProp(partnersEl, "worstPartners", out worstVal))
                ParseSharePartnersInto(worstVal, tokenMap, resp.WorstPartners);
        }
        if (resp.BestPartners.Count == 0 && TryGetProp(obj, "bestPartners", out var topBest))
            ParseSharePartnersInto(topBest, tokenMap, resp.BestPartners);
        if (resp.WorstPartners.Count == 0 && TryGetProp(obj, "worstPartners", out var topWorst))
            ParseSharePartnersInto(topWorst, tokenMap, resp.WorstPartners);

        if (TryGetArray(obj, out var tsArr, "teamSize", "teamSizeList", "teamSizes", "groupList"))
        {
            foreach (var item in tsArr.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                var size = GetInt(item, "size", "teamSize", "playerCount", "num", "count");
                var label = GetStr(item, "sizeLabel", "label", "name", "title");
                if (string.IsNullOrWhiteSpace(label) && size > 0)
                    label = size == 1 ? "单排" : $"{size}排";
                var games = GetInt(item, "games", "matchSum", "matchCnt", "matchCount", "total");
                var wins = GetInt(item, "wins", "winSum", "winCnt", "winCount", "win");
                TryGetRateDouble(item, new[] { "winRate", "winRatio", "rate" }, out var tsRawRate, out var tsHadPercent);
                resp.TeamSizes.Add(new DashenShareTeamSizeDto
                {
                    SizeLabel = label ?? string.Empty,
                    Size = size,
                    Games = games,
                    Wins = wins,
                    WinRate = NormalizePercentRate(tsRawRate, wins, games, tsHadPercent)
                });
            }
        }

        if (TryGetArray(obj, out var rdArr, "ratingDist", "ratingDistList", "ratingList", "evaluateDist", "evaluateList"))
        {
            foreach (var item in rdArr.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                var count = GetInt(item, "count", "num", "cnt", "value", "total");
                TryGetRateDouble(item, new[] { "rate", "ratio", "percent", "percentage" }, out var rdRawRate, out var rdHadPercent);
                resp.RatingDist.Add(new DashenShareRatingDistDto
                {
                    Label = GetStr(item, "label", "name", "rating", "title", "level", "type") ?? string.Empty,
                    Count = count,
                    Rate = NormalizePercentRate(rdRawRate, count, resp.TotalGames, rdHadPercent)
                });
            }
        }
        else if (TryGetProp(obj, "ratingDist", out var rdObj) && rdObj.ValueKind == JsonValueKind.Object)
        {
            foreach (var prop in rdObj.EnumerateObject())
            {
                var count = prop.Value.ValueKind == JsonValueKind.Number && prop.Value.TryGetInt32(out var n)
                    ? n
                    : (prop.Value.ValueKind == JsonValueKind.String && int.TryParse(prop.Value.GetString(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed) ? parsed : 0);
                resp.RatingDist.Add(new DashenShareRatingDistDto
                {
                    Label = prop.Name,
                    Count = count,
                    Rate = NormalizePercentRate(0, count, resp.TotalGames)
                });
            }
        }

        if (resp.TotalGames == 0 && resp.Daily.Count == 0 && resp.HeroTop3.Count == 0 &&
            resp.BestPartners.Count == 0 && resp.WorstPartners.Count == 0 &&
            resp.TeamSizes.Count == 0 && resp.RatingDist.Count == 0)
        {
            resp.Notice = "当前时间范围内暂无战报数据。";
        }

        return resp;
    }

    private static void ParseSharePartnersInto(
        JsonElement val,
        Dictionary<string, string> tokenMap,
        List<DashenSharePartnerDto> target)
    {
        void AddOne(JsonElement item)
        {
            if (item.ValueKind != JsonValueKind.Object) return;
            var battleTag = GetStr(item, "battleTag", "bnetAccountName", "bnetTag", "name", "nickName") ?? string.Empty;
            var bnetId = GetStr(item, "bnetId", "bnet_id", "battleNetId", "roleId", "uid") ?? string.Empty;
            var customerToken = GetStr(item, "customerToken", "customer_token", "token") ?? string.Empty;
            if (string.IsNullOrWhiteSpace(customerToken) && !string.IsNullOrWhiteSpace(bnetId) &&
                tokenMap.TryGetValue(bnetId, out var tokById))
                customerToken = tokById;
            if (string.IsNullOrWhiteSpace(customerToken) && !string.IsNullOrWhiteSpace(battleTag) &&
                tokenMap.TryGetValue(battleTag, out var tokByTag))
                customerToken = tokByTag;

            var games = GetInt(item, "games", "matchSum", "matchCnt", "matchCount", "total");
            var wins = GetInt(item, "wins", "winSum", "winCnt", "winCount", "win");
            var hasLosses = TryGetInt(item, out var losses, "losses", "loseSum", "loseCnt", "lossCount", "loseCount", "lose");
            if (games == 0 && wins + losses > 0) games = wins + losses;

            TryGetRateDouble(item, new[] { "winRate", "winRatio", "rate" }, out var pRawRate, out var pHadPercent);
            var normalizedRate = NormalizePercentRate(pRawRate, wins, games, pHadPercent);
            if (wins == 0 && losses == 0 && games > 0 && normalizedRate > 0)
            {
                wins = (int)Math.Round(games * normalizedRate / 100.0, MidpointRounding.AwayFromZero);
                losses = Math.Max(0, games - wins);
            }
            else if (!hasLosses && games > 0 && wins >= 0 && wins <= games)
            {
                losses = games - wins;
            }

            target.Add(new DashenSharePartnerDto
            {
                BattleTag = battleTag,
                BnetId = bnetId,
                CustomerToken = customerToken,
                IconUrl = GetStr(item, "iconUrl", "icon", "avatar", "portrait", "headUrl", "avatarUrl") ?? string.Empty,
                Games = games,
                Wins = wins,
                Losses = losses,
                WinRate = normalizedRate
            });
        }

        if (val.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in val.EnumerateArray())
                AddOne(item);
        }
        else if (val.ValueKind == JsonValueKind.Object)
        {
            AddOne(val);
        }
    }

    public static DashenHeroBillboardResponse ParseHeroBillboard(JsonElement root, string customerToken)
    {
        var resp = new DashenHeroBillboardResponse
        {
            CustomerToken = (customerToken ?? string.Empty).Trim()
        };

        var payload = UnwrapPayload(root);
        if (payload == null)
        {
            resp.Notice = "暂无英雄榜上榜数据。";
            return resp;
        }

        JsonElement listEl = default;
        var hasList = false;
        if (payload.Value.ValueKind == JsonValueKind.Array)
        {
            listEl = payload.Value;
            hasList = true;
        }
        else if (payload.Value.ValueKind == JsonValueKind.Object)
        {
            hasList = TryGetArray(payload.Value, out listEl, "list", "billboardList", "heroList", "items", "records", "rankList", "heroBillboard");
        }

        if (hasList)
        {
            foreach (var item in listEl.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                var (heroGuid, heroName, roleName) = ResolveCatalogHero(item);
                var games = GetInt(item, "games", "matchSum", "matchCnt", "matchCount", "totalGames");
                var wins = GetInt(item, "wins", "winSum", "winCnt", "winCount", "win");
                var updatedText = GetStr(item, "updatedAtText", "updateTime", "updatedAt", "updateDate", "refreshTime") ?? string.Empty;
                if (long.TryParse(updatedText, NumberStyles.Integer, CultureInfo.InvariantCulture, out var rawTs) && rawTs > 1_000_000_000L)
                {
                    var ts = NormalizeTimestamp(rawTs);
                    if (ts >= 0 && ts <= 253402300799L)
                    {
                        updatedText = DateTimeOffset.FromUnixTimeSeconds(ts)
                            .ToLocalTime()
                            .ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture);
                    }
                }

                TryGetRateDouble(item, new[] { "winRate", "winRatio", "rate" }, out var hbRawRate, out var hbHadPercent);
                resp.Items.Add(new DashenHeroBillboardItemDto
                {
                    HeroGuid = heroGuid,
                    HeroName = heroName,
                    HeroIcon = GetStr(item, "heroIcon", "icon", "iconUrl", "headUrl", "avatar") ?? string.Empty,
                    RoleName = roleName,
                    RankNum = GetInt(item, "rankNum", "rank", "ranking", "rankNo", "pos"),
                    Score = GetInt(item, "score", "heroScore", "power", "rankScore", "points"),
                    RankTitle = GetStr(item, "rankTitle", "title", "badgeName", "titleName", "label") ?? string.Empty,
                    AreaName = GetStr(item, "areaName", "province", "cityName", "regionName", "area") ?? string.Empty,
                    WinRate = NormalizePercentRate(hbRawRate, wins, games, hbHadPercent),
                    Games = games,
                    UpdatedAtText = updatedText
                });
            }
        }

        if (resp.Items.Count == 0)
            resp.Notice = "该玩家暂无英雄榜上榜记录。";

        return resp;
    }

    public static DashenProvinceRankResponse ParseProvinceRank(JsonElement root, string province, string roleType)
    {
        var resp = new DashenProvinceRankResponse
        {
            Province = string.IsNullOrWhiteSpace(province) ? "全国" : province.Trim(),
            RoleType = string.Equals(roleType?.Trim(), "open", StringComparison.OrdinalIgnoreCase) ? "open" : "preset"
        };

        var payload = UnwrapPayload(root);
        if (payload == null)
        {
            resp.Notice = "暂无省榜排行数据。";
            return resp;
        }

        if (payload.Value.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in payload.Value.EnumerateArray())
            {
                if (item.ValueKind == JsonValueKind.Object)
                    resp.Entries.Add(ParseProvinceRankEntry(item));
            }
        }
        else if (payload.Value.ValueKind == JsonValueKind.Object)
        {
            var obj = payload.Value;
            foreach (var selfKey in new[] { "selfEntry", "self", "myRank", "selfRank", "userRank", "myInfo" })
            {
                if (TryGetProp(obj, selfKey, out var selfEl) && selfEl.ValueKind == JsonValueKind.Object)
                {
                    resp.SelfEntry = ParseProvinceRankEntry(selfEl);
                    break;
                }
            }

            if (TryGetArray(obj, out var arr, "entries", "rankList", "list", "billboardList", "provinceRankList", "items", "records"))
            {
                foreach (var item in arr.EnumerateArray())
                {
                    if (item.ValueKind == JsonValueKind.Object)
                        resp.Entries.Add(ParseProvinceRankEntry(item));
                }
            }
        }

        if (resp.Entries.Count == 0 && resp.SelfEntry == null)
            resp.Notice = "当前筛选条件下暂无省榜排行数据。";

        return resp;
    }

    private static DashenProvinceRankEntryDto ParseProvinceRankEntry(JsonElement item)
    {
        var (_, heroName, _) = ResolveCatalogHero(item);
        var games = GetInt(item, "games", "matchSum", "matchCnt", "matchCount", "totalGames");
        var wins = GetInt(item, "wins", "winSum", "winCnt", "winCount", "win");
        var (rankText, isRanked) = ExtractFormattedRank(
            item, string.Empty, "rankInfo", "lastRankInfo", "maxRankInfo", "rankText", "rankName");
        if (!isRanked || string.IsNullOrWhiteSpace(rankText))
            rankText = GetStr(item, "rankTitle", "title", "tierText", "rankText") ?? string.Empty;

        TryGetRateDouble(item, new[] { "winRate", "winRatio", "rate" }, out var prRawRate, out var prHadPercent);
        return new DashenProvinceRankEntryDto
        {
            RankNum = GetInt(item, "rankNum", "rank", "ranking", "rankNo", "pos"),
            BattleTag = GetStr(item, "battleTag", "bnetAccountName", "bnetTag", "name", "nickName", "userName") ?? string.Empty,
            BnetId = GetStr(item, "bnetId", "bnet_id", "battleNetId", "roleId", "uid") ?? string.Empty,
            CustomerToken = GetStr(item, "customerToken", "customer_token", "token") ?? string.Empty,
            IconUrl = GetStr(item, "iconUrl", "icon", "avatar", "portrait", "headUrl", "avatarUrl") ?? string.Empty,
            HeroName = heroName,
            HeroIcon = GetStr(item, "heroIcon", "heroImg", "heroAvatar") ?? string.Empty,
            Score = GetInt(item, "score", "heroScore", "power", "rankScore", "points"),
            AreaName = GetStr(item, "areaName", "province", "cityName", "districtName", "regionName", "area") ?? string.Empty,
            RankText = rankText,
            WinRate = NormalizePercentRate(prRawRate, wins, games, prHadPercent),
            Games = games
        };
    }

    private static (string HeroGuid, string HeroName, string RoleName) ResolveHeroArrayItem(JsonElement item)
    {
        if (item.ValueKind == JsonValueKind.Object)
        {
            var resolved = ResolveCatalogHero(item);
            if (!string.IsNullOrWhiteSpace(resolved.HeroName))
                return resolved;
            var fallbackId = GetStr(item, "guid", "id");
            if (string.IsNullOrWhiteSpace(fallbackId))
                return (string.Empty, string.Empty, string.Empty);
            var catObj = DashenCatalog.ResolveHero(fallbackId, fallbackId);
            return (
                !string.IsNullOrWhiteSpace(catObj.HeroGuid) ? catObj.HeroGuid : fallbackId,
                !string.IsNullOrWhiteSpace(catObj.HeroName) ? catObj.HeroName : MapHeroString(fallbackId),
                catObj.RoleName);
        }

        var g = (item.ValueKind == JsonValueKind.String
            ? item.GetString()
            : item.ValueKind == JsonValueKind.Number ? item.ToString() : null)?.Trim();
        if (string.IsNullOrWhiteSpace(g))
            return (string.Empty, string.Empty, string.Empty);
        var cat = DashenCatalog.ResolveHero(g, g);
        return (
            !string.IsNullOrWhiteSpace(cat.HeroGuid) ? cat.HeroGuid : g,
            !string.IsNullOrWhiteSpace(cat.HeroName) ? cat.HeroName : MapHeroString(g),
            cat.RoleName);
    }

    private static (string HeroGuid, string HeroName, string RoleName) ResolveCatalogHero(JsonElement item)
    {
        var rawGuid = GetStr(item, "heroGuid", "hero_guid", "heroId", "hero_id", "heroID") ?? string.Empty;
        var rawName = GetStr(item, "heroName", "hero_name", "hero", "heroCn");
        var cat = DashenCatalog.ResolveHero(rawGuid, rawName);
        var heroName = !string.IsNullOrWhiteSpace(cat.HeroName)
            ? cat.HeroName
            : (!string.IsNullOrWhiteSpace(rawName) ? MapHeroString(rawName) : string.Empty);
        var roleName = !string.IsNullOrWhiteSpace(cat.RoleName)
            ? cat.RoleName
            : ResolveRoleInfo(GetStr(item, "roleType", "roleName", "role", "position")).RoleName;
        var resolvedGuid = !string.IsNullOrWhiteSpace(cat.HeroGuid) ? cat.HeroGuid : rawGuid;
        return (resolvedGuid, heroName, roleName);
    }

    private static Dictionary<string, string> BuildCustomerTokenMap(JsonElement obj)
    {
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (TryGetProp(obj, "customerTokenMap", out var mapEl) && mapEl.ValueKind == JsonValueKind.Object)
        {
            foreach (var kv in mapEl.EnumerateObject())
            {
                var tok = kv.Value.ValueKind == JsonValueKind.String ? kv.Value.GetString()?.Trim() : kv.Value.ToString().Trim();
                if (!string.IsNullOrWhiteSpace(kv.Name) && !string.IsNullOrWhiteSpace(tok))
                    map[kv.Name] = tok;
            }
        }
        return map;
    }

    public static double NormalizeRatioPercent(double raw)
    {
        if (!double.IsFinite(raw) || raw <= 0) return 0;
        if (raw <= 1.0) return Math.Round(raw * 100.0, 1);
        return Math.Round(Math.Min(100.0, raw), 1);
    }

    public static double NormalizePercentRate(double rawRate, int wins = 0, int total = 0, bool hadPercent = false)
    {
        if (!double.IsFinite(rawRate) || rawRate <= 0)
            return total > 0 && wins > 0 ? Math.Round(wins * 100.0 / total, 1) : 0;
        if (hadPercent || rawRate > 1.0)
            return Math.Round(rawRate, 1);
        if (wins > 0 && total > 0)
        {
            var expected = wins * 100.0 / total;
            return Math.Abs(rawRate * 100.0 - expected) <= Math.Abs(rawRate - expected)
                ? Math.Round(rawRate * 100.0, 1)
                : Math.Round(rawRate, 1);
        }
        return Math.Round(rawRate * 100.0, 1);
    }

    private static DashenFriendsResponse CloneFriendsResponse(DashenFriendsResponse src, bool fromCache) => new()
    {
        Season = src.Season,
        Mode = src.Mode,
        SortKey = src.SortKey,
        FromCache = fromCache,
        Friends = src.Friends,
        Awards = src.Awards
    };

    private static DashenShareReportResponse CloneShareReport(DashenShareReportResponse src, bool fromCache) => new()
    {
        GameMode = src.GameMode,
        RoleType = src.RoleType,
        TimeType = src.TimeType,
        DateRange = src.DateRange,
        BattleTag = src.BattleTag,
        IconUrl = src.IconUrl,
        TotalGames = src.TotalGames,
        GameTimeSec = src.GameTimeSec,
        Wins = src.Wins,
        Losses = src.Losses,
        WinRate = src.WinRate,
        AveKills = src.AveKills,
        AveDeaths = src.AveDeaths,
        AveAssists = src.AveAssists,
        AveDamage = src.AveDamage,
        AveHealing = src.AveHealing,
        AveResistDamage = src.AveResistDamage,
        FromCache = fromCache,
        Notice = src.Notice,
        Daily = src.Daily,
        HeroTop3 = src.HeroTop3,
        BestPartners = src.BestPartners,
        WorstPartners = src.WorstPartners,
        TeamSizes = src.TeamSizes,
        RatingDist = src.RatingDist
    };

    private static DashenHeroBillboardResponse CloneHeroBillboard(DashenHeroBillboardResponse src, bool fromCache) => new()
    {
        CustomerToken = src.CustomerToken,
        FromCache = fromCache,
        Notice = src.Notice,
        Items = src.Items
    };

    private static DashenProvinceRankResponse CloneProvinceRank(DashenProvinceRankResponse src, bool fromCache) => new()
    {
        Province = src.Province,
        RoleType = src.RoleType,
        FromCache = fromCache,
        Notice = src.Notice,
        SelfEntry = src.SelfEntry,
        Entries = src.Entries
    };

    private static DashenPlayerOverview CloneOverview(DashenPlayerOverview src, bool fromCache) => new()
    {
        BattleTag = src.BattleTag,
        BnetId = src.BnetId,
        CustomerToken = src.CustomerToken,
        IconUrl = src.IconUrl,
        Title = src.Title,
        TitleIconUrl = src.TitleIconUrl,
        Level = src.Level,
        EndorsementLevel = src.EndorsementLevel,
        GameTimeText = src.GameTimeText,
        HonorReceived = src.HonorReceived,
        HonorSent = src.HonorSent,
        ReportedCount = src.ReportedCount,
        HonorComment = src.HonorComment,
        HonorUpdatedDate = src.HonorUpdatedDate,
        Season = src.Season,
        RankFallbackSeason = src.RankFallbackSeason,
        GameMode = src.GameMode,
        HasMore = src.HasMore,
        FromCache = fromCache,
        Notice = src.Notice,
        Summary = src.Summary,
        QueueSummaries = new Dictionary<string, DashenSeasonSummaryDto>(src.QueueSummaries, StringComparer.Ordinal),
        RecentForm = src.RecentForm,
        FrequentHeroes = src.FrequentHeroes,
        ProvinceRanks = src.ProvinceRanks,
        SocialStats = src.SocialStats,
        RoleRanks = src.RoleRanks,
        HeroStats = src.HeroStats,
        Matches = src.Matches
    };

    private static DashenMatchDetailResponse CloneMatchDetail(DashenMatchDetailResponse src, bool fromCache) => new()
    {
        MatchId = src.MatchId,
        MapName = src.MapName,
        GameMode = src.GameMode,
        GameModeZh = src.GameModeZh,
        ResultText = src.ResultText,
        TeamScore = src.TeamScore,
        OpponentScore = src.OpponentScore,
        RankRangeText = src.RankRangeText,
        BeginTs = src.BeginTs,
        DurationSec = src.DurationSec,
        FromCache = fromCache,
        TeamBanHeroes = src.TeamBanHeroes,
        EnemyBanHeroes = src.EnemyBanHeroes,
        SelfHeroSwaps = src.SelfHeroSwaps,
        Allies = src.Allies.Select(CloneMatchPlayer).ToList(),
        Enemies = src.Enemies.Select(CloneMatchPlayer).ToList()
    };

    private static DashenMatchPlayerDto CloneMatchPlayer(DashenMatchPlayerDto p) => new()
    {
        BattleTag = p.BattleTag,
        BnetId = p.BnetId,
        CustomerToken = p.CustomerToken,
        Team = p.Team,
        HeroName = p.HeroName,
        HeroIcon = p.HeroIcon,
        RoleName = p.RoleName,
        RankText = p.RankText,
        RankSeason = p.RankSeason,
        RankRoleName = p.RankRoleName,
        IsRanked = p.IsRanked,
        Kills = p.Kills,
        Deaths = p.Deaths,
        Assists = p.Assists,
        FinalHits = p.FinalHits,
        HeroDamage = p.HeroDamage,
        Healing = p.Healing,
        ResistDamage = p.ResistDamage,
        DamageTaken = p.DamageTaken,
        HealingTaken = p.HealingTaken,
        ObjectiveTimeSec = p.ObjectiveTimeSec,
        IsSelf = p.IsSelf,
        KillMax = p.KillMax,
        HeroDamageMax = p.HeroDamageMax,
        CureMax = p.CureMax,
        ResistDamageMax = p.ResistDamageMax,
        Perks = p.Perks,
        FriendBnetIds = p.FriendBnetIds,
        PartyGroup = p.PartyGroup,
        EndorsedCount = p.EndorsedCount,
        EncounterCount = p.EncounterCount,
        EncounterSummaryText = p.EncounterSummaryText
    };

    private static JsonElement? UnwrapPayload(JsonElement? root)
    {
        if (root is not { } el) return null;
        if (el.ValueKind == JsonValueKind.Object)
        {
            if (TryGetProp(el, "result", out var res) && res.ValueKind is JsonValueKind.Object or JsonValueKind.Array)
                return res;
            if (TryGetProp(el, "data", out var data) && data.ValueKind is JsonValueKind.Object or JsonValueKind.Array)
                return data;
        }
        return el;
    }

    private static bool TryGetProp(JsonElement obj, string name, out JsonElement val)
    {
        if (obj.ValueKind == JsonValueKind.Object)
        {
            if (obj.TryGetProperty(name, out val)) return true;
            foreach (var p in obj.EnumerateObject())
            {
                if (string.Equals(p.Name, name, StringComparison.OrdinalIgnoreCase))
                {
                    val = p.Value;
                    return true;
                }
            }
        }
        val = default;
        return false;
    }

    private static bool TryGetArray(JsonElement obj, out JsonElement arr, params string[] keys)
    {
        foreach (var k in keys)
        {
            if (TryGetProp(obj, k, out arr) && arr.ValueKind == JsonValueKind.Array) return true;
        }
        arr = default;
        return false;
    }

    private static string? GetStr(JsonElement obj, params string[] keys)
    {
        foreach (var k in keys)
        {
            if (!TryGetProp(obj, k, out var v)) continue;
            if (v.ValueKind == JsonValueKind.String) return v.GetString();
            if (v.ValueKind is JsonValueKind.Number or JsonValueKind.True or JsonValueKind.False) return v.ToString();
        }
        return null;
    }

    private static bool TryGetInt(JsonElement obj, out int val, params string[] keys)
    {
        foreach (var k in keys)
        {
            if (!TryGetProp(obj, k, out var v)) continue;
            if (v.ValueKind == JsonValueKind.Number)
            {
                if (v.TryGetInt32(out val)) return true;
                if (v.TryGetDouble(out var d) && double.IsFinite(d) && d >= int.MinValue && d <= int.MaxValue)
                {
                    val = (int)Math.Round(d, MidpointRounding.AwayFromZero);
                    return true;
                }
            }
            if (v.ValueKind == JsonValueKind.String)
            {
                var s = v.GetString()?.Trim();
                if (int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out val)) return true;
                if (double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) &&
                    double.IsFinite(d) && d >= int.MinValue && d <= int.MaxValue)
                {
                    val = (int)Math.Round(d, MidpointRounding.AwayFromZero);
                    return true;
                }
            }
        }
        val = 0;
        return false;
    }

    private static int GetInt(JsonElement obj, params string[] keys) => TryGetInt(obj, out var v, keys) ? v : 0;

    private static long GetLong(JsonElement obj, params string[] keys)
    {
        foreach (var k in keys)
        {
            if (!TryGetProp(obj, k, out var v)) continue;
            if (v.ValueKind == JsonValueKind.Number)
            {
                if (v.TryGetInt64(out var l)) return l;
                if (v.TryGetDouble(out var d) && double.IsFinite(d) && d >= -9e18 && d <= 9e18)
                    return (long)Math.Round(d, MidpointRounding.AwayFromZero);
            }
            if (v.ValueKind == JsonValueKind.String)
            {
                var s = v.GetString()?.Trim();
                if (long.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out var l)) return l;
                if (double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) &&
                    double.IsFinite(d) && d >= -9e18 && d <= 9e18)
                    return (long)Math.Round(d, MidpointRounding.AwayFromZero);
            }
        }
        return 0;
    }

    private static bool TryGetRateDouble(JsonElement el, string[] keys, out double rate, out bool hadPercent)
    {
        foreach (var k in keys)
        {
            if (!TryGetProp(el, k, out var v)) continue;
            if (v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out var d) && double.IsFinite(d))
            {
                rate = d;
                hadPercent = false;
                return true;
            }
            if (v.ValueKind == JsonValueKind.String)
            {
                var raw = v.GetString();
                if (raw != null)
                {
                    var hasPct = raw.Contains('%', StringComparison.Ordinal);
                    var s = raw.Replace("%", string.Empty, StringComparison.Ordinal).Trim();
                    if (double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out d) && double.IsFinite(d))
                    {
                        rate = d;
                        hadPercent = hasPct;
                        return true;
                    }
                }
            }
        }
        rate = 0;
        hadPercent = false;
        return false;
    }

    public static double GetDouble(JsonElement obj, params string[] keys) => GetDouble(obj, 0, keys);

    public static double GetDouble(JsonElement obj, double fallback, params string[] keys)
    {
        foreach (var k in keys)
        {
            if (!TryGetProp(obj, k, out var v)) continue;
            if (v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out var d))
                return double.IsFinite(d) ? d : fallback;
            if (v.ValueKind == JsonValueKind.String)
            {
                var s = v.GetString()?.Replace("%", string.Empty, StringComparison.Ordinal).Trim();
                if (double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out d))
                    return double.IsFinite(d) ? d : fallback;
            }
        }
        return fallback;
    }

    private static bool? GetBool(JsonElement obj, params string[] keys)
    {
        foreach (var k in keys)
        {
            if (!TryGetProp(obj, k, out var v)) continue;
            if (v.ValueKind == JsonValueKind.True) return true;
            if (v.ValueKind == JsonValueKind.False) return false;
            if (v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var n)) return n != 0;
            if (v.ValueKind == JsonValueKind.String && bool.TryParse(v.GetString(), out var b)) return b;
        }
        return null;
    }

    public async Task<DashenMatchRanksResponse> QueryMatchRanksAsync(
        DashenCredential cred,
        DashenMatchRanksRequest req,
        CancellationToken ct)
    {
        var resp = new DashenMatchRanksResponse();
        if (req.Players == null || req.Players.Count == 0)
            return resp;

        var seenTokens = new HashSet<string>(StringComparer.Ordinal);
        var uncachedTargets = new List<(DashenMatchRankTargetDto Target, string Token, string PlayerRoleKey, string HeroRoleKey, bool IsOpen, string TargetRoleKey)>();

        // 阶段 1：优先收齐全部命中本地缓存（含好友列表同步的段位）的玩家，避免被后续接口限制阻断。
        foreach (var target in req.Players.Take(12))
        {
            if (target == null || string.IsNullOrWhiteSpace(target.CustomerToken))
                continue;

            var token = target.CustomerToken.Trim();
            if (!seenTokens.Add(token))
                continue;

            var playerRoleKey = ResolveRoleInfo(target.RoleName).RoleKey;
            var heroRoleKey = ResolveRoleInfo(DashenCatalog.ResolveHero(null, target.HeroName).RoleName).RoleKey;
            var isOpen = req.Is6v6OrOpen || string.Equals(playerRoleKey, "open", StringComparison.OrdinalIgnoreCase);
            var targetRoleKey = isOpen
                ? "open"
                : (!string.IsNullOrWhiteSpace(playerRoleKey) ? playerRoleKey : heroRoleKey);

            var cachedEntry = TryGetCachedRankEntry(token, target.BnetId);
            if (cachedEntry != null)
            {
                resp.FromCacheCount++;
                if (cachedEntry.HasAnyRank)
                {
                    var selected = SelectRoleRankForPlayer(cachedEntry, playerRoleKey, heroRoleKey, isOpen);
                    if (selected.IsRanked)
                    {
                        resp.Ranks[token] = new DashenResolvedRankDto
                        {
                            RankText = selected.RankText,
                            RankSeason = selected.RankSeason,
                            RankRoleName = selected.RankRoleName,
                            IsRanked = true
                        };
                    }
                }
                continue;
            }

            uncachedTargets.Add((target, token, playerRoleKey, heroRoleKey, isOpen, targetRoleKey));
        }

        // 阶段 2：对未缓存玩家按需探测；遇到 401/403(含他人战绩业务限制)/429 立即中止其余探测。
        foreach (var (target, token, playerRoleKey, heroRoleKey, isOpen, targetRoleKey) in uncachedTargets)
        {
            var mergedRoles = new Dictionary<string, DashenRoleRankDto>(StringComparer.OrdinalIgnoreCase);
            var latestSeasonFound = string.Empty;
            var aborted = false;
            var probesForPlayer = 0;

            foreach (var probeSeason in MatchRankProbeSeasons)
            {
                if (probesForPlayer >= 4) break;
                if (probesForPlayer > 0 && !_isCustomHandler)
                    await Task.Delay(BatchThrottleDelay, ct);
                probesForPlayer++;

                try
                {
                    using var doc = await QueryCountInfoAsync(cred, token, "sport", probeSeason, ct);
                    var payload = UnwrapPayload(doc.RootElement);
                    if (payload.HasValue)
                    {
                        var roles = new List<DashenRoleRankDto>();
                        ParseRoleRanksInto(payload.Value, roles, probeSeason);
                        foreach (var r in roles)
                        {
                            if (!r.IsRanked || string.IsNullOrWhiteSpace(r.RoleKey)) continue;
                            if (!mergedRoles.ContainsKey(r.RoleKey))
                            {
                                r.RankSeason = probeSeason;
                                mergedRoles[r.RoleKey] = r;
                            }
                            if (string.IsNullOrWhiteSpace(latestSeasonFound) && !string.IsNullOrWhiteSpace(probeSeason))
                                latestSeasonFound = probeSeason;
                        }

                        // 一旦拿到本局目标职责的段位即立即停止向更早赛季探测，减少请求次数。
                        if (!string.IsNullOrWhiteSpace(targetRoleKey) && mergedRoles.ContainsKey(targetRoleKey))
                            break;
                    }
                }
                catch (DashenApiException ex) when (ex.StatusCode is 401 or 403 or 429)
                {
                    resp.Notice = ex.Message;
                    aborted = true;
                    break;
                }
                catch (DashenApiException)
                {
                    // Ignore non-fatal errors (e.g. 404) and continue probing fallback season
                }
            }

            if (aborted)
                break;

            resp.FetchedCount++;
            var newEntry = SaveRolesToRankCache(
                token,
                target.BnetId,
                mergedRoles.Values.ToList(),
                latestSeasonFound,
                cacheEmptyNegative: true);
            if (newEntry.HasAnyRank)
            {
                var selected = SelectRoleRankForPlayer(newEntry, playerRoleKey, heroRoleKey, isOpen);
                if (selected.IsRanked)
                {
                    resp.Ranks[token] = new DashenResolvedRankDto
                    {
                        RankText = selected.RankText,
                        RankSeason = selected.RankSeason,
                        RankRoleName = selected.RankRoleName,
                        IsRanked = true
                    };
                }
            }
        }

        return resp;
    }

    private async Task TryApplyOverviewRankFallbackAsync(
        DashenCredential cred,
        DashenPlayerOverview overview,
        string customerToken,
        string mode,
        bool refresh,
        bool useAccountEndpoint,
        CancellationToken ct)
    {
        if (!refresh)
        {
            var cached = TryGetCachedRankEntry(customerToken, overview.BnetId);
            if (cached != null && cached.HasAnyRank)
            {
                MergeCachedRanksIntoOverview(overview, cached);
                return;
            }
        }

        var candidateSeasons = string.Equals(mode, "leisure", StringComparison.OrdinalIgnoreCase)
            ? new[] { string.Empty, "25", "24", "23" }
            : new[] { "25", "24", "23" };

        var extraCalls = 0;
        foreach (var candSeason in candidateSeasons)
        {
            if (extraCalls >= 2) break;
            if (useAccountEndpoint && string.IsNullOrWhiteSpace(customerToken) && string.IsNullOrWhiteSpace(cred.RoleId))
                break;
            if (!useAccountEndpoint && string.IsNullOrWhiteSpace(customerToken))
                break;

            extraCalls++;
            try
            {
                JsonDocument? doc;
                if (useAccountEndpoint)
                {
                    var countParams = new Dictionary<string, string> { ["gameMode"] = "sport" };
                    if (!string.IsNullOrEmpty(candSeason)) countParams["season"] = candSeason;
                    doc = await SendAccountGetJsonAsync(cred, "queryCountInfo", countParams, ct);
                }
                else
                {
                    doc = await QueryCountInfoAsync(cred, customerToken, "sport", candSeason, ct);
                }

                using (doc)
                {
                    var payload = UnwrapPayload(doc.RootElement);
                    if (!payload.HasValue) continue;
                    var fallbackRoles = new List<DashenRoleRankDto>();
                    ParseRoleRanksInto(payload.Value, fallbackRoles, candSeason);
                    if (!fallbackRoles.Any(r => r.IsRanked)) continue;

                    MergeRoleRanksIntoOverview(overview, fallbackRoles, candSeason);
                    SaveRolesToRankCache(customerToken, overview.BnetId, fallbackRoles, candSeason, cacheEmptyNegative: false);
                    return;
                }
            }
            catch (DashenApiException ex) when (ex.StatusCode is 401 or 403 or 429)
            {
                return;
            }
            catch (DashenApiException)
            {
                // Ignore non-fatal errors (e.g. 404) when probing previous seasons
            }
        }
    }

    private static void MergeCachedRanksIntoOverview(DashenPlayerOverview overview, CachedPlayerRankEntry cached)
    {
        var applied = false;
        foreach (var (roleKey, cr) in cached.Roles)
        {
            if (string.IsNullOrWhiteSpace(cr.RankText)) continue;
            var existing = overview.RoleRanks.FirstOrDefault(r =>
                string.Equals(r.RoleKey, roleKey, StringComparison.OrdinalIgnoreCase));
            if (existing != null)
            {
                if (!existing.IsRanked)
                {
                    existing.CurrentRank = cr.RankText;
                    existing.IsRanked = true;
                    existing.RankSeason = cr.Season;
                    applied = true;
                }
            }
            else
            {
                var (_, roleName, _) = ResolveRoleInfo(roleKey);
                if (string.IsNullOrWhiteSpace(roleName)) continue;
                var coreLabel = roleKey.ToLowerInvariant() switch
                {
                    "tank" => "场均抵挡",
                    "damage" => "场均伤害",
                    "support" => "场均治疗",
                    _ => string.Empty
                };
                overview.RoleRanks.Add(new DashenRoleRankDto
                {
                    RoleKey = roleKey.ToLowerInvariant(),
                    RoleName = roleName,
                    CurrentRank = cr.RankText,
                    PeakRank = "无",
                    IsRanked = true,
                    RankSeason = cr.Season,
                    CoreLabel = coreLabel
                });
                applied = true;
            }
        }

        if (applied)
        {
            SortRoleRanks(overview.RoleRanks);
            if (!string.IsNullOrWhiteSpace(cached.LatestRankedSeason))
                overview.RankFallbackSeason = cached.LatestRankedSeason;
        }
    }

    private static void MergeRoleRanksIntoOverview(
        DashenPlayerOverview overview,
        List<DashenRoleRankDto> fallbackRoles,
        string foundSeason)
    {
        var applied = false;
        foreach (var fb in fallbackRoles)
        {
            if (!fb.IsRanked) continue;
            var existing = overview.RoleRanks.FirstOrDefault(r =>
                string.Equals(r.RoleKey, fb.RoleKey, StringComparison.OrdinalIgnoreCase));
            if (existing != null)
            {
                if (!existing.IsRanked)
                {
                    existing.CurrentRank = fb.CurrentRank;
                    existing.PeakRank = fb.PeakRank;
                    existing.IsRanked = true;
                    existing.RankSeason = foundSeason;
                    if (string.IsNullOrWhiteSpace(existing.CoreLabel))
                        existing.CoreLabel = fb.CoreLabel;
                    applied = true;
                }
            }
            else
            {
                fb.RankSeason = foundSeason;
                overview.RoleRanks.Add(fb);
                applied = true;
            }
        }

        if (applied)
        {
            SortRoleRanks(overview.RoleRanks);
            overview.RankFallbackSeason = foundSeason;
        }
    }

    private void HarvestOverviewRanks(DashenPlayerOverview overview)
    {
        if (overview.RoleRanks.Count == 0 || !overview.RoleRanks.Any(r => r.IsRanked))
            return;
        var season = !string.IsNullOrWhiteSpace(overview.RankFallbackSeason)
            ? overview.RankFallbackSeason
            : overview.Season;
        SaveRolesToRankCache(overview.CustomerToken, overview.BnetId, overview.RoleRanks, season, cacheEmptyNegative: false);
    }

    private void HarvestMatchDetailRanks(DashenMatchDetailResponse detail)
    {
        var allPlayers = detail.Allies.Concat(detail.Enemies).ToList();
        var is6v6OrOpen = allPlayers.Count > 10 ||
                          detail.GameModeZh.Contains("开放", StringComparison.Ordinal) ||
                          detail.GameModeZh.Contains("6v6", StringComparison.OrdinalIgnoreCase);

        var changed = false;
        var now = DateTime.UtcNow;
        lock (_rankCacheLock)
        {
            foreach (var p in allPlayers)
            {
                if (!p.IsRanked || string.IsNullOrWhiteSpace(p.RankText)) continue;
                if (!string.IsNullOrWhiteSpace(p.RankRoleName)) continue; // 跳过跨职责兜底标记，不污染主缓存
                var keys = BuildRankCacheKeys(p.CustomerToken, p.BnetId);
                if (keys.Count == 0) continue;

                string storeKey;
                if (is6v6OrOpen)
                {
                    storeKey = "open";
                }
                else
                {
                    var roleKey = ResolveRoleInfo(p.RoleName).RoleKey;
                    if (roleKey is not ("tank" or "damage" or "support" or "open"))
                        roleKey = ResolveRoleInfo(DashenCatalog.ResolveHero(null, p.HeroName).RoleName).RoleKey;
                    if (roleKey is not ("tank" or "damage" or "support" or "open"))
                        continue;
                    storeKey = roleKey;
                }

                foreach (var k in keys)
                {
                    if (!_rankCache.TryGetValue(k, out var entry) || !IsRankEntryFresh(entry, now))
                    {
                        entry = new CachedPlayerRankEntry { UpdatedUtc = now };
                        _rankCache[k] = entry;
                    }

                    entry.Roles[storeKey] = new CachedRoleRank
                    {
                        RankText = p.RankText,
                        Season = p.RankSeason
                    };
                    if (!string.IsNullOrWhiteSpace(p.RankSeason))
                        entry.LatestRankedSeason = p.RankSeason;
                    entry.UpdatedUtc = now;
                    changed = true;
                }
            }
        }
        if (changed) SaveRankCacheToDisk();
    }

    private void SaveFriendRankToCache(
        string customerToken,
        string bnetId,
        string roleKey,
        string rankText,
        string season,
        bool allowOverwriteExisting)
    {
        var keys = BuildRankCacheKeys(customerToken, bnetId);
        if (keys.Count == 0 || string.IsNullOrWhiteSpace(rankText)) return;
        var now = DateTime.UtcNow;
        var changed = false;
        lock (_rankCacheLock)
        {
            foreach (var k in keys)
            {
                if (!_rankCache.TryGetValue(k, out var entry) || !IsRankEntryFresh(entry, now))
                {
                    entry = new CachedPlayerRankEntry { UpdatedUtc = now };
                    _rankCache[k] = entry;
                }
                if (!allowOverwriteExisting && entry.Roles.ContainsKey(roleKey))
                    continue;

                entry.Roles[roleKey] = new CachedRoleRank
                {
                    RankText = rankText,
                    Season = season
                };
                if (!string.IsNullOrWhiteSpace(season) && string.IsNullOrWhiteSpace(entry.LatestRankedSeason))
                    entry.LatestRankedSeason = season;
                entry.UpdatedUtc = now;
                changed = true;
            }
        }
        if (changed) SaveRankCacheToDisk();
    }

    private CachedPlayerRankEntry SaveRolesToRankCache(
        string customerToken,
        string bnetId,
        List<DashenRoleRankDto> roles,
        string season,
        bool cacheEmptyNegative)
    {
        var now = DateTime.UtcNow;
        var entry = new CachedPlayerRankEntry { UpdatedUtc = now };
        foreach (var r in roles)
        {
            if (!r.IsRanked || string.IsNullOrWhiteSpace(r.CurrentRank)) continue;
            var key = r.RoleKey?.Trim().ToLowerInvariant();
            if (key is not ("tank" or "damage" or "support" or "open")) continue;
            var rSeason = !string.IsNullOrWhiteSpace(r.RankSeason) ? r.RankSeason : season;
            entry.Roles[key] = new CachedRoleRank
            {
                RankText = r.CurrentRank,
                Season = rSeason
            };
            if (!string.IsNullOrWhiteSpace(rSeason))
                entry.LatestRankedSeason = rSeason;
        }

        var keys = BuildRankCacheKeys(customerToken, bnetId);
        if (keys.Count == 0 || (!entry.HasAnyRank && !cacheEmptyNegative))
            return entry;

        lock (_rankCacheLock)
        {
            foreach (var k in keys)
            {
                if (entry.HasAnyRank)
                {
                    if (_rankCache.TryGetValue(k, out var existing) && IsRankEntryFresh(existing, now))
                    {
                        foreach (var kv in entry.Roles)
                            existing.Roles[kv.Key] = kv.Value;
                        if (!string.IsNullOrWhiteSpace(entry.LatestRankedSeason))
                            existing.LatestRankedSeason = entry.LatestRankedSeason;
                        existing.UpdatedUtc = now;
                    }
                    else
                    {
                        _rankCache[k] = new CachedPlayerRankEntry
                        {
                            Roles = new Dictionary<string, CachedRoleRank>(entry.Roles, StringComparer.OrdinalIgnoreCase),
                            LatestRankedSeason = entry.LatestRankedSeason,
                            UpdatedUtc = now
                        };
                    }
                }
                else if (!_rankCache.TryGetValue(k, out var existing) || !IsRankEntryFresh(existing, now) || !existing.HasAnyRank)
                {
                    _rankCache[k] = new CachedPlayerRankEntry
                    {
                        Roles = new Dictionary<string, CachedRoleRank>(StringComparer.OrdinalIgnoreCase),
                        UpdatedUtc = now
                    };
                }
            }
        }
        SaveRankCacheToDisk();
        return entry;
    }

    private void ApplyCachedRanksToMatchDetail(DashenMatchDetailResponse detail)
    {
        var allPlayers = detail.Allies.Concat(detail.Enemies).ToList();
        if (allPlayers.Count == 0) return;

        var is6v6OrOpen = allPlayers.Count > 10 ||
                          detail.GameModeZh.Contains("开放", StringComparison.Ordinal) ||
                          allPlayers.Any(p => string.Equals(ResolveRoleInfo(p.RoleName).RoleKey, "open", StringComparison.OrdinalIgnoreCase));

        var anyApplied = false;
        foreach (var p in allPlayers)
        {
            if (p.IsRanked) continue;
            var cached = TryGetCachedRankEntry(p.CustomerToken, p.BnetId);
            if (cached == null || !cached.HasAnyRank) continue;

            var playerRoleKey = ResolveRoleInfo(p.RoleName).RoleKey;
            var heroRoleKey = ResolveRoleInfo(DashenCatalog.ResolveHero(null, p.HeroName).RoleName).RoleKey;
            var pIsOpen = is6v6OrOpen || string.Equals(playerRoleKey, "open", StringComparison.OrdinalIgnoreCase);

            var selected = SelectRoleRankForPlayer(cached, playerRoleKey, heroRoleKey, pIsOpen);
            if (selected.IsRanked)
            {
                p.RankText = selected.RankText;
                p.RankSeason = selected.RankSeason;
                p.RankRoleName = selected.RankRoleName;
                p.IsRanked = true;
                anyApplied = true;
            }
        }

        if (anyApplied && string.IsNullOrWhiteSpace(detail.RankRangeText))
            detail.RankRangeText = ComputeRankRangeText(detail.Allies, detail.Enemies);
    }

    private static (string RankText, string RankSeason, string RankRoleName, bool IsRanked) SelectRoleRankForPlayer(
        CachedPlayerRankEntry entry,
        string playerRoleKey,
        string heroRoleKey,
        bool is6v6OrOpen)
    {
        static bool TryPick(CachedPlayerRankEntry e, string key, out CachedRoleRank found)
        {
            if (!string.IsNullOrWhiteSpace(key) &&
                e.Roles.TryGetValue(key, out found!) &&
                !string.IsNullOrWhiteSpace(found.RankText))
                return true;
            found = default!;
            return false;
        }

        // 1. 严格优先匹配本局游玩职责（6v6/开放局取 open，预设局取本局对应职责）。
        var primaryKey = is6v6OrOpen
            ? "open"
            : (!string.IsNullOrWhiteSpace(playerRoleKey) ? playerRoleKey : heroRoleKey);

        if (TryPick(entry, primaryKey, out var exactHit))
            return (exactHit.RankText, exactHit.Season, string.Empty, true);

        // 2. 仅当本局职责在当前及历史已探查赛季均无段位时，兜底展示最高其他职责段位并显式标注职责名称。
        string bestRoleKey = string.Empty;
        CachedRoleRank? bestRole = null;
        int bestScore = -1;
        int bestSeasonNum = -1;

        foreach (var (rk, cr) in entry.Roles)
        {
            if (string.IsNullOrWhiteSpace(cr.RankText)) continue;
            if (string.Equals(rk, primaryKey, StringComparison.OrdinalIgnoreCase)) continue;
            var score = ComputeRankOrderScore(cr.RankText);
            var seasonNum = int.TryParse(cr.Season, NumberStyles.Integer, CultureInfo.InvariantCulture, out var sn)
                ? sn
                : (string.IsNullOrWhiteSpace(cr.Season) ? 999 : 0);
            if (bestRole == null || score > bestScore || (score == bestScore && seasonNum > bestSeasonNum))
            {
                bestRoleKey = rk;
                bestRole = cr;
                bestScore = score;
                bestSeasonNum = seasonNum;
            }
        }

        if (bestRole != null)
            return (bestRole.RankText, bestRole.Season, RoleKeyToShortZh(bestRoleKey), true);

        return (string.Empty, string.Empty, string.Empty, false);
    }

    private static string RoleKeyToShortZh(string roleKey) =>
        (roleKey ?? string.Empty).Trim().ToLowerInvariant() switch
        {
            "tank" => "重装",
            "damage" => "输出",
            "support" => "支援",
            "open" => "开放",
            _ => string.Empty
        };

    private CachedPlayerRankEntry? TryGetCachedRankEntry(string? customerToken, string? bnetId)
    {
        var keys = BuildRankCacheKeys(customerToken, bnetId);
        if (keys.Count == 0) return null;
        var now = DateTime.UtcNow;
        lock (_rankCacheLock)
        {
            foreach (var k in keys)
            {
                if (_rankCache.TryGetValue(k, out var entry) && IsRankEntryFresh(entry, now))
                    return entry;
            }
        }
        return null;
    }

    private static List<string> BuildRankCacheKeys(string? customerToken, string? bnetId)
    {
        var list = new List<string>(2);
        var ct = customerToken?.Trim();
        var bid = bnetId?.Trim();
        if (!string.IsNullOrWhiteSpace(ct)) list.Add("ct:" + ct);
        if (!string.IsNullOrWhiteSpace(bid)) list.Add("bid:" + bid);
        return list;
    }

    private static bool IsRankEntryFresh(CachedPlayerRankEntry entry, DateTime nowUtc) =>
        entry.UpdatedUtc + RankCacheTtl > nowUtc;

    private void LoadRankCacheFromDisk()
    {
        if (!File.Exists(_rankCachePath)) return;
        try
        {
            var json = File.ReadAllText(_rankCachePath);
            var loaded = JsonSerializer.Deserialize<Dictionary<string, CachedPlayerRankEntry>>(json);
            if (loaded == null) return;
            var now = DateTime.UtcNow;
            lock (_rankCacheLock)
            {
                _rankCache = new Dictionary<string, CachedPlayerRankEntry>(StringComparer.OrdinalIgnoreCase);
                foreach (var kv in loaded)
                {
                    if (kv.Value != null && IsRankEntryFresh(kv.Value, now))
                        _rankCache[kv.Key] = kv.Value;
                }
            }
        }
        catch
        {
            // Ignore unreadable or corrupt rank cache file
        }
    }

    private void SaveRankCacheToDisk()
    {
        string json;
        var now = DateTime.UtcNow;
        lock (_rankCacheLock)
        {
            var fresh = new Dictionary<string, CachedPlayerRankEntry>(StringComparer.OrdinalIgnoreCase);
            foreach (var kv in _rankCache)
            {
                if (IsRankEntryFresh(kv.Value, now))
                    fresh[kv.Key] = kv.Value;
            }
            _rankCache = fresh;
            json = JsonSerializer.Serialize(fresh);
        }

        var tmp = _rankCachePath + "." + Path.GetRandomFileName();
        try
        {
            File.WriteAllText(tmp, json, Encoding.UTF8);
            File.Move(tmp, _rankCachePath, overwrite: true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Ignore transient IO failures
        }
        finally
        {
            try { File.Delete(tmp); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        }
    }

    private int ClearRankCache()
    {
        lock (_rankCacheLock) _rankCache.Clear();
        if (!File.Exists(_rankCachePath)) return 0;
        try
        {
            File.Delete(_rankCachePath);
            return 1;
        }
        catch
        {
            return 0;
        }
    }

    private static string FormatDateRangeEndpoint(JsonElement drEl, params string[] keys)
    {
        foreach (var k in keys)
        {
            if (!TryGetProp(drEl, k, out var v)) continue;
            if (v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out var numTs))
            {
                var ts = NormalizeTimestamp(numTs);
                if (ts >= 0 && ts <= 253402300799L)
                    return DateTimeOffset.FromUnixTimeSeconds(ts).ToLocalTime().ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            }
            if (v.ValueKind == JsonValueKind.String)
            {
                var s = v.GetString()?.Trim() ?? string.Empty;
                if (string.IsNullOrEmpty(s)) continue;
                if (long.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedTs) && parsedTs > 1_000_000_000L)
                {
                    var ts = NormalizeTimestamp(parsedTs);
                    if (ts >= 0 && ts <= 253402300799L)
                        return DateTimeOffset.FromUnixTimeSeconds(ts).ToLocalTime().ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
                }
                return s;
            }
        }
        return string.Empty;
    }

    private void InvalidateEncounterIndex()
    {
        lock (_encounterLock)
        {
            _encounterIndex = null;
            _encounterFileCount = 0;
            _encounterMaxWriteTicks = 0;
        }
    }

    public Dictionary<string, DashenEncounterSummaryDto> QueryEncountersByBnetIds(
        IEnumerable<string> bnetIds,
        string? excludeSelfRoleId = null)
    {
        var result = new Dictionary<string, DashenEncounterSummaryDto>(StringComparer.OrdinalIgnoreCase);
        var index = GetOrBuildEncounterIndex();
        var selfId = excludeSelfRoleId?.Trim();

        foreach (var rawId in bnetIds)
        {
            var id = rawId?.Trim();
            if (string.IsNullOrWhiteSpace(id)) continue;
            if (!string.IsNullOrEmpty(selfId) && string.Equals(id, selfId, StringComparison.OrdinalIgnoreCase)) continue;
            if (index.TryGetValue(id, out var enc))
                result[id] = CloneEncounterSummary(enc);
        }

        return result;
    }

    public List<DashenEncounterSummaryDto> GetTopEncounters(
        string? excludeSelfRoleId = null,
        int minMatches = 2,
        int limit = 30)
    {
        var index = GetOrBuildEncounterIndex();
        var selfId = excludeSelfRoleId?.Trim();
        var min = Math.Max(1, minMatches);
        var cap = Math.Clamp(limit, 1, 200);

        return index.Values
            .Where(e => e.TotalMatches >= min)
            .Where(e => string.IsNullOrEmpty(selfId) || !string.Equals(e.BnetId, selfId, StringComparison.OrdinalIgnoreCase))
            .OrderByDescending(e => e.TotalMatches)
            .ThenByDescending(e => e.LastSeenTs)
            .Take(cap)
            .Select(CloneEncounterSummary)
            .ToList();
    }

    private void ApplyEncountersToMatchDetail(DashenMatchDetailResponse detail, string? selfRoleId)
    {
        var index = GetOrBuildEncounterIndex();
        if (index.Count == 0) return;

        var selfId = selfRoleId?.Trim();
        foreach (var p in detail.Allies.Concat(detail.Enemies))
        {
            if (p.IsSelf) continue;
            var bid = p.BnetId?.Trim();
            if (string.IsNullOrWhiteSpace(bid)) continue;
            if (!string.IsNullOrEmpty(selfId) && string.Equals(bid, selfId, StringComparison.OrdinalIgnoreCase)) continue;

            if (!index.TryGetValue(bid, out var enc) || enc.TotalMatches < 2) continue;

            p.EncounterCount = enc.TotalMatches;
            var parts = new List<string>(2);
            if (enc.AllyGames > 0)
                parts.Add($"同队 {enc.AllyWins}胜{enc.AllyLosses}负");
            if (enc.EnemyGames > 0)
                parts.Add($"对面 {enc.EnemyWins}胜{enc.EnemyLosses}负");
            p.EncounterSummaryText = string.Join(" · ", parts);
        }
    }

    private Dictionary<string, DashenEncounterSummaryDto> GetOrBuildEncounterIndex()
    {
        lock (_encounterLock)
        {
            if (!Directory.Exists(_matchCacheDir))
                return new Dictionary<string, DashenEncounterSummaryDto>(StringComparer.OrdinalIgnoreCase);

            var files = new DirectoryInfo(_matchCacheDir).EnumerateFiles("v2_*.json").ToList();
            var count = files.Count;
            var maxTicks = count > 0 ? files.Max(f => f.LastWriteTimeUtc.Ticks) : 0L;

            if (_encounterIndex != null && _encounterFileCount == count && _encounterMaxWriteTicks == maxTicks)
                return _encounterIndex;

            var index = new Dictionary<string, DashenEncounterSummaryDto>(StringComparer.OrdinalIgnoreCase);
            var seenMatches = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (var fi in files)
            {
                try
                {
                    var json = File.ReadAllText(fi.FullName);
                    using var doc = JsonDocument.Parse(json);
                    using var extracted = ExtractMatchDetailRoot(doc.RootElement);
                    if (extracted == null) continue;
                    var obj = extracted.RootElement;
                    if (obj.ValueKind != JsonValueKind.Object) continue;

                    var matchId = (GetStr(obj, "matchId", "id", "gameId", "recordId") ?? string.Empty).Trim();
                    var beginTs = NormalizeTimestamp(GetLong(obj, "beginTs", "startTime", "beginTime", "timestamp", "createTime", "ts"));
                    var mapGuid = (GetStr(obj, "mapGuid", "map_guid", "mapId", "map_id", "mapName") ?? string.Empty).Trim();
                    var teamScore = GetInt(obj, "teamScore", "myScore", "ourScore", "allyScore", "selfScore", "score1");
                    var opponentScore = GetInt(obj, "opponentScore", "enemyScore", "rivalScore", "otherScore", "score2");

                    string logicalKey;
                    if (!string.IsNullOrWhiteSpace(matchId))
                    {
                        logicalKey = "id:" + matchId;
                    }
                    else if (beginTs > 0 || !string.IsNullOrWhiteSpace(mapGuid))
                    {
                        logicalKey = $"sig:{beginTs}|{mapGuid}|{teamScore}|{opponentScore}";
                    }
                    else
                    {
                        logicalKey = "file:" + fi.Name;
                    }

                    if (!seenMatches.Add(logicalKey))
                        continue;

                    var (resCode, _) = NormalizeResult(obj);
                    var isWin = resCode == "win";
                    var isLoss = resCode == "loss";
                    var mapName = ResolveMapName(obj);

                    var allies = new List<JsonElement>();
                    var enemies = new List<JsonElement>();
                    if (TryGetArray(obj, out var aArr, "teammateList", "allies", "allyTeam", "ourTeam", "team1", "allyPlayers"))
                        allies.AddRange(aArr.EnumerateArray().Where(e => e.ValueKind == JsonValueKind.Object));
                    if (TryGetArray(obj, out var eArr, "enemyList", "enemies", "enemyTeam", "rivalTeam", "team2", "enemyPlayers"))
                        enemies.AddRange(eArr.EnumerateArray().Where(e => e.ValueKind == JsonValueKind.Object));

                    if (allies.Count == 0 && enemies.Count == 0 && TryGetArray(obj, out var rounds, "roundCountList", "rounds"))
                    {
                        foreach (var round in rounds.EnumerateArray())
                        {
                            if (round.ValueKind != JsonValueKind.Object) continue;
                            if (TryGetArray(round, out var ra, "teammateList", "allies", "allyTeam", "ourTeam", "team1", "allyPlayers"))
                                allies.AddRange(ra.EnumerateArray().Where(e => e.ValueKind == JsonValueKind.Object));
                            if (TryGetArray(round, out var re, "enemyList", "enemies", "enemyTeam", "rivalTeam", "team2", "enemyPlayers"))
                                enemies.AddRange(re.EnumerateArray().Where(e => e.ValueKind == JsonValueKind.Object));
                            if (allies.Count > 0 || enemies.Count > 0) break;
                        }
                    }

                    var seenInMatch = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

                    void RecordSide(List<JsonElement> players, bool isAlly)
                    {
                        foreach (var pEl in players)
                        {
                            var bnetId = (GetStr(pEl, "bnetId", "battleNetId", "bnet_id", "accountId", "uid") ?? string.Empty).Trim();
                            if (string.IsNullOrWhiteSpace(bnetId) || !seenInMatch.Add(bnetId)) continue;

                            var btag = (GetStr(pEl, "name", "playerName", "battleTag", "bnetTag", "nickName", "bnetName") ?? string.Empty).Trim();
                            var ctok = (GetStr(pEl, "customerToken", "customer_token", "token", "userToken") ?? string.Empty).Trim();

                            if (!index.TryGetValue(bnetId, out var entry))
                            {
                                entry = new DashenEncounterSummaryDto
                                {
                                    BnetId = bnetId,
                                    BattleTag = btag,
                                    CustomerToken = ctok,
                                    LastSeenTs = beginTs,
                                    LastMapName = mapName
                                };
                                index[bnetId] = entry;
                            }

                            entry.TotalMatches++;
                            if (isAlly)
                            {
                                entry.AllyGames++;
                                if (isWin) entry.AllyWins++;
                                else if (isLoss) entry.AllyLosses++;
                            }
                            else
                            {
                                entry.EnemyGames++;
                                if (isWin) entry.EnemyWins++;
                                else if (isLoss) entry.EnemyLosses++;
                            }

                            if (beginTs >= entry.LastSeenTs)
                            {
                                entry.LastSeenTs = beginTs;
                                if (!string.IsNullOrWhiteSpace(mapName)) entry.LastMapName = mapName;
                                if (!string.IsNullOrWhiteSpace(btag)) entry.BattleTag = btag;
                                if (!string.IsNullOrWhiteSpace(ctok)) entry.CustomerToken = ctok;
                            }
                            else
                            {
                                if (string.IsNullOrWhiteSpace(entry.BattleTag) && !string.IsNullOrWhiteSpace(btag)) entry.BattleTag = btag;
                                if (string.IsNullOrWhiteSpace(entry.CustomerToken) && !string.IsNullOrWhiteSpace(ctok)) entry.CustomerToken = ctok;
                                if (string.IsNullOrWhiteSpace(entry.LastMapName) && !string.IsNullOrWhiteSpace(mapName)) entry.LastMapName = mapName;
                            }
                        }
                    }

                    RecordSide(allies, isAlly: true);
                    RecordSide(enemies, isAlly: false);
                }
                catch
                {
                    // Skip unreadable or corrupt cached match file
                }
            }

            _encounterIndex = index;
            _encounterFileCount = count;
            _encounterMaxWriteTicks = maxTicks;
            return _encounterIndex;
        }
    }

    private static DashenEncounterSummaryDto CloneEncounterSummary(DashenEncounterSummaryDto s) => new()
    {
        BnetId = s.BnetId,
        BattleTag = s.BattleTag,
        CustomerToken = s.CustomerToken,
        TotalMatches = s.TotalMatches,
        AllyGames = s.AllyGames,
        AllyWins = s.AllyWins,
        AllyLosses = s.AllyLosses,
        EnemyGames = s.EnemyGames,
        EnemyWins = s.EnemyWins,
        EnemyLosses = s.EnemyLosses,
        LastSeenTs = s.LastSeenTs,
        LastMapName = s.LastMapName
    };

    private static string SanitizeFilePart(string input)
    {
        var sb = new StringBuilder(input.Length);
        foreach (var ch in input)
            sb.Append(char.IsLetterOrDigit(ch) || ch == '-' || ch == '_' ? ch : '_');
        return sb.Length > 0 ? sb.ToString() : "unknown";
    }

    private sealed class LocalGroupAccumulator
    {
        public string Key { get; init; } = string.Empty;
        public string Label { get; init; } = string.Empty;
        public string SubLabel { get; set; } = string.Empty;
        public int Games { get; set; }
        public int Wins { get; set; }
        public int Losses { get; set; }
        public int Draws { get; set; }
        public double TotalKills { get; set; }
        public double TotalDeaths { get; set; }
        public double TotalDamage { get; set; }
        public double TotalHealing { get; set; }

        public void Add(string outcome, DashenMatchPlayerDto row)
        {
            Games++;
            if (outcome == "win") Wins++;
            else if (outcome == "loss") Losses++;
            else if (outcome == "draw") Draws++;
            TotalKills += row.Kills;
            TotalDeaths += row.Deaths;
            TotalDamage += row.HeroDamage;
            TotalHealing += row.Healing;
        }

        public DashenLocalGroupStatDto ToDto()
        {
            var decided = Wins + Losses;
            static double SafeAvg(double sum, int count, int decimals)
            {
                if (count <= 0) return 0;
                var val = sum / count;
                return double.IsFinite(val) ? Math.Round(val, decimals) : 0;
            }
            var wr = decided > 0 ? Wins * 100.0 / decided : 0;
            return new DashenLocalGroupStatDto
            {
                Key = Key,
                Label = Label,
                SubLabel = SubLabel,
                Games = Games,
                Wins = Wins,
                Losses = Losses,
                Draws = Draws,
                WinRate = double.IsFinite(wr) ? Math.Round(wr, 1) : 0,
                AvgKills = SafeAvg(TotalKills, Games, 1),
                AvgDeaths = SafeAvg(TotalDeaths, Games, 1),
                AvgDamage = SafeAvg(TotalDamage, Games, 0),
                AvgHealing = SafeAvg(TotalHealing, Games, 0)
            };
        }
    }

    public DashenLocalAnalyticsResponse ComputeLocalAnalytics(
        string? selfRoleId,
        string? selfBattleTag,
        string? customCacheDir = null)
    {
        var result = new DashenLocalAnalyticsResponse();
        var cacheDir = string.IsNullOrWhiteSpace(customCacheDir) ? _matchCacheDir : customCacheDir;
        if (!Directory.Exists(cacheDir))
        {
            result.Notice = "暂无本地缓存对局，请先在战绩面板查看对局详情。";
            return result;
        }

        var hasRoleId = !string.IsNullOrWhiteSpace(selfRoleId);
        var hasBattleTag = !string.IsNullOrWhiteSpace(selfBattleTag);
        var seenMatchIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        var maps = new Dictionary<string, LocalGroupAccumulator>(StringComparer.OrdinalIgnoreCase);
        var mapHeroCounts = new Dictionary<string, Dictionary<string, (int Games, int Wins, int Losses, int Draws)>>(StringComparer.OrdinalIgnoreCase);
        var heroes = new Dictionary<string, LocalGroupAccumulator>(StringComparer.OrdinalIgnoreCase);
        var partySizes = new Dictionary<int, LocalGroupAccumulator>();
        var timeBuckets = new Dictionary<string, LocalGroupAccumulator>(StringComparer.Ordinal);
        var banStats = new Dictionary<string, DashenBanStatDto>(StringComparer.OrdinalIgnoreCase);
        var trendPoints = new List<DashenLocalTrendPointDto>();
        DashenLocalRecordDto? maxKills = null;
        DashenLocalRecordDto? maxFinalHits = null;
        DashenLocalRecordDto? maxDamage = null;
        DashenLocalRecordDto? maxHealing = null;
        DashenLocalRecordDto? maxResist = null;
        DashenLocalRecordDto? maxDuration = null;

        static void TryUpdateRecord(
            ref DashenLocalRecordDto? best,
            string key,
            string title,
            long value,
            string valueText,
            string heroName,
            string mapName,
            string outcome,
            string matchId,
            long beginTs)
        {
            if (value <= 0) return;
            if (best != null && value <= best.NumericValue) return;
            best = new DashenLocalRecordDto
            {
                Key = key,
                Title = title,
                ValueText = valueText,
                NumericValue = value,
                HeroName = heroName,
                MapName = mapName,
                Result = outcome,
                MatchId = matchId,
                BeginTs = beginTs
            };
        }

        static LocalGroupAccumulator GetOrCreate(
            Dictionary<string, LocalGroupAccumulator> dict,
            string key,
            string label,
            string subLabel = "")
        {
            if (!dict.TryGetValue(key, out var acc))
            {
                acc = new LocalGroupAccumulator { Key = key, Label = label, SubLabel = subLabel };
                dict[key] = acc;
            }
            else if (string.IsNullOrEmpty(acc.SubLabel) && !string.IsNullOrEmpty(subLabel))
            {
                acc.SubLabel = subLabel;
            }
            return acc;
        }

        static string PartyLabel(int size) => size switch
        {
            1 => "单排",
            2 => "双排",
            3 => "三排",
            4 => "四排",
            5 => "五排",
            6 => "六排",
            _ => $"{size}排"
        };

        bool IsSelfMatch(DashenMatchPlayerDto p)
        {
            if (hasRoleId && !string.IsNullOrWhiteSpace(p.BnetId) &&
                string.Equals(p.BnetId.Trim(), selfRoleId!.Trim(), StringComparison.OrdinalIgnoreCase))
                return true;
            if (hasBattleTag && !string.IsNullOrWhiteSpace(p.BattleTag) &&
                string.Equals(p.BattleTag.Trim(), selfBattleTag!.Trim(), StringComparison.OrdinalIgnoreCase))
                return true;
            return false;
        }

        foreach (var fi in new DirectoryInfo(cacheDir).EnumerateFiles("v2_*.json"))
        {
            try
            {
                var json = File.ReadAllText(fi.FullName);
                using var doc = JsonDocument.Parse(json);
                using var extracted = ExtractMatchDetailRoot(doc.RootElement);
                var obj = extracted != null && extracted.RootElement.ValueKind == JsonValueKind.Object
                    ? extracted.RootElement
                    : doc.RootElement;
                if (obj.ValueKind != JsonValueKind.Object) continue;

                var matchId = (GetStr(obj, "matchId", "id", "gameId", "recordId") ?? string.Empty).Trim();
                if (string.IsNullOrWhiteSpace(matchId))
                    matchId = Path.GetFileNameWithoutExtension(fi.Name);

                if (!seenMatchIds.Add(matchId))
                    continue;

                var detail = ParseMatchDetail(matchId, doc.RootElement, "sport");
                result.TotalCachedMatches++;

                if (!hasRoleId && !hasBattleTag)
                    continue;

                var selfInEnemies = false;
                var selfRow = detail.Allies.FirstOrDefault(IsSelfMatch);
                if (selfRow == null)
                {
                    selfRow = detail.Enemies.FirstOrDefault(IsSelfMatch);
                    if (selfRow != null) selfInEnemies = true;
                }
                if (selfRow == null)
                    continue;

                var outcome = (detail.ResultText ?? string.Empty).Trim();
                string normalizedOutcome;
                if (outcome.Contains('胜') || string.Equals(outcome, "win", StringComparison.OrdinalIgnoreCase))
                    normalizedOutcome = "win";
                else if (outcome.Contains('负') || outcome.Contains('败') || string.Equals(outcome, "loss", StringComparison.OrdinalIgnoreCase))
                    normalizedOutcome = "loss";
                else if (outcome.Contains('平') || string.Equals(outcome, "draw", StringComparison.OrdinalIgnoreCase))
                    normalizedOutcome = "draw";
                else
                    normalizedOutcome = "unknown";

                if (selfInEnemies)
                {
                    normalizedOutcome = normalizedOutcome switch
                    {
                        "win" => "loss",
                        "loss" => "win",
                        _ => normalizedOutcome
                    };
                }

                result.SelfMatches++;
                if (normalizedOutcome == "win") result.Wins++;
                else if (normalizedOutcome == "loss") result.Losses++;
                else if (normalizedOutcome == "draw") result.Draws++;

                var recHero = selfRow.HeroName ?? string.Empty;
                var recMap = detail.MapName ?? string.Empty;
                TryUpdateRecord(ref maxKills, "maxKills", "单局最高消灭", selfRow.Kills, $"{selfRow.Kills} 消灭", recHero, recMap, normalizedOutcome, matchId, detail.BeginTs);
                TryUpdateRecord(ref maxFinalHits, "maxFinalHits", "单局最高最后一击", selfRow.FinalHits, $"{selfRow.FinalHits} 最后一击", recHero, recMap, normalizedOutcome, matchId, detail.BeginTs);
                TryUpdateRecord(ref maxDamage, "maxDamage", "单局最高英雄伤害", selfRow.HeroDamage, $"{selfRow.HeroDamage:N0}", recHero, recMap, normalizedOutcome, matchId, detail.BeginTs);
                TryUpdateRecord(ref maxHealing, "maxHealing", "单局最高治疗量", selfRow.Healing, $"{selfRow.Healing:N0}", recHero, recMap, normalizedOutcome, matchId, detail.BeginTs);
                TryUpdateRecord(ref maxResist, "maxResist", "单局最高伤害抵挡", selfRow.ResistDamage, $"{selfRow.ResistDamage:N0}", recHero, recMap, normalizedOutcome, matchId, detail.BeginTs);
                if (detail.DurationSec > 0)
                {
                    var min = detail.DurationSec / 60;
                    var sec = detail.DurationSec % 60;
                    TryUpdateRecord(ref maxDuration, "maxDuration", "最长鏖战对局", detail.DurationSec, $"{min}分{sec:D2}秒", recHero, recMap, normalizedOutcome, matchId, detail.BeginTs);
                }

                trendPoints.Add(new DashenLocalTrendPointDto
                {
                    MatchId = matchId,
                    BeginTs = detail.BeginTs,
                    MapName = detail.MapName ?? string.Empty,
                    HeroName = selfRow.HeroName ?? string.Empty,
                    Result = normalizedOutcome,
                    Kills = selfRow.Kills,
                    Deaths = selfRow.Deaths,
                    Assists = selfRow.Assists
                });

                if (!string.IsNullOrWhiteSpace(detail.MapName))
                {
                    GetOrCreate(maps, detail.MapName, detail.MapName).Add(normalizedOutcome, selfRow);
                    if (!string.IsNullOrWhiteSpace(selfRow.HeroName))
                    {
                        if (!mapHeroCounts.TryGetValue(detail.MapName, out var heroMap))
                        {
                            heroMap = new Dictionary<string, (int Games, int Wins, int Losses, int Draws)>(StringComparer.OrdinalIgnoreCase);
                            mapHeroCounts[detail.MapName] = heroMap;
                        }
                        heroMap.TryGetValue(selfRow.HeroName, out var counts);
                        heroMap[selfRow.HeroName] = (
                            counts.Games + 1,
                            counts.Wins + (normalizedOutcome == "win" ? 1 : 0),
                            counts.Losses + (normalizedOutcome == "loss" ? 1 : 0),
                            counts.Draws + (normalizedOutcome == "draw" ? 1 : 0));
                    }
                }

                if (!string.IsNullOrWhiteSpace(selfRow.HeroName))
                    GetOrCreate(heroes, selfRow.HeroName, selfRow.HeroName, selfRow.RoleName).Add(normalizedOutcome, selfRow);

                var sameTeam = selfInEnemies ? detail.Enemies : detail.Allies;
                var rawParty = selfRow.PartyGroup > 0
                    ? sameTeam.Count(p => p.PartyGroup == selfRow.PartyGroup)
                    : 1;
                var partySize = Math.Clamp(rawParty, 1, 6);
                if (!partySizes.TryGetValue(partySize, out var partyAcc))
                {
                    partyAcc = new LocalGroupAccumulator
                    {
                        Key = partySize.ToString(CultureInfo.InvariantCulture),
                        Label = PartyLabel(partySize)
                    };
                    partySizes[partySize] = partyAcc;
                }
                partyAcc.Add(normalizedOutcome, selfRow);

                if (detail.BeginTs > 0)
                {
                    var dto = detail.BeginTs > 100_000_000_000L
                        ? DateTimeOffset.FromUnixTimeMilliseconds(detail.BeginTs)
                        : DateTimeOffset.FromUnixTimeSeconds(detail.BeginTs);
                    var hour = dto.ToLocalTime().Hour;
                    var (bucketKey, bucketLabel) = hour switch
                    {
                        < 6 => ("00-06", "凌晨 00-06"),
                        < 12 => ("06-12", "上午 06-12"),
                        < 18 => ("12-18", "下午 12-18"),
                        _ => ("18-24", "晚间 18-24")
                    };
                    GetOrCreate(timeBuckets, bucketKey, bucketLabel).Add(normalizedOutcome, selfRow);
                }

                if (detail.TeamBanHeroes.Count + detail.EnemyBanHeroes.Count > 0)
                {
                    result.BanEnabledMatches++;
                    var teamBans = selfInEnemies ? detail.EnemyBanHeroes : detail.TeamBanHeroes;
                    var enemyBans = selfInEnemies ? detail.TeamBanHeroes : detail.EnemyBanHeroes;

                    foreach (var h in teamBans)
                    {
                        if (string.IsNullOrWhiteSpace(h)) continue;
                        var key = h.Trim();
                        if (!banStats.TryGetValue(key, out var bs))
                        {
                            bs = new DashenBanStatDto
                            {
                                HeroName = key,
                                RoleName = DashenCatalog.ResolveHero(key, key).RoleName
                            };
                            banStats[key] = bs;
                        }
                        bs.TeamBans++;
                        bs.TotalBans++;
                    }
                    foreach (var h in enemyBans)
                    {
                        if (string.IsNullOrWhiteSpace(h)) continue;
                        var key = h.Trim();
                        if (!banStats.TryGetValue(key, out var bs))
                        {
                            bs = new DashenBanStatDto
                            {
                                HeroName = key,
                                RoleName = DashenCatalog.ResolveHero(key, key).RoleName
                            };
                            banStats[key] = bs;
                        }
                        bs.EnemyBans++;
                        bs.TotalBans++;
                    }
                }
            }
            catch
            {
                // Skip unreadable or corrupt cached match file
            }
        }

        var decidedTotal = result.Wins + result.Losses;
        result.WinRate = decidedTotal > 0 ? Math.Round(result.Wins * 100.0 / decidedTotal, 1) : 0;

        result.Maps = maps.Values
            .Select(a =>
            {
                var dto = a.ToDto();
                if (mapHeroCounts.TryGetValue(dto.Label, out var heroMap) && heroMap.Count > 0)
                {
                    var top = heroMap
                        .OrderByDescending(kv => kv.Value.Wins)
                        .ThenByDescending(kv => kv.Value.Games)
                        .ThenBy(kv => kv.Key, StringComparer.Ordinal)
                        .First();
                    var drawSuffix = top.Value.Draws > 0 ? $"{top.Value.Draws}平" : string.Empty;
                    dto.SubLabel = $"{top.Key} {top.Value.Wins}胜{top.Value.Losses}负{drawSuffix}";
                }
                else
                {
                    dto.SubLabel = string.Empty;
                }
                return dto;
            })
            .OrderByDescending(g => g.Games)
            .ThenByDescending(g => g.WinRate)
            .ToList();

        result.Heroes = heroes.Values
            .Select(a => a.ToDto())
            .OrderByDescending(g => g.Games)
            .ThenByDescending(g => g.WinRate)
            .ToList();

        result.PartySizes = partySizes
            .OrderBy(kv => kv.Key)
            .Select(kv => kv.Value.ToDto())
            .ToList();

        var bucketOrder = new[] { "00-06", "06-12", "12-18", "18-24" };
        result.TimeBuckets = bucketOrder
            .Where(k => timeBuckets.TryGetValue(k, out var acc) && acc.Games > 0)
            .Select(k => timeBuckets[k].ToDto())
            .ToList();

        result.TopBannedHeroes = banStats.Values
            .Select(b =>
            {
                b.BanRate = result.BanEnabledMatches > 0
                    ? Math.Round(b.TotalBans * 100.0 / result.BanEnabledMatches, 1)
                    : 0;
                return b;
            })
            .OrderByDescending(b => b.TotalBans)
            .ThenBy(b => b.HeroName, StringComparer.Ordinal)
            .Take(12)
            .ToList();

        var orderedTrend = trendPoints
            .OrderBy(p => p.BeginTs)
            .ThenBy(p => p.MatchId, StringComparer.Ordinal)
            .ToList();
        var recentTrend = orderedTrend
            .Skip(Math.Max(0, orderedTrend.Count - 30))
            .ToList();
        var netDelta = 0;
        foreach (var pt in recentTrend)
        {
            netDelta += pt.Result switch
            {
                "win" => 1,
                "loss" => -1,
                _ => 0
            };
            pt.NetDelta = netDelta;
        }
        result.RecentTrend = recentTrend;

        var records = new List<DashenLocalRecordDto>(6);
        if (maxKills != null) records.Add(maxKills);
        if (maxFinalHits != null) records.Add(maxFinalHits);
        if (maxDamage != null) records.Add(maxDamage);
        if (maxHealing != null) records.Add(maxHealing);
        if (maxResist != null) records.Add(maxResist);
        if (maxDuration != null) records.Add(maxDuration);
        result.Records = records;

        if (result.TotalCachedMatches == 0)
            result.Notice = "暂无本地缓存对局，请先在战绩面板查看对局详情。";
        else if (result.SelfMatches == 0 && !hasRoleId && !hasBattleTag)
            result.Notice = "未绑定当前账号，仅统计本地缓存对局总数。";
        else if (result.SelfMatches == 0)
            result.Notice = $"本地已缓存 {result.TotalCachedMatches} 场对局，但未匹配到本人记录。";

        return result;
    }

    internal static string ExtractMatchIdFromCacheFileName(string fileName)
    {
        var stem = Path.GetFileNameWithoutExtension(fileName);
        if (string.IsNullOrWhiteSpace(stem))
            return string.Empty;

        var parts = stem.Split('_');
        if (parts.Length >= 4 &&
            string.Equals(parts[0], "v2", StringComparison.OrdinalIgnoreCase) &&
            IsHex8(parts[^1]))
        {
            if (parts.Length >= 5 && string.Equals(parts[1], "self", StringComparison.OrdinalIgnoreCase))
                return string.Join("_", parts[3..^1]);
            return string.Join("_", parts[2..^1]);
        }

        // Legacy v2_<token>_<uuid>.json cache naming (before _<hash8> suffix)
        if (parts.Length >= 3 &&
            string.Equals(parts[0], "v2", StringComparison.OrdinalIgnoreCase) &&
            Guid.TryParse(parts[^1], out _))
        {
            return parts[^1];
        }

        return string.Empty;
    }

    private static bool IsHex8(string s)
    {
        if (s.Length != 8)
            return false;
        foreach (var ch in s)
        {
            if (!Uri.IsHexDigit(ch))
                return false;
        }
        return true;
    }

    public List<string> GetCachedMatchIds(string? customCacheDir = null)
    {
        var cacheDir = string.IsNullOrWhiteSpace(customCacheDir) ? _matchCacheDir : customCacheDir;
        if (!Directory.Exists(cacheDir))
            return new List<string>();

        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var fi in new DirectoryInfo(cacheDir).EnumerateFiles("v2_*.json"))
        {
            var matchId = ExtractMatchIdFromCacheFileName(fi.Name);
            if (string.IsNullOrWhiteSpace(matchId))
            {
                try
                {
                    var json = File.ReadAllText(fi.FullName);
                    using var doc = JsonDocument.Parse(json);
                    using var extracted = ExtractMatchDetailRoot(doc.RootElement);
                    var obj = extracted != null && extracted.RootElement.ValueKind == JsonValueKind.Object
                        ? extracted.RootElement
                        : doc.RootElement;
                    if (obj.ValueKind == JsonValueKind.Object)
                        matchId = (GetStr(obj, "matchId", "id", "gameId", "recordId") ?? string.Empty).Trim();
                }
                catch
                {
                    // Skip unreadable or corrupt cached match file
                }
            }

            if (string.IsNullOrWhiteSpace(matchId))
                matchId = Path.GetFileNameWithoutExtension(fi.Name);

            if (!string.IsNullOrWhiteSpace(matchId))
                seen.Add(matchId);
        }

        return seen.ToList();
    }

    private static string TryExtractErrorMessage(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return string.Empty;
        try
        {
            using var doc = JsonDocument.Parse(raw);
            if (doc.RootElement.ValueKind != JsonValueKind.Object) return string.Empty;
            return (GetStr(doc.RootElement, "errMsg", "errmsg", "msg", "message") ?? string.Empty).Trim();
        }
        catch
        {
            return string.Empty;
        }
    }

    internal static bool IsBusinessRestrictionMessage(string? msg)
    {
        if (string.IsNullOrWhiteSpace(msg)) return false;
        return msg.Contains("无法查看他人", StringComparison.Ordinal) ||
               msg.Contains("他人战绩", StringComparison.Ordinal) ||
               msg.Contains("游戏活跃不足", StringComparison.Ordinal) ||
               msg.Contains("仅自己可见", StringComparison.Ordinal) ||
               msg.Contains("隐私", StringComparison.Ordinal) ||
               msg.Contains("未公开", StringComparison.Ordinal) ||
               msg.Contains("无权查看", StringComparison.Ordinal) ||
               msg.Contains("禁止查看", StringComparison.Ordinal);
    }

    private string TryResolveSelfTokenByBnetIdFromLocalCache(string roleId)
    {
        var targetId = roleId?.Trim() ?? string.Empty;
        if (string.IsNullOrEmpty(targetId) || !Directory.Exists(_matchCacheDir)) return string.Empty;

        foreach (var fi in new DirectoryInfo(_matchCacheDir).EnumerateFiles("v2_*.json").OrderByDescending(f => f.LastWriteTimeUtc).Take(30))
        {
            try
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(fi.FullName));
                using var extracted = ExtractMatchDetailRoot(doc.RootElement);
                if (extracted == null || extracted.RootElement.ValueKind != JsonValueKind.Object) continue;
                var obj = extracted.RootElement;
                foreach (var listKey in new[] { "teammateList", "enemyList", "allies", "enemies", "players" })
                {
                    if (!TryGetArray(obj, out var arr, listKey)) continue;
                    foreach (var row in arr.EnumerateArray())
                    {
                        if (row.ValueKind != JsonValueKind.Object) continue;
                        var bid = (GetStr(row, "bnetId", "battleNetId", "bnet_id", "accountId", "uid") ?? string.Empty).Trim();
                        var tok = (GetStr(row, "customerToken", "customer_token", "token", "userToken") ?? string.Empty).Trim();
                        if (!string.IsNullOrEmpty(tok) && string.Equals(bid, targetId, StringComparison.OrdinalIgnoreCase))
                            return tok;
                    }
                }
            }
            catch
            {
                // Ignore corrupt local match cache files
            }
        }
        return string.Empty;
    }

    private static string ResolveHeroIconUrl(string heroGuid, string heroName, string rawIconUrl)
    {
        var cleanRaw = rawIconUrl?.Trim() ?? string.Empty;
        var cleanGuid = heroGuid?.Trim() ?? string.Empty;
        var cleanName = heroName?.Trim() ?? string.Empty;

        if (!string.IsNullOrEmpty(cleanRaw))
        {
            if (!string.IsNullOrEmpty(cleanGuid)) DynamicHeroIcons[cleanGuid] = cleanRaw;
            if (!string.IsNullOrEmpty(cleanName)) DynamicHeroIcons[cleanName] = cleanRaw;
            return cleanRaw;
        }

        if (!string.IsNullOrEmpty(cleanGuid) && DynamicHeroIcons.TryGetValue(cleanGuid, out var byGuid))
            return byGuid;
        if (!string.IsNullOrEmpty(cleanName) && DynamicHeroIcons.TryGetValue(cleanName, out var byName))
            return byName;

        var catIcon = DashenCatalog.ResolveHeroIcon(cleanGuid, cleanName);
        if (!string.IsNullOrEmpty(catIcon))
        {
            if (!string.IsNullOrEmpty(cleanGuid)) DynamicHeroIcons.TryAdd(cleanGuid, catIcon);
            if (!string.IsNullOrEmpty(cleanName)) DynamicHeroIcons.TryAdd(cleanName, catIcon);
            return catIcon;
        }

        return string.Empty;
    }

    private void RegisterKnownBattleTagToken(string? battleTag, string? customerToken)
    {
        var tag = (battleTag ?? string.Empty).Replace('＃', '#').Trim();
        var tok = (customerToken ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(tag) || string.IsNullOrEmpty(tok)) return;
        _knownBattleTagTokens[tag] = tok;
    }

    private void HarvestMatchKnownTokens(DashenMatchDetailResponse detail)
    {
        foreach (var p in detail.Allies.Concat(detail.Enemies))
            RegisterKnownBattleTagToken(p.BattleTag, p.CustomerToken);
    }

    private string TryResolveTokenFromLocalIndex(string battleTag)
    {
        var key = (battleTag ?? string.Empty).Replace('＃', '#').Trim();
        if (string.IsNullOrEmpty(key)) return string.Empty;

        if (_knownBattleTagTokens.TryGetValue(key, out var memHit) && !string.IsNullOrWhiteSpace(memHit))
            return memHit;

        if (!Directory.Exists(_matchCacheDir)) return string.Empty;

        string? uniquePrefixToken = null;
        var prefixAmbiguous = false;
        var hasHash = key.Contains('#', StringComparison.Ordinal);

        foreach (var fi in new DirectoryInfo(_matchCacheDir).EnumerateFiles("v2_*.json").OrderByDescending(f => f.LastWriteTimeUtc))
        {
            try
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(fi.FullName));
                using var extracted = ExtractMatchDetailRoot(doc.RootElement);
                if (extracted == null || extracted.RootElement.ValueKind != JsonValueKind.Object) continue;
                var obj = extracted.RootElement;
                foreach (var listKey in new[] { "teammateList", "enemyList", "allies", "enemies", "players" })
                {
                    if (!TryGetArray(obj, out var arr, listKey)) continue;
                    foreach (var row in arr.EnumerateArray())
                    {
                        if (row.ValueKind != JsonValueKind.Object) continue;
                        var name = (GetStr(row, "name", "playerName", "battleTag", "bnetTag") ?? string.Empty).Replace('＃', '#').Trim();
                        var tok = (GetStr(row, "customerToken", "customer_token", "token", "userToken") ?? string.Empty).Trim();
                        if (string.IsNullOrEmpty(name) || string.IsNullOrEmpty(tok)) continue;

                        _knownBattleTagTokens.TryAdd(name, tok);
                        if (string.Equals(name, key, StringComparison.OrdinalIgnoreCase))
                            return tok;

                        if (!hasHash && !prefixAmbiguous)
                        {
                            var hashIdx = name.IndexOf('#');
                            var bare = hashIdx > 0 ? name[..hashIdx] : name;
                            if (string.Equals(bare, key, StringComparison.OrdinalIgnoreCase))
                            {
                                if (uniquePrefixToken == null) uniquePrefixToken = tok;
                                else if (!string.Equals(uniquePrefixToken, tok, StringComparison.Ordinal)) prefixAmbiguous = true;
                            }
                        }
                    }
                }
            }
            catch
            {
                // Ignore corrupt local match cache files
            }
        }

        return (!hasHash && !prefixAmbiguous && !string.IsNullOrEmpty(uniquePrefixToken))
            ? uniquePrefixToken
            : string.Empty;
    }

    public async Task<DashenSeasonRanksResponse> QuerySeasonRanksAsync(
        DashenCredential cred,
        DashenSeasonRanksRequest req,
        CancellationToken ct)
    {
        var btag = (req.BattleTag ?? string.Empty).Replace('＃', '#').Trim();
        var customerToken = (req.CustomerToken ?? string.Empty).Trim();
        var bnetId = (req.BnetId ?? string.Empty).Trim();
        var isSelf = req.Self ||
                     (!string.IsNullOrWhiteSpace(btag) &&
                      !string.IsNullOrWhiteSpace(cred.SavedBattleTag) &&
                      string.Equals(btag, cred.SavedBattleTag.Trim(), StringComparison.OrdinalIgnoreCase));

        if (string.IsNullOrWhiteSpace(customerToken) && isSelf && !string.IsNullOrWhiteSpace(cred.SelfCustomerToken))
            customerToken = cred.SelfCustomerToken.Trim();
        if (string.IsNullOrWhiteSpace(customerToken) && isSelf && _selfCustomerTokenCache.TryGetValue(cred.RoleId, out var selfTok))
            customerToken = selfTok;
        if (string.IsNullOrWhiteSpace(customerToken) && !string.IsNullOrWhiteSpace(btag))
            customerToken = TryResolveTokenFromLocalIndex(btag);

        var useAccountEndpoint = string.IsNullOrWhiteSpace(customerToken) && isSelf;
        if (string.IsNullOrWhiteSpace(customerToken) && !useAccountEndpoint)
            throw new DashenApiException("缺少玩家查询凭证，请先加载该玩家战绩后再查看全赛季段位汇总。", 400);

        var playerKey = !string.IsNullOrWhiteSpace(customerToken)
            ? "ct:" + customerToken
            : (!string.IsNullOrWhiteSpace(bnetId) ? "bid:" + bnetId : "self:" + cred.RoleId);

        var targetSeasons = (req.Seasons is { Count: > 0 }
                ? req.Seasons.Select(NormalizeSeason).Where(s => !string.IsNullOrEmpty(s)).Distinct(StringComparer.Ordinal).ToList()
                : AllCnSeasons.ToList());

        var latestSeason = AllCnSeasons[0];
        var resp = new DashenSeasonRanksResponse
        {
            BattleTag = btag,
            CustomerToken = customerToken,
            BnetId = bnetId
        };

        var seasonItems = new List<DashenSeasonRankItemDto>(targetSeasons.Count);
        var cacheChanged = false;
        var networkCalls = 0;

        foreach (var s in targetSeasons)
        {
            ct.ThrowIfCancellationRequested();
            var isLatestSeason = string.Equals(s, latestSeason, StringComparison.Ordinal);
            var cachedSnap = TryGetCachedSeasonRank(playerKey, s, isLatestSeason, req.Refresh);
            if (cachedSnap != null)
            {
                resp.CacheHits++;
                seasonItems.Add(ToSeasonRankItemDto(cachedSnap, fromCache: true));
                continue;
            }

            if (req.CacheOnly)
            {
                resp.RemainingCount++;
                continue;
            }

            if (resp.AbortedByRateLimit)
            {
                resp.RemainingCount++;
                continue;
            }

            if (networkCalls > 0 && !_isCustomHandler)
                await Task.Delay(BatchThrottleDelay, ct);
            networkCalls++;

            try
            {
                using var doc = useAccountEndpoint
                    ? await SendAccountGetJsonAsync(
                        cred,
                        "queryCountInfo",
                        new Dictionary<string, string> { ["gameMode"] = "sport", ["season"] = s },
                        ct)
                    : await QueryCountInfoAsync(cred, customerToken, "sport", s, ct);

                var payload = UnwrapPayload(doc.RootElement);
                var roles = new List<DashenRoleRankDto>();
                if (payload.HasValue)
                    ParseRoleRanksInto(payload.Value, roles, s);

                var rankedOrPlayed = roles.Where(r => r.IsRanked || r.Games > 0).ToList();
                var totalGames = rankedOrPlayed.Sum(r => r.Games);
                var totalWins = rankedOrPlayed.Sum(r => r.Wins);
                var winRate = totalGames > 0 ? Math.Round(totalWins * 100.0 / totalGames, 1) : 0;

                var snap = new CachedSeasonRankSnapshot
                {
                    Season = s,
                    HasData = rankedOrPlayed.Count > 0,
                    TotalGames = totalGames,
                    TotalWins = totalWins,
                    WinRate = winRate,
                    Roles = rankedOrPlayed.Select(r => new DashenSeasonRoleRankDto
                    {
                        RoleKey = r.RoleKey,
                        RoleName = r.RoleName,
                        CurrentRank = r.CurrentRank,
                        PeakRank = r.PeakRank,
                        IsRanked = r.IsRanked,
                        Games = r.Games,
                        Wins = r.Wins,
                        Losses = r.Losses,
                        WinRate = r.WinRate,
                        Kda = r.Kda
                    }).ToList(),
                    UpdatedUtc = DateTime.UtcNow
                };

                PutCachedSeasonRank(playerKey, s, snap);
                cacheChanged = true;
                resp.FetchedCount++;
                seasonItems.Add(ToSeasonRankItemDto(snap, fromCache: false));

                if (roles.Any(r => r.IsRanked))
                    SaveRolesToRankCache(customerToken, bnetId, roles, s, cacheEmptyNegative: false);
            }
            catch (DashenApiException ex) when (ex.StatusCode is 401 or 403 or 429)
            {
                resp.AbortedByRateLimit = true;
                resp.RemainingCount++;
                resp.Notice = $"已中止剩余赛季拉取：{ex.Message}";
            }
            catch (DashenApiException)
            {
                // 该赛季接口无记录（如 404），记为空快照避免重复请求历史空赛季
                var emptySnap = new CachedSeasonRankSnapshot
                {
                    Season = s,
                    HasData = false,
                    UpdatedUtc = DateTime.UtcNow
                };
                PutCachedSeasonRank(playerKey, s, emptySnap);
                cacheChanged = true;
                resp.FetchedCount++;
                seasonItems.Add(ToSeasonRankItemDto(emptySnap, fromCache: false));
            }
        }

        if (cacheChanged)
            SaveSeasonRankCacheToDisk();

        resp.Seasons = seasonItems;
        resp.CareerPeaks = ComputeCareerPeaks(seasonItems);
        if (string.IsNullOrWhiteSpace(resp.Notice) && req.CacheOnly && resp.RemainingCount > 0)
            resp.Notice = $"已加载 {resp.CacheHits} 个本地缓存赛季，尚有 {resp.RemainingCount} 个历史赛季可点击拉取（拉取后永久缓存）。";

        return resp;
    }

    private static DashenSeasonRankItemDto ToSeasonRankItemDto(CachedSeasonRankSnapshot snap, bool fromCache) => new()
    {
        Season = snap.Season,
        HasData = snap.HasData,
        FromCache = fromCache,
        TotalGames = snap.TotalGames,
        TotalWins = snap.TotalWins,
        WinRate = snap.WinRate,
        Roles = snap.Roles.Select(r => new DashenSeasonRoleRankDto
        {
            RoleKey = r.RoleKey,
            RoleName = r.RoleName,
            CurrentRank = r.CurrentRank,
            PeakRank = r.PeakRank,
            IsRanked = r.IsRanked,
            Games = r.Games,
            Wins = r.Wins,
            Losses = r.Losses,
            WinRate = r.WinRate,
            Kda = r.Kda
        }).ToList()
    };

    private static List<DashenCareerPeakRankDto> ComputeCareerPeaks(List<DashenSeasonRankItemDto> seasons)
    {
        var roleOrder = new (string Key, string Name)[]
        {
            ("tank", "重装"),
            ("damage", "输出"),
            ("support", "支援"),
            ("open", "6v6 开放职责")
        };

        var peaks = new List<DashenCareerPeakRankDto>(4);
        foreach (var (key, name) in roleOrder)
        {
            string bestRank = string.Empty;
            string bestSeason = string.Empty;
            int bestScore = 0;

            foreach (var s in seasons)
            {
                var role = s.Roles.FirstOrDefault(r => string.Equals(r.RoleKey, key, StringComparison.OrdinalIgnoreCase));
                if (role == null || !role.IsRanked) continue;
                var candidate = !string.IsNullOrWhiteSpace(role.PeakRank) && !string.Equals(role.PeakRank, "无", StringComparison.Ordinal)
                    ? role.PeakRank
                    : role.CurrentRank;
                var score = ComputeRankOrderScore(candidate);
                if (score > bestScore)
                {
                    bestScore = score;
                    bestRank = candidate;
                    bestSeason = s.Season;
                }
            }

            if (bestScore > 0)
            {
                peaks.Add(new DashenCareerPeakRankDto
                {
                    RoleKey = key,
                    RoleName = name,
                    PeakRank = bestRank,
                    PeakSeason = bestSeason
                });
            }
        }
        return peaks;
    }

    private CachedSeasonRankSnapshot? TryGetCachedSeasonRank(string playerKey, string season, bool isLatestSeason, bool forceRefresh)
    {
        if (forceRefresh && isLatestSeason) return null;
        lock (_seasonRankCacheLock)
        {
            if (!_seasonRankCache.TryGetValue(playerKey, out var bySeason)) return null;
            if (!bySeason.TryGetValue(season, out var snap)) return null;
            if (isLatestSeason && snap.UpdatedUtc + CurrentSeasonHistoryCacheTtl <= DateTime.UtcNow)
                return null;
            return snap;
        }
    }

    private void PutCachedSeasonRank(string playerKey, string season, CachedSeasonRankSnapshot snap)
    {
        lock (_seasonRankCacheLock)
        {
            if (!_seasonRankCache.TryGetValue(playerKey, out var bySeason))
            {
                bySeason = new Dictionary<string, CachedSeasonRankSnapshot>(StringComparer.OrdinalIgnoreCase);
                _seasonRankCache[playerKey] = bySeason;
            }
            bySeason[season] = snap;
        }
    }

    private void LoadSeasonRankCacheFromDisk()
    {
        if (!File.Exists(_seasonRankCachePath)) return;
        try
        {
            var json = File.ReadAllText(_seasonRankCachePath, Encoding.UTF8);
            var loaded = JsonSerializer.Deserialize<Dictionary<string, Dictionary<string, CachedSeasonRankSnapshot>>>(json);
            if (loaded == null) return;
            lock (_seasonRankCacheLock)
            {
                _seasonRankCache = new Dictionary<string, Dictionary<string, CachedSeasonRankSnapshot>>(StringComparer.OrdinalIgnoreCase);
                foreach (var (pk, map) in loaded)
                {
                    if (map == null) continue;
                    _seasonRankCache[pk] = new Dictionary<string, CachedSeasonRankSnapshot>(map, StringComparer.OrdinalIgnoreCase);
                }
            }
        }
        catch
        {
            // Ignore unreadable or corrupt season rank cache
        }
    }

    private void SaveSeasonRankCacheToDisk()
    {
        string json;
        lock (_seasonRankCacheLock)
        {
            json = JsonSerializer.Serialize(_seasonRankCache);
        }

        var tmp = _seasonRankCachePath + "." + Path.GetRandomFileName();
        try
        {
            File.WriteAllText(tmp, json, Encoding.UTF8);
            File.Move(tmp, _seasonRankCachePath, overwrite: true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Ignore transient IO failures
        }
        finally
        {
            try { File.Delete(tmp); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        }
    }

    private int ClearSeasonRankCache()
    {
        lock (_seasonRankCacheLock) _seasonRankCache.Clear();
        if (!File.Exists(_seasonRankCachePath)) return 0;
        try
        {
            File.Delete(_seasonRankCachePath);
            return 1;
        }
        catch
        {
            return 0;
        }
    }

    public void Dispose()
    {
        _http.Dispose();
        _gate.Dispose();
    }
}
