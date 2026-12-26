#!/usr/bin/env node
/**
 * 汽水音乐下载助手 —— 本地助手服务（供网页面板 / 命令行调用）
 * ------------------------------------------------------------------
 * 链路：网页面板 / 命令行 → 本服务(127.0.0.1:18900) → 签名器(bdms.node) → track_v2
 *       → 选档 → spade 密钥(device.node) → 下载加密流 → CENC 解密 + 标签内嵌 → 落盘
 *
 * 会员登录态：从本机汽水音乐客户端的 Cookies 库提取（DPAPI + AES-GCM）。
 *             提取前需要完全退出汽水音乐客户端（它独占锁定 Cookies 文件）。
 * 所有处理均在本机完成，不上传任何数据。
 */
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn } = require('child_process');

const VERSION = '1.3.1';
try { process.title = '汽水音乐下载助手 - 助手服务（关闭此窗口即停止）'; } catch (e) {}
const PORT = Number(process.env.QISHUI_PORT || 18900);
const APP_ID = '386088';
const APP_VERSION = '3.8.0';
const CHANNEL = 'official';
const UA = 'LunaPC/3.8.0(467160162)';
const API = 'https://api.qishui.com';
const ORDER = ['lossless', 'hi_res', 'spatial', 'highest', 'higher', 'medium'];
const QUALITY_LABEL = {
  lossless: '无损 FLAC', hi_res: 'Hi-Res', spatial: '空间音频',
  highest: '极高', higher: '较高', medium: '标准', auto: '自动',
};

// ---------------- 目录 ----------------
const CONFIG_DIR = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'qishui-downloader');
const OUTDIR = process.env.QISHUI_OUTDIR || path.join(os.homedir(), 'Music', '汽水音乐下载');
const LOG_FILE = path.join(CONFIG_DIR, 'server.log');
fs.mkdirSync(CONFIG_DIR, { recursive: true });
fs.mkdirSync(OUTDIR, { recursive: true });

function log(...args) {
  const line = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${args.join(' ')}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch (e) {}
}

// ---------------- 原生模块定位与加载 ----------------
// 签名 / 解密用的 bdms.node、device.node、metasecml.dll 不随项目分发：
// 启动时从本机已安装的汽水音乐客户端目录读取，复制到 %APPDATA%\qishui-downloader\native 后加载。
const NATIVE_FILES = ['bdms.node', 'device.node', 'metasecml.dll'];
const NATIVE_CACHE = path.join(CONFIG_DIR, 'native');

function nativeDirOk(dir) {
  if (!dir) return false;
  try {
    return NATIVE_FILES.every(f => fs.statSync(path.join(dir, f)).size > 0);
  } catch (e) { return false; }
}

function copyNative(src, dst) {
  try {
    fs.mkdirSync(dst, { recursive: true });
    for (const f of NATIVE_FILES) fs.copyFileSync(path.join(src, f), path.join(dst, f));
    return nativeDirOk(dst);
  } catch (e) { return false; }
}

// 客户端安装目录候选：用户指定 → 常见安装目录 → 各盘根目录下名字带 soda 的目录
function clientRoots() {
  const seen = new Set();
  const out = [];
  const add = d => {
    if (!d) return;
    const k = d.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(d);
  };
  add(process.env.QISHUI_CLIENT_DIR);
  const local = process.env.LOCALAPPDATA || '';
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  for (const base of [local && path.join(local, 'Programs'), local, pf, pf86]) {
    if (base) add(path.join(base, 'Soda Music'));
  }
  for (const drive of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    const root = drive + ':\\';
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { continue; }
    add(path.join(root, 'Soda Music'));
    for (const de of entries) {
      if (de.isDirectory() && /soda/i.test(de.name)) add(path.join(root, de.name));
    }
  }
  return out;
}

