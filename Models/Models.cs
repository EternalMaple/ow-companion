using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace OwPotgManager.Models;

public sealed class AppSettings
{
    public string CustomVideoDir { get; set; } = string.Empty;
    public bool DismissFfmpegPrompt { get; set; } = false;
    public string IgnoredUpdateVersion { get; set; } = string.Empty;
    public string GitHubMirrorUrl { get; set; } = string.Empty;
    public string CustomFfmpegPath { get; set; } = string.Empty;
    public string DefaultExportDir { get; set; } = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
    public string NamingTemplate { get; set; } = "{hero}_{date}_{alias}";
    public bool DefaultTrimIntro { get; set; } = false;
    public double DefaultIntroSec { get; set; } = 5.2;
    public bool DefaultTrimOutro { get; set; } = true;
    public string DefaultOutroMode { get; set; } = "keep_logo"; // keep_logo | full
    public double DefaultOutroKeepLogoSec { get; set; } = 4.5;
    public double DefaultOutroFullSec { get; set; } = 7.4;
}

public sealed class VideoMetadata
{
    public string Alias { get; set; } = string.Empty;
    public string Hero { get; set; } = string.Empty;
    public string Map { get; set; } = string.Empty;
    public List<string> Tags { get; set; } = new();
    public bool Favorite { get; set; }
    public string Notes { get; set; } = string.Empty;
}

public sealed class VideoItem
{
    public string Id { get; set; } = string.Empty;
    public string FileName { get; set; } = string.Empty;
    public string FullPath { get; set; } = string.Empty;
    public long SizeBytes { get; set; }
    public DateTime LastModified { get; set; }
    public string DetectedHero { get; set; } = string.Empty;
    public string DetectedMap { get; set; } = string.Empty;
    public string DetectedDate { get; set; } = string.Empty;
    public string DetectedHighlightType { get; set; } = string.Empty;
    public DateTime CapturedAt { get; set; }
    public string SeasonId { get; set; } = string.Empty;
    public string SeasonLabel { get; set; } = string.Empty;
    public int? RawHeroId { get; set; }
    public int? RawMapId { get; set; }
    public string MetadataSource { get; set; } = string.Empty;
    public double DurationSec { get; set; }
    public VideoMetadata Metadata { get; set; } = new();
    public bool HasThumb { get; set; }
    public string MediaVersion { get; set; } = string.Empty;
}

public sealed class OverwatchStatus
{
    public string DocumentsPath { get; set; } = string.Empty;
    public string SettingsIniPath { get; set; } = string.Empty;
    public bool SettingsIniExists { get; set; }
    public string DefaultVideoPath { get; set; } = string.Empty;
    public string IniVideoPath { get; set; } = string.Empty;
    public string ActiveVideoPath { get; set; } = string.Empty;
    public bool VideoPathExists { get; set; }
    public int VideoCount { get; set; }
    public long TotalSizeBytes { get; set; }
    public bool IsGameRunning { get; set; }
    public bool FfmpegAvailable { get; set; }
    public string FfmpegPath { get; set; } = string.Empty;
    public string FfmpegSource { get; set; } = "none";
}

public sealed class StatusResponse
{
    public string AppVersion { get; set; } = string.Empty;
    public string AppEdition { get; set; } = "Lite";
    public List<VideoItem>? Videos { get; set; }
    public int? FilteredOutCount { get; set; }
    public OverwatchStatus Status { get; set; } = new();
    public AppSettings Settings { get; set; } = new();
    public IReadOnlyList<string> Heroes { get; set; } = Array.Empty<string>();
    public IReadOnlyList<string> Maps { get; set; } = Array.Empty<string>();
    public IReadOnlyList<string> PresetTags { get; set; } = Array.Empty<string>();
    public IReadOnlyList<SeasonOption> Seasons { get; set; } = Array.Empty<SeasonOption>();
}

public sealed record SeasonOption(string Id, string Label, string StartDate, string EndDate);

public sealed record UpdateInfo(
    string TagName,
    string Version,
    string Body,
    string AssetName,
    Uri DownloadUri,
    string AssetDigest,
    long AssetSize,
    string CurrentVersion,
    string Edition);

public sealed record FfmpegDownloadStatus
{
    public string State { get; init; } = "idle";
    public double ProgressPercent { get; init; }
    public long DownloadedBytes { get; init; }
    public long TotalBytes { get; init; }
    public double SpeedBytesPerSec { get; init; }
    public string SourceLabel { get; init; } = string.Empty;
    public string Message { get; init; } = string.Empty;
    public string InstalledPath { get; init; } = string.Empty;
    public string Error { get; init; } = string.Empty;
    public bool Available { get; init; }
    public string Path { get; init; } = string.Empty;
    public string Source { get; init; } = "none";
}

public sealed record UpdateStateResponse
{
    public string Status { get; init; } = "idle";
    public string CurrentVersion { get; init; } = string.Empty;
    public string Edition { get; init; } = string.Empty;
    public string LatestVersion { get; init; } = string.Empty;
    public string TagName { get; init; } = string.Empty;
    public string ReleaseNotes { get; init; } = string.Empty;
    public string AssetName { get; init; } = string.Empty;
    public long AssetSize { get; init; }
    public double ProgressPercent { get; init; }
    public long DownloadedBytes { get; init; }
    public long TotalBytes { get; init; }
    public double SpeedBytesPerSec { get; init; }
    public string SourceLabel { get; init; } = string.Empty;
    public string Message { get; init; } = string.Empty;
    public string Error { get; init; } = string.Empty;
    public string IgnoredVersion { get; init; } = string.Empty;
    public bool IsIgnored { get; init; }
}

