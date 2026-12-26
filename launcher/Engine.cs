using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace QishuiLauncher
{
    public class NodeProgress
    {
        public string Phase = "";     // index / download / extract
        public string Version = "";
        public string Mirror = "";
        public long Bytes;
        public long Total = -1;
    }

    public class NodeInfo
    {
        public string Path = "";
        public string Version = "";
    }

    public class StatusInfo
    {
        public bool Ok;
        public string Version = "";
        public bool Synced;
        public int Count;
        public long UpdatedAt;
        public string OutDir = "";
    }

    public class SyncResult
    {
        public bool Ok;
        public string Error = "";
        public string Code = "";
        public int Count;
    }

    /// <summary>
    /// 程序的核心逻辑：定位 / 下载便携版 Node.js，拉起本地助手服务，调用其 HTTP 接口。
    /// 全部为异步方法，内部一律 ConfigureAwait(false)，不会卡住界面线程。
    /// </summary>
    public class Engine
    {
        public const string AppVersion = "1.3.0";
        public static readonly string[] FallbackNodeVersions = { "v22.22.0", "v22.20.0", "v22.12.0" };
        public static readonly string[] Mirrors = { "https://nodejs.org/dist", "https://npmmirror.com/mirrors/node" };

        public readonly string Root;
        public readonly int Port;
        public Process ServerProcess;

        readonly StringBuilder serverErr = new StringBuilder();

        public string BaseUrl { get { return "http://127.0.0.1:" + Port; } }

        public static string LocalDataDir
        {
            get
            {
                return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "qishui-downloader");
            }
        }

        static Engine()
        {
            try { ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12; } catch { }
        }

        public Engine(string root)
        {
            Root = root;
            int p;
            Port = int.TryParse(Environment.GetEnvironmentVariable("QISHUI_PORT"), out p) && p > 0 && p < 65536 ? p : 18900;
        }

        /// <summary>定位程序根目录：优先 exe 所在目录，其次上一级（兼容把 exe 放在子目录里的情况）。</summary>
        public static string FindRoot()
        {
            string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            var cands = new List<string> { exeDir };
            try
            {
                string parent = Path.GetDirectoryName(exeDir);
                if (!string.IsNullOrEmpty(parent)) cands.Add(parent);
            }
            catch { }
            foreach (var c in cands)
            {
                try
                {
                    if (File.Exists(Path.Combine(c, "server", "server.js"))) return c;
                }
                catch { }
            }
            return exeDir;
        }

        // ======================= 运行环境（Node.js） =======================

        static IEnumerable<string> CandidateNodePaths()
        {
            var list = new List<string>();
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            list.Add(Path.Combine(local, "qishui-downloader", "node", "node.exe"));

            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (var raw in pathEnv.Split(';'))
            {
                string d = raw.Trim().Trim('"');
                if (d.Length == 0) continue;
                try { list.Add(Path.Combine(d, "node.exe")); } catch { }
            }

            list.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"));
            list.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe"));
            list.Add(Path.Combine(local, "Programs", "nodejs", "node.exe"));
            return list.Distinct(StringComparer.OrdinalIgnoreCase);
        }

        /// <summary>运行 node -p process.versions.node，主版本 &gt;= 22 才算可用；返回版本号或 null。</summary>
        public static string TestNode(string exe)
        {
            try
            {
                if (string.IsNullOrEmpty(exe) || !File.Exists(exe)) return null;
                var psi = new ProcessStartInfo(exe, "-p process.versions.node")
                {
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                };
                using (var p = Process.Start(psi))
                {
                    if (p == null) return null;
                    if (!p.WaitForExit(4000))
                    {
                        try { p.Kill(); } catch { }
                        return null;
                    }
                    if (p.ExitCode != 0) return null;
                    string o = p.StandardOutput.ReadToEnd().Trim();
                    int major;
                    if (!int.TryParse(o.Split('.')[0], out major)) return null;
                    return major >= 22 ? o : null;
                }
            }
            catch { return null; }
        }

        public NodeInfo FindExistingNode()
        {
            foreach (var p in CandidateNodePaths())
            {
                string v = TestNode(p);
                if (v != null) return new NodeInfo { Path = p, Version = v };
            }
            return null;
        }

        async Task<List<string>> GetNodeVersionsAsync(CancellationToken ct)
        {
            var list = new List<string>();
            try
            {
                using (var hc = new HttpClient { Timeout = TimeSpan.FromSeconds(12) })
                {
                    hc.DefaultRequestHeaders.UserAgent.ParseAdd("qishui-downloader/" + AppVersion);
                    string idx = await hc.GetStringAsync("https://nodejs.org/dist/index.json").ConfigureAwait(false);
                    foreach (Match m in Regex.Matches(idx, "\\{[^{}]*\\}"))
                    {
                        string obj = m.Value;
                        Match vm = Regex.Match(obj, "\"version\"\\s*:\\s*\"(v22\\.[0-9]+\\.[0-9]+)\"");
                        if (!vm.Success) continue;
                        if (obj.IndexOf("win-x64-zip", StringComparison.Ordinal) < 0) continue;
                        list.Add(vm.Groups[1].Value);
                        if (list.Count >= 3) break;
                    }
                }
            }
            catch { }
            foreach (var f in FallbackNodeVersions)
                if (!list.Contains(f)) list.Add(f);
            return list;
        }

        /// <summary>下载免安装版 Node.js 22 到 %LOCALAPPDATA%\qishui-downloader\node，返回 node.exe 路径。</summary>
        public async Task<string> DownloadNodeAsync(IProgress<NodeProgress> progress, CancellationToken ct)
        {
            var versions = await GetNodeVersionsAsync(ct).ConfigureAwait(false);
            Exception last = null;

            foreach (var ver in versions)
            {
                foreach (var mirror in Mirrors)
                {
                    ct.ThrowIfCancellationRequested();
                    string tmpZip = Path.Combine(Path.GetTempPath(), "qishui-node-" + Guid.NewGuid().ToString("N") + ".zip");
                    string tmpDir = Path.Combine(Path.GetTempPath(), "qishui-node-" + Guid.NewGuid().ToString("N"));
                    try
                    {
                        string url = mirror + "/" + ver + "/node-" + ver + "-win-x64.zip";
                        Report(progress, new NodeProgress { Phase = "download", Version = ver, Mirror = mirror, Bytes = 0, Total = -1 });

                        using (var hc = new HttpClient { Timeout = TimeSpan.FromMinutes(6) })
                        {
                            hc.DefaultRequestHeaders.UserAgent.ParseAdd("Mozilla/5.0 (Windows NT 10.0; Win64; x64) qishui-downloader/" + AppVersion);
                            using (var resp = await hc.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false))
                            {
                                if (!resp.IsSuccessStatusCode) throw new Exception("HTTP " + (int)resp.StatusCode);
                                long total = resp.Content.Headers.ContentLength ?? -1;
                                using (var src = await resp.Content.ReadAsStreamAsync().ConfigureAwait(false))
                                using (var dst = new FileStream(tmpZip, FileMode.Create, FileAccess.Write, FileShare.None, 65536, true))
                                {
                                    byte[] buf = new byte[65536];
                                    long done = 0;
                                    var sw = Stopwatch.StartNew();
                                    long lastTick = -1000;
                                    while (true)
                                    {
                                        int n = await src.ReadAsync(buf, 0, buf.Length, ct).ConfigureAwait(false);
                                        if (n <= 0) break;
                                        await dst.WriteAsync(buf, 0, n, ct).ConfigureAwait(false);
                                        done += n;
                                        if (sw.ElapsedMilliseconds - lastTick >= 120)
                                        {
                                            lastTick = sw.ElapsedMilliseconds;
                                            Report(progress, new NodeProgress { Phase = "download", Version = ver, Mirror = mirror, Bytes = done, Total = total });
                                        }
                                    }
                                    Report(progress, new NodeProgress { Phase = "download", Version = ver, Mirror = mirror, Bytes = done, Total = total });
                                }
                            }
                        }

                        if (new FileInfo(tmpZip).Length < 10L * 1024 * 1024) throw new Exception("下载的文件不完整");

                        Report(progress, new NodeProgress { Phase = "extract", Version = ver });
                        string cached = await Task.Run(() =>
                        {
                            ZipFile.ExtractToDirectory(tmpZip, tmpDir);
                            string exe = Directory.GetFiles(tmpDir, "node.exe", SearchOption.AllDirectories).FirstOrDefault();
                            if (exe == null) throw new Exception("压缩包中未找到 node.exe");
                            string inner = Path.GetDirectoryName(exe);
                            string parent = LocalDataDir;
                            Directory.CreateDirectory(parent);
                            string target = Path.Combine(parent, "node");
                            try { if (Directory.Exists(target)) Directory.Delete(target, true); } catch { }
                            try { Directory.Move(inner, target); }
                            catch { CopyDirectory(inner, target); }
                            return Path.Combine(target, "node.exe");
                        }, ct).ConfigureAwait(false);

                        if (TestNode(cached) == null) throw new Exception("便携版 Node 校验失败");
                        return cached;
                    }
                    catch (OperationCanceledException) { throw; }
                    catch (Exception ex) { last = ex; }
                    finally
                    {
                        try { if (File.Exists(tmpZip)) File.Delete(tmpZip); } catch { }
                        try { if (Directory.Exists(tmpDir)) Directory.Delete(tmpDir, true); } catch { }
                    }
                }
            }
            throw new Exception("下载运行环境失败：" + (last != null ? last.Message : "所有下载源均不可用"));
        }

        static void Report(IProgress<NodeProgress> progress, NodeProgress p)
        {
            if (progress != null) progress.Report(p);
        }

        static void CopyDirectory(string from, string to)
        {
            Directory.CreateDirectory(to);
            foreach (var f in Directory.GetFiles(from))
                File.Copy(f, Path.Combine(to, Path.GetFileName(f)), true);
            foreach (var d in Directory.GetDirectories(from))
                CopyDirectory(d, Path.Combine(to, Path.GetFileName(d)));
        }

        // ======================= 本地助手服务 =======================

        public async Task<bool> PingAsync(int timeoutMs)
        {
            try
            {
                using (var hc = new HttpClient { Timeout = TimeSpan.FromMilliseconds(timeoutMs) })
                using (var resp = await hc.GetAsync(BaseUrl + "/api/ping").ConfigureAwait(false))
                {
                    if (!resp.IsSuccessStatusCode) return false;
                    string t = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                    return t.IndexOf("qishui-downloader-helper", StringComparison.OrdinalIgnoreCase) >= 0
                        && t.IndexOf("\"ok\":true", StringComparison.OrdinalIgnoreCase) >= 0;
                }
            }
            catch { return false; }
        }

        public async Task StartServerAsync(string nodeExe, CancellationToken ct)
        {
            if (await PingAsync(1500).ConfigureAwait(false)) return;

            string serverJs = Path.Combine(Root, "server", "server.js");
            if (!File.Exists(serverJs))
                throw new Exception("程序文件不完整：找不到 server\\server.js，请重新解压完整压缩包");
            if (string.IsNullOrEmpty(nodeExe) || !File.Exists(nodeExe))
                throw new Exception("找不到运行环境 Node.js");

            serverErr.Length = 0;
            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = "\"" + serverJs + "\"",
                WorkingDirectory = Path.Combine(Root, "server"),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            var p = new Process { StartInfo = psi };
            p.OutputDataReceived += (s, e) => { };
            p.ErrorDataReceived += (s, e) =>
            {
                if (e.Data == null) return;
                lock (serverErr)
                {
                    serverErr.AppendLine(e.Data);
                    if (serverErr.Length > 6000) serverErr.Remove(0, 3000);
                }
            };
            p.Start();
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            ServerProcess = p;

            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < 30000)
            {
                if (ct.IsCancellationRequested) throw new OperationCanceledException(ct);
                if (p.HasExited)
                {
                    string extra;
                    lock (serverErr) extra = serverErr.ToString().Trim();
                    throw new Exception("本地服务意外退出" + (extra.Length > 0 ? "：" + FirstLine(extra) : ""));
                }
                if (await PingAsync(1200).ConfigureAwait(false)) return;
                await Task.Delay(250, ct).ConfigureAwait(false);
            }
            throw new Exception("本地服务启动超时（30 秒），请查看运行日志");
        }

        public async Task StopServerAsync()
        {
            try
            {
                using (var hc = new HttpClient { Timeout = TimeSpan.FromMilliseconds(2500) })
                    await hc.PostAsync(BaseUrl + "/api/quit", new StringContent("{}", Encoding.UTF8, "application/json")).ConfigureAwait(false);
            }
            catch { }

            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < 4000)
            {
                if (!await PingAsync(600).ConfigureAwait(false)) break;
                await Task.Delay(200).ConfigureAwait(false);
            }

            if (ServerProcess != null)
            {
                try { if (!ServerProcess.HasExited) ServerProcess.WaitForExit(800); } catch { }
                try { if (!ServerProcess.HasExited) ServerProcess.Kill(); } catch { }
                try { ServerProcess.Dispose(); } catch { }
                ServerProcess = null;
            }
        }

        // ======================= 助手服务接口 =======================

        async Task<Dictionary<string, object>> RequestAsync(string method, string path, string jsonBody, int timeoutMs)
        {
            using (var hc = new HttpClient { Timeout = TimeSpan.FromMilliseconds(timeoutMs) })
            {
                var msg = new HttpRequestMessage(new HttpMethod(method), BaseUrl + path);
                if (jsonBody != null) msg.Content = new StringContent(jsonBody, Encoding.UTF8, "application/json");
                using (var resp = await hc.SendAsync(msg).ConfigureAwait(false))
                {
                    string text = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                    try
                    {
                        var ser = new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };
                        return ser.Deserialize<Dictionary<string, object>>(text);
                    }
                    catch { return null; }
                }
            }
        }

        public async Task<StatusInfo> GetStatusAsync()
        {
            var d = await RequestAsync("GET", "/api/status", null, 20000).ConfigureAwait(false);
            if (d == null) return null;
            var st = new StatusInfo();
            st.Ok = ToBool(d, "ok");
            st.Version = ToStr(d, "version");
            st.OutDir = ToStr(d, "outDir");
            var sess = GetDict(d, "session");
            if (sess != null)
            {
                st.Synced = ToBool(sess, "synced");
                st.Count = ToInt(sess, "count");
                st.UpdatedAt = ToLong(sess, "updatedAt");
            }
            return st;
        }

        public async Task<SyncResult> SyncSessionAsync()
        {
            var d = await RequestAsync("POST", "/api/session/sync", "{}", 60000).ConfigureAwait(false);
            if (d == null) return null;
            var r = new SyncResult();
            r.Ok = ToBool(d, "ok");
            r.Error = ToStr(d, "error");
            r.Code = ToStr(d, "code");
            var sess = GetDict(d, "session");
            if (sess != null) r.Count = ToInt(sess, "count");
            return r;
        }

        public bool IsClientRunning()
        {
            try
            {
                var ps = Process.GetProcessesByName("SodaMusic");
                bool any = ps.Length > 0;
                foreach (var p in ps) { try { p.Dispose(); } catch { } }
                return any;
            }
            catch { return false; }
        }

        static string FirstLine(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return s.Split(new[] { "\r\n", "\n" }, StringSplitOptions.RemoveEmptyEntries)[0];
        }

        static Dictionary<string, object> GetDict(Dictionary<string, object> d, string k)
        {
            object v;
            if (d != null && d.TryGetValue(k, out v)) return v as Dictionary<string, object>;
            return null;
        }

        static string ToStr(Dictionary<string, object> d, string k)
        {
            object v;
            if (d != null && d.TryGetValue(k, out v) && v != null) return Convert.ToString(v);
            return "";
        }

        static bool ToBool(Dictionary<string, object> d, string k)
        {
            object v;
            if (d != null && d.TryGetValue(k, out v) && v is bool) return (bool)v;
            return false;
        }

        static int ToInt(Dictionary<string, object> d, string k)
        {
            object v;
            if (d != null && d.TryGetValue(k, out v) && v != null)
            {
                try { return Convert.ToInt32(v); } catch { }
            }
            return 0;
        }

        static long ToLong(Dictionary<string, object> d, string k)
        {
            object v;
            if (d != null && d.TryGetValue(k, out v) && v != null)
            {
                try { return Convert.ToInt64(v); } catch { }
            }
            return 0;
        }
    }
}