// 从一个安装根目录推导出可能存放原生模块的目录（兼容各版本客户端布局）
function candidateDirs(root) {
  const out = [];
  const push = p => { if (p) out.push(p); };
  push(path.join(root, 'resources', 'app.asar.unpacked'));
  push(path.join(root, 'app.asar.unpacked'));
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch (e) {}
  for (const name of entries) {
    push(path.join(root, name, 'resources', 'app.asar.unpacked'));
    push(path.join(root, name, 'app.asar.unpacked'));
  }
  // 新版客户端：<安装根>/Packages/<版本>/app.asar.unpacked
  try {
    const pdir = path.join(root, 'Packages');
    const vers = fs.readdirSync(pdir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort().reverse();
    for (const v of vers) {
      push(path.join(pdir, v, 'app.asar.unpacked'));
      push(path.join(pdir, v, 'resources', 'app.asar.unpacked'));
    }
  } catch (e) {}
  return out;
}

function resolveNativeDir() {
  // 1) 开发目录里自带的 native/（发布包不含）
  const bundled = path.join(__dirname, 'native');
  if (nativeDirOk(bundled)) return bundled;

  // 2) 环境变量指定
  if (process.env.QISHUI_NATIVE && nativeDirOk(process.env.QISHUI_NATIVE)) return process.env.QISHUI_NATIVE;

  // 3) 运行时从本机汽水音乐客户端读取，缓存到应用自己的目录再加载
  for (const root of clientRoots()) {
    for (const dir of candidateDirs(root)) {
      if (!nativeDirOk(dir)) continue;
      if (copyNative(dir, NATIVE_CACHE)) return NATIVE_CACHE;
      return dir;
    }
  }

  // 4) 客户端文件被清理时，退回上次缓存
  if (nativeDirOk(NATIVE_CACHE)) return NATIVE_CACHE;
  return null;
}

const NATIVE = resolveNativeDir();
if (!NATIVE) {
  console.error('未找到汽水音乐客户端组件（bdms.node / device.node / metasecml.dll）。请先安装并登录汽水音乐 PC 客户端后重试。');
  process.exit(1);
}
try { process.chdir(NATIVE); } catch (e) {}
function loadNative(p) { const m = { exports: {} }; process.dlopen(m, p); return m.exports; }

let bdms, DEVN, CORE;
try {
  bdms = loadNative(path.join(NATIVE, 'bdms.node'));
  DEVN = loadNative(path.join(NATIVE, 'device.node'));
  CORE = require('./luna_core.js');
} catch (e) {
  console.error('加载原生模块失败：' + e.message);
  process.exit(1);
}
log(`原生模块目录: ${NATIVE}`);

// ---------------- 状态 ----------------
let DEV = { did: '', iid: '', cdid: '', serial: '' };
let COOKIE = '';
let COOKIE_META = { updatedAt: 0, count: 0, sessionid: '' };
let bdmsInited = false;

const deviceFile = path.join(CONFIG_DIR, 'device.json');
const cookieFile = path.join(CONFIG_DIR, 'cookie.txt');
const cookieMetaFile = path.join(CONFIG_DIR, 'cookie_meta.json');

function saveJson(file, obj) {
  try { fs.writeFileSync(file, JSON.stringify(obj, null, 1), 'utf8'); } catch (e) { log('写文件失败 ' + file + ': ' + e.message); }
}
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; } }

function mask(s, head = 6, tail = 4) {
  s = String(s || '');
  if (s.length <= head + tail) return s ? s.slice(0, 2) + '***' : '';
  return s.slice(0, head) + '…' + s.slice(-tail);
}

// ---------------- 设备身份 ----------------
function postRaw(host, p, headers, body) {
  return new Promise((resolve, reject) => {
    const r = https.request({ hostname: host, path: p, method: 'POST', headers }, res => {
      const c = []; res.on('data', x => c.push(x));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString() }));
    });
    r.on('error', reject);
    r.setTimeout(20000, () => r.destroy(new Error('请求超时')));
    if (body) r.write(body);
    r.end();
  });
}

