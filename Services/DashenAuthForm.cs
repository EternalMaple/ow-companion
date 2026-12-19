using System.Globalization;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using OwPotgManager.Models;

namespace OwPotgManager.Services;

/// <summary>
/// Modal WebView2 dialog that lets the user log in to NetEase Dashen and actively exchanges session cookies
/// via NetEase's official JS/WASM signer for Overwatch Battle.net report credentials.
/// </summary>
public sealed class DashenAuthForm : Form
{
    private const string DashenHomeUrl = "https://ds.163.com/";

    private readonly WebView2 _webView = new() { Dock = DockStyle.Fill };
    private readonly Label _statusLabel;
    private readonly Button _btnRecheck;
    private readonly Panel _roleBar;
    private readonly ComboBox _roleCombo;
    private readonly Button _btnUseRole;
    private readonly System.Windows.Forms.Timer _pollTimer;

    private bool _captured;
    private bool _exchanging;
    private bool _awaitingManualRolePick;
    private bool _zeroRolesDetected;
    private bool _autoPausedOnError;
    private string _lastNotLoggedInFingerprint = string.Empty;
    private DateTime _lastNotLoggedInCheckUtc = DateTime.MinValue;

    public DashenCredential? CapturedCredential { get; private set; }

    public DashenAuthForm()
    {
        Text = "登录网易大神 - 守望先锋小助手";
        Width = 980;
        Height = 720;
        MinimumSize = new Size(760, 560);
        StartPosition = FormStartPosition.CenterParent;
        BackColor = Color.FromArgb(18, 24, 36);
        ForeColor = Color.White;

        var toolbar = new Panel
        {
            Dock = DockStyle.Top,
            Height = 48,
            Padding = new Padding(12, 8, 12, 8),
            BackColor = Color.FromArgb(24, 32, 48)
        };

        _statusLabel = new Label
        {
            Dock = DockStyle.Fill,
            Text = "请扫码或账号登录网易大神，登录后将自动同步暴雪战网角色与战绩令牌（无需寻找战绩页面）",
            TextAlign = ContentAlignment.MiddleLeft,
            ForeColor = Color.FromArgb(224, 232, 245),
            AutoEllipsis = true
        };

        _btnRecheck = CreateToolbarButton("重新检测", 116, Color.FromArgb(46, 118, 214));
        _btnRecheck.Click += OnRecheckClick;

        var btnRefresh = CreateToolbarButton("刷新", 68, Color.FromArgb(42, 54, 78));
        btnRefresh.Click += (_, _) => _webView.CoreWebView2?.Reload();

        var btnHome = CreateToolbarButton("网易大神主页", 108, Color.FromArgb(234, 126, 36));
        btnHome.Click += (_, _) => _webView.CoreWebView2?.Navigate(DashenHomeUrl);

        toolbar.Controls.Add(_statusLabel);
        toolbar.Controls.Add(_btnRecheck);
        toolbar.Controls.Add(btnRefresh);
        toolbar.Controls.Add(btnHome);

        _roleBar = new Panel
        {
            Dock = DockStyle.Top,
            Height = 42,
            Padding = new Padding(12, 6, 12, 6),
            BackColor = Color.FromArgb(30, 41, 61),
            Visible = false
        };

        var roleTitle = new Label
        {
            Dock = DockStyle.Left,
            Width = 112,
            Text = "选择战网角色：",
            TextAlign = ContentAlignment.MiddleLeft,
            ForeColor = Color.FromArgb(224, 232, 245)
        };

        _roleCombo = new ComboBox
        {
            Dock = DockStyle.Fill,
            DropDownStyle = ComboBoxStyle.DropDownList,
            BackColor = Color.FromArgb(20, 27, 40),
            ForeColor = Color.White,
            FlatStyle = FlatStyle.Flat
        };

        _btnUseRole = CreateToolbarButton("使用所选账号", 112, Color.FromArgb(34, 150, 96));
        _btnUseRole.Enabled = false;
        _btnUseRole.Click += OnUseSelectedRoleClick;

        _roleBar.Controls.Add(_roleCombo);
        _roleBar.Controls.Add(roleTitle);
        _roleBar.Controls.Add(_btnUseRole);

        Controls.Add(_webView);
        Controls.Add(_roleBar);
        Controls.Add(toolbar);

        _pollTimer = new System.Windows.Forms.Timer { Interval = 1200 };
        _pollTimer.Tick += async (_, _) => await TryExchangeFromCookiesAsync(force: false);

        Load += OnFormLoad;
    }