public sealed class UpdateCheckResult
{
    public bool Ok { get; set; }
    public bool HasUpdate { get; set; }
    public string ReleaseNotes { get; set; } = string.Empty;
    public string AssetName { get; set; } = string.Empty;
    public long AssetSize { get; set; }
    public UpdateStateResponse? State { get; set; }
    public string CurrentVersion { get; set; } = string.Empty;
    public string Edition { get; set; } = string.Empty;
    public string LatestVersion { get; set; } = string.Empty;
    public string TagName { get; set; } = string.Empty;
    public string Message { get; set; } = string.Empty;
}

public sealed class UpdateMetadataRequest
{
    public string Id { get; set; } = string.Empty;
    public VideoMetadata Metadata { get; set; } = new();
}

public sealed class MigrateRequest
{
    public string TargetDir { get; set; } = string.Empty;
    public bool DeleteSource { get; set; }
    public bool ForceWhileRunning { get; set; }
}

public sealed class MigrateResult
{
    public bool Success { get; set; }
    public string Message { get; set; } = string.Empty;
    public string SourceDir { get; set; } = string.Empty;
    public string TargetDir { get; set; } = string.Empty;
    public string BackupIniPath { get; set; } = string.Empty;
    public int CopiedCount { get; set; }
    public int SkippedCount { get; set; }
    public int DeletedCount { get; set; }
}

public sealed class ExportRequest
{
    public string VideoId { get; set; } = string.Empty;
    public string Mode { get; set; } = "target_size"; // copy | wechat | bilibili | gif | target_size | custom
    public bool OutputToClipboard { get; set; } = true;
    public bool DeferClipboard { get; set; }
    public string OutputDir { get; set; } = string.Empty;
    public string OutputName { get; set; } = string.Empty;
    public bool Overwrite { get; set; }
    public string CustomResolution { get; set; } = "1080"; // orig | 1080 | 720 | 540
    public string CustomFps { get; set; } = "60"; // orig | 60 | 30
    public int CustomCrf { get; set; } = 23;
    public double? TargetSizeMb { get; set; }
    public bool Vertical9x16 { get; set; }
    public string VerticalStyle { get; set; } = "blur_bg"; // blur_bg | center_crop
    public bool BlurTopAuthor { get; set; }
    public bool BlurBottomBattleTag { get; set; }
    public string GifQuality { get; set; } = "balanced"; // fast | balanced | hd
    public double? TrimStartSec { get; set; }
    public double? TrimEndSec { get; set; }
    public double? TrimOutroSec { get; set; }
    public string AudioMode { get; set; } = "keep"; // keep | mute | normalize
    public double Speed { get; set; } = 1.0;
}

public sealed class ThumbFrameRequest
{
    public string VideoId { get; set; } = string.Empty;
    public double TimeSec { get; set; }
}

public sealed class VideoSnapshotRequest
{
    public string VideoId { get; set; } = string.Empty;
    public double TimeSec { get; set; }
    public bool CopyToClipboard { get; set; } = true;
    public string OutputDir { get; set; } = string.Empty;
}

public sealed class ConcatExportRequest
{
    public List<string> VideoIds { get; set; } = new();
    public string OutputName { get; set; } = string.Empty;
    public bool OutputToClipboard { get; set; } = true;
    public string OutputDir { get; set; } = string.Empty;
    public string CustomResolution { get; set; } = "1080"; // 1080 | 720
    public string CustomFps { get; set; } = "60"; // 60 | 30
    public int CustomCrf { get; set; } = 22;
    public double? TargetSizeMb { get; set; }
    public bool TrimIntro { get; set; } = true;
    public double IntroSec { get; set; } = 5.2;
    public bool TrimOutro { get; set; } = true;
    public double OutroSec { get; set; } = 4.5;
    public string AudioMode { get; set; } = "keep"; // keep | mute | normalize
}

public sealed class ExportJobStatus
{
    public string JobId { get; set; } = string.Empty;
    public string State { get; set; } = "running"; // running | completed | failed | cancelled
    public double ProgressPercent { get; set; }
    public string Message { get; set; } = string.Empty;
    public string OutputPath { get; set; } = string.Empty;
    public long SourceSizeBytes { get; set; }
    public long OutputSizeBytes { get; set; }
    public bool CopiedToClipboard { get; set; }
    public bool IsTempClipboardFile { get; set; }
}

public sealed class ClipboardExportRequest
{
    public List<string> JobIds { get; set; } = new();
}

public sealed class BatchDeleteRequest
{
    public List<string> Ids { get; set; } = new();
}

public sealed class BatchTagRequest
{
    public List<string> Ids { get; set; } = new();
    public string Tag { get; set; } = string.Empty;
}

public sealed class BatchMetaRequest
{
    public List<string> Ids { get; set; } = new();
    public bool? Favorite { get; set; }
    public string? Hero { get; set; }
    public string? Map { get; set; }
}

public sealed class BatchRenameItemDto
{
    public string Id { get; set; } = string.Empty;
    public string NewName { get; set; } = string.Empty;
}

public sealed class BatchRenameRequest
{
    public List<BatchRenameItemDto> Items { get; set; } = new();
    public bool PreserveTimestamps { get; set; } = true;
    public bool AllowSuffixOnConflict { get; set; } = true;
}