/** 复刻客户端 device.ts 的 registerDevice：gzip(payload) → applogDecorated → POST */
async function registerDevice() {
  const cdid = crypto.randomUUID();
  const serial = String(DEVN.getSerial() || '').replace(/\0+$/, '');
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
  const payload = {
    header: {
      device_id: '', install_id: '',
      os: 'Windows', device_platform: 'PC',
      sdk_version: '1.0', sdk_version_code: 1,
      aid: APP_ID, mc: '00:00:00:00:00:00', channel: CHANNEL,
      package: 'com.soda.music', language: 'zh-CN',
      app_version: APP_VERSION, os_version: os.version(),
      device_model: 'no detected', time_zone: tz, tz_name: tz, tz_offset: 0,
      resolution: 'no detected', app_region: 'cn', app_language: 'zh-CN',
      display_name: '汽水音乐',
      pc_uuid: cdid, pc_serial: serial,
    },
    gen_time: Date.now(),
    magic_tag: 'ss_app_log',
  };
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload)));
  const decorated = DEVN.applogDecorated(gz);
  const qs = Object.entries({ aid: APP_ID, channel: CHANNEL, os: os.type(), os_version: os.version(), device_platform: 'PC', app_version: APP_VERSION })
    .map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
  const r = await postRaw('api.qishui.com', '/service/2/desktop/device_register/?' + qs,
    { 'content-type': 'application/octet-stream', 'user-agent': UA }, decorated);
  let j; try { j = JSON.parse(r.text); } catch (e) { throw new Error('设备注册响应非 JSON: ' + r.text.slice(0, 120)); }
  if (!j.device_id_str) throw new Error('设备注册失败: ' + r.text.slice(0, 160));
  return { did: String(j.device_id_str), iid: String(j.install_id_str), cdid, serial, ts: Date.now() };
}

function initSigner() {
  if (!bdmsInited && DEV.did) {
    bdms.init({ deviceId: String(DEV.did) });
    bdmsInited = true;
  }
}

let readyPromise = null;
function ensureReady() {
  if (!readyPromise) readyPromise = (async () => {
    const saved = readJson(deviceFile);
    if (saved && saved.did && saved.iid) {
      DEV = saved;
    } else {
      log('首次运行：注册本机设备身份…');
      DEV = await registerDevice();
      saveJson(deviceFile, DEV);
      log(`设备身份已注册: did=${mask(DEV.did, 4, 4)}`);
    }
    initSigner();
    loadCookie();
  })();
  return readyPromise;
}

// ---------------- 登录态（会员） ----------------
function loadCookie() {
  try {
    COOKIE = fs.readFileSync(cookieFile, 'utf8').trim();
    COOKIE_META = readJson(cookieMetaFile) || { updatedAt: 0, count: 0, sessionid: '' };
  } catch (e) { COOKIE = ''; }
}
function saveCookie(cookieStr, extra) {
  COOKIE = (cookieStr || '').trim();
  if (!COOKIE) {
    try { fs.unlinkSync(cookieFile); } catch (e) {}
    COOKIE_META = { updatedAt: 0, count: 0, sessionid: '' };
    saveJson(cookieMetaFile, COOKIE_META);
    return;
  }
  fs.writeFileSync(cookieFile, COOKIE, 'utf8');
  const m = COOKIE.match(/(?:^|;\s*)sessionid=([^;]+)/);
  COOKIE_META = Object.assign({ updatedAt: Date.now(), count: COOKIE.split(';').filter(s => s.includes('=')).length, sessionid: m ? m[1] : '' }, extra || {});
  saveJson(cookieMetaFile, COOKIE_META);
}

function runPowerShell(cmd) {
  return new Promise((resolve, reject) => {
    const p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', cmd], { windowsHide: true });
    let o = '', e = '';
    p.stdout.on('data', d => o += d);
    p.stderr.on('data', d => e += d);
    p.on('error', reject);
    p.on('exit', code => code === 0 ? resolve(o.trim()) : reject(new Error(e.trim() || ('powershell exit ' + code))));
  });
}

