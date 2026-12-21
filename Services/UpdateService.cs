using System.Net;
using System.Net.Http.Headers;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using OwPotgManager.Models;

namespace OwPotgManager.Services;

public sealed class UpdateService : IDisposable
{
    public const string Repository = "EternalMaple/ow-companion";

    private static readonly HttpClient SharedHttp = CreateHttpClient();
    private readonly HttpClient _http;
    private readonly bool _ownsHttp;
    private readonly string _updateDirectory;

    public UpdateService(string? updateDirectory = null, HttpMessageHandler? customHandler = null)
    {
        _updateDirectory = updateDirectory ?? GetDefaultUpdatesDir();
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

    private static string ReadCurrentVersion() =>
        NormalizeVersion(Assembly.GetEntryAssembly()?.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion)
        ?? NormalizeVersion(Assembly.GetEntryAssembly()?.GetName().Version?.ToString())
        ?? "0.0.0";

    public string Edition => HasBundledFfmpeg() ? "Full" : "Lite";

    public async Task<UpdateInfo?> CheckLatestAsync(CancellationToken ct = default)
    {
        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeoutCts.CancelAfter(TimeSpan.FromSeconds(15));
        var token = timeoutCts.Token;

        using var response = await _http.GetAsync(
            $"https://api.github.com/repos/{Repository}/releases/latest",
            HttpCompletionOption.ResponseHeadersRead,
            token);
        if (response.StatusCode == HttpStatusCode.NotFound)
            return null;
        response.EnsureSuccessStatusCode();

        await using var stream = await response.Content.ReadAsStreamAsync(token);
        using var document = await JsonDocument.ParseAsync(stream, cancellationToken: token);
        var root = document.RootElement;
        var tagName = root.GetProperty("tag_name").GetString()?.Trim() ?? string.Empty;
        var releaseVersion = NormalizeVersion(tagName);
        if (releaseVersion == null)
            throw new InvalidDataException($"GitHub Release 版本号无效：{tagName}");
        if (CompareVersions(releaseVersion, GetCurrentVersion()) <= 0)
            return null;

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
        var size = assetElement.TryGetProperty("size", out var sizeElement) && sizeElement.TryGetInt64(out var value)
            ? value
            : 0;
        return new UpdateInfo(tagName, releaseVersion, root.TryGetProperty("body", out var body) ? body.GetString() ?? string.Empty : string.Empty,
            assetName, uri, digest, size, GetCurrentVersion(), Edition);
    }

    public async Task<string> DownloadAsync(
        UpdateInfo release,
        IProgress<double>? progress = null,
        CancellationToken ct = default)
    {
        Directory.CreateDirectory(_updateDirectory);
        var finalPath = Path.Combine(_updateDirectory, release.AssetName);
        var tempPath = finalPath + "." + Path.GetRandomFileName() + ".download";
        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeoutCts.CancelAfter(TimeSpan.FromMinutes(10));
        var token = timeoutCts.Token;
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, release.DownloadUri);
            using var response = await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
            response.EnsureSuccessStatusCode();
            var total = response.Content.Headers.ContentLength ?? release.AssetSize;
            await using (var input = await response.Content.ReadAsStreamAsync(token))
            await using (var output = new FileStream(tempPath, FileMode.CreateNew, FileAccess.Write, FileShare.None, 128 * 1024, true))
            {
                var buffer = new byte[128 * 1024];
                long received = 0;
                int read;
                while ((read = await input.ReadAsync(buffer, token)) > 0)
                {
                    await output.WriteAsync(buffer.AsMemory(0, read), token);
                    received += read;
                    if (total > 0) progress?.Report(Math.Clamp(received * 100d / total, 0, 100));
                }
                await output.FlushAsync(token);
            }

            var expected = ExtractSha256(release.AssetDigest);
            if (expected.Length == 0)
                throw new InvalidDataException("Release 未提供更新文件 SHA-256 摘要。");

            string actual;
            await using (var verifyStream = File.OpenRead(tempPath))
            {
                actual = Convert.ToHexString(await SHA256.HashDataAsync(verifyStream, token));
            }
            if (!string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("更新文件 SHA-256 校验失败。");

            File.Move(tempPath, finalPath, overwrite: true);
            return finalPath;
        }
        finally
        {
            try { if (File.Exists(tempPath)) File.Delete(tempPath); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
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
        return digest.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
            ? digest[prefix.Length..].Trim()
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
