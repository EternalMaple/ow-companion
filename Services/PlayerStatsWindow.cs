using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using OwPotgManager.Models;

namespace OwPotgManager.Services;

public sealed class PlayerStatsWindow : Form
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    private readonly string _baseUrl;
    private readonly CoreWebView2Environment? _sharedEnv;
    private readonly WebView2 _webView = new() { Dock = DockStyle.Fill };

    private bool _initializing;
    private bool _webViewReady;
    private bool _pageLoaded;
    private bool _disposing;
    private DashenPlayerWindowRequest? _pendingTarget;

    public PlayerStatsWindow(string baseUrl, CoreWebView2Environment? sharedEnv)
    {
        _baseUrl = baseUrl;
        _sharedEnv = sharedEnv;

        Text = "玩家战绩详情";
        Size = new Size(1080, 780);
        MinimumSize = new Size(860, 600);
        BackColor = Color.FromArgb(15, 20, 30);
        StartPosition = FormStartPosition.CenterScreen;

        Controls.Add(_webView);

        FormClosing += (_, _) => _disposing = true;
    }

    public void ShowOrUpdatePlayer(DashenPlayerWindowRequest req)
    {
        if (IsDisposed || _disposing) return;

        Text = string.IsNullOrWhiteSpace(req.BattleTag)
            ? "玩家战绩详情"
            : $"玩家战绩 - {req.BattleTag}";

        if (!Visible)
            Show();

        if (WindowState == FormWindowState.Minimized)
            WindowState = FormWindowState.Normal;
        Activate();

        if (_webViewReady && _pageLoaded && _webView.CoreWebView2 != null)
        {
            _pendingTarget = null;
            _ = DispatchTargetAsync(req);
            return;
        }

        _pendingTarget = req;
        if (!_initializing && !_webViewReady)
        {
            _initializing = true;
            _ = InitializeAndNavigateAsync();
        }
    }

    private async Task InitializeAndNavigateAsync()
    {
        try
        {
            var env = _sharedEnv;
            if (env == null)
            {
                var userDataDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "OwPotgManager",
                    "WebView2");
                Directory.CreateDirectory(userDataDir);
                env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
            }

            if (IsDisposed || _disposing) return;

            await _webView.EnsureCoreWebView2Async(env);
            if (IsDisposed || _disposing || _webView.CoreWebView2 == null) return;

            _webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
            _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
            _webView.CoreWebView2.NavigationCompleted += OnNavigationCompleted;
            _webViewReady = true;

            var targetUrl = BuildTargetUrl(_pendingTarget);
            _webView.CoreWebView2.Navigate(targetUrl);
        }
        catch (Exception ex)
        {
            _initializing = false;
            if (!IsDisposed && !_disposing)
            {
                MessageBox.Show(
                    this,
                    $"初始化玩家战绩窗口失败。\n\n详细信息：{ex.Message}",
                    "打开失败",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning);
                Close();
            }
        }
    }

    private string BuildTargetUrl(DashenPlayerWindowRequest? req)
    {
        var basePath = _baseUrl.TrimEnd('/') + "/?view=player";
        if (req == null) return basePath;
        var parts = new List<string>(5) { "view=player" };
        if (!string.IsNullOrWhiteSpace(req.BattleTag))
            parts.Add("battleTag=" + Uri.EscapeDataString(req.BattleTag.Trim()));
        if (!string.IsNullOrWhiteSpace(req.CustomerToken))
            parts.Add("customerToken=" + Uri.EscapeDataString(req.CustomerToken.Trim()));
        if (!string.IsNullOrWhiteSpace(req.GameMode))
            parts.Add("gameMode=" + Uri.EscapeDataString(req.GameMode.Trim()));
        if (!string.IsNullOrWhiteSpace(req.Season))
            parts.Add("season=" + Uri.EscapeDataString(req.Season.Trim()));
        return _baseUrl.TrimEnd('/') + "/?" + string.Join("&", parts);
    }

    private void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        if (IsDisposed || _disposing) return;
        _pageLoaded = true;
        if (!e.IsSuccess || _pendingTarget == null) return;

        var target = _pendingTarget;
        _pendingTarget = null;
        _ = DispatchTargetAsync(target);
    }

    private async Task DispatchTargetAsync(DashenPlayerWindowRequest req)
    {
        try
        {
            if (IsDisposed || _disposing || _webView.CoreWebView2 == null) return;
            var json = JsonSerializer.Serialize(req, JsonOpts)
                .Replace("\u2028", "\\u2028", StringComparison.Ordinal)
                .Replace("\u2029", "\\u2029", StringComparison.Ordinal);
            // 始终先写入 window.__pendingPlayerWindowTarget，避免 React ESM 异步挂载晚于 NavigationCompleted 导致目标丢失。
            var script = $"(function(t){{window.__pendingPlayerWindowTarget=t;if(typeof window.__openPlayerWindowTarget==='function'){{window.__openPlayerWindowTarget(t);}}}})({json});";
            await _webView.CoreWebView2.ExecuteScriptAsync(script);
        }
        catch
        {
            // Ignore transient script dispatch failures if window is closing
        }
    }
}
