using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using OwPotgManager.Models;

namespace OwPotgManager.Services;

public sealed record UpdateDownloadProgress(double Percent, long DownloadedBytes, long TotalBytes, double SpeedBytesPerSec)
{
    public bool IsVerifying { get; init; }
    public string SourceLabel { get; init; } = string.Empty;
}

public sealed class UpdateService : IDisposable
{
    public const string Repository = "EternalMaple/ow-companion";

    private static readonly Regex ReleaseTagHtmlRegex = new(
        @"EternalMaple/ow-companion/releases/tag/(v[0-9][0-9A-Za-z.\-_]*)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly TimeSpan ApiProbeTimeout = TimeSpan.FromSeconds(6);
    private static readonly TimeSpan CandidateProbeTimeout = TimeSpan.FromSeconds(8);
    private static readonly TimeSpan DownloadConnectTimeout = TimeSpan.FromSeconds(12);

    private static readonly HttpClient SharedHttp = CreateHttpClient();
    private readonly HttpClient _http;
    private readonly bool _ownsHttp;
    private readonly string _updateDirectory;
    private readonly string _customMirror;

    public UpdateService(string? updateDirectory = null, HttpMessageHandler? customHandler = null, string? customMirror = null)
    {
        _updateDirectory = updateDirectory ?? GetDefaultUpdatesDir();
        _customMirror = customMirror?.Trim() ?? string.Empty;
        if (customHandler != null)
        {
            _http = new HttpClient(customHandler) { Timeout = Timeout.InfiniteTimeSpan };
            _ownsHttp = true;
        }
        else
        {
            _http = SharedHttp;
        }
    }

    public static string GetDefaultUpdatesDir() =>
        Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "OwPotgManager",
            "updates");

    public static int CleanupUpdatesDir(string? customDir = null)
    {
        var targetDir = string.IsNullOrWhiteSpace(customDir) ? GetDefaultUpdatesDir() : customDir;
        if (!Directory.Exists(targetDir)) return 0;

        var removed = 0;
        try
        {
            foreach (var file in Directory.EnumerateFiles(targetDir))
            {
                try
                {
                    File.Delete(file);
                    removed++;
                }
                catch
                {
                    // Skip locked or in-use updater executables silently.
                }
            }
        }
        catch
        {
            // Ignore directory enumeration failures.
        }
        return removed;
    }

    public string GetCurrentVersion() => ReadCurrentVersion();

    private static string ReadCurrentVersion()
    {
        var asm = typeof(UpdateService).Assembly;
        return NormalizeVersion(asm.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion)
            ?? NormalizeVersion(asm.GetName().Version?.ToString())
            ?? "0.0.0";
    }

    public string Edition => HasBundledFfmpeg() ? "Full" : "Lite";

    public async Task<UpdateInfo?> CheckLatestAsync(CancellationToken ct = default)
    {
        using var overallCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        overallCts.CancelAfter(TimeSpan.FromSeconds(45));
        var token = overallCts.Token;

        var errors = new List<string>();
        var hasCustomMirror = GitHubMirror.TryNormalizeCustomMirror(_customMirror, out var normalizedMirror, out _) &&
                              normalizedMirror.Length > 0;

        // 1. 未显式指定自定义镜像时，优先快速探测 GitHub API（直连环境一次请求即可拿到完整信息）。
        if (!hasCustomMirror)
        {
            var apiResult = await TryCheckViaGitHubApiAsync(token, errors);
            if (apiResult.Handled)
                return apiResult.Info;
        }

        // 2. 优先拉取 Release 附带的轻量 latest.json 清单（支持自定义镜像与国内加速节点自动回退，不触发 API 限流）。
        var manifestResult = await TryCheckViaLatestManifestAsync(token, errors);
        if (manifestResult.Handled)
            return manifestResult.Info;

        // 3. 兼容未附带 latest.json 的历史版本：通过 releases/latest 重定向 + SHA256SUMS.txt + CHANGELOG.md 获取。
        var webResult = await TryCheckViaWebFallbackAsync(token, errors);
        if (webResult.Handled)
            return webResult.Info;

        token.ThrowIfCancellationRequested();
        var detail = errors.Count > 0 ? $"（{string.Join("；", errors.Take(3))}）" : string.Empty;
        throw new InvalidOperationException($"无法连接 GitHub 及内置加速节点，可在“设置”中配置可用的 GitHub 加速镜像后重试。{detail}");
    }

