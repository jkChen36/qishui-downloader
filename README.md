# 汽水音乐下载助手（Qishui Music Downloader）

在 Windows 上用**你自己的汽水音乐会员账号**把汽水音乐里的歌下载到本地：无损 FLAC / M4A 直出，歌名、歌手、专辑、歌词、封面自动写进文件内部。

支持三种用法，**任选其一**：

| 用法 | 入口 | 需要浏览器扩展？ | 适合谁 |
|---|---|---|---|
| **网页版面板（推荐）** | 双击 `一键启动.bat` | 不需要 | 所有人，下载解压点一下就能用 |
| **命令行一键下载** | 双击 `一键下载.bat` | 不需要 | 想批量 / 粘贴链接就下 |
| **浏览器扩展** | 双击 `扩展模式.bat` | 自动加载，无需开发者模式 | 想在分享页点浮窗按钮下载 |

<p>
  <img src="docs/images/web-ui.png" width="430" alt="网页版下载面板">
  <img src="docs/images/popup.png" width="230" alt="浏览器扩展弹窗">
</p>

---

## 功能特点

- **三种界面共用一套内核**：网页版、命令行、扩展都通过本机 `127.0.0.1:18900` 的助手服务下载，登录态/下载目录完全一致
- **一键启动，零手工配置**：自动检测 Node.js，缺了自动下载便携版（免安装、不改 PATH）；自动拉起后台服务并打开下载界面
- **完整的音质档位**：优先无损 `lossless`，可选 `hi_res / spatial / highest / higher / medium`
- **标签全内嵌**：FLAC 写入 `TITLE / ARTIST / ALBUM / LYRICS` + 封面；M4A 写入同名元数据
- **自动同步会员登录态**：从本机汽水音乐客户端读取加密 Cookie（DPAPI + AES-GCM），只存本机，不上传
- **纯本地运行**：Node.js 实现，**零 npm 依赖**；不修改客户端、不注入进程

---

## 使用前提

1. **Windows 10 / 11（x64）**
2. 已安装并登录 **汽水音乐 PC 客户端**（用于读取会员登录态；免费歌曲不登录也能下）
3. 想下载 VIP 曲目 / 无损音质，需要该账号本身有对应会员权益（本工具只使用你自己账号已有的权益）
4. 无需自己装 Node.js：脚本会找系统里的 Node 22+，找不到会自动下载便携版到 `%LOCALAPPDATA%\qishui-downloader\node`

> 从 GitHub 下载的 ZIP 会带「来自网络」标记，首次运行 `.bat` 若被 Windows 拦截：
> 右键 ZIP → 属性 → 勾选「解除锁定」→ 确定，再解压；或对 `.bat` 右键属性同样解除锁定。

---

## 快速开始（下载解压，双击即用）

### 第 1 步：下载代码

在 GitHub 仓库页面点 **Code → Download ZIP**，解压到任意目录（路径尽量不要有空格，例如 `D:\qishui-downloader`）。

> 也可以用 git：`git clone https://github.com/<你的用户名>/qishui-downloader.git`

### 第 2 步：双击 `一键启动.bat`

脚本会自动完成：

1. 检测 Node.js 22+（没有就自动下载便携版，约 30 MB，只需一次）
2. 在后台最小化窗口启动本地助手服务（关掉那个最小化窗口或双击 `停止助手.bat` 即停止）
3. 打开网页版下载面板：`http://127.0.0.1:18900/`

### 第 3 步：首次使用同步会员登录态（只需一次）

1. **完全退出**汽水音乐客户端：右键任务栏右下角托盘里的汽水图标 → **退出**
   （注意：点窗口右上角 `×` 只是最小化，必须从托盘退出；也可以在任务管理器确认没有 `SodaMusic.exe`）
2. 双击 `同步登录态.bat`，或在网页版面板点「同步客户端登录态」
3. 看到「已同步 · 会员权益生效」就成功了，之后可以重新打开客户端

### 第 4 步：下载歌曲

- 复制汽水音乐的分享链接（如 `https://qishui.douyin.com/s/xxxx/`），粘进网页版面板的输入框 → 选音质 → 点「下载这首歌」
- 文件默认落在：`C:\Users\<用户名>\Music\汽水音乐下载\`，页面「下载记录」里点「打开」可直接定位文件

---

## 三种使用方式详解

### 方式 A：网页版面板（推荐）

双击 `一键启动.bat` 后浏览器会打开 `http://127.0.0.1:18900/`，功能与扩展弹窗一致：

