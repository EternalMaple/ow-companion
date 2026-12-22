using System.Buffers.Binary;
using System.Text;

namespace OwPotgManager.Services;

public sealed record Mp4HighlightInfo(
    string Hero,
    string Map,
    string HighlightType,
    DateTime? CapturedLocalTime,
    int HeroId,
    int MapId);

public static class OverwatchMp4MetadataParser
{
    private static readonly byte[] MarkerBytes = Encoding.ASCII.GetBytes("WM/EncodingSettings");
    private const int TailReadBytes = 16384;
    private const int MaxBoxDepth = 4;
    private const int MaxBoxesPerLevel = 256;

    public static double TryReadDurationSeconds(string filePath)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath)) return 0;

            var ext = Path.GetExtension(filePath);
            if (!ext.Equals(".mp4", StringComparison.OrdinalIgnoreCase) &&
                !ext.Equals(".mov", StringComparison.OrdinalIgnoreCase) &&
                !ext.Equals(".m4v", StringComparison.OrdinalIgnoreCase))
                return 0;

            using var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            if (fs.Length < 16) return 0;

            var sec = FindMvhdDuration(fs, 0, fs.Length, 0);
            if (!double.IsFinite(sec) || sec <= 0 || sec >= 86400) return 0;
            return Math.Round(sec, 2);
        }
        catch
        {
            return 0;
        }
    }

    private static double FindMvhdDuration(FileStream fs, long start, long end, int depth)
    {
        if (depth > MaxBoxDepth || start < 0 || end <= start || end > fs.Length)
            return 0;

        var pos = start;
        Span<byte> hdr = stackalloc byte[16];

        for (var i = 0; i < MaxBoxesPerLevel && pos <= end - 8; i++)
        {
            fs.Position = pos;
            if (!ReadExact(fs, hdr[..8])) return 0;

            var size32 = BinaryPrimitives.ReadUInt32BigEndian(hdr[..4]);
            var type = BinaryPrimitives.ReadUInt32BigEndian(hdr.Slice(4, 4));

            long boxSize;
            long hdrLen;
            if (size32 == 1)
            {
                if (end - pos < 16) return 0;
                if (!ReadExact(fs, hdr.Slice(8, 8))) return 0;
                var size64 = BinaryPrimitives.ReadUInt64BigEndian(hdr.Slice(8, 8));
                if (size64 > long.MaxValue) return 0;
                boxSize = (long)size64;
                hdrLen = 16;
            }
            else if (size32 == 0)
            {
                boxSize = end - pos;
                hdrLen = 8;
            }
            else
            {
                boxSize = size32;
                hdrLen = 8;
            }

            if (boxSize < hdrLen || boxSize > end - pos) return 0;

            var payloadStart = pos + hdrLen;
            var payloadEnd = pos + boxSize;

            // 'mvhd' = 0x6D766864
            if (type == 0x6D766864u)
            {
                var payloadLen = payloadEnd - payloadStart;
                if (payloadLen < 20) return 0;

                var toRead = (int)Math.Min(payloadLen, 32);
                Span<byte> mvhd = stackalloc byte[32];
                fs.Position = payloadStart;
                if (!ReadExact(fs, mvhd[..toRead])) return 0;

                var version = mvhd[0];
                uint timescale;
                double duration;
                if (version == 0)
                {
                    if (toRead < 20) return 0;
                    timescale = BinaryPrimitives.ReadUInt32BigEndian(mvhd.Slice(12, 4));
                    duration = BinaryPrimitives.ReadUInt32BigEndian(mvhd.Slice(16, 4));
                }
                else if (version == 1)
                {
                    if (toRead < 32) return 0;
                    timescale = BinaryPrimitives.ReadUInt32BigEndian(mvhd.Slice(20, 4));
                    duration = BinaryPrimitives.ReadUInt64BigEndian(mvhd.Slice(24, 8));
                }
                else
                {
                    return 0;
                }

                if (timescale == 0 || !double.IsFinite(duration) || duration <= 0) return 0;
                return duration / timescale;
            }

            // 'moov' = 0x6D6F6F76
            if (type == 0x6D6F6F76u && depth < MaxBoxDepth)
            {
                var found = FindMvhdDuration(fs, payloadStart, payloadEnd, depth + 1);
                if (found > 0) return found;
            }

            pos = payloadEnd;
        }

        return 0;
    }

    private static bool ReadExact(Stream stream, Span<byte> buffer)
    {
        var total = 0;
        while (total < buffer.Length)
        {
            var n = stream.Read(buffer[total..]);
            if (n <= 0) return false;
            total += n;
        }
        return true;
    }

    public static Mp4HighlightInfo? TryParse(string filePath)
    {
        try
        {
            if (!File.Exists(filePath)) return null;

            using var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            if (fs.Length < 64) return null;

            var toRead = (int)Math.Min(TailReadBytes, fs.Length);
            fs.Seek(-toRead, SeekOrigin.End);
            var tail = new byte[toRead];
            var totalRead = 0;
            while (totalRead < toRead)
            {
                var n = fs.Read(tail, totalRead, toRead - totalRead);
                if (n <= 0) break;
                totalRead += n;
            }
            if (totalRead < MarkerBytes.Length + 16) return null;

            var span = tail.AsSpan(0, totalRead);
            var markerIdx = span.IndexOf(MarkerBytes);
            if (markerIdx < 0) return null;

            var metaOffset = markerIdx + MarkerBytes.Length;
            if (metaOffset + 10 > span.Length) return null;

            // Xtra property value entry: [4B count BE][4B propSize BE][2B type BE (8=UTF16LE)][UTF16LE data]
            var propSize = BinaryPrimitives.ReadInt32BigEndian(span.Slice(metaOffset + 4, 4));
            var valueType = BinaryPrimitives.ReadUInt16BigEndian(span.Slice(metaOffset + 8, 2));
            if (valueType != 8 || propSize <= 6) return null;

            var strStart = metaOffset + 10;
            var maxBytes = Math.Min(propSize - 6, span.Length - strStart);
            if (maxBytes <= 0) return null;

            var strBytes = span.Slice(strStart, maxBytes);
            var evenLen = strBytes.Length & ~1;
            var rawText = Encoding.Unicode.GetString(strBytes[..evenLen]).TrimEnd('\0');
            if (string.IsNullOrWhiteSpace(rawText)) return null;

            // Format: "<Hash>.<Version>:<Base64Payload>:<Signature>" (or standalone Base64 in older versions)
            var parts = rawText.Split(':', StringSplitOptions.RemoveEmptyEntries);
            var base64Payload = parts.Length >= 2 ? parts[1] : parts[0];

            var payload = DecodeBase64Flexible(base64Payload);
            if (payload == null || payload.Length < 12) return null;

            var mapId = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(0x00, 2));
            var heroId = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(0x08, 2));

            DateTime? capturedLocal = null;
            if (payload.Length >= 0x1C)
            {
                var unixSec = BinaryPrimitives.ReadUInt32LittleEndian(payload.AsSpan(0x18, 4));
                if (unixSec is > 1_400_000_000 and < 2_500_000_000)
                {
                    capturedLocal = DateTimeOffset.FromUnixTimeSeconds(unixSec).LocalDateTime;
                }
            }

            var highlightType = "亮眼表现";
            if (payload.Length > 0x28)
            {
                highlightType = payload[0x28] switch
                {
                    0x02 => "全场最佳",
                    0x08 => "手动录制",
                    _ => "亮眼表现"
                };
            }

            var heroName = HeroParser.HeroById.TryGetValue(heroId, out var h) ? h : string.Empty;
            var mapName = HeroParser.MapById.TryGetValue(mapId, out var m) ? m : string.Empty;

            return new Mp4HighlightInfo(heroName, mapName, highlightType, capturedLocal, heroId, mapId);
        }
        catch
        {
            return null;
        }
    }

    private static byte[]? DecodeBase64Flexible(string s)
    {
        try
        {
            var trimmed = s.Trim();
            var mod = trimmed.Length % 4;
            if (mod != 0) trimmed = trimmed.PadRight(trimmed.Length + (4 - mod), '=');
            return Convert.FromBase64String(trimmed);
        }
        catch
        {
            return null;
        }
    }
}
