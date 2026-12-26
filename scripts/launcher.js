#!/usr/bin/env node
/**
 * 汽水音乐下载助手 —— 交互式启动器（给 一键启动.bat / 一键下载.bat / 同步登录态.bat / 扩展模式.bat 共用）
 * 所有中文提示都从这里输出，批处理只做 ASCII 壳，避免 cmd 代码页导致乱码。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const readline = require('readline');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.QISHUI_PORT || 18900);
const BASE = `http://127.0.0.1:${PORT}`;
const CLI = path.join(ROOT, 'qishui-cli.js');
const SERVER = path.join(ROOT, 'server', 'server.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));

function req(method, p, body, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: p, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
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
    r.setTimeout(timeout, () => r.destroy(new Error('timeout')));
    if (data) r.write(data);
    r.end();
  });
}

async function ping() {
  try {
    const r = await req('GET', '/api/ping', undefined, 1500);
    return !!(r.json && r.json.ok);
  } catch (e) { return false; }
}

async function ensureServer() {
  if (await ping()) return { started: false };
  if (!fs.existsSync(SERVER)) throw new Error('找不到 server/server.js，请确认压缩包已完整解压');
  // 用 cmd start /min 启动：独立的最小化控制台窗口，父进程退出后仍常驻，用户可随时关掉该窗口停止服务
  const runner = path.join(__dirname, 'run-server.bat');
  const child = spawn('cmd', ['/c', 'start', '""', '/min', runner], {
    cwd: ROOT,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: true,
    env: process.env,
  });
  child.unref();
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    await sleep(400);
    if (await ping()) return { started: true };
  }
  throw new Error('助手服务启动超时（25 秒）。可以双击「启动助手.bat」查看详细报错');
}

function openUrl(url) {
  if (process.env.QISHUI_NO_BROWSER) return;
  try {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch (e) {
    try { spawn('explorer.exe', [url], { detached: true, stdio: 'ignore' }).unref(); } catch (x) {}
  }
}

function ask(rl, q) {
  return new Promise(res => rl.question(q, res));
}

function runCli(args, opts) {
  const r = spawnSync(process.execPath, [CLI, ...args], Object.assign({ cwd: ROOT, stdio: 'inherit' }, opts || {}));
  return r.status === null ? 1 : r.status;
}

function banner(title, sub) {
  console.log('');
  console.log('============================================================');
  console.log('  ' + title);
  if (sub) console.log('  ' + sub);
  console.log('============================================================');
  console.log('');
}

// ---------------- 子命令：start ----------------
async function cmdStart() {
  banner('汽水音乐下载助手 · 一键启动');
  console.log('正在检查 / 启动本地助手服务...');
  const r = await ensureServer();
  if (r.started) console.log('  助手服务已在后台启动（无需时双击「停止助手.bat」可关闭）。');
  else console.log('  助手服务已在运行，直接复用。');

  let st = null;
  try { st = (await req('GET', '/api/status', undefined, 8000)).json; } catch (e) {}
  if (st && st.ok) {
    if (st.session && st.session.synced) {
      console.log(`  会员登录态：已同步（${st.session.count} 个 cookie）`);
    } else {
      console.log('');
      console.log('  [首次使用] 还没有同步会员登录态：');
      console.log('    1) 右键任务栏右下角托盘里的汽水图标 → 退出（必须完全退出客户端）');
      console.log('    2) 双击「同步登录态.bat」，或在接下来打开的页面点「同步客户端登录态」');
      console.log('    （不登录也能下免费歌曲；VIP 曲目只会下到约 29 秒试听片段）');
    }
    console.log('');
    console.log(' 下载的文件保存在： ' + st.outDir);
  }

  console.log('');
  console.log('正在打开网页版下载界面： ' + BASE + '/');
  console.log('如果浏览器没有自动打开，请手动访问上面的地址。');
  console.log('');
  openUrl(BASE + '/');
  await sleep(600);
}

// ---------------- 子命令：download ----------------
async function cmdDownload() {
  banner('汽水音乐下载助手 · 一键下载（不需要浏览器）', '粘贴分享链接 → 回车，自动按最高可用音质下载');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (true) {
      const link = (await ask(rl, '\n粘贴分享链接 / 分享文案 / track_id（直接回车退出）: ')).trim();
      if (!link) break;
      const code = runCli([link]);
      console.log('');
      if (code === 2) {
        console.log('[提示] 只下载到试听片段：会员登录态未生效，或这首歌需要会员。');
        console.log('       处理：彻底退出汽水音乐客户端 → 双击「同步登录态.bat」→ 重新下载。');
      } else if (code !== 0) {
        console.log('[提示] 本次下载失败，请查看上面的错误信息后重试。');
      }
      console.log('---------- 可继续粘贴下一首；直接回车退出 ----------');
    }
  } finally { rl.close(); }
}

// ---------------- 子命令：sync ----------------
async function cmdSync() {
  banner('同步汽水音乐会员登录态', '从本机客户端读取，只保存在本机，不上传任何数据');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (true) {
      const r = spawnSync('tasklist', ['/FI', 'IMAGENAME eq SodaMusic.exe'], { encoding: 'utf8' });
      const out = String((r && r.stdout) || '');
      if (!/SodaMusic\.exe/i.test(out)) break;
      console.log('');
      console.log('[需要操作] 检测到汽水音乐客户端正在运行。');
      console.log('  请右键任务栏右下角托盘里的汽水图标 → 退出');
      console.log('  （注意：点窗口右上角 × 只是最小化，必须从托盘彻底退出）');
      await ask(rl, '  完全退出后按回车键继续...');
    }
    console.log('');
    console.log('正在从客户端读取会员登录态...');
    const code = runCli(['--sync']);
    console.log('');
    if (code === 0) {
      console.log('同步成功！现在可以下载完整歌曲和无损音质了。');
    } else {
      console.log('同步失败，请确认：');
      console.log('  1) 已安装并登录汽水音乐 PC 客户端');
      console.log('  2) 客户端已彻底退出（任务管理器里没有 SodaMusic.exe）');
      console.log('  3) 之后重新双击「同步登录态.bat」');
    }
    await ask(rl, '\n按回车键退出...');
  } finally { rl.close(); }
}

// ---------------- 子命令：extension ----------------
function findBrowser() {
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const cands = [
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ];
  return cands.find(p => { try { return fs.existsSync(p); } catch (e) { return false; } }) || '';
}

async function cmdExtension() {
  banner('汽水音乐下载助手 · 扩展模式', '使用独立浏览器配置自动加载扩展，不影响日常浏览器，也不用开发者模式');
  await ensureServer();

  const browser = findBrowser();
  if (!browser) {
    console.error('没找到 Edge 或 Chrome 浏览器。');
    console.error('可以改用「一键启动.bat」的网页版界面，或参考 README 手动加载扩展。');
    process.exitCode = 1;
    return;
  }
  const profile = path.join(process.env.LOCALAPPDATA || path.join(ROOT, '.profile'), 'qishui-downloader', 'browser-profile');
  fs.mkdirSync(profile, { recursive: true });
  const ext = path.join(ROOT, 'extension');
  console.log('正在启动独立浏览器窗口（首次启动稍慢）...');
  if (!process.env.QISHUI_NO_BROWSER) {
    spawn(browser, [
      `--user-data-dir=${profile}`,
      `--load-extension=${ext}`,
      '--no-first-run',
      '--no-default-browser-check',
      BASE + '/',
    ], { detached: true, stdio: 'ignore' }).unref();
  }
  await sleep(600);
  console.log('');
  console.log('完成！弹出的浏览器窗口已自动加载扩展：');
  console.log('  · 页面里的下载面板：粘贴链接即可下载');
  console.log('  · 工具栏「汽水音乐下载助手」图标：打开弹窗');
  console.log('  · 打开任意汽水音乐分享页：右上角出现「下载这首歌」浮窗');
  console.log('');
  console.log('关闭这个浏览器窗口只是关界面；后台助手服务可用「停止助手.bat」停止。');
}

// ---------------- 子命令：stop / status ----------------
async function cmdStop() {
  try {
    await req('POST', '/api/quit', undefined, 4000);
    console.log('已停止本地助手服务。');
  } catch (e) {
    console.log('助手服务当前未运行。');
  }
}

const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

(async () => {
  const cmd = process.argv[2] || '';
  if (process.stdout.isTTY) sleepSync(150); // 等批处理 chcp 65001 生效
  if (cmd === 'start') await cmdStart();
  else if (cmd === 'download') await cmdDownload();
  else if (cmd === 'sync') await cmdSync();
  else if (cmd === 'extension') await cmdExtension();
  else if (cmd === 'stop') await cmdStop();
  else {
    console.log('用法: node scripts/launcher.js <start|download|sync|extension|stop>');
    process.exitCode = 1;
  }
})().catch(e => {
  console.error('错误: ' + (e && e.message || e));
  process.exitCode = 1;
});