    private static Button CreateToolbarButton(string text, int width, Color backColor)
    {
        var btn = new Button
        {
            Dock = DockStyle.Right,
            Width = width,
            Text = text,
            FlatStyle = FlatStyle.Flat,
            BackColor = backColor,
            ForeColor = Color.White,
            Margin = new Padding(6, 0, 0, 0)
        };
        btn.FlatAppearance.BorderSize = 0;
        return btn;
    }

    private sealed record RoleOption(string RoleId, string RoleName, string Server)
    {
        public override string ToString() =>
            string.IsNullOrWhiteSpace(RoleName) ? RoleId : $"{RoleName} ({RoleId})";
    }

    private async void OnFormLoad(object? sender, EventArgs e)
    {
        try
        {
            var userDataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "OwPotgManager",
                "WebView2");
            Directory.CreateDirectory(userDataDir);

            var env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
            await _webView.EnsureCoreWebView2Async(env);

            var core = _webView.CoreWebView2;
            core.WebMessageReceived += OnWebMessageReceived;
            core.NavigationCompleted += OnNavigationCompleted;

            // Keep passive capture fallback if the user visits a stats H5 page directly
            core.AddWebResourceRequestedFilter("*://datamsapi.ds.163.com/*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += OnWebResourceRequested;
            core.WebResourceResponseReceived += OnWebResourceResponseReceived;

            core.Navigate(DashenHomeUrl);
            _pollTimer.Start();
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                this,
                $"初始化网易大神登录窗口失败：{ex.Message}",
                "错误",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            DialogResult = DialogResult.Cancel;
            Close();
        }
    }