    private async Task<(bool Handled, UpdateInfo? Info)> TryCheckViaGitHubApiAsync(CancellationToken ct, List<string> errors)
    {
        try
        {
            using var probeCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            probeCts.CancelAfter(ApiProbeTimeout);
            var token = probeCts.Token;

            using var response = await _http.GetAsync(
                $"https://api.github.com/repos/{Repository}/releases/latest",
                HttpCompletionOption.ResponseHeadersRead,
                token);
            if (response.StatusCode == HttpStatusCode.NotFound)
                return (true, null);

            if (response.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.TooManyRequests)
            {
                errors.Add("GitHub API 限流");
                return (false, null);
            }

            if (!response.IsSuccessStatusCode)
            {
                errors.Add($"GitHub API HTTP {(int)response.StatusCode}");
                return (false, null);
            }

            await using var stream = await response.Content.ReadAsStreamAsync(token);
            using var document = await JsonDocument.ParseAsync(stream, cancellationToken: token);
            var root = document.RootElement;
            var tagName = root.GetProperty("tag_name").GetString()?.Trim() ?? string.Empty;
            var releaseVersion = NormalizeVersion(tagName);
            if (releaseVersion == null)
                throw new InvalidDataException($"GitHub Release 版本号无效：{tagName}");
            if (CompareVersions(releaseVersion, GetCurrentVersion()) <= 0)
                return (true, null);

            var assetName = $"OWCompanion-{Edition}.exe";
            JsonElement? selected = null;
            if (root.TryGetProperty("assets", out var assets) && assets.ValueKind == JsonValueKind.Array)
            {
                foreach (var asset in assets.EnumerateArray())
                {
                    if (string.Equals(asset.GetProperty("name").GetString(), assetName, StringComparison.Ordinal))
                    {
                        selected = asset;
                        break;
                    }
                }
            }

            if (selected == null)
                throw new InvalidDataException($"Release {tagName} 缺少 {assetName}。");

            var assetElement = selected.Value;
            var downloadUrl = assetElement.GetProperty("browser_download_url").GetString();
            if (!Uri.TryCreate(downloadUrl, UriKind.Absolute, out var uri) ||
                !string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("更新文件下载地址无效。");

            var digest = assetElement.TryGetProperty("digest", out var digestElement)
                ? digestElement.GetString() ?? string.Empty
                : string.Empty;
            if (ExtractSha256(digest).Length == 0)
            {
                digest = await FetchSha256FromSumsAsync(tagName, assetName, ct);
            }

            var size = assetElement.TryGetProperty("size", out var sizeElement) && sizeElement.TryGetInt64(out var value)
                ? value
                : 0;
            return (true, new UpdateInfo(
                tagName,
                releaseVersion,
                root.TryGetProperty("body", out var body) ? body.GetString() ?? string.Empty : string.Empty,
                assetName,
                uri,
                digest,
                size,
                GetCurrentVersion(),
                Edition));
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            errors.Add("GitHub API 连接超时");
            return (false, null);
        }
        catch (HttpRequestException ex)
        {
            errors.Add($"GitHub API 连接失败: {ex.Message}");
            return (false, null);
        }
    }

    private async Task<(bool Handled, UpdateInfo? Info)> TryCheckViaLatestManifestAsync(CancellationToken ct, List<string> errors)
    {
        var manifestUrl = $"https://github.com/{Repository}/releases/latest/download/latest.json";
        var candidates = GitHubMirror.BuildCandidates(manifestUrl, _customMirror);
        var assetName = $"OWCompanion-{Edition}.exe";

        foreach (var candidate in candidates)
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                using var probeCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                probeCts.CancelAfter(CandidateProbeTimeout);
                var token = probeCts.Token;

                using var req = new HttpRequestMessage(HttpMethod.Get, candidate.Url);
                req.Headers.Accept.Clear();
                req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
                using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, token);
                if (resp.StatusCode == HttpStatusCode.NotFound)
                    continue;
                if (!resp.IsSuccessStatusCode)
                {
                    errors.Add($"{candidate.Label} 清单 HTTP {(int)resp.StatusCode}");
                    continue;
                }

                await using var stream = await resp.Content.ReadAsStreamAsync(token);
                using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: token);
                var root = doc.RootElement;
                if (root.ValueKind != JsonValueKind.Object)
                    continue;

                var tagName = root.TryGetProperty("tagName", out var tagEl)
                    ? tagEl.GetString()?.Trim() ?? string.Empty
                    : string.Empty;
                var releaseVersion = NormalizeVersion(tagName);
                if (releaseVersion == null)
                    continue;

