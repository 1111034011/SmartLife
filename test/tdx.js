'use strict';
/*
 * TDX 交通票價整合測試（本機 mock，不連外網）
 * - Client Credentials Token 快取
 * - 台鐵／高鐵 ODFare
 * - 公路客運 RouteFare/InterCity
 * - 認證失敗、未設定金鑰、住宿 API 已移除
 */
process.env.PRODUCT_PROVIDER = 'demo';
process.env.FUGLE_API_KEY = '';
process.env.UPSTASH_REDIS_REST_URL = ''; // 測試一律用檔案模式，避免誤連真實 Redis
process.env.UPSTASH_REDIS_REST_TOKEN = '';
process.env.TRAVEL_PROVIDER = 'tdx';

const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { URL } = require('url');
const { createApp } = require('../server/app');
const { TdxClient } = require('../server/tdx/client');
const { TdxFares } = require('../server/tdx/fares');

const TODAY = '2026-12-14';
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
function bad(r, status, code) {
  assert.strictEqual(r.status, status, '預期 HTTP ' + status + '，實際 ' + r.status + ' ' + r.text.slice(0, 400));
  if (code) assert.strictEqual(r.json.error.code, code);
  return r.json.error;
}

function createMockTdx() {
  const state = { tokenCalls: 0, dataCalls: 0, lastAuth: '', failAuth: false };
  const server = http.createServer(function (req, res) {
    const u = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    req.on('data', function (c) { chunks.push(c); });
    req.on('end', function () {
      const body = Buffer.concat(chunks).toString('utf8');
      function json(code, obj) {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      }
      if (u.pathname.indexOf('/token') !== -1) {
        state.tokenCalls++;
        if (state.failAuth) return json(401, { error: 'invalid_client' });
        if (body.indexOf('grant_type=client_credentials') === -1) return json(400, { error: 'unsupported_grant' });
        if (body.indexOf('client_id=test-id') === -1 || body.indexOf('client_secret=test-secret') === -1) {
          return json(401, { error: 'invalid_client' });
        }
        return json(200, { access_token: 'mock-token-' + state.tokenCalls, expires_in: 3600, token_type: 'Bearer' });
      }
      const auth = req.headers.authorization || '';
      state.lastAuth = auth;
      if (auth !== 'Bearer mock-token-1' && auth.indexOf('Bearer mock-token-') !== 0) {
        return json(401, { message: 'Valid API Key Required' });
      }
      state.dataCalls++;
      if (u.pathname.indexOf('/v2/Rail/TRA/Station') !== -1) {
        return json(200, [
          { StationID: '1000', StationName: { Zh_tw: '臺北' }, StationAddress: '臺北市' },
          { StationID: '1220', StationName: { Zh_tw: '臺南' }, StationAddress: '臺南市' },
          { StationID: '1100', StationName: { Zh_tw: '臺中' }, StationAddress: '臺中市' }
        ]);
      }
      if (u.pathname.indexOf('/v2/Rail/THSR/Station') !== -1) {
        return json(200, [
          { StationID: 'Taipei', StationName: { Zh_tw: '台北' } },
          { StationID: 'Tainan', StationName: { Zh_tw: '台南' } },
          { StationID: 'Taichung', StationName: { Zh_tw: '台中' } }
        ]);
      }
      if (u.pathname.indexOf('/v2/Rail/TRA/ODFare/') !== -1) {
        return json(200, [{
          OriginStationID: '1000', DestinationStationID: '1220', TravelDistance: 334.5, UpdateTime: '2026-12-01T00:00:00+08:00',
          TrainType: 3,
          Fares: [
            { TicketType: 1, FareClass: 1, Price: 738 },
            { TicketType: 1, FareClass: 3, Price: 369 }
          ]
        }, {
          OriginStationID: '1000', DestinationStationID: '1220', TravelDistance: 334.5, UpdateTime: '2026-12-01T00:00:00+08:00',
          TrainType: 4,
          Fares: [{ TicketType: 1, FareClass: 1, Price: 598 }]
        }]);
      }
      if (u.pathname.indexOf('/v2/Rail/THSR/ODFare/') !== -1) {
        return json(200, [{
          OriginStationID: 'Taipei', DestinationStationID: 'Tainan', TravelDistance: 300, UpdateTime: '2026-12-01T08:00:00+08:00',
          TrainType: 12,
          Fares: [
            { TicketType: 1, FareClass: 1, Price: 1350 },
            { TicketType: 1, FareClass: 2, Price: 1165 }
          ]
        }]);
      }
      if (u.pathname.indexOf('/v2/Bus/RouteFare/InterCity') !== -1) {
        return json(200, [{
          RouteID: '9001', RouteName: { Zh_tw: '台北—台南' }, OperatorName: { Zh_tw: '示範客運' }, UpdateTime: '2026-11-01T00:00:00+08:00',
          ODFares: [{
            OriginStopName: { Zh_tw: '台北轉運站' }, DestinationStopName: { Zh_tw: '台南轉運站' },
            Fares: [{ TicketType: 1, FareClass: 1, Price: 420 }]
          }]
        }, {
          RouteID: 'x', RouteName: { Zh_tw: '無關路線' }, ODFares: []
        }]);
      }
      if (u.pathname.indexOf('/DailyTimetable/') !== -1) {
        return json(200, []);
      }
      json(404, { message: 'not found ' + u.pathname });
    });
  });
  return { server: server, state: state };
}