public sealed class BatchRenameResultItemDto
{
    public string OldId { get; set; } = string.Empty;
    public string NewId { get; set; } = string.Empty;
    public string Status { get; set; } = string.Empty; // renamed | skipped | failed
    public string Error { get; set; } = string.Empty;
}

public sealed class BatchRenameResponse
{
    public bool Ok { get; set; }
    public int Renamed { get; set; }
    public int Skipped { get; set; }
    public int Failed { get; set; }
    public List<BatchRenameResultItemDto> Results { get; set; } = new();
}

public sealed class SyncTimestampsRequest
{
    public List<string> Ids { get; set; } = new();
}

public sealed class SyncTimestampsResponse
{
    public bool Ok { get; set; }
    public int Updated { get; set; }
    public int Skipped { get; set; }
    public int Failed { get; set; }
}

public sealed class DuplicateVideoItemDto
{
    public string Id { get; set; } = string.Empty;
    public string FileName { get; set; } = string.Empty;
    public long SizeBytes { get; set; }
    public DateTime LastModified { get; set; }
    public string Hero { get; set; } = string.Empty;
    public string Map { get; set; } = string.Empty;
    public string Alias { get; set; } = string.Empty;
    public bool Favorite { get; set; }
}

public sealed class DuplicateVideoGroupDto
{
    public string Sha256 { get; set; } = string.Empty;
    public long SizeBytes { get; set; }
    public long WastedBytes { get; set; }
    public List<DuplicateVideoItemDto> Videos { get; set; } = new();
}

public sealed class DuplicateScanResponse
{
    public int TotalScanned { get; set; }
    public int DuplicateGroupCount { get; set; }
    public int ExtraFileCount { get; set; }
    public long TotalWastedBytes { get; set; }
    public List<DuplicateVideoGroupDto> Groups { get; set; } = new();
}

public sealed class CacheInfoResponse
{
    public int ThumbCount { get; set; }
    public long ThumbSizeBytes { get; set; }
}

public sealed class MovieExportConfig
{
    public string IniPath { get; set; } = string.Empty;
    public bool IniExists { get; set; }
    public bool IsGameRunning { get; set; }
    public string VideoPath { get; set; } = string.Empty;
    public string Height { get; set; } = string.Empty;
    public string Fps { get; set; } = string.Empty;
    public string Quality { get; set; } = string.Empty;
    public string SuperSample { get; set; } = string.Empty;
    public string Type { get; set; } = string.Empty;
    public string UseHardware { get; set; } = string.Empty;
}

public sealed class SaveMovieExportResult
{
    public bool Success { get; set; }
    public string Message { get; set; } = string.Empty;
    public string BackupIniPath { get; set; } = string.Empty;
    public MovieExportConfig Config { get; set; } = new();
}

public sealed class HeroControlEntry
{
    public string Hero { get; set; } = string.Empty;
    public double? Sensitivity { get; set; }
    public double? ScopedSensitivity { get; set; }
    public string CrosshairNote { get; set; } = string.Empty;
    public string KeybindNote { get; set; } = string.Empty;
}

public sealed class AccountControlMemo
{
    public string Id { get; set; } = string.Empty;
    public string AccountName { get; set; } = string.Empty;
    public string BattleTag { get; set; } = string.Empty;
    public int MouseDpi { get; set; } = 800;
    public double GlobalSensitivity { get; set; } = 4.0;
    public double? ScopedSensitivity { get; set; }
    public string CrosshairType { get; set; } = "十字准星";
    public string CrosshairColor { get; set; } = "绿色";
    public string CrosshairThickness { get; set; } = "1";
    public string CrosshairLength { get; set; } = "6";
    public string CrosshairGap { get; set; } = "4";
    public string CrosshairOpacity { get; set; } = "80";
    public string CrosshairDotSize { get; set; } = "2";
    public string GeneralNotes { get; set; } = string.Empty;
    public List<HeroControlEntry> HeroOverrides { get; set; } = new();
    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
}

public sealed class ImportControlMemosRequest
{
    public List<AccountControlMemo> Memos { get; set; } = new();
}

public sealed class AutoCutRequest
{
    public string VideoId { get; set; } = string.Empty;
}

public sealed class AutoCutResult
{
    public double DurationSec { get; set; }
    public double IntroEndSec { get; set; }
    public double OutroStartSec { get; set; }
    public double OutroLogoEndSec { get; set; }
    public double OutroKeepLogoTrimSec { get; set; }
    public double OutroFullTrimSec { get; set; }
    public bool DetectedIntro { get; set; }
    public bool DetectedOutro { get; set; }
    public string Message { get; set; } = string.Empty;
}

internal sealed class FlexibleStringConverter : JsonConverter<string>
{
    public override string Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) =>
        reader.TokenType switch
        {
            JsonTokenType.String => reader.GetString() ?? string.Empty,
            JsonTokenType.Number => reader.TryGetInt64(out var l)
                ? l.ToString(CultureInfo.InvariantCulture)
                : reader.GetDouble().ToString(CultureInfo.InvariantCulture),
            JsonTokenType.True => "true",
            JsonTokenType.False => "false",
            JsonTokenType.Null => string.Empty,
            _ => throw new JsonException()
        };

    public override void Write(Utf8JsonWriter writer, string value, JsonSerializerOptions options) =>
        writer.WriteStringValue(value ?? string.Empty);
}

