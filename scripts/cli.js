#!/usr/bin/env node
/**
 * 汽水音乐下载助手 —— 命令行客户端（给脚本 / AI Agent 用的高级工具）
 * ------------------------------------------------------------------
 * 用法：
 *   node scripts/cli.js <链接 | 分享文案 | track_id> [-q 音质] [-o 输出目录]
 *   node scripts/cli.js --status
 *   node scripts/cli.js --sync
 *
 * 原理：本脚本只是「本地助手服务 server.js」的一个命令行前端。
 *  - 如果 18900 端口的助手没在跑，会自动在后台拉起它，用完（默认）自动关闭；
 *  - 真正干活的是 server.js（签名取流 + 解密 + 写标签），和网页面板是同一套。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const VERSION = '1.3.1';
const PORT = Number(process.env.QISHUI_PORT || 18900);
const BASE = `http://127.0.0.1:${PORT}`;
const SERVER_JS = path.join(__dirname, '..', 'server', 'server.js');
const QUALITIES = ['auto', 'lossless', 'hi_res', 'spatial', 'highest', 'higher', 'medium'];
const QLABEL = {
  lossless: '无损 FLAC', hi_res: 'Hi-Res', spatial: '空间音频',
  highest: '极高', higher: '较高', medium: '标准', auto: '自动',
};

const HELP = `汽水音乐下载助手 CLI v${VERSION}

用法：
  node scripts/cli.js <分享链接 | 分享文案 | track_id> [选项]

选项：
  -q, --quality <档位>   音质：auto(默认,优先无损) | lossless | hi_res | spatial | highest | higher | medium
  -o, --out <目录>       本次下载输出目录（默认 用户目录\\Music\\汽水音乐下载）
      --sync             从本机汽水音乐客户端重新同步会员登录态（需先彻底退出客户端）
      --status           查看助手状态（设备、会员登录态、下载队列）
      --keep-server      结束后保留后台助手服务（默认由本次命令拉起的服务会被关掉）
      --json             以 JSON 输出结果，方便脚本调用
  -h, --help             显示本帮助

示例：
  node scripts/cli.js "https://qishui.douyin.com/s/i4MsmHCC/"
  node scripts/cli.js 7325454404593567745 -q lossless
  node scripts/cli.js --sync
  node scripts/cli.js --status
`;

// ---------------- 参数解析 ----------------
function parseArgs(argv) {
  const opt = { input: '', quality: 'auto', out: '', sync: false, status: false, keep: false, json: false, help: false };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opt.help = true;
    else if (a === '--sync') opt.sync = true;
    else if (a === '--status') opt.status = true;
    else if (a === '--keep-server') opt.keep = true;
    else if (a === '--json') opt.json = true;
    else if (a === '-q' || a === '--quality') {
      const v = argv[++i];
      if (!v) fail('缺少 -q 的音质参数');
      opt.quality = v;
    } else if (a.startsWith('--quality=')) opt.quality = a.slice(10);
    else if (a === '-o' || a === '--out') {
      const v = argv[++i];
      if (!v) fail('缺少 -o 的输出目录');
      opt.out = v;
    } else if (a.startsWith('--out=')) opt.out = a.slice(6);
    else if (a.startsWith('-') && a.length > 1 && !/^\d+$/.test(a)) fail('未知选项: ' + a);
    else rest.push(a);
  }
  opt.input = rest.join(' ').trim();
  if (opt.quality && !QUALITIES.includes(opt.quality)) fail(`不支持的音质档位「${opt.quality}」，可选：${QUALITIES.join(' / ')}`);
  return opt;
}

function fail(msg, code = 1) {
  console.error('错误: ' + msg);
  process.exit(code);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------- HTTP（不依赖全局 fetch，兼容 Node 18+） ----------------
function req(method, p, body, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: p, method,
      headers: data ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length } : {},
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) {}
        resolve({ status: res.statusCode, json, text });
      });
    });
    r.on('error', reject);
    r.setTimeout(timeout, () => r.destroy(new Error('请求超时')));
    if (data) r.write(data);
    r.end();
  });
}

async function ping(timeout = 1500) {
  try {
    const r = await req('GET', '/api/ping', undefined, timeout);
    return !!(r.json && r.json.ok);
  } catch (e) { return false; }
}

async function api(p, method = 'GET', body = undefined, timeout = 15000) {
  let r;
  try { r = await req(method, p, body, timeout); }
  catch (e) { throw new Error(`本地助手服务不可用时出错（${e.message || e}）`); }
  if (!r.json) throw new Error(`助手返回了非 JSON 响应（HTTP ${r.status}）`);
  if (!r.json.ok) throw new Error(r.json.error || `助手返回错误（HTTP ${r.status}）`);
  return r.json;
}

// ---------------- 拉起 / 关闭后台助手 ----------------
async function ensureServer(opt) {
  if (await ping()) return { started: false };
  if (!fs.existsSync(SERVER_JS)) fail('找不到 server/server.js，插件文件不完整：' + SERVER_JS);
  const env = Object.assign({}, process.env);
  if (opt.out) env.QISHUI_OUTDIR = path.resolve(opt.out);
  const child = spawn(process.execPath, [SERVER_JS], {
    cwd: path.join(__dirname, '..', 'server'),
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env,
  });
  child.unref();
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    await sleep(400);
    if (await ping()) return { started: true };
  }
  fail('后台助手服务启动失败（25 秒内未就绪）。请查看日志：' + path.join(process.env.APPDATA || '', 'qishui-downloader', 'server.log'));
}

async function stopServer() {
  try { await req('POST', '/api/quit', undefined, 4000); } catch (e) {}
}

// ---------------- 输出工具 ----------------
function fmtBytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(2) + ' MB';
}
function fmtDur(sec) {
  sec = Math.round(sec || 0);
  return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
}
function safeJson(o) { return JSON.stringify(o, null, 2); }
const isTTY = !!process.stdout.isTTY;
let lastLineLen = 0;
function progressLine(text) {
  if (!isTTY) return;
  const pad = lastLineLen > text.length ? ' '.repeat(lastLineLen - text.length) : '';
  process.stdout.write('\r' + text + pad);
  lastLineLen = text.length;
}
function endProgressLine() {
  if (isTTY && lastLineLen) { process.stdout.write('\n'); lastLineLen = 0; }
}

// ---------------- 子命令 ----------------
async function cmdStatus(opt) {
  const s = await api('/api/status');
  if (opt.json) { console.log(safeJson(s)); return 0; }
  console.log(`助手服务   v${s.version}  http://127.0.0.1:${s.port}`);
  console.log(`设备身份   ${s.device.ready ? '就绪' : '未就绪'}  did=${s.device.did}  iid=${s.device.iid}`);
  console.log(`会员登录态 ${s.session.synced ? '已同步' : '未同步（只能下 29s 试听片段）'}  cookie=${s.session.count} 个  sessionid=${s.session.sessionid || '-'}${s.session.updatedAt ? '  更新于 ' + new Date(s.session.updatedAt).toLocaleString('zh-CN', { hour12: false }) : ''}`);
  console.log(`输出目录   ${s.outDir}`);
  console.log(`队列       运行中=${s.queue.running} 等待=${s.queue.pending} 下载中=${s.queue.active}`);
  return 0;
}

async function cmdSync(opt) {
  try {
    const r = await api('/api/session/sync', 'POST', {}, 40000);
    if (opt.json) { console.log(safeJson(r)); return 0; }
    console.log(`已同步客户端登录态：${r.session.count} 个 cookie，sessionid=${r.session.sessionid}`);
    console.log('会员权益已生效，可以开始下载。');
    return 0;
  } catch (e) {
    if (opt.json) { console.log(safeJson({ ok: false, error: e.message })); return 1; }
    console.error('同步失败: ' + e.message);
    console.error('提示：同步前需要「彻底退出」汽水音乐客户端（包括托盘图标右键退出），再重试。');
    return 1;
  }
}

async function cmdDownload(opt) {
  const input = opt.input;
  if (!input) fail('请提供汽水音乐分享链接、分享文案或 track_id（-h 查看帮助）');

  // 0) 会员登录态：没同步过就先自动从客户端同步一次（需客户端已完全退出）
  try {
    const st = await api('/api/status');
    if (!st.session || !st.session.synced) {
      if (!opt.json) console.log('尚未同步会员登录态，正在尝试从汽水音乐客户端自动同步…');
      try {
        const r = await api('/api/session/sync', 'POST', {}, 40000);
        if (!opt.json) console.log(`已自动同步登录态：${r.session.count} 个 cookie，会员权益生效。`);
      } catch (e) {
        if (!opt.json) {
          console.log('自动同步失败：' + e.message);
          console.log('提示：请「完全退出」汽水音乐客户端（托盘图标右键 → 退出）后，在桌面程序里点「同步登录态」重试。');
          console.log('先继续尝试下载：非会员曲目仍可下完整，会员曲目只能拿到约 29 秒试听片段。');
        }
      }
    }
  } catch (e) { /* status 失败不阻塞下载流程 */ }

  // 1) 解析 track_id
  const res = await api('/api/resolve', 'POST', { url: input });
  const trackId = res.trackId;
  if (!opt.json) console.log(`解析成功：track_id=${trackId}`);

  // 2) 预览曲目信息
  let pv = null;
  try { pv = await api('/api/track/preview', 'POST', { trackId }); }
  catch (e) { if (!opt.json) console.log('曲目信息获取失败（继续尝试下载）: ' + e.message); }
  if (pv && !opt.json) {
    console.log(`曲目：${pv.name} - ${pv.artist}${pv.album ? '  （专辑《' + pv.album + '》）' : ''}${pv.duration ? '  ' + fmtDur(pv.duration) : ''}${pv.vipOnly ? '  [会员曲目]' : ''}`);
  }

  // 3) 入队
  const d = await api('/api/download', 'POST', { trackId, quality: opt.quality });
  const taskId = d.task.id;

  // 4) 轮询队列直到本任务结束
  const t0 = Date.now();
  let lastStage = '';
  let lastProgress = -1;
  let final = null;
  while (Date.now() - t0 < 10 * 60 * 1000) {
    await sleep(700);
    const q = await api('/api/queue');
    const t = (q.items || []).find(x => x.id === taskId);
    if (!t) continue;
    if (t.status === 'pending') {
      if (!opt.json) progressLine(`排队中…（等待前面的任务）`);
      continue;
    }
    if (t.status === 'downloading') {
      if (!opt.json) {
        const label = `${t.name || trackId} - ${t.artist || ''}`.trim();
        const qtag = t.quality ? ` | ${QLABEL[t.quality] || t.quality}` : '';
        const pct = t.progress ? ` | ${t.progress}%` : '';
        const line = `下载中：${label}${qtag} | ${t.stage || '处理中'}${pct}`;
        if (line !== lastStage || t.progress !== lastProgress) {
          progressLine(line);
          lastStage = line; lastProgress = t.progress;
        }
      }
      continue;
    }
    final = t;
    break;
  }
  endProgressLine();

  if (!final) {
    if (opt.json) { console.log(safeJson({ ok: false, error: '等待超时（10 分钟）', trackId })); return 1; }
    console.error('等待下载超时（10 分钟）。可稍后用「--status」或打开下载目录查看结果。');
    return 1;
  }

  if (final.status === 'error') {
    if (opt.json) { console.log(safeJson({ ok: false, error: final.err || '下载失败', trackId, task: final })); return 1; }
    console.error('下载失败: ' + (final.err || '未知错误'));
    return 1;
  }

  const result = {
    ok: true, trackId, name: final.name, artist: final.artist, album: final.album,
    quality: final.quality, preview: final.preview, duration: final.duration,
    size: final.size, file: final.file,
  };
  if (opt.json) { console.log(safeJson(result)); return final.preview && !opt.json ? 2 : 0; }

  console.log(`完成：${final.name} - ${final.artist}`);
  console.log(`  专辑：${final.album || '-'}    时长：${fmtDur(final.duration)}`);
  console.log(`  音质：${QLABEL[final.quality] || final.quality}（${final.quality}）`);
  console.log(`  大小：${fmtBytes(final.size)}（${final.size} 字节）`);
  console.log(`  文件：${final.file}`);
  if (final.preview) {
    console.log('  ⚠ 只下到了试听片段：当前登录态未生效或该曲需要会员。');
    console.log('    处理：1) 彻底退出汽水客户端  2) 在桌面程序里点「同步登录态」  3) 重新下载。');
    return 2;
  }
  return 0;
}

// ---------------- 入口 ----------------
(async () => {
  const opt = parseArgs(process.argv.slice(2));
  if (opt.help) { console.log(HELP); return 0; }

  const srv = await ensureServer(opt);
  let code = 0;
  try {
    if (opt.status) code = await cmdStatus(opt);
    else if (opt.sync && !opt.input) code = await cmdSync(opt);
    else if (opt.input) {
      if (opt.sync) await cmdSync(opt);
      code = await cmdDownload(opt);
    } else {
      console.log(HELP);
    }
  } catch (e) {
    if (opt.json) console.log(safeJson({ ok: false, error: e.message }));
    else console.error('错误: ' + e.message);
    code = 1;
  } finally {
    if (srv.started && !opt.keep) await stopServer();
  }
  process.exit(code);
})();
