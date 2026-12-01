using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Printing;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class HedePrintTray
{
    [STAThread]
    private static void Main()
    {
        bool firstInstance;
        using (var instance = new Mutex(true, @"Local\HedePrintTray", out firstInstance))
        {
            if (!firstInstance) return;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var tray = new PrintTrayContext()) Application.Run(tray);
        }
    }
}

internal sealed class PrintTrayContext : ApplicationContext
{
    private const string DefaultPrinter = "TSCTTP-244 Pro";
    private readonly string configPath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "HedePrintAgent", "config.json");
    private readonly NotifyIcon tray = new NotifyIcon();
    private readonly Icon icon = CreatePrinterIcon();
    private readonly ContextMenuStrip menu = new ContextMenuStrip();
    private readonly ToolStripMenuItem device = new ToolStripMenuItem { Enabled = false };
    private readonly ToolStripMenuItem status = new ToolStripMenuItem { Enabled = false };
    private readonly ToolStripMenuItem cancel = new ToolStripMenuItem("取消当前中台打印") { Enabled = false };
    private readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 1000 };
    private string printer = DefaultPrinter;
    private StatusSnapshot current;
    private StatusSnapshot retry;
    private StatusSnapshot menuTarget;
    private StatusSnapshot lastCancel;
    private string lastCancelResult;
    private bool checking;
    private bool cancelling;

    internal PrintTrayContext()
    {
        menu.Items.Add(device);
        menu.Items.Add(status);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(cancel);
        menu.Items.Add("打开打印队列", null, OpenQueue);
        cancel.Click += CancelCurrent;
        menu.Items.Add("退出托盘", null, delegate { ExitThread(); });
        menu.Opening += delegate { menuTarget = UpdateCancelMenu(); };
        UpdateDisplay("正在读取打印服务");
        tray.Icon = icon;
        tray.ContextMenuStrip = menu;
        tray.MouseClick += delegate(object sender, MouseEventArgs args)
        {
            if (args.Button == MouseButtons.Left) menu.Show(Cursor.Position);
        };
        tray.Visible = true;
        timer.Tick += RefreshStatus;
        timer.Start();
    }

    private async void RefreshStatus(object sender, EventArgs args)
    {
        if (checking) return;
        checking = true;
        try
        {
            current = await Task.Run(() => ReadStatus());
            if (lastCancel != null && current.JobId == lastCancel.JobId && !string.IsNullOrEmpty(current.CancelStatus))
            {
                lastCancelResult = current.CancelStatus;
                retry = CanRetry(lastCancelResult) ? lastCancel : null;
            }
            printer = current.Printer;
            string message = current.IsActive && (lastCancel == null || current.JobId != lastCancel.JobId)
                ? current.Message : CancelMessage(lastCancelResult) ?? current.Message;
            UpdateDisplay(cancelling ? "正在发出取消请求…" : message);
        }
        finally
        {
            checking = false;
        }
    }

    private StatusSnapshot ReadStatus()
    {
        var json = new JavaScriptSerializer { MaxJsonLength = 8192 };
        var configured = new TrayConfig();
        try
        {
            if (File.Exists(configPath))
                configured = json.Deserialize<TrayConfig>(File.ReadAllText(configPath)) ?? configured;
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }

        string name = string.IsNullOrWhiteSpace(configured.printer_name) ? DefaultPrinter : configured.printer_name.Trim();
        int port = configured.port >= 1 && configured.port <= 65535 ? configured.port : 18120;
        try
        {
            var request = LocalRequest(port, "/tray-status", 1250);
            var state = ReadResponse<AgentStatus>(request, json);
            if (state != null && !string.IsNullOrWhiteSpace(state.printer))
            {
                return new StatusSnapshot(state.printer, state.active_prints > 0
                    ? "有 " + state.active_prints + " 个中台打印任务正在处理" : "中台暂无正在发送的任务",
                    port, state.current_job ?? state.last_job, state.current_job != null, state.cancel_status);
            }
        }
        catch (WebException) { }
        catch (IOException) { }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }
        return new StatusSnapshot(name, "未连接到本机打印服务", port, null, false, null);
    }

    private static HttpWebRequest LocalRequest(int port, string path, int timeout)
    {
        var request = WebRequest.CreateHttp("http://127.0.0.1:" + port + path);
        request.Proxy = null;
        request.AllowAutoRedirect = false;
        request.Timeout = timeout;
        request.ReadWriteTimeout = timeout;
        return request;
    }

    private async void CancelCurrent(object sender, EventArgs args)
    {
        StatusSnapshot target = menuTarget;
        if (cancelling || target == null || string.IsNullOrEmpty(target.JobId)) return;

        cancelling = true;
        cancel.Enabled = false;
        UpdateDisplay("正在发出取消请求…");
        try
        {
            lastCancel = target;
            lastCancelResult = await Task.Run(() => SendCancel(target)) ?? "request_unconfirmed";
            retry = CanRetry(lastCancelResult) ? target : null;
            string message = CancelMessage(lastCancelResult) ?? CancelMessage("request_unconfirmed");
            UpdateDisplay(message);
            tray.ShowBalloonTip(4000, "Hede 打印", message + "若仍在出纸，请按打印机机身暂停键。", ToolTipIcon.Info);
        }
        finally
        {
            cancelling = false;
            RefreshStatus(this, EventArgs.Empty);
        }
    }

    private StatusSnapshot UpdateCancelMenu()
    {
        bool active = current != null && current.IsActive;
        StatusSnapshot target = active ? current : retry ?? current;
        if (target != null && lastCancel != null && target.JobId == lastCancel.JobId && !CanRetry(lastCancelResult))
            target = null;
        cancel.Enabled = !cancelling && target != null && !string.IsNullOrEmpty(target.JobId);
        cancel.Text = active ? "取消当前中台打印" : retry != null ? "重试取消上一任务" : "取消最近一次中台打印";
        return target;
    }

    private static bool CanRetry(string result)
    {
        return result == "queue_pending" || result == "queue_unconfirmed" || result == "request_unconfirmed";
    }

    private static string CancelMessage(string result)
    {
        switch (result)
        {
            case "cancelled": return "已取消本次任务。";
            case "remaining_cancelled": return "已停止后续发送，当前批次已离开 Windows 队列。";
            case "queue_pending": return "已停止后续发送，等待 Windows 删除。";
            case "queue_unconfirmed": return "已停止后续发送，Windows 未确认删除，可以重试。";
            case "not_received":
            case "not_in_queue": return "该任务已结束或已离开队列。";
            case "request_unconfirmed": return "未收到取消确认，可以重试。";
            default: return null;
        }
    }

    private static string SendCancel(StatusSnapshot target)
    {
        var json = new JavaScriptSerializer { MaxJsonLength = 8192 };
        try
        {
            var request = LocalRequest(target.Port, "/tray-cancel", 5000);
            request.Method = "POST";
            request.ContentType = "application/json";
            byte[] body = Encoding.UTF8.GetBytes(json.Serialize(new { request_id = target.JobId }));
            request.ContentLength = body.Length;
            using (var stream = request.GetRequestStream()) stream.Write(body, 0, body.Length);
            var result = ReadResponse<CancelStatus>(request, json);
            return result != null && result.ok ? result.status : null;
        }
        catch (WebException) { }
        catch (IOException) { }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }
        return null;
    }

    private static T ReadResponse<T>(HttpWebRequest request, JavaScriptSerializer json) where T : class
    {
        using (var response = request.GetResponse())
        using (var stream = new StreamReader(response.GetResponseStream()))
        {
            var buffer = new char[json.MaxJsonLength + 1];
            int length = stream.ReadBlock(buffer, 0, buffer.Length);
            return length < buffer.Length ? json.Deserialize<T>(new string(buffer, 0, length)) : null;
        }
    }

    private void UpdateDisplay(string message)
    {
        device.Text = printer;
        status.Text = message;
        string tooltip = printer + "\n" + message;
        tray.Text = tooltip.Length <= 63 ? tooltip : tooltip.Substring(0, 62) + "…";
    }

    private void OpenQueue(object sender, EventArgs args)
    {
        try
        {
            string name = ResolveInstalledPrinter(printer);
            if (name == null || name.IndexOfAny(new[] { '"', '\r', '\n' }) >= 0)
            {
                MessageBox.Show("Windows 中找不到打印设备：" + printer, "Hede 打印", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "rundll32.exe"),
                "printui.dll,PrintUIEntry /o /n \"" + name + "\"") { UseShellExecute = false });
        }
        catch (System.ComponentModel.Win32Exception error)
        {
            ShowQueueError(error);
        }
        catch (InvalidPrinterException error)
        {
            ShowQueueError(error);
        }
    }

    private static void ShowQueueError(Exception error)
    {
        MessageBox.Show("无法打开 Windows 打印队列：" + error.Message, "Hede 打印", MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }

    private static string ResolveInstalledPrinter(string configured)
    {
        string matched = null;
        bool ambiguous = false;
        string normalized = NormalizePrinter(configured);
        foreach (string name in PrinterSettings.InstalledPrinters)
        {
            if (string.Equals(name, configured, StringComparison.OrdinalIgnoreCase)) return name;
            if (NormalizePrinter(name) != normalized) continue;
            ambiguous |= matched != null;
            matched = name;
        }
        return ambiguous ? null : matched;
    }

    private static string NormalizePrinter(string name)
    {
        return System.Text.RegularExpressions.Regex.Replace(name.ToLowerInvariant(), "[^0-9a-z]", "");
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            timer.Dispose();
            tray.Visible = false;
            tray.Dispose();
            menu.Dispose();
            icon.Dispose();
        }
        base.Dispose(disposing);
    }

    private static Icon CreatePrinterIcon()
    {
        using (var bitmap = new Bitmap(32, 32))
        using (var graphics = Graphics.FromImage(bitmap))
        using (var ink = new SolidBrush(Color.FromArgb(23, 72, 129)))
        using (var paper = new SolidBrush(Color.White))
        {
            graphics.FillRectangle(ink, 7, 2, 18, 27);
            graphics.FillRectangle(paper, 9, 4, 14, 8);
            graphics.FillRectangle(ink, 1, 10, 30, 14);
            graphics.FillRectangle(paper, 9, 20, 14, 7);
            graphics.FillRectangle(paper, 25, 13, 3, 3);
            IntPtr handle = bitmap.GetHicon();
            try { return (Icon)Icon.FromHandle(handle).Clone(); }
            finally { DestroyIcon(handle); }
        }
    }

    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr handle);

    private sealed class TrayConfig
    {
        public string printer_name { get; set; }
        public int port { get; set; }
    }

    private sealed class AgentStatus
    {
        public string printer { get; set; }
        public int active_prints { get; set; }
        public string current_job { get; set; }
        public string last_job { get; set; }
        public string cancel_status { get; set; }
    }

    private sealed class CancelStatus
    {
        public bool ok { get; set; }
        public string status { get; set; }
    }

    private sealed class StatusSnapshot
    {
        public readonly string Printer;
        public readonly string Message;
        public readonly int Port;
        public readonly string JobId;
        public readonly bool IsActive;
        public readonly string CancelStatus;

        public StatusSnapshot(string printer, string message, int port, string jobId, bool isActive, string cancelStatus)
        {
            Printer = printer;
            Message = message;
            Port = port;
            JobId = jobId;
            IsActive = isActive;
            CancelStatus = cancelStatus;
        }
    }
}
