'use strict';
// ECPRO 商品比價整合測試：node test/ecpro.js
// 以本機「假 ECPRO 伺服器」（回應結構取自真實 API 的實際回應）驗證：欄位轉換、錯誤處理、快取、節流、與網站整合。
// 不會連到真正的 ECPRO。
process.env.PRODUCT_PROVIDER = 'demo';
process.env.FUGLE_API_KEY = '';
process.env.UPSTASH_REDIS_REST_URL = ''; // 測試一律用檔案模式，避免誤連真實 Redis
process.env.UPSTASH_REDIS_REST_TOKEN = '';
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EcproClient } = require('../server/ecpro/client');
const { createApp } = require('../server/app');

const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// 真實 API 回應的欄位：id, channel, title, price, list_price, url, image, store_domain, updated_at
function offer(o) {
  return Object.assign({
    id: 'momo:1', channel: 'momo', title: '【Lenovo】K3 Pro 便攜式藍芽喇叭', price: 439, list_price: 1299,
    url: 'https://www.momoshop.com.tw/goods/GoodsDetail.jsp?i_code=1', image: 'https://img1.momoshop.com.tw/goodsimg/1.jpg',
    store_domain: null, updated_at: '2026-09-18T20:02:06.134Z'
  }, o || {});
}
const SOURCE = 'ECPRO 電商博士 — 台灣商品比價 https://ecpro.tw/price/';

function startMock() {
  const st = { hits: [], handler: null, logs: [] };
  st.server = http.createServer(function (req, res) {
    const u = new URL(req.url, 'http://x');
    st.hits.push({ path: u.pathname, q: Object.fromEntries(u.searchParams), headers: req.headers });
    const r = st.handler ? st.handler(u) : { status: 200, body: { query: u.searchParams.get('q'), found: 0, offers: [], source: SOURCE } };
    const send = function () {
      res.writeHead(r.status || 200, { 'Content-Type': r.contentType || 'application/json; charset=utf-8' });
      res.end(r.raw !== undefined ? r.raw : JSON.stringify(r.body));
    };
    if (r.delay) setTimeout(send, r.delay); else send();
  });
  return new Promise(function (resolve) {
    st.server.listen(0, '127.0.0.1', function () { st.base = 'http://127.0.0.1:' + st.server.address().port + '/api/v1/'; resolve(st); });
  });
}
function mkClient(mock, extra) {
  const logs = [];
  const c = new EcproClient(Object.assign({ baseUrl: mock.base, timeoutMs: 2000, cacheSeconds: 300, maxPerMin: 30, allowInsecure: true }, extra || {}), { log: function (m) { logs.push(m); } });
  c.logs = logs;
  return c;
}
async function withMock(fn) {
  const mock = await startMock();
  try { await fn(mock); } finally { mock.server.close(); }
}
async function rejects(p, code) {
  try { await p; } catch (e) { assert.strictEqual(e.code, code, '預期錯誤碼 ' + code + '，實際 ' + e.code + ' ' + e.message); return e; }
  assert.fail('預期丟出 ' + code);
}

