// 汽水音乐下载助手 —— 弹窗逻辑
'use strict';

const API = ((location.protocol === 'http:' || location.protocol === 'https:') && location.hostname === '127.0.0.1')
  ? location.origin
  : 'http://127.0.0.1:18900';
const LABEL = { lossless: '无损 FLAC', hi_res: 'Hi-Res', spatial: '空间音频', highest: '极高', higher: '较高', medium: '标准', auto: '自动' };

const $ = id => document.getElementById(id);
const state = { connected: false, status: null, queue: [], previewKey: '', busySync: false, busyGo: false, ticking: false, statusAt: 0 };

async function api(path, method, body) {
  const opt = { method: method || 'GET', headers: {} };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let resp;
  try { resp = await fetch(API + path, opt); }
  catch (e) { throw new Error('未连接到本地助手服务（127.0.0.1:18900），请先双击运行「一键启动.bat」'); }
  let data = null;
  try { data = await resp.json(); } catch (e) {}
  if (!resp.ok || !data || data.ok === false) throw new Error((data && data.error) || ('HTTP ' + resp.status));
  return data;
}

function fmtSize(n) {
  if (!n) return '';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return Math.round(n / 1024) + ' KB';
  return n + ' B';
}

function setMsg(text, kind) {
  const el = $('msg');
  if (!text) { el.className = 'msg hidden'; el.textContent = ''; return; }
  el.className = 'msg ' + (kind || 'info');
  el.textContent = text;
}

function hidePreview() {
  $('preview').classList.add('hidden');
  state.previewKey = '';
}

function showPreview(t) {
  $('pvCover').src = t.cover || 'icons/icon48.png';
  $('pvName').textContent = t.name || '';
  $('pvArtist').textContent = t.artist || '';
  const parts = [];
  if (t.album) parts.push('专辑：' + t.album);
  if (t.duration) parts.push(Math.floor(t.duration / 60) + ':' + String(t.duration % 60).padStart(2, '0'));
  $('pvSub').textContent = parts.join(' · ');
  if (t.vipOnly) {
    const s = document.createElement('span');
    s.className = 'vip';
    s.textContent = '  · 会员曲目';
    $('pvSub').appendChild(s);
  }
  $('preview').classList.remove('hidden');
}

function applyStatus(st) {
  state.connected = true;
  state.status = st;
  $('svcDot').className = 'dot dot-on';
  $('svcText').textContent = '助手服务已连接 · 127.0.0.1:' + st.port;
  $('ver').textContent = 'v' + st.version;
  $('offline').classList.add('hidden');
  $('outDir').textContent = st.outDir || '';
  $('outDir').title = st.outDir || '';
  $('btnSync').disabled = false;
  $('btnGo').disabled = state.busyGo;

  const s = st.session || {};
  const pill = $('sessPill'), hint = $('sessHint');
  if (s.synced) {
    pill.className = 'pill pill-green';
    pill.textContent = '已同步 · 会员权益生效';
    hint.className = 'hint ok';
    hint.textContent = 'sessionid ' + (s.sessionid || '') + ' · ' + (s.count || 0) + ' 个 cookie。VIP 曲目可获取完整时长与无损档位。';
    $('btnSync').textContent = '重新同步登录态';
    $('btnClear').classList.remove('hidden');
  } else {
    pill.className = 'pill pill-orange';
    pill.textContent = '未同步';
    hint.className = 'hint warn';
    hint.textContent = '未同步时 VIP 曲目只能下到约 29 秒试听片段。请先完全退出汽水音乐客户端（右键托盘图标 → 退出），再点下方按钮。';
    $('btnSync').textContent = '同步客户端登录态';
    $('btnClear').classList.add('hidden');
  }
}

function applyOffline(err) {
  state.connected = false;
  $('svcDot').className = 'dot dot-off';
  $('svcText').textContent = '助手服务未启动';
  $('offline').classList.remove('hidden');
  $('btnSync').disabled = true;
  $('btnGo').disabled = true;
  if (err) $('offline').querySelector('.banner-text').textContent = '双击项目目录下的「一键启动.bat」，保持助手服务运行后点「重试连接」。';
}

async function refreshStatus() {
  try {
    const st = await api('/api/status');
    applyStatus(st);
    state.statusAt = Date.now();
    return true;
  } catch (e) {
    applyOffline(e.message);
    return false;
  }
}

