# AGENT.md — 给 AI Agent 的部署与排错说明

本文件是给执行部署的 AI Agent 看的，普通用户看 [README.md](README.md) 即可。

## 目标环境

- Windows 10 / 11 x64，本机已安装并登录汽水音乐 PC 客户端（`SodaMusic.exe`，常见安装目录 `D:\Soda Music\<版本>\`）
- 需要下载 VIP 曲目时，用户账号需有对应会员权益
- 不要求预装 Node.js：`scripts/ensure-node.ps1` 会自动找 Node 22+，找不到就下载便携版到 `%LOCALAPPDATA%\qishui-downloader\node\`
- 不需要管理员权限；只监听 `127.0.0.1:18900`

## 部署步骤（按顺序执行）

1. **获取代码**（保留中文文件名，路径不要含空格）
   ```bat
   git clone <仓库地址> D:\qishui-downloader
   ```
   若没有 git：下载仓库 ZIP 到 `D:\qishui-downloader` 并解压。若压缩包来自网络，先解除锁定：
   ```powershell
   Get-ChildItem D:\qishui-downloader -Recurse -Include *.bat,*.ps1,*.node,*.dll | Unblock-File
   ```

2. **启动服务并自检**
   ```bat
   cd /d D:\qishui-downloader
   set QISHUI_NO_BROWSER=1 && 一键启动.bat
   ```
   等待脚本返回 0，然后验证：
   ```bat
   curl -s http://127.0.0.1:18900/api/ping
   curl -s http://127.0.0.1:18900/api/status
   curl -s -o NUL -w "%{http_code}" http://127.0.0.1:18900/
   ```
   - `/api/ping` 返回 `{"ok":true,...}`；`/` 返回 `200`（下载页面）
   - `/api/status` 里 `session.synced` 表示会员登录态是否已同步

3. **同步会员登录态（`session.synced` 为 `false` 时）**
   - 必须让用户**彻底退出**汽水音乐客户端：托盘图标右键 → 退出，或 `taskkill /IM SodaMusic.exe /F`；用 `tasklist | findstr /I SodaMusic` 确认无残留
   - 执行同步（二选一）：
     - 非交互方式：`POST http://127.0.0.1:18900/api/session/sync`（或 `node scripts/cli.js --sync`，node 路径见下方「启动服务」同一套解析方式）
     - 交互方式：运行 `cmd /c 同步登录态.bat`，它会循环等待用户彻底退出客户端后再同步
   - 再查 `/api/status`，确认 `session.synced == true` 且 `session.count > 0`
   - 完成后可让用户重新打开汽水音乐（不影响已同步的登录态）
   - 可选：同步前先 `taskkill /IM SodaMusic.exe /F`；同步后再用 `explorer.exe shell:AppsFolder` 等方式或用户手动重新打开客户端

4. **打开页面交付给用户**
   ```bat
   start "" http://127.0.0.1:18900/
   ```
   告诉用户：粘贴汽水音乐分享链接 → 选音质 → 点「下载这首歌」；文件保存在 `%USERPROFILE%\Music\汽水音乐下载\`

5. **可选：端到端验证下载（用用户自己的分享链接）**
   ```bat
   cd /d D:\qishui-downloader
   node scripts\cli.js "<分享链接或分享文案>" -q lossless --json
   ```
   退出码：`0` 成功；`1` 失败（看 stderr / JSON 的 `error`）；`2` 仅下到 29 秒试听片段（登录态未生效或该曲需会员）
   输出 JSON 字段：`ok, trackId, name, artist, album, quality, preview, duration, size, file`

## 关键路径

| 内容 | 位置 |
|---|---|
| 服务日志 | `%APPDATA%\qishui-downloader\server.log` |
| 登录态 Cookie | `%APPDATA%\qishui-downloader\cookie.txt`（含 `sessionid`，属敏感信息，不要外传/上传） |
| 设备身份 | `%APPDATA%\qishui-downloader\device.json` |
| 便携版 Node | `%LOCALAPPDATA%\qishui-downloader\node\node.exe` |
| 下载目录 | `%USERPROFILE%\Music\汽水音乐下载\`（可用环境变量 `QISHUI_OUTDIR` 覆盖） |
| 默认端口 | `18900`（可用环境变量 `QISHUI_PORT` 覆盖） |

## 目录结构

```
一键启动.bat / 一键下载.bat / 同步登录态.bat / 停止助手.bat   用户入口
scripts/launcher.js     交互式启动器（start / download / sync / stop）
scripts/cli.js          命令行客户端（下载、--sync、--status、--json、-q、-o）
scripts/ensure-node.ps1 自动定位/下载 Node 22+
scripts/find-node.bat   解析 NODE_EXE 环境变量
scripts/run-server.bat  供启动器开最小化窗口跑服务
server/server.js        本地服务（HTTP API + 签名取流 + 队列 + 静态页面）
server/luna_core.js     CENC 解密 + FLAC/M4A 标签与封面写入
server/native/          bdms.node、device.node、metasecml.dll（取自用户本机客户端）
ui/                     下载页面（index.html / style.css / app.js / web.css / icons）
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
| 双击 `.bat` 闪退 / 被 SmartScreen 或杀软拦截 | `Unblock-File`（见上）；或从 cmd 运行 `.bat` 看输出；把 `D:\qishui-downloader` 加入杀软信任目录 |
| Node 自动下载失败 | 手动安装 Node.js 22 LTS（`winget install OpenJS.NodeJS.LTS`），脚本会自动识别 PATH 里的 node |
| 端口 18900 被占用 | 设 `QISHUI_PORT=<端口>` 后重启服务；访问对应端口的 `/` |
| 同步报「Cookies 库被占用」 | 客户端仍在运行（含托盘），`taskkill /IM SodaMusic.exe /F` 后重试 |
| 同步报「缺少 sessionid」 | 客户端未登录汽水账号，请用户先登录 |
| 下载只有 29 秒 / `preview=true` | 登录态未生效：重新执行第 3 步；确认 `session.count > 0` |
| 报签名错误、空流、`未找到签名原生模块` | 检查 `server/native/` 三个文件是否存在（被删时服务会去 `QISHUI_CLIENT_DIR` 或默认安装目录找）；客户端升级后把新版 `resources\app.asar.unpacked\` 下的 `bdms.node`、`device.node`、`metasecml.dll` 复制覆盖到 `server/native/` 并重启服务 |
| 页面打不开但 ping 正常 | 让用户刷新 `http://127.0.0.1:18900/`；确认 `ui/` 目录完整 |
| 其它异常 | 读 `%APPDATA%\qishui-downloader\server.log` 尾部；用 `scripts/cli.js --status` 查状态 |

## 停止服务

```bat
cd /d D:\qishui-downloader
node scripts\cli.js --status
curl -X POST http://127.0.0.1:18900/api/quit
```
或双击 `停止助手.bat` / 关掉标题为「汽水音乐下载助手」的最小化窗口。

## 注意

- `cookie.txt`、`device.json` 属于用户隐私，不要打印完整值、不要提交到仓库或发到外部
- 不要修改 `server/native/` 的二进制文件，也不要绕过汽水服务端的会员校验逻辑