test('搜尋：只使用 API 實際欄位、送出 q 與 max、不送任何驗證標頭', async function () {
  await withMock(async function (mock) {
    mock.handler = function (u) {
      return { body: { query: u.searchParams.get('q'), found: 3, offers: [
        offer({ id: 'pchome:A', channel: 'pchome', title: 'PChome 喇叭', price: 239, list_price: 239, url: 'https://24h.pchome.com.tw/prod/A', image: null }),
        offer({ id: 'official:site_x.com.tw:喇叭 B', channel: 'official', title: '官網喇叭', price: 300, list_price: 300, url: null, store_domain: 'x.com.tw', updated_at: null }),
        offer()
      ], source: SOURCE } };
    };
    const c = mkClient(mock);
    const r = await c.search({ keyword: '藍牙喇叭', maxPrice: 2000 });
    assert.strictEqual(mock.hits.length, 1);
    assert.strictEqual(mock.hits[0].path, '/api/v1/products');
    assert.strictEqual(mock.hits[0].q.q, '藍牙喇叭');
    assert.strictEqual(mock.hits[0].q.max, '2000');
    assert.ok(!mock.hits[0].headers.authorization && !mock.hits[0].headers['x-api-key'], '公開 API 不應送驗證標頭');
    assert.strictEqual(r.items.length, 3);
    const a = r.items[0], b = r.items[1], m = r.items[2];
    assert.strictEqual(a.platform, 'PChome');
    assert.strictEqual(a.image, null, 'API 沒給圖片就不能補圖片');
    assert.strictEqual(a.listPrice, 239);
    assert.strictEqual(b.platform, '品牌官網（x.com.tw）');
    assert.strictEqual(b.url, null, 'API 沒給連結就不能自行拼網址');
    assert.strictEqual(b.updatedAt, '', '沒有更新時間就不顯示');
    assert.strictEqual(m.shipping, null, '運費 API 沒提供，不得估算');
    assert.strictEqual(m.total, 439);
    assert.strictEqual(m.updatedAt, '2026-09-18T20:02:06.134Z');
    assert.strictEqual(m.offerId, 'momo:1');
    assert.ok(/^ec_[0-9a-f]{14}$/.test(m.id), '收藏用的 id 必須夠短');
    assert.strictEqual(r.meta.source, 'ECPRO 電商博士');
    assert.strictEqual(r.meta.isDemo, false);
    assert.ok(r.meta.queriedAt && r.meta.cached === false);
    // 不帶 max 時不送 max
    mock.hits.length = 0;
    await c.search({ keyword: '另一個', maxPrice: null });
    assert.strictEqual(mock.hits[0].q.max, undefined);
  });
});

test('搜尋：缺少必要欄位的項目被略過；完全不符合預期格式時回報 ECPRO_BAD_FORMAT', async function () {
  await withMock(async function (mock) {
    mock.handler = function () { return { body: { query: 'x', found: 4, offers: [offer(), { id: 'x', channel: 'momo', price: 5 }, offer({ id: 'm:2', price: 'abc' }), null], source: SOURCE } }; };
    const c = mkClient(mock);
    const r = await c.search({ keyword: 'a' });
    assert.strictEqual(r.items.length, 1);
    assert.strictEqual(r.meta.skipped, 3);
    const bad = [
      { raw: '<html>Cloudflare</html>', contentType: 'text/html' },
      { raw: 'not json' },
      { body: ['array'] },
      { body: { query: 'x', found: 2 } },
      { body: { query: 'x', found: 2, offers: 'nope' } },
      { body: { query: 'x', found: 2, offers: [{ foo: 1 }, { bar: 2 }] } }
    ];
    for (let i = 0; i < bad.length; i++) {
      mock.handler = function () { return bad[i]; };
      const e = await rejects(mkClient(mock).search({ keyword: 'zz' + i }), 'ECPRO_BAD_FORMAT');
      assert.ok(/格式/.test(e.message));
    }
  });
});

test('搜尋：查無結果（found 0）與 API 附註', async function () {
  await withMock(async function (mock) {
    mock.handler = function () { return { body: { query: 'zzz', found: 0, offers: [], note: '資料庫尚無此商品，查詢已記錄、之後會補上', source: SOURCE } }; };
    const r = await mkClient(mock).search({ keyword: 'zzz' });
    assert.strictEqual(r.items.length, 0);
    assert.strictEqual(r.meta.found, 0);
    assert.strictEqual(r.meta.apiNote, '資料庫尚無此商品，查詢已記錄、之後會補上');
  });
});

test('跨通路比價：by_channel 與 candidates 轉換、依價格排序', async function () {
  await withMock(async function (mock) {
    const p = offer({ id: 'pchome:A', channel: 'pchome', title: 'P', price: 239 });
    const mo = offer({ id: 'momo:B', channel: 'momo', title: 'M', price: 350 });
    mock.handler = function (u) {
      assert.strictEqual(u.searchParams.get('compare'), '藍牙喇叭');
      assert.strictEqual(u.searchParams.get('q'), null);
      return { body: { query: '藍牙喇叭', found: 3, lowest: p, by_channel: { momo: mo, pchome: p }, candidates: [mo, p, offer({ id: 'momo:C', title: 'C', price: 500 })], source: SOURCE } };
    };
    const r = await mkClient(mock).compare({ keyword: '藍牙喇叭' });
    assert.strictEqual(r.lowest.price, 239);
    assert.deepStrictEqual(r.channels.map(function (c) { return c.channel; }), ['pchome', 'momo']);
    assert.deepStrictEqual(r.candidates.map(function (c) { return c.price; }), [239, 350, 500]);
    mock.handler = function () { return { body: { query: 'x', found: 0, note: '查無', source: SOURCE } }; };
    const e = await mkClient(mock).compare({ keyword: 'x' });
    assert.strictEqual(e.candidates.length, 0);
    assert.strictEqual(e.lowest, null);
    mock.handler = function () { return { body: { query: 'x', found: 5, lowest: null } }; };
    await rejects(mkClient(mock).compare({ keyword: 'y' }), 'ECPRO_BAD_FORMAT');
  });
});

