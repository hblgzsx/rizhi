import {refreshRankingSources} from './hot-refresh.js';

const encoder = new TextEncoder();
const sessionName = '__Host-rizhi-session';
const sessionSeconds = 8 * 60 * 60;
const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow',
};

function base64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(value) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
}

async function signingKey(secret) {
  return crypto.subtle.importKey('raw', decode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
}

function credentialMessage(email, password) {
  return encoder.encode(JSON.stringify(['login', email.trim().toLowerCase(), password]));
}

export async function createOwnerSecrets(email, password) {
  const secret = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const key = await signingKey(secret);
  const digest = await crypto.subtle.sign('HMAC', key, credentialMessage(email, password));
  return { RIZHI_SIGNING_KEY: secret, RIZHI_OWNER_VERIFIER: base64url(digest) };
}

function cookie(value, age) {
  return `${sessionName}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${age}`;
}

function redirect(cookieValue) {
  return new Response(null, {status: 303, headers: {...headers, Location: '/', 'Set-Cookie': cookieValue}});
}

function sessionMessage(verifier, payload) {
  return encoder.encode(JSON.stringify(['session', verifier, payload]));
}

async function checkSession(request, key, verifier) {
  const token = request.headers.get('Cookie')?.split(/;\s*/).find(part => part.startsWith(sessionName + '='))?.slice(sessionName.length + 1);
  if (!token || !/^\d{10}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/.test(token)) return false;
  const [expiry, nonce, signature] = token.split('.');
  const seconds = Math.floor(Date.now() / 1000);
  return Number(expiry) > seconds && Number(expiry) <= seconds + sessionSeconds
    && crypto.subtle.verify('HMAC', key, decode(signature), sessionMessage(verifier, `${expiry}.${nonce}`));
}

function loginPage(status = 200, message = '') {
  return new Response(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>登录日知</title><style>
    :root{color-scheme:light dark;--bg:#f0f3eb;--card:#fffefa;--text:#273d30;--muted:#526657;--border:#b5c5b4;--accent:#345c47;--error:#a14036}
    @media(prefers-color-scheme:dark){:root{--bg:#141c17;--card:#202b23;--text:#e1ebe1;--muted:#adbfaf;--border:#566957;--accent:#426853;--error:#ffb4a9}}
    *{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--text);font:16px/1.65 system-ui,"Microsoft YaHei",sans-serif}
    main{width:min(100%,400px);padding:clamp(24px,6vw,42px);border:1px solid var(--border);border-radius:16px;background:var(--card)}h1{font:500 36px/1.3 Georgia,"Songti SC",SimSun,serif;margin:0}p{color:var(--muted);margin:8px 0 24px}
    label{display:block;font-size:14px;margin:14px 0 5px}input,button{font:inherit;width:100%;border-radius:8px;padding:10px 12px}input{border:1px solid var(--border);background:var(--card);color:var(--text)}button{margin-top:22px;background:var(--accent);color:white;border:0;cursor:pointer}input:focus-visible,button:focus-visible{outline:2px solid currentColor;outline-offset:3px}.error{color:var(--error);font-size:14px;margin:14px 0 0}
    </style></head><body><main><h1>日知</h1><p>登录你的私人空间</p><form method="post" action="/login"><label for="email">邮箱</label><input id="email" name="email" type="email" autocomplete="username" maxlength="254" required><label for="password">密码</label><input id="password" name="password" type="password" autocomplete="current-password" maxlength="200" required>${message ? `<p class="error" role="alert">${message}</p>` : ''}<button>登录</button></form></main></body></html>`, {
    status, headers: {...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'", ...(status === 429 ? {'Retry-After': '60'} : {})},
  });
}

async function login(request, env, key) {
  const rate = await env.LOGIN_LIMIT.limit({key: request.headers.get('CF-Connecting-IP') || 'unknown'});
  if (!rate.success) return loginPage(429, '尝试次数过多，请等一分钟再试。');
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/x-www-form-urlencoded') return loginPage(400, '请通过登录页面提交账号。');
  const reader = request.body?.getReader();
  const bytes = new Uint8Array(4096);
  let length = 0;
  if (reader) {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      if (value.length + length > bytes.length) {
        await reader.cancel();
        return loginPage(413, '登录信息超出长度限制。');
      }
      bytes.set(value, length);
      length += value.length;
    }
  }
  const form = new URLSearchParams(new TextDecoder().decode(bytes.subarray(0, length)));
  const email = form.get('email') || '', password = form.get('password') || '';
  const verifier = env.RIZHI_OWNER_VERIFIER;
  const valid = email.length <= 254 && password.length <= 200
    && await crypto.subtle.verify('HMAC', key, decode(verifier), credentialMessage(email, password));
  if (!valid) return loginPage(401, '邮箱或密码不正确。');
  const nonce = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const payload = `${Math.floor(Date.now() / 1000) + sessionSeconds}.${nonce}`;
  const signature = base64url(await crypto.subtle.sign('HMAC', key, sessionMessage(verifier, payload)));
  return redirect(cookie(`${payload}.${signature}`, sessionSeconds));
}

async function servePrivatePage(request, env) {
  const url = new URL(request.url);
  if (!env.RIZHI_SIGNING_KEY || !env.RIZHI_OWNER_VERIFIER || !env.LOGIN_LIMIT) {
    return new Response('日知登录暂不可用。', {status: 503, headers});
  }
  const key = await signingKey(env.RIZHI_SIGNING_KEY);
  if (request.method === 'POST') {
    if (request.headers.get('Origin') !== url.origin) return new Response('Forbidden', {status: 403, headers});
    if (url.pathname === '/login') return login(request, env, key);
    if (url.pathname === '/logout') return redirect(cookie('', 0));
  }
  const manualRefresh = request.method === 'POST' && url.pathname === '/data/hotboards.json';
  if (!manualRefresh && !['GET', 'HEAD'].includes(request.method)) return new Response(null, {status: 405, headers});
  if (!await checkSession(request, key, env.RIZHI_OWNER_VERIFIER)) {
    return url.pathname === '/' || url.pathname === '/login' || request.headers.get('Sec-Fetch-Mode') === 'navigate'
      ? loginPage(401) : new Response(null, {status: 401, headers});
  }
  if (url.pathname === '/login') return new Response(null, {status: 303, headers: {...headers, Location: '/'}});
  if (manualRefresh) {
    const rate = await env.REFRESH_LIMIT?.limit({key: 'owner'});
    if (!rate?.success) return new Response(null, {status: 429, headers: {...headers, 'Retry-After': '60'}});
    const snapshot = await fetchRankingSnapshot(url, env);
    if (!snapshot) return new Response(null, {status: 502, headers});
    return Response.json(await refreshRankingSources(snapshot), {headers});
  }
  if (url.pathname === '/data/hotboards.json') {
    const snapshot = await fetchRankingSnapshot(url, env);
    if (!snapshot) return new Response(null, {status: 502, headers});
    if (request.method === 'HEAD') return new Response(null, {headers: {...headers, 'Content-Type': 'application/json'}});
    return Response.json(snapshot, {headers});
  }
  let response;
  if (env.PUBLIC_FEEDS && ['/data/news.json', '/data/hotboards.json'].includes(url.pathname)) {
    try {
      const upstream = await fetch(env.PUBLIC_FEEDS + url.pathname, {signal: AbortSignal.timeout(3500), redirect: 'error'});
      if (upstream.ok && upstream.headers.get('Content-Type')?.includes('application/json')) response = upstream;
    } catch {}
  }
  response ||= await env.ASSETS.fetch(new Request(url, {method: request.method}));
  const privateHeaders = new Headers(response.headers);
  for (const [name, value] of Object.entries(headers)) privateHeaders.set(name, value);
  privateHeaders.delete('Set-Cookie');
  const secured = new Response(request.method === 'HEAD' ? null : response.body, {status: response.status, headers: privateHeaders});
  if (request.method === 'GET' && typeof HTMLRewriter === 'function' && privateHeaders.get('Content-Type')?.includes('text/html')) {
    return new HTMLRewriter().on('head', {element(head) {head.append('<meta name="rizhi-private" content="true">', {html: true});}}).transform(secured);
  }
  return secured;
}

async function fetchRankingSnapshot(url, env) {
  const asset = env.ASSETS.fetch(new Request(new URL(url.pathname, url))).then(readSnapshot).catch(() => null);
  const published = env.PUBLIC_FEEDS ? fetch(`${env.PUBLIC_FEEDS}${url.pathname}${url.search}`, {
    signal: AbortSignal.timeout(3500), redirect: 'error', cache: 'no-store',
  }).then(readSnapshot).catch(() => null) : null;
  const [bundled, latest] = await Promise.all([asset, published]);
  return latest && !(Date.parse(bundled?.generatedAt) > Date.parse(latest.generatedAt)) ? latest : bundled;
}

async function readSnapshot(response) {
  if (!response.ok) return null;
  const snapshot = await response.json();
  return snapshot?.version === 1 && Array.isArray(snapshot.boards) ? snapshot : null;
}

export default {fetch: servePrivatePage};