/** 从本机汽水客户端 Cookies 库提取 .qishui.com 登录态（DPAPI + AES-GCM） */
async function syncSessionFromClient() {
  const appdata = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const ckPath = path.join(appdata, 'SodaMusic', 'Network', 'Cookies');
  const lsPath = path.join(appdata, 'SodaMusic', 'Local State');
  if (!fs.existsSync(ckPath)) throw new Error('没找到汽水音乐客户端数据目录（需先安装并登录汽水音乐 PC 客户端）');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qishui_ck_'));
  try {
    try { fs.copyFileSync(lsPath, path.join(tmp, 'LocalState.json')); }
    catch (e) { throw new Error('客户端 Local State 读取失败'); }
    try { fs.copyFileSync(ckPath, path.join(tmp, 'Cookies')); }
    catch (e) {
      const err = new Error('Cookies 库被占用：请完全退出汽水音乐客户端（右键任务栏托盘图标 → 退出，不是最小化），再点「同步登录态」');
      err.code = 'CLIENT_RUNNING';
      throw err;
    }

    const ls = JSON.parse(fs.readFileSync(path.join(tmp, 'LocalState.json'), 'utf8'));
    const ek = Buffer.from((ls.os_crypt && ls.os_crypt.encrypted_key) || '', 'base64').subarray(5);
    if (!ek.length) throw new Error('客户端 Local State 中没有 encrypted_key');
    const b64 = ek.toString('base64');
    const masterB64 = await runPowerShell(
      "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String('" + b64 + "'); " +
      "[Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))"
    );
    const master = Buffer.from(masterB64, 'base64');
    if (master.length !== 32) throw new Error('主密钥长度异常: ' + master.length);

    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(tmp, 'Cookies'), { readOnly: true });
    const rows = db.prepare('SELECT host_key, name, value, encrypted_value FROM cookies').all();
    db.close();

    function dec(enc) {
      if (!enc || !enc.length) return '';
      const buf = Buffer.from(enc);
      const tag = buf.toString('latin1', 0, 3);
      if (tag === 'v10' || tag === 'v20') {
        const nonce = buf.subarray(3, 15), ct = buf.subarray(15);
        const d = crypto.createDecipheriv('aes-256-gcm', master, nonce);
        d.setAuthTag(ct.subarray(ct.length - 16));
        let out = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
        if (tag === 'v20' && out.length > 32) out = out.subarray(32);
        return out.toString('utf8');
      }
      return buf.toString('utf8');
    }

    const ck = {};
    for (const r of rows) {
      if (r.host_key !== '.qishui.com') continue;
      try { const v = r.value || dec(r.encrypted_value); if (v) ck[r.name] = v; } catch (e) {}
    }
    if (!ck.sessionid) throw new Error('客户端 Cookies 里没有 sessionid（客户端里尚未登录？）');
    const cookieStr = Object.entries(ck).map(([k, v]) => k + '=' + v).join('; ');
    saveCookie(cookieStr);
    log(`已同步客户端登录态: ${Object.keys(ck).length} 个 cookie, sessionid=${mask(ck.sessionid, 6, 4)}`);
    return { count: Object.keys(ck).length, sessionid: mask(ck.sessionid, 6, 4) };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
}

