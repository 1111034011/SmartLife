'use strict';
/*
 * Upstash Redis 儲存模式測試（本機 mock，不連外網）
 * 重點：帳號與資料在「伺服器重啟」（建立新的 app）後仍然存在；連不上時不會用空資料啟動。
 */
process.env.PRODUCT_PROVIDER = 'demo';
process.env.FUGLE_API_KEY = '';
process.env.TRAVEL_PROVIDER = 'demo';
process.env.UPSTASH_REDIS_REST_URL = '';
process.env.UPSTASH_REDIS_REST_TOKEN = '';

const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { URL } = require('url');
const { createApp } = require('../server/app');

const TODAY = '2026-12-14';
const TOKEN = 'upstash-test-token-should-not-leak';
const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

function listen(server) {
  return new Promise(function (resolve) {
    server.listen(0, '127.0.0.1', function () { resolve('http://127.0.0.1:' + server.address().port); });
  });
}

function request(base, method, url, body, cookie) {
  return new Promise(function (resolve, reject) {
    const u = new URL(url, base);
    const payload = body === undefined ? null : JSON.stringify(body);
    const h = {};
    if (payload) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(payload); }
    if (cookie) h.Cookie = cookie;
    const req = http.request(u, { method: method, headers: h }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        const sc = res.headers['set-cookie'];
        resolve({ status: res.statusCode, json: json, text: text, cookie: sc ? sc[0].split(';')[0] : null });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function ok(r, label) {
  assert.ok(r.json && r.json.ok, (label || '') + ' 預期成功，實際 ' + r.status + ' ' + r.text.slice(0, 400));
  return r.json.data;
}

// 最小的 Upstash REST mock：POST /pipeline，支援 GET / SET，驗證 Bearer Token
function createMockUpstash() {
  const state = { kv: new Map(), calls: 0, badAuth: 0, failNext: 0, sets: 0 };
  const server = http.createServer(function (req, res) {
    const chunks = [];
    req.on('data', function (c) { chunks.push(c); });
    req.on('end', function () {
      state.calls++;
      if (req.headers.authorization !== 'Bearer ' + TOKEN) {
        state.badAuth++;
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Unauthorized' }));
      }
      if (state.failNext > 0) {
        state.failNext--;
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'boom' }));
      }
      let cmds;
      try { cmds = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { cmds = null; }
      if (req.url !== '/pipeline' || !Array.isArray(cmds)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'bad request' }));
      }
      const out = cmds.map(function (c) {
        const op = String(c[0]).toUpperCase();
        if (op === 'GET') return { result: state.kv.has(c[1]) ? state.kv.get(c[1]) : null };
        if (op === 'SET') { state.kv.set(c[1], c[2]); state.sets++; return { result: 'OK' }; }
        return { error: 'ERR unknown command' };
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    });
  });
  return { server: server, state: state };
}

function makeApp(mockBase, extra) {
  return createApp(Object.assign({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'smartlife-redis-')),
    appToday: TODAY, fugle: { apiKey: '' },
    redis: { url: mockBase, token: TOKEN, prefix: 'sl-test:', timeoutMs: 3000, allowInsecure: true }
  }, extra || {}));
}

test('帳號與記帳資料在伺服器重啟後仍然存在', async function () {
  const mock = createMockUpstash();
  const mockBase = await listen(mock.server);

  const app1 = makeApp(mockBase);
  await app1.ready;
  assert.strictEqual(app1.store.mode, 'redis');
  const base1 = await listen(app1.server);
  const reg = await request(base1, 'POST', '/api/auth/register', { email: 'redis@test.com', password: 'password123' });
  ok(reg);
  const tx = ok(await request(base1, 'POST', '/api/transactions',
    { type: 'expense', date: TODAY, category: '餐費', amount: 123, title: '重啟前的午餐' }, reg.cookie)).transaction;
  assert.ok(tx.id);
  assert.strictEqual(await app1.store.flush(), true);
  app1.server.close();

  // 模擬 Render 重啟：全新的 app、全新的（空的）本機資料夾，只共用「雲端」資料
  const app2 = makeApp(mockBase);
  await app2.ready;
  const base2 = await listen(app2.server);
  const login = await request(base2, 'POST', '/api/auth/login', { email: 'redis@test.com', password: 'password123' });
  ok(login, '重啟後用原本的帳密登入');
  const list = ok(await request(base2, 'GET', '/api/transactions', undefined, login.cookie));
  const items = list.items || list.transactions || list;
  assert.ok(JSON.stringify(items).indexOf('重啟前的午餐') !== -1, '重啟後應該還看得到先前的記帳');

  // 重啟前取得的登入狀態（cookie）也仍然有效
  ok(await request(base2, 'GET', '/api/auth/me', undefined, reg.cookie), '舊 session 仍有效');

  // 錯誤密碼仍然被拒絕
  const badLogin = await request(base2, 'POST', '/api/auth/login', { email: 'redis@test.com', password: 'wrong-password' });
  assert.strictEqual(badLogin.status, 401);
  assert.strictEqual(mock.state.badAuth, 0);
  app2.server.close();
  mock.server.close();
});

