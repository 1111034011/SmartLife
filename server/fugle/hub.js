'use strict';
/*
 * Fugle 行情中樞（後端單例）
 * ------------------------------------------------------------
 * - Fugle 金鑰屬於「這台伺服器」，所有使用者共用同一個連線額度，因此由中樞統一連線：
 *     * 一條 WebSocket（wss://api.fugle.tw/marketdata/v1.0/stock/streaming）訂閱 trades 頻道，
 *       訂閱數受 FUGLE_WS_MAX_SUBSCRIPTIONS 限制（免費方案 5 檔）；
 *     * 超出訂閱上限的股票、或 WebSocket 不可用時，改用 REST /intraday/quote/{symbol} 定時查詢，
 *       並以每分鐘請求數上限（FUGLE_REST_MAX_PER_MIN）節流。
 * - 只有「有人正在看股票頁」時才會連線／訂閱（由 SSE 連線登記需求）；沒人看 60 秒後自動斷線。
 * - 金鑰只在 rest.js 的 HTTP 標頭與 WebSocket auth 訊息中使用，不寫入日誌、錯誤訊息或回應。
 * - 休市時間不連 WebSocket，只用 REST 取最近一個交易日的行情。
 */
const EventEmitter = require('events');
const { WsClient } = require('./wsclient');
const rest = require('./rest');

const TZ_MS = 8 * 3600 * 1000;
const LABELS = {
  live: '即時更新中', polling: '定時更新中', closed: '休市／最近行情', waiting: '已連線・等待今日成交',
  disconnected: '連線中斷・顯示最後成功價格', auth_failed: 'API Key 驗證失敗', rate_limited: '已達速率限制・暫停更新',
  forbidden: '方案不支援此行情', not_found: '查無此代號', error: '行情取得失敗', pending: '取得行情中…', no_key: '尚未設定 API Key'
};

function dateStr(ms) { return new Date(ms + TZ_MS).toISOString().slice(0, 10); }
function isSessionOpen(ms) {
  const d = new Date(ms + TZ_MS);
  const dow = d.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  return m >= 8 * 60 + 30 && m <= 13 * 60 + 35;   // 08:30 盤前試撮 ～ 13:30 收盤（含 5 分鐘緩衝）
}
function r2(n) { return Math.round(n * 100) / 100; }
function iso(ms) { return typeof ms === 'number' && isFinite(ms) ? new Date(ms).toISOString() : null; }

class QuoteHub extends EventEmitter {
  constructor(f, opts) {
    super();
    this.setMaxListeners(0);
    this.f = f;
    this.log = (opts && opts.log) || function (m) { console.log('[fugle] ' + m); };
    this.now = function () { return f.now ? f.now() : Date.now(); };
    this.quotes = {};
    this.symbolErrors = {};
    this.watchers = new Map();
    this.firstSeen = {};
    this.seq = 0;
    this.symbolResolver = null;
    this.rest = { state: 'ok', message: '', until: 0, failures: 0, sticky: false };
    this.reqLog = [];
    this.inflight = new Map();
    this.ws = { state: f.wsEnabled ? 'idle' : 'disabled', message: '', client: null, subs: {}, lastMsgAt: 0, lastPingAt: 0, attempts: 0, retryAt: 0, blockedUntil: 0, blockedKind: '', blockSticky: false, blockCount: 0, liveSince: 0, connectedAt: 0, limit: f.wsMaxSubscriptions, limitHitAt: 0, unwantedSince: {} };
    this.timer = null;
    this.lastTouch = 0;
    this.stopped = false;
  }

  isConfigured() { return !!this.f.apiKey; }
  setSymbolResolver(fn) { this.symbolResolver = fn; }