- 顶部显示助手服务 / 会员登录态（可一键「重新同步登录态」）
- 粘贴分享链接、分享文案或 `track_id`，自动解析出歌曲卡片（封面、歌名、歌手、专辑、时长、是否会员曲目）
- 选音质 → 下载 → 实时进度 → 「打开」定位文件
- 关闭浏览器标签页不影响后台服务；下次双击 `一键启动.bat` 会直接复用已在运行的服务

> 只要助手服务在跑，用手机/电脑任何浏览器访问 `http://127.0.0.1:18900/` 都能打开这个面板（仅本机可访问）。

### 方式 B：命令行 / `一键下载.bat`

不想开浏览器时：

- **双击 `一键下载.bat`**：粘贴链接 → 回车，可连续粘贴多首；下载完自动退出
- **命令行使用 `qishui-cli.js`**：

```bat
:: 直接下载（助手服务没在跑时会自动拉起，下完自动关掉；未同步登录态会自动尝试同步一次）
node qishui-cli.js "https://qishui.douyin.com/s/i4MsmHCC/"

:: 指定音质 / track_id / 输出目录
node qishui-cli.js 7325454404593567745 -q lossless -o D:\Music\下载

:: 查看状态（设备、会员登录态、队列、输出目录）
node qishui-cli.js --status

:: 登录态过期后重新同步（先彻底退出汽水客户端）
node qishui-cli.js --sync

:: 机器可读输出，方便接脚本 / 定时任务
node qishui-cli.js "分享链接" -q lossless --json
```

参数一览：

| 参数 | 说明 |
|---|---|
| `<链接 \| 分享文案 \| track_id>` | 要下载的歌曲（`--status` / `--sync` 除外） |
| `-q, --quality <档位>` | `auto`(默认，优先无损) / `lossless` / `hi_res` / `spatial` / `highest` / `higher` / `medium` |
| `-o, --out <目录>` | 本次输出目录（仅当本次命令自行拉起服务时生效；已有服务在跑时由环境变量 `QISHUI_OUTDIR` 决定） |
| `--sync` | 从客户端重新同步会员登录态；可与链接一起用（先同步再下载） |
| `--status` | 打印设备 / 登录态 / 队列 / 输出目录 |
| `--json` | JSON 输出，适合脚本调用 |
| `--keep-server` | 结束后保留由本次命令拉起的后台服务 |

退出码：`0` 成功；`1` 失败；`2` 只下到试听片段（登录态未生效）。

### 方式 C：浏览器扩展

**免配置方式**：双击 `扩展模式.bat`

- 用**独立浏览器配置**（`%LOCALAPPDATA%\qishui-downloader\browser-profile`）启动 Edge / Chrome，自动加载 `extension/` 扩展，不影响你日常浏览器，也不用开开发者模式
- 打开的窗口里即可用扩展；打开任意汽水分享页，右上角会出现绿色「♪ 下载这首歌」胶囊浮窗

**装进你日常浏览器的扩展**（可选）：

1. Edge 地址栏输入 `edge://extensions`（Chrome 为 `chrome://extensions`）
2. 打开「开发人员模式 / 开发者模式」
3. 点「加载解压缩的扩展 / 加载已解压的扩展程序」，选择项目里的 `extension` 文件夹
4. 把「汽水音乐下载助手」固定到工具栏

扩展功能：

- **分享页浮窗**：打开 `https://qishui.douyin.com/s/xxxx/` 跳转后的页面，右上角出现「♪ 下载这首歌」，展开可选音质、看进度
- **工具栏弹窗**：粘贴链接 / 分享文案 / `track_id`，显示歌曲卡片、会员状态、下载记录

> 扩展只是界面，实际下载仍由本地助手服务完成，所以使用扩展前需要助手服务在运行（`一键启动.bat` 或 `扩展模式.bat` 都会自动启动它）。

---

## 输出位置与音质

### 输出位置

```
C:\Users\<用户名>\Music\汽水音乐下载\
```

- 文件名：`歌名 - 歌手.flac` 或 `.m4a`
- 会员登录态生效时获取完整时长 + 可用档位；未同步或登录态过期时，VIP 曲目只返回约 29 秒试听，文件名带 `(试听片段)` 后缀
- FLAC 内嵌：`TITLE / ARTIST / ALBUM / LYRICS` + 封面图
- 自定义输出目录：设置环境变量 `QISHUI_OUTDIR` 后再启动助手服务
- 自定义端口：设置环境变量 `QISHUI_PORT`（默认 `18900`，CLI、扩展、启动脚本均读取该变量；扩展若改端口需自行改 `extension/popup.js`/`background.js` 里的 `API`）

### 音质档位

