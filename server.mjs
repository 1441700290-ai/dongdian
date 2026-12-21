#!/usr/bin/env node
/**
 * 动点实验室 · 本地服务（零依赖，Node 18+）
 *
 *   GET  /            静态页面（index.html）
 *   GET  /api/health  健康检查：是否已通过环境变量配置密钥
 *   POST /api/chat    转发到 DeepSeek /chat/completions（流式原样透传）
 *
 * 启动：
 *   node server.mjs
 *   DEEPSEEK_API_KEY=sk-xxx node server.mjs
 *   PORT=8787 HOST=0.0.0.0 node server.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';


const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const BASE = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const SERVER_KEY = (process.env.DEEPSEEK_API_KEY || '').trim();
const MAX_BODY = 30 * 1024 * 1024; // 30MB，足够容纳压缩后的题目图片
// ===== 访问口令 =====
const ACCESS_PASSWORD = (process.env.ACCESS_PASSWORD || '').trim();
const COOKIE_SECRET = (process.env.APP_SECRET_KEY || 'f8k2d9x7qz1m4n6p0r3s5t').trim();

function sign(value) {
  return crypto.createHmac('sha256', COOKIE_SECRET).update(value).digest('hex');
}
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i === -1) return;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  });
  return out;
}
function isLoggedIn(req) {
  const token = parseCookies(req)['auth_token'];
  if (!token) return false;
  const [v, sig] = token.split('.');
  if (!v || !sig) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(v)));
}
function loginHtml(err) {
  const e = err ? `<p style="color:red;margin-top:8px;">${err}</p>` : '';
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>body{font-family:system-ui;background:#f5f1e8;display:flex;justify-content:center;align-items:center;height:100vh;margin:0}.box{background:#fff;padding:40px;border-radius:12px;width:320px;text-align:center;box-shadow:0 4px 16px rgba(0,0,0,.1)}input{width:100%;padding:10px;margin:12px 0;border:1px solid #ccc;border-radius:8px;box-sizing:border-box}button{width:100%;padding:10px;background:#2563eb;color:#fff;border:none;border-radius:8px;cursor:pointer}</style></head><body><div class="box"><h2>请输入访问口令</h2><form method="POST" action="/login"><input type="password" name="password" placeholder="输入口令" required><button>进入</button></form>${e}</div></body></html>`;
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > limit) { reject(new Error('big')); req.destroy(); } });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp'
};

function sendJson(res, status, obj) {
  if (res.headersSent) { try { res.end(); } catch (_) {} return; }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function serveStatic(pathname, req, res) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (_) { rel = '/'; }
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(__dirname, rel));
  if (file !== __dirname && !file.startsWith(__dirname + path.sep)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
}

async function proxyChat(req, res) {
  const key = SERVER_KEY || String(req.headers['x-deepseek-key'] || '').trim();
  if (!key) {
    return sendJson(res, 401, { error: { message: '未配置 DeepSeek API Key：请在页面右上角「API 设置」里填写，或在启动服务前设置环境变量 DEEPSEEK_API_KEY。' } });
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
  try { payload = JSON.parse(raw); } catch (e) { return sendJson(res, 400, { error: { message: '请求体不是有效的 JSON。' } }); }

  // 只透传白名单字段，避免把无关内容转发给上游
  const allowed = ['model', 'messages', 'stream', 'max_tokens', 'temperature', 'top_p', 'response_format', 'thinking', 'reasoning_effort', 'stop'];
  const body = {};
  for (const k of allowed) if (payload && payload[k] !== undefined) body[k] = payload[k];
  if (!body.model || !Array.isArray(body.messages)) {
    return sendJson(res, 400, { error: { message: '请求缺少 model 或 messages 字段。' } });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 300000); // 单次请求最长 5 分钟
  // 浏览器中途断开（用户点了取消）时，同时中止上游请求
  res.on('close', () => { if (!res.writableEnded) controller.abort(); });

  try {
    const upstream = await fetch(BASE + '/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + key,
        'Accept': body.stream ? 'text/event-stream' : 'application/json'
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    res.writeHead(upstream.status, {
      'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no'
    });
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

const server = http.createServer(async (req, res) => {
      // ===== 登录页路由 =====
  if (url.pathname === '/login' && req.method === 'GET') {
    if (isLoggedIn(req)) { res.writeHead(302, { Location: '/' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(loginHtml(''));
  }
  if (url.pathname === '/login' && req.method === 'POST') {
    const raw = await readBody(req, 10240);
    const p = new URLSearchParams(raw).get('password') || '';
    if (p === ACCESS_PASSWORD) {
      const v = 'ok';
      const token = v + '.' + sign(v);
      res.writeHead(302, { Location: '/', 'Set-Cookie': `auth_token=${token}; Path=/; HttpOnly; Max-Age=86400; SameSite=Lax` });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(loginHtml('口令错误，请重试'));
  }

  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (_) { return sendJson(res, 400, { error: { message: 'Bad Request' } }); }

  if (url.pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, hasServerKey: !!SERVER_KEY, baseUrl: BASE });
  }
    // 未登录跳转
  if (!isLoggedIn(req)) {
    res.writeHead(302, { Location: '/login' });
    return res.end();
  }

  if (url.pathname === '/api/chat') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Method Not Allowed' } });
    return proxyChat(req, res);
  }
  if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(url.pathname, req, res);
  return sendJson(res, 405, { error: { message: 'Method Not Allowed' } });
});

server.requestTimeout = 0;      // 长回答交给上游超时控制
server.headersTimeout = 60000;

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  动点实验室已启动');
  console.log('  ➜ 打开浏览器访问：http://localhost:' + PORT);
  console.log('  ➜ DeepSeek 接口：' + BASE + '/chat/completions');
  console.log(SERVER_KEY
    ? '  ➜ 已使用环境变量 DEEPSEEK_API_KEY 中的密钥'
    : '  ➜ 未设置 DEEPSEEK_API_KEY：请在页面右上角「API 设置」里填写密钥，或按 Ctrl+C 后用 DEEPSEEK_API_KEY=sk-xxx node server.mjs 重新启动');
  console.log('');
});

