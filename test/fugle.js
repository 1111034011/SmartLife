'use strict';
// Fugle 行情整合測試：node test/fugle.js
// 以本機的「假 Fugle 伺服器」（REST + WebSocket）驗證：解析、狀態、錯誤處理、重連、訂閱管理、SSE 推送，
// 以及 API Key 不會出現在任何回應或日誌。完全不會連到真正的 Fugle，也不需要真的金鑰。
process.env.PRODUCT_PROVIDER = 'demo';   // 不使用 .env 的設定，避免測試連到外部
process.env.UPSTASH_REDIS_REST_URL = ''; // 測試一律用檔案模式，避免誤連真實 Redis
process.env.UPSTASH_REDIS_REST_TOKEN = '';
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const frames = require('../server/fugle/frames');
const { QuoteHub } = require('../server/fugle/hub');
const { createApp } = require('../server/app');

const SECRET = 'TEST-FUGLE-KEY-d41d8cd98f00b204e98';
const OP = frames.OP;
const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

// ---- 擷取所有 console 輸出，最後檢查金鑰沒有被印出 ----
const captured = [];
['log', 'error', 'warn', 'info'].forEach(function (k) {
  const orig = console[k];
  console[k] = function () {
    captured.push(Array.prototype.slice.call(arguments).map(String).join(' '));
    orig.apply(console, arguments);
  };
});

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
async function waitFor(fn, ms, label) {
  const end = Date.now() + (ms || 4000);
  for (;;) {
    let v;
    try { v = await fn(); } catch (e) { v = false; }
    if (v) return v;
    if (Date.now() > end) throw new Error('等待逾時：' + (label || fn.toString().slice(0, 80)));
    await sleep(20);
  }
}

// 台北時間 2026-12-14（週一）10:00 = UTC 02:00，盤中；2026-12-13 為週日
const OPEN = Date.UTC(2026, 11, 14, 2, 0, 0);
const SUNDAY = Date.UTC(2026, 11, 13, 2, 0, 0);
const NAMES = { '2330': '台積電', '0050': '元大台灣50', '2454': '聯發科' };

