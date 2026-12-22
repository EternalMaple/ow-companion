namespace OwPotgManager.Services;

public sealed record MirrorCandidate(string Label, string Url, bool IsMirror);

/// <summary>
/// GitHub 下载加速镜像辅助：直连优先，失败时自动回退国内加速节点，并支持用户自定义镜像前缀。
/// 所有经镜像获取的可执行文件仍强制执行 SHA-256 校验，第三方节点无法篡改产物。
/// </summary>
public static class GitHubMirror
{
    public static readonly (string Label, string Prefix)[] BuiltInMirrors =
    [
        ("edgeone.gh-proxy.org", "https://edgeone.gh-proxy.org/"),
        ("gh-proxy.org", "https://gh-proxy.org/"),
        ("gh.llkk.cc", "https://gh.llkk.cc/")
    ];

    private static readonly string[] GitHubHosts =
    [
        "github.com",
        "raw.githubusercontent.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com"
    ];

    public static bool IsGitHubUrl(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)) return false;
        if (!string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase)) return false;
        return GitHubHosts.Any(h => string.Equals(uri.Host, h, StringComparison.OrdinalIgnoreCase));
    }

    public static bool TryNormalizeCustomMirror(string? raw, out string normalized, out string error)
    {
        normalized = string.Empty;
        error = string.Empty;

        var trimmed = raw?.Trim() ?? string.Empty;
        if (trimmed.Length == 0)
            return true;

        var probe = trimmed
            .Replace("{encodedUrl}", "https%3A%2F%2Fgithub.com%2Ftest%2Frepo", StringComparison.OrdinalIgnoreCase)
            .Replace("{url}", "https://github.com/test/repo", StringComparison.OrdinalIgnoreCase);

        if (!Uri.TryCreate(probe, UriKind.Absolute, out var uri))
        {
            error = "GitHub 加速镜像地址格式无效，请输入完整的 https:// 地址。";
            return false;
        }

        var isHttps = string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase);
        var isLocalHttp = string.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase) &&
                          uri.IsLoopback;
        if (!isHttps && !isLocalHttp)
        {
            error = "GitHub 加速镜像仅支持 HTTPS 地址。";
            return false;
        }

        if (trimmed.Contains("{url}", StringComparison.OrdinalIgnoreCase) ||
            trimmed.Contains("{encodedUrl}", StringComparison.OrdinalIgnoreCase))
        {
            normalized = trimmed;
            return true;
        }

        if (!trimmed.EndsWith('/') && !trimmed.EndsWith('?') && !trimmed.EndsWith('='))
            trimmed += "/";

        normalized = trimmed;
        return true;
    }

    public static string ApplyMirror(string normalizedPrefix, string targetUrl)
    {
        if (normalizedPrefix.Contains("{encodedUrl}", StringComparison.OrdinalIgnoreCase))
        {
            return normalizedPrefix.Replace(
                "{encodedUrl}",
                Uri.EscapeDataString(targetUrl),
                StringComparison.OrdinalIgnoreCase);
        }
        if (normalizedPrefix.Contains("{url}", StringComparison.OrdinalIgnoreCase))
        {
            return normalizedPrefix.Replace(
                "{url}",
                targetUrl,
                StringComparison.OrdinalIgnoreCase);
        }
        return normalizedPrefix + targetUrl;
    }

    /// <summary>
    /// 按优先级构造候选下载地址：
    /// 1. 若用户配置了自定义镜像：自定义镜像 -> GitHub 直连 -> 内置国内加速节点；
    /// 2. 未配置时（自动模式）：GitHub 直连 -> 内置国内加速节点。
    /// 非 GitHub 域名直接返回直连候选。
    /// </summary>
    public static IReadOnlyList<MirrorCandidate> BuildCandidates(string originalUrl, string? customMirror = null)
    {
        if (!IsGitHubUrl(originalUrl))
            return [new MirrorCandidate("直连", originalUrl, false)];

        var list = new List<MirrorCandidate>(BuiltInMirrors.Length + 2);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        void Add(string label, string url, bool isMirror)
        {
            if (Uri.TryCreate(url, UriKind.Absolute, out _) && seen.Add(url))
                list.Add(new MirrorCandidate(label, url, isMirror));
        }

        var hasCustom = TryNormalizeCustomMirror(customMirror, out var normalizedCustom, out _) &&
                        normalizedCustom.Length > 0;

        if (hasCustom)
            Add("自定义镜像", ApplyMirror(normalizedCustom, originalUrl), true);

        Add("GitHub 直连", originalUrl, false);

        foreach (var (label, prefix) in BuiltInMirrors)
            Add(label, ApplyMirror(prefix, originalUrl), true);

        return list;
    }

    /// <summary>
    /// 构造仓库静态文本文件候选地址（含 jsDelivr CDN 回退，便于国内直连读取更新日志）。
    /// </summary>
    public static IReadOnlyList<MirrorCandidate> BuildRawFileCandidates(
        string repository,
        string gitRef,
        string filePath,
        string? customMirror = null)
    {
        var encodedRef = Uri.EscapeDataString(gitRef);
        var cleanPath = filePath.TrimStart('/');
        var rawUrl = $"https://raw.githubusercontent.com/{repository}/{encodedRef}/{cleanPath}";
        var jsdelivrUrl = $"https://cdn.jsdelivr.net/gh/{repository}@{encodedRef}/{cleanPath}";

        var baseCandidates = BuildCandidates(rawUrl, customMirror);
        var result = new List<MirrorCandidate>(baseCandidates.Count + 1);
        var insertedCdn = false;

        foreach (var candidate in baseCandidates)
        {
            result.Add(candidate);
            if (!insertedCdn && !candidate.IsMirror)
            {
                result.Add(new MirrorCandidate("jsDelivr CDN", jsdelivrUrl, true));
                insertedCdn = true;
            }
        }

        if (!insertedCdn)
            result.Add(new MirrorCandidate("jsDelivr CDN", jsdelivrUrl, true));

        return result;
    }
}
