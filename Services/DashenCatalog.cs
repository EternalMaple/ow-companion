using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace OwPotgManager.Services;

public static class DashenCatalog
{
    private const string ResourceName = "OwPotgManager.Data.dashen_catalog.json";

    public sealed record HeroCatalogInfo(string HeroGuid, string HeroName, string RoleKey, string RoleName, string IconUrl = "");
    public sealed record MapCatalogInfo(string MapGuid, string MapName, string MapModeZh);

    private sealed record HeroEntry(string Key, string NameZh, string RoleKey, string RoleName, string PrimaryGuid, string IconUrl);
    private sealed record MapEntry(string Key, string NameZh, string ModeZh, string PrimaryGuid);

    private sealed class CatalogIndex
    {
        public int HeroCount { get; set; }
        public int MapCount { get; set; }
        public Dictionary<string, HeroEntry> HeroByGuid { get; } = new(StringComparer.OrdinalIgnoreCase);
        public Dictionary<string, HeroEntry> HeroByAlias { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, MapEntry> MapByGuid { get; } = new(StringComparer.OrdinalIgnoreCase);
        public Dictionary<string, MapEntry> MapByAlias { get; } = new(StringComparer.Ordinal);
    }

    private static readonly Regex NumericOrHexGuidRegex = new(
        @"^(?:\d{12,}|0x[0-9a-f]+)$",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex SeparatorCollapseRegex = new(
        @"[\s_\-–—]+",
        RegexOptions.Compiled);

    private static readonly Lazy<CatalogIndex> LazyIndex = new(
        LoadCatalog,
        LazyThreadSafetyMode.ExecutionAndPublication);

    public static int HeroCount => LazyIndex.Value.HeroCount;
    public static int MapCount => LazyIndex.Value.MapCount;

    public static HeroCatalogInfo ResolveHero(string? heroGuid, string? heroName = null)
    {
        var index = LazyIndex.Value;
        var trimmedGuid = heroGuid?.Trim() ?? string.Empty;
        var trimmedName = heroName?.Trim() ?? string.Empty;

        if (!string.IsNullOrEmpty(trimmedGuid) && index.HeroByGuid.TryGetValue(trimmedGuid, out var byGuid))
        {
            return new HeroCatalogInfo(trimmedGuid, byGuid.NameZh, byGuid.RoleKey, byGuid.RoleName, byGuid.IconUrl);
        }

        if (TryLookupByAliases(index.HeroByAlias, trimmedName, out var byName))
        {
            var resolvedGuid = !string.IsNullOrEmpty(trimmedGuid) && IsOpaqueGuid(trimmedGuid)
                ? trimmedGuid
                : byName.PrimaryGuid;
            return new HeroCatalogInfo(resolvedGuid, byName.NameZh, byName.RoleKey, byName.RoleName, byName.IconUrl);
        }

        if (TryLookupByAliases(index.HeroByAlias, trimmedGuid, out var byGuidAsAlias))
        {
            return new HeroCatalogInfo(byGuidAsAlias.PrimaryGuid, byGuidAsAlias.NameZh, byGuidAsAlias.RoleKey, byGuidAsAlias.RoleName, byGuidAsAlias.IconUrl);
        }

        var safeName = IsOpaqueGuid(trimmedName) ? string.Empty : trimmedName;
        return new HeroCatalogInfo(trimmedGuid, safeName, string.Empty, string.Empty, string.Empty);
    }

    public static string ResolveHeroIcon(string? heroGuid, string? heroName = null) =>
        ResolveHero(heroGuid, heroName).IconUrl;

    public static MapCatalogInfo ResolveMap(string? mapGuid, string? mapName = null)
    {
        var index = LazyIndex.Value;
        var trimmedGuid = mapGuid?.Trim() ?? string.Empty;
        var trimmedName = mapName?.Trim() ?? string.Empty;

        if (!string.IsNullOrEmpty(trimmedGuid) && index.MapByGuid.TryGetValue(trimmedGuid, out var byGuid))
        {
            return new MapCatalogInfo(trimmedGuid, byGuid.NameZh, byGuid.ModeZh);
        }

        if (TryLookupByAliases(index.MapByAlias, trimmedName, out var byName))
        {
            var resolvedGuid = !string.IsNullOrEmpty(trimmedGuid) && IsOpaqueGuid(trimmedGuid)
                ? trimmedGuid
                : byName.PrimaryGuid;
            return new MapCatalogInfo(resolvedGuid, byName.NameZh, byName.ModeZh);
        }

        if (TryLookupByAliases(index.MapByAlias, trimmedGuid, out var byGuidAsAlias))
        {
            return new MapCatalogInfo(byGuidAsAlias.PrimaryGuid, byGuidAsAlias.NameZh, byGuidAsAlias.ModeZh);
        }

        var safeName = IsOpaqueGuid(trimmedName) ? string.Empty : trimmedName;
        return new MapCatalogInfo(trimmedGuid, safeName, string.Empty);
    }

    private static bool TryLookupByAliases<T>(
        Dictionary<string, T> table,
        string rawInput,
        out T entry)
        where T : class
    {
        if (!string.IsNullOrWhiteSpace(rawInput))
        {
            var normalized = NormalizeKey(rawInput);
            if (!string.IsNullOrEmpty(normalized) && table.TryGetValue(normalized, out entry!))
            {
                return true;
            }

            var compact = NormalizeCompactKey(rawInput);
            if (!string.IsNullOrEmpty(compact) && table.TryGetValue(compact, out entry!))
            {
                return true;
            }
        }

        entry = default!;
        return false;
    }

    private static bool IsOpaqueGuid(string value)
    {
        return !string.IsNullOrEmpty(value) && NumericOrHexGuidRegex.IsMatch(value);
    }

    private static string NormalizeKey(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return string.Empty;
        }

        var normalized = value.Trim()
            .Normalize(NormalizationForm.FormKC)
            .ToLowerInvariant()
            .Replace('’', '\'')
            .Replace('‘', '\'')
            .Replace('–', '-')
            .Replace('—', '-');

        normalized = SeparatorCollapseRegex.Replace(normalized, " ").Trim();
        return normalized;
    }