// ---------------- 网络请求 ----------------
function httpReq(url, { method = 'GET', headers = {}, body = null, timeout = 30000, redirect = true } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? http : https;
    const r = lib.request({ hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method, headers }, res => {
      if (redirect && [301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        const nx = new URL(res.headers.location, url).toString();
        return httpReq(nx, { method: 'GET', headers: { 'user-agent': UA }, timeout, redirect }).then(resolve, reject);
      }
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    r.setTimeout(timeout, () => r.destroy(new Error('请求超时')));
    if (body) r.write(body);
    r.end();
  });
}

function signedHeaders(url, extra, body) {
  const h = { 'user-agent': UA, ...(extra || {}) };
  if (COOKIE) h['cookie'] = COOKIE;
  if (body) h['x-ss-stub'] = crypto.createHash('md5').update(body).digest('hex').toUpperCase();
  const lines = Object.entries(h).map(([k, v]) => k + '\r\n' + v).join('\r\n');
  const parts = String(bdms.generateHttpSignatureHeaders(url, lines)).split('\r\n').filter(t => t.trim());
  for (let i = 0; i < parts.length / 2; i++) h[parts[i * 2]] = parts[i * 2 + 1];
  return h;
}

function trackUrl() {
  const q = {
    aid: '386088', app_name: 'luna_pc', region: 'cn', geo_region: 'cn', os_region: 'cn', sim_region: '',
    device_id: DEV.did, cdid: '', iid: DEV.iid, version_name: '3.8.0', version_code: '30080000',
    channel: 'official', build_mode: 'master', network_carrier: '', ac: 'wifi',
    tz_name: 'Asia/Shanghai', resolution: '', device_platform: 'windows', device_type: 'Windows',
    os_version: 'Windows 11 Pro for Workstations', fp: DEV.did,
  };
  return API + '/luna/pc/track_v2?' + Object.entries(q).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
}

// ---------------- 曲目解析与下载 ----------------
async function trackV2(trackId) {
  await ensureReady();
  const body = JSON.stringify({ track_id: String(trackId), media_type: 'track', queue_type: 'daily_mix', scene_name: 'track_reco' });
  const url = trackUrl();
  const headers = signedHeaders(url, { 'content-type': 'application/json; charset=utf-8' }, body);
  const r = await httpReq(url, { method: 'POST', headers, body });
  let j; try { j = JSON.parse(r.buf.toString('utf8')); } catch (e) { throw new Error('track_v2 响应非 JSON (HTTP ' + r.status + ')'); }
  if (!j.track) {
    const msg = (j.status_info && (j.status_info.msg || j.status_info.message)) || (j.msg) || ('HTTP ' + r.status);
    throw new Error('曲目信息获取失败: ' + msg);
  }
  return j;
}

function coverOf(tr) {
  const rc = tr.album && tr.album.url_cover;
  if (rc && rc.urls && rc.urls.length && rc.uri) {
    return rc.urls[0] + rc.uri + '~' + (rc.template_prefix || 'tplv-b829550vbb') + '-crop-center:800:800.jpg';
  }
  return '';
}

/** 解析 track_v2 的播放流列表，统一成 { items:[{quality,url,spade}], duration(秒或0) } */
async function parseSources(j) {
  const tp = j.track_player || {};
  if (tp.video_model) {
    let vm; try { vm = JSON.parse(tp.video_model); } catch (e) { throw new Error('video_model 解析失败'); }
    const items = (vm.video_list || []).map(v => ({
      quality: v.video_meta && v.video_meta.quality,
      url: v.main_url,
      spade: v.encrypt_info && v.encrypt_info.spade_a,
      bitrate: v.video_meta && v.video_meta.bitrate,
      codec: v.video_meta && v.video_meta.codec_type,
    })).filter(x => x.url && x.spade);
    let dur = Number(vm.video_duration || 0);
    if (dur > 10000) dur = dur / 1000;
    return { items, duration: dur };
  }
  if (tp.url_player_info) {
    const r = await httpReq(tp.url_player_info, { headers: { 'user-agent': UA } });
    const gi = JSON.parse(r.buf.toString('utf8'));
    const data = (gi.Result || {}).Data || {};
    const items = (data.PlayInfoList || []).map(v => ({
      quality: v.Quality, url: v.MainPlayUrl, spade: v.PlayAuth, bitrate: v.Bitrate,
    })).filter(x => x.url && x.spade);
    return { items, duration: Number(data.Duration || 0) };
  }
  throw new Error('该曲目没有返回可用的播放流（可能无版权或地区受限）');
}

function pickSource(items, want) {
  if (want && want !== 'auto') {
    const f = items.find(x => x.quality === want);
    if (f) return f;
  }
  if (want === 'auto' || !want) {
    for (const q of ORDER) { const f = items.find(x => x.quality === q); if (f) return f; }
  } else {
    // 指定档位不存在时按优先级回退
    for (const q of ORDER) { const f = items.find(x => x.quality === q); if (f) return f; }
  }
  return items[0];
}

function sanitizeName(s) {
  return String(s || 'unknown').replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/[. ]+$/g, '').slice(0, 120) || 'unknown';
}

const queue = { items: [], running: false };

function publicTask(t) {
  return {
    id: t.id, trackId: t.trackId, want: t.want, status: t.status, stage: t.stage || '',
    name: t.name || '', artist: t.artist || '', album: t.album || '', cover: t.cover || '',
    quality: t.quality || '', available: t.available || [], preview: !!t.preview,
    size: t.size || 0, file: t.file || '', duration: t.duration || 0,
    err: t.err || '', createdAt: t.createdAt, finishedAt: t.finishedAt || 0,
    progress: t.encSize ? Math.min(100, Math.round((t.gotBytes || 0) / t.encSize * 100)) : (t.status === 'done' ? 100 : 0),
  };
}

