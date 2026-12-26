using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace QishuiLauncher
{
    /// <summary>
    /// 主窗口：全部界面自绘（圆角卡片、步骤状态、进度条），没有第三方控件依赖。
    /// 启动后自动执行：检查运行环境 → 下载便携 Node（如缺失）→ 启动本地服务 → 检测会员登录态 → 打开下载页面。
    /// </summary>
    public class MainForm : Form
    {
        // ---------- 调色板（与网页版下载页保持一致） ----------
        static readonly Color CAccent = Color.FromArgb(0x10, 0xC5, 0x8F);
        static readonly Color CTextDark = Color.FromArgb(0x15, 0x26, 0x2B);
        static readonly Color CTextBody = Color.FromArgb(0x4F, 0x64, 0x69);
        static readonly Color CTextMuted = Color.FromArgb(0x75, 0x89, 0x8E);
        static readonly Color CTextFaint = Color.FromArgb(0x94, 0xA7, 0xA4);
        static readonly Color CCardBorder = Color.FromArgb(0xE3, 0xEC, 0xEA);
        static readonly Color CLink = Color.FromArgb(0x0C, 0x8A, 0x69);

        // 固定逻辑尺寸（按 DPI 缩放）
        const int WIN_W = 468;
        const int WIN_H = 660;

        enum Phase { Boot, Locating, Downloading, Extracting, StartingServer, Ready, Stopped, Error }
        enum Tone { Busy, Ok, Warn, Error }
        enum StepState { Pending, Active, Done, Warn, Error }

        readonly Engine engine;
        readonly float scale;
        int S(float v) { return (int)Math.Round(v * scale); }

        // ---------- 字体 ----------
        Font fTitle, fHead, fSub, fStepTitle, fStepDetail, fBang, fBannerTitle, fBannerText, fBtnPrimary, fBtnSecond, fLink, fSmall;

        // ---------- 运行状态 ----------
        Phase phase = Phase.Boot;
        bool nodeReady;
        string nodePath = "";
        string nodeVer = "";
        bool serverReady;
        bool sessionSynced;
        int sessionCount;
        long sessionUpdatedAt;
        string outDir = "";
        string errorText = "";
        bool syncing;
        string syncError = "";
        NodeProgress dl;
        bool autoOpened;
        int pollFail;

        float spin;
        System.Windows.Forms.Timer animTimer;
        System.Windows.Forms.Timer pollTimer;
        NotifyIcon tray;
        Icon appIcon;
        Bitmap logoBmp;

        // ---------- 交互热区 ----------
        Rectangle rClose, rMin, rSync, rStop, rPrimary, rFolder, rLog;
        string hot = "";
        string pressed = "";

        public MainForm(string root)
        {
            engine = new Engine(root);
            using (var g = Graphics.FromHwnd(IntPtr.Zero)) scale = Math.Max(1f, g.DpiX / 96f);

            fTitle = F(13.5f, FontStyle.Bold);
            fHead = F(18f, FontStyle.Bold);
            fSub = F(12.5f, FontStyle.Regular);
            fStepTitle = F(13.5f, FontStyle.Bold);
            fStepDetail = F(12f, FontStyle.Regular);
            fBang = F(13f, FontStyle.Bold);
            fBannerTitle = F(13f, FontStyle.Bold);
            fBannerText = F(12f, FontStyle.Regular);
            fBtnPrimary = F(15f, FontStyle.Bold);
            fBtnSecond = F(13f, FontStyle.Bold);
            fLink = F(12f, FontStyle.Regular);
            fSmall = F(11.5f, FontStyle.Regular);

            Text = "汽水音乐下载助手";
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = true;
            ClientSize = new Size(S(WIN_W), S(WIN_H));
            DoubleBuffered = true;
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            BackColor = Color.FromArgb(0xF3, 0xF8, 0xF6);

            try
            {
                appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (appIcon != null)
                {
                    Icon = appIcon;
                    logoBmp = appIcon.ToBitmap();
                }
            }
            catch { }

            LayoutRects();
            SetupTray();

            animTimer = new System.Windows.Forms.Timer { Interval = 70 };
            animTimer.Tick += (s, e) =>
            {
                if (busy || syncing)
                {
                    spin = (spin + 24f) % 360f;
                    Invalidate();
                }
            };
            animTimer.Start();

            pollTimer = new System.Windows.Forms.Timer { Interval = 2600 };
            pollTimer.Tick += async (s, e) => { await PollAsync(); };

            Shown += async (s, e) => { await RunBootstrapAsync(); };
        }

        Font F(float px, FontStyle st)
        {
            return new Font("Microsoft YaHei UI", px * scale, st, GraphicsUnit.Pixel);
        }

        bool busy
        {
            get
            {
                return phase == Phase.Locating || phase == Phase.Downloading
                    || phase == Phase.Extracting || phase == Phase.StartingServer;
            }
        }

        // ======================= 窗口基础 =======================

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ClassStyle |= 0x20000; // CS_DROPSHADOW
                return cp;
            }
        }

        [DllImport("gdi32.dll")]
        static extern IntPtr CreateRoundRectRgn(int left, int top, int right, int bottom, int w, int h);

        [DllImport("gdi32.dll")]
        static extern bool DeleteObject(IntPtr hObject);

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            ApplyRoundRegion();
        }

        void ApplyRoundRegion()
        {
            try
            {
                IntPtr h = CreateRoundRectRgn(0, 0, Width + 1, Height + 1, S(18), S(18));
                if (h == IntPtr.Zero) return;
                Region old = Region;
                Region = Region.FromHrgn(h);
                DeleteObject(h);
                if (old != null) old.Dispose();
            }
            catch { }
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            if (WindowState == FormWindowState.Normal) ApplyRoundRegion();
        }

        void SetupTray()
        {
            try
            {
                var menu = new ContextMenuStrip();
                menu.Items.Add("打开控制面板", null, (s, e) => RestoreFromTray());
                menu.Items.Add("打开下载页面", null, (s, e) => { if (serverReady) OpenBrowser(); });
                menu.Items.Add(new ToolStripSeparator());
                menu.Items.Add("退出", null, (s, e) => Close());
                tray = new NotifyIcon
                {
                    Icon = appIcon ?? SystemIcons.Application,
                    Text = "汽水音乐下载助手",
                    ContextMenuStrip = menu,
                    Visible = true,
                };
                tray.DoubleClick += (s, e) => RestoreFromTray();
            }
            catch { }
        }

        void RestoreFromTray()
        {
            Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            try { if (animTimer != null) animTimer.Stop(); } catch { }
            try { if (pollTimer != null) pollTimer.Stop(); } catch { }
            try { if (tray != null) { tray.Visible = false; tray.Dispose(); tray = null; } } catch { }
            try { engine.StopServerAsync().Wait(3000); } catch { }
            base.OnFormClosing(e);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                try { if (animTimer != null) animTimer.Dispose(); } catch { }
                try { if (pollTimer != null) pollTimer.Dispose(); } catch { }
                try { if (appIcon != null) appIcon.Dispose(); } catch { }
                try { if (logoBmp != null) logoBmp.Dispose(); } catch { }
                Font[] fs = { fTitle, fHead, fSub, fStepTitle, fStepDetail, fBang, fBannerTitle, fBannerText, fBtnPrimary, fBtnSecond, fLink, fSmall };
                foreach (var f in fs) { try { if (f != null) f.Dispose(); } catch { } }
            }
            base.Dispose(disposing);
        }

        // ======================= 状态与动作 =======================

        async Task RunBootstrapAsync()
        {
            if (busy) return;
            syncError = "";
            errorText = "";
            dl = null;
            phase = Phase.Locating;
            serverReady = false;
            sessionSynced = false;
            Invalidate();

            try
            {
                var info = await Task.Run(() => engine.FindExistingNode());
                if (info == null)
                {
                    phase = Phase.Downloading;
                    dl = new NodeProgress { Phase = "index" };
                    Invalidate();
                    var rep = new Progress<NodeProgress>(p =>
                    {
                        if (p.Phase == "download") { phase = Phase.Downloading; dl = p; }
                        else if (p.Phase == "extract") { phase = Phase.Extracting; dl = p; }
                        else dl = p;
                        Invalidate();
                    });
                    string pth = await engine.DownloadNodeAsync(rep, CancellationToken.None);
                    nodePath = pth;
                    nodeVer = Engine.TestNode(pth) ?? "";
                    nodeReady = true;
                    dl = null;
                }
                else
                {
                    nodePath = info.Path;
                    nodeVer = info.Version;
                    nodeReady = true;
                }

                phase = Phase.StartingServer;
                Invalidate();
                await engine.StartServerAsync(nodePath, CancellationToken.None);
                serverReady = true;

                await RefreshStatusAsync();
                phase = Phase.Ready;
                pollFail = 0;
                pollTimer.Start();
                Invalidate();

                if (!autoOpened)
                {
                    autoOpened = true;
                    OpenBrowser();
                }
            }
            catch (Exception ex)
            {
                dl = null;
                phase = Phase.Error;
                errorText = Friendly(ex);
                try { serverReady = await engine.PingAsync(800); } catch { serverReady = false; }
                Invalidate();
            }
        }

        async Task<bool> RefreshStatusAsync()
        {
            StatusInfo st = null;
            try { st = await engine.GetStatusAsync(); } catch { }
            if (st == null || !st.Ok) return false;
            sessionSynced = st.Synced;
            sessionCount = st.Count;
            sessionUpdatedAt = st.UpdatedAt;
            if (!string.IsNullOrEmpty(st.OutDir)) outDir = st.OutDir;
            if (sessionSynced) syncError = "";
            Invalidate();
            return true;
        }

        async Task PollAsync()
        {
            if (busy || !serverReady || syncing) return;
            bool ok = await RefreshStatusAsync();
            if (ok) { pollFail = 0; return; }
            pollFail++;
            if (pollFail >= 2)
            {
                bool alive = false;
                try { alive = await engine.PingAsync(1200); } catch { }
                if (!alive)
                {
                    pollFail = 0;
                    serverReady = false;
                    phase = Phase.Stopped;
                    Invalidate();
                }
            }
        }

        async Task DoStopAsync()
        {
            if (busy || syncing || !serverReady) return;
            await engine.StopServerAsync();
            serverReady = false;
            phase = Phase.Stopped;
            Invalidate();
        }

        async Task DoStartAsync()
        {
            if (busy || syncing || serverReady || !nodeReady) return;
            errorText = "";
            syncError = "";
            phase = Phase.StartingServer;
            Invalidate();
            try
            {
                await engine.StartServerAsync(nodePath, CancellationToken.None);
                serverReady = true;
                await RefreshStatusAsync();
                phase = Phase.Ready;
                pollFail = 0;
                pollTimer.Start();
            }
            catch (Exception ex)
            {
                serverReady = false;
                phase = Phase.Error;
                errorText = Friendly(ex);
            }
            Invalidate();
        }

        async Task DoSyncAsync()
        {
            if (busy || syncing || !serverReady) return;
            syncError = "";

            while (engine.IsClientRunning())
            {
                DialogResult r = MessageBox.Show(this,
                    "检测到汽水音乐客户端正在运行。\n\n请右键任务栏右下角托盘里的汽水音乐图标 → 退出\n（点窗口右上角的 × 只是最小化，必须从托盘彻底退出）。\n\n完全退出后点「确定」继续。",
                    "同步会员登录态", MessageBoxButtons.OKCancel, MessageBoxIcon.Information);
                if (r != DialogResult.OK) return;
            }

            syncing = true;
            Invalidate();
            try
            {
                var res = await engine.SyncSessionAsync();
                if (res == null) syncError = "本地服务没有响应，请稍后重试";
                else if (!res.Ok)
                    syncError = string.IsNullOrEmpty(res.Error) ? "同步失败，请确认客户端已登录并完全退出后重试" : res.Error;
                bool ok = await RefreshStatusAsync();
                if (!ok && string.IsNullOrEmpty(syncError)) syncError = "同步已完成，但读取状态失败，请稍后重试";
            }
            catch (Exception ex)
            {
                syncError = Friendly(ex);
            }
            finally
            {
                syncing = false;
                Invalidate();
            }
        }

        void OpenBrowser()
        {
            if (!serverReady) return;
            if (Environment.GetEnvironmentVariable("QISHUI_NO_BROWSER") == "1") return; // 自动化测试用
            try { Process.Start(new ProcessStartInfo(engine.BaseUrl + "/") { UseShellExecute = true }); } catch { }
        }

        void OpenFolder()
        {
            string dir = outDir;
            if (string.IsNullOrEmpty(dir))
                dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyMusic), "汽水音乐下载");
            try
            {
                Directory.CreateDirectory(dir);
                Process.Start(new ProcessStartInfo("explorer.exe", "\"" + dir + "\"") { UseShellExecute = true });
            }
            catch { }
        }

        void OpenLog()
        {
            string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "qishui-downloader");
            string log = Path.Combine(dir, "server.log");
            try
            {
                if (File.Exists(log))
                    Process.Start(new ProcessStartInfo("explorer.exe", "/select,\"" + log + "\"") { UseShellExecute = true });
                else
                {
                    Directory.CreateDirectory(dir);
                    Process.Start(new ProcessStartInfo("explorer.exe", "\"" + dir + "\"") { UseShellExecute = true });
                }
            }
            catch { }
        }

        void OnPrimary()
        {
            if (phase == Phase.Ready) OpenBrowser();
            else if (phase == Phase.Error) { var t = RunBootstrapAsync(); }
        }

        static string Friendly(Exception ex)
        {
            string m = ex != null ? (ex.Message ?? "") : "";
            m = m.Replace("\r", " ").Replace("\n", " ").Trim();
            if (m.Length == 0) m = "未知错误";
            return m;
        }

        // ======================= 布局与按钮文案 =======================

        void LayoutRects()
        {
            rClose = new Rectangle(S(WIN_W - 16 - 34), S(11), S(34), S(28));
            rMin = new Rectangle(S(WIN_W - 16 - 34 - 36), S(11), S(34), S(28));
            rSync = new Rectangle(S(16), S(492), S(213), S(38));
            rStop = new Rectangle(S(239), S(492), S(213), S(38));
            rPrimary = new Rectangle(S(16), S(540), S(436), S(50));
            rFolder = new Rectangle(S(18), S(601), S(104), S(24));
            rLog = new Rectangle(S(140), S(601), S(96), S(24));
        }

        string PrimaryText
        {
            get
            {
                if (phase == Phase.Error) return "重试";
                if (busy) return "请稍候…";
                return "打开下载页面";
            }
        }

        bool PrimaryEnabled { get { return phase == Phase.Ready || phase == Phase.Error; } }
        string SyncText { get { return syncing ? "同步中…" : (sessionSynced ? "重新同步" : "同步登录态"); } }
        bool SyncEnabled { get { return phase == Phase.Ready && !syncing; } }
        string StopText { get { return serverReady ? "停止服务" : "启动服务"; } }
        bool StopEnabled
        {
            get
            {
                if (serverReady) return !busy && !syncing;
                return nodeReady && !busy && !syncing && (phase == Phase.Stopped || phase == Phase.Error);
            }
        }

        string HitTest(Point p)
        {
            if (rClose.Contains(p)) return "close";
            if (rMin.Contains(p)) return "min";
            if (PrimaryEnabled && rPrimary.Contains(p)) return "primary";
            if (SyncEnabled && rSync.Contains(p)) return "sync";
            if (StopEnabled && rStop.Contains(p)) return "stop";
            if (rFolder.Contains(p)) return "folder";
            if (rLog.Contains(p)) return "log";
            return "";
        }

        // ======================= 鼠标 / 消息 =======================

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            string h = HitTest(e.Location);
            if (h != hot)
            {
                hot = h;
                Cursor = h.Length == 0 ? Cursors.Default : Cursors.Hand;
                Invalidate();
            }
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            if (hot.Length != 0 || pressed.Length != 0)
            {
                hot = "";
                pressed = "";
                Cursor = Cursors.Default;
                Invalidate();
            }
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (e.Button == MouseButtons.Left)
            {
                pressed = HitTest(e.Location);
                if (pressed.Length != 0) Invalidate();
            }
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            string p = pressed;
            pressed = "";
            if (e.Button == MouseButtons.Left && p.Length != 0 && p == HitTest(e.Location))
            {
                switch (p)
                {
                    case "close": Close(); return;
                    case "min": WindowState = FormWindowState.Minimized; break;
                    case "primary": OnPrimary(); break;
                    case "sync": var t1 = DoSyncAsync(); break;
                    case "stop": if (serverReady) { var t2 = DoStopAsync(); } else { var t3 = DoStartAsync(); } break;
                    case "folder": OpenFolder(); break;
                    case "log": OpenLog(); break;
                }
            }
            Invalidate();
        }

        protected override void WndProc(ref Message m)
        {
            base.WndProc(ref m);
            if (m.Msg == 0x0084 && m.Result == (IntPtr)1)
            {
                long lp = m.LParam.ToInt64();
                int x = unchecked((short)(lp & 0xFFFF));
                int y = unchecked((short)((lp >> 16) & 0xFFFF));
                Point p = PointToClient(new Point(x, y));
                if (p.Y >= 0 && p.Y < S(52) && !rClose.Contains(p) && !rMin.Contains(p))
                    m.Result = (IntPtr)2; // HTCAPTION：按住标题区域可拖动窗口
            }
        }

        // ======================= 自绘 =======================

        static GraphicsPath RoundRect(RectangleF r, float radius)
        {
            var p = new GraphicsPath();
            if (radius <= 0.1f || r.Width <= 0 || r.Height <= 0) { p.AddRectangle(r); return p; }
            float d = Math.Min(radius * 2f, Math.Min(r.Width, r.Height));
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        void FillRound(Graphics g, RectangleF r, float rad, Color c)
        {
            if (r.Width <= 0 || r.Height <= 0) return;
            using (var p = RoundRect(r, rad))
            using (var b = new SolidBrush(c))
                g.FillPath(b, p);
        }

        void StrokeRound(Graphics g, RectangleF r, float rad, Color fill, Color border, float bw)
        {
            using (var p = RoundRect(r, rad))
            {
                if (fill.A > 0)
                    using (var b = new SolidBrush(fill)) g.FillPath(b, p);
                if (border.A > 0 && bw > 0)
                    using (var pen = new Pen(border, bw)) g.DrawPath(pen, p);
            }
        }

        void DrawCard(Graphics g, Rectangle r, float rad)
        {
            var rf = new RectangleF(r.X + 0.5f, r.Y + 0.5f, r.Width - 1f, r.Height - 1f);
            StrokeRound(g, rf, rad, Color.White, CCardBorder, 1f);
        }

        const TextFormatFlags FLeftVC = TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine;
        const TextFormatFlags FCenter = TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine;
        const TextFormatFlags FRightVC = TextFormatFlags.Right | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine;
        const TextFormatFlags FLeftTopWrap = TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.WordBreak;
        const TextFormatFlags FLeftVCEllipsis = TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis;

        void Txt(Graphics g, string s, Font f, Color c, Rectangle r, TextFormatFlags flags)
        {
            if (string.IsNullOrEmpty(s) || r.Width <= 0 || r.Height <= 0) return;
            TextRenderer.DrawText(g, s, f, r, c, flags);
        }

        Rectangle R(int x, int y, int w, int h) { return new Rectangle(x, y, w, h); }

        void PaintBackground(Graphics g)
        {
            using (var br = new LinearGradientBrush(new Rectangle(0, 0, Width, Height),
                Color.FromArgb(0xF7, 0xFB, 0xFA), Color.FromArgb(0xEA, 0xF2, 0xF0), 90f))
                g.FillRectangle(br, 0, 0, Width, Height);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;

            PaintBackground(g);

            // 标题栏
            if (logoBmp != null)
            {
                g.DrawImage(logoBmp, new Rectangle(S(20), S(15), S(22), S(22)));
            }
            Txt(g, "汽水音乐下载助手", fTitle, CTextDark, R(S(50), S(13), S(240), S(26)), FLeftVC);
            DrawWinButtons(g);

            // 状态主卡片
            var cardHero = R(S(16), S(56), S(436), S(126));
            DrawCard(g, cardHero, S(18));
            PaintHero(g, cardHero);

            // 步骤卡片
            var cardSteps = R(S(16), S(194), S(436), S(190));
            DrawCard(g, cardSteps, S(18));
            PaintSteps(g, cardSteps);

            // 提示横幅
            Tone tone; string bt, bx;
            GetBanner(out tone, out bt, out bx);
            PaintBanner(g, R(S(16), S(394), S(436), S(88)), tone, bt, bx);

            // 按钮
            PaintSecondary(g, rSync, SyncText, SyncEnabled, hot == "sync", pressed == "sync");
            PaintSecondary(g, rStop, StopText, StopEnabled, hot == "stop", pressed == "stop");
            PaintPrimary(g, rPrimary, PrimaryText, PrimaryEnabled, hot == "primary", pressed == "primary");

            // 底部
            PaintLink(g, "打开下载文件夹", rFolder, hot == "folder");
            PaintLink(g, "查看运行日志", rLog, hot == "log");
            Txt(g, "v" + Engine.AppVersion, fSmall, CTextFaint, R(S(16), S(601), S(436), S(24)), FRightVC);
            Txt(g, "关闭窗口即退出并停止本地服务", fSmall, CTextFaint, R(S(16), S(628), S(436), S(18)), FCenter);

            // 窗口描边
            using (var p = RoundRect(new RectangleF(0.5f, 0.5f, Width - 1f, Height - 1f), S(18)))
            using (var pen = new Pen(Color.FromArgb(0xD4, 0xE2, 0xDE), 1f))
                g.DrawPath(pen, p);
        }

        void DrawWinButtons(Graphics g)
        {
            Color glyph = Color.FromArgb(0x78, 0x8E, 0x92);
            Color glyphHot = Color.FromArgb(0x22, 0x39, 0x3F);

            // 最小化
            if (hot == "min" || pressed == "min")
                FillRound(g, rMin, S(8), pressed == "min" ? Color.FromArgb(0xDC, 0xEA, 0xE6) : Color.FromArgb(0xE8, 0xF1, 0xEF));
            using (var pen = new Pen(hot == "min" ? glyphHot : glyph, Math.Max(1.4f * scale, 1.4f)))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                float cx = rMin.X + rMin.Width / 2f, cy = rMin.Y + rMin.Height / 2f;
                g.DrawLine(pen, cx - S(5.5f), cy, cx + S(5.5f), cy);
            }

            // 关闭
            bool closeHot = hot == "close" || pressed == "close";
            if (closeHot)
                FillRound(g, rClose, S(8), pressed == "close" ? Color.FromArgb(0xC9, 0x3B, 0x41) : Color.FromArgb(0xE5, 0x48, 0x4D));
            using (var pen = new Pen(closeHot ? Color.White : glyph, Math.Max(1.4f * scale, 1.4f)))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                float cx = rClose.X + rClose.Width / 2f, cy = rClose.Y + rClose.Height / 2f;
                float d = S(4.5f);
                g.DrawLine(pen, cx - d, cy - d, cx + d, cy + d);
                g.DrawLine(pen, cx - d, cy + d, cx + d, cy - d);
            }
        }

        Tone HeroTone()
        {
            if (busy) return Tone.Busy;
            if (phase == Phase.Error) return Tone.Error;
            if (phase == Phase.Stopped) return Tone.Warn;
            return Tone.Ok;
        }

        string HeroTitle()
        {
            switch (phase)
            {
                case Phase.Boot:
                case Phase.Locating: return "正在检查运行环境…";
                case Phase.Downloading: return "正在下载运行环境…";
                case Phase.Extracting: return "正在解压运行环境…";
                case Phase.StartingServer: return "正在启动本地服务…";
                case Phase.Ready: return sessionSynced ? "一切就绪" : "准备就绪";
                case Phase.Stopped: return "本地服务已停止";
                default: return "启动失败";
            }
        }

        string HeroSub()
        {
            switch (phase)
            {
                case Phase.Boot:
                case Phase.Locating: return "自动检查所需的运行组件，稍等片刻。";
                case Phase.Downloading: return "首次使用需要下载约 30 MB 的 Node.js 运行时，只需一次，之后启动会很快。";
                case Phase.Extracting: return "马上就好，正在解压所需文件。";
                case Phase.StartingServer: return "正在启动本地助手，启动后在浏览器里粘贴分享链接即可下载。";
                case Phase.Ready:
                    return sessionSynced
                        ? "浏览器里已打开下载页面；如果没有弹出，点下面的「打开下载页面」。"
                        : "免费歌曲现在就能下载；同步会员登录态后，VIP 歌曲可下完整版和无损音质。";
                case Phase.Stopped: return "点下面的「启动服务」重新启动，或直接关闭窗口退出。";
                default: return "请查看下方原因后点「重试」；也可以打开运行日志查看详情。";
            }
        }

        void PaintHero(Graphics g, Rectangle card)
        {
            float cx = card.X + S(48), cy = card.Y + S(62), r = S(27);
            Tone tone = HeroTone();
            var circle = new RectangleF(cx - r, cy - r, r * 2, r * 2);

            if (tone == Tone.Busy)
            {
                using (var b = new SolidBrush(Color.FromArgb(0xE4, 0xF8, 0xF0))) g.FillEllipse(b, circle);
                float ar = S(15.5f);
                var arcRect = new RectangleF(cx - ar, cy - ar, ar * 2, ar * 2);
                using (var pen = new Pen(Color.FromArgb(0xAA, 0xE6, 0xD3), Math.Max(3f * scale, 2f)))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    g.DrawArc(pen, arcRect, spin + 150f, 80f);
                }
                using (var pen = new Pen(CAccent, Math.Max(3.2f * scale, 2.2f)))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    g.DrawArc(pen, arcRect, spin, 110f);
                }
            }
            else if (tone == Tone.Ok)
            {
                using (var b = new SolidBrush(CAccent)) g.FillEllipse(b, circle);
                using (var pen = new Pen(Color.White, Math.Max(3.4f * scale, 2.4f)))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    pen.LineJoin = LineJoin.Round;
                    g.DrawLines(pen, new[]
                    {
                        new PointF(cx - S(8f), cy + S(0.5f)),
                        new PointF(cx - S(2.5f), cy + S(6f)),
                        new PointF(cx + S(8.5f), cy - S(6f)),
                    });
                }
            }
            else if (tone == Tone.Warn)
            {
                using (var b = new SolidBrush(Color.FromArgb(0xFF, 0xF0, 0xDA))) g.FillEllipse(b, circle);
                using (var b = new SolidBrush(Color.FromArgb(0xE0, 0x8A, 0x1E)))
                {
                    float w = Math.Max(S(3.8f), 3.5f);
                    FillRound(g, new RectangleF(cx - w / 2f, cy - S(9.5f), w, S(12f)), w / 2f, Color.FromArgb(0xE0, 0x8A, 0x1E));
                    g.FillEllipse(b, cx - S(2.2f), cy + S(5.2f), S(4.4f), S(4.4f));
                }
            }
            else
            {
                using (var b = new SolidBrush(Color.FromArgb(0xFD, 0xE6, 0xE6))) g.FillEllipse(b, circle);
                using (var pen = new Pen(Color.FromArgb(0xD0, 0x45, 0x45), Math.Max(3.4f * scale, 2.4f)))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    float d = S(7.5f);
                    g.DrawLine(pen, cx - d, cy - d, cx + d, cy + d);
                    g.DrawLine(pen, cx - d, cy + d, cx + d, cy - d);
                }
            }

            Txt(g, HeroTitle(), fHead, CTextDark, R(card.X + S(86), card.Y + S(18), S(334), S(28)), FLeftVC);
            Txt(g, HeroSub(), fSub, CTextBody, R(card.X + S(86), card.Y + S(50), S(334), S(42)), FLeftTopWrap);

            if (phase == Phase.Downloading && dl != null && dl.Phase == "download")
            {
                float pct = 0f;
                if (dl.Total > 0) pct = (float)((double)dl.Bytes / dl.Total);
                if (pct < 0f) pct = 0f;
                if (pct > 1f) pct = 1f;

                var track = new RectangleF(card.X + S(86), card.Y + S(99), S(334), S(6));
                FillRound(g, track, S(3), Color.FromArgb(0xE3, 0xEF, 0xEB));
                float fw = Math.Max(S(6), track.Width * pct);
                using (var lg = new LinearGradientBrush(new PointF(track.X, 0), new PointF(track.X + track.Width, 0),
                    Color.FromArgb(0x26, 0xE3, 0xAC), Color.FromArgb(0x0C, 0xC1, 0x91)))
                using (var path = RoundRect(new RectangleF(track.X, track.Y, fw, track.Height), S(3)))
                    g.FillPath(lg, path);
            }
        }

        void StepNode(out StepState st, out string detail)
        {
            switch (phase)
            {
                case Phase.Boot:
                case Phase.Locating:
                    st = StepState.Active; detail = "正在检查 Node.js 运行环境…"; return;
                case Phase.Downloading:
                    st = StepState.Active;
                    if (dl == null || dl.Phase != "download") detail = "正在获取版本信息…";
                    else detail = "正在下载 Node.js v" + StripV(dl.Version) + " · " + FormatSize(dl.Bytes, dl.Total);
                    return;
                case Phase.Extracting:
                    st = StepState.Active; detail = "正在解压 Node.js v" + StripV(dl != null ? dl.Version : "") + "…"; return;
                case Phase.Error:
                    if (nodeReady) { st = StepState.Done; detail = "Node.js v" + nodeVer + " 已就绪"; }
                    else { st = StepState.Error; detail = "未能准备好运行环境"; }
                    return;
                default:
                    st = nodeReady ? StepState.Done : StepState.Pending;
                    detail = nodeReady ? "Node.js v" + nodeVer + " 已就绪" : "等待中";
                    return;
            }
        }

        void StepServer(out StepState st, out string detail)
        {
            if (serverReady)
            {
                st = StepState.Done;
                detail = "运行中 · 127.0.0.1:" + engine.Port;
            }
            else if (phase == Phase.StartingServer)
            {
                st = StepState.Active;
                detail = "正在启动本地服务…";
            }
            else if (phase == Phase.Stopped)
            {
                st = StepState.Pending;
                detail = "已停止，可点下方「启动服务」恢复";
            }
            else if (phase == Phase.Error)
            {
                st = StepState.Error;
                detail = "未运行";
            }
            else
            {
                st = StepState.Pending;
                detail = "等待中";
            }
        }

        void StepSession(out StepState st, out string detail)
        {
            if (syncing)
            {
                st = StepState.Active;
                detail = "正在读取客户端登录态…";
                return;
            }
            if (phase == Phase.Ready || (phase == Phase.Error && serverReady))
            {
                if (sessionSynced)
                {
                    st = StepState.Done;
                    detail = "已同步 · " + sessionCount + " 个 Cookie";
                    if (sessionUpdatedAt > 0)
                    {
                        try
                        {
                            var t = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).ToLocalTime().AddMilliseconds(sessionUpdatedAt);
                            detail += " · 更新于 " + t.ToString("HH:mm");
                        }
                        catch { }
                    }
                }
                else
                {
                    st = StepState.Warn;
                    detail = "未同步 · VIP 歌曲只能下载约 29 秒试听片段";
                }
                return;
            }
            st = StepState.Pending;
            detail = "服务启动后自动检测";
        }

        static string StripV(string v)
        {
            if (string.IsNullOrEmpty(v)) return "";
            return v[0] == 'v' || v[0] == 'V' ? v.Substring(1) : v;
        }

        static string FormatSize(long done, long total)
        {
            double mb = done / 1048576.0;
            if (total > 0)
            {
                double tm = total / 1048576.0;
                int pct = (int)Math.Min(100, Math.Max(0, done * 100.0 / total));
                return mb.ToString("0.0", CultureInfo.InvariantCulture) + " / " + tm.ToString("0.0", CultureInfo.InvariantCulture) + " MB（" + pct + "%）";
            }
            return mb.ToString("0.0", CultureInfo.InvariantCulture) + " MB";
        }

        void PaintSteps(Graphics g, Rectangle card)
        {
            float rowH = card.Height / 3f;
            for (int i = 0; i < 3; i++)
            {
                float top = card.Y + i * rowH;
                if (i > 0)
                {
                    using (var pen = new Pen(Color.FromArgb(0xEC, 0xF3, 0xF1), 1f))
                        g.DrawLine(pen, card.X + S(54), top, card.Right - S(16), top);
                }

                string title, detail;
                StepState st;
                if (i == 0) { title = "运行环境"; StepNode(out st, out detail); }
                else if (i == 1) { title = "本地助手服务"; StepServer(out st, out detail); }
                else { title = "会员登录态"; StepSession(out st, out detail); }

                float cx = card.X + S(32), cy = top + S(31);
                DrawStepIcon(g, cx, cy, st);

                Txt(g, title, fStepTitle, CTextDark, R(card.X + S(54), (int)top + S(10), S(366), S(22)), FLeftVC);
                Color dc = CTextMuted;
                if (st == StepState.Warn) dc = Color.FromArgb(0xA0, 0x61, 0x16);
                else if (st == StepState.Error) dc = Color.FromArgb(0xB8, 0x3A, 0x3A);
                Txt(g, detail, fStepDetail, dc, R(card.X + S(54), (int)top + S(32), card.Width - S(54) - S(14), S(20)), FLeftVCEllipsis);
            }
        }

        void DrawStepIcon(Graphics g, float cx, float cy, StepState st)
        {
            float r = S(11);
            var rect = new RectangleF(cx - r, cy - r, r * 2, r * 2);

            if (st == StepState.Done)
            {
                using (var b = new SolidBrush(CAccent)) g.FillEllipse(b, rect);
                using (var pen = new Pen(Color.White, Math.Max(2.3f * scale, 1.8f)))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    pen.LineJoin = LineJoin.Round;
                    g.DrawLines(pen, new[]
                    {
                        new PointF(cx - S(4.6f), cy + S(0.3f)),
                        new PointF(cx - S(1.4f), cy + S(3.4f)),
                        new PointF(cx + S(4.8f), cy - S(3.4f)),
                    });
                }
            }
            else if (st == StepState.Active)
            {
                using (var b = new SolidBrush(Color.FromArgb(0xDE, 0xF6, 0xED))) g.FillEllipse(b, rect);
                float ar = S(6f);
                var arc = new RectangleF(cx - ar, cy - ar, ar * 2, ar * 2);
                using (var pen = new Pen(Color.FromArgb(0xAE, 0xE3, 0xD2), Math.Max(2.2f * scale, 1.8f)))
                {
                    pen.StartCap = LineCap.Round;
                    g.DrawArc(pen, arc, spin + 150f, 70f);
                }
                using (var pen = new Pen(CAccent, Math.Max(2.2f * scale, 1.8f)))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    g.DrawArc(pen, arc, spin, 100f);
                }
            }
            else if (st == StepState.Warn)
            {
                using (var b = new SolidBrush(Color.FromArgb(0xFF, 0xF0, 0xDA))) g.FillEllipse(b, rect);
                Txt(g, "!", fBang, Color.FromArgb(0xD9, 0x82, 0x0F), Rectangle.Round(rect), FCenter);
            }
            else if (st == StepState.Error)
            {
                using (var b = new SolidBrush(Color.FromArgb(0xFC, 0xE4, 0xE4))) g.FillEllipse(b, rect);
                using (var pen = new Pen(Color.FromArgb(0xCF, 0x45, 0x45), Math.Max(2.2f * scale, 1.8f)))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    float d = S(4f);
                    g.DrawLine(pen, cx - d, cy - d, cx + d, cy + d);
                    g.DrawLine(pen, cx - d, cy + d, cx + d, cy - d);
                }
            }
            else
            {
                using (var b = new SolidBrush(Color.FromArgb(0xEE, 0xF3, 0xF2))) g.FillEllipse(b, rect);
                using (var b = new SolidBrush(Color.FromArgb(0xB4, 0xC4, 0xC1)))
                    g.FillEllipse(b, cx - S(2.4f), cy - S(2.4f), S(4.8f), S(4.8f));
            }
        }

        void GetBanner(out Tone tone, out string title, out string text)
        {
            if (phase == Phase.Error)
            {
                tone = Tone.Error;
                title = "启动失败";
                text = errorText + " 可点「重试」重新检测，或打开运行日志查看详细原因。";
                return;
            }
            if (phase == Phase.Stopped || (phase == Phase.Ready && !serverReady))
            {
                tone = Tone.Warn;
                title = "本地服务已停止";
                text = "下载页面暂时无法访问，点下方「启动服务」即可恢复。";
                return;
            }
            if (syncing)
            {
                tone = Tone.Busy;
                title = "正在同步会员登录态";
                text = "正在从本机汽水音乐客户端读取登录信息，只保存在本机，不会上传。";
                return;
            }
            if (!string.IsNullOrEmpty(syncError))
            {
                tone = Tone.Error;
                title = "同步失败";
                text = syncError;
                return;
            }
            if (phase == Phase.Ready)
            {
                if (sessionSynced)
                {
                    tone = Tone.Ok;
                    title = "会员登录态已同步";
                    text = "VIP 歌曲可下载完整版和无损音质。更换账号时，完全退出汽水音乐客户端后重新同步即可。";
                }
                else
                {
                    tone = Tone.Warn;
                    title = "还差一步：同步会员登录态";
                    text = "免费歌曲可以直接下载。要下 VIP 完整版和无损，请先彻底退出汽水音乐客户端（托盘右键 → 退出），再点「同步登录态」。";
                }
                return;
            }
            tone = Tone.Busy;
            title = "正在启动";
            text = "程序会自动完成环境检查与服务启动，不需要任何手动操作。";
        }

        void PaintBanner(Graphics g, Rectangle rc, Tone tone, string title, string text)
        {
            Color bg, border, tc, bc;
            switch (tone)
            {
                case Tone.Warn:
                    bg = Color.FromArgb(0xFF, 0xF6, 0xEA); border = Color.FromArgb(0xFF, 0xE0, 0xBE);
                    tc = Color.FromArgb(0x8A, 0x4B, 0x12); bc = Color.FromArgb(0x94, 0x66, 0x36); break;
                case Tone.Error:
                    bg = Color.FromArgb(0xFD, 0xEC, 0xEC); border = Color.FromArgb(0xF7, 0xC9, 0xC9);
                    tc = Color.FromArgb(0xA3, 0x2B, 0x2B); bc = Color.FromArgb(0x9B, 0x46, 0x46); break;
                case Tone.Ok:
                    bg = Color.FromArgb(0xEA, 0xF9, 0xF3); border = Color.FromArgb(0xC8, 0xEE, 0xDE);
                    tc = Color.FromArgb(0x0B, 0x7C, 0x5F); bc = Color.FromArgb(0x35, 0x7A, 0x68); break;
                default:
                    bg = Color.FromArgb(0xEE, 0xF5, 0xF8); border = Color.FromArgb(0xD5, 0xE3, 0xEB);
                    tc = Color.FromArgb(0x2F, 0x55, 0x68); bc = Color.FromArgb(0x4A, 0x6B, 0x7A); break;
            }

            var rf = new RectangleF(rc.X + 0.5f, rc.Y + 0.5f, rc.Width - 1f, rc.Height - 1f);
            StrokeRound(g, rf, S(14), bg, border, 1f);

            Txt(g, title, fBannerTitle, tc, R(rc.X + S(16), rc.Y + S(11), rc.Width - S(32), S(22)), FLeftVC);
            Txt(g, text, fBannerText, bc, R(rc.X + S(16), rc.Y + S(34), rc.Width - S(30), S(48)), FLeftTopWrap);
        }

        void PaintPrimary(Graphics g, Rectangle r, string text, bool enabled, bool isHot, bool isDown)
        {
            float rad = S(14);
            var rect = new RectangleF(r.X, r.Y, r.Width, r.Height);

            if (enabled)
            {
                // 底部柔光阴影
                FillRound(g, new RectangleF(rect.X, rect.Y + S(3), rect.Width, rect.Height), rad, Color.FromArgb(28, 12, 193, 145));

                Color c1, c2;
                if (isDown) { c1 = Color.FromArgb(0x10, 0xBE, 0x90); c2 = Color.FromArgb(0x09, 0xAB, 0x82); }
                else if (isHot) { c1 = Color.FromArgb(0x3C, 0xEA, 0xBC); c2 = Color.FromArgb(0x12, 0xD2, 0xA1); }
                else { c1 = Color.FromArgb(0x1F, 0xE0, 0xA8); c2 = Color.FromArgb(0x0C, 0xC1, 0x91); }

                using (var br = new LinearGradientBrush(new RectangleF(rect.X, rect.Y - 1, rect.Width, rect.Height + 2), c1, c2, 90f))
                using (var path = RoundRect(rect, rad))
                    g.FillPath(br, path);

                Txt(g, text, fBtnPrimary, Color.FromArgb(0x04, 0x25, 0x1B), r, FCenter);
            }
            else
            {
                StrokeRound(g, rect, rad, Color.FromArgb(0xD5, 0xE6, 0xE1), Color.FromArgb(0, 0, 0, 0), 0f);
                Txt(g, text, fBtnPrimary, Color.FromArgb(0xFF, 0xFF, 0xFF), r, FCenter);
            }
        }

        void PaintSecondary(Graphics g, Rectangle r, string text, bool enabled, bool isHot, bool isDown)
        {
            var rect = new RectangleF(r.X + 0.5f, r.Y + 0.5f, r.Width - 1f, r.Height - 1f);
            float rad = S(11);

            Color fill, border, tc;
            if (!enabled)
            {
                fill = Color.FromArgb(0xF4, 0xF8, 0xF7); border = Color.FromArgb(0xE4, 0xEE, 0xEB); tc = Color.FromArgb(0xA6, 0xB8, 0xB5);
            }
            else if (isDown)
            {
                fill = Color.FromArgb(0xE6, 0xF2, 0xEE); border = Color.FromArgb(0xC8, 0xDD, 0xD7); tc = Color.FromArgb(0x1D, 0x32, 0x37);
            }
            else if (isHot)
            {
                fill = Color.FromArgb(0xF8, 0xFC, 0xFB); border = Color.FromArgb(0xC6, 0xDC, 0xD6); tc = Color.FromArgb(0x1D, 0x32, 0x37);
            }
            else
            {
                fill = Color.White; border = Color.FromArgb(0xD9, 0xE6, 0xE2); tc = Color.FromArgb(0x23, 0x38, 0x3D);
            }

            StrokeRound(g, rect, rad, fill, border, 1f);
            Txt(g, text, fBtnSecond, tc, new Rectangle(r.X, r.Y, r.Width, r.Height - 1), FCenter);
        }

        void PaintLink(Graphics g, string text, Rectangle r, bool isHot)
        {
            Color c = isHot ? Color.FromArgb(0x08, 0x6F, 0x55) : CLink;
            Txt(g, text, fLink, c, r, FLeftVC);
            if (isHot)
            {
                Size sz = TextRenderer.MeasureText(g, text, fLink, new Size(S(400), S(100)),
                    TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine);
                float y = r.Y + r.Height / 2f + sz.Height / 2f - S(1);
                using (var pen = new Pen(c, Math.Max(1f, S(1f))))
                    g.DrawLine(pen, r.X, y, r.X + sz.Width, y);
            }
        }
    }
}
