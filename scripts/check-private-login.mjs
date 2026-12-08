import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import worker, {createOwnerSecrets} from '../private/worker.js';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/lenovo/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const account = {email: 'owner@example.test', password: 'browser-test-password'};
const env = {
  ...await createOwnerSecrets(account.email, account.password),
  LOGIN_LIMIT: {limit: async () => ({success: true})},
  ASSETS: {fetch: async () => new Response('<form method="post" action="/logout"><button>退出</button></form>', {headers: {'Content-Type': 'text/html; charset=utf-8'}})},
};
const server = createServer(async (incoming, outgoing) => {
  try {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const method = incoming.method;
    const request = new Request(`http://${incoming.headers.host}${incoming.url}`, {
      method, headers: incoming.headers, body: method === 'POST' ? Buffer.concat(chunks) : undefined,
    });
    const response = await worker.fetch(request, env);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    outgoing.writeHead(500).end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  browser = await chromium.launch({headless: true, executablePath: process.env.BROWSER_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  const page = await browser.newPage();
  const origin = `http://localhost:${server.address().port}`;
  assert.equal((await page.goto(origin)).status(), 401);
  await page.getByLabel('邮箱').fill(account.email);
  await page.getByLabel('密码').fill(account.password);
  const loginRequest = page.waitForResponse(response => response.url() === origin + '/login' && response.request().method() === 'POST');
  await page.getByRole('button', {name: '登录'}).click();
  const loginResult = await loginRequest;
  assert.equal(loginResult.status(), 303, `Form origin: ${loginResult.request().headers().origin}; status: ${loginResult.status()}`);
  assert.ok((await page.context().cookies()).some(cookie => cookie.name === '__Host-rizhi-session'), 'Browser did not keep the secure session cookie');
  await page.getByRole('button', {name: '退出'}).waitFor();
  assert.equal((await page.request.get(origin + '/app.js')).status(), 200);
  await page.getByRole('button', {name: '退出'}).click();
  await page.getByRole('button', {name: '登录'}).waitFor();
  assert.equal((await page.request.get(origin + '/app.js')).status(), 401);
  console.log('Browser form login, protected asset, and logout passed with a test account.');
} finally {
  await browser?.close();
  server.close();
}