test('歷史價格：history 參數（含空白與中文的 offer_id 會正確編碼）與欄位轉換', async function () {
  await withMock(async function (mock) {
    const id = 'official:site_creatingoutdoor.com.tw:Marshall  Emberton III 藍芽喇叭';
    mock.handler = function (u) {
      assert.strictEqual(u.searchParams.get('history'), id);
      return { body: { summary: { product: 'Marshall', channel: 'official', current_price: 300, lowest_price: 250, lowest_price_date: '2026-11-15', highest_price: 400, is_currently_lowest: false, records: 3, buy_url: 'https://creatingoutdoor.com.tw/p' },
        offer: offer({ id: id, channel: 'official', price: 300, in_stock: 1 }), history: [{ d: '2026-11-15', price: 250 }, { d: '2026-11-24', price: 400 }, { d: 'bad' }, { d: '2026-12-03', price: 300 }], source: SOURCE } };
    };
    const h = await mkClient(mock).history({ offerId: id });
    assert.strictEqual(h.summary.lowestPrice, 250);
    assert.strictEqual(h.summary.lowestPriceDate, '2026-11-15');
    assert.strictEqual(h.summary.isCurrentlyLowest, false);
    assert.strictEqual(h.summary.buyUrl, 'https://creatingoutdoor.com.tw/p');
    assert.strictEqual(h.inStock, true);
    assert.deepStrictEqual(h.history.map(function (x) { return x.price; }), [250, 400, 300]);
    mock.handler = function () { return { status: 404, body: { error: 'offer not found' } }; };
    await rejects(mkClient(mock).history({ offerId: 'nope' }), 'ECPRO_NOT_FOUND');
    mock.handler = function () { return { body: { summary: {}, history: 'x' } }; };
    await rejects(mkClient(mock).history({ offerId: 'bad' }), 'ECPRO_BAD_FORMAT');
  });
});

test('錯誤處理：400／429／5xx／其他狀態／逾時／無法連線，並留下不含關鍵字的診斷日誌', async function () {
  await withMock(async function (mock) {
    const cases = [[400, 'ECPRO_BAD_REQUEST'], [429, 'ECPRO_RATE_LIMITED'], [500, 'ECPRO_SERVER'], [503, 'ECPRO_SERVER'], [418, 'ECPRO_HTTP_ERROR']];
    for (let i = 0; i < cases.length; i++) {
      mock.handler = function () { return { status: cases[i][0], body: { error: 'x' } }; };
      const c = mkClient(mock);
      const e = await rejects(c.search({ keyword: '機密關鍵字' + i }), cases[i][1]);
      assert.ok(e.message.length > 5);
      assert.ok(c.logs.some(function (l) { return l.indexOf('status=' + cases[i][0]) !== -1; }), '應記錄 HTTP 狀態');
      assert.ok(!c.logs.join('').includes('機密關鍵字'), '日誌不得含使用者關鍵字');
    }
    mock.handler = function () { return { delay: 800, body: { found: 0, offers: [] } }; };
    const t = mkClient(mock, { timeoutMs: 200 });
    const e = await rejects(t.search({ keyword: 'slow' }), 'ECPRO_TIMEOUT');
    assert.ok(/逾時/.test(e.message));
    // Windows 上連到已關閉的連接埠不一定立刻回 ECONNREFUSED，改用不存在的主機名讓連線立刻失敗
    const dead = new EcproClient({ baseUrl: 'http://ecpro-unreachable.invalid/api/v1/', timeoutMs: 4000, cacheSeconds: 0, maxPerMin: 30, allowInsecure: true }, { log: function () {} });
    await rejects(dead.search({ keyword: 'x' }), 'ECPRO_UNREACHABLE');
    const sec = new EcproClient({ baseUrl: 'http://example.invalid/api/v1/', timeoutMs: 1000, cacheSeconds: 0, maxPerMin: 30, allowInsecure: false }, { log: function () {} });
    await rejects(sec.search({ keyword: 'x' }), 'ECPRO_CONFIG');
  });
});

