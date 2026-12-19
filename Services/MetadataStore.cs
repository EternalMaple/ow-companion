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
    private readonly string _thumbCacheDir;
    private static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = true };

    private AppSettings _settings;
    private Dictionary<string, VideoMetadata> _metadata;
    private List<AccountControlMemo> _controlMemos;

    public MetadataStore(string? customDataDir = null)
    {
        _dataDir = customDataDir ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "OwPotgManager");
        Directory.CreateDirectory(_dataDir);

        _settingsPath = Path.Combine(_dataDir, "settings.json");
        _metadataPath = Path.Combine(_dataDir, "metadata.json");
        _controlMemosPath = Path.Combine(_dataDir, "control-memos.json");
        _thumbCacheDir = Path.Combine(_dataDir, "thumbs");
        Directory.CreateDirectory(_thumbCacheDir);

        _settings = LoadJson<AppSettings>(_settingsPath) ?? new AppSettings();
        var loaded = LoadJson<Dictionary<string, VideoMetadata>>(_metadataPath);
        _metadata = loaded != null
            ? new Dictionary<string, VideoMetadata>(loaded, StringComparer.OrdinalIgnoreCase)
            : new Dictionary<string, VideoMetadata>(StringComparer.OrdinalIgnoreCase);
        _controlMemos = LoadJson<List<AccountControlMemo>>(_controlMemosPath) ?? new List<AccountControlMemo>();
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

    public VideoMetadata GetMetadata(string videoId)
    {
        lock (_lock)
        {
            if (_metadata.TryGetValue(videoId, out var meta))
            {
                return new VideoMetadata
                {
                    Alias = meta.Alias,
                    Hero = meta.Hero,
                    Map = meta.Map,
                    Tags = [.. meta.Tags],
                    Favorite = meta.Favorite,
                    Notes = meta.Notes
                };
            }
            return new VideoMetadata();
        }
    }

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