async function downloadOne(t) {
  const j = await trackV2(t.trackId);
  const tr = j.track;
  t.name = tr.name || '';
  t.artist = (tr.artists || []).map(a => a.name).join(' / ');
  t.album = (tr.album && tr.album.name) || '';
  t.cover = coverOf(tr);
  t.duration = tr.duration ? Math.round(tr.duration / 1000) : 0;

  t.stage = '获取播放流';
  const src = await parseSources(j);
  t.available = src.items.map(x => x.quality);
  const pick = pickSource(src.items, t.want);
  if (!pick) throw new Error('没有可用音质档位');
  t.quality = pick.quality;
  // 试听判定：返回流时长短于整曲 85% 即视为试听片段
  t.preview = !!(src.duration && tr.duration && src.duration * 1000 < tr.duration * 0.85);

  t.stage = '下载加密音频流';
  const enc = await httpReq(pick.url, { headers: { 'user-agent': UA }, timeout: 120000 });
  if (enc.status !== 200 || enc.buf.length < 1024) throw new Error('音频流下载失败 (HTTP ' + enc.status + ')');
  t.encSize = enc.buf.length;

  let coverBuf = null;
  if (t.cover) { try { const c = await httpReq(t.cover, { headers: { 'user-agent': UA }, timeout: 15000 }); if (c.status === 200) coverBuf = c.buf; } catch (e) {} }

  t.stage = '解密并写入标签';
  const key = String(DEVN.decodeSpade(pick.spade) || '').trim();
  if (!/^[0-9a-fA-F]{32}$/.test(key)) throw new Error('spade 密钥解码异常');
  const lyric = (j.lyric && j.lyric.content) || '';
  const out = CORE.decrypt(enc.buf, key, {
    title: tr.name, artist: (tr.artists || []).map(a => a.name).join(' / '),
    album: (tr.album && tr.album.name) || '', lyric, coverBuf,
  });

  if (t.preview) t.stage = '写入试听片段';
  const fname = sanitizeName(t.name + ' - ' + t.artist) + (t.preview ? ' (试听片段)' : '') + out.ext;
  let dst = path.join(OUTDIR, fname);
  try { if (fs.existsSync(dst)) fs.unlinkSync(dst); } catch (e) {}
  fs.writeFileSync(dst, out.data);
  t.file = dst;
  t.size = out.data.length;
  t.ext = out.ext;
  t.status = 'done';
  t.finishedAt = Date.now();
  t.gotBytes = t.encSize;
}

async function pump() {
  if (queue.running) return;
  queue.running = true;
  while (queue.items.some(t => t.status === 'pending')) {
    const t = queue.items.find(x => x.status === 'pending');
    t.status = 'downloading';
    log(`开始下载 ${t.trackId} (期望档位 ${t.want})`);
    try {
      await downloadOne(t);
      log(`完成 ${t.name} - ${t.artist} [${t.quality}${t.preview ? ', 试听片段' : ''}] ${t.size} B -> ${t.file}`);
    } catch (e) {
      t.status = 'error';
      t.err = e.message || String(e);
      t.finishedAt = Date.now();
      log(`失败 ${t.trackId}: ${t.err}`);
    }
    await new Promise(r => setTimeout(r, 800));
  }
  queue.running = false;
}

function enqueue(trackId, want) {
  const exist = queue.items.find(t => t.trackId === String(trackId) && (t.status === 'pending' || t.status === 'downloading'));
  if (exist) return exist;
  const t = {
    id: crypto.randomBytes(5).toString('hex'), trackId: String(trackId), want: want || 'auto',
    status: 'pending', stage: '排队中', createdAt: Date.now(),
  };
  queue.items.push(t);
  if (queue.items.length > 100) queue.items.splice(0, queue.items.length - 100);
  pump();
  return t;
}