internal sealed class FlexibleNullableIntConverter : JsonConverter<int>
{
    public override int Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        if (reader.TokenType == JsonTokenType.Number && reader.TryGetInt32(out var n)) return n;
        if (reader.TokenType == JsonTokenType.String)
        {
            var s = reader.GetString()?.Trim();
            if (string.IsNullOrEmpty(s)) return 0;
            if (int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed)) return parsed;
        }
        return 0;
    }

    public override void Write(Utf8JsonWriter writer, int value, JsonSerializerOptions options) =>
        writer.WriteNumberValue(value);
}

public sealed class DashenCredential
{
    public string RoleId { get; set; } = string.Empty;
    public string Token { get; set; } = string.Empty;
    public int Dts { get; set; } = 2026;
    public int Server { get; set; } = 1;
    public string SavedBattleTag { get; set; } = string.Empty;
    public string SelfCustomerToken { get; set; } = string.Empty;
    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
}

public sealed class DashenAuthStatusResponse
{
    public bool Authorized { get; set; }
    public string RoleId { get; set; } = string.Empty;
    public int Server { get; set; } = 1;
    public int Dts { get; set; } = 2026;
    public string SavedBattleTag { get; set; } = string.Empty;
    public bool HasSelfCustomerToken { get; set; }
    public bool Blocked403 { get; set; }
    public int CooldownRemainingSec { get; set; }
}

public sealed class DashenManualAuthRequest
{
    public string RoleId { get; set; } = string.Empty;
    public string Token { get; set; } = string.Empty;
    [JsonConverter(typeof(FlexibleNullableIntConverter))]
    public int Dts { get; set; } = 2026;
    [JsonConverter(typeof(FlexibleNullableIntConverter))]
    public int Server { get; set; } = 1;
    public string SavedBattleTag { get; set; } = string.Empty;
}

public sealed class DashenPlayerRequest
{
    public string BattleTag { get; set; } = string.Empty;
    public string CustomerToken { get; set; } = string.Empty;
    public string GameMode { get; set; } = "sport"; // sport | leisure
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Season { get; set; } = string.Empty;
    public int Page { get; set; } = 1;
    public bool Self { get; set; }
    public bool Refresh { get; set; }
}

public sealed class DashenPlayerWindowRequest
{
    public string CustomerToken { get; set; } = string.Empty;
    public string BattleTag { get; set; } = string.Empty;
    public string GameMode { get; set; } = "sport";
    [JsonConverter(typeof(FlexibleStringConverter))]
    public string Season { get; set; } = string.Empty;
}

public sealed class DashenMatchRankTargetDto
{
    public string CustomerToken { get; set; } = string.Empty;
    public string BnetId { get; set; } = string.Empty;
    public string RoleName { get; set; } = string.Empty;
    public string HeroName { get; set; } = string.Empty;
}

public sealed class DashenMatchRanksRequest
{
    public string MatchId { get; set; } = string.Empty;
    public string GameMode { get; set; } = "sport";
    public bool Is6v6OrOpen { get; set; }
    public List<DashenMatchRankTargetDto> Players { get; set; } = new();
}

public sealed class DashenResolvedRankDto
{
    public string RankText { get; set; } = string.Empty;
    public string RankSeason { get; set; } = string.Empty;
    public string RankRoleName { get; set; } = string.Empty;
    public bool IsRanked { get; set; }
}

public sealed class DashenMatchRanksResponse
{
    public Dictionary<string, DashenResolvedRankDto> Ranks { get; set; } = new();
    public int FromCacheCount { get; set; }
    public int FetchedCount { get; set; }
    public string Notice { get; set; } = string.Empty;
}

public sealed class DashenRoleRankDto
{
    public string RoleKey { get; set; } = string.Empty; // tank | damage | support | open
    public string RoleName { get; set; } = string.Empty;
    public string CurrentRank { get; set; } = "未定级";
    public string PeakRank { get; set; } = "无";
    public bool IsRanked { get; set; }
    public string RankSeason { get; set; } = string.Empty;
    public string CoreLabel { get; set; } = string.Empty;
    public int Games { get; set; }
    public int Wins { get; set; }
    public int Losses { get; set; }
    public double WinRate { get; set; }
    public double Kda { get; set; }
    public int MaxWinStreak { get; set; }
    public int CoreCount { get; set; }
    public double AveKill { get; set; }
    public double AveDeath { get; set; }
    public double AveHeroDamage { get; set; }
    public double AveFinalHit { get; set; }
    public List<string> FrequentHeroNames { get; set; } = new();
}

public sealed class DashenSeasonSummaryDto
{
    public string QueueSource { get; set; } = string.Empty;
    public int MatchSum { get; set; }
    public int WinSum { get; set; }
    public int LossSum { get; set; }
    public double WinRate { get; set; }
    public double AveKill { get; set; }
    public double AveAssist { get; set; }
    public double AveDeath { get; set; }
    public double AveHeroDamage { get; set; }
    public double AveCure { get; set; }
    public double AveResistDamage { get; set; }
    public double AveFinalHit { get; set; }
    public double AveIndividualKill { get; set; }
    public double ServerKill { get; set; }
    public double ServerDeath { get; set; }
    public double ServerDamage { get; set; }
    public double ServerCure { get; set; }
    public double ServerResistDamage { get; set; }
    public int MaxKill { get; set; }
    public long MaxDamage { get; set; }
    public long MaxCure { get; set; }
    public long MaxResistDamage { get; set; }
}