  // ---------- 需求登記 ----------
  watch(clientId, userId, symbols) {
    this.watchers.set(clientId, { userId: userId, symbols: new Set(symbols) });
    symbols.forEach((s) => { if (!this.firstSeen[s]) this.firstSeen[s] = ++this.seq; });
    this._touch();
    this._tick();
  }
  unwatch(clientId) {
    this.watchers.delete(clientId);
    this.lastTouch = this.now();
  }
  userWatchCount(userId) {
    let n = 0;
    this.watchers.forEach((w) => { if (w.userId === userId) n++; });
    return n;
  }
  // 使用者新增／移除追蹤股票或持股後呼叫：重新計算他所有連線的需求（同步新增或取消訂閱）
  syncUser(userId) {
    if (!this.symbolResolver) return;
    let changed = false;
    this.watchers.forEach((w) => {
      if (w.userId !== userId) return;
      const syms = this.symbolResolver(userId);
      w.symbols = new Set(syms);
      syms.forEach((s) => { if (!this.firstSeen[s]) this.firstSeen[s] = ++this.seq; });
      changed = true;
    });
    if (changed) { this._touch(); this._tick(); this.emit('update', { userId: userId, symbols: [] }); }
  }
  _wanted() {
    const count = {};
    this.watchers.forEach((w) => { w.symbols.forEach((s) => { count[s] = (count[s] || 0) + 1; }); });
    return Object.keys(count).sort((a, b) => (count[b] - count[a]) || (this.firstSeen[a] - this.firstSeen[b]));
  }