    private static string NormalizeCompactKey(string? value)
    {
        var normalized = NormalizeKey(value);
        if (string.IsNullOrEmpty(normalized))
        {
            return string.Empty;
        }

        var sb = new StringBuilder(normalized.Length);
        foreach (var ch in normalized)
        {
            if (char.IsLetterOrDigit(ch) || ch > 0x7F)
            {
                if (ch is '’' or '‘' or '“' or '”' or '：')
                {
                    continue;
                }
                sb.Append(ch);
            }
        }
        return sb.ToString();
    }

    private static (string RoleKey, string RoleName) MapRole(string? rawRole)
    {
        var key = rawRole?.Trim().ToLowerInvariant() ?? string.Empty;
        return key switch
        {
            "tank" => ("tank", "重装"),
            "damage" or "dps" => ("damage", "输出"),
            "support" or "healer" => ("support", "支援"),
            _ => (string.Empty, string.Empty)
        };
    }

    private static CatalogIndex LoadCatalog()
    {
        using var stream = OpenCatalogStream();
        if (stream is null)
        {
            return new CatalogIndex();
        }

        using var doc = JsonDocument.Parse(stream);
        var root = doc.RootElement;

        var mapModes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (root.TryGetProperty("map_modes", out var modesEl) && modesEl.ValueKind == JsonValueKind.Object)
        {
            foreach (var prop in modesEl.EnumerateObject())
            {
                var modeNameZh = GetStringProperty(prop.Value, "name_zh");
                if (!string.IsNullOrEmpty(modeNameZh))
                {
                    mapModes[prop.Name.Trim()] = modeNameZh;
                }
            }
        }

        var heroCount = 0;
        var mapCount = 0;
        var index = new CatalogIndex();

        if (root.TryGetProperty("heroes", out var heroesEl) && heroesEl.ValueKind == JsonValueKind.Object)
        {
            foreach (var prop in heroesEl.EnumerateObject())
            {
                heroCount++;
                var val = prop.Value;
                if (val.ValueKind != JsonValueKind.Object)
                {
                    continue;
                }

                var nameZh = GetStringProperty(val, "name_zh");
                var (roleKey, roleName) = MapRole(GetStringProperty(val, "role"));
                var ids = GetStringArray(val, "ids");
                var primaryGuid = ids.Count > 0 ? ids[0] : string.Empty;
                var iconUrl = GetStringProperty(val, "source_url");

                var entry = new HeroEntry(prop.Name, nameZh, roleKey, roleName, primaryGuid, iconUrl);

                foreach (var id in ids)
                {
                    index.HeroByGuid.TryAdd(id, entry);
                }

                RegisterAlias(index.HeroByAlias, prop.Name, entry);
                RegisterAlias(index.HeroByAlias, nameZh, entry);
                foreach (var alias in GetStringArray(val, "aliases"))
                {
                    RegisterAlias(index.HeroByAlias, alias, entry);
                }
            }
        }

        if (root.TryGetProperty("maps", out var mapsEl) && mapsEl.ValueKind == JsonValueKind.Object)
        {
            foreach (var prop in mapsEl.EnumerateObject())
            {
                mapCount++;
                var val = prop.Value;
                if (val.ValueKind != JsonValueKind.Object)
                {
                    continue;
                }

                var nameZh = GetStringProperty(val, "name_zh");
                var mode = GetStringProperty(val, "mode");
                var modeZh = GetStringProperty(val, "mode_zh");
                if (string.IsNullOrEmpty(modeZh) && !string.IsNullOrEmpty(mode) && mapModes.TryGetValue(mode, out var fallbackModeZh))
                {
                    modeZh = fallbackModeZh;
                }

                var ids = GetStringArray(val, "ids");
                var primaryGuid = ids.Count > 0 ? ids[0] : string.Empty;

                var entry = new MapEntry(prop.Name, nameZh, modeZh, primaryGuid);

                foreach (var id in ids)
                {
                    index.MapByGuid.TryAdd(id, entry);
                }

                RegisterAlias(index.MapByAlias, prop.Name, entry);
                RegisterAlias(index.MapByAlias, nameZh, entry);
                foreach (var alias in GetStringArray(val, "aliases"))
                {
                    RegisterAlias(index.MapByAlias, alias, entry);
                }
            }
        }

        index.HeroCount = heroCount;
        index.MapCount = mapCount;
        return index;
    }