test('快取、相同查詢合併與每分鐘請求上限', async function () {
  await withMock(async function (mock) {
    mock.handler = function () { return { delay: 100, body: { query: 'q', found: 1, offers: [offer()], source: SOURCE } }; };
    const c = mkClient(mock, { maxPerMin: 3 });
    const both = await Promise.all([c.search({ keyword: 'a' }), c.search({ keyword: 'a' }), c.search({ keyword: 'a' })]);
    assert.strictEqual(mock.hits.length, 1, '同時發出的相同查詢只會送一次');
    assert.strictEqual(both[0].items.length, 1);
    const again = await c.search({ keyword: 'a' });
    assert.strictEqual(mock.hits.length, 1, '5 分鐘內相同查詢使用快取');
    assert.strictEqual(again.meta.cached, true);
    assert.strictEqual(again.meta.queriedAt, both[0].meta.queriedAt, '快取結果顯示原始查詢時間');
    await c.search({ keyword: 'b' });
    await c.search({ keyword: 'c' });
    await rejects(c.search({ keyword: 'd' }), 'ECPRO_BUSY');
    assert.strictEqual(mock.hits.length, 3);
    // 失敗不快取
    mock.handler = function () { return { status: 500, body: {} }; };
    const f = mkClient(mock);
    await rejects(f.search({ keyword: 'e' }), 'ECPRO_SERVER');
    mock.handler = function () { return { body: { found: 1, offers: [offer()] } }; };
    assert.strictEqual((await f.search({ keyword: 'e' })).items.length, 1);
  });
});

// ---------------- 與網站整合 ----------------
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
        try { json = JSON.parse(text); } catch (e) { /* */ }
        const sc = res.headers['set-cookie'];
        resolve({ status: res.statusCode, json: json, text: text, cookie: sc ? sc[0].split(';')[0] : null });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}
function listen(server) { return new Promise(function (resolve) { server.listen(0, '127.0.0.1', function () { resolve('http://127.0.0.1:' + server.address().port); }); }); }
async function mkApp(mock, mode, extraEcpro) {
  const logs = [];
  const app = createApp({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'smartlife-ecpro-')), appToday: '2026-12-14', fugle: { apiKey: '' },
    providers: { product: { mode: mode, url: '', key: '' } },
    ecpro: Object.assign({ baseUrl: mock.base, timeoutMs: 1500, allowInsecure: true, log: function (m) { logs.push(m); } }, extraEcpro || {})
  });
  const base = await listen(app.server);
  const reg = await request(base, 'POST', '/api/auth/register', { email: 'e' + Date.now() + Math.random() + '@test.com', password: 'password123', displayName: 'e' });
  assert.ok(reg.json && reg.json.ok, reg.text);
  return { app: app, base: base, cookie: reg.cookie, logs: logs, close: function () { app.server.close(); } };
}