  // ---------- 排程 ----------
  _touch() { this.lastTouch = this.now(); this._ensureRunning(); }
  _ensureRunning() {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => {
      try { this._tick(); } catch (e) { this.log('排程發生例外（已忽略）'); }
    }, 1000);
    this.timer.unref();
  }
  stop() {
    this.stopped = true;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this._wsClose('stop');
  }
  _tick() {
    if (this.stopped) return;
    const now = this.now();
    const wanted = this._wanted();
    if (wanted.length) this.lastTouch = now;
    if (!wanted.length && this.inflight.size === 0 && now - this.lastTouch > 60000) {
      // 沒有人在看：斷線並停止排程（保留快取）
      this._wsClose('idle');
      this.ws.state = 'idle';
      if (this.timer) { clearInterval(this.timer); this.timer = null; }
      return;
    }
    this._tickWs(now, wanted);
    this._tickRest(now, wanted);
  }

  // ---------- 狀態查詢 ----------
  _wsLive(sym, now) {
    const w = this.ws;
    const s = w.subs[sym];
    return w.state === 'live' && !!s && s.state === 'active' && now - w.lastMsgAt < 90000;
  }
  _restHealthy(now) { return this.rest.state === 'ok' || (this.rest.state === 'degraded' && this.rest.until <= now); }

  feedStatus() {
    const now = this.now();
    const w = this.ws;
    const session = isSessionOpen(now);
    const active = Object.keys(w.subs).filter((s) => w.subs[s].state === 'active').length;
    let level = 'info', text = '';
    if (!this.isConfigured()) { level = 'warn'; text = '尚未設定 Fugle API Key：目前顯示示範價格。請在後端環境變數 FUGLE_API_KEY 設定後重新啟動伺服器。'; }
    else if (this.rest.state === 'auth_failed') { level = 'error'; text = this.rest.message; }
    else if (this.rest.state === 'forbidden') { level = 'error'; text = this.rest.message; }
    else if (this.rest.state === 'rate_limited') { level = 'warn'; text = this.rest.message; }
    else if (!session) { level = 'info'; text = '目前為休市時間，顯示最近一個交易日的行情；開盤後會自動恢復更新。'; }
    else if (w.state === 'live') { level = 'ok'; text = '已連線 Fugle WebSocket 即時行情（訂閱 ' + active + ' / ' + w.limit + ' 檔）。' + (this._overflowCount(now) ? '超出訂閱上限的股票改用定時查詢。' : ''); }
    else if (w.state === 'blocked') { level = 'warn'; text = w.message + '（已停止重試，改用定時查詢）'; }
    else if (w.state === 'connecting' || w.state === 'authenticating') { level = 'info'; text = '正在連線 Fugle 即時行情…'; }
    else if (w.state === 'reconnecting') { level = 'warn'; text = w.message; }
    else if (w.state === 'disabled') { level = 'info'; text = '已停用 WebSocket，使用定時查詢（約每 ' + this.f.pollSeconds + ' 秒）。'; }
    else { level = 'info'; text = '準備連線 Fugle 行情…'; }
    return {
      configured: this.isConfigured(), session: session ? 'open' : 'closed', serverTime: new Date(now).toISOString(), level: level, text: text,
      rest: { state: this.rest.state, message: this.rest.message, resumeAt: this.rest.until > now ? iso(this.rest.until) : null },
      ws: { enabled: !!this.f.wsEnabled, state: w.state, message: w.message, subscribed: active, limit: w.limit, retryAt: w.retryAt > now ? iso(w.retryAt) : null },
      pollSeconds: this.f.pollSeconds
    };
  }
  _overflowCount(now) {
    const w = this.ws;
    return this._wanted().filter((s) => !this._wsLive(s, now) && !(this.symbolErrors[s] && this.symbolErrors[s].kind === 'not_found' && this.symbolErrors[s].until > now)).length;
  }

  decorate(sym) {
    const now = this.now();
    const rec = this.quotes[sym];
    const err = this.symbolErrors[sym];
    const base = { symbol: sym, name: rec ? rec.name : '', price: null, change: null, changePercent: null, referencePrice: null, volume: null, tradeTime: null, updatedAt: null, source: 'fugle', via: null, isTrial: false, halted: false, isRealtime: false, isStale: true, message: '' };
    function out(status, extra) {
      const o = Object.assign(base, extra || {}, { status: status, statusLabel: LABELS[status] });
      o.isRealtime = status === 'live';
      o.isStale = !(status === 'live' || status === 'polling');
      return o;
    }
    if (!this.isConfigured()) return out('no_key', { message: '尚未設定 FUGLE_API_KEY' });
    if (!rec || (rec.price === null && !rec.restAt)) {
      if (err && err.until > now) return out(err.kind === 'not_found' ? 'not_found' : 'error', { message: err.message });
      if (this.rest.state === 'auth_failed') return out('auth_failed', { message: this.rest.message });
      if (this.rest.state === 'forbidden') return out('forbidden', { message: this.rest.message });
      if (this.rest.state === 'rate_limited') return out('rate_limited', { message: this.rest.message });
      if (this.rest.state === 'degraded' && this.rest.failures > 0) return out('error', { message: this.rest.message });
      return out('pending');
    }
    const session = isSessionOpen(now);
    const today = dateStr(now);
    const wsLive = this._wsLive(sym, now);
    const pollFresh = this._restHealthy(now) && rec.receivedAt && now - rec.receivedAt <= Math.max(this.f.pollSeconds * 2500, 45000);
    const dataToday = (rec.tradeDate || rec.restDate) === today;
    let status, message = '';
    if (!session) status = 'closed';
    else if (wsLive || pollFresh) {
      if (!dataToday) { status = 'waiting'; message = '今日尚無成交（尚未開盤、或今日休市），畫面顯示的是前一個交易日的價格。'; }
      else status = wsLive ? 'live' : 'polling';
    } else {
      status = 'disconnected';
      if (this.rest.state === 'auth_failed') { status = 'auth_failed'; message = this.rest.message; }
      else if (this.rest.state === 'forbidden') { status = 'forbidden'; message = this.rest.message; }
      else if (this.rest.state === 'rate_limited') { status = 'rate_limited'; message = this.rest.message; }
      else message = this.ws.state === 'blocked' ? this.ws.message : '無法取得最新行情，畫面顯示的是最後一次成功取得的價格。';
    }
    return out(status, {
      name: rec.name, price: rec.price, change: rec.change, changePercent: rec.changePercent, referencePrice: rec.referencePrice,
      volume: rec.volume, tradeTime: iso(rec.tradeTimeMs), updatedAt: iso(rec.receivedAt), via: rec.via, isTrial: !!rec.isTrial, halted: !!rec.halted,
      message: message || (rec.isTrial ? '目前為試撮價格，非實際成交價。' : (rec.halted ? '此股票目前暫停交易。' : ''))
    });
  }
  peek(symbols) {
    const m = {};
    symbols.forEach((s) => { m[s] = this.decorate(s); });
    return m;
  }

  // 供頁面載入使用：必要時以 REST 補齊（有節流與快取），其餘直接讀快取
  async getQuotes(symbols) {
    this._touch();
    const now = this.now();
    const session = isSessionOpen(now);
    const jobs = [];
    symbols.forEach((s) => {
      const rec = this.quotes[s];
      const err = this.symbolErrors[s];
      if (err && err.until > now) return;
      let need = false;
      if (!rec || rec.restAt == null) need = true;
      else if (!this._wsLive(s, now) && now - rec.restAt >= (session ? 10000 : 600000)) need = true;
      if (need) jobs.push(this._fetch(s).catch(function () { /* 狀態已記錄在 decorate() */ }));
    });
    if (jobs.length) await Promise.all(jobs);
    return this.peek(symbols);
  }

  // ---------- REST ----------
  _restGate(now) {
    if (!this.f.apiKey) return rest.fugleError('config');
    if (this.rest.sticky) return rest.fugleError('auth');
    if (this.rest.until > now && this.rest.state !== 'ok') {
      const kind = this.rest.state === 'rate_limited' ? 'rate_limited' : this.rest.state === 'forbidden' ? 'forbidden' : 'network';
      return rest.fugleError(kind);
    }
    this.reqLog = this.reqLog.filter((t) => now - t < 60000);
    if (this.reqLog.length >= this.f.restMaxPerMin) { const e = rest.fugleError('rate_limited'); e.local = true; return e; }
    return null;
  }
  _fetch(sym) {
    if (this.inflight.has(sym)) return this.inflight.get(sym);
    const gate = this._restGate(this.now());
    if (gate) return Promise.reject(gate);
    this.reqLog.push(this.now());
    const p = rest.fetchQuote(this.f, sym, 8000).then((raw) => {
      this._restOk();
      this._applyRest(sym, raw);
    }, (err) => {
      this._restFail(sym, err);
      throw err;
    }).then(() => { this.inflight.delete(sym); }, (e) => { this.inflight.delete(sym); throw e; });
    this.inflight.set(sym, p);
    return p;
  }
  _restOk() {
    if (this.rest.sticky) return;
    const was = this.rest.state;
    this.rest.state = 'ok'; this.rest.message = ''; this.rest.until = 0; this.rest.failures = 0;
    if (was !== 'ok') { this.log('REST 已恢復'); this.emit('update', { status: true, symbols: [] }); }
  }
  _restFail(sym, err) {
    const now = this.now();
    const kind = err && err.kind ? err.kind : 'network';
    const msg = err && err.message ? err.message : '';
    if (kind === 'auth') {
      this.rest = { state: 'auth_failed', message: msg, until: Infinity, failures: 0, sticky: true };
      this._wsBlock('auth_failed', msg, true);
      this.log('REST 401：API Key 驗證失敗，已停止所有 Fugle 請求（修正 FUGLE_API_KEY 並重啟後才會再試）');
    } else if (kind === 'forbidden') {
      this.rest.state = 'forbidden'; this.rest.message = msg; this.rest.until = now + 15 * 60000;
      this.log('REST 403：沒有權限，15 分鐘後再試');
    } else if (kind === 'rate_limited') {
      if (!err.local) {
        this.rest.state = 'rate_limited'; this.rest.message = msg; this.rest.until = now + (err.retryAfterMs || 60000);
        this.log('REST 429：超過速率限制，暫停查詢');
      }
    } else if (kind === 'not_found') {
      this.symbolErrors[sym] = { kind: 'not_found', message: msg, until: now + 10 * 60000 };
    } else if (kind === 'config') {
      /* 未設定金鑰：不記錄 */
    } else {
      this.rest.failures++;
      this.rest.state = 'degraded'; this.rest.message = msg;
      this.rest.until = now + Math.min(120000, 5000 * Math.pow(2, this.rest.failures - 1));
      this.symbolErrors[sym] = { kind: 'error', message: msg, until: now + 15000 };
    }
    this.emit('update', { status: true, symbols: [sym] });
  }
  _rec(sym) {
    let r = this.quotes[sym];
    if (!r) r = this.quotes[sym] = { symbol: sym, name: '', price: null, change: null, changePercent: null, referencePrice: null, previousClose: null, volume: null, tradeTimeMs: null, tradeDate: '', restDate: '', restAt: null, receivedAt: null, isClose: false, isTrial: false, halted: false, hasRealTrade: false, via: null, officialChange: null, officialChangePercent: null };
    return r;
  }
  _recalc(rec) {
    if (rec.price === null) { rec.change = null; rec.changePercent = null; return; }
    if (rec.referencePrice !== null && rec.referencePrice > 0) {
      rec.change = r2(rec.price - rec.referencePrice);
      rec.changePercent = r2(rec.change / rec.referencePrice * 100);
    } else if (rec.officialChange !== null) { rec.change = rec.officialChange; rec.changePercent = rec.officialChangePercent; }
    else { rec.change = null; rec.changePercent = null; }
  }
  _applyRest(sym, raw) {
    const now = this.now();
    const q = rest.normalizeQuote(raw);
    if (!q || String(q.symbol).toUpperCase() !== sym.toUpperCase()) {
      this.symbolErrors[sym] = { kind: 'error', message: rest.MESSAGES.bad_response, until: now + 30000 };
      return;
    }
    const rec = this._rec(sym);
    rec.name = q.name || rec.name;
    if (q.referencePrice !== null) rec.referencePrice = q.referencePrice;
    rec.previousClose = q.previousClose;
    rec.restAt = now; rec.restDate = q.date; rec.receivedAt = now;
    rec.officialChange = q.officialChange; rec.officialChangePercent = q.officialChangePercent;
    if (q.price !== null && (rec.tradeTimeMs === null || q.priceTimeMs === null || q.priceTimeMs >= rec.tradeTimeMs)) {
      rec.price = q.price; rec.tradeTimeMs = q.priceTimeMs;
      rec.tradeDate = q.priceTimeMs ? dateStr(q.priceTimeMs) : q.date;
      rec.volume = q.volume; rec.isClose = q.isClose; rec.isTrial = q.isTrial; rec.halted = q.halted;
      rec.hasRealTrade = !q.isTrial; rec.via = 'rest';
    }
    this._recalc(rec);
    delete this.symbolErrors[sym];
    this.emit('update', { symbols: [sym] });
  }
  _tickRest(now, wanted) {
    if (!this.f.apiKey || this._restGate(now) || this.inflight.size >= 2) return;
    const session = isSessionOpen(now);
    const today = dateStr(now);
    let best = null, bestOver = -1;
    wanted.forEach((s) => {
      if (this.inflight.has(s)) return;
      const err = this.symbolErrors[s];
      if (err && err.until > now) return;
      const rec = this.quotes[s];
      let over;
      if (!rec || rec.restAt == null) over = 1e12;
      else if (this._wsLive(s, now)) over = (session && rec.restDate !== today) ? now - rec.restAt - 60000 : -1;
      else over = now - rec.restAt - (session ? this.f.pollSeconds * 1000 : 600000);
      if (over >= 0 && over > bestOver) { best = s; bestOver = over; }
    });
    if (best) this._fetch(best).catch(function () { /* 已記錄 */ });
  }

  // ---------- WebSocket ----------
  _wsAllowed(now) {
    return isSessionOpen(now) || isSessionOpen(now + 5 * 60000) || isSessionOpen(now - 5 * 60000);
  }
  _tickWs(now, wanted) {
    const w = this.ws;
    if (!this.f.apiKey) { w.state = 'idle'; return; }
    if (!this.f.wsEnabled) { w.state = 'disabled'; return; }
    if (!wanted.length) { return; }
    if (!this._wsAllowed(now)) {
      if (w.client) this._wsClose('market closed');
      w.state = 'idle'; w.message = '休市中，未連線';
      return;
    }
    if (w.blockedUntil > now) { if (w.state !== 'blocked') w.state = 'blocked'; return; }
    if (w.state === 'blocked') { w.state = 'idle'; w.blockedKind = ''; }
    if (!w.client) {
      if (w.retryAt > now) { w.state = 'reconnecting'; return; }
      this._wsConnect(now);
      return;
    }
    if (w.state === 'live') {
      if (now - w.lastMsgAt > 75000) { this._wsDrop('心跳逾時，連線已中斷'); return; }
      if (now - w.lastPingAt >= 30000) {
        w.lastPingAt = now;
        w.client.send(JSON.stringify({ event: 'ping' }));
      }
      this._reconcileSubs(now, wanted);
    } else if (now - w.connectedAt > 20000) {
      this._wsDrop('連線或驗證逾時');
    }
  }
  _wsConnect(now) {
    const w = this.ws;
    w.state = 'connecting'; w.message = ''; w.subs = {}; w.unwantedSince = {};
    w.connectedAt = now; w.lastMsgAt = now; w.lastPingAt = now;
    let c;
    try { c = new WsClient(this.f.wsUrl, { allowInsecure: !!this.f.allowInsecure }); }
    catch (e) { this._wsBlock('config', 'WebSocket 設定不正確', false, 60 * 60000); return; }
    w.client = c;
    c.on('open', () => {
      if (w.client !== c) return;
      w.state = 'authenticating';
      c.send(JSON.stringify({ event: 'auth', data: { apikey: this.f.apiKey } }));
    });
    c.on('message', (text) => this._onWsMessage(c, text));
    c.on('close', (code, reason, httpStatus) => this._onWsClose(c, code, reason, httpStatus));
    try { c.connect(); } catch (e) { w.client = null; this._wsScheduleRetry(now, '無法建立連線'); }
    this.emit('update', { status: true, symbols: [] });
  }
  _wsClose(why) {
    const w = this.ws;
    const c = w.client;
    w.client = null; w.subs = {};
    if (c) { try { c.close(1000, why); } catch (e) { /* ignore */ } }
  }
  _wsDrop(message) {
    const c = this.ws.client;
    this.ws.client = null;
    if (c) { try { c.terminate(); } catch (e) { /* ignore */ } }
    this._onWsClosed(this.now(), message);
  }
  _wsBlock(kind, message, sticky, ms) {
    const w = this.ws;
    const now = this.now();
    w.blockCount++;
    w.state = 'blocked'; w.blockedKind = kind; w.message = message; w.blockSticky = !!sticky;
    w.blockedUntil = sticky ? Infinity : now + Math.min(30 * 60000, (ms || 120000) * Math.pow(2, Math.min(w.blockCount - 1, 4)));
    const c = w.client;
    w.client = null; w.subs = {};
    if (c) { try { c.terminate(); } catch (e) { /* ignore */ } }
    this.log('WebSocket 已停止重試：' + kind);
    this.emit('update', { status: true, symbols: [] });
  }
  _wsScheduleRetry(now, message) {
    const w = this.ws;
    const wasLongLive = w.liveSince && now - w.liveSince >= 30000;
    w.attempts = wasLongLive ? 1 : w.attempts + 1;
    const base = Math.min(60000, 1000 * Math.pow(2, Math.min(w.attempts - 1, 6)));
    const delay = Math.round(base * (0.8 + Math.random() * 0.4));
    w.retryAt = now + delay;
    w.state = 'reconnecting';
    w.message = message + '，約 ' + Math.ceil(delay / 1000) + ' 秒後自動重新連線';
    w.liveSince = 0;
  }
  _onWsClosed(now, message) {
    if (this.ws.state === 'blocked') return;
    this._wsScheduleRetry(now, message || '連線中斷');
    this.log('WebSocket 連線中斷，排程重連（第 ' + this.ws.attempts + ' 次）');
    this.emit('update', { status: true, symbols: [] });
  }
  _onWsClose(c, code, reason, httpStatus) {
    const w = this.ws;
    if (w.client !== c) return;
    w.client = null; w.subs = {};
    if (w.state === 'blocked') return;
    const r = String(reason || '');
    if (httpStatus === 401 || httpStatus === 403) return this._wsBlock('auth_failed', 'Fugle WebSocket 驗證被拒絕（HTTP ' + httpStatus + '），請檢查 FUGLE_API_KEY。', true);
    if (httpStatus === 404) return this._wsBlock('bad_endpoint', 'Fugle WebSocket 網址不正確（HTTP 404）。', false, 60 * 60000);
    if (code === 1008) return this._wsBlock('too_many_auth', 'Fugle 回報驗證次數過多（1008）。', false, 10 * 60000);
    if (code === 1013) return this._wsBlock('max_connections', 'Fugle 回報 WebSocket 連線數已達方案上限（1013），請關閉其他使用同一把金鑰的連線。', false);
    if (code === 1001 && /plan does not support/i.test(r)) return this._wsBlock('plan_unsupported', '目前的 Fugle 方案不支援即時行情 WebSocket。', false, 30 * 60000);
    this._onWsClosed(this.now(), code === 1001 && /maintenance/i.test(r) ? 'Fugle 服務維護中' : '即時連線中斷');
  }
  _send(obj) { const c = this.ws.client; return c ? c.send(JSON.stringify(obj)) : false; }
  _onWsMessage(c, text) {
    const w = this.ws;
    if (w.client !== c) return;
    const now = this.now();
    w.lastMsgAt = now;
    let msg;
    try { msg = JSON.parse(text); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;
    switch (msg.event) {
      case 'authenticated':
        w.state = 'live'; w.message = ''; w.liveSince = now; w.subs = {}; w.unwantedSince = {};
        this.log('WebSocket 已通過驗證');
        this._reconcileSubs(now, this._wanted());
        this.emit('update', { status: true, symbols: [] });
        break;
      case 'subscribed': {
        const list = Array.isArray(msg.data) ? msg.data : [msg.data];
        list.forEach((d) => {
          if (!d || typeof d.symbol !== 'string') return;
          w.subs[d.symbol] = { state: 'active', id: d.id || null };
        });
        if (w.limitHitAt && now - w.limitHitAt < 3000) w.limit = Math.max(w.limit, Object.keys(w.subs).length);
        this.emit('update', { status: true, symbols: [] });
        break;
      }
      case 'unsubscribed': {
        const list = Array.isArray(msg.data) ? msg.data : [msg.data];
        list.forEach((d) => { if (d && typeof d.symbol === 'string') delete w.subs[d.symbol]; });
        break;
      }
      case 'snapshot':
      case 'data': {
        const d = msg.data;
        const channel = msg.channel || (d && d.channel);
        if (channel === 'trades') this._applyTrade(d, now);
        break;
      }
      case 'error':
        this._onWsError(msg.code, (msg.data && msg.data.message) || msg.message || '');
        break;
      default:
        break; // heartbeat / pong 等：只更新 lastMsgAt
    }
  }
  _onWsError(code, message) {
    const w = this.ws;
    const m = String(message);
    if (code === 1000 && /Invalid authentication/i.test(m)) {
      this.rest = { state: 'auth_failed', message: rest.MESSAGES.auth, until: Infinity, failures: 0, sticky: true };
      this._wsBlock('auth_failed', rest.MESSAGES.auth, true);
    } else if (code === 1000 && /plan does not support/i.test(m)) {
      this._wsBlock('plan_unsupported', '目前的 Fugle 方案不支援即時行情 WebSocket。', false, 30 * 60000);
    } else if (code === 1000) {
      this._wsBlock('auth_conflict', 'Fugle WebSocket 驗證衝突，已停止重試。', false, 10 * 60000);
    } else if (code === 1001) {
      // 訂閱數超過方案上限：記住實際可用數量，超出的股票改用 REST 定時查詢
      w.limitHitAt = this.now();
      Object.keys(w.subs).forEach((s) => { if (w.subs[s].state === 'pending') delete w.subs[s]; });
      w.limit = Object.keys(w.subs).length;
      this.log('WebSocket 訂閱數已達方案上限（' + w.limit + '），其餘股票改用定時查詢');
      this.emit('update', { status: true, symbols: [] });
    } else if (code === 1003 && /Maximum number of connections/i.test(m)) {
      this._wsBlock('max_connections', 'Fugle 回報 WebSocket 連線數已達方案上限，請關閉其他使用同一把金鑰的連線。', false);
    } else if (code === 1004 || code === 1011) {
      this._wsDrop('Fugle 服務暫時異常');
    } else {
      this.log('WebSocket 收到錯誤代碼 ' + code);
    }
  }
  _reconcileSubs(now, wanted) {
    const w = this.ws;
    if (w.state !== 'live') return;
    const cap = Math.max(0, w.limit);
    const desired = wanted.filter((s) => !(this.symbolErrors[s] && this.symbolErrors[s].kind === 'not_found' && this.symbolErrors[s].until > now)).slice(0, cap);
    const desiredSet = {};
    desired.forEach((s) => { desiredSet[s] = true; });
    const needSub = desired.filter((s) => !w.subs[s]);
    const pressure = needSub.length > 0;
    // 先取消不需要的（有新股票要訂閱時立即取消；否則保留 30 秒避免來回切換）
    Object.keys(w.subs).forEach((s) => {
      if (desiredSet[s]) { delete w.unwantedSince[s]; return; }
      if (!w.unwantedSince[s]) w.unwantedSince[s] = now;
      const sub = w.subs[s];
      if (sub.state === 'active' && sub.id && (pressure || now - w.unwantedSince[s] >= 30000)) {
        sub.state = 'unsubscribing';
        this._send({ event: 'unsubscribe', data: { id: sub.id } });
      }
    });
    // 再訂閱新的（不超過上限，也不重複訂閱）
    let used = Object.keys(w.subs).length;
    needSub.forEach((s) => {
      if (used >= cap || w.subs[s]) return;
      w.subs[s] = { state: 'pending', id: null };
      used++;
      this._send({ event: 'subscribe', data: { channel: 'trades', symbol: s } });
    });
  }
  _applyTrade(d, now) {
    if (!d || typeof d.symbol !== 'string' || typeof d.price !== 'number' || !isFinite(d.price)) return;
    if (d.type === 'ODDLOT') return;
    const sym = d.symbol;
    const rec = this._rec(sym);
    const tms = typeof d.time === 'number' ? Math.floor(d.time / 1000) : now;
    const trial = d.isTrial === true;
    const tdate = dateStr(tms);
    if (trial && rec.hasRealTrade && rec.tradeDate === tdate) return;       // 已有正式成交價時，不被試撮價覆蓋
    if (rec.tradeTimeMs !== null && tms < rec.tradeTimeMs && rec.tradeDate === tdate) return; // 亂序的舊資料
    rec.price = d.price; rec.tradeTimeMs = tms; rec.tradeDate = tdate;
    if (typeof d.volume === 'number') rec.volume = d.volume;
    rec.isClose = d.isClose === true; rec.isTrial = trial; rec.hasRealTrade = !trial;
    rec.via = 'ws'; rec.receivedAt = now;
    this._recalc(rec);
    this.emit('update', { symbols: [sym] });
  }
}

// 轉成股票頁組合計算使用的報價格式
function toPortfolioQuote(d) {
  if (!d || d.price === null) return null;
  return {
    price: d.price, source: 'fugle', sourceLabel: 'Fugle 富果行情', updatedAt: d.updatedAt, isDemo: false, manual: false,
    name: d.name, change: d.change, changePercent: d.changePercent, tradeTime: d.tradeTime, status: d.status, statusLabel: d.statusLabel,
    isRealtime: d.isRealtime, isStale: d.isStale, isTrial: d.isTrial, via: d.via, message: d.message
  };
}

module.exports = { QuoteHub: QuoteHub, toPortfolioQuote: toPortfolioQuote, isSessionOpen: isSessionOpen, dateStr: dateStr, LABELS: LABELS };
