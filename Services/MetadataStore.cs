using System.Text.Json;
using OwPotgManager.Models;

namespace OwPotgManager.Services;

public sealed class MetadataStore
{
    private readonly object _lock = new();
    private readonly string _dataDir;
    private readonly string _settingsPath;
    private readonly string _metadataPath;
    private readonly string _controlMemosPath;
    private readonly string _bookmarksPath;
    private readonly string _matchNotesPath;
    private readonly string _thumbCacheDir;
    private static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = true };

    private AppSettings _settings;
    private Dictionary<string, VideoMetadata> _metadata;
    private List<AccountControlMemo> _controlMemos;
    private List<DashenBookmarkDto> _bookmarks;
    private Dictionary<string, DashenMatchNoteDto> _matchNotes;

    public MetadataStore(string? customDataDir = null)
    {
        _dataDir = customDataDir ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "OwPotgManager");
        Directory.CreateDirectory(_dataDir);

        _settingsPath = Path.Combine(_dataDir, "settings.json");
        _metadataPath = Path.Combine(_dataDir, "metadata.json");
        _controlMemosPath = Path.Combine(_dataDir, "control-memos.json");
        _bookmarksPath = Path.Combine(_dataDir, "stats-bookmarks.json");
        _matchNotesPath = Path.Combine(_dataDir, "match-notes.json");
        _thumbCacheDir = Path.Combine(_dataDir, "thumbs");
        Directory.CreateDirectory(_thumbCacheDir);

        _settings = LoadJson<AppSettings>(_settingsPath) ?? new AppSettings();
        var loaded = LoadJson<Dictionary<string, VideoMetadata>>(_metadataPath);
        _metadata = loaded != null
            ? new Dictionary<string, VideoMetadata>(loaded, StringComparer.OrdinalIgnoreCase)
            : new Dictionary<string, VideoMetadata>(StringComparer.OrdinalIgnoreCase);
        _controlMemos = LoadJson<List<AccountControlMemo>>(_controlMemosPath) ?? new List<AccountControlMemo>();
        _bookmarks = LoadJson<List<DashenBookmarkDto>>(_bookmarksPath) ?? new List<DashenBookmarkDto>();
        var loadedMatchNotes = LoadJson<Dictionary<string, DashenMatchNoteDto>>(_matchNotesPath);
        _matchNotes = loadedMatchNotes != null
            ? new Dictionary<string, DashenMatchNoteDto>(loadedMatchNotes, StringComparer.Ordinal)
            : new Dictionary<string, DashenMatchNoteDto>(StringComparer.Ordinal);
    }

    public string ThumbCacheDir => _thumbCacheDir;

    public AppSettings GetSettings()
    {
        lock (_lock)
        {
            return new AppSettings
            {
                CustomVideoDir = _settings.CustomVideoDir,
                CustomFfmpegPath = _settings.CustomFfmpegPath,
                DismissFfmpegPrompt = _settings.DismissFfmpegPrompt,
                IgnoredUpdateVersion = _settings.IgnoredUpdateVersion ?? string.Empty,
                GitHubMirrorUrl = _settings.GitHubMirrorUrl?.Trim() ?? string.Empty,
                DefaultExportDir = string.IsNullOrWhiteSpace(_settings.DefaultExportDir)
                    ? Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory)
                    : _settings.DefaultExportDir,
                NamingTemplate = string.IsNullOrWhiteSpace(_settings.NamingTemplate)
                    ? "{hero}_{date}_{alias}"
                    : _settings.NamingTemplate,
                DefaultTrimIntro = _settings.DefaultTrimIntro,
                DefaultIntroSec = _settings.DefaultIntroSec >= 0 ? _settings.DefaultIntroSec : 5.2,
                DefaultTrimOutro = _settings.DefaultTrimOutro,
                DefaultOutroMode = string.Equals(_settings.DefaultOutroMode, "full", StringComparison.OrdinalIgnoreCase)
                    ? "full"
                    : "keep_logo",
                DefaultOutroKeepLogoSec = _settings.DefaultOutroKeepLogoSec >= 0 ? _settings.DefaultOutroKeepLogoSec : 4.5,
                DefaultOutroFullSec = _settings.DefaultOutroFullSec >= 0 ? _settings.DefaultOutroFullSec : 7.4
            };
        }
    }

    public void SaveSettings(AppSettings updated)
    {
        lock (_lock)
        {
            SaveJson(_settingsPath, updated);
            _settings = updated;
        }
    }

    public void SaveGeneralSettings(AppSettings settings)
    {
        lock (_lock)
        {
            settings.DismissFfmpegPrompt = _settings.DismissFfmpegPrompt;
            settings.IgnoredUpdateVersion = _settings.IgnoredUpdateVersion;
            SaveSettings(settings);
        }
    }

    public void UpdateSettings(Action<AppSettings> update)
    {
        lock (_lock)
        {
            var settings = GetSettings();
            update(settings);
            SaveSettings(settings);
        }
    }

    public VideoMetadata GetMetadata(string videoId)
    {
        lock (_lock)
        {
            if (_metadata.TryGetValue(videoId, out var meta))
            {
                return CloneVideoMetadata(meta);
            }
            return new VideoMetadata();
        }
    }

    public Dictionary<string, VideoMetadata> GetAllMetadataSnapshot()
    {
        lock (_lock)
        {
            var snapshot = new Dictionary<string, VideoMetadata>(_metadata.Count, StringComparer.OrdinalIgnoreCase);
            foreach (var (key, value) in _metadata)
            {
                snapshot[key] = CloneVideoMetadata(value);
            }
            return snapshot;
        }
    }

    public (int VideosImported, int BookmarksImported, int MatchNotesImported) ImportBackup(MetadataBackupPayload payload, bool overwriteExisting)
    {
        if (payload == null) return (0, 0, 0);

        lock (_lock)
        {
            var videosImported = 0;
            if (payload.Videos is { Count: > 0 })
            {
                var invalidChars = Path.GetInvalidFileNameChars();
                var updated = new Dictionary<string, VideoMetadata>(_metadata, StringComparer.OrdinalIgnoreCase);
                foreach (var (rawKey, rawMeta) in payload.Videos)
                {
                    var key = rawKey?.Trim() ?? string.Empty;
                    if (string.IsNullOrEmpty(key) ||
                        key != Path.GetFileName(key) ||
                        key.IndexOfAny(invalidChars) >= 0 ||
                        rawMeta == null)
                    {
                        continue;
                    }

                    var hasExisting = updated.TryGetValue(key, out var existing);
                    if (!overwriteExisting && hasExisting && !IsVideoMetadataEmpty(existing!))
                        continue;

                    updated[key] = SanitizeVideoMetadata(rawMeta);
                    videosImported++;
                }

                if (videosImported > 0)
                {
                    SaveJson(_metadataPath, updated);
                    _metadata = updated;
                }
            }

            var bookmarksImported = 0;
            if (payload.Bookmarks is { Count: > 0 })
            {
                var updatedBookmarks = _bookmarks.Select(CloneDashenBookmark).ToList();
                foreach (var rawBm in payload.Bookmarks)
                {
                    if (rawBm == null) continue;
                    var id = rawBm.Id?.Trim() ?? string.Empty;
                    var battleTag = rawBm.BattleTag?.Trim() ?? string.Empty;
                    var customerToken = rawBm.CustomerToken?.Trim() ?? string.Empty;
                    var bnetId = rawBm.BnetId?.Trim() ?? string.Empty;
                    var note = rawBm.Note?.Trim() ?? string.Empty;
                    if (string.IsNullOrEmpty(battleTag) && string.IsNullOrEmpty(customerToken))
                        continue;

                    var idx = updatedBookmarks.FindIndex(x =>
                        (!string.IsNullOrEmpty(customerToken) && string.Equals(x.CustomerToken, customerToken, StringComparison.Ordinal)) ||
                        (!string.IsNullOrEmpty(battleTag) && string.Equals(x.BattleTag, battleTag, StringComparison.OrdinalIgnoreCase)));

                    var addedAt = rawBm.AddedAt == default ? DateTime.UtcNow : rawBm.AddedAt;
                    if (idx >= 0)
                    {
                        if (!overwriteExisting) continue;
                        var existing = updatedBookmarks[idx];
                        updatedBookmarks[idx] = new DashenBookmarkDto
                        {
                            Id = !string.IsNullOrEmpty(existing.Id) ? existing.Id : (!string.IsNullOrEmpty(id) ? id : Guid.NewGuid().ToString("N")[..12]),
                            BattleTag = !string.IsNullOrEmpty(battleTag) ? battleTag : existing.BattleTag,
                            CustomerToken = !string.IsNullOrEmpty(customerToken) ? customerToken : existing.CustomerToken,
                            BnetId = !string.IsNullOrEmpty(bnetId) ? bnetId : existing.BnetId,
                            Note = note,
                            AddedAt = addedAt
                        };
                        bookmarksImported++;
                    }
                    else
                    {
                        if (updatedBookmarks.Count >= 50) continue;
                        updatedBookmarks.Add(new DashenBookmarkDto
                        {
                            Id = !string.IsNullOrEmpty(id) ? id : Guid.NewGuid().ToString("N")[..12],
                            BattleTag = battleTag,
                            CustomerToken = customerToken,
                            BnetId = bnetId,
                            Note = note,
                            AddedAt = addedAt
                        });
                        bookmarksImported++;
                    }
                }

                if (bookmarksImported > 0)
                {
                    if (updatedBookmarks.Count > 50)
                        updatedBookmarks = updatedBookmarks.OrderByDescending(b => b.AddedAt).Take(50).ToList();
                    SaveJson(_bookmarksPath, updatedBookmarks);
                    _bookmarks = updatedBookmarks;
                }
            }

            var matchNotesImported = 0;
            if (payload.MatchNotes is { Count: > 0 })
            {
                var updatedNotes = new Dictionary<string, DashenMatchNoteDto>(_matchNotes, StringComparer.Ordinal);
                foreach (var (rawKey, rawNote) in payload.MatchNotes)
                {
                    if (rawNote == null) continue;
                    var key = !string.IsNullOrWhiteSpace(rawKey) ? rawKey.Trim() : (rawNote.MatchId?.Trim() ?? string.Empty);
                    if (string.IsNullOrEmpty(key) || key.Length > 128)
                        continue;

                    if (!overwriteExisting && updatedNotes.ContainsKey(key))
                        continue;

                    var noteText = SanitizeMatchNoteText(rawNote.Note);
                    var cleanTags = SanitizeMatchNoteTags(rawNote.Tags);
                    if (noteText.Length == 0 && cleanTags.Count == 0)
                        continue;

                    updatedNotes[key] = new DashenMatchNoteDto
                    {
                        MatchId = key,
                        Note = noteText,
                        Tags = cleanTags,
                        UpdatedAt = rawNote.UpdatedAt == default ? DateTime.UtcNow : rawNote.UpdatedAt
                    };
                    matchNotesImported++;
                }

                if (matchNotesImported > 0)
                {
                    updatedNotes = CapMatchNotes(updatedNotes, 500);
                    SaveJson(_matchNotesPath, updatedNotes);
                    _matchNotes = updatedNotes;
                }
            }

            return (videosImported, bookmarksImported, matchNotesImported);
        }
    }

    private static bool IsVideoMetadataEmpty(VideoMetadata meta) =>
        string.IsNullOrWhiteSpace(meta.Alias) &&
        string.IsNullOrWhiteSpace(meta.Hero) &&
        string.IsNullOrWhiteSpace(meta.Map) &&
        (meta.Tags == null || meta.Tags.Count == 0) &&
        !meta.Favorite &&
        string.IsNullOrWhiteSpace(meta.Notes);

    private static VideoMetadata CloneVideoMetadata(VideoMetadata meta) => new()
    {
        Alias = meta.Alias,
        Hero = meta.Hero,
        Map = meta.Map,
        Tags = meta.Tags != null ? [.. meta.Tags] : new(),
        Favorite = meta.Favorite,
        Notes = meta.Notes
    };

    private static VideoMetadata SanitizeVideoMetadata(VideoMetadata meta) => new()
    {
        Alias = meta.Alias?.Trim() ?? string.Empty,
        Hero = meta.Hero?.Trim() ?? string.Empty,
        Map = meta.Map?.Trim() ?? string.Empty,
        Tags = (meta.Tags ?? [])
            .Where(t => !string.IsNullOrWhiteSpace(t))
            .Select(t => t.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList(),
        Favorite = meta.Favorite,
        Notes = meta.Notes?.Trim() ?? string.Empty
    };

    public int AddVideoTag(IEnumerable<string> videoIds, string tag)
    {
        lock (_lock)
        {
            // 整批只写一次文件，写入成功后再替换内存中的标注。
            var updated = new Dictionary<string, VideoMetadata>(_metadata, _metadata.Comparer);
            var count = 0;
            foreach (var id in videoIds.Distinct(_metadata.Comparer))
            {
                var meta = GetMetadata(id);
                if (meta.Tags.Contains(tag, StringComparer.OrdinalIgnoreCase)) continue;
                meta.Tags.Add(tag);
                updated[id] = meta;
                count++;
            }
            if (count == 0) return 0;
            SaveJson(_metadataPath, updated);
            _metadata = updated;
            return count;
        }
    }

    public int RemoveVideoTag(IEnumerable<string> videoIds, string tag)
    {
        lock (_lock)
        {
            var updated = new Dictionary<string, VideoMetadata>(_metadata, _metadata.Comparer);
            var count = 0;
            foreach (var id in videoIds.Distinct(_metadata.Comparer))
            {
                var meta = GetMetadata(id);
                var removed = meta.Tags.RemoveAll(t => string.Equals(t, tag, StringComparison.OrdinalIgnoreCase));
                if (removed == 0) continue;
                updated[id] = meta;
                count++;
            }
            if (count == 0) return 0;
            SaveJson(_metadataPath, updated);
            _metadata = updated;
            return count;
        }
    }

    public int BatchUpdateMetadata(IEnumerable<string> videoIds, bool? favorite, string? hero, string? map)
    {
        lock (_lock)
        {
            var updated = new Dictionary<string, VideoMetadata>(_metadata, _metadata.Comparer);
            var count = 0;
            var trimmedHero = hero?.Trim();
            var trimmedMap = map?.Trim();
            foreach (var id in videoIds.Distinct(_metadata.Comparer))
            {
                var meta = GetMetadata(id);
                var changed = false;
                if (favorite.HasValue && meta.Favorite != favorite.Value)
                {
                    meta.Favorite = favorite.Value;
                    changed = true;
                }
                if (trimmedHero != null && !string.Equals(meta.Hero, trimmedHero, StringComparison.Ordinal))
                {
                    meta.Hero = trimmedHero;
                    changed = true;
                }
                if (trimmedMap != null && !string.Equals(meta.Map, trimmedMap, StringComparison.Ordinal))
                {
                    meta.Map = trimmedMap;
                    changed = true;
                }
                if (!changed) continue;
                updated[id] = meta;
                count++;
            }
            if (count == 0) return 0;
            SaveJson(_metadataPath, updated);
            _metadata = updated;
            return count;
        }
    }

    public void SaveMetadata(string videoId, VideoMetadata meta)
    {
        lock (_lock)
        {
            var updated = new Dictionary<string, VideoMetadata>(_metadata, _metadata.Comparer);
            updated[videoId] = new VideoMetadata
            {
                Alias = meta.Alias.Trim(),
                Hero = meta.Hero.Trim(),
                Map = meta.Map.Trim(),
                Tags = meta.Tags.Where(t => !string.IsNullOrWhiteSpace(t)).Select(t => t.Trim()).Distinct().ToList(),
                Favorite = meta.Favorite,
                Notes = meta.Notes.Trim()
            };
            SaveJson(_metadataPath, updated);
            _metadata = updated;
        }
    }

    public bool RenameMetadata(string oldVideoId, string newVideoId) =>
        RenameMetadataBatch([(oldVideoId, newVideoId)]) > 0;

    public int RenameMetadataBatch(IEnumerable<(string OldId, string NewId)> renames)
    {
        if (renames == null) return 0;
        lock (_lock)
        {
            var updated = new Dictionary<string, VideoMetadata>(_metadata, _metadata.Comparer);
            var migrated = 0;
            foreach (var (rawOld, rawNew) in renames)
            {
                var oldId = rawOld?.Trim() ?? string.Empty;
                var newId = rawNew?.Trim() ?? string.Empty;
                if (string.IsNullOrEmpty(oldId) || string.IsNullOrEmpty(newId)) continue;
                if (string.Equals(oldId, newId, StringComparison.Ordinal)) continue;
                if (!updated.TryGetValue(oldId, out var existing)) continue;

                if (!string.Equals(oldId, newId, StringComparison.OrdinalIgnoreCase) &&
                    updated.TryGetValue(newId, out var targetExisting) &&
                    !IsVideoMetadataEmpty(targetExisting))
                {
                    updated.Remove(oldId);
                    migrated++;
                    continue;
                }

                updated.Remove(oldId);
                updated[newId] = CloneVideoMetadata(existing);
                migrated++;
            }
            if (migrated == 0) return 0;
            SaveJson(_metadataPath, updated);
            _metadata = updated;
            return migrated;
        }
    }

    public List<AccountControlMemo> GetControlMemos()
    {
        lock (_lock)
        {
            return _controlMemos
                .OrderByDescending(m => m.UpdatedAt)
                .Select(CloneControlMemo)
                .ToList();
        }
    }

    public AccountControlMemo UpsertControlMemo(AccountControlMemo input)
    {
        lock (_lock)
        {
            var normalized = NormalizeControlMemo(input);
            var idx = _controlMemos.FindIndex(x => string.Equals(x.Id, normalized.Id, StringComparison.OrdinalIgnoreCase));
            if (idx >= 0)
                _controlMemos[idx] = normalized;
            else
                _controlMemos.Add(normalized);
            SaveJson(_controlMemosPath, _controlMemos);
            return CloneControlMemo(normalized);
        }
    }

    public bool DeleteControlMemo(string id)
    {
        if (string.IsNullOrWhiteSpace(id)) return false;
        lock (_lock)
        {
            var removed = _controlMemos.RemoveAll(x => string.Equals(x.Id, id, StringComparison.OrdinalIgnoreCase));
            if (removed > 0)
                SaveJson(_controlMemosPath, _controlMemos);
            return removed > 0;
        }
    }

    public List<DashenBookmarkDto> GetDashenBookmarks()
    {
        lock (_lock)
        {
            return _bookmarks
                .OrderByDescending(b => b.AddedAt)
                .Select(CloneDashenBookmark)
                .ToList();
        }
    }

    public DashenBookmarkDto UpsertDashenBookmark(DashenBookmarkDto input)
    {
        lock (_lock)
        {
            var id = input.Id?.Trim() ?? string.Empty;
            var battleTag = input.BattleTag?.Trim() ?? string.Empty;
            var customerToken = input.CustomerToken?.Trim() ?? string.Empty;
            var bnetId = input.BnetId?.Trim() ?? string.Empty;
            var note = input.Note?.Trim() ?? string.Empty;

            var idx = _bookmarks.FindIndex(x =>
                (!string.IsNullOrEmpty(id) && string.Equals(x.Id, id, StringComparison.OrdinalIgnoreCase)) ||
                (!string.IsNullOrEmpty(customerToken) && string.Equals(x.CustomerToken, customerToken, StringComparison.Ordinal)) ||
                (!string.IsNullOrEmpty(battleTag) && string.Equals(x.BattleTag, battleTag, StringComparison.OrdinalIgnoreCase)));

            DashenBookmarkDto saved;
            if (idx >= 0)
            {
                var existing = _bookmarks[idx];
                saved = new DashenBookmarkDto
                {
                    Id = !string.IsNullOrEmpty(existing.Id) ? existing.Id : (!string.IsNullOrEmpty(id) ? id : Guid.NewGuid().ToString("N")[..12]),
                    BattleTag = !string.IsNullOrEmpty(battleTag) ? battleTag : existing.BattleTag,
                    CustomerToken = !string.IsNullOrEmpty(customerToken) ? customerToken : existing.CustomerToken,
                    BnetId = !string.IsNullOrEmpty(bnetId) ? bnetId : existing.BnetId,
                    Note = note,
                    AddedAt = DateTime.UtcNow
                };
                _bookmarks[idx] = saved;
            }
            else
            {
                saved = new DashenBookmarkDto
                {
                    Id = !string.IsNullOrEmpty(id) ? id : Guid.NewGuid().ToString("N")[..12],
                    BattleTag = battleTag,
                    CustomerToken = customerToken,
                    BnetId = bnetId,
                    Note = note,
                    AddedAt = DateTime.UtcNow
                };
                _bookmarks.Add(saved);
            }

            if (_bookmarks.Count > 50)
                _bookmarks = _bookmarks.OrderByDescending(b => b.AddedAt).Take(50).ToList();

            SaveJson(_bookmarksPath, _bookmarks);
            return CloneDashenBookmark(saved);
        }
    }

    public bool DeleteDashenBookmark(string id)
    {
        if (string.IsNullOrWhiteSpace(id)) return false;
        lock (_lock)
        {
            var removed = _bookmarks.RemoveAll(x => string.Equals(x.Id, id.Trim(), StringComparison.OrdinalIgnoreCase));
            if (removed > 0)
                SaveJson(_bookmarksPath, _bookmarks);
            return removed > 0;
        }
    }

    private static DashenBookmarkDto CloneDashenBookmark(DashenBookmarkDto b) => new()
    {
        Id = b.Id,
        BattleTag = b.BattleTag,
        CustomerToken = b.CustomerToken,
        BnetId = b.BnetId,
        Note = b.Note,
        AddedAt = b.AddedAt
    };

    public Dictionary<string, DashenMatchNoteDto> GetMatchNotes()
    {
        lock (_lock)
        {
            var copy = new Dictionary<string, DashenMatchNoteDto>(_matchNotes.Count, StringComparer.Ordinal);
            foreach (var (key, value) in _matchNotes)
            {
                copy[key] = CloneMatchNote(value);
            }
            return copy;
        }
    }

    public DashenMatchNoteDto? SaveMatchNote(string matchId, string? note, IEnumerable<string>? tags)
    {
        var key = matchId?.Trim() ?? string.Empty;
        if (string.IsNullOrEmpty(key) || key.Length > 128)
            return null;

        var cleanNote = SanitizeMatchNoteText(note);
        var cleanTags = SanitizeMatchNoteTags(tags);

        lock (_lock)
        {
            var updated = new Dictionary<string, DashenMatchNoteDto>(_matchNotes, StringComparer.Ordinal);
            if (cleanNote.Length == 0 && cleanTags.Count == 0)
            {
                if (updated.Remove(key))
                {
                    SaveJson(_matchNotesPath, updated);
                    _matchNotes = updated;
                }
                return null;
            }

            var saved = new DashenMatchNoteDto
            {
                MatchId = key,
                Note = cleanNote,
                Tags = cleanTags,
                UpdatedAt = DateTime.UtcNow
            };
            updated[key] = saved;
            updated = CapMatchNotes(updated, 500);
            SaveJson(_matchNotesPath, updated);
            _matchNotes = updated;
            return CloneMatchNote(saved);
        }
    }

    public bool DeleteMatchNote(string matchId)
    {
        var key = matchId?.Trim() ?? string.Empty;
        if (string.IsNullOrEmpty(key)) return false;

        lock (_lock)
        {
            var updated = new Dictionary<string, DashenMatchNoteDto>(_matchNotes, StringComparer.Ordinal);
            if (!updated.Remove(key)) return false;
            SaveJson(_matchNotesPath, updated);
            _matchNotes = updated;
            return true;
        }
    }

    private static string SanitizeMatchNoteText(string? note)
    {
        var trimmed = note?.Trim() ?? string.Empty;
        return trimmed.Length > 500 ? trimmed[..500] : trimmed;
    }

    private static List<string> SanitizeMatchNoteTags(IEnumerable<string>? tags)
    {
        if (tags == null) return new List<string>();
        var result = new List<string>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var raw in tags)
        {
            if (string.IsNullOrWhiteSpace(raw)) continue;
            var t = raw.Trim();
            if (t.Length > 24) t = t[..24];
            if (seen.Add(t))
            {
                result.Add(t);
                if (result.Count >= 10) break;
            }
        }
        return result;
    }

    private static Dictionary<string, DashenMatchNoteDto> CapMatchNotes(Dictionary<string, DashenMatchNoteDto> dict, int maxCount)
    {
        if (dict.Count <= maxCount) return dict;
        var capped = new Dictionary<string, DashenMatchNoteDto>(maxCount, StringComparer.Ordinal);
        foreach (var kvp in dict.OrderByDescending(x => x.Value.UpdatedAt).Take(maxCount))
        {
            capped[kvp.Key] = kvp.Value;
        }
        return capped;
    }

    private static DashenMatchNoteDto CloneMatchNote(DashenMatchNoteDto n) => new()
    {
        MatchId = n.MatchId,
        Note = n.Note,
        Tags = n.Tags != null ? [.. n.Tags] : new(),
        UpdatedAt = n.UpdatedAt
    };

    public int ImportControlMemos(IEnumerable<AccountControlMemo> items)
    {
        lock (_lock)
        {
            var count = 0;
            foreach (var raw in items)
            {
                var normalized = NormalizeControlMemo(raw);
                var idx = _controlMemos.FindIndex(x => string.Equals(x.Id, normalized.Id, StringComparison.OrdinalIgnoreCase));
                if (idx >= 0) _controlMemos[idx] = normalized;
                else _controlMemos.Add(normalized);
                count++;
            }
            if (count > 0)
                SaveJson(_controlMemosPath, _controlMemos);
            return count;
        }
    }

    private static AccountControlMemo NormalizeControlMemo(AccountControlMemo m)
    {
        var id = string.IsNullOrWhiteSpace(m.Id) ? Guid.NewGuid().ToString("N")[..12] : m.Id.Trim();
        return new AccountControlMemo
        {
            Id = id,
            AccountName = m.AccountName?.Trim() ?? string.Empty,
            BattleTag = m.BattleTag?.Trim() ?? string.Empty,
            MouseDpi = Math.Clamp(m.MouseDpi <= 0 ? 800 : m.MouseDpi, 50, 32000),
            GlobalSensitivity = Math.Clamp(m.GlobalSensitivity <= 0 ? 4.0 : m.GlobalSensitivity, 0.1, 100.0),
            ScopedSensitivity = m.ScopedSensitivity is > 0 ? Math.Clamp(m.ScopedSensitivity.Value, 0.1, 100.0) : null,
            CrosshairType = string.IsNullOrWhiteSpace(m.CrosshairType) ? "十字准星" : m.CrosshairType.Trim(),
            CrosshairColor = string.IsNullOrWhiteSpace(m.CrosshairColor) ? "绿色" : m.CrosshairColor.Trim(),
            CrosshairThickness = m.CrosshairThickness?.Trim() ?? "1",
            CrosshairLength = m.CrosshairLength?.Trim() ?? "6",
            CrosshairGap = m.CrosshairGap?.Trim() ?? "4",
            CrosshairOpacity = m.CrosshairOpacity?.Trim() ?? "80",
            CrosshairDotSize = m.CrosshairDotSize?.Trim() ?? "2",
            GeneralNotes = m.GeneralNotes?.Trim() ?? string.Empty,
            HeroOverrides = (m.HeroOverrides ?? [])
                .Where(h => !string.IsNullOrWhiteSpace(h.Hero))
                .Select(h => new HeroControlEntry
                {
                    Hero = h.Hero.Trim(),
                    Sensitivity = h.Sensitivity is > 0 ? h.Sensitivity : null,
                    ScopedSensitivity = h.ScopedSensitivity is > 0 ? h.ScopedSensitivity : null,
                    CrosshairNote = h.CrosshairNote?.Trim() ?? string.Empty,
                    KeybindNote = h.KeybindNote?.Trim() ?? string.Empty
                })
                .ToList(),
            UpdatedAt = DateTime.UtcNow
        };
    }

    private static AccountControlMemo CloneControlMemo(AccountControlMemo m) => new()
    {
        Id = m.Id,
        AccountName = m.AccountName,
        BattleTag = m.BattleTag,
        MouseDpi = m.MouseDpi,
        GlobalSensitivity = m.GlobalSensitivity,
        ScopedSensitivity = m.ScopedSensitivity,
        CrosshairType = m.CrosshairType,
        CrosshairColor = m.CrosshairColor,
        CrosshairThickness = m.CrosshairThickness,
        CrosshairLength = m.CrosshairLength,
        CrosshairGap = m.CrosshairGap,
        CrosshairOpacity = m.CrosshairOpacity,
        CrosshairDotSize = m.CrosshairDotSize,
        GeneralNotes = m.GeneralNotes,
        HeroOverrides = m.HeroOverrides.Select(h => new HeroControlEntry
        {
            Hero = h.Hero,
            Sensitivity = h.Sensitivity,
            ScopedSensitivity = h.ScopedSensitivity,
            CrosshairNote = h.CrosshairNote,
            KeybindNote = h.KeybindNote
        }).ToList(),
        UpdatedAt = m.UpdatedAt
    };

    private static T? LoadJson<T>(string path) where T : class
    {
        if (!File.Exists(path)) return null;
        try
        {
            var json = File.ReadAllText(path);
            return JsonSerializer.Deserialize<T>(json, JsonOpts);
        }
        catch
        {
            return null;
        }
    }

    private static void SaveJson<T>(string path, T value)
    {
        var tmp = path + "." + Path.GetRandomFileName();
        try
        {
            File.WriteAllText(tmp, JsonSerializer.Serialize(value, JsonOpts));
            File.Move(tmp, path, overwrite: true);
        }
        finally
        {
            File.Delete(tmp);
        }
    }
}