test('網站整合：搜尋 API、價格上限再次篩選、手動項目併入、來源標示', async function () {
  await withMock(async function (mock) {
    mock.handler = function (u) {
      // 故意忽略 max，模擬 API 沒有正確過濾：後端與前端仍必須再確認價格
      return { body: { query: u.searchParams.get('q'), found: 3, offers: [offer({ id: 'pchome:A', channel: 'pchome', title: '便宜喇叭', price: 239 }), offer({ id: 'momo:B', title: '中價喇叭', price: 900 }), offer({ id: 'momo:C', title: '貴喇叭', price: 3000 })], source: SOURCE } };
    };
    const s = await mkApp(mock, 'ecpro');
    try {
      await request(s.base, 'POST', '/api/manual-items', { kind: 'product', name: '我記錄的喇叭', platform: '蝦皮', price: 500, shipping: 60 }, s.cookie);
      const r = await request(s.base, 'GET', '/api/compare/products?keyword=' + encodeURIComponent('喇叭') + '&maxPrice=1000&sort=total_asc', undefined, s.cookie);
      assert.ok(r.json.ok, r.text);
      const d = r.json.data;
      assert.strictEqual(mock.hits[0].q.max, '1000');
      assert.deepStrictEqual(d.items.map(function (i) { return i.price; }), [239, 500, 900], '3000 超過上限必須被濾掉，手動項目一併比較');
      assert.strictEqual(d.items[1].via, 'manual');
      assert.strictEqual(d.items[0].via, 'ecpro');
      assert.strictEqual(d.meta.source, 'ECPRO 電商博士');
      assert.strictEqual(d.meta.isDemo, false);
      assert.ok(d.meta.queriedAt);
      const boot = (await request(s.base, 'GET', '/api/bootstrap', undefined, s.cookie)).json.data;
      assert.strictEqual(boot.providers.product.mode, 'ecpro');
      assert.strictEqual(boot.providers.product.isDemo, false);
      assert.strictEqual(boot.providers.product.supportsCompare, true);
      // 收藏 ECPRO 商品（id 與連結長度需符合收藏欄位限制）
      const it = d.items[0];
      const fav = await request(s.base, 'POST', '/api/favorites', { kind: 'product', itemId: it.id, title: it.name, platform: it.platform, total: it.total, detail: it.platform, url: it.url, source: it.source, updatedAt: it.updatedAt, isDemo: false }, s.cookie);
      assert.ok(fav.json.ok, fav.text);
      const again = (await request(s.base, 'GET', '/api/compare/products?keyword=' + encodeURIComponent('喇叭'), undefined, s.cookie)).json.data;
      assert.ok(again.items.some(function (i) { return i.id === it.id && i.favoriteId; }));
    } finally { s.close(); }
  });
});

test('網站整合：跨通路比價與歷史價格端點、錯誤以可辨識的代碼回傳', async function () {
  await withMock(async function (mock) {
    const p = offer({ id: 'pchome:A', channel: 'pchome', title: 'P', price: 239 });
    const mo = offer({ id: 'momo:B', channel: 'momo', title: 'M', price: 350 });
    mock.handler = function (u) {
      if (u.searchParams.get('compare') === 'fail') return { status: 500, body: {} };
      if (u.searchParams.get('compare')) return { body: { query: 'x', found: 2, lowest: p, by_channel: { pchome: p, momo: mo }, candidates: [p, mo], source: SOURCE } };
      if (u.searchParams.get('history')) return { body: { summary: { product: 'P', current_price: 239, lowest_price: 239, highest_price: 239, records: 1 }, offer: p, history: [{ d: '2026-12-03', price: 239 }], source: SOURCE } };
      return { status: 500, body: {} };
    };
    const s = await mkApp(mock, 'ecpro');
    try {
      const c = (await request(s.base, 'GET', '/api/compare/products/compare?keyword=x', undefined, s.cookie)).json.data;
      assert.strictEqual(c.lowest.price, 239);
      assert.deepStrictEqual(c.channels.map(function (x) { return [x.channel, x.diff, x.isLowest]; }), [['pchome', 0, true], ['momo', 111, false]]);
      assert.strictEqual(c.count, 2);
      const capped = (await request(s.base, 'GET', '/api/compare/products/compare?keyword=x&maxPrice=300', undefined, s.cookie)).json.data;
      assert.deepStrictEqual(capped.channels.map(function (x) { return x.channel; }), ['pchome'], '最高價要再篩一次');
      assert.strictEqual(capped.count, 1);
      assert.strictEqual(capped.lowest.price, 239);
      const h = (await request(s.base, 'GET', '/api/compare/products/history?offerId=' + encodeURIComponent('pchome:A'), undefined, s.cookie)).json.data;
      assert.strictEqual(h.history.length, 1);
      assert.strictEqual((await request(s.base, 'GET', '/api/compare/products/compare', undefined, s.cookie)).status, 400);
      assert.strictEqual((await request(s.base, 'GET', '/api/compare/products/history', undefined, s.cookie)).status, 400);
      assert.strictEqual((await request(s.base, 'GET', '/api/compare/products/compare?keyword=x', undefined, null)).status, 401);
      // 搜尋失敗：HTTP 200，但 meta 內有可辨識的錯誤代碼，且手動項目仍保留
      await request(s.base, 'POST', '/api/manual-items', { kind: 'product', name: 'zz手動', platform: '店家', price: 10, shipping: 0 }, s.cookie);
      const bad = (await request(s.base, 'GET', '/api/compare/products?keyword=zz', undefined, s.cookie)).json.data;
      assert.strictEqual(bad.meta.providerErrorCode, 'ECPRO_SERVER');
      assert.ok(/ECPRO/.test(bad.meta.providerError));
      assert.strictEqual(bad.items.length, 1);
      assert.strictEqual(bad.items[0].via, 'manual');
      // 比價失敗：502 與錯誤代碼
      const cmpFail = await request(s.base, 'GET', '/api/compare/products/compare?keyword=fail', undefined, s.cookie);
      assert.strictEqual(cmpFail.status, 502);
      assert.strictEqual(cmpFail.json.error.code, 'ECPRO_SERVER');
      assert.ok(s.logs.length > 0 && !s.logs.join('').includes('fail'), '診斷日誌存在，且不含關鍵字');
    } finally { s.close(); }
  });
});

