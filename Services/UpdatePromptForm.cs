using OwPotgManager.Models;

namespace OwPotgManager.Services;

internal sealed class UpdatePromptForm : Form
{
    private readonly Label _status = new();
    private readonly ProgressBar _progress = new() { Minimum = 0, Maximum = 100, Visible = false };
    private readonly FlowLayoutPanel _buttons;
    private readonly CancellationTokenSource? _downloadCts;
    private bool _allowCloseWithoutCancel;

    public UpdatePromptForm(UpdateInfo update, bool downloading = false, CancellationTokenSource? downloadCts = null)
    {
        _downloadCts = downloadCts;
        Text = "发现新版本";
        Width = 520;
        Height = 360;
        MinimumSize = new Size(520, 360);
        StartPosition = FormStartPosition.CenterParent;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;

        var title = new Label
        {
            Dock = DockStyle.Top,
            Height = 48,
            Text = $"发现新版本 {update.Version}",
            Font = new Font(SystemFonts.MessageBoxFont ?? SystemFonts.DefaultFont, FontStyle.Bold),
            Padding = new Padding(16, 14, 16, 0)
        };
        var summary = new TextBox
        {
            Dock = DockStyle.Fill,
            Multiline = true,
            ReadOnly = true,
            BorderStyle = BorderStyle.None,
            BackColor = SystemColors.Control,
            ScrollBars = ScrollBars.Vertical,
            Text = string.IsNullOrWhiteSpace(update.Body) ? "该版本包含功能更新和问题修复。" : update.Body,
            Padding = new Padding(16)
        };
        _status.Text = "下载并安装更新后将自动重启程序。";
        _status.Dock = DockStyle.Top;
        _status.Height = 34;
        _status.Padding = new Padding(16, 8, 16, 0);
        _progress.Dock = DockStyle.Top;
        _progress.Height = 20;
        _progress.Margin = new Padding(16);

        var updateButton = new Button { Text = "立即更新", DialogResult = DialogResult.OK, AutoSize = true };
        var laterButton = new Button { Text = "稍后", DialogResult = DialogResult.Cancel, AutoSize = true };
        _buttons = new FlowLayoutPanel
        {
            Dock = DockStyle.Bottom,
            Height = 52,
            FlowDirection = FlowDirection.RightToLeft,
            Padding = new Padding(8)
        };
        _buttons.Controls.Add(laterButton);
        _buttons.Controls.Add(updateButton);

        Controls.Add(summary);
        Controls.Add(_progress);
        Controls.Add(_status);
        Controls.Add(_buttons);
        Controls.Add(title);
        AcceptButton = updateButton;
        CancelButton = laterButton;
        if (downloading)
        {
            ApplyDownloadingState();
        }
    }

    public void CloseWithoutCancel()
    {
        _allowCloseWithoutCancel = true;
        if (!IsDisposed)
            Close();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!_allowCloseWithoutCancel && e.CloseReason == CloseReason.UserClosing && _downloadCts != null)
        {
            try
            {
                _downloadCts.Cancel();
            }
            catch (ObjectDisposedException)
            {
                // Cancellation source already disposed.
            }
        }
        base.OnFormClosing(e);
    }

    private void ApplyDownloadingState()
    {
        _buttons.Visible = false;
        _status.Text = "正在下载更新...";
        _progress.Visible = true;
        foreach (var button in _buttons.Controls.OfType<Button>())
            button.Enabled = false;
    }

    public void SetDownloading()
    {
        if (IsDisposed || !IsHandleCreated) return;
        if (InvokeRequired)
        {
            BeginInvoke(() =>
            {
                if (IsDisposed || !IsHandleCreated) return;
                ApplyDownloadingState();
            });
            return;
        }
        ApplyDownloadingState();
    }

    public void SetProgress(double value)
    {
        if (IsDisposed || !IsHandleCreated) return;
        if (InvokeRequired)
        {
            BeginInvoke(() =>
            {
                if (IsDisposed || !IsHandleCreated) return;
                SetProgress(value);
            });
            return;
        }
        _progress.Value = Math.Clamp((int)Math.Round(value), 0, 100);
        _status.Text = $"正在下载更新... {_progress.Value}%";
    }
}
