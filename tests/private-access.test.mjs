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