| 选项 | 接口档位 | 说明 |
|---|---|---|
| 自动（优先无损） | `auto` | 按 `lossless → hi_res → spatial → highest → higher → medium` 依次取第一个可用档 |
| 无损 FLAC | `lossless` | 原生 FLAC；账号/曲目无该档时自动回退 |
| Hi-Res | `hi_res` | 高解析档 |
| 空间音频 | `spatial` | 部分曲目支持 |
| 极高 320k | `highest` | AAC-LC |
| 较高 128k | `higher` | AAC-LC |
| 标准 | `medium` | AAC-LC |

档位与时长完全由汽水服务端按登录账号的会员权益下发，本工具不做任何绕过。

实测同一首《Endless》(Pato Shoucair, 3:37)：

- 不同步登录态 → 只有 `higher` 一档，29.002 秒试听（约 0.5 MB）
- 同步会员登录态后 → 6 档齐全，选中 `lossless`，FLAC 217.619 秒 / 23,931,745 字节，内嵌标签与 63 KB 封面

---

## 文件说明

| 文件 / 目录 | 作用 |
|---|---|
| `一键启动.bat` | **推荐入口**：检查环境 → 启动后台服务 → 打开网页版下载面板 |
| `一键下载.bat` | 命令行交互式下载（不需要浏览器） |
| `同步登录态.bat` | 引导退出客户端 → 从客户端 Cookie 库同步会员登录态 |
| `扩展模式.bat` | 用独立浏览器配置自动加载扩展打开界面 |
| `停止助手.bat` | 停止后台助手服务（也可以直接关掉那个最小化的助手窗口） |
| `启动助手.bat` | 前台运行助手服务并显示日志（排查问题用） |
| `qishui-cli.js` | 纯命令行客户端（自动拉起/关闭助手服务，支持 `--status` / `--sync` / `--json`） |
| `scripts/` | 启动器与辅助脚本（`ensure-node.ps1` 自动装便携 Node 等） |
| `server/server.js` | 本地助手服务：签名取流、队列、静态网页界面、HTTP API |
| `server/luna_core.js` | CENC 解密 + FLAC/M4A 标签与封面内嵌 |
| `server/native/` | `bdms.node`、`device.node`、`metasecml.dll`（从本机客户端取出，用于请求签名与 spade 密钥解码） |
| `extension/` | 浏览器扩展（Manifest V3，Edge / Chrome 通用）及网页版复用的界面文件 |
| `docs/images/` | README 截图 |

`server/native/` 里的三个原生模块来自汽水音乐 PC 客户端（`<安装目录>\<版本>\resources\app.asar.unpacked\`）。
如果客户端升级后签名失效，把新版目录里的同名文件覆盖到 `server/native/` 即可；也可以删掉 `server/native/`，服务会自动去客户端安装目录里找最新版本。

---

## 工作原理

```
汽水音乐 PC 客户端
   └─ Cookies 库（DPAPI + AES-GCM 加密）
          │  退出客户端后用 同步登录态.bat / 点击同步
          ▼
   %APPDATA%\qishui-downloader\cookie.txt + device.json
          │
网页版面板 / 命令行 / 浏览器扩展
          │  HTTP 127.0.0.1:18900（仅本机）
          ▼
   server.js 本地助手
          ├─ bdms.node 生成 X-Helios / X-Medusa 签名 → POST api.qishui.com/luna/pc/track_v2
          ├─ 选档位 → 下载加密流
          ├─ device.node.decodeSpade() 还原 AES 密钥 → 逐样本解密
          └─ 写入标签/封面 → 保存到 %USERPROFILE%\Music\汽水音乐下载
```

技术细节：

1. **设备身份**：首次启动调用 `/service/2/desktop/device_register/` 注册独立设备，`did/iid` 存到 `%APPDATA%\qishui-downloader\device.json`
2. **签名取流**：`POST https://api.qishui.com/luna/pc/track_v2`，请求头带同步来的 Cookie 与 `bdms.node` 生成的签名
3. **选档**：解析 `track_player.video_model`（或 `url_player_info`）里的各档 `main_url` 与 `encrypt_info.spade_a`
4. **密钥**：`device.node.decodeSpade(spade_a)` 还原 16 字节 AES-128 key
5. **下载解密**：拉取 CENC 加密流（`cenc-aes-ctr`，每样本 8 字节 IV），按 `stsz/stsc/stco/senc` 逐样本解密；FLAC 重写 `dfLa`，M4A 把 `enca/sinf/senc` 改回 `mp4a/free`
6. **写标签**：FLAC 写 `VORBIS_COMMENT` + `PICTURE`；M4A 写 `moov/udta/meta/ilst`