test('同一份資料連續多次修改會合併寫出，最後一版為準', async function () {
  const mock = createMockUpstash();
  const mockBase = await listen(mock.server);
  const app = makeApp(mockBase);
  await app.ready;
  const base = await listen(app.server);
  const reg = await request(base, 'POST', '/api/auth/register', { email: 'burst@test.com', password: 'password123' });
  ok(reg);
  const cookie = reg.cookie;
  for (let i = 0; i < 10; i++) {
    ok(await request(base, 'POST', '/api/transactions', { type: 'expense', date: TODAY, category: '餐費', amount: 10 + i, title: 'burst-' + i }, cookie));
  }
  assert.strictEqual(await app.store.flush(), true);
  const userKeys = Array.from(mock.state.kv.keys()).filter(function (k) { return k.indexOf('sl-test:user:') === 0; });
  assert.strictEqual(userKeys.length, 1);
  assert.strictEqual(JSON.parse(mock.state.kv.get(userKeys[0])).transactions.length, 10);
  app.server.close();
  mock.server.close();
});

test('Redis 暫時失敗會自動重試，資料不遺失', async function () {
  const mock = createMockUpstash();
  const mockBase = await listen(mock.server);
  const app = makeApp(mockBase);
  await app.ready;
  const base = await listen(app.server);
  mock.state.failNext = 1; // 下一次寫入失敗
  const origErr = console.error;
  console.error = function () {};
  try {
    ok(await request(base, 'POST', '/api/auth/register', { email: 'retry@test.com', password: 'password123' }));
    await new Promise(function (r) { setTimeout(r, 100); });
    assert.strictEqual(app.store.pending.size > 0, true, '失敗後資料仍在待寫佇列中');
    assert.strictEqual(await app.store.flush(), true, 'flush 會立刻重試並成功');
  } finally {
    console.error = origErr;
  }
  assert.strictEqual(app.store.pending.size, 0);
  assert.ok(mock.state.kv.has('sl-test:system'));
  app.server.close();
  mock.server.close();
});

test('連不上或 Token 錯誤時啟動失敗，不會用空資料覆蓋雲端', async function () {
  const mock = createMockUpstash();
  const mockBase = await listen(mock.server);
  mock.state.kv.set('sl-test:system', JSON.stringify({ users: [], sessions: [] }));

  const appBadToken = makeApp(mockBase, { redis: { url: mockBase, token: 'wrong', prefix: 'sl-test:', timeoutMs: 2000, allowInsecure: true } });
  await assert.rejects(appBadToken.ready, /驗證失敗/);

  const appDown = makeApp('http://127.0.0.1:9', { redis: { url: 'http://127.0.0.1:9', token: TOKEN, prefix: 'sl-test:', timeoutMs: 2000, allowInsecure: true } });
  await assert.rejects(appDown.ready, /無法連線/);

  // 錯誤訊息與 describe 不含 Token
  try { await appBadToken.ready; } catch (e) { assert.ok(String(e.message).indexOf(TOKEN) === -1); }
  assert.ok(appBadToken.store.describe().indexOf('wrong') === -1);

  // 沒有任何寫入發生
  assert.strictEqual(mock.state.sets, 0);
  mock.server.close();
});

test('正式環境必須使用 https（除非測試明確允許）', async function () {
  const app = createApp({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'smartlife-redis-')), appToday: TODAY, fugle: { apiKey: '' },
    redis: { url: 'http://example.invalid', token: TOKEN, prefix: 'x:', timeoutMs: 2000, allowInsecure: false }
  });
  await assert.rejects(app.ready, /https/);
});

test('未設定 Redis 時維持檔案模式', async function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartlife-redis-'));
  const app = createApp({ dataDir: dir, appToday: TODAY, fugle: { apiKey: '' } });
  await app.ready;
  assert.strictEqual(app.store.mode, 'file');
  const base = await listen(app.server);
  ok(await request(base, 'POST', '/api/auth/register', { email: 'file@test.com', password: 'password123' }));
  assert.ok(fs.existsSync(path.join(dir, 'system.json')));
  app.server.close();
});

(async function () {
  let failed = 0;
  for (let i = 0; i < tests.length; i++) {
    try {
      await tests[i].fn();
      console.log('  ✓ ' + tests[i].name);
    } catch (e) {
      failed++;
      console.error('  ✗ ' + tests[i].name);
      console.error(e && e.stack ? e.stack : e);
    }
  }
  console.log(failed ? ('Redis 儲存測試失敗：' + failed) : ('Redis 儲存測試全部通過（' + tests.length + '）'));
  process.exit(failed ? 1 : 0);
})();
