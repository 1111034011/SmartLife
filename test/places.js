'use strict';
/*
 * Google Places 附近餐廳整合測試（本機 mock，不連外網、不寫入店家資料庫）
 */
process.env.PRODUCT_PROVIDER = 'demo';
process.env.FUGLE_API_KEY = '';
process.env.UPSTASH_REDIS_REST_URL = ''; // 測試一律用檔案模式，避免誤連真實 Redis
process.env.UPSTASH_REDIS_REST_TOKEN = '';
process.env.TRAVEL_PROVIDER = 'demo';
process.env.GOOGLE_PLACES_API_KEY = '';

const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { URL } = require('url');
const { createApp } = require('../server/app');
const { PlacesClient } = require('../server/places/client');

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
        resolve({ status: res.statusCode, json: json, text: text, cookie: sc ? sc[0].split(';')[0] : null, headers: res.headers });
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

function createMockPlaces() {
  const state = { calls: 0, lastMask: '', lastKey: '', lastBody: null, mode: 'ok' };
  const server = http.createServer(function (req, res) {
    const chunks = [];
    req.on('data', function (c) { chunks.push(c); });
    req.on('end', function () {
      state.calls++;
      state.lastMask = req.headers['x-goog-fieldmask'] || '';
      state.lastKey = req.headers['x-goog-api-key'] || '';
      try { state.lastBody = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { state.lastBody = null; }
      function json(code, obj) {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      }
      if (state.mode === 'auth') return json(403, { error: { message: 'API key not valid' } });
      if (state.mode === 'quota') return json(429, { error: { message: 'RESOURCE_EXHAUSTED' } });
      if (state.mode === 'empty') return json(200, {});
      if (!state.lastKey || state.lastKey === 'bad') return json(403, { error: { message: 'API key not valid' } });
      json(200, {
        places: [
          {
            id: 'places/ChIJaaa',
            displayName: { text: '校園素食小館', languageCode: 'zh-TW' },
            formattedAddress: '台中市北區三民路一段100號',
            googleMapsUri: 'https://maps.google.com/?cid=1',
            priceLevel: 'PRICE_LEVEL_INEXPENSIVE',
            rating: 4.3,
            userRatingCount: 128,
            location: { latitude: 24.15, longitude: 120.68 }
          },
          {
            id: 'places/ChIJbbb',
            displayName: { text: '北區火鍋店', languageCode: 'zh-TW' },
            formattedAddress: '台中市北區育才路20號',
            googleMapsUri: 'https://maps.google.com/?cid=2',
            priceLevel: 'PRICE_LEVEL_MODERATE',
            rating: 4.1,
            userRatingCount: 86,
            location: { latitude: 24.151, longitude: 120.681 }
          },
          {
            id: 'places/ChIJccc',
            displayName: { text: '   ' },
            formattedAddress: 'x'
          },
          {
            id: 'places/ChIJddd',
            displayName: { text: '便當專賣', languageCode: 'zh-TW' },
            formattedAddress: '台中市北區進化路1號',
            googleMapsUri: 'https://maps.google.com/?cid=3',
            rating: 4.6,
            userRatingCount: 40,
            location: { latitude: 24.152, longitude: 120.682 }
          }
        ]
      });
    });
  });
  return { server: server, state: state };
}

test('PlacesClient：FieldMask、正規化欄位、空結果', async function () {
  const mock = createMockPlaces();
  const base = await listen(mock.server);
  const client = new PlacesClient({
    apiKey: 'test-key', baseUrl: base + '/', timeoutMs: 5000, maxPerMin: 60, allowInsecure: true
  });
  const r = await client.searchRestaurants({ location: '台中科大', keyword: '素食', diet: '素食', priceLevels: ['PRICE_LEVEL_INEXPENSIVE'] });
  assert.ok(mock.state.lastMask.indexOf('places.displayName') !== -1);
  assert.ok(mock.state.lastMask.indexOf('places.priceLevel') !== -1);
  assert.ok(mock.state.lastMask.indexOf('places.googleMapsUri') !== -1);
  assert.strictEqual(mock.state.lastKey, 'test-key');
  assert.strictEqual(mock.state.lastBody.includedType, 'restaurant');
  assert.ok(mock.state.lastBody.textQuery.indexOf('台中科大') !== -1);
  assert.deepStrictEqual(mock.state.lastBody.priceLevels, ['PRICE_LEVEL_INEXPENSIVE']);
  assert.ok(r.count >= 2);
  assert.ok(r.items.every(function (i) { return i.name && i.source === 'Google Places'; }));
  assert.ok(r.items.some(function (i) { return i.priceLevel && i.priceLevel.symbols === '$'; }));
  assert.ok(r.meta.priceLevelNote.indexOf('單一道餐點價格') !== -1);

  mock.state.mode = 'empty';
  const empty = await client.searchRestaurants({ location: '某處', keyword: 'xyz' });
  assert.strictEqual(empty.count, 0);
  mock.server.close();
});

test('PlacesClient：認證失敗不洩漏金鑰', async function () {
  const mock = createMockPlaces();
  const base = await listen(mock.server);
  mock.state.mode = 'auth';
  const client = new PlacesClient({
    apiKey: 'secret-should-not-leak', baseUrl: base + '/', timeoutMs: 5000, allowInsecure: true
  });
  let err;
  try { await client.searchRestaurants({ location: '台北' }); } catch (e) { err = e; }
  assert.ok(err);
  assert.strictEqual(err.code, 'PLACES_AUTH_FAILED');
  assert.ok(String(err.message).indexOf('secret-should-not-leak') === -1);
  mock.server.close();
});

test('HTTP：/api/places/search 代理、未設定金鑰、驗證、不落庫', async function () {
  const mock = createMockPlaces();
  const mockBase = await listen(mock.server);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smartlife-places-'));
  const app = createApp({
    dataDir: tmp, appToday: TODAY,
    fugle: { apiKey: '' },
    places: { apiKey: 'test-key', baseUrl: mockBase + '/', timeoutMs: 5000, maxPerMin: 60, allowInsecure: true }
  });
  const base = await listen(app.server);
  const reg = await request(base, 'POST', '/api/auth/register', { email: 'places@test.com', password: 'password123' });
  ok(reg);
  const cookie = reg.cookie;

  const boot = ok(await request(base, 'GET', '/api/bootstrap', undefined, cookie));
  assert.strictEqual(boot.places.configured, true);
  assert.ok(boot.options.placePriceLevels.length >= 1);

  bad(await request(base, 'POST', '/api/places/search', { keyword: '火鍋' }, cookie), 400);

  const r = ok(await request(base, 'POST', '/api/places/search', {
    location: '台中科技大學', keyword: '便當', diet: '葷食', mealBudget: 100, priceLevel: 'PRICE_LEVEL_INEXPENSIVE'
  }, cookie));
  assert.ok(r.count >= 2);
  assert.strictEqual(r.persistence, 'session_only');
  assert.ok(r.notices.some(function (n) { return n.indexOf('單一道餐點價格') !== -1; }));
  assert.ok(r.items[0].googleMapsUri);
  assert.ok(r.meta.attribution);

  // 確認沒有把 Places 結果寫進使用者 meals
  const meals = ok(await request(base, 'GET', '/api/meals', undefined, cookie));
  assert.strictEqual(meals.totalCount, 0);

  // 回應與 bootstrap 不含金鑰
  assert.ok(JSON.stringify(r).indexOf('test-key') === -1);
  assert.ok(JSON.stringify(boot).indexOf('test-key') === -1);

  app.server.close();
  mock.server.close();

  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'smartlife-places2-'));
  const app2 = createApp({
    dataDir: tmp2, appToday: TODAY, fugle: { apiKey: '' },
    places: { apiKey: '', baseUrl: 'http://127.0.0.1:9/', timeoutMs: 1000, allowInsecure: true }
  });
  const base2 = await listen(app2.server);
  const reg2 = await request(base2, 'POST', '/api/auth/register', { email: 'places2@test.com', password: 'password123' });
  ok(reg2);
  bad(await request(base2, 'POST', '/api/places/search', { location: '台北' }, reg2.cookie), 503, 'PLACES_NOT_CONFIGURED');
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
  console.log(failed ? ('Places 測試失敗：' + failed) : ('Places 測試全部通過（' + tests.length + '）'));
  process.exit(failed ? 1 : 0);
})();