test('網站整合：每位使用者每分鐘最多 20 次；非 ECPRO 模式不支援跨通路比價且不誤標為 API 即時價格', async function () {
  await withMock(async function (mock) {
    mock.handler = function () { return { body: { query: 'x', found: 1, offers: [offer()], source: SOURCE } }; };
    const s = await mkApp(mock, 'ecpro', { maxPerMin: 1000 });
    try {
      let last = 200;
      for (let i = 0; i < 22; i++) last = (await request(s.base, 'GET', '/api/compare/products?keyword=k' + i, undefined, s.cookie)).status;
      assert.strictEqual(last, 429);
    } finally { s.close(); }
    const hitsBefore = mock.hits.length;
    const d = await mkApp(mock, 'demo');
    try {
      const r = (await request(d.base, 'GET', '/api/compare/products?keyword=' + encodeURIComponent('藍牙耳機'), undefined, d.cookie)).json.data;
      assert.strictEqual(r.meta.isDemo, true);
      assert.ok(r.items.length && r.items.every(function (i) { return i.isDemo; }));
      const c = await request(d.base, 'GET', '/api/compare/products/compare?keyword=x', undefined, d.cookie);
      assert.strictEqual(c.status, 400);
      assert.strictEqual(c.json.error.code, 'COMPARE_UNSUPPORTED');
      assert.strictEqual(mock.hits.length, hitsBefore, '示範模式不應呼叫 ECPRO');
    } finally { d.close(); }
  });
});

test('前端：只呼叫本站 API、含來源標示與必要提示文字', function () {
  const dir = path.join(__dirname, '..', 'public');
  const all = [];
  (function walk(d) { fs.readdirSync(d).forEach(function (f) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (/\.(js|html)$/.test(f)) all.push([p, fs.readFileSync(p, 'utf8')]); }); })(dir);
  all.forEach(function (x) { assert.ok(!/ecpro\.tw\/api/i.test(x[1]), x[0] + ' 不得由瀏覽器直接呼叫 ECPRO API'); });
  const src = fs.readFileSync(path.join(dir, 'js', 'pages', 'shopping_ecpro.js'), 'utf8');
  assert.ok(src.indexOf('價格與庫存可能變動，實際金額請以原購物平台結帳頁為準。') !== -1);
  assert.ok(src.indexOf('https://ecpro.tw') !== -1 && src.indexOf('ECPRO 電商博士') !== -1);
  assert.ok(src.indexOf('不是商品價格的更新時間') !== -1);
  assert.ok(!/保證最低價(?!」)/.test(src.replace('不保證任何商品為最低價', '')), '不得宣稱保證最低價');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.ok(html.indexOf('shopping_ecpro.js') !== -1);
});

(async function main() {
  let failed = 0;
  for (let i = 0; i < tests.length; i++) {
    const t = tests[i];
    try { await t.fn(); console.log('  ✓ ' + t.name); }
    catch (e) { failed++; console.log('  ✗ ' + t.name + '\n      ' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n      ') : e)); }
  }
  console.log('\n' + (tests.length - failed) + '/' + tests.length + ' 通過（ECPRO 商品比價）');
  setTimeout(function () { process.exit(failed ? 1 : 0); }, 100);
})();