    private static void RegisterAlias<T>(Dictionary<string, T> table, string? raw, T entry)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return;
        }

        var normalized = NormalizeKey(raw);
        if (!string.IsNullOrEmpty(normalized))
        {
            table.TryAdd(normalized, entry);
        }

        var compact = NormalizeCompactKey(raw);
        if (!string.IsNullOrEmpty(compact))
        {
            table.TryAdd(compact, entry);
        }
    }

    private static Stream? OpenCatalogStream()
    {
        var assemblyStream = typeof(DashenCatalog).Assembly.GetManifestResourceStream(ResourceName);
        if (assemblyStream is not null)
        {
            return assemblyStream;
        }

        var baseDirPath = Path.Combine(AppContext.BaseDirectory, "Data", "dashen_catalog.json");
        if (File.Exists(baseDirPath))
        {
            return File.OpenRead(baseDirPath);
        }

        var relativePath = Path.Combine("Data", "dashen_catalog.json");
        if (File.Exists(relativePath))
        {
            return File.OpenRead(relativePath);
        }

        return null;
    }

    private static string GetStringProperty(JsonElement element, string propertyName)
    {
        if (element.TryGetProperty(propertyName, out var prop) && prop.ValueKind == JsonValueKind.String)
        {
            return prop.GetString()?.Trim() ?? string.Empty;
        }
        return string.Empty;
    }

    private static List<string> GetStringArray(JsonElement element, string propertyName)
    {
        var list = new List<string>();
        if (element.TryGetProperty(propertyName, out var prop) && prop.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in prop.EnumerateArray())
            {
                if (item.ValueKind == JsonValueKind.String)
                {
                    var val = item.GetString()?.Trim();
                    if (!string.IsNullOrEmpty(val))
                    {
                        list.Add(val);
                    }
                }
            }
        }
        return list;
    }
}