public sealed class DashenRecentFormDto
{
    public string RoleName { get; set; } = string.Empty;
    public double WinRate { get; set; }
    public double AveKill { get; set; }
    public double AveAssist { get; set; }
    public double AveDamage { get; set; }
    public double AveCure { get; set; }
    public double AveResistDamage { get; set; }
}

public sealed class DashenFrequentHeroDto
{
    public string HeroGuid { get; set; } = string.Empty;
    public string HeroName { get; set; } = string.Empty;
    public string RoleName { get; set; } = string.Empty;
}

public sealed class DashenProvinceRankDto
{
    public string Province { get; set; } = string.Empty;
    public string AreaName { get; set; } = string.Empty;
    public string HeroName { get; set; } = string.Empty;
    public int RankNum { get; set; }
    public int Score { get; set; }
    public string Title { get; set; } = string.Empty;
}

public sealed class DashenHeroSwapDto
{
    public string HeroName { get; set; } = string.Empty;
    public int UseTimeSec { get; set; }
    public double UseTimeRate { get; set; }
    public int Kills { get; set; }
    public int Assists { get; set; }
    public int Deaths { get; set; }
    public int FinalHits { get; set; }
    public int HeroDamage { get; set; }
    public int Healing { get; set; }
    public int ResistDamage { get; set; }
    public double WeaponAccuracy { get; set; }
    public double CritAccuracy { get; set; }
}

public sealed class DashenPerkDto
{
    public string Guid { get; set; } = string.Empty;
    public int Level { get; set; }
    public string Name { get; set; } = string.Empty;
}

public sealed class DashenHeroStatDto
{
    public string QueueType { get; set; } = "all";
    public string HeroName { get; set; } = string.Empty;
    public string RoleName { get; set; } = string.Empty;
    public string IconUrl { get; set; } = string.Empty;
    public int HeroLevel { get; set; }
    public string HeroRankText { get; set; } = string.Empty;
    public int HeroRankScore { get; set; }
    public int Games { get; set; }
    public int Wins { get; set; }
    public double WinRate { get; set; }
    public int PlayTimeSec { get; set; }
    public int Kills { get; set; }
    public int Assists { get; set; }
    public int Deaths { get; set; }
    public int FinalHits { get; set; }
    public long HeroDamage { get; set; }
    public long Healing { get; set; }
    public long ResistDamage { get; set; }
    public double AveKills { get; set; }
    public double AveAssists { get; set; }
    public double AveDeaths { get; set; }
    public double AveFinalHits { get; set; }
    public double AveHeroDamage { get; set; }
    public double AveHealing { get; set; }
    public double AveResistDamage { get; set; }
    public double Per10Kills { get; set; }
    public double Per10Assists { get; set; }
    public double Per10Deaths { get; set; }
    public double Per10FinalHits { get; set; }
    public double Per10HeroDamage { get; set; }
    public double Per10Healing { get; set; }
    public double Per10ResistDamage { get; set; }
    public double WeaponAccuracy { get; set; }
    public double CritAccuracy { get; set; }
}

public sealed class DashenMatchSummaryDto
{
    public string MatchId { get; set; } = string.Empty;
    public string Result { get; set; } = "unknown"; // win | loss | draw | unknown
    public string ResultText { get; set; } = "未知";
    public string GameMode { get; set; } = "sport";
    public string GameModeZh { get; set; } = "竞技比赛";
    public string InstanceTypeZh { get; set; } = string.Empty;
    public string MapName { get; set; } = string.Empty;
    public string MapModeZh { get; set; } = string.Empty;
    public string HeroName { get; set; } = string.Empty;
    public string HeroIcon { get; set; } = string.Empty;
    public string RoleName { get; set; } = string.Empty;
    public string RankText { get; set; } = string.Empty;
    public int TeamScore { get; set; }
    public int OpponentScore { get; set; }
    public int Kills { get; set; }
    public int Deaths { get; set; }
    public int Assists { get; set; }
    public int FinalHits { get; set; }
    public int HeroDamage { get; set; }
    public int Healing { get; set; }
    public int ResistDamage { get; set; }
    public int DamageTaken { get; set; }
    public int HealingTaken { get; set; }
    public long BeginTs { get; set; }
    public int DurationSec { get; set; }
    public bool KillMax { get; set; }
    public bool HeroDamageMax { get; set; }
    public bool CureMax { get; set; }
    public bool ResistDamageMax { get; set; }
}

