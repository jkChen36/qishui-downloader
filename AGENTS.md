# AGENTS.md — 给 AI Agent 的部署手册

用户说「帮我部署 https://github.com/jkChen36/qishui-downloader 到我的电脑」时，照着下面整段执行即可，不需要再追问用户。

## 前提（不满足就直接告诉用户，不要替用户装客户端）

- Windows 10 / 11 x64
- 已安装并登录汽水音乐 PC 客户端（用户自己的会员账号）。客户端要保留在电脑上：登录态和签名组件都由程序在运行时从客户端读取
- 不需要 Node.js、不需要 git、不需要管理员权限

## 一键部署（PowerShell，整段照抄执行）

```powershell
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:USERPROFILE 'qishui-downloader'
$zip = Join-Path $env:TEMP 'qishui-downloader-v1.3.1.zip'
$url = 'https://github.com/jkChen36/qishui-downloader/releases/download/v1.3.1/qishui-downloader-v1.3.1.zip'

# 1) 下载并解压（中文文件名不要改，也不要改目录结构）
Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
New-Item -ItemType Directory -Path $dir -Force | Out-Null
Expand-Archive -LiteralPath $zip -DestinationPath $dir -Force
Get-ChildItem -LiteralPath $dir -Recurse -Include *.exe | Unblock-File

# 2) 启动桌面程序（会自动检查环境 → 必要时下载约 30MB 便携版 Node → 启动本地服务 → 打开下载页）
Start-Process -FilePath (Join-Path $dir '汽水音乐下载助手.exe')

# 3) 轮询等本地服务就绪（首次可能较久，最多 180 秒）
$ready = $false
for ($i = 0; $i -lt 90; $i++) {
  try { $p = Invoke-RestMethod 'http://127.0.0.1:18900/api/ping' -TimeoutSec 2; if ($p.ok) { $ready = $true; break } } catch {}
  Start-Sleep -Seconds 2
}
if (-not $ready) { throw '本地服务未就绪，查看 %APPDATA%\qishui-downloader\server.log' }

# 4) 同步会员登录态（未同步时：先彻底退出汽水客户端，再调同步接口）
$s = Invoke-RestMethod 'http://127.0.0.1:18900/api/status' -TimeoutSec 10
if (-not $s.session.synced) {
  taskkill /IM SodaMusic.exe /F 2>$null | Out-Null
  Start-Sleep -Seconds 2
  try {
    Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:18900/api/session/sync' -ContentType 'application/json' -Body '{}' -TimeoutSec 60 | Out-Null
  } catch {
    Write-Output ('同步失败：' + $_.Exception.Message)
  }
}

# 5) 打开下载页面并输出最终状态
Start-Process 'http://127.0.0.1:18900/'
Invoke-RestMethod 'http://127.0.0.1:18900/api/status' -TimeoutSec 10 | ConvertTo-Json -Depth 4
```

执行完向用户汇报三件事：

1. 程序窗口三项状态：运行环境 / 本地助手服务 / 会员登录态（是否为绿色对勾）
2. 下载页面地址 `http://127.0.0.1:18900/`
3. 用法：汽水音乐里点「分享」→ 复制链接 → 页面粘贴 → 选音质 → 下载；文件保存在 `%USERPROFILE%\Music\汽水音乐下载\`

## 验收标准

| 检查 | 期望 |
|---|---|
| `GET http://127.0.0.1:18900/api/ping` | `{"ok":true,"name":"qishui-downloader-helper",...}` |
| `GET http://127.0.0.1:18900/api/status` | `session.synced == true` 且 `session.count > 0`（会员态生效） |
| `GET http://127.0.0.1:18900/` | HTTP 200（下载页面） |
| 目录 `%USERPROFILE%\qishui-downloader` | 含 `汽水音乐下载助手.exe`、`server\server.js`、`ui\index.html` |

## 细节与兜底

**下载失败**：`Invoke-WebRequest` 失败时改用 `curl.exe -L -o $zip $url` 重试；仍失败就说明网络访问不了 GitHub，请用户开代理或手动下载后把 zip 放到 `$env:TEMP\qishui-downloader-v1.3.1.zip`，再从第 1 步的 `Expand-Archive` 继续。

**没有图形界面 / 无法显示窗口**：先看便携版 Node 是否已就绪 `%LOCALAPPDATA%\qishui-downloader\node\node.exe`（没有就 `winget install OpenJS.NodeJS.LTS`），再直接拉起服务：

```powershell
Start-Process -WindowStyle Hidden -FilePath "$env:LOCALAPPDATA\qishui-downloader\node\node.exe" -ArgumentList '"<安装目录>\server\server.js"' -WorkingDirectory '<安装目录>\server'
```