                if (CompareVersions(releaseVersion, GetCurrentVersion()) <= 0)
                    return (true, null);

                if (!root.TryGetProperty("assets", out var assetsEl) ||
                    assetsEl.ValueKind != JsonValueKind.Object ||
                    !assetsEl.TryGetProperty(assetName, out var targetAsset) ||
                    targetAsset.ValueKind != JsonValueKind.Object)
                {
                    throw new InvalidDataException($"更新清单 {tagName} 缺少 {assetName}。");
                }

                var rawHash = targetAsset.TryGetProperty("sha256", out var shaEl)
                    ? shaEl.GetString()?.Trim() ?? string.Empty
                    : string.Empty;
                var digest = FormatSha256Digest(rawHash);
                if (ExtractSha256(digest).Length == 0)
                    throw new InvalidDataException($"更新清单 {tagName} 缺少有效的 {assetName} SHA-256 摘要。");

                var size = targetAsset.TryGetProperty("size", out var sizeEl) && sizeEl.TryGetInt64(out var parsedSize)
                    ? parsedSize
                    : 0;
                var notes = root.TryGetProperty("releaseNotes", out var notesEl)
                    ? notesEl.GetString() ?? string.Empty
                    : string.Empty;

                var encodedTag = Uri.EscapeDataString(tagName);
                var downloadUri = new Uri($"https://github.com/{Repository}/releases/download/{encodedTag}/{assetName}");
                return (true, new UpdateInfo(
                    tagName,
                    releaseVersion,
                    string.IsNullOrWhiteSpace(notes) ? $"发现新版本 {tagName}。" : notes,
                    assetName,
                    downloadUri,
                    digest,
                    size,
                    GetCurrentVersion(),
                    Edition));
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                errors.Add($"{candidate.Label} 清单超时");
            }
            catch (Exception ex) when (ex is HttpRequestException or JsonException)
            {
                errors.Add($"{candidate.Label} 清单失败");
            }
        }

        return (false, null);
    }

    private async Task<(bool Handled, UpdateInfo? Info)> TryCheckViaWebFallbackAsync(CancellationToken ct, List<string> errors)
    {
        var latestUrl = $"https://github.com/{Repository}/releases/latest";
        var tagName = await ResolveLatestTagFromWebAsync(latestUrl, ct, errors);
        if (string.IsNullOrWhiteSpace(tagName))
            return (false, null);

        var releaseVersion = NormalizeVersion(tagName);
        if (releaseVersion == null)
            throw new InvalidDataException($"GitHub Release 版本号无效：{tagName}");
        if (CompareVersions(releaseVersion, GetCurrentVersion()) <= 0)
            return (true, null);

        var assetName = $"OWCompanion-{Edition}.exe";
        var encodedTag = Uri.EscapeDataString(tagName);
        var downloadUri = new Uri($"https://github.com/{Repository}/releases/download/{encodedTag}/{assetName}");
        var digest = await FetchSha256FromSumsAsync(tagName, assetName, ct);
        if (ExtractSha256(digest).Length == 0)
            throw new InvalidDataException($"Release {tagName} 缺少 {assetName} 的 SHA-256 校验信息。");

        var notes = await FetchChangelogSectionAsync(tagName, ct);
        var assetSize = await TryProbeAssetSizeAsync(downloadUri, ct);

        return (true, new UpdateInfo(
            tagName,
            releaseVersion,
            string.IsNullOrWhiteSpace(notes) ? $"发现新版本 {tagName}。" : notes,
            assetName,
            downloadUri,
            digest,
            assetSize,
            GetCurrentVersion(),
            Edition));
    }

    private async Task<long> TryProbeAssetSizeAsync(Uri downloadUri, CancellationToken ct)
    {
        foreach (var candidate in GitHubMirror.BuildCandidates(downloadUri.AbsoluteUri, _customMirror))
        {
            try
            {
                using var probeCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                probeCts.CancelAfter(TimeSpan.FromSeconds(4));
                using var headReq = new HttpRequestMessage(HttpMethod.Head, candidate.Url);
                using var headResp = await _http.SendAsync(headReq, HttpCompletionOption.ResponseHeadersRead, probeCts.Token);
                if (headResp.IsSuccessStatusCode && headResp.Content.Headers.ContentLength is > 0)
                    return headResp.Content.Headers.ContentLength.Value;
            }
            catch
            {
                // Size is optional; DownloadAsync will use GET Content-Length.
            }
        }
        return 0;
    }

    private async Task<string?> ResolveLatestTagFromWebAsync(string latestUrl, CancellationToken ct, List<string> errors)
    {
        foreach (var candidate in GitHubMirror.BuildCandidates(latestUrl, _customMirror))
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                using var probeCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                probeCts.CancelAfter(CandidateProbeTimeout);
                var token = probeCts.Token;

                foreach (var method in new[] { HttpMethod.Head, HttpMethod.Get })
                {
                    using var req = new HttpRequestMessage(method, candidate.Url);
                    req.Headers.Accept.Clear();
                    req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/html"));
                    using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, token);
                    if (resp.StatusCode == HttpStatusCode.NotFound)
                        break;

                    var candidateUri = resp.Headers.Location ?? resp.RequestMessage?.RequestUri;
                    var tag = ExtractTagFromReleaseUri(candidateUri);
                    if (!string.IsNullOrWhiteSpace(tag))
                        return tag;

                    if (method == HttpMethod.Get && resp.IsSuccessStatusCode)
                    {
                        var html = await ReadBoundedTextAsync(resp.Content, 131072, token);
                        var match = ReleaseTagHtmlRegex.Match(html);
                        if (match.Success)
                            return Uri.UnescapeDataString(match.Groups[1].Value).Trim();
                    }

                    if (method == HttpMethod.Head &&
                        (resp.StatusCode is HttpStatusCode.MethodNotAllowed or HttpStatusCode.BadRequest || resp.IsSuccessStatusCode))
                    {
                        continue;
                    }
                    break;
                }
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                errors.Add($"{candidate.Label} 页面超时");
            }
            catch (HttpRequestException)
            {
                errors.Add($"{candidate.Label} 页面不可达");
            }
        }
        return null;
    }

    private static async Task<string> ReadBoundedTextAsync(HttpContent content, int maxBytes, CancellationToken ct)
    {
        await using var stream = await content.ReadAsStreamAsync(ct);
        var buffer = new byte[Math.Min(maxBytes, 16384)];
        using var ms = new MemoryStream();
        int read;
        while (ms.Length < maxBytes &&
               (read = await stream.ReadAsync(buffer.AsMemory(0, (int)Math.Min(buffer.Length, maxBytes - ms.Length)), ct)) > 0)
        {
            ms.Write(buffer, 0, read);
        }
        return System.Text.Encoding.UTF8.GetString(ms.ToArray());
    }

    private static string? ExtractTagFromReleaseUri(Uri? uri)
    {
        if (uri == null) return null;
        var raw = uri.IsAbsoluteUri ? uri.AbsolutePath : uri.OriginalString;
        const string marker = "/releases/tag/";
        var idx = raw.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        if (idx < 0) return null;
        var tag = raw[(idx + marker.Length)..].Trim('/');
        var qIdx = tag.IndexOfAny(['?', '#']);
        if (qIdx >= 0) tag = tag[..qIdx];
        tag = Uri.UnescapeDataString(tag).Trim();
        return string.IsNullOrWhiteSpace(tag) ? null : tag;
    }

    private async Task<string> FetchSha256FromSumsAsync(string tagName, string assetName, CancellationToken ct)
    {
        var encodedTag = Uri.EscapeDataString(tagName);
        var sumsUri = $"https://github.com/{Repository}/releases/download/{encodedTag}/SHA256SUMS.txt";
        foreach (var candidate in GitHubMirror.BuildCandidates(sumsUri, _customMirror))
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                using var probeCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                probeCts.CancelAfter(CandidateProbeTimeout);
                var token = probeCts.Token;

                using var req = new HttpRequestMessage(HttpMethod.Get, candidate.Url);
                req.Headers.Accept.Clear();
                req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/plain"));
                using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, token);
                if (!resp.IsSuccessStatusCode)
                    continue;

                var content = await ReadBoundedTextAsync(resp.Content, 32768, token);
                var parsed = ParseSha256FromSums(content, assetName);
                if (parsed.Length > 0)
                    return parsed;
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                // Try next candidate
            }
            catch (HttpRequestException)
            {
                // Try next candidate
            }
        }
        return string.Empty;
    }

    private static string ParseSha256FromSums(string content, string assetName)
    {
        foreach (var rawLine in content.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries))
        {
            var line = rawLine.Trim();
            if (line.Length < 65) continue;
            var parts = line.Split([' ', '\t'], 2, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length != 2) continue;
            var hash = parts[0].Trim();
            var name = parts[1].Trim().TrimStart('*');
            if (hash.Length == 64 &&
                hash.All(Uri.IsHexDigit) &&
                string.Equals(name, assetName, StringComparison.OrdinalIgnoreCase))
            {
                return $"sha256:{hash.ToLowerInvariant()}";
            }
        }
        return string.Empty;
    }

    private async Task<string> FetchChangelogSectionAsync(string tagName, CancellationToken ct)
    {
        foreach (var candidate in GitHubMirror.BuildRawFileCandidates(Repository, tagName, "CHANGELOG.md", _customMirror))
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                using var probeCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                probeCts.CancelAfter(CandidateProbeTimeout);
                var token = probeCts.Token;

                using var req = new HttpRequestMessage(HttpMethod.Get, candidate.Url);
                req.Headers.Accept.Clear();
                req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/plain"));
                using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, token);
                if (!resp.IsSuccessStatusCode) continue;

                var text = await ReadBoundedTextAsync(resp.Content, 262144, token);
                var section = ExtractChangelogSection(text, tagName);
                if (!string.IsNullOrWhiteSpace(section))
                    return section;
            }
            catch
            {
                // Try next candidate
            }
        }
        return string.Empty;
    }

    private static string ExtractChangelogSection(string text, string tagName)
    {
        var header = $"## {tagName}";
        var capturing = false;
        var lines = new List<string>();
        foreach (var raw in text.Split('\n'))
        {
            var line = raw.TrimEnd('\r');
            var trimmed = line.Trim();
            if (!capturing)
            {
                if (string.Equals(trimmed, header, StringComparison.OrdinalIgnoreCase) ||
                    trimmed.StartsWith(header + " ", StringComparison.OrdinalIgnoreCase))
                {
                    capturing = true;
                }
                continue;
            }
            if (trimmed.StartsWith("## ", StringComparison.Ordinal))
                break;
            lines.Add(line);
        }
        return string.Join("\n", lines).Trim();
    }

    public Task<string> DownloadAsync(
        UpdateInfo release,
        IProgress<double>? progress = null,
        CancellationToken ct = default) =>
        DownloadAsync(release, progress == null ? null : new PercentProgress(progress), ct);

    private sealed class PercentProgress(IProgress<double> target) : IProgress<UpdateDownloadProgress>
    {
        public void Report(UpdateDownloadProgress value)
        {
            if (value.TotalBytes > 0 && !value.IsVerifying)
                target.Report(value.Percent);
        }
    }

    public async Task<string> DownloadAsync(
        UpdateInfo release,
        IProgress<UpdateDownloadProgress>? progress,
        CancellationToken ct)
    {
        var expected = ExtractSha256(release.AssetDigest);
        if (expected.Length == 0)
            throw new InvalidDataException("Release 未提供更新文件 SHA-256 摘要。");

        Directory.CreateDirectory(_updateDirectory);
        var finalPath = Path.Combine(_updateDirectory, release.AssetName);
        var candidates = GitHubMirror.BuildCandidates(release.DownloadUri.AbsoluteUri, _customMirror);
        var errors = new List<string>();
        Exception? lastException = null;
        var allInvalidData = true;

        foreach (var candidate in candidates)
        {
            ct.ThrowIfCancellationRequested();
            var tempPath = finalPath + "." + Path.GetRandomFileName() + ".download";
            progress?.Report(new UpdateDownloadProgress(0, 0, release.AssetSize, 0) { SourceLabel = candidate.Label });
            try
            {
                using var connectCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                connectCts.CancelAfter(DownloadConnectTimeout);
                using var request = new HttpRequestMessage(HttpMethod.Get, candidate.Url);
                using var response = await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, connectCts.Token);
                response.EnsureSuccessStatusCode();

                using var transferCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                transferCts.CancelAfter(TimeSpan.FromMinutes(10));
                var token = transferCts.Token;

                var contentLength = response.Content.Headers.ContentLength;
                var total = contentLength ?? release.AssetSize;
                var timer = Stopwatch.StartNew();
                long received = 0;
                double Speed() => received / Math.Max(timer.Elapsed.TotalSeconds, 0.001);
                await using (var input = await response.Content.ReadAsStreamAsync(token))
                await using (var output = new FileStream(tempPath, FileMode.CreateNew, FileAccess.Write, FileShare.None, 128 * 1024, true))
                {
                    var buffer = new byte[128 * 1024];
                    int read;
                    while ((read = await input.ReadAsync(buffer, token)) > 0)
                    {
                        await output.WriteAsync(buffer.AsMemory(0, read), token);
                        received += read;
                        progress?.Report(new UpdateDownloadProgress(
                            total > 0 ? Math.Clamp(received * 100d / total, 0, 100) : 0,
                            received, total, Speed())
                        {
                            SourceLabel = candidate.Label
                        });
                    }
                    await output.FlushAsync(token);
                }

                if (received == 0 || (contentLength is > 0 && received != contentLength.Value))
                    throw new InvalidDataException("下载文件不完整。");

                progress?.Report(new UpdateDownloadProgress(100, received, total, 0)
                {
                    IsVerifying = true,
                    SourceLabel = candidate.Label
                });

                string actual;
                await using (var verifyStream = File.OpenRead(tempPath))
                {
                    if (verifyStream.ReadByte() != 'M' || verifyStream.ReadByte() != 'Z')
                        throw new InvalidDataException("下载内容不是有效的 Windows 可执行文件。");
                    verifyStream.Position = 0;
                    actual = Convert.ToHexString(await SHA256.HashDataAsync(verifyStream, token));
                }

                if (!string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("更新文件 SHA-256 校验失败。");

                token.ThrowIfCancellationRequested();
                File.Move(tempPath, finalPath, overwrite: true);
                return finalPath;
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                lastException = ex;
                if (ex is not InvalidDataException) allInvalidData = false;
                errors.Add($"{candidate.Label}：{ex.Message}");
            }
            finally
            {
                try { if (File.Exists(tempPath)) File.Delete(tempPath); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }

        ct.ThrowIfCancellationRequested();
        if (candidates.Count == 1 && lastException is InvalidDataException)
            throw lastException;
        var summary = $"所有下载线路均失败，可在“设置”中更换 GitHub 加速镜像。（{string.Join(" | ", errors.Take(3))}）";
        if (allInvalidData && errors.Count > 0)
            throw new InvalidDataException(summary);
        throw new InvalidOperationException(summary);
    }

    public static int CompareVersions(string left, string right)
    {
        var a = ParseVersion(left);
        var b = ParseVersion(right);
        if (a == null || b == null)
            throw new ArgumentException("版本号格式无效。");
        return a.CompareTo(b);
    }

    private static Version? ParseVersion(string? value)
    {
        var normalized = NormalizeVersion(value);
        return normalized == null ? null : Version.Parse(normalized);
    }

    private static string? NormalizeVersion(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var text = value.Trim();
        if (text.StartsWith('v') || text.StartsWith('V')) text = text[1..];
        var plus = text.IndexOf('+');
        if (plus >= 0) text = text[..plus];
        var dash = text.IndexOf('-');
        if (dash >= 0) text = text[..dash];
        var parts = text.Split('.');
        if (parts.Length is < 2 or > 4 || parts.Any(part => !int.TryParse(part, out _))) return null;
        return string.Join('.', parts);
    }

    private static string ExtractSha256(string digest)
    {
        const string prefix = "sha256:";
        var hex = digest.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
            ? digest[prefix.Length..].Trim()
            : string.Empty;
        return hex.Length == 64 && hex.All(Uri.IsHexDigit) ? hex : string.Empty;
    }

    private static string FormatSha256Digest(string rawHash)
    {
        var trimmed = rawHash.Trim();
        if (trimmed.StartsWith("sha256:", StringComparison.OrdinalIgnoreCase))
            trimmed = trimmed["sha256:".Length..].Trim();
        return trimmed.Length == 64 && trimmed.All(Uri.IsHexDigit)
            ? $"sha256:{trimmed.ToLowerInvariant()}"
            : string.Empty;
    }

    private static bool HasBundledFfmpeg() =>
        (Assembly.GetEntryAssembly() ?? typeof(UpdateService).Assembly)
            .GetManifestResourceNames()
            .Any(name => name.EndsWith("Embedded.ffmpeg.exe.gz", StringComparison.Ordinal));

    private static HttpClient CreateHttpClient()
    {
        var client = new HttpClient { Timeout = Timeout.InfiniteTimeSpan };
        var version = ReadCurrentVersion();
        if (version == "0.0.0") version = "1.2.0";
        client.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("OWCompanion", version));
        client.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/vnd.github+json"));
        return client;
    }

    public void Dispose()
    {
        if (_ownsHttp)
            _http.Dispose();
    }
}