test('TdxClient：Token 依 expires_in 快取，資料請求帶 Bearer', async function () {
  const mock = createMockTdx();
  const base = await listen(mock.server);
  const client = new TdxClient({
    clientId: 'test-id', clientSecret: 'test-secret',
    tokenUrl: base + '/token', apiBase: base + '/api/basic/',
    timeoutMs: 5000, allowInsecure: true
  });
  assert.strictEqual(client.isConfigured(), true);
  const t1 = await client.getAccessToken(false);
  const t2 = await client.getAccessToken(false);
  assert.strictEqual(t1, t2);
  assert.strictEqual(mock.state.tokenCalls, 1);
  const res = await client.get('v2/Rail/TRA/Station', { cacheSeconds: 60 });
  assert.ok(Array.isArray(res.json) && res.json.length >= 2);
  assert.ok(mock.state.lastAuth.indexOf('Bearer mock-token-') === 0);
  const res2 = await client.get('v2/Rail/TRA/Station', { cacheSeconds: 60 });
  assert.strictEqual(res2.cached, true);
  mock.server.close();
});

test('TdxClient：錯誤金鑰回傳認證失敗（不含 secret）', async function () {
  const mock = createMockTdx();
  const base = await listen(mock.server);
  mock.state.failAuth = true;
  const client = new TdxClient({
    clientId: 'bad', clientSecret: 'bad',
    tokenUrl: base + '/token', apiBase: base + '/api/basic/',
    timeoutMs: 5000, allowInsecure: true
  });
  let err;
  try { await client.getAccessToken(true); } catch (e) { err = e; }
  assert.ok(err);
  assert.strictEqual(err.code, 'TDX_AUTH_FAILED');
  assert.ok(String(err.message).indexOf('bad') === -1);
  assert.ok(String(err.message).indexOf('secret') === -1);
  mock.server.close();
});

test('TdxFares：台鐵／高鐵／公路客運票價欄位', async function () {
  const mock = createMockTdx();
  const base = await listen(mock.server);
  const client = new TdxClient({
    clientId: 'test-id', clientSecret: 'test-secret',
    tokenUrl: base + '/token', apiBase: base + '/api/basic/',
    timeoutMs: 5000, allowInsecure: true
  });
  const fares = new TdxFares(client);
  const r = await fares.search({ origin: '台北', destination: '台南', date: '2026-12-20', mode: 'all', adults: 2 });
  assert.ok(r.items.length >= 3);
  assert.strictEqual(r.source, '交通部 TDX');
  const tra = r.items.filter(function (i) { return i.mode === '台鐵'; });
  const thsr = r.items.filter(function (i) { return i.mode === '高鐵'; });
  const bus = r.items.filter(function (i) { return i.mode === '公路客運'; });
  assert.ok(tra.length >= 1);
  assert.ok(thsr.length >= 1);
  assert.ok(bus.length >= 1);
  assert.strictEqual(tra[0].pricePerPerson, 369); // 排序後最低（孩童）或 598/738 — 應由低到高
  assert.ok(r.items[0].pricePerPerson <= r.items[1].pricePerPerson);
  assert.ok(tra.some(function (i) { return i.ticketType && i.fareClass && i.trainType; }));
  assert.ok(thsr.some(function (i) { return i.url && i.url.indexOf('thsrc') !== -1; }));
  assert.strictEqual(bus[0].url, ''); // 無官方訂票網址時不假造
  assert.ok(bus[0].carrier);
  mock.server.close();
});

