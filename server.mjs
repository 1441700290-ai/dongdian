#!/usr/bin/env node
/**
 * 动点实验室 · 线上服务（单文件版：口令页已内嵌，零依赖，Node 18+）
 *   GET  /             主页面（需口令）
 *   GET  /gate         口令页（无需口令）
 *   GET  /api/health   健康检查
 *   POST /api/unlock   提交口令 → 写 HttpOnly 签名 Cookie
 *   POST /api/lock     退出登录
 *   POST /api/chat     转发 DeepSeek（需口令，流式透传）
 * 环境变量：PORT / HOST / DEEPSEEK_API_KEY / ACCESS_CODE / SESSION_SECRET / SESSION_DAYS
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const BASE = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const SERVER_KEY = (process.env.DEEPSEEK_API_KEY || '').trim();
const ACCESS_CODE = (process.env.ACCESS_CODE || '').trim();
const SESSION_DAYS = Math.min(365, Math.max(1, Number(process.env.SESSION_DAYS || 30)));
const SESSION_MS = SESSION_DAYS * 86400000;
// Cookie 签名密钥：由 SESSION_SECRET 与当前口令共同派生 → 改口令即让所有旧会话失效
const SECRET = crypto.createHmac('sha256', (process.env.SESSION_SECRET || '').trim() || 'dd-gate-local')
  .update(ACCESS_CODE).digest('hex');
const COOKIE = 'dd_gate';
const MAX_BODY = 30 * 1024 * 1024;
const IS_RENDER = !!(process.env.RENDER || process.env.RENDER_EXTERNAL_URL);

if (IS_RENDER && !ACCESS_CODE) {
  console.error('[启动失败] 线上环境必须设置环境变量 ACCESS_CODE（访问口令），否则任何人都能用你的 DeepSeek 额度。');
  process.exit(1);
}

/* ---------- 内嵌口令页（原 gate.html） ---------- */
const GATE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="robots" content="noindex,nofollow">
<title>动点实验室 · 输入访问口令</title>
<link rel="preconnect" href="https://cdn.jsdelivr.net">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/lxgw-wenkai-webfont@1/style.css">
<style>
:root{--bg:#eaf1f8;--surface:#ffffff;--surface-2:#f4f8fc;--ink:#16212d;--ink-2:#38485a;--muted:#62758a;--line:#d8e3ee;--primary:#1d5c8a;--primary-2:#164a70;--primary-soft:#e2eef7;--bad:#b9382c;--bad-soft:#fbe9e6;--shadow:0 1px 2px rgba(28,40,54,.05),0 18px 44px -18px rgba(28,40,54,.28);--font:"PingFang SC","HarmonyOS Sans SC","Noto Sans SC","Source Han Sans SC","Microsoft YaHei",system-ui,-apple-system,"Segoe UI",sans-serif}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;color:var(--ink);font:15px/1.68 var(--font);background:radial-gradient(1100px 500px at 88% -8%,#dcecfa 0%,rgba(220,236,250,0) 62%),radial-gradient(900px 460px at 0% 100%,#dff1e8 0%,rgba(223,241,232,0) 60%),var(--bg);-webkit-font-smoothing:antialiased}
.card{width:100%;max-width:420px;background:var(--surface);border:1px solid var(--line);border-radius:20px;box-shadow:var(--shadow);padding:30px 28px 24px}
.brand{display:flex;align-items:center;gap:12px;margin-bottom:20px}
.brand h1{margin:0;font-size:19px;font-weight:800;letter-spacing:.06em}
.brand .tag{font-size:12.5px;color:var(--muted);padding-left:12px;border-left:1px solid var(--line)}
h2{margin:0 0 6px;font-size:22px;font-weight:800}
.lede{margin:0 0 20px;color:var(--ink-2);font-size:14px}
label{display:block;font-size:13px;font-weight:600;color:var(--ink-2);margin-bottom:6px}
.field{position:relative}
input{width:100%;height:46px;padding:0 46px 0 14px;border:1px solid var(--line);border-radius:12px;background:var(--surface-2);font:16px/1 var(--font);color:var(--ink);letter-spacing:.08em;outline:none;transition:border-color .15s,box-shadow .15s,background .15s}
input:focus{border-color:var(--primary);background:#fff;box-shadow:0 0 0 3px var(--primary-soft)}
input::placeholder{color:#a8b2bd;letter-spacing:normal}
.toggle{position:absolute;right:6px;top:6px;width:34px;height:34px;border:0;border-radius:9px;background:transparent;color:var(--muted);cursor:pointer;display:flex;align-items:center;justify-content:center}
.toggle:hover{background:#efe9da;color:var(--ink)}
button.primary{width:100%;height:46px;margin-top:14px;border:0;border-radius:12px;background:var(--primary);color:#fff;font:600 15px/1 var(--font);letter-spacing:.06em;cursor:pointer;transition:background .15s}
button.primary:hover{background:var(--primary-2)}
button.primary:disabled{opacity:.6;cursor:default}
.msg{margin:0;font-size:13.5px;color:var(--bad);background:transparent;border-radius:10px;line-height:0;overflow:hidden;transition:background .18s}
.msg.show{margin-top:12px;line-height:1.6;padding:9px 12px;background:var(--bad-soft)}
.foot{margin:18px 0 0;padding-top:14px;border-top:1px dashed var(--line);font-size:12.5px;color:var(--muted);line-height:1.7}
.foot b{color:var(--ink-2);font-weight:600}
@media (max-width:420px){.card{padding:24px 20px 20px}.brand .tag{display:none}}
body{flex-direction:column}
.quote-outer{position:fixed;left:clamp(24px,5vw,110px);bottom:clamp(28px,9vh,96px);max-width:min(360px,32vw);margin:0;font-family:"LXGW WenKai","LXGW WenKai Screen","STKaiti","KaiTi","Kaiti SC","楷体",cursive;font-size:clamp(17px,1.7vw,23px);line-height:1.95;color:#46586a;letter-spacing:.05em;transform:rotate(-2.5deg);opacity:.92;pointer-events:none;text-shadow:0 1px 0 rgba(255,255,255,.6)}
.quote-outer::before{content:"“";display:block;font-size:46px;line-height:.55;color:#cf5f27;opacity:.6;margin-bottom:10px}
@media (max-width:900px){.quote-outer{position:static;max-width:none;margin:20px 10px 0;text-align:center;transform:none;font-size:17px;line-height:1.9}}
.bg-math{position:fixed;inset:0;z-index:0;pointer-events:none;overflow:hidden}
.bg-math svg{position:absolute;display:block}
.card{position:relative;z-index:1}
.bg-gate-fig{right:-40px;top:10px;width:clamp(260px,30vw,460px);height:auto;opacity:.6}
.bg-gate-ruler{left:clamp(8px,3vw,70px);top:clamp(36px,9vh,100px);width:clamp(120px,14vw,210px);height:auto;opacity:.55;transform:rotate(-22deg)}
@media (max-width:900px){.bg-math{display:none}}

@media (max-width:900px){.quote-outer::before{display:none}}
</style>
</head>
<body>
<div class="bg-math" aria-hidden="true">
  <svg class="bg-gate-fig" viewBox="0 0 380 300" fill="none">
    <g stroke="#1d5c8a" stroke-opacity=".14" stroke-width="1.2">
      <path d="M26 262 H356 M50 284 V18"/>
      <path d="M26 212 H356 M26 162 H356 M26 112 H356 M26 62 H356" stroke-dasharray="4 8"/>
      <path d="M104 284 V18 M152 284 V18 M200 284 V18 M248 284 V18 M296 284 V18" stroke-dasharray="4 8"/>
    </g>
    <polygon points="50,262 302,262 176,58" fill="#1d5c8a" fill-opacity=".05" stroke="#1d5c8a" stroke-opacity=".24" stroke-width="1.8"/>
    <line x1="176" y1="58" x2="302" y2="262" stroke="#cf5f27" stroke-opacity=".3" stroke-width="1.6" stroke-dasharray="6 6"/>
    <circle cx="50" cy="262" r="4.5" fill="#1d5c8a" fill-opacity=".4"/>
    <circle cx="302" cy="262" r="4.5" fill="#1d5c8a" fill-opacity=".4"/>
    <circle cx="176" cy="58" r="4.5" fill="#1d5c8a" fill-opacity=".4"/>
    <circle r="6.5" fill="#cf5f27" fill-opacity=".6">
      <animate attributeName="cx" values="50;302;50" dur="10s" repeatCount="indefinite"/>
      <animate attributeName="cy" values="262;262;262" dur="10s" repeatCount="indefinite"/>
    </circle>
    <circle r="6.5" fill="#cf5f27" fill-opacity=".5">
      <animate attributeName="cx" values="176;302;176" dur="6.5s" repeatCount="indefinite"/>
      <animate attributeName="cy" values="58;262;58" dur="6.5s" repeatCount="indefinite"/>
    </circle>
  </svg>
  <svg class="bg-gate-ruler" viewBox="0 0 220 56" fill="none">
    <rect x="4" y="12" width="212" height="34" rx="6" fill="#fcebdf" fill-opacity=".55" stroke="#cf5f27" stroke-opacity=".3" stroke-width="1.6"/>
    <g stroke="#cf5f27" stroke-opacity=".34" stroke-width="1">
      <path d="M22 12 v10 M40 12 v7 M58 12 v10 M76 12 v7 M94 12 v10 M112 12 v7 M130 12 v10 M148 12 v7 M166 12 v10 M184 12 v7 M202 12 v10"/>
    </g>
  </svg>
</div>
<main class="card">
  <div class="brand">
    <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
      <rect width="34" height="34" rx="10" fill="#1d5c8a"/>
      <path d="M7 26 L28 26" stroke="#fff" stroke-opacity=".5" stroke-width="2" stroke-linecap="round"/>
      <path d="M7 26 L22 9" stroke="#f6b26b" stroke-width="2.4" stroke-linecap="round"/>
      <circle cx="7" cy="26" r="2.6" fill="#fff"/>
      <circle cx="22" cy="9" r="3.4" fill="#f6b26b" stroke="#fff" stroke-width="1.3"/>
    </svg>
    <h1>动点实验室</h1>
    <span class="tag">拍照识题 · 动点演示</span>
  </div>
  <h2>请输入访问口令</h2>
  <p class="lede">每一道动点题，都是把「看不懂」走成「不过如此」的一小步。</p>
  <form id="form" autocomplete="off" novalidate>
    <label for="code">访问口令</label>
    <div class="field">
      <input id="code" name="code" type="password" placeholder="输入分享者给的口令" autocomplete="current-password" maxlength="64" autofocus required>
      <button type="button" class="toggle" id="toggle" aria-label="显示或隐藏口令" title="显示 / 隐藏">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>
      </button>
    </div>
    <button class="primary" id="submit" type="submit">进入动点实验室</button>
  </form>
  <p class="msg" id="msg" role="alert" aria-live="polite"></p>
</main>

<p class="quote-outer">数学就像爬楼梯，<br>不是站在原地等“突然开窍”，<br>而是一阶一阶把基础踩稳。</p>
<script>
(function(){
  var form=document.getElementById('form'),input=document.getElementById('code'),btn=document.getElementById('submit'),msg=document.getElementById('msg'),toggle=document.getElementById('toggle'),busy=false;
  function show(t){if(!t){msg.classList.remove('show');msg.textContent='';return;}msg.textContent=t;msg.classList.add('show');}
  toggle.addEventListener('click',function(){input.type=input.type==='password'?'text':'password';input.focus();});
  form.addEventListener('submit',function(ev){
    ev.preventDefault();
    if(busy)return;
    var code=input.value.trim();
    if(!code){show('请先输入口令。');input.focus();return;}
    busy=true;btn.disabled=true;btn.textContent='正在验证…';show('');
    fetch('/api/unlock',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:code})})
    .then(function(res){return res.json().catch(function(){return {};}).then(function(data){
      if(res.ok&&data&&data.ok){btn.textContent='验证通过，正在进入…';location.replace('/');return;}
      throw new Error((data&&data.error&&data.error.message)||('验证失败（HTTP '+res.status+'）'));
    });})
    .catch(function(err){
      var text=(err&&err.message)?err.message:String(err);
      if(/Failed to fetch|NetworkError|Load failed/i.test(text))text='连不上服务器，请检查网络后重试。';
      show(text);busy=false;btn.disabled=false;btn.textContent='进入动点实验室';input.select();
    });
  });
})();
</script>
</body>
</html>`;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
};

function baseHeaders(extra) {
  return Object.assign({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN' }, extra || {});
}
function sendJson(res, status, obj, extra) {
  if (res.headersSent) { try { res.end(); } catch (_) {} return; }
  res.writeHead(status, baseHeaders(Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, extra || {})));
  res.end(JSON.stringify(obj));
}
function redirect(res, location) {
  res.writeHead(302, baseHeaders({ Location: location, 'Cache-Control': 'no-store' }));
  res.end();
}
function isHttps(req) {
  return req.socket.encrypted || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}
function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '');
  return (xff.split(',')[0] || '').trim() || (req.socket.remoteAddress || 'unknown');
}

/* ---------- 口令会话 ---------- */
function signToken(exp) {
  return exp + '.' + crypto.createHmac('sha256', SECRET).update(String(exp)).digest('base64url');
}
function verifyToken(tok) {
  if (!tok || typeof tok !== 'string') return false;
  const i = tok.lastIndexOf('.');
  if (i <= 0) return false;
  const exp = Number(tok.slice(0, i));
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const want = crypto.createHmac('sha256', SECRET).update(String(exp)).digest('base64url');
  const a = Buffer.from(want), b = Buffer.from(tok.slice(i + 1));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      try { return decodeURIComponent(part.slice(idx + 1).trim()); } catch (_) { return ''; }
    }
  }
  return '';
}
function isAuthed(req) {
  if (!ACCESS_CODE) return true; // 未设口令：本地开发模式
  return verifyToken(readCookie(req, COOKIE));
}
function cookieAttrs(req, maxAgeSec) {
  return 'Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAgeSec + (isHttps(req) ? '; Secure' : '');
}
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/* ---------- 输错限流 ---------- */
const MAX_FAIL = 8, WINDOW_MS = 10 * 60 * 1000;
const attempts = new Map();
function blockedFor(ip) {
  const a = attempts.get(ip);
  if (!a) return 0;
  if (a.until < Date.now()) { attempts.delete(ip); return 0; }
  return a.n >= MAX_FAIL ? Math.ceil((a.until - Date.now()) / 1000) : 0;
}
function recordFail(ip) {
  const now = Date.now();
  let a = attempts.get(ip);
  if (!a || a.until < now) a = { n: 0, until: now + WINDOW_MS };
  a.n += 1; attempts.set(ip, a);
  if (attempts.size > 5000) for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function serveGate(req, res) {
  if (isAuthed(req)) return redirect(res, '/');
  res.writeHead(200, baseHeaders({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }));
  res.end(req.method === 'HEAD' ? undefined : GATE_HTML);
}

async function handleUnlock(req, res) {
  const ip = clientIp(req);
  const wait = blockedFor(ip);
  if (wait > 0) return sendJson(res, 429, { error: { message: '尝试次数过多，请 ' + Math.ceil(wait / 60) + ' 分钟后再试。' } }, { 'Retry-After': String(wait) });
  if (!ACCESS_CODE) return sendJson(res, 400, { error: { message: '服务端未设置访问口令（ACCESS_CODE）。' } });

  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 4096) return sendJson(res, 413, { error: { message: '请求过大。' } });
  }
  let body;
  try { body = JSON.parse(raw || '{}'); } catch (_) { return sendJson(res, 400, { error: { message: '请求格式不正确。' } }); }
  const code = String((body && body.code) || '').trim();
  if (!code) return sendJson(res, 400, { error: { message: '请输入口令。' } });

  if (!safeEqual(code, ACCESS_CODE)) {
    recordFail(ip);
    await sleep(400);
    const left = Math.max(0, MAX_FAIL - ((attempts.get(ip) || {}).n || 0));
    return sendJson(res, 401, { error: { message: left > 0 ? '口令不正确，请再试一次。' : '尝试次数过多，请 10 分钟后再试。' } });
  }
  attempts.delete(ip);
  const token = signToken(Date.now() + SESSION_MS);
  sendJson(res, 200, { ok: true, days: SESSION_DAYS }, { 'Set-Cookie': COOKIE + '=' + encodeURIComponent(token) + '; ' + cookieAttrs(req, SESSION_DAYS * 86400) });
}

function handleLock(req, res) {
  sendJson(res, 200, { ok: true }, { 'Set-Cookie': COOKIE + '=; ' + cookieAttrs(req, 0) });
}

/* ---------- 静态文件（只放行页面和 /assets/） ---------- */
function serveStatic(pathname, req, res) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (_) { rel = '/'; }
  if (rel === '/') rel = '/index.html';
  const allowed = rel === '/index.html' || rel === '/favicon.ico' || rel === '/favicon.svg' || rel.startsWith('/assets/');
  if (!allowed) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
  const file = path.normalize(path.join(__dirname, rel));
  if (file !== __dirname && !file.startsWith(__dirname + path.sep)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); return; }
    res.writeHead(200, baseHeaders({ 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' }));
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
}

/* ---------- DeepSeek 代理 ---------- */
async function proxyChat(req, res) {
  const key = SERVER_KEY || String(req.headers['x-deepseek-key'] || '').trim();
  if (!key) {
    return sendJson(res, 401, { error: { message: '未配置 DeepSeek API Key：请让站点管理员在环境变量 DEEPSEEK_API_KEY 里填写，或在页面右上角「API 设置」里填写自己的密钥。' } });
  }
  let raw = '';
  try {
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > MAX_BODY) return sendJson(res, 413, { error: { message: '请求内容过大（图片请控制在 20MB 以内）。' } });
    }
  } catch (e) {
    return sendJson(res, 400, { error: { message: '读取请求失败：' + e.message } });
  }
  let payload;
  try { payload = JSON.parse(raw); } catch (_) { return sendJson(res, 400, { error: { message: '请求体不是有效的 JSON。' } }); }

  const allowed = ['model', 'messages', 'stream', 'max_tokens', 'temperature', 'top_p', 'response_format', 'thinking', 'reasoning_effort', 'stop'];
  const body = {};
  for (const k of allowed) if (payload && payload[k] !== undefined) body[k] = payload[k];
  if (!body.model || !Array.isArray(body.messages)) return sendJson(res, 400, { error: { message: '请求缺少 model 或 messages 字段。' } });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 300000);
  res.on('close', () => { if (!res.writableEnded) controller.abort(); });

  try {
    const upstream = await fetch(BASE + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key, 'Accept': body.stream ? 'text/event-stream' : 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    res.writeHead(upstream.status, baseHeaders({
      'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no'
    }));
    res.flushHeaders();
    if (!upstream.body) { res.end(); return; }
    const reader = upstream.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
    res.end();
  } catch (e) {
    const msg = e && e.name === 'AbortError'
      ? '请求已取消或超时（DeepSeek 超过 300 秒未完成）。'
      : ('无法连接 DeepSeek：' + (e && e.message ? e.message : e));
    if (!res.headersSent) sendJson(res, 502, { error: { message: msg } });
    else { try { res.end(); } catch (_) {} }
  } finally {
    clearTimeout(timer);
  }
}

/* ---------- 路由 ---------- */
const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (_) { return sendJson(res, 400, { error: { message: 'Bad Request' } }); }
  const p = url.pathname;

  if (p === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, hasServerKey: !!SERVER_KEY, gate: !!ACCESS_CODE });
  }
  if (p === '/gate' || p === '/gate.html') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: { message: 'Method Not Allowed' } });
    return serveGate(req, res);
  }
  if (p === '/api/unlock') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Method Not Allowed' } });
    return handleUnlock(req, res).catch((e) => sendJson(res, 500, { error: { message: '服务端异常：' + e.message } }));
  }
  if (p === '/api/lock') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Method Not Allowed' } });
    return handleLock(req, res);
  }

  // 以下全部需要口令
  if (!isAuthed(req)) {
    if (p.startsWith('/api/')) return sendJson(res, 401, { error: { message: '口令已失效，请刷新页面重新输入口令。' } });
    return redirect(res, '/gate');
  }
  if (p === '/api/chat') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Method Not Allowed' } });
    return proxyChat(req, res);
  }
  if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(p, req, res);
  return sendJson(res, 405, { error: { message: 'Method Not Allowed' } });
});

server.requestTimeout = 0;
server.headersTimeout = 60000;

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  动点实验室已启动（单文件版，口令页已内嵌）');
  console.log('  ➜ 监听：http://' + HOST + ':' + PORT);
  console.log('  ➜ DeepSeek 密钥：' + (SERVER_KEY ? '已配置（访客无需填写）' : '未配置（需访客在页面里自填密钥）'));
  console.log('  ➜ 访问口令：' + (ACCESS_CODE ? '已开启，打开站点会先跳到 /gate 输入口令' : '未设置 ACCESS_CODE，任何人都可访问（仅建议本地使用）'));
  console.log('');
});