public sealed class DashenPlayerOverview
{
    public string BattleTag { get; set; } = string.Empty;
    public string BnetId { get; set; } = string.Empty;
    public string CustomerToken { get; set; } = string.Empty;
    public string IconUrl { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public string TitleIconUrl { get; set; } = string.Empty;
    public string Level { get; set; } = string.Empty;
    public string EndorsementLevel { get; set; } = string.Empty;
    public string GameTimeText { get; set; } = string.Empty;
    public int HonorReceived { get; set; }
    public int HonorSent { get; set; }
    public int ReportedCount { get; set; }
    public string HonorComment { get; set; } = string.Empty;
    public string HonorUpdatedDate { get; set; } = string.Empty;
    public string Season { get; set; } = string.Empty;
    public string RankFallbackSeason { get; set; } = string.Empty;
    public string GameMode { get; set; } = "sport";
    public bool HasMore { get; set; }
    public bool FromCache { get; set; }
    public string Notice { get; set; } = string.Empty;
    public DashenSeasonSummaryDto? Summary { get; set; }
    public Dictionary<string, DashenSeasonSummaryDto> QueueSummaries { get; set; } = new();
    public DashenRecentFormDto? RecentForm { get; set; }
    public List<DashenFrequentHeroDto> FrequentHeroes { get; set; } = new();
    public List<DashenProvinceRankDto> ProvinceRanks { get; set; } = new();
    public Dictionary<string, int> SocialStats { get; set; } = new();
    public List<DashenRoleRankDto> RoleRanks { get; set; } = new();
    public List<DashenHeroStatDto> HeroStats { get; set; } = new();
    public List<DashenMatchSummaryDto> Matches { get; set; } = new();
}

public sealed class DashenMatchPlayerDto
{
    public string BattleTag { get; set; } = string.Empty;
    public string BnetId { get; set; } = string.Empty;
    public string CustomerToken { get; set; } = string.Empty;
    public string Team { get; set; } = string.Empty; // ally | enemy
    public string HeroName { get; set; } = string.Empty;
    public string HeroIcon { get; set; } = string.Empty;
    public string RoleName { get; set; } = string.Empty;
    public string RankText { get; set; } = "未定级";
    public string RankSeason { get; set; } = string.Empty;
    public string RankRoleName { get; set; } = string.Empty;
    public bool IsRanked { get; set; }
    public int Kills { get; set; }
    public int Deaths { get; set; }
    public int Assists { get; set; }
    public int FinalHits { get; set; }
    public int HeroDamage { get; set; }
    public int Healing { get; set; }
    public int ResistDamage { get; set; }
    public int DamageTaken { get; set; }
    public int HealingTaken { get; set; }
    public int ObjectiveTimeSec { get; set; }
    public bool IsSelf { get; set; }
    public bool KillMax { get; set; }
    public bool HeroDamageMax { get; set; }
    public bool CureMax { get; set; }
    public bool ResistDamageMax { get; set; }
    public List<DashenPerkDto> Perks { get; set; } = new();
    public List<string> FriendBnetIds { get; set; } = new();
    public int PartyGroup { get; set; }
    public int EndorsedCount { get; set; }
    public int EncounterCount { get; set; }
    public string EncounterSummaryText { get; set; } = string.Empty;
}

public sealed class DashenMatchDetailResponse
{
    public string MatchId { get; set; } = string.Empty;
    public string MapName { get; set; } = string.Empty;
    public string GameMode { get; set; } = "sport";
    public string GameModeZh { get; set; } = "竞技比赛";
    public string ResultText { get; set; } = string.Empty;
    public int TeamScore { get; set; }
    public int OpponentScore { get; set; }
    public string RankRangeText { get; set; } = string.Empty;
    public long BeginTs { get; set; }
    public int DurationSec { get; set; }
    public bool FromCache { get; set; }
    public List<string> TeamBanHeroes { get; set; } = new();
    public List<string> EnemyBanHeroes { get; set; } = new();
    public List<DashenHeroSwapDto> SelfHeroSwaps { get; set; } = new();
    public List<DashenMatchPlayerDto> Allies { get; set; } = new();
    public List<DashenMatchPlayerDto> Enemies { get; set; } = new();
}

public sealed class DashenFriendDto
{
    public string BattleTag { get; set; } = string.Empty;
    public string BnetId { get; set; } = string.Empty;
    public string CustomerToken { get; set; } = string.Empty;
    public string IconUrl { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public string RankText { get; set; } = string.Empty;
    public bool IsRanked { get; set; }
    public int MatchCount { get; set; }
    public int WinCount { get; set; }
    public double WinRate { get; set; }
    public int PlayTimeSec { get; set; }
    public int MaxWinningStreak { get; set; }
}

public sealed class DashenFriendsResponse
{
    public int Season { get; set; }
    public string Mode { get; set; } = "SportPreset";
    public string SortKey { get; set; } = "match_cnt";
    public bool FromCache { get; set; }
    public List<DashenFriendDto> Friends { get; set; } = new();
    public List<DashenFriendAwardDto> Awards { get; set; } = new();
}

public sealed class DashenFriendAwardDto
{
    public string AwardKey { get; set; } = string.Empty;
    public string AwardTitle { get; set; } = string.Empty;
    public string BattleTag { get; set; } = string.Empty;
    public string BnetId { get; set; } = string.Empty;
    public string CustomerToken { get; set; } = string.Empty;
    public string IconUrl { get; set; } = string.Empty;
    public string ValueText { get; set; } = string.Empty;
}

public sealed class DashenShareDailyDto
{
    public string Date { get; set; } = string.Empty;
    public int Wins { get; set; }
    public int Losses { get; set; }
    public int Draws { get; set; }
    public int Total { get; set; }
    public double WinRate { get; set; }
}

public sealed class DashenShareHeroTopDto
{
    public string HeroName { get; set; } = string.Empty;
    public string HeroIcon { get; set; } = string.Empty;
    public string RoleName { get; set; } = string.Empty;
    public int Games { get; set; }
    public int Wins { get; set; }
    public int PlayTimeSec { get; set; }
    public double WinRate { get; set; }
    public double AveKills { get; set; }
    public double AveDeaths { get; set; }
    public double AveDamage { get; set; }
    public double AveHealing { get; set; }
}

public sealed class DashenSharePartnerDto
{
    public string BattleTag { get; set; } = string.Empty;
    public string BnetId { get; set; } = string.Empty;
    public string CustomerToken { get; set; } = string.Empty;
    public string IconUrl { get; set; } = string.Empty;
    public int Games { get; set; }
    public int Wins { get; set; }
    public int Losses { get; set; }
    public double WinRate { get; set; }
}

public sealed class DashenShareTeamSizeDto
{
    public string SizeLabel { get; set; } = string.Empty;
    public int Size { get; set; }
    public int Games { get; set; }
    public int Wins { get; set; }
    public double WinRate { get; set; }
}

public sealed class DashenShareRatingDistDto
{
    public string Label { get; set; } = string.Empty;
    public int Count { get; set; }
    public double Rate { get; set; }
}

public sealed class DashenShareReportResponse
{
    public string GameMode { get; set; } = "sport";
    public string RoleType { get; set; } = "preset";
    public string TimeType { get; set; } = "sevenDays";
    public string DateRange { get; set; } = string.Empty;
    public string BattleTag { get; set; } = string.Empty;
    public string IconUrl { get; set; } = string.Empty;
    public int TotalGames { get; set; }
    public int GameTimeSec { get; set; }
    public int Wins { get; set; }
    public int Losses { get; set; }
    public double WinRate { get; set; }
    public double AveKills { get; set; }
    public double AveDeaths { get; set; }
    public double AveAssists { get; set; }
    public double AveDamage { get; set; }
    public double AveHealing { get; set; }
    public double AveResistDamage { get; set; }
    public bool FromCache { get; set; }
    public string Notice { get; set; } = string.Empty;
    public List<DashenShareDailyDto> Daily { get; set; } = new();
    public List<DashenShareHeroTopDto> HeroTop3 { get; set; } = new();
    public List<DashenSharePartnerDto> BestPartners { get; set; } = new();
    public List<DashenSharePartnerDto> WorstPartners { get; set; } = new();
    public List<DashenShareTeamSizeDto> TeamSizes { get; set; } = new();
    public List<DashenShareRatingDistDto> RatingDist { get; set; } = new();
}

public sealed class DashenHeroBillboardItemDto
{
    public string HeroGuid { get; set; } = string.Empty;
    public string HeroName { get; set; } = string.Empty;
    public string HeroIcon { get; set; } = string.Empty;
    public string RoleName { get; set; } = string.Empty;
    public int RankNum { get; set; }
    public int Score { get; set; }
    public string RankTitle { get; set; } = string.Empty;
    public string AreaName { get; set; } = string.Empty;
    public double WinRate { get; set; }
    public int Games { get; set; }
    public string UpdatedAtText { get; set; } = string.Empty;
}

public sealed class DashenHeroBillboardResponse
{
    public string CustomerToken { get; set; } = string.Empty;
    public bool FromCache { get; set; }
    public string Notice { get; set; } = string.Empty;
    public List<DashenHeroBillboardItemDto> Items { get; set; } = new();
}

public sealed class DashenProvinceRankEntryDto
{
    public int RankNum { get; set; }
    public string BattleTag { get; set; } = string.Empty;
    public string BnetId { get; set; } = string.Empty;
    public string CustomerToken { get; set; } = string.Empty;
    public string IconUrl { get; set; } = string.Empty;
    public string HeroName { get; set; } = string.Empty;
    public string HeroIcon { get; set; } = string.Empty;
    public int Score { get; set; }
    public string AreaName { get; set; } = string.Empty;
    public string RankText { get; set; } = string.Empty;
    public double WinRate { get; set; }
    public int Games { get; set; }
}

public sealed class DashenProvinceRankResponse
{
    public string Province { get; set; } = string.Empty;
    public string RoleType { get; set; } = "preset";
    public bool FromCache { get; set; }
    public string Notice { get; set; } = string.Empty;
    public DashenProvinceRankEntryDto? SelfEntry { get; set; }
    public List<DashenProvinceRankEntryDto> Entries { get; set; } = new();
}

public sealed class DashenEncounterSummaryDto
{
    public string BnetId { get; set; } = string.Empty;
    public string BattleTag { get; set; } = string.Empty;
    public string CustomerToken { get; set; } = string.Empty;
    public int TotalMatches { get; set; }
    public int AllyGames { get; set; }
    public int AllyWins { get; set; }
    public int AllyLosses { get; set; }
    public int EnemyGames { get; set; }
    public int EnemyWins { get; set; }
    public int EnemyLosses { get; set; }
    public long LastSeenTs { get; set; }
    public string LastMapName { get; set; } = string.Empty;
}

public sealed class DashenBookmarkDto
{
    public string Id { get; set; } = string.Empty;
    public string BattleTag { get; set; } = string.Empty;
    public string CustomerToken { get; set; } = string.Empty;
    public string BnetId { get; set; } = string.Empty;
    public string Note { get; set; } = string.Empty;
    public DateTime AddedAt { get; set; } = DateTime.UtcNow;
}

public sealed class VideoProbeInfo
{
    public bool Available { get; set; }
    public double DurationSec { get; set; }
    public int Width { get; set; }
    public int Height { get; set; }
    public double Fps { get; set; }
    public int BitrateKbps { get; set; }
    public string VideoCodec { get; set; } = string.Empty;
    public string AudioCodec { get; set; } = string.Empty;
    public bool HasAudio { get; set; }
    public long FileSizeBytes { get; set; }
    public string Message { get; set; } = string.Empty;
}

public sealed class DashenMatchNoteDto
{
    public string MatchId { get; set; } = string.Empty;
    public string Note { get; set; } = string.Empty;
    public List<string> Tags { get; set; } = new();
    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
}

public sealed class SaveMatchNoteRequest
{
    public string MatchId { get; set; } = string.Empty;
    public string Note { get; set; } = string.Empty;
    public List<string>? Tags { get; set; }
}

public sealed class MetadataBackupPayload
{
    public int SchemaVersion { get; set; } = 1;
    public DateTime ExportedAt { get; set; } = DateTime.UtcNow;
    public Dictionary<string, VideoMetadata> Videos { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public List<DashenBookmarkDto> Bookmarks { get; set; } = new();
    public Dictionary<string, DashenMatchNoteDto>? MatchNotes { get; set; }
}

public sealed class DashenLocalGroupStatDto
{
    public string Key { get; set; } = string.Empty;
    public string Label { get; set; } = string.Empty;
    public string SubLabel { get; set; } = string.Empty;
    public int Games { get; set; }
    public int Wins { get; set; }
    public int Losses { get; set; }
    public int Draws { get; set; }
    public double WinRate { get; set; }
    public double AvgKills { get; set; }
    public double AvgDeaths { get; set; }
    public double AvgDamage { get; set; }
    public double AvgHealing { get; set; }
}

public sealed class DashenBanStatDto
{
    public string HeroName { get; set; } = string.Empty;
    public string RoleName { get; set; } = string.Empty;
    public int TotalBans { get; set; }
    public int TeamBans { get; set; }
    public int EnemyBans { get; set; }
    public double BanRate { get; set; }
}

public sealed class DashenLocalTrendPointDto
{
    public string MatchId { get; set; } = string.Empty;
    public long BeginTs { get; set; }
    public string MapName { get; set; } = string.Empty;
    public string HeroName { get; set; } = string.Empty;
    public string Result { get; set; } = "unknown";
    public int Kills { get; set; }
    public int Deaths { get; set; }
    public int Assists { get; set; }
    public int NetDelta { get; set; }
}

public sealed class DashenLocalRecordDto
{
    public string Key { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public string ValueText { get; set; } = string.Empty;
    public long NumericValue { get; set; }
    public string HeroName { get; set; } = string.Empty;
    public string MapName { get; set; } = string.Empty;
    public string Result { get; set; } = "unknown";
    public string MatchId { get; set; } = string.Empty;
    public long BeginTs { get; set; }
}

public sealed class DashenLocalAnalyticsResponse
{
    public int TotalCachedMatches { get; set; }
    public int SelfMatches { get; set; }
    public int Wins { get; set; }
    public int Losses { get; set; }
    public int Draws { get; set; }
    public double WinRate { get; set; }
    public int BanEnabledMatches { get; set; }
    public List<DashenLocalGroupStatDto> Maps { get; set; } = new();
    public List<DashenLocalGroupStatDto> Heroes { get; set; } = new();
    public List<DashenLocalGroupStatDto> PartySizes { get; set; } = new();
    public List<DashenLocalGroupStatDto> TimeBuckets { get; set; } = new();
    public List<DashenBanStatDto> TopBannedHeroes { get; set; } = new();
    public List<DashenLocalTrendPointDto> RecentTrend { get; set; } = new();
    public List<DashenLocalRecordDto> Records { get; set; } = new();
    public string Notice { get; set; } = string.Empty;
}

public sealed class DashenSeasonRanksRequest
{
    public string BattleTag { get; set; } = string.Empty;
    public string CustomerToken { get; set; } = string.Empty;
    public string BnetId { get; set; } = string.Empty;
    public bool Self { get; set; }
    public List<string>? Seasons { get; set; }
    public bool Refresh { get; set; }
    public bool CacheOnly { get; set; }
}

public sealed class DashenSeasonRoleRankDto
{
    public string RoleKey { get; set; } = string.Empty;
    public string RoleName { get; set; } = string.Empty;
    public string CurrentRank { get; set; } = "未定级";
    public string PeakRank { get; set; } = "无";
    public bool IsRanked { get; set; }
    public int Games { get; set; }
    public int Wins { get; set; }
    public int Losses { get; set; }
    public double WinRate { get; set; }
    public double Kda { get; set; }
}

public sealed class DashenSeasonRankItemDto
{
    public string Season { get; set; } = string.Empty;
    public bool HasData { get; set; }
    public bool FromCache { get; set; }
    public int TotalGames { get; set; }
    public int TotalWins { get; set; }
    public double WinRate { get; set; }
    public List<DashenSeasonRoleRankDto> Roles { get; set; } = new();
}

public sealed class DashenCareerPeakRankDto
{
    public string RoleKey { get; set; } = string.Empty;
    public string RoleName { get; set; } = string.Empty;
    public string PeakRank { get; set; } = string.Empty;
    public string PeakSeason { get; set; } = string.Empty;
}

public sealed class DashenSeasonRanksResponse
{
    public string BattleTag { get; set; } = string.Empty;
    public string CustomerToken { get; set; } = string.Empty;
    public string BnetId { get; set; } = string.Empty;
    public int CacheHits { get; set; }
    public int FetchedCount { get; set; }
    public int RemainingCount { get; set; }
    public bool AbortedByRateLimit { get; set; }
    public string Notice { get; set; } = string.Empty;
    public List<DashenCareerPeakRankDto> CareerPeaks { get; set; } = new();
    public List<DashenSeasonRankItemDto> Seasons { get; set; } = new();
}