/** 从分享文案/链接/ID 中提取 track_id；短链会跟随重定向 */
async function resolveTrackId(text) {
  const raw = String(text || '').trim();
  const direct = raw.match(/track_id=(\d{8,25})/) || raw.match(/\/song\/(\d{8,25})/) || raw.match(/(?:^|\D)(\d{15,20})(?:\D|$)/);
  if (direct) return direct[1];

  const urlMatch = raw.match(/https?:\/\/[^\s"'<>]+/);
  if (!urlMatch) throw new Error('没识别到分享链接或 track_id');
  let url = urlMatch[0];
  for (let i = 0; i < 8; i++) {
    let res;
    try { res = await httpReq(url, { method: 'GET', headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' }, redirect: false, timeout: 15000 }); }
    catch (e) { throw new Error('短链解析失败: ' + e.message); }
    const loc = res.headers && res.headers.location;
    let next = loc ? new URL(loc, url).toString() : '';
    const m = (url + ' ' + next).match(/track_id=(\d{8,25})/) || next.match(/\/song\/(\d{8,25})/);
    if (m) return m[1];
    if (res.buf) {
      const html = res.buf.toString('utf8');
      const h = html.match(/track_id["'=:\s\\%]+(\d{8,25})/) || html.match(/track_id%3D(\d{8,25})/i);
      if (h) return h[1];
    }
    if (!next || next === url) break;
    url = next;
  }
  throw new Error('链接里没有解析到 track_id');
}

// ---------------- HTTP 服务 ----------------
function corsHeaders(req) {
  const origin = req.headers.origin || '';
  const h = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
  if (/^(chrome|edge|moz)-extension:\/\//i.test(origin)) h['Access-Control-Allow-Origin'] = origin;
  else if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}

function sendJson(res, code, obj, req) {
  const body = JSON.stringify(obj);
  const h = Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' }, req ? corsHeaders(req) : {});
  res.writeHead(code, h);
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let len = 0;
    req.on('data', c => { len += c.length; if (len > 2 * 1024 * 1024) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

function openInExplorer(target) {
  return new Promise(resolve => {
    try {
      const args = fs.existsSync(target) && fs.statSync(target).isFile() ? ['/select,', target] : [target];
      const p = spawn('explorer.exe', args, { detached: true, stdio: 'ignore' });
      p.unref();
      resolve(true);
    } catch (e) { resolve(false); }
  });
}

// ---------------- 网页版界面（ui/ 目录下的静态页面） ----------------
const EXT_DIR = path.join(__dirname, '..', 'ui');
const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

function serveWebUi(res, req) {
  let html;
  try { html = fs.readFileSync(path.join(EXT_DIR, 'index.html'), 'utf8'); }
  catch (e) { return sendJson(res, 500, { ok: false, error: '找不到界面文件：' + e.message }, req); }
  // 套一层整页居中样式
  html = html.replace('</head>', '  <link rel="stylesheet" href="/web.css">\n</head>');
  const buf = Buffer.from(html, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
  });
  res.end(buf);
}

function serveStaticFile(res, req, rel) {
  const target = path.join(EXT_DIR, rel);
  if (!target.startsWith(EXT_DIR + path.sep)) { res.writeHead(403); return res.end('forbidden'); }
  let data;
  try { data = fs.readFileSync(target); }
  catch (e) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
  res.writeHead(200, {
    'Content-Type': STATIC_MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname;
  if (req.method === 'OPTIONS') { res.writeHead(204, corsHeaders(req)); return res.end(); }
  try {
    if (p === '/api/ping') {
      return sendJson(res, 200, { ok: true, name: 'qishui-downloader-helper', version: VERSION, ui: true }, req);
    }

    // 网页版界面：浏览器访问 http://127.0.0.1:18900/ 即可直接使用
    if (req.method === 'GET' && (p === '/' || p === '/ui' || p === '/index.html')) {
      return serveWebUi(res, req);
    }
    if (req.method === 'GET' && p === '/web.css') {
      return serveStaticFile(res, req, 'web.css');
    }
    if (req.method === 'GET' && (p === '/style.css' || p === '/app.js')) {
      return serveStaticFile(res, req, p.slice(1));
    }
    if (req.method === 'GET' && /^\/icons\/[a-z0-9_.-]+\.png$/i.test(p)) {
      return serveStaticFile(res, req, p.slice(1));
    }
    if (p === '/favicon.ico') {
      try { return serveStaticFile(res, req, 'icons/icon32.png'); } catch (e) {}
    }

    if (p === '/api/status') {
      await ensureReady();
      return sendJson(res, 200, {
        ok: true, version: VERSION, port: PORT,
        device: { did: mask(DEV.did, 4, 4), iid: mask(DEV.iid, 4, 4), ready: bdmsInited },
        session: { synced: !!COOKIE, count: COOKIE_META.count || 0, sessionid: mask(COOKIE_META.sessionid || '', 6, 4), updatedAt: COOKIE_META.updatedAt || 0 },
        outDir: OUTDIR, native: NATIVE,
        queue: { running: queue.running, pending: queue.items.filter(t => t.status === 'pending').length, active: queue.items.filter(t => t.status === 'downloading').length },
      }, req);
    }

    if (p === '/api/device/reset' && req.method === 'POST') {
      readyPromise = null;
      try { fs.unlinkSync(deviceFile); } catch (e) {}
      bdmsInited = false;
      await ensureReady();
      return sendJson(res, 200, { ok: true, device: { did: mask(DEV.did, 4, 4), iid: mask(DEV.iid, 4, 4) } }, req);
    }

    if (p === '/api/session/sync' && req.method === 'POST') {
      try {
        const r = await syncSessionFromClient();
        return sendJson(res, 200, { ok: true, session: { synced: true, count: r.count, sessionid: r.sessionid } }, req);
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message, code: e.code || '' }, req);
      }
    }

    if (p === '/api/session/clear' && req.method === 'POST') {
      saveCookie('');
      return sendJson(res, 200, { ok: true }, req);
    }

    if (p === '/api/session/paste' && req.method === 'POST') {
      const b = await readBody(req);
      const c = String(b.cookie || '').trim();
      if (!/sessionid=/.test(c)) return sendJson(res, 400, { ok: false, error: 'Cookie 里缺少 sessionid' }, req);
      saveCookie(c);
      return sendJson(res, 200, { ok: true, session: { synced: true, count: COOKIE_META.count, sessionid: mask(COOKIE_META.sessionid, 6, 4) } }, req);
    }

    if (p === '/api/resolve' && req.method === 'POST') {
      const b = await readBody(req);
      try {
        const trackId = await resolveTrackId(b.url || b.text || b.trackId || '');
        return sendJson(res, 200, { ok: true, trackId }, req);
      } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }, req); }
    }

    if (p === '/api/download' && req.method === 'POST') {
      const b = await readBody(req);
      let trackId;
      try { trackId = await resolveTrackId(b.url || b.trackId || ''); }
      catch (e) { return sendJson(res, 400, { ok: false, error: e.message }, req); }
      const want = ORDER.includes(b.quality) ? b.quality : 'auto';
      const t = enqueue(trackId, want);
      return sendJson(res, 200, { ok: true, task: publicTask(t) }, req);
    }

    if (p === '/api/queue') {
      return sendJson(res, 200, { ok: true, items: queue.items.slice().reverse().map(publicTask), running: queue.running }, req);
    }

    if (p === '/api/track/preview' && req.method === 'POST') {
      const b = await readBody(req);
      try {
        const trackId = await resolveTrackId(b.url || b.trackId || '');
        await ensureReady();
        const j = await trackV2(trackId);
        const tr = j.track;
        return sendJson(res, 200, {
          ok: true, trackId,
          name: tr.name, artist: (tr.artists || []).map(a => a.name).join(' / '),
          album: (tr.album && tr.album.name) || '', cover: coverOf(tr),
          duration: tr.duration ? Math.round(tr.duration / 1000) : 0,
          vipOnly: !!(tr.label_info && tr.label_info.only_vip_playable),
        }, req);
      } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }, req); }
    }

    if (p === '/api/open' && req.method === 'POST') {
      const b = await readBody(req);
      let target = OUTDIR;
      if (b.file) {
        const f = path.resolve(String(b.file));
        if (f.toLowerCase().startsWith(path.resolve(OUTDIR).toLowerCase())) target = f;
      }
      await openInExplorer(target);
      return sendJson(res, 200, { ok: true }, req);
    }

    if (p === '/api/quit' && req.method === 'POST') {
      sendJson(res, 200, { ok: true }, req);
      setTimeout(() => process.exit(0), 200);
      return;
    }

    return sendJson(res, 404, { ok: false, error: 'not found' }, req);
  } catch (e) {
    log('接口异常 ' + p + ': ' + (e && e.stack || e));
    try { return sendJson(res, 500, { ok: false, error: (e && e.message) || String(e) }, req); } catch (x) {}
  }
});

function portInUse(port) {
  return new Promise(resolve => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.setTimeout(800, () => { s.destroy(); resolve(false); });
  });
}

(async () => {
  try {
    await ensureReady();
    log(`输出目录: ${OUTDIR}`);
  } catch (e) {
    log('初始化设备身份失败（稍后请求时会重试）: ' + e.message);
    readyPromise = null;
  }
  if (await portInUse(PORT)) {
    log(`端口 ${PORT} 已被占用：可能助手已在运行，直接使用即可。`);
    process.exit(0);
  }
  server.listen(PORT, '127.0.0.1', () => {
    log(`汽水音乐下载助手 助手服务已启动: http://127.0.0.1:${PORT}  (v${VERSION})`);
  });
})();

process.on('uncaughtException', e => log('uncaughtException: ' + (e && e.stack || e)));
process.on('unhandledRejection', e => log('unhandledRejection: ' + (e && e.stack || e)));
