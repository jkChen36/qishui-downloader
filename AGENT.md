# AGENT.md — 给 AI Agent 的部署与排错说明

本文件是给执行部署的 AI Agent 看的，普通用户看 [README.md](README.md) 即可。

## 目标环境

- Windows 10 / 11 x64，本机已安装并登录汽水音乐 PC 客户端（`SodaMusic.exe`，常见安装目录 `D:\Soda Music\<版本>\`）
- 需要下载 VIP 曲目时，用户账号需有对应会员权益
- 用户入口是一个桌面程序 `汽水音乐下载助手.exe`（.NET Framework 4.7.2，Win10/11 自带，无需安装任何运行时）
- 不要求预装 Node.js：桌面程序会先找系统里已有的 Node 22+（缓存目录 / PATH / 常见安装目录），找不到就自动下载免安装版到 `%LOCALAPPDATA%\qishui-downloader\node\`
- 不需要管理员权限；服务只监听 `127.0.0.1:18900`

## 部署步骤（按顺序执行）

1. **获取代码**（保留中文文件名，路径不要含空格）
   ```bat
   git clone <仓库地址> D:\qishui-downloader
   ```
   若没有 git：下载仓库 ZIP 到 `D:\qishui-downloader` 并解压。若压缩包来自网络，先解除锁定：
   ```powershell
   Get-ChildItem D:\qishui-downloader -Recurse -Include *.exe,*.node,*.dll | Unblock-File
   ```

2. **启动桌面程序并等待就绪**

   双击 `D:\qishui-downloader\汽水音乐下载助手.exe`，或在 PowerShell 里：
   ```powershell
   $env:QISHUI_NO_BROWSER = 1   # 可选：禁止程序自动弹浏览器，交给第 4 步统一打开
   Start-Process -FilePath "D:\qishui-downloader\汽水音乐下载助手.exe"
   ```
   程序窗口会自动完成：检查运行环境 → （首次）下载约 30 MB 便携版 Node → 启动本地服务 → 读取登录态 → 就绪后打开页面。
   **首次启动且机器上没有 Node 时，下载可能需要 1–3 分钟**，轮询等待服务就绪（最多 180 秒）：
   ```powershell
   $ok = $false
   for ($i = 0; $i -lt 90; $i++) {
     try { $r = Invoke-RestMethod http://127.0.0.1:18900/api/ping -TimeoutSec 2; if ($r.ok) { $ok = $true; break } } catch {}
     Start-Sleep -Seconds 2
   }
   $ok
   ```
   就绪后验证：
   ```powershell
   Invoke-RestMethod http://127.0.0.1:18900/api/ping
   Invoke-RestMethod http://127.0.0.1:18900/api/status
   curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:18900/
   ```
   - `/api/ping` 返回 `ok: true`、`name: qishui-downloader-helper`；`/` 返回 `200`（下载页面）
   - `/api/status` 里 `session.synced` 表示会员登录态是否已同步

   > 无桌面会话的兜底：如果当前会话无法显示 GUI，可先确认便携版 Node 已存在
   > （`%LOCALAPPDATA%\qishui-downloader\node\node.exe`，没有就装 Node 22 LTS：`winget install OpenJS.NodeJS.LTS`），
   > 然后直接拉起服务：`Start-Process -WindowStyle Hidden -FilePath "<node.exe>" -ArgumentList '"D:\qishui-downloader\server\server.js"' -WorkingDirectory "D:\qishui-downloader\server"`。
   > 这种方式下没有窗口，需要用户自己访问 `http://127.0.0.1:18900/`。

3. **同步会员登录态（`session.synced` 为 `false` 时）**
   - 必须让汽水音乐客户端**彻底退出**：托盘图标右键 → 退出，或 `taskkill /IM SodaMusic.exe /F`；用 `tasklist /FI "IMAGENAME eq SodaMusic.exe"` 确认无残留
   - 非交互同步（推荐）：
     ```powershell
     Invoke-RestMethod -Method Post -Uri http://127.0.0.1:18900/api/session/sync -ContentType 'application/json' -Body '{}'
     ```
     或走 CLI：`& "$env:LOCALAPPDATA\qishui-downloader\node\node.exe" D:\qishui-downloader\scripts\cli.js --sync`
   - 交互方式：让用户在那个程序窗口点「同步登录态」（客户端在运行的话程序会弹提示引导用户先退出）
   - 再查 `/api/status`，确认 `session.synced == true` 且 `session.count > 0`
   - 完成后可让用户重新打开汽水音乐（不影响已同步的登录态）

4. **打开页面交付给用户**
   ```powershell
   Start-Process "http://127.0.0.1:18900/"
   ```
   告诉用户：程序窗口里三项都打绿勾、提示「会员登录态已同步」后，在页面粘贴汽水音乐分享链接 → 选音质 → 点「下载这首歌」；文件保存在 `%USERPROFILE%\Music\汽水音乐下载\`（窗口里的「打开下载文件夹」也能定位）。
   提醒用户：**关闭程序窗口会退出程序并停止服务**；想继续用就最小化，或从托盘图标重新打开控制面板。

5. **可选：端到端验证下载（用用户自己的分享链接）**
   ```powershell
   & "$env:LOCALAPPDATA\qishui-downloader\node\node.exe" D:\qishui-downloader\scripts\cli.js "<分享链接或分享文案>" -q lossless --json
   ```
   退出码：`0` 成功；`1` 失败（看 stderr / JSON 的 `error`）；`2` 仅下到 29 秒试听片段（登录态未生效或该曲需会员）
   输出 JSON 字段：`ok, trackId, name, artist, album, quality, preview, duration, size, file`

## 程序窗口的状态（便于远程判断进度）

| 窗口显示 | 含义 |
|---|---|
| 正在检查运行环境 / 正在下载运行环境（带进度条） | 首次启动准备 Node.js 22，等它完成即可 |
| 正在启动本地服务 | 正在拉起 `server/server.js` |
| 一切就绪 + 绿色横幅「会员登录态已同步」 | 完全就绪，可直接下载 VIP 无损 |
| 准备就绪 + 橙色横幅「还差一步：同步会员登录态」 | 服务正常，但未同步登录态（免费歌曲可下，VIP 只有 29 秒试听） |
| 本地服务已停止 | 用户点了停止服务或服务异常退出，点「启动服务」恢复 |
| 启动失败（红色横幅带原因） | 看横幅文字与 `server.log`；点「重试」重新检测 |

## 关键路径

| 内容 | 位置 |
|---|---|
| 桌面程序 | `D:\qishui-downloader\汽水音乐下载助手.exe` |
| 服务日志 | `%APPDATA%\qishui-downloader\server.log` |
| 登录态 Cookie | `%APPDATA%\qishui-downloader\cookie.txt`（含 `sessionid`，属敏感信息，不要外传/上传） |
| 设备身份 | `%APPDATA%\qishui-downloader\device.json` |
| 便携版 Node | `%LOCALAPPDATA%\qishui-downloader\node\node.exe` |
| 下载目录 | `%USERPROFILE%\Music\汽水音乐下载\`（可用环境变量 `QISHUI_OUTDIR` 覆盖） |
| 默认端口 | `18900`（可用环境变量 `QISHUI_PORT` 覆盖） |

## 目录结构

```
汽水音乐下载助手.exe    桌面程序（用户入口：自动装环境 + 启动服务 + 状态显示 + 同步登录态）
launcher/               桌面程序 C# 源码（QishuiLauncher.csproj / MainForm.cs / Engine.cs；build.cmd 可重新编译）
server/server.js        本地服务（HTTP API + 签名取流 + 队列 + 静态页面）
server/luna_core.js     CENC 解密 + FLAC/M4A 标签与封面写入（签名模块运行时从本机客户端读取，缓存在 %APPDATA%\qishui-downloader\native）
ui/                     下载页面（index.html / style.css / app.js / web.css / icons）
scripts/cli.js          命令行客户端（下载、--sync、--status、--json、-q、-o）
```

## HTTP API（127.0.0.1:18900）

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/` | 下载页面 |
| GET | `/api/ping` | 探活 |
| GET | `/api/status` | 服务、设备、登录态、输出目录、队列概况 |
| POST | `/api/session/sync` | 从客户端 Cookies 库同步 `.qishui.com` 登录态（客户端需已退出） |
| POST | `/api/session/paste` | 手动写入 Cookie 字符串（需含 `sessionid=`） |
| POST | `/api/session/clear` | 清除本地登录态 |
| POST | `/api/resolve` | 解析分享链接 / 文案 / track_id |
| POST | `/api/track/preview` | 曲目信息 |
| POST | `/api/download` | 入队 `{url 或 trackId, quality}`；quality: `auto/lossless/hi_res/spatial/highest/higher/medium` |
| GET | `/api/queue` | 队列、进度、结果 |
| POST | `/api/open` | 资源管理器打开输出目录 / 定位文件 |
| POST | `/api/device/reset` | 重新注册设备 |
| POST | `/api/quit` | 退出服务 |

## 排错

| 现象 | 处理 |
|---|---|
| 双击 exe 没反应 / 被 SmartScreen 拦截 | 右键压缩包 → 属性 → 解除锁定后重新解压；SmartScreen 点「更多信息 → 仍要运行」；或 `Unblock-File`（见第 1 步）；把 `D:\qishui-downloader` 加入杀软信任目录 |
| 窗口停在「正在下载运行环境」很久或失败 | 首次需下载约 30 MB，网络慢属正常；程序会依次尝试 nodejs.org 与 npmmirror 多个版本。一直失败：手动安装 Node.js 22 LTS（`winget install OpenJS.NodeJS.LTS`），再重开程序 |
| 窗口显示「启动失败」 | 看红色横幅的原因；常见：压缩包解压不完整缺 `server\server.js`；用户电脑没装汽水音乐客户端（签名组件找不到）；详细看 `server.log` |
| 端口 18900 被占用 | 关掉占用进程（可能是残留的 `node.exe`）；或设 `QISHUI_PORT=<端口>` 后重开程序，接口端口随之变化 |
| 同步报「Cookies 库被占用」 | 客户端仍在运行（含托盘），`taskkill /IM SodaMusic.exe /F` 后再同步 |
| 同步报「缺少 sessionid」 | 客户端未登录汽水账号，请用户先登录 |
| 下载只有 29 秒 / `preview=true` | 登录态未生效：重新执行第 3 步；确认 `session.count > 0` |
| 报「未找到汽水音乐客户端组件」 | 先确认已安装汽水音乐 PC 客户端并至少启动过一次；非默认目录用 `QISHUI_CLIENT_DIR=<安装根目录>` 指定，或 `QISHUI_NATIVE=<含 bdms.node/device.node/metasecml.dll 的目录>` 直接指定。程序会自动适配 `<根>\<版本>\resources\app.asar.unpacked` 与 `<根>\Packages\<版本>\app.asar.unpacked` 两种布局 |
| 报签名错误、空流 | 客户端升级后重启服务即可自动重新拷贝最新组件；仍异常时删除 `%APPDATA%\qishui-downloader\native` 后重启服务 |
| 页面打不开但 ping 正常 | 让用户刷新 `http://127.0.0.1:18900/`；确认 `ui/` 目录完整 |
| 窗口消失了但服务还在跑 | 用户最小化或在托盘里；托盘图标双击可唤回窗口。要彻底退出：托盘右键 → 退出，或关闭窗口 |
| 其它异常 | 读 `%APPDATA%\qishui-downloader\server.log` 尾部；用 `scripts/cli.js --status` 查状态 |

## 停止服务

```powershell
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:18900/api/quit -ContentType 'application/json' -Body '{}'
```
或让用户：程序窗口里点「停止服务」/ 关闭窗口 / 托盘图标右键 → 退出（关闭窗口与托盘退出都会顺带停掉服务）。

## 注意

- `cookie.txt`、`device.json` 属于用户隐私，不要打印完整值、不要提交到仓库或发到外部
- 不要在仓库、发布包或任何地方分发汽水音乐客户端的组件文件；签名模块由程序运行时从用户本机客户端读取，缓存于 `%APPDATA%\qishui-downloader\native`
- 重新编译桌面程序（仅开发者需要）：在 `launcher\` 目录运行 `build.cmd`（需要 .NET SDK 8+ 与 NuGet 包 `Microsoft.NETFramework.ReferenceAssemblies.net472`）
