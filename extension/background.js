// 汽水音乐下载助手 —— 后台 Service Worker：统一代理到本机助手服务
'use strict';

const API = 'http://127.0.0.1:18900';

async function callApi(pathname, method, body) {
  const opt = { method: method || 'GET', headers: {} };
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  let resp;
  try {
    resp = await fetch(API + pathname, opt);
  } catch (e) {
    throw new Error('未连接到本地助手服务（127.0.0.1:18900），请先双击运行「一键启动.bat」');
  }
  let data = null;
  try { data = await resp.json(); } catch (e) {}
  if (!resp.ok || !data || data.ok === false) {
    throw new Error((data && data.error) || ('HTTP ' + resp.status));
  }
  return data;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'api') return false;
  callApi(msg.path, msg.method || 'GET', msg.body)
    .then(data => sendResponse({ ok: true, data }))
    .catch(err => sendResponse({ ok: false, error: err.message || String(err) }));
  return true; // 异步响应
});