// ---------------- 假 Fugle 伺服器 ----------------
function startMock(clock) {
  const st = {
    restHits: [], rest: {}, restDefault: null, wsConns: [], wsUpgrades: 0, wsReject: 0,
    wsMode: 'normal',       // normal | badauth | planlimit
    subscribeLog: [], unsubscribeLog: [], authLog: [], limit: 99
  };
  function quote(sym, price, o) {
    return Object.assign({
      date: '2026-12-14', type: 'EQUITY', exchange: 'TWSE', market: 'TSE', symbol: sym, name: NAMES[sym] || sym,
      referencePrice: 1000, previousClose: 1000, openPrice: 1000, highPrice: 1100, lowPrice: 990, lastPrice: price,
      lastUpdated: clock.t * 1000, total: { tradeVolume: 1234 }, lastTrade: { price: price, size: 1, time: clock.t * 1000 }
    }, o || {});
  }
  st.quote = quote;
  const server = http.createServer(function (req, res) {
    const u = new URL(req.url, 'http://x');
    const m = /^\/stock\/intraday\/quote\/([^/]+)$/.exec(u.pathname);
    if (!m) { res.writeHead(404); return res.end(); }
    const sym = decodeURIComponent(m[1]);
    st.restHits.push({ symbol: sym, key: req.headers['x-api-key'] });
    let r = st.rest[sym] || st.restDefault;
    if (typeof r === 'function') r = r(sym);
    if (!r) r = { status: 404, body: { statusCode: 404, message: 'Data Not Found' } };
    if (req.headers['x-api-key'] !== SECRET) r = { status: 401, body: { statusCode: 401, message: 'Unauthorized' } };
    const headers = Object.assign({ 'Content-Type': 'application/json' }, r.headers || {});
    res.writeHead(r.status || 200, headers);
    res.end(JSON.stringify(r.body || {}));
  });
  server.on('upgrade', function (req, socket) {
    st.wsUpgrades++;
    if (st.wsReject) { socket.end('HTTP/1.1 ' + st.wsReject + ' Rejected\r\nConnection: close\r\n\r\n'); return; }
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + frames.acceptKey(req.headers['sec-websocket-key']) + '\r\n\r\n');
    const conn = { socket: socket, authed: false, subs: {}, n: 0, closed: false };
    conn.send = function (obj) { if (!socket.destroyed) socket.write(frames.encodeFrame(OP.TEXT, Buffer.from(JSON.stringify(obj)), false)); };
    st.wsConns.push(conn);
    const parser = new frames.FrameParser({ expectMasked: true, maxPayload: 1 << 20 });
    socket.on('data', function (chunk) {
      parser.push(chunk, function (op, payload) {
        let msg;
        try { msg = JSON.parse(payload.toString('utf8')); } catch (e) { return; }
        if (msg.event === 'auth') {
          st.authLog.push(msg.data && msg.data.apikey);
          if (st.wsMode === 'badauth' || !msg.data || msg.data.apikey !== SECRET) {
            conn.send({ event: 'error', data: { message: 'Invalid authentication credentials' }, code: 1000 });
            socket.end(frames.encodeFrame(OP.CLOSE, Buffer.from([0x03, 0xe8]), false));
            return;
          }
          conn.authed = true;
          conn.send({ event: 'authenticated', data: { message: 'Authenticated successfully' } });
        } else if (msg.event === 'subscribe') {
          if (!conn.authed) return;
          const sym = msg.data.symbol;
          st.subscribeLog.push(sym);
          if (Object.keys(conn.subs).length >= st.limit) {
            conn.send({ event: 'error', data: { message: 'Maximum number of subscriptions reached' }, code: 1001 });
            return;
          }
          const id = 'sub-' + (++conn.n);
          conn.subs[sym] = id;
          conn.send({ event: 'subscribed', data: { id: id, channel: msg.data.channel, symbol: sym } });
        } else if (msg.event === 'unsubscribe') {
          const id = msg.data.id;
          Object.keys(conn.subs).forEach(function (s) {
            if (conn.subs[s] === id) { delete conn.subs[s]; st.unsubscribeLog.push(s); conn.send({ event: 'unsubscribed', data: { id: id, symbol: s } }); }
          });
        } else if (msg.event === 'ping') {
          conn.send({ event: 'pong', data: { time: Date.now() } });
        }
      }, function (op, payload) {
        if (op === OP.PING) socket.write(frames.encodeFrame(OP.PONG, payload, false));
        if (op === OP.CLOSE) { try { socket.end(frames.encodeFrame(OP.CLOSE, payload.slice(0, 2), false)); } catch (e) { /* */ } }
      });
    });
    socket.on('close', function () { conn.closed = true; });
    socket.on('error', function () { conn.closed = true; });
  });
  st.server = server;
  st.live = function () { return st.wsConns.filter(function (c) { return !c.closed; }); };
  st.trade = function (sym, price, o) {
    st.live().forEach(function (c) {
      if (!c.subs[sym]) return;
      c.send({ event: 'data', data: Object.assign({ symbol: sym, type: 'EQUITY', exchange: 'TWSE', market: 'TSE', price: price, size: 5, volume: 999, time: clock.t * 1000, id: 1 }, o || {}), channel: 'trades', id: c.subs[sym] });
    });
  };
  st.dropAll = function () { st.live().forEach(function (c) { c.socket.destroy(); }); };
  return new Promise(function (resolve) {
    server.listen(0, '127.0.0.1', function () {
      st.base = 'http://127.0.0.1:' + server.address().port;
      st.restBase = st.base + '/stock/';
      st.wsUrl = 'ws://127.0.0.1:' + server.address().port + '/stock/streaming';
      resolve(st);
    });
  });
}

function mkHub(mock, clock, extra) {
  const logs = [];
  const f = Object.assign({
    apiKey: SECRET, restBase: mock.restBase, wsUrl: mock.wsUrl, wsEnabled: true, wsMaxSubscriptions: 5,
    pollSeconds: 20, restMaxPerMin: 45, allowInsecure: true, now: function () { return clock.t; }
  }, extra || {});
  const hub = new QuoteHub(f, { log: function (m) { logs.push(m); } });
  hub.logs = logs;
  return hub;
}

async function withMock(fn, startTime) {
  const clock = { t: startTime || OPEN };
  const mock = await startMock(clock);
  const hubs = [];
  try {
    await fn(mock, clock, function (extra) { const h = mkHub(mock, clock, extra); hubs.push(h); return h; });
  } finally {
    hubs.forEach(function (h) { h.stop(); });
    mock.dropAll();
    mock.server.close();
  }
}

