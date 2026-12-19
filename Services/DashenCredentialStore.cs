using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using OwPotgManager.Models;

namespace OwPotgManager.Services;

/// <summary>
/// Persists NetEase Dashen credentials encrypted with Windows DPAPI (CurrentUser scope).
/// </summary>
public sealed class DashenCredentialStore
{
    private readonly object _lock = new();
    private readonly string _authFilePath;
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("OwPotgManager.DashenAuth.v1");
    private static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = false };

    public DashenCredentialStore(string? customDataDir = null)
    {
        var dataDir = customDataDir ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "OwPotgManager");
        Directory.CreateDirectory(dataDir);
        _authFilePath = Path.Combine(dataDir, "dashen-auth.dat");
    }

    public string AuthFilePath => _authFilePath;

    public DashenCredential? Load()
    {
        lock (_lock)
        {
            if (!File.Exists(_authFilePath)) return null;
            try
            {
                var cipher = File.ReadAllBytes(_authFilePath);
                if (cipher.Length == 0) return null;
                var plain = UnprotectBytes(cipher);
                var json = Encoding.UTF8.GetString(plain);
                var cred = JsonSerializer.Deserialize<DashenCredential>(json, JsonOpts);
                if (cred == null || string.IsNullOrWhiteSpace(cred.RoleId) || string.IsNullOrWhiteSpace(cred.Token))
                    return null;
                return cred;
            }
            catch
            {
                return null;
            }
        }
    }

    public void Save(DashenCredential cred)
    {
        ArgumentNullException.ThrowIfNull(cred);
        lock (_lock)
        {
            var normalized = new DashenCredential
            {
                RoleId = cred.RoleId.Trim(),
                Token = cred.Token.Trim(),
                Dts = cred.Dts > 0 ? cred.Dts : 2026,
                Server = cred.Server > 0 ? cred.Server : 1,
                SavedBattleTag = cred.SavedBattleTag?.Trim() ?? string.Empty,
                SelfCustomerToken = cred.SelfCustomerToken?.Trim() ?? string.Empty,
                UpdatedAt = DateTime.UtcNow
            };
            var json = JsonSerializer.Serialize(normalized, JsonOpts);
            var cipher = ProtectBytes(Encoding.UTF8.GetBytes(json));
            var tmp = _authFilePath + ".tmp";
            File.WriteAllBytes(tmp, cipher);
            File.Move(tmp, _authFilePath, overwrite: true);
        }
    }

    public void UpdateSavedBattleTag(string battleTag)
    {
        if (string.IsNullOrWhiteSpace(battleTag)) return;
        lock (_lock)
        {
            var existing = Load();
            if (existing == null) return;
            if (string.Equals(existing.SavedBattleTag, battleTag.Trim(), StringComparison.Ordinal)) return;
            existing.SavedBattleTag = battleTag.Trim();
            Save(existing);
        }
    }

    public void UpdateSelfCustomerToken(string customerToken)
    {
        if (string.IsNullOrWhiteSpace(customerToken)) return;
        var trimmed = customerToken.Trim();
        lock (_lock)
        {
            var existing = Load();
            if (existing == null) return;
            if (string.Equals(existing.SelfCustomerToken, trimmed, StringComparison.Ordinal)) return;
            existing.SelfCustomerToken = trimmed;
            Save(existing);
        }
    }

    public void Clear()
    {
        lock (_lock)
        {
            try
            {
                if (File.Exists(_authFilePath)) File.Delete(_authFilePath);
            }
            catch
            {
                // Ignore transient file deletion errors
            }
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct DataBlob
    {
        public int cbData;
        public nint pbData;
    }

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CryptProtectData(
        ref DataBlob pDataIn,
        string? szDataDescr,
        ref DataBlob pOptionalEntropy,
        nint pvReserved,
        nint pPromptStruct,
        int dwFlags,
        out DataBlob pDataOut);

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CryptUnprotectData(
        ref DataBlob pDataIn,
        nint ppszDataDescr,
        ref DataBlob pOptionalEntropy,
        nint pvReserved,
        nint pPromptStruct,
        int dwFlags,
        out DataBlob pDataOut);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern nint LocalFree(nint hMem);

    private static byte[] ProtectBytes(byte[] plain) => TransformDpapi(plain, protect: true);
    private static byte[] UnprotectBytes(byte[] cipher) => TransformDpapi(cipher, protect: false);

    private static byte[] TransformDpapi(byte[] input, bool protect)
    {
        var inHandle = GCHandle.Alloc(input, GCHandleType.Pinned);
        var entHandle = GCHandle.Alloc(Entropy, GCHandleType.Pinned);
        var outBlob = default(DataBlob);
        try
        {
            var inBlob = new DataBlob { cbData = input.Length, pbData = inHandle.AddrOfPinnedObject() };
            var entBlob = new DataBlob { cbData = Entropy.Length, pbData = entHandle.AddrOfPinnedObject() };
            const int cryptProtectUiForbidden = 0x1;
            var ok = protect
                ? CryptProtectData(ref inBlob, null, ref entBlob, nint.Zero, nint.Zero, cryptProtectUiForbidden, out outBlob)
                : CryptUnprotectData(ref inBlob, nint.Zero, ref entBlob, nint.Zero, nint.Zero, cryptProtectUiForbidden, out outBlob);
            if (!ok)
                throw new InvalidOperationException($"Windows DPAPI 操作失败 (Win32Error={Marshal.GetLastWin32Error()})");
            var output = new byte[outBlob.cbData];
            Marshal.Copy(outBlob.pbData, output, 0, outBlob.cbData);
            return output;
        }
        finally
        {
            if (outBlob.pbData != nint.Zero) LocalFree(outBlob.pbData);
            inHandle.Free();
            entHandle.Free();
        }
    }
}
