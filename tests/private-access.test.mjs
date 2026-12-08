import assert from 'node:assert/strict';
import test from 'node:test';
import worker, {createOwnerSecrets} from '../private/worker.js';

const origin = 'https://example.workers.dev';
const account = {email: 'owner@example.test', password: 'test-only-password'};
const env = {
  ...await createOwnerSecrets(account.email, account.password),
  LOGIN_LIMIT: {limit: async () => ({success: true})},
  ASSETS: {fetch: async request => new Response(`private asset: ${new URL(request.url).pathname}`)},
};
const get = (path, cookie, config = env, method = 'GET') => worker.fetch(new Request(origin + path, {method, headers: cookie ? {Cookie: cookie} : {}}), config);
const post = (path, credentials = {}, config = env, source = origin) => worker.fetch(new Request(origin + path, {
  method: 'POST', headers: {Origin: source}, body: new URLSearchParams(credentials),
}), config);

test('visitors get a login form and direct files require a session', async () => {
  const home = await get('/');
  assert.equal(home.status, 401);
  assert.match(await home.text(), /登录你的私人空间/);
  for (const path of ['/index.html', '/app.js', '/data/hotboards.json', '/theme.css']) {
    assert.equal((await get(path)).status, 401);
    assert.equal((await get(path, '', env, 'HEAD')).status, 401);
  }
  assert.equal((await get('/', '', {})).status, 503);
});

test('only the configured email and password create a secure session', async () => {
  for (const credentials of [{...account, email: 'visitor@example.test'}, {...account, password: 'incorrect'}]) {
    const denied = await post('/login', credentials);
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get('set-cookie'), null);
  }
  const response = await post('/login', {...account, email: account.email.toUpperCase()});
  assert.equal(response.status, 303);
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /^__Host-rizhi-session=.*; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=28800$/);
  const session = cookie.split(';')[0];
  const asset = await get('/app.js', session);
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get('cache-control'), 'private, no-store');
  assert.match(await asset.text(), /private asset/);
  assert.equal((await get('/app.js', session.replace(/\.[^.]+$/, '.' + 'A'.repeat(43)))).status, 401);
  const rotated = {...env, ...await createOwnerSecrets(account.email, 'another-test-password')};
  assert.equal((await get('/app.js', session, rotated)).status, 401);
});

test('cross-origin forms, oversized requests, and excess attempts are rejected', async () => {
  assert.equal((await post('/login', account, env, 'https://elsewhere.example')).status, 403);
  assert.equal((await post('/login', {...account, password: 'x'.repeat(4100)})).status, 413);
  const limited = {...env, LOGIN_LIMIT: {limit: async () => ({success: false})}};
  assert.equal((await post('/login', account, limited)).status, 429);
  const logout = await post('/logout');
  assert.equal(logout.status, 303);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0$/);
});

test('ranking refresh requires login and uses the current feed plus live sources', async t => {
  assert.equal((await post('/data/hotboards.json')).status, 401);
  const login = await post('/login', account);
  const session = login.headers.get('set-cookie').split(';')[0];
  const refresh = config => worker.fetch(new Request(origin + '/data/hotboards.json?t=123', {method: 'POST', headers: {Origin: origin, Cookie: session}}), config);
  const cached = {version: 1, generatedAt: '2026-12-01T00:00:00Z', boards: []};
  const published = {version: 1, generatedAt: '2026-12-08T00:00:00Z', boards: [
    {id: 'weibo', items: [], updatedAt: null},
    {id: 'xiaohongshu', items: [{title: '旧话题'}], updatedAt: '2026-12-07T00:00:00Z'},
  ]};
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    requests.push({url, cache: options.cache});
    if (url.hostname === 'published.example') return Response.json(published);
    if (url.hostname === 'weibo.com') return Response.json({data: {realtime: [{word: '新话题', num: 100}]}});
    return new Response(null, {status: 503});
  });
  const config = {...env, PUBLIC_FEEDS: 'https://published.example', REFRESH_LIMIT: {limit: async () => ({success: true})}, ASSETS: {fetch: async () => Response.json(cached)}};
  const snapshot = await refresh(config);
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.headers.get('cache-control'), 'private, no-store');
  assert.equal(requests[0].url.search, '?t=123');
  assert.equal(requests[0].cache, 'no-store');
  const [weibo, rednote] = (await snapshot.json()).boards;
  assert.equal(weibo.items[0].title, '新话题');
  assert.equal(weibo.status, 'ready');
  assert.equal(rednote.status, 'stale');
  assert.equal(rednote.updatedAt, published.boards[1].updatedAt);
  assert.equal((await refresh({...config, REFRESH_LIMIT: {limit: async () => ({success: false})}})).status, 429);
});
