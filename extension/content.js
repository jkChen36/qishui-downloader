// 汽水音乐下载助手 —— 内容脚本：在汽水音乐分享页注入「下载这首歌」浮窗
(function () {
  'use strict';
  if (window.top !== window.self) return;

  const QUALITIES = [
    ['auto', '自动（优先无损）'],
    ['lossless', '无损 FLAC'],
    ['hi_res', 'Hi-Res'],
    ['highest', '极高 320k'],
    ['higher', '较高 128k'],
    ['medium', '标准'],
  ];
  const LABEL = { lossless: '无损 FLAC', hi_res: 'Hi-Res', spatial: '空间音频', highest: '极高', higher: '较高', medium: '标准', auto: '自动' };

  let lastHref = '';
  let currentTrackId = null;
  let busy = false;
  let pollTimer = null;

  function send(msg) {
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage(msg, resp => {
          if (chrome.runtime.lastError) return resolve({ ok: false, error: chrome.runtime.lastError.message });
          resolve(resp || { ok: false, error: '后台无响应' });
        });
      } catch (e) { resolve({ ok: false, error: e.message || String(e) }); }
    });
  }

  function extractTrackId() {
    const href = location.href;
    let m = href.match(/[?&]track_id=(\d{8,25})/) || href.match(/\/song\/(\d{8,25})/);
    if (m) return m[1];
    try {
      const scripts = document.querySelectorAll('script');
      for (const s of scripts) {
        const t = s.textContent || '';
        if (t.indexOf('track_id') === -1) continue;
        const mm = t.match(/"track_id"\s*:\s*"(\d{8,25})"/);
        if (mm) return mm[1];
      }
    } catch (e) {}
    return null;
  }

  function fmtSize(n) {
    if (!n) return '';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }

  function ensurePanel() {
    if (document.getElementById('qsdl-panel')) return;
    const panel = document.createElement('div');
    panel.id = 'qsdl-panel';
    panel.className = 'qsdl-collapsed';
    panel.innerHTML =
      '<div id="qsdl-toggle" class="qsdl-toggle" title="汽水音乐下载助手">' +
        '<span class="qsdl-logo"></span><span class="qsdl-toggle-text">下载这首歌</span>' +
      '</div>' +
      '<div id="qsdl-body" class="qsdl-body">' +
        '<div class="qsdl-head"><span class="qsdl-logo"></span><span class="qsdl-title">汽水音乐下载助手</span></div>' +
        '<div class="qsdl-row">' +
          '<select id="qsdl-quality" title="音质"></select>' +
          '<button id="qsdl-btn" type="button">下载这首歌</button>' +
        '</div>' +
        '<div id="qsdl-msg" class="qsdl-msg"></div>' +
        '<div class="qsdl-foot"><a id="qsdl-open" class="qsdl-open" style="display:none">打开所在文件夹</a></div>' +
      '</div>';

    const sel = panel.querySelector('#qsdl-quality');
    QUALITIES.forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); });
    try { const saved = localStorage.getItem('qsdl_quality'); if (saved) sel.value = saved; } catch (e) {}
    sel.addEventListener('change', () => { try { localStorage.setItem('qsdl_quality', sel.value); } catch (e) {} });

    (document.body || document.documentElement).appendChild(panel);
    panel.querySelector('#qsdl-toggle').addEventListener('click', () => panel.classList.remove('qsdl-collapsed'));
    panel.querySelector('#qsdl-btn').addEventListener('click', onDownload);
    panel.querySelector('#qsdl-open').addEventListener('click', () => send({ type: 'api', path: '/api/open', method: 'POST', body: {} }));
  }

  function setMsg(text, kind) {
    const el = document.querySelector('#qsdl-msg');
    if (!el) return;
    el.className = 'qsdl-msg' + (kind ? ' qsdl-' + kind : '');
    el.textContent = text || '';
    el.style.display = text ? 'block' : 'none';
  }

  function setBusy(b) {
    busy = b;
    const btn = document.querySelector('#qsdl-btn');
    if (btn) { btn.disabled = b; btn.textContent = b ? '处理中…' : '下载这首歌'; }
  }

  function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }

  async function pollTask(taskId) {
    stopPoll();
    const tick = async () => {
      const r = await send({ type: 'api', path: '/api/queue', method: 'GET' });
      if (!r.ok) { setMsg(r.error, 'error'); setBusy(false); return; }
      const t = (r.data.items || []).find(x => x.id === taskId);
      if (!t) { setBusy(false); return; }
      if (t.status === 'pending') { setMsg('排队中…', 'info'); return; }
      if (t.status === 'downloading') { setMsg((t.stage || '下载中') + '…' + (t.name ? ' ' + t.name : ''), 'info'); return; }
      stopPoll();
      setBusy(false);
      if (t.status === 'done') {
        const openEl = document.querySelector('#qsdl-open');
        if (openEl) openEl.style.display = 'inline';
        if (t.preview) {
          setMsg('只下到试听片段（' + fmtSize(t.size) + '）：' + t.name + ' - ' + t.artist + '。会员登录态未同步时 VIP 曲目仅返回 29 秒试听，请在扩展弹窗里点「同步客户端登录态」。', 'warn');
        } else {
          setMsg('已下载：' + t.name + ' - ' + t.artist + ' · ' + (LABEL[t.quality] || t.quality) + ' · ' + fmtSize(t.size), 'ok');
        }
      } else {
        setMsg('下载失败：' + (t.err || '未知错误'), 'error');
      }
    };
    tick();
    pollTimer = setInterval(tick, 1000);
  }

  async function onDownload() {
    if (busy || !currentTrackId) return;
    const sel = document.querySelector('#qsdl-quality');
    const quality = sel ? sel.value : 'auto';
    setBusy(true);
    const openEl = document.querySelector('#qsdl-open');
    if (openEl) openEl.style.display = 'none';
    setMsg('正在解析曲目…', 'info');
    const r = await send({ type: 'api', path: '/api/download', method: 'POST', body: { trackId: currentTrackId, quality, url: location.href } });
    if (!r.ok) { setBusy(false); setMsg('加入队列失败：' + r.error, 'error'); return; }
    pollTask(r.data.task.id);
  }

  function refresh() {
    const href = location.href;
    if (href === lastHref) return;
    lastHref = href;
    currentTrackId = extractTrackId();
    const panel = document.getElementById('qsdl-panel');
    if (!currentTrackId) {
      if (panel) panel.style.display = 'none';
      return;
    }
    ensurePanel();
    const p = document.getElementById('qsdl-panel');
    if (p) p.style.display = 'block';
    if (!busy) {
      stopPoll();
      setMsg('', '');
      const o = document.querySelector('#qsdl-open');
      if (o) o.style.display = 'none';
      p.classList.add('qsdl-collapsed');
    }
  }

  // 页面是 SPA，定时检查 URL 变化
  setInterval(refresh, 700);
  refresh();
})();