**首次启动慢**：机器上没有 Node 22+ 时，桌面程序会下载约 30 MB 便携版 Node 到 `%LOCALAPPDATA%\qishui-downloader\node\`，带进度条，自动换源重试，只下这一次。

**同步报「Cookies 库被占用」**：汽水客户端仍在运行（含托盘），`taskkill /IM SodaMusic.exe /F` 等 2 秒后重试同步。
**同步报「缺少 sessionid」**：客户端没登录，让用户先在汽水音乐里登录自己的会员账号，再彻底退出后重试。
**下载下来只有 29 秒**：登录态没生效，重新做第 4 步，确认 `session.count > 0`。

## 程序窗口的状态（便于远程判断进度）

| 窗口显示 | 含义 |
|---|---|
| 正在检查运行环境 / 正在下载运行环境（带进度条） | 首次启动准备 Node.js 22，等它完成即可 |
| 正在启动本地服务 | 正在拉起 `server/server.js` |
| 一切就绪 + 绿色横幅「会员登录态已同步」 | 完全就绪，可下载 VIP 无损 |
| 准备就绪 + 橙色横幅「还差一步：同步会员登录态」 | 服务正常，但未同步登录态（免费歌曲可下，VIP 只有 29 秒试听） |
| 本地服务已停止 | 点了停止服务或服务异常退出，点「启动服务」恢复 |
| 启动失败（红色横幅带原因） | 看横幅文字与 `server.log`；点「重试」重新检测 |

## 端口与目录

| 内容 | 位置 |
|---|---|
| 桌面程序 | `<安装目录>\汽水音乐下载助手.exe`（默认 `%USERPROFILE%\qishui-downloader\`，可装在任意无空格路径） |
| 服务日志 | `%APPDATA%\qishui-downloader\server.log` |
| 登录态 Cookie | `%APPDATA%\qishui-downloader\cookie.txt`（含 `sessionid`，敏感，不要外传/上传） |
| 设备身份 | `%APPDATA%\qishui-downloader\device.json` |
| 客户端组件缓存 | `%APPDATA%\qishui-downloader\native\`（运行时从本机客户端拷贝） |
| 便携版 Node | `%LOCALAPPDATA%\qishui-downloader\node\node.exe` |
| 下载目录 | `%USERPROFILE%\Music\汽水音乐下载\`（环境变量 `QISHUI_OUTDIR` 可覆盖） |
| 默认端口 | `18900`（环境变量 `QISHUI_PORT` 可覆盖） |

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
| exe 被 SmartScreen 拦截 / 被杀软隔离 | `Get-ChildItem $dir -Recurse -Include *.exe,*.node,*.dll | Unblock-File`；把 `$dir` 加入杀软信任目录；SmartScreen 让用户点「更多信息 → 仍要运行」 |
| 停在「正在下载运行环境」很久或失败 | 首次需下载约 30 MB，网络慢属正常；程序会依次尝试 nodejs.org 与 npmmirror 多个版本。一直失败：`winget install OpenJS.NodeJS.LTS` 后再重开程序 |
| 窗口显示「启动失败」 | 看红色横幅原因：常见是压缩包解压不完整缺 `server\server.js`，或电脑没装汽水音乐客户端；详细看 `server.log` |
| 端口 18900 被占用 | 关掉占用进程（可能是残留的 `node.exe`），或设 `QISHUI_PORT=<端口>` 后重开程序 |
| 报「未找到汽水音乐客户端组件」 | 确认已装汽水客户端并至少启动过一次；非默认目录用 `QISHUI_CLIENT_DIR=<安装根目录>` 指定，或 `QISHUI_NATIVE=<含 bdms.node/device.node/metasecml.dll 的目录>` 直接指定。程序自动适配 `<根>\<版本>\resources\app.asar.unpacked` 与 `<根>\Packages\<版本>\app.asar.unpacked` 两种布局 |
| 报签名错误、空流 | 客户端升级后重启服务会自动重新拷贝最新组件；仍异常时删掉 `%APPDATA%\qishui-downloader\native` 目录后重启服务 |
| 页面打不开但 ping 正常 | 让用户刷新 `http://127.0.0.1:18900/`；确认 `ui/` 目录完整 |
| 窗口消失了但服务还在跑 | 用户最小化或在托盘里；托盘图标双击可唤回。要彻底退出：托盘右键 → 退出，或关闭窗口 |
| 其它异常 | 读 `%APPDATA%\qishui-downloader\server.log` 尾部；用 `scripts/cli.js --status` 查状态 |

## 可选：端到端验证下载（用用户自己的分享链接）

```powershell
& "$env:LOCALAPPDATA\qishui-downloader\node\node.exe" "$env:USERPROFILE\qishui-downloader\scripts\cli.js" "<分享链接或分享文案>" -q lossless --json
```

退出码：`0` 成功；`1` 失败（看 stderr / JSON 的 `error`）；`2` 仅下到 29 秒试听片段（登录态未生效或该曲需会员）。
输出 JSON 字段：`ok, trackId, name, artist, album, quality, preview, duration, size, file`。

## 停止服务

```powershell
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:18900/api/quit -ContentType 'application/json' -Body '{}'
```

或让用户：程序窗口里点「停止服务」/ 关闭窗口 / 托盘图标右键 → 退出（都会顺带停掉服务）。

## 注意

- `cookie.txt`、`device.json` 属于用户隐私，不要打印完整值、不要提交到仓库或发到外部
- 不要在仓库、发布包或任何地方分发汽水音乐客户端的组件文件；签名模块由程序运行时从用户本机客户端读取，缓存于 `%APPDATA%\qishui-downloader\native`
- 重新编译桌面程序（仅开发者需要）：在 `launcher\` 目录运行 `build.cmd`（需要 .NET SDK 8+ 与 NuGet 包 `Microsoft.NETFramework.ReferenceAssemblies.net472`）