// ---------------- 測試 ----------------
test('RFC 6455：Sec-WebSocket-Accept 與遮罩影格範例', function () {
  assert.strictEqual(frames.acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  const p = new frames.FrameParser({ expectMasked: true });
  const got = [];
  p.push(Buffer.from([0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58]), function (op, pl) { got.push([op, pl.toString()]); }, function () {});
  assert.deepStrictEqual(got, [[1, 'Hello']]);
  // 分段訊息與逐位元組餵入
  const parts = Buffer.concat([
    Buffer.from([0x01, 0x03]), Buffer.from('Hel'), Buffer.from([0x80, 0x02]), Buffer.from('lo')
  ]);
  const q = new frames.FrameParser({ expectMasked: false });
  const out = [];
  for (let i = 0; i < parts.length; i++) q.push(parts.slice(i, i + 1), function (op, pl) { out.push(pl.toString()); }, function () {});
  assert.deepStrictEqual(out, ['Hello']);
  // 編碼後可被解析（含 200 位元組，使用 16 位元長度）
  const big = 'x'.repeat(200);
  const r = new frames.FrameParser({ expectMasked: true });
  const res = [];
  r.push(frames.encodeFrame(OP.TEXT, big, true), function (op, pl) { res.push(pl.toString()); }, function () {});
  assert.strictEqual(res[0], big);
  assert.throws(function () { new frames.FrameParser({ expectMasked: true }).push(frames.encodeFrame(OP.TEXT, 'a', false), function () {}, function () {}); });
});

test('REST：解析 intraday/quote 欄位、帶 X-API-KEY、微秒時間轉換', async function () {
  await withMock(async function (mock, clock, newHub) {
    mock.rest['2330'] = { body: mock.quote('2330', 1050) };
    const hub = newHub({ wsEnabled: false });
    const q = (await hub.getQuotes(['2330']))['2330'];
    assert.strictEqual(q.price, 1050);
    assert.strictEqual(q.name, '台積電');
    assert.strictEqual(q.change, 50);
    assert.strictEqual(q.changePercent, 5);
    assert.strictEqual(q.tradeTime, new Date(clock.t).toISOString());
    assert.strictEqual(q.source, 'fugle');
    assert.strictEqual(q.via, 'rest');
    assert.strictEqual(q.status, 'polling');
    assert.strictEqual(q.isRealtime, false, 'REST 輪詢不得標示為即時');
    assert.strictEqual(mock.restHits[0].key, SECRET);
    assert.ok(!JSON.stringify(q).includes(SECRET));
  });
});

test('REST：只有 closePrice 的休市資料、無成交價時不編造', async function () {
  await withMock(async function (mock, clock, newHub) {
    mock.rest['2330'] = { body: { date: '2026-12-11', symbol: '2330', name: '台積電', referencePrice: 1000, closePrice: 1010, closeTime: (SUNDAY - 86400000) * 1000, isClose: true } };
    mock.rest['0050'] = { body: { date: '2026-12-14', symbol: '0050', name: '元大台灣50' } };
    const hub = newHub({ wsEnabled: false });
    clock.t = SUNDAY;
    const m = await hub.getQuotes(['2330', '0050']);
    assert.strictEqual(m['2330'].price, 1010);
    assert.strictEqual(m['2330'].status, 'closed');
    assert.strictEqual(m['2330'].isRealtime, false);
    assert.strictEqual(m['0050'].price, null);
  });
});

test('錯誤處理：401 停止所有請求、錯誤訊息不含金鑰', async function () {
  await withMock(async function (mock, clock, newHub) {
    const hub = newHub({ apiKey: 'WRONG-KEY-0000', wsEnabled: false });
    const m = await hub.getQuotes(['2330']);
    assert.strictEqual(m['2330'].status, 'auth_failed');
    assert.ok(/401|API Key/.test(m['2330'].message));
    const hits = mock.restHits.length;
    await hub.getQuotes(['2330', '0050']);
    clock.t += 120000;
    await hub.getQuotes(['2330']);
    assert.strictEqual(mock.restHits.length, hits, '401 後不得繼續重試');
    assert.strictEqual(hub.feedStatus().level, 'error');
    const all = JSON.stringify([m, hub.feedStatus(), hub.logs]);
    assert.ok(!all.includes('WRONG-KEY-0000') && !all.includes(SECRET));
  });
});

test('錯誤處理：429 依 Retry-After 暫停、之後恢復；查無代號只影響該檔', async function () {
  await withMock(async function (mock, clock, newHub) {
    const hub = newHub({ wsEnabled: false });
    mock.rest['2330'] = { status: 429, headers: { 'Retry-After': '30' }, body: { message: 'Rate limit exceeded' } };
    let m = await hub.getQuotes(['2330']);
    assert.strictEqual(m['2330'].status, 'rate_limited');
    const hits = mock.restHits.length;
    await hub.getQuotes(['2330']);
    assert.strictEqual(mock.restHits.length, hits, '暫停期間不得再發請求');
    clock.t += 31000;
    mock.rest['2330'] = { body: mock.quote('2330', 1001) };
    m = await hub.getQuotes(['2330']);
    assert.strictEqual(m['2330'].price, 1001);
    assert.notStrictEqual(m['2330'].status, 'rate_limited');
    // 查無代號
    m = await hub.getQuotes(['9999']);
    assert.strictEqual(m['9999'].status, 'not_found');
    assert.strictEqual(hub.decorate('2330').price, 1001);
    const n = mock.restHits.length;
    await hub.getQuotes(['9999']);
    assert.strictEqual(mock.restHits.length, n, '查無代號短時間內不重複查詢');
  });
});

test('錯誤處理：5xx 與逾時 → 保留最後成功價格並標示連線中斷，恢復後自動更新', async function () {
  await withMock(async function (mock, clock, newHub) {
    const hub = newHub({ wsEnabled: false });
    mock.rest['2330'] = { body: mock.quote('2330', 1020) };
    let q = (await hub.getQuotes(['2330']))['2330'];
    assert.strictEqual(q.status, 'polling');
    const firstUpdated = q.updatedAt;
    clock.t += 60000;
    mock.rest['2330'] = { status: 503, body: {} };
    q = (await hub.getQuotes(['2330']))['2330'];
    assert.strictEqual(q.price, 1020, '失敗時保留最後成功價格');
    assert.strictEqual(q.status, 'disconnected');
    assert.strictEqual(q.isRealtime, false);
    assert.strictEqual(q.isStale, true);
    assert.strictEqual(q.updatedAt, firstUpdated, '更新時間停留在最後成功時間');
    clock.t += 130000;
    mock.rest['2330'] = { body: mock.quote('2330', 1033) };
    q = (await hub.getQuotes(['2330']))['2330'];
    assert.strictEqual(q.price, 1033);
    assert.strictEqual(q.status, 'polling');
  });
});

test('休市：不連 WebSocket、顯示最近行情且不標示即時', async function () {
  await withMock(async function (mock, clock, newHub) {
    clock.t = SUNDAY;
    mock.rest['2330'] = { body: mock.quote('2330', 1010, { date: '2026-12-11' }) };
    const hub = newHub();
    hub.watch('c1', 1, ['2330']);
    const q = (await hub.getQuotes(['2330']))['2330'];
    assert.strictEqual(q.status, 'closed');
    assert.strictEqual(q.statusLabel, '休市／最近行情');
    assert.strictEqual(q.isRealtime, false);
    await sleep(300);
    assert.strictEqual(mock.wsUpgrades, 0, '休市不應建立 WebSocket');
    assert.strictEqual(hub.feedStatus().session, 'closed');
  });
});

test('未設定 API Key：狀態為 no_key，不發出任何外部請求', async function () {
  await withMock(async function (mock, clock, newHub) {
    const hub = newHub({ apiKey: '' });
    hub.watch('c1', 1, ['2330']);
    const q = (await hub.getQuotes(['2330']))['2330'];
    assert.strictEqual(q.status, 'no_key');
    assert.strictEqual(q.statusLabel, '尚未設定 API Key');
    assert.strictEqual(q.price, null);
    await sleep(200);
    assert.strictEqual(mock.restHits.length, 0);
    assert.strictEqual(mock.wsUpgrades, 0);
  });
});

test('WebSocket：先 auth、通過後才訂閱 trades，成交資料推送並標示即時更新中', async function () {
  await withMock(async function (mock, clock, newHub) {
    mock.rest['2330'] = { body: mock.quote('2330', 1000) };
    mock.rest['0050'] = { body: mock.quote('0050', 150, { referencePrice: 150 }) };
    const hub = newHub();
    const updates = [];
    hub.on('update', function (e) { updates.push(e); });
    hub.watch('c1', 1, ['2330', '0050']);
    await waitFor(function () { return mock.subscribeLog.length === 2; }, 4000, '訂閱兩檔');
    assert.deepStrictEqual(mock.authLog, [SECRET], '只送出一次 auth');
    assert.deepStrictEqual(mock.subscribeLog.slice().sort(), ['0050', '2330']);
    mock.trade('2330', 1075);
    await waitFor(function () { return hub.decorate('2330').price === 1075; });
    const q = hub.decorate('2330');
    assert.strictEqual(q.status, 'live');
    assert.strictEqual(q.statusLabel, '即時更新中');
    assert.strictEqual(q.isRealtime, true);
    assert.strictEqual(q.via, 'ws');
    assert.strictEqual(q.change, 75);
    assert.strictEqual(q.changePercent, 7.5);
    assert.ok(updates.some(function (u) { return u.symbols && u.symbols.indexOf('2330') !== -1; }));
    assert.strictEqual(hub.feedStatus().ws.state, 'live');
    assert.strictEqual(hub.feedStatus().ws.subscribed, 2);
    // 試撮價不可覆蓋已有的成交價
    mock.trade('2330', 1999, { isTrial: true });
    await sleep(100);
    assert.strictEqual(hub.decorate('2330').price, 1075);
    // 亂序的舊資料不覆蓋
    mock.trade('2330', 1, { time: (clock.t - 5000) * 1000 });
    await sleep(100);
    assert.strictEqual(hub.decorate('2330').price, 1075);
    // 非 JSON 與未知事件不會讓中樞出錯
    mock.live()[0].send({ event: 'heartbeat', data: { time: 1 } });
    mock.live()[0].socket.write(frames.encodeFrame(OP.TEXT, 'not json', false));
    await sleep(100);
    assert.strictEqual(hub.feedStatus().ws.state, 'live');
  });
});

test('WebSocket：訂閱不重複；新增追蹤股票才訂閱，移除後取消訂閱', async function () {
  await withMock(async function (mock, clock, newHub) {
    ['2330', '0050', '2454'].forEach(function (s) { mock.rest[s] = { body: mock.quote(s, 100) }; });
    const hub = newHub();
    let mine = ['2330'];
    hub.setSymbolResolver(function () { return mine; });
    hub.watch('a', 1, ['2330']);
    hub.watch('b', 2, ['2330']);            // 另一位使用者也看同一檔
    await waitFor(function () { return mock.subscribeLog.length === 1; });
    await sleep(200);
    assert.deepStrictEqual(mock.subscribeLog, ['2330'], '多人同看一檔只訂閱一次');
    mine = ['2330', '2454'];
    hub.syncUser(1);
    await waitFor(function () { return mock.subscribeLog.indexOf('2454') !== -1; });
    assert.strictEqual(mock.subscribeLog.filter(function (s) { return s === '2330'; }).length, 1);
    // 使用者 1 移除 2454：沒有人需要它 → 取消訂閱（有新需求或 30 秒後）
    mine = ['2330'];
    hub.syncUser(1);
    clock.t += 31000;
    await waitFor(function () { return mock.unsubscribeLog.indexOf('2454') !== -1; }, 4000, '取消訂閱 2454');
    assert.strictEqual(mock.unsubscribeLog.indexOf('2330'), -1);
    assert.strictEqual(mock.live().length, 1, '只維持一條 WebSocket 連線');
  });
});

test('WebSocket：斷線後指數退避重連、重新驗證並重新訂閱，且不重複', async function () {
  await withMock(async function (mock, clock, newHub) {
    ['2330', '0050'].forEach(function (s) { mock.rest[s] = { body: mock.quote(s, 100) }; });
    const hub = newHub();
    hub.watch('a', 1, ['2330', '0050']);
    await waitFor(function () { return mock.subscribeLog.length === 2; });
    mock.dropAll();
    await waitFor(function () { return hub.feedStatus().ws.state === 'reconnecting'; }, 4000, '進入重連狀態');
    assert.ok(/自動重新連線/.test(hub.feedStatus().text));
    clock.t += 2500;
    await waitFor(function () { return mock.authLog.length === 2 && mock.subscribeLog.length === 4; }, 6000, '重新驗證並訂閱');
    assert.strictEqual(mock.live().length, 1);
    assert.strictEqual(hub.feedStatus().ws.state, 'live');
    // 連續失敗：退避時間增加
    const before = hub.ws.attempts;
    mock.wsReject = 502;
    mock.dropAll();
    for (let i = 0; i < 3; i++) {
      await waitFor(function () { return hub.ws.state === 'reconnecting' && hub.ws.retryAt > clock.t; }, 4000);
      clock.t = hub.ws.retryAt + 1;
      await sleep(1200);
    }
    assert.ok(hub.ws.attempts >= before + 2);
    assert.ok(hub.ws.retryAt - clock.t >= 1500 || hub.ws.attempts >= 3, '重試間隔應逐步拉長');
  });
});

test('WebSocket：驗證失敗(1000)與握手 401 不會無限重試，並改用 REST 的錯誤狀態', async function () {
  await withMock(async function (mock, clock, newHub) {
    mock.wsMode = 'badauth';
    mock.rest['2330'] = { body: mock.quote('2330', 100) };
    const hub = newHub();
    hub.watch('a', 1, ['2330']);
    await waitFor(function () { return hub.ws.state === 'blocked'; }, 4000, 'WS 被封鎖');
    const n = mock.wsUpgrades;
    clock.t += 3600000;
    await sleep(2500);
    assert.strictEqual(mock.wsUpgrades, n, '驗證失敗後不得持續重連');
    assert.strictEqual(hub.rest.state, 'auth_failed');
    assert.strictEqual(hub.decorate('2330').status === 'auth_failed' || hub.decorate('2330').status === 'pending' || hub.decorate('2330').status === 'disconnected', true);
    assert.ok(!JSON.stringify([hub.logs, hub.feedStatus()]).includes(SECRET));
  });
  await withMock(async function (mock, clock, newHub) {
    mock.wsReject = 401;
    const hub = newHub();
    hub.watch('a', 1, ['2330']);
    await waitFor(function () { return hub.ws.state === 'blocked'; }, 4000);
    assert.ok(/驗證被拒絕/.test(hub.feedStatus().ws.message));
    const n = mock.wsUpgrades;
    clock.t += 3600000;
    await sleep(2200);
    assert.strictEqual(mock.wsUpgrades, n);
  });
});

test('WebSocket：訂閱數超過方案上限(1001) → 超出的股票改用 REST 定時更新', async function () {
  await withMock(async function (mock, clock, newHub) {
    mock.limit = 1;
    ['2330', '0050'].forEach(function (s) { mock.rest[s] = { body: mock.quote(s, 100 + s.length) }; });
    const hub = newHub({ wsMaxSubscriptions: 5 });
    hub.watch('a', 1, ['2330', '0050']);
    await waitFor(function () { return hub.ws.limit === 1 && Object.keys(hub.ws.subs).length === 1; }, 4000, '偵測到上限');
    const restSym = ['2330', '0050'].filter(function (s) { return !hub.ws.subs[s]; })[0];
    assert.ok(restSym);
    // 觸發 WS 股票即時、另一檔走 REST
    const wsSym = Object.keys(hub.ws.subs)[0];
    mock.trade(wsSym, 123);
    await waitFor(function () { return hub.decorate(wsSym).status === 'live'; });
    const hitsOf = function () { return mock.restHits.filter(function (h) { return h.symbol === restSym; }).length; };
    await waitFor(function () { return hitsOf() >= 1; }, 4000, 'REST 先取得超出的股票');
    const h0 = hitsOf();
    clock.t += 25000;
    await waitFor(function () { return hitsOf() > h0; }, 4000, 'REST 輪詢超出的股票');
    assert.strictEqual(hub.decorate(restSym).status, 'polling');
    assert.strictEqual(hub.decorate(restSym).isRealtime, false);
  });
});

test('WebSocket 停用（FUGLE_WS_ENABLED=false）：只用 REST，且每分鐘請求數受限', async function () {
  await withMock(async function (mock, clock, newHub) {
    mock.restDefault = function (sym) { return { body: mock.quote(sym, 100) }; };
    const hub = newHub({ wsEnabled: false, restMaxPerMin: 3 });
    for (let i = 0; i < 8; i++) { await hub.getQuotes(['A' + i]).catch(function () {}); }
    assert.ok(mock.restHits.length <= 3, '超過每分鐘上限的請求必須被擋下，實際 ' + mock.restHits.length);
    assert.strictEqual(mock.wsUpgrades, 0);
    assert.strictEqual(hub.feedStatus().ws.state, 'disabled');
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
function listen(server) {
  return new Promise(function (resolve) { server.listen(0, '127.0.0.1', function () { resolve('http://127.0.0.1:' + server.address().port); }); });
}
function openSse(base, cookie) {
  return new Promise(function (resolve, reject) {
    const req = http.get(new URL('/api/stocks/stream', base), { headers: { Cookie: cookie } }, function (res) {
      const s = { status: res.statusCode, headers: res.headers, raw: '', events: [], req: req, res: res };
      res.setEncoding('utf8');
      res.on('data', function (d) {
        s.raw += d;
        const parts = s.raw.split('\n\n');
        s.events = parts.slice(0, -1).map(function (blk) {
          const ev = {};
          blk.split('\n').forEach(function (l) {
            if (l.indexOf('event: ') === 0) ev.event = l.slice(7);
            else if (l.indexOf('data: ') === 0) ev.data = JSON.parse(l.slice(6));
          });
          return ev;
        }).filter(function (e) { return e.event; });
      });
      resolve(s);
    });
    req.on('error', reject);
  });
}
async function mkApp(mock, clock, fugle) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smartlife-fugle-'));
  const app = createApp({
    dataDir: tmp, appToday: '2026-12-14',
    fugle: Object.assign({ apiKey: SECRET, restBase: mock.restBase, wsUrl: mock.wsUrl, allowInsecure: true, now: function () { return clock.t; } }, fugle || {})
  });
  const base = await listen(app.server);
  const reg = await request(base, 'POST', '/api/auth/register', { email: 'f' + Date.now() + '@test.com', password: 'password123', displayName: 'f' });
  assert.ok(reg.json && reg.json.ok, '註冊失敗 ' + reg.text);
  return { app: app, base: base, cookie: reg.cookie, close: function () { app.server.close(); } };
}

test('網站整合：持股市值與未實現損益由後端以 Fugle 價格計算；API 回應不含金鑰', async function () {
  await withMock(async function (mock, clock) {
    mock.rest['2330'] = { body: mock.quote('2330', 1050) };
    mock.rest['2454'] = { body: mock.quote('2454', 1200) };
    const s = await mkApp(mock, clock);
    try {
      const body = { symbol: '2330', date: '2026-11-01', type: 'buy', shares: 100, price: 1000, fee: 100 };
      const t = await request(s.base, 'POST', '/api/stocks/trades', body, s.cookie);
      assert.ok(t.json.ok, t.text);
      await request(s.base, 'POST', '/api/stocks/watchlist', { symbol: '2454' }, s.cookie);
      const r = await request(s.base, 'GET', '/api/stocks/portfolio', undefined, s.cookie);
      const p = r.json.data;
      const h = p.holdings[0];
      assert.strictEqual(h.price, 1050);
      assert.strictEqual(h.quote.source, 'fugle');
      assert.strictEqual(h.marketValue, 105000);                 // 100 股 × 1050
      assert.strictEqual(h.cost, 100100);                        // 100×1000 + 手續費 100
      assert.strictEqual(h.unrealizedPnl, 4900);                 // 市值 − 成本
      assert.strictEqual(h.displayName, '台積電');
      assert.strictEqual(h.info.status, 'polling');
      assert.strictEqual(p.priceInfo.usesDemo, false);
      assert.strictEqual(p.priceInfo.usesFugle, true);
      assert.strictEqual(p.watchlist[0].price, 1200);
      assert.ok(p.priceInfo.feed && p.priceInfo.feed.configured);
      // 所有可能的 API 回應都不得含金鑰
      const urls = ['/api/bootstrap', '/api/stocks/feed', '/api/dashboard', '/api/stocks/trades'];
      for (let i = 0; i < urls.length; i++) {
        const x = await request(s.base, 'GET', urls[i], undefined, s.cookie);
        assert.ok(x.status === 200, urls[i] + ' ' + x.status);
        assert.ok(x.text.indexOf(SECRET) === -1, urls[i] + ' 含有金鑰');
      }
      assert.ok(r.text.indexOf(SECRET) === -1);
      const boot = (await request(s.base, 'GET', '/api/bootstrap', undefined, s.cookie)).json.data;
      assert.strictEqual(boot.providers.stock.mode, 'fugle');
      assert.strictEqual(boot.providers.stock.realtime, true);
      assert.strictEqual(boot.providers.stock.isDemo, false);
    } finally { s.close(); }
  });
});

test('網站整合：SSE 即時推送、新增／移除追蹤股票同步訂閱、關閉後釋放需求', async function () {
  await withMock(async function (mock, clock) {
    ['2330', '0050'].forEach(function (sym) { mock.rest[sym] = { body: mock.quote(sym, 1000) }; });
    const s = await mkApp(mock, clock);
    try {
      await request(s.base, 'POST', '/api/stocks/trades', { symbol: '2330', date: '2026-11-01', type: 'buy', shares: 1000, price: 900, fee: 0 }, s.cookie);
      const sse = await openSse(s.base, s.cookie);
      assert.strictEqual(sse.status, 200);
      assert.ok(/text\/event-stream/.test(sse.headers['content-type']));
      await waitFor(function () { return sse.events.length >= 1; }, 4000, '收到初始 portfolio');
      assert.strictEqual(sse.events[0].event, 'portfolio');
      await waitFor(function () { return mock.subscribeLog.indexOf('2330') !== -1; }, 4000, '訂閱持股');
      mock.trade('2330', 1088);
      await waitFor(function () {
        const e = sse.events[sse.events.length - 1];
        return e && e.data.holdings[0].price === 1088 && e.data.holdings[0].info.status === 'live';
      }, 4000, '推送最新價');
      const last = sse.events[sse.events.length - 1].data;
      assert.strictEqual(last.holdings[0].marketValue, 1088000);
      assert.strictEqual(last.holdings[0].unrealizedPnl, 188000);
      assert.strictEqual(last.holdings[0].quote.isRealtime, true);
      // 新增觀察股票 → 自動訂閱
      const add = await request(s.base, 'POST', '/api/stocks/watchlist', { symbol: '0050' }, s.cookie);
      assert.ok(add.json.ok, add.text);
      await waitFor(function () { return mock.subscribeLog.indexOf('0050') !== -1; }, 4000, '訂閱新增的 0050');
      const wl = (await request(s.base, 'GET', '/api/stocks/portfolio', undefined, s.cookie)).json.data.watchlist[0];
      // 移除後，需求消失
      const del = await request(s.base, 'DELETE', '/api/stocks/watchlist/' + wl.id, undefined, s.cookie);
      assert.ok(del.json.ok, del.text);
      assert.deepStrictEqual(s.app.quotes._wanted(), ['2330']);
      assert.ok(sse.raw.indexOf(SECRET) === -1, 'SSE 串流不得含金鑰');
      sse.req.abort();
      await waitFor(function () { return s.app.quotes.userWatchCount(1) === 0 && s.app.quotes._wanted().length === 0; }, 3000, '關閉串流後釋放需求');
    } finally { s.close(); }
  });
});

test('網站整合：未設定金鑰時 SSE 回 409、頁面仍可取得示範價格並明確標示', async function () {
  await withMock(async function (mock, clock) {
    const s = await mkApp(mock, clock, { apiKey: '' });
    try {
      await request(s.base, 'POST', '/api/stocks/trades', { symbol: '2330', date: '2026-11-01', type: 'buy', shares: 100, price: 1000, fee: 0 }, s.cookie);
      const st = await request(s.base, 'GET', '/api/stocks/stream', undefined, s.cookie);
      assert.strictEqual(st.status, 409);
      assert.strictEqual(st.json.error.code, 'REALTIME_UNAVAILABLE');
      const p = (await request(s.base, 'GET', '/api/stocks/portfolio', undefined, s.cookie)).json.data;
      assert.strictEqual(p.holdings[0].quote.isDemo, true);
      assert.strictEqual(p.priceInfo.usesDemo, true);
      const feed = (await request(s.base, 'GET', '/api/stocks/feed', undefined, s.cookie)).json.data;
      assert.strictEqual(feed.configured, false);
      assert.strictEqual(feed.feed.level, 'warn');
      assert.strictEqual(mock.restHits.length, 0);
      const un = await request(s.base, 'GET', '/api/stocks/stream', undefined, null);
      assert.strictEqual(un.status, 401);
    } finally { s.close(); }
  });
});

test('網站整合：API 失敗時頁面資料仍存在（保留最後價格＋明確狀態），單檔錯誤不影響其他股票', async function () {
  await withMock(async function (mock, clock) {
    mock.rest['2330'] = { body: mock.quote('2330', 1000) };
    const s = await mkApp(mock, clock, { wsEnabled: false });
    try {
      await request(s.base, 'POST', '/api/stocks/trades', { symbol: '2330', date: '2026-11-01', type: 'buy', shares: 10, price: 900, fee: 0 }, s.cookie);
      await request(s.base, 'POST', '/api/stocks/trades', { symbol: '9999', date: '2026-11-01', type: 'buy', shares: 10, price: 50, fee: 0 }, s.cookie);
      let p = (await request(s.base, 'GET', '/api/stocks/portfolio', undefined, s.cookie)).json.data;
      const bad = p.holdings.filter(function (h) { return h.symbol === '9999'; })[0];
      assert.strictEqual(bad.price, null);
      assert.strictEqual(bad.info.status, 'not_found');
      assert.ok(bad.info.message.length > 0);
      assert.strictEqual(p.totals.unpricedCount, 1);
      // Fugle 故障
      clock.t += 120000;
      mock.rest['2330'] = { status: 500, body: {} };
      p = (await request(s.base, 'GET', '/api/stocks/portfolio', undefined, s.cookie)).json.data;
      const good = p.holdings.filter(function (h) { return h.symbol === '2330'; })[0];
      assert.strictEqual(good.price, 1000);
      assert.strictEqual(good.info.status, 'disconnected');
      assert.strictEqual(good.quote.isRealtime, false);
    } finally { s.close(); }
  });
});

test('安全：所有輸出（console 與日誌）都不含 API Key', function () {
  const hit = captured.filter(function (l) { return l.indexOf(SECRET) !== -1; });
  assert.strictEqual(hit.length, 0, '日誌含有金鑰：' + hit.slice(0, 2).join(' | '));
  // 原始碼：金鑰只能由後端讀取，前端與公開設定檔不得出現 FUGLE_API_KEY 的值或呼叫 Fugle
  const pub = path.join(__dirname, '..', 'public');
  (function walk(dir) {
    fs.readdirSync(dir).forEach(function (f) {
      const p = path.join(dir, f);
      if (fs.statSync(p).isDirectory()) return walk(p);
      const txt = fs.readFileSync(p, 'utf8');
      assert.ok(!/api\.fugle\.tw/.test(txt), p + ' 不得直接呼叫 Fugle');
      assert.ok(!/X-API-KEY/i.test(txt), p + ' 不得含 X-API-KEY');
    });
  })(pub);
  const gi = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8').split(/\r?\n/);
  assert.ok(gi.indexOf('.env') !== -1);
  const ex = fs.readFileSync(path.join(__dirname, '..', '.env.example'), 'utf8').split(/\r?\n/);
  assert.ok(ex.indexOf('FUGLE_API_KEY=') !== -1, '.env.example 只能有空白的 FUGLE_API_KEY=');
});

module.exports = { startMock: startMock, SECRET: SECRET };
if (require.main === module) (async function main() {
  let failed = 0;
  for (let i = 0; i < tests.length; i++) {
    const t = tests[i];
    try { await t.fn(); console.log('  ✓ ' + t.name); }
    catch (e) { failed++; console.log('  ✗ ' + t.name + '\n      ' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n      ') : e)); }
  }
  console.log('\n' + (tests.length - failed) + '/' + tests.length + ' 通過（Fugle 整合）');
  setTimeout(function () { process.exit(failed ? 1 : 0); }, 100);
})();