    private void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        if (_captured) return;
        _exchanging = false;
        _autoPausedOnError = false;
        if (!e.IsSuccess) return;
        _ = TryExchangeFromCookiesAsync(force: false);
    }

    private async void OnRecheckClick(object? sender, EventArgs e)
    {
        if (_exchanging)
        {
            SetStatus("正在检测登录状态，请稍候...");
            return;
        }
        _awaitingManualRolePick = false;
        _zeroRolesDetected = false;
        _autoPausedOnError = false;
        _lastNotLoggedInFingerprint = string.Empty;
        _roleBar.Visible = false;
        _btnUseRole.Enabled = false;
        _btnRecheck.Text = "重新检测";
        SetStatus("正在主动检测网易大神登录状态与战网绑定角色...");
        await TryExchangeFromCookiesAsync(force: true);
    }

    private async void OnUseSelectedRoleClick(object? sender, EventArgs e)
    {
        if (_exchanging)
        {
            SetStatus("正在获取战绩查询令牌，请稍候...");
            return;
        }
        if (_roleCombo.SelectedItem is not RoleOption role)
        {
            SetStatus("请先在下拉列表中选择一个战网角色", isError: true);
            return;
        }
        _awaitingManualRolePick = false;
        _autoPausedOnError = false;
        SetStatus($"正在为 {role} 获取战绩查询令牌...");
        await TryExchangeFromCookiesAsync(force: true, selectedRole: role);
    }

    private async Task TryExchangeFromCookiesAsync(bool force, RoleOption? selectedRole = null)
    {
        if (_captured || _exchanging || IsDisposed) return;
        if (!force && (_awaitingManualRolePick || _zeroRolesDetected || _autoPausedOnError)) return;

        var core = _webView.CoreWebView2;
        if (core == null) return;
        if (!Uri.TryCreate(core.Source, UriKind.Absolute, out var currentUri) ||
            !string.Equals(currentUri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(currentUri.Host, "ds.163.com", StringComparison.OrdinalIgnoreCase))
        {
            if (force)
                SetStatus("当前不在 https://ds.163.com 页面，请先返回网易大神主页后重试", isError: true);
            return;
        }

        _exchanging = true;
        var scriptDispatched = false;
        try
        {
            var cookies = await core.CookieManager.GetCookiesAsync(DashenHomeUrl);
            var godUuid = FindCookieValue(cookies, "GOD_UUID");
            var xsrfToken = FindCookieValue(cookies, "GL-XSRF-TOKEN");
            var cst = FindCookieValue(cookies, "cst");
            var timeDiff = FindCookieValue(cookies, "time_diff");

            if (string.IsNullOrWhiteSpace(godUuid) || string.IsNullOrWhiteSpace(xsrfToken))
            {
                if (force)
                    SetStatus("尚未检测到完整登录 Cookie（请先在下方完成扫码或账号登录）", isError: true);
                return;
            }

            var fingerprint = $"{godUuid}|{xsrfToken}";
            if (!force &&
                string.Equals(fingerprint, _lastNotLoggedInFingerprint, StringComparison.Ordinal) &&
                (DateTime.UtcNow - _lastNotLoggedInCheckUtc).TotalSeconds < 4.5)
            {
                return;
            }

            if (selectedRole == null)
                SetStatus("检测到网易大神登录凭证，正在同步暴雪战网角色...");

            _lastNotLoggedInFingerprint = fingerprint;
            var script = BuildExchangeScript(godUuid, xsrfToken, cst, timeDiff, selectedRole);
            scriptDispatched = true;
            await core.ExecuteScriptAsync(script);
        }
        catch (Exception ex)
        {
            scriptDispatched = false;
            SetStatus($"执行凭证同步脚本失败：{ex.Message}", isError: true);
        }
        finally
        {
            if (!scriptDispatched)
                _exchanging = false;
        }
    }

    private static string FindCookieValue(IReadOnlyList<CoreWebView2Cookie> cookies, string name)
    {
        foreach (var c in cookies)
        {
            if (string.Equals(c.Name, name, StringComparison.OrdinalIgnoreCase) && !string.IsNullOrWhiteSpace(c.Value))
                return c.Value.Trim();
        }
        return string.Empty;
    }

    private void SetStatus(string text, bool isError = false)
    {
        if (IsDisposed) return;
        _statusLabel.Text = text;
        _statusLabel.ForeColor = isError
            ? Color.FromArgb(255, 168, 152)
            : Color.FromArgb(224, 232, 245);
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (_captured || IsDisposed) return;

        if (!Uri.TryCreate(e.Source, UriKind.Absolute, out var srcUri) ||
            !string.Equals(srcUri.Host, "ds.163.com", StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        string raw;
        try
        {
            raw = e.TryGetWebMessageAsString();
        }
        catch
        {
            return;
        }
        if (string.IsNullOrWhiteSpace(raw)) return;

        try
        {
            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return;
            var msgType = root.TryGetProperty("type", out var tEl) ? tEl.GetString() : null;
            if (string.IsNullOrWhiteSpace(msgType)) return;

            switch (msgType)
            {
                case "auth_status":
                    if (root.TryGetProperty("message", out var statusEl) && !string.IsNullOrWhiteSpace(statusEl.GetString()))
                        SetStatus(statusEl.GetString()!);
                    break;

                case "auth_not_logged_in":
                    _exchanging = false;
                    _lastNotLoggedInCheckUtc = DateTime.UtcNow;
                    SetStatus("请扫码或账号登录网易大神，登录后将自动同步暴雪战网角色与战绩令牌（无需寻找战绩页面）");
                    break;

                case "auth_no_roles":
                    _exchanging = false;
                    _zeroRolesDetected = true;
                    _btnRecheck.Text = "重新检测绑定角色";
                    SetStatus("已登录网易大神，但未检测到绑定的暴雪战网账号，请先在网易大神 App 中绑定战网角色后再重试", isError: true);
                    break;

                case "auth_roles":
                    _exchanging = false;
                    HandleMultipleRoles(root);
                    break;

                case "auth_done":
                    _exchanging = false;
                    HandleAuthDone(root);
                    break;

                case "auth_error":
                    _exchanging = false;
                    _autoPausedOnError = true;
                    var errMsg = root.TryGetProperty("message", out var errEl) ? errEl.GetString() : null;
                    SetStatus(string.IsNullOrWhiteSpace(errMsg) ? "同步网易大神战绩令牌失败，请点击“重新检测”重试" : $"同步失败：{errMsg}", isError: true);
                    break;
            }
        }
        catch
        {
            // Ignore unrelated page postMessage payloads
        }
    }

    private void HandleMultipleRoles(JsonElement root)
    {
        if (!root.TryGetProperty("roles", out var rolesEl) || rolesEl.ValueKind != JsonValueKind.Array)
            return;

        _roleCombo.Items.Clear();
        foreach (var item in rolesEl.EnumerateArray())
        {
            var roleId = ReadJsonString(item, "roleId");
            if (string.IsNullOrWhiteSpace(roleId)) continue;
            var roleName = ReadJsonString(item, "roleName");
            var server = ReadJsonString(item, "server");
            _roleCombo.Items.Add(new RoleOption(roleId, roleName, string.IsNullOrWhiteSpace(server) ? "1" : server));
        }

        if (_roleCombo.Items.Count == 0)
        {
            _zeroRolesDetected = true;
            _btnRecheck.Text = "重新检测绑定角色";
            SetStatus("已登录网易大神，但未检测到绑定的暴雪战网账号，请先在网易大神 App 中绑定战网角色后再重试", isError: true);
            return;
        }

        _roleCombo.SelectedIndex = 0;
        _roleBar.Visible = true;
        _btnUseRole.Enabled = true;
        _awaitingManualRolePick = true;
        SetStatus($"检测到 {_roleCombo.Items.Count} 个暴雪战网角色，请在上方选择账号后点击“使用所选账号”");
    }

    private void HandleAuthDone(JsonElement root)
    {
        var ok = root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
        var token = ReadJsonString(root, "token");
        var roleId = ReadJsonString(root, "roleId");
        if (!ok || string.IsNullOrWhiteSpace(token) || string.IsNullOrWhiteSpace(roleId))
        {
            SetStatus("未能获取到有效的战绩查询令牌，请点击“重新检测”重试", isError: true);
            return;
        }

        var serverStr = ReadJsonString(root, "server");
        var dtsStr = ReadJsonString(root, "dts");
        var battleTag = ReadJsonString(root, "savedBattleTag");

        CompleteCapture(new DashenCredential
        {
            RoleId = roleId,
            Token = token,
            Server = ParsePositiveInt(serverStr, 1),
            Dts = ParsePositiveInt(dtsStr, 2026),
            SavedBattleTag = battleTag
        });
    }

    private static string ReadJsonString(JsonElement obj, string propName)
    {
        if (!obj.TryGetProperty(propName, out var el)) return string.Empty;
        return el.ValueKind switch
        {
            JsonValueKind.String => el.GetString()?.Trim() ?? string.Empty,
            JsonValueKind.Number => el.ToString(),
            _ => string.Empty
        };
    }

    private static int ParsePositiveInt(string? raw, int fallback) =>
        int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var val) && val > 0 ? val : fallback;

    private void OnWebResourceRequested(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        if (_captured) return;

        var headers = e.Request.Headers;
        var token = TryReadHeader(headers, "GL-Bigdata-Auth-Token");
        var roleId = TryReadHeader(headers, "GL-Bigdata-Role-Id");
        if (string.IsNullOrWhiteSpace(token) || string.IsNullOrWhiteSpace(roleId)) return;

        var dts = ParsePositiveInt(TryReadHeader(headers, "GL-Bigdata-Dts"), 2026);
        var server = ParsePositiveInt(TryReadHeader(headers, "GL-Bigdata-Server"), 1);

        CompleteCapture(new DashenCredential
        {
            RoleId = roleId.Trim(),
            Token = token.Trim(),
            Dts = dts,
            Server = server
        });
    }

    private async void OnWebResourceResponseReceived(object? sender, CoreWebView2WebResourceResponseReceivedEventArgs e)
    {
        if (_captured) return;

        var uri = e.Request.Uri;
        if (string.IsNullOrWhiteSpace(uri) ||
            !uri.Contains("inf.ds.163.com/v1/web/game/report/getReportToken", StringComparison.OrdinalIgnoreCase))
            return;

        if (e.Response == null || e.Response.StatusCode < 200 || e.Response.StatusCode >= 300) return;

        try
        {
            using var stream = await e.Response.GetContentAsync();
            if (stream == null) return;
            using var doc = await JsonDocument.ParseAsync(stream);
            if (!doc.RootElement.TryGetProperty("result", out var res) || res.ValueKind != JsonValueKind.Object)
                return;

            var token = ReadJsonString(res, "token");
            var roleId = ReadJsonString(res, "roleId");
            if (string.IsNullOrWhiteSpace(token) || string.IsNullOrWhiteSpace(roleId)) return;

            var dts = ParsePositiveInt(ReadJsonString(res, "dts"), 2026);
            var server = ParsePositiveInt(ReadJsonString(res, "server"), 1);

            CompleteCapture(new DashenCredential
            {
                RoleId = roleId,
                Token = token,
                Dts = dts,
                Server = server
            });
        }
        catch
        {
            // Ignore transient response stream errors or non-JSON payloads
        }
    }

    private void CompleteCapture(DashenCredential cred)
    {
        if (_captured || IsDisposed) return;
        _captured = true;
        _pollTimer.Stop();
        CapturedCredential = cred;
        SetStatus("已成功同步网易大神凭证，正在关闭窗口...");
        BeginInvoke(() =>
        {
            if (IsDisposed) return;
            DialogResult = DialogResult.OK;
            Close();
        });
    }

    private static string? TryReadHeader(CoreWebView2HttpRequestHeaders headers, string name)
    {
        foreach (var kv in headers)
        {
            if (string.Equals(kv.Key, name, StringComparison.OrdinalIgnoreCase))
                return kv.Value;
        }
        return null;
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _pollTimer.Stop();
            _pollTimer.Dispose();
            if (_webView.CoreWebView2 != null)
            {
                _webView.CoreWebView2.WebMessageReceived -= OnWebMessageReceived;
                _webView.CoreWebView2.NavigationCompleted -= OnNavigationCompleted;
                _webView.CoreWebView2.WebResourceRequested -= OnWebResourceRequested;
                _webView.CoreWebView2.WebResourceResponseReceived -= OnWebResourceResponseReceived;
            }
            _webView.Dispose();
        }
        base.Dispose(disposing);
    }

    private static string BuildExchangeScript(
        string godUuid,
        string xsrfToken,
        string cst,
        string timeDiff,
        RoleOption? selectedRole)
    {
        var argsJson = JsonSerializer.Serialize(new
        {
            godUuid,
            xsrfToken,
            cst,
            timeDiff,
            selectedRole = selectedRole == null
                ? null
                : new { roleId = selectedRole.RoleId, server = selectedRole.Server, roleName = selectedRole.RoleName }
        });
        return JsExchangeTemplate.Replace("/*__ARGS__*/null", argsJson);
    }

    private const string JsExchangeTemplate = """
        (async function (args) {
          const post = (payload) => {
            try { window.chrome?.webview?.postMessage(JSON.stringify(payload)); } catch (_) {}
          };
          if (location.hostname !== 'ds.163.com') return;
          if (window.__owAuthRunning) return;
          window.__owAuthRunning = true;
          try {
            const readCookie = (name) => {
              const parts = document.cookie ? document.cookie.split('; ') : [];
              for (const p of parts) {
                const i = p.indexOf('=');
                if (i > 0 && p.slice(0, i) === name) return decodeURIComponent(p.slice(i + 1));
              }
              return '';
            };
            const godUuid = (args?.godUuid || readCookie('GOD_UUID') || '').trim();
            const xsrfToken = (args?.xsrfToken || readCookie('GL-XSRF-TOKEN') || '').trim();
            const cstSeed = (args?.cst || readCookie('cst') || localStorage.getItem('cst') || '').trim();
            const tdSeed = (args?.timeDiff || readCookie('time_diff') || localStorage.getItem('time_diff') || '').trim();
            if (!godUuid || !xsrfToken) {
              post({ type: 'auth_not_logged_in', reason: 'missing_cookies' });
              return;
            }
            localStorage.setItem('csrf', xsrfToken);
            if (cstSeed) {
              localStorage.setItem('cst', cstSeed);
              localStorage.setItem('time_diff', tdSeed || '0');
            } else {
              localStorage.removeItem('cst');
              localStorage.removeItem('time_diff');
            }

            let deviceId = localStorage.getItem('ow_gl_device_id');
            if (!deviceId || deviceId.length < 16) {
              const b = new Uint8Array(16);
              crypto.getRandomValues(b);
              deviceId = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
              localStorage.setItem('ow_gl_device_id', deviceId);
            }

            const createSigner = async () => {
              if (!window.sig) {
                await new Promise((resolve, reject) => {
                  const ex = document.querySelector('script[data-ow-sig="1"]');
                  if (ex) {
                    if (window.sig) { resolve(); return; }
                    ex.addEventListener('load', () => resolve(), { once: true });
                    ex.addEventListener('error', () => reject(new Error('加载网易签名脚本失败')), { once: true });
                    return;
                  }
                  const s = document.createElement('script');
                  s.src = 'https://g.166.net/opd/latest/sig/bootstrap.js';
                  s.async = true;
                  s.dataset.owSig = '1';
                  s.onload = () => resolve();
                  s.onerror = () => reject(new Error('加载网易签名脚本失败'));
                  (document.head || document.documentElement).appendChild(s);
                });
              }
              if (!window.sig) throw new Error('window.sig 未初始化');
              let cand = window.sig;
              if (typeof cand.default === 'function') {
                const ret = await cand.default();
                cand = (ret && typeof ret.gen_sign === 'function') ? ret : (cand.default?.gen_sign ? cand.default : cand);
              } else if (cand.default && typeof cand.default.gen_sign === 'function') {
                cand = cand.default;
              }
              if (!cand || typeof cand.gen_sign !== 'function') throw new Error('签名器缺少 gen_sign 方法');
              return cand;
            };

            const parseApiResponse = async (path, resp) => {
              const txt = await resp.text();
              let json;
              try { json = JSON.parse(txt); } catch { throw new Error(`接口 ${path} 返回非 JSON (HTTP ${resp.status})`); }
              if (!resp.ok && json?.code == null) throw new Error(`接口 ${path} 请求失败 (HTTP ${resp.status})`);
              return json;
            };

            const unsignedGet = async (path) => {
              const resp = await fetch('https://inf.ds.163.com' + path, {
                method: 'GET',
                headers: {
                  'GL-ClientType': '61',
                  'GL-DeviceId': deviceId,
                  'GL-Uid': godUuid,
                  'GL-X-XSRF-TOKEN': xsrfToken,
                  'Accept': 'application/json, text/plain, */*'
                },
                credentials: 'include'
              });
              return parseApiResponse(path, resp);
            };

            const signedFetch = async (path, method, bodyObjOrRaw) => {
              const isPost = method.toUpperCase() === 'POST';
              const bodyStr = isPost ? (typeof bodyObjOrRaw === 'string' ? bodyObjOrRaw : JSON.stringify(bodyObjOrRaw ?? {})) : '';
              const signer = await createSigner();
              const rawSign = signer.gen_sign(bodyStr);
              let signObj = rawSign;
              if (typeof rawSign === 'string') {
                try { signObj = JSON.parse(rawSign); } catch { signObj = { sign: rawSign }; }
              }
              const sign = String(signObj?.sign || signObj?.checksum || '').trim();
              const nonceTs = String(signObj?.timestamp ?? '').trim();
              if (!sign || !nonceTs) throw new Error('官方签名器返回格式异常');
              const headers = {
                'GL-ClientType': '61',
                'GL-DeviceId': deviceId,
                'GL-Uid': godUuid,
                'GL-X-XSRF-TOKEN': xsrfToken,
                'GL-CheckSum': sign,
                'GL-Nonce': nonceTs,
                'Accept': 'application/json, text/plain, */*'
              };
              if (isPost) headers['Content-Type'] = 'application/json;charset=UTF-8';
              const resp = await fetch('https://inf.ds.163.com' + path, {
                method: isPost ? 'POST' : 'GET',
                headers,
                body: isPost ? bodyStr : undefined,
                credentials: 'include'
              });
              return parseApiResponse(path, resp);
            };

            let cstRefreshed = false;
            const refreshLoginCst = async () => {
              localStorage.setItem('csrf', xsrfToken);
              localStorage.removeItem('cst');
              localStorage.removeItem('time_diff');
              const signer = await createSigner();
              const csv = typeof signer.get_version === 'function' ? signer.get_version() : '';
              const loginRes = await signedFetch('/v1/web/base/login?csv=' + encodeURIComponent(csv || ''), 'POST', 'null');
              const lc = loginRes?.code ?? loginRes?.status;
              if (lc !== 200) throw new Error(loginRes?.errmsg || loginRes?.msg || `base/login 失败 (${lc})`);
              const cst = String(loginRes?.result?.cst || '').trim();
              const serverTs = Number(loginRes?.result?.timestamp);
              if (!cst || !Number.isFinite(serverTs) || serverTs <= 0) {
                throw new Error('base/login 响应缺少 cst 或 timestamp');
              }
              const diff = String(Date.now() - serverTs);
              localStorage.setItem('csrf', xsrfToken);
              localStorage.setItem('cst', cst);
              localStorage.setItem('time_diff', diff);
              cstRefreshed = true;
            };

            const fetchReportToken = async (role) => {
              post({ type: 'auth_status', message: '正在获取战绩查询令牌...' });
              const payload = { appKey: 'bn', roleId: String(role.roleId), server: '1', source: 1, type: 'yearly' };
              let tokRes = await signedFetch('/v1/web/game/report/getReportToken', 'POST', payload);
              let tc = tokRes?.code ?? tokRes?.status;
              if (tc !== 200 && tc !== 0 && !cstRefreshed) {
                await refreshLoginCst();
                tokRes = await signedFetch('/v1/web/game/report/getReportToken', 'POST', payload);
                tc = tokRes?.code ?? tokRes?.status;
              }
              if (tc !== 200 && tc !== 0) throw new Error(tokRes?.errmsg || tokRes?.msg || `getReportToken 失败 (${tc})`);
              const r = tokRes?.result || {};
              const token = String(r.token || '').trim();
              const resolvedRoleId = String(r.roleId || role.roleId || '').trim();
              if (!token || !resolvedRoleId) throw new Error('接口未返回有效的战绩令牌 (token)');
              post({
                type: 'auth_done', ok: true, token, roleId: resolvedRoleId,
                server: '1',
                dts: r.dts != null ? String(r.dts) : '',
                savedBattleTag: String(role.roleName || r.roleName || r.battleTag || '').trim()
              });
            };

            if (args?.selectedRole?.roleId) {
              if (!cstSeed && (!localStorage.getItem('cst') || !localStorage.getItem('time_diff'))) await refreshLoginCst();
              await fetchReportToken(args.selectedRole);
              return;
            }

            const userRes = await unsignedGet('/v1/web/base/mine/userInfo');
            if ((userRes?.code ?? userRes?.status) !== 200) {
              post({ type: 'auth_not_logged_in', code: userRes?.code ?? 0, msg: userRes?.errmsg || userRes?.msg || '' });
              return;
            }
            if (cstSeed) {
              localStorage.setItem('csrf', xsrfToken);
              localStorage.setItem('cst', cstSeed);
              localStorage.setItem('time_diff', tdSeed || '0');
            } else {
              await refreshLoginCst();
            }

            let roleRes = await signedFetch('/v1/web/role-web/list/getRoleBindingListByAppKey', 'POST', { appKey: 'bn' });
            let rc = roleRes?.code ?? roleRes?.status;
            if (rc !== 200 && rc !== 0 && !cstRefreshed) {
              await refreshLoginCst();
              roleRes = await signedFetch('/v1/web/role-web/list/getRoleBindingListByAppKey', 'POST', { appKey: 'bn' });
              rc = roleRes?.code ?? roleRes?.status;
            }
            if (rc !== 200 && rc !== 0) throw new Error(roleRes?.errmsg || roleRes?.msg || `获取绑定战网角色失败 (${rc})`);

            const raw = roleRes?.result;
            const list = Array.isArray(raw) ? raw : (raw?.list || raw?.roleList || raw?.roles || raw?.items || []);
            const seenRoleIds = new Set();
            const roles = [];
            for (const item of (Array.isArray(list) ? list : [])) {
              const role = (item && typeof item.appRoleDto === 'object' && item.appRoleDto) ? item.appRoleDto : item;
              const roleId = String(role?.roleId ?? role?.role_id ?? role?.id ?? '').trim();
              if (!/^\d+$/.test(roleId) || Number(roleId) <= 0 || seenRoleIds.has(roleId)) continue;
              seenRoleIds.add(roleId);
              const roleName = String(role?.nick ?? role?.name ?? role?.roleName ?? role?.nickName ?? role?.battleTag ?? '战网账号').trim() || '战网账号';
              const server = String(role?.serverName ?? role?.subtitle ?? role?.server ?? role?.serverId ?? '1').trim() || '1';
              roles.push({ roleId, roleName, server });
            }

            if (roles.length === 0) { post({ type: 'auth_no_roles' }); return; }
            if (roles.length > 1) { post({ type: 'auth_roles', roles }); return; }
            await fetchReportToken(roles[0]);
          } catch (err) {
            post({ type: 'auth_error', message: err?.message || String(err) });
          } finally {
            window.__owAuthRunning = false;
          }
        })(/*__ARGS__*/null);
        """;
}