function renderQueue(items) {
  const box = $('queue');
  if (!items || !items.length) {
    box.innerHTML = '<div class="empty">暂无下载任务</div>';
    return;
  }
  box.innerHTML = '';
  items.forEach(t => {
    const item = document.createElement('div');
    item.className = 'q-item';

    const img = document.createElement('img');
    img.className = 'q-cover';
    img.src = t.cover || 'icons/icon48.png';
    img.onerror = () => { img.src = 'icons/icon48.png'; };
    item.appendChild(img);

    const main = document.createElement('div');
    main.className = 'q-main';

    const title = document.createElement('div');
    title.className = 'q-title';
    title.textContent = t.name || ('曲目 ' + t.trackId);
    if (t.preview && t.status === 'done') {
      const tag = document.createElement('span');
      tag.className = 'tag tag-warn';
      tag.textContent = '试听片段';
      title.appendChild(tag);
    }
    main.appendChild(title);

    const sub = document.createElement('div');
    sub.className = 'q-sub';
    const subParts = [];
    if (t.artist) subParts.push(t.artist);
    if (t.status === 'done' && t.quality) subParts.push(LABEL[t.quality] || t.quality);
    sub.textContent = subParts.join(' · ') || ('track_id ' + t.trackId);
    main.appendChild(sub);

    const statusEl = document.createElement('div');
    statusEl.className = 'q-status ' + t.status;
    if (t.status === 'done') statusEl.textContent = '已完成 · ' + fmtSize(t.size) + (t.preview ? ' · 需同步会员登录态才能下完整版' : '');
    else if (t.status === 'error') statusEl.textContent = '失败：' + (t.err || '未知错误');
    else if (t.status === 'downloading') statusEl.textContent = (t.stage || '下载中') + (t.name ? ' · ' + t.name : '') + '…';
    else statusEl.textContent = '排队中…';
    main.appendChild(statusEl);
    item.appendChild(main);

    if (t.status === 'done' && t.file) {
      const open = document.createElement('button');
      open.className = 'q-open';
      open.textContent = '打开';
      open.addEventListener('click', () => api('/api/open', 'POST', { file: t.file }).catch(() => {}));
      item.appendChild(open);
    }
    box.appendChild(item);
  });
}

async function refreshQueue() {
  try {
    const q = await api('/api/queue');
    state.queue = q.items || [];
    renderQueue(state.queue);
  } catch (e) { /* 离线时 status 已提示 */ }
}

async function tick() {
  if (state.ticking) return;
  state.ticking = true;
  try {
    const ok = await refreshStatus();
    if (ok) await refreshQueue();
  } finally { state.ticking = false; }
}

// 输入预览（自动解析链接）
let previewTimer = null, previewSeq = 0;
function onInput() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(lookupPreview, 420);
}

async function lookupPreview() {
  const val = $('input').value.trim();
  const seq = ++previewSeq;
  if (val.length < 5) { hidePreview(); return; }
  if (state.previewKey && val.indexOf(state.previewKey) >= 0) return;
  try {
    const t = await api('/api/track/preview', 'POST', { url: val });
    if (seq !== previewSeq) return;
    showPreview(t);
    state.previewKey = t.name ? String(t.trackId) : '';
  } catch (e) {
    if (seq !== previewSeq) return;
    hidePreview();
  }
}

async function onGo() {
  const val = $('input').value.trim();
  if (!val) { setMsg('请先粘贴汽水音乐分享链接、分享文案或 track_id', 'warn'); return; }
  if (state.busyGo) return;
  state.busyGo = true;
  $('btnGo').disabled = true;
  $('btnGo').textContent = '加入队列中…';
  setMsg('', '');
  try {
    const r = await api('/api/download', 'POST', { url: val, quality: $('quality').value });
    setMsg('已加入下载队列' + (r.task && r.task.name ? '：' + r.task.name : '') + '，可在下方查看进度。', 'ok');
    await refreshQueue();
  } catch (e) {
    setMsg(e.message || String(e), 'error');
  } finally {
    state.busyGo = false;
    $('btnGo').disabled = !state.connected;
    $('btnGo').textContent = '下载这首歌';
  }
}

async function onSync() {
  if (state.busySync) return;
  state.busySync = true;
  const btn = $('btnSync');
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = '正在读取客户端 Cookies…';
  setMsg('', '');
  try {
    const r = await api('/api/session/sync', 'POST', {});
    setMsg('已同步客户端登录态：' + r.session.count + ' 个 cookie，sessionid ' + r.session.sessionid + '。现在可以下载 VIP 完整版了。', 'ok');
    await refreshStatus();
  } catch (e) {
    setMsg('同步失败：' + (e.message || e), 'error');
  } finally {
    state.busySync = false;
    btn.disabled = !state.connected;
    btn.textContent = old;
  }
}

async function onClear() {
  try {
    await api('/api/session/clear', 'POST', {});
    setMsg('已清除本地保存的登录态。', 'info');
    await refreshStatus();
  } catch (e) { setMsg('清除失败：' + e.message, 'error'); }
}

function init() {
  $('btnGo').addEventListener('click', onGo);
  $('btnSync').addEventListener('click', onSync);
  $('btnClear').addEventListener('click', onClear);
  $('btnRetry').addEventListener('click', () => { refreshStatus().then(ok => { if (ok) refreshQueue(); }); });
  $('btnOpenDir').addEventListener('click', () => api('/api/open', 'POST', {}).catch(e => setMsg(e.message, 'error')));
  $('input').addEventListener('input', onInput);
  $('input').addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') onGo(); });

  try {
    const q = localStorage.getItem('qsdl_quality');
    if (q) $('quality').value = q;
  } catch (e) {}
  $('quality').addEventListener('change', () => { try { localStorage.setItem('qsdl_quality', $('quality').value); } catch (e) {} });

  tick();
  setInterval(tick, 1500);
}

document.addEventListener('DOMContentLoaded', init);
