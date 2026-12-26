using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace QishuiLauncher
{
    static class Program
    {
        [DllImport("user32.dll")]
        static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        static extern bool SetForegroundWindow(IntPtr hWnd);

        [STAThread]
        static void Main()
        {
            bool created;
            using (var mutex = new Mutex(true, "Local\\QishuiDownloaderLauncher", out created))
            {
                if (!created)
                {
                    ActivateExistingWindow();
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
                Application.ThreadException += (s, e) =>
                {
                    try
                    {
                        MessageBox.Show("程序遇到了一点问题：\n" + e.Exception.Message, "汽水音乐下载助手",
                            MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    }
                    catch { }
                };

                Application.Run(new MainForm(Engine.FindRoot()));
                GC.KeepAlive(mutex);
            }
        }

        /// <summary>已有实例在运行时，把它的窗口唤到前台。</summary>
        static void ActivateExistingWindow()
        {
            try
            {
                string me = Process.GetCurrentProcess().ProcessName;
                foreach (var p in Process.GetProcessesByName(me))
                {
                    IntPtr h = p.MainWindowHandle;
                    if (h == IntPtr.Zero) continue;
                    ShowWindow(h, 9); // SW_RESTORE
                    SetForegroundWindow(h);
                    break;
                }
            }
            catch { }
        }
    }
}