### 本地 HTTP API（`127.0.0.1:18900`）

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/` | 网页版下载面板 |
| GET | `/api/ping` | 服务探活 |
| GET | `/api/status` | 服务、设备、登录态、输出目录状态 |
| POST | `/api/session/sync` | 完全退出客户端后，从客户端 Cookies 库同步 `.qishui.com` 登录态 |
| POST | `/api/session/clear` | 清除本地保存的登录态 |
| POST | `/api/session/paste` | 手动写入 Cookie 字符串（需包含 `sessionid=`） |
| POST | `/api/resolve` | 解析分享链接/文案/ID → `track_id` |
| POST | `/api/track/preview` | 曲目信息（歌名/歌手/专辑/封面/时长/是否会员曲目） |
| POST | `/api/download` | `{url 或 trackId, quality}` 加入下载队列 |
| GET | `/api/queue` | 队列与进度 |
| POST | `/api/open` | 在资源管理器中打开下载目录或定位文件 |
| POST | `/api/device/reset` | 重新注册设备身份 |
| POST | `/api/quit` | 退出服务 |

任何能发 HTTP 请求的工具（curl / Python / PowerShell）都可以直接调用这些接口，不装 Node CLI 也能自己接脚本。

---

## 常见问题（FAQ）

**Q：双击 `一键启动.bat` 后没反应 / 一闪而过？**
A：在该目录打开 cmd 执行 `一键启动.bat` 看报错；或双击 `启动助手.bat` 查看服务日志。多数情况是杀毒软件拦截了从压缩包解出的脚本——右键 ZIP/`.bat` → 属性 → 解除锁定。

**Q：首次运行卡在「正在自动下载 Node.js」？**
A：脚本会从 `nodejs.org` 下载便携版（失败自动切 `npmmirror.com` 镜像），约 30 MB。若网络都不通，手动安装 [Node.js 22 LTS](https://nodejs.org/zh-cn/download) 后重试即可，脚本会自动识别已安装的 Node。

**Q：下载下来只有 29 秒、文件名带「(试听片段)」？**
A：会员登录态没生效。用 `同步登录态.bat` 或面板上的「重新同步登录态」：先完全退出汽水音乐客户端（托盘图标右键 → 退出），再同步一次。免费曲目不受影响。

**Q：同步时提示「Cookies 库被占用」/「缺少 sessionid」？**
A：前者说明客户端还在运行（含最小化到托盘），彻底退出后重试；后者说明客户端里还没登录汽水账号，先在客户端登录。

**Q：助手服务端口被占用？**
A：默认 `18900`，一般不会是别的程序。若确实冲突，设置环境变量 `QISHUI_PORT` 换个端口后再启动（扩展里的固定地址需相应修改）。

**Q：提示「未找到签名原生模块」？**
A：确认 `server\native\` 下 `bdms.node`、`device.node`、`metasecml.dll` 三个文件都在；或设置 `QISHUI_CLIENT_DIR` 指向汽水客户端安装目录（如 `D:\Soda Music`）。

**Q：客户端升级后下载报签名错误 / 空流？**
A：用新版客户端 `resources\app.asar.unpacked\` 下的同名三个文件覆盖 `server/native/`，重启助手服务（或 `停止助手.bat` 后再 `一键启动.bat`）。

**Q：能批量下载歌单吗？**
A：当前面向单曲：队列会顺序处理（间隔 800 ms）。可以通过脚本循环调用 `qishui-cli.js <链接> -q lossless --json` 实现批量（若拿到歌单里每首歌的 track_id 或分享链接）。

**Q：支持 macOS / Linux 吗？**
A：不支持。签名原生模块（`.node`/`.dll`）和从客户端 Cookie 解密（Windows DPAPI）都是 Windows 专用；若要跨平台，需要自行替换这些部分并通过 `/api/session/paste` 手动传 Cookie。

**Q：数据会被上传吗？**
A：不会。Cookie、设备身份、日志都只在本机 `%APPDATA%\qishui-downloader\`；助手服务只监听 `127.0.0.1`；除了向汽水官方接口请求曲目信息/音频流外没有任何外部请求。

---

## 免责声明与许可

- 本项目仅供**学习研究与个人备份**使用。请只下载你**自己的账号有权访问**的内容，不要分发下载得到的音频文件。
- 工具的权益判断完全依赖汽水服务端：是否有完整时长、可用哪些音质，由服务端按登录账号的会员状态决定，本项目不做任何绕过或破解。
- `server/native/` 下的 `bdms.node`、`device.node`、`metasecml.dll` 来自用户本机安装的汽水音乐客户端，版权归原权利方所有，仅随项目提供以便开箱即用；如权利方有异议可删除该目录（服务会自动改用本机客户端目录里的文件）或联系仓库作者移除。
- 本项目代码以 [MIT License](LICENSE) 开源；`server/luna_core.js` 与签名/解密流程思路参考了开源项目 [syh0119/luna-export](https://github.com/syh0119/luna-export)。