test('HTTP：TDX 串接後端 API、住宿 410、未設定金鑰', async function () {
  const mock = createMockTdx();
  const mockBase = await listen(mock.server);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smartlife-tdx-'));
  const app = createApp({
    dataDir: tmp, appToday: TODAY,
    fugle: { apiKey: '' },
    tdx: {
      clientId: 'test-id', clientSecret: 'test-secret',
      tokenUrl: mockBase + '/token', apiBase: mockBase + '/api/basic/',
      timeoutMs: 5000, allowInsecure: true
    },
    providers: { travel: { mode: 'tdx', url: '', key: '' } }
  });
  const base = await listen(app.server);
  const reg = await request(base, 'POST', '/api/auth/register', { email: 'tdx@test.com', password: 'password123' });
  ok(reg);
  const cookie = reg.cookie;
  const boot = ok(await request(base, 'GET', '/api/bootstrap', undefined, cookie));
  assert.strictEqual(boot.providers.travel.mode, 'tdx');
  assert.strictEqual(boot.providers.travel.tdxConfigured, true);

  bad(await request(base, 'GET', '/api/compare/hotels?destination=x&checkIn=2026-12-20&checkOut=2026-12-21&guests=1', undefined, cookie), 410, 'HOTEL_REMOVED');

  const t = ok(await request(base, 'GET',
    '/api/compare/transport?origin=' + encodeURIComponent('台北') +
    '&destination=' + encodeURIComponent('台南') + '&date=2026-12-20&passengers=2&mode=all',
    undefined, cookie));
  assert.ok(t.count >= 3);
  assert.strictEqual(t.meta.isDemo, false);
  assert.ok(String(t.meta.source).indexOf('TDX') !== -1);
  assert.ok(t.items.every(function (i) { return i.isDemo === false && i.via === 'tdx'; }));
  assert.ok(t.items[0].total === t.items[0].pricePerPerson * 2);
  assert.ok(t.disclaimer.indexOf('營運業者') !== -1);

  const onlyBus = ok(await request(base, 'GET',
    '/api/compare/transport?origin=' + encodeURIComponent('台北') +
    '&destination=' + encodeURIComponent('台南') + '&date=2026-12-20&passengers=1&mode=intercity',
    undefined, cookie));
  assert.ok(onlyBus.items.length >= 1 && onlyBus.items.every(function (i) { return i.mode === '公路客運'; }));

  // Token 應被快取（多次查詢不應每次都打 token）
  assert.ok(mock.state.tokenCalls <= 2, 'tokenCalls=' + mock.state.tokenCalls);

  app.server.close();
  mock.server.close();

  // 未設定金鑰
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'smartlife-tdx2-'));
  const app2 = createApp({
    dataDir: tmp2, appToday: TODAY, fugle: { apiKey: '' },
    tdx: { clientId: '', clientSecret: '', tokenUrl: 'http://127.0.0.1:9/token', apiBase: 'http://127.0.0.1:9/', timeoutMs: 1000, allowInsecure: true },
    providers: { travel: { mode: 'tdx', url: '', key: '' } }
  });
  const base2 = await listen(app2.server);
  const reg2 = await request(base2, 'POST', '/api/auth/register', { email: 'tdx2@test.com', password: 'password123' });
  ok(reg2);
  const e = bad(await request(base2, 'GET',
    '/api/compare/transport?origin=' + encodeURIComponent('台北') +
    '&destination=' + encodeURIComponent('台南') + '&date=2026-12-20&passengers=1',
    undefined, reg2.cookie), 503, 'TDX_NOT_CONFIGURED');
  assert.ok(e.message.indexOf('TDX_CLIENT_ID') !== -1);
  app2.server.close();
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
  console.log(failed ? ('TDX 測試失敗：' + failed) : ('TDX 測試全部通過（' + tests.length + '）'));
  process.exit(failed ? 1 : 0);
})();
