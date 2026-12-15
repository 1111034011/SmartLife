'use strict';
/*
 * 交通部 TDX 運輸資料流通服務 — 後端用戶端
 * ------------------------------------------------------------
 * 認證（Client Credentials）：
 *   POST https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token
 *   grant_type=client_credentials + client_id + client_secret
 * 資料 API 一律帶 Authorization: Bearer <access_token>
 *
 * Client ID／Secret 只從後端環境變數讀取，絕不寫入日誌、錯誤訊息或前端回應。
 * Access Token 依 expires_in 快取，到期前 60 秒自動更新；不要每次查詢都重新取 Token。
 */
const http = require('http');
const https = require('https');
const { URL } = require('url');
const { ApiError } = require('../util');

const SOURCE_NAME = '交通部 TDX';
const SOURCE_URL = 'https://tdx.transportdata.tw';
const MAX_BODY = 8 * 1024 * 1024;

class TdxClient {
  // cfg: { clientId, clientSecret, tokenUrl, apiBase, timeoutMs, allowInsecure, now }
  constructor(cfg, opts) {
    this.cfg = cfg || {};
    this.log = (opts && opts.log) || function (m) { console.log('[tdx] ' + m); };
    this.now = function () { return cfg && cfg.now ? cfg.now() : Date.now(); };
    this.token = null;          // { accessToken, expiresAt }
    this.tokenInflight = null;
    this.cache = new Map();
    this.reqLog = [];
  }

  isConfigured() {
    return !!(this.cfg.clientId && this.cfg.clientSecret);
  }

  // ---------- Token ----------
  async getAccessToken(force) {
    if (!this.isConfigured()) {
      throw new ApiError(503, 'TDX_NOT_CONFIGURED', '尚未設定後端環境變數 TDX_CLIENT_ID／TDX_CLIENT_SECRET，無法查詢交通部 TDX 票價。');
    }
    const now = this.now();
    if (!force && this.token && this.token.expiresAt - 60000 > now) return this.token.accessToken;
    if (this.tokenInflight) return this.tokenInflight;
    const self = this;
    this.tokenInflight = this._fetchToken().then(function (t) {
      self.token = t;
      self.tokenInflight = null;
      self.log('Access Token 已更新（約 ' + Math.round((t.expiresAt - self.now()) / 1000) + ' 秒後過期）');
      return t.accessToken;
    }, function (e) {
      self.tokenInflight = null;
      throw e;
    });
    return this.tokenInflight;
  }

  _fetchToken() {
    const self = this;
    const started = Date.now();
    return new Promise(function (resolve, reject) {
      let u;
      try { u = new URL(self.cfg.tokenUrl); } catch (e) { return reject(self._fail('auth', 'config', 0, 0)); }
      const secure = u.protocol === 'https:';
      if (!secure && !(u.protocol === 'http:' && self.cfg.allowInsecure)) return reject(self._fail('auth', 'config', 0, 0));
      const body = 'grant_type=client_credentials&client_id=' + encodeURIComponent(self.cfg.clientId) +
        '&client_secret=' + encodeURIComponent(self.cfg.clientSecret);
      const lib = secure ? https : http;
      let settled = false, timer = null;
      function done(err, val) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        err ? reject(err) : resolve(val);
      }
      const req = lib.request(u, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
          Accept: 'application/json',
          'User-Agent': 'SmartLife-student-project (TDX API)'
        }
      }, function (res) {
        const chunks = [];
        let size = 0;
        res.on('data', function (c) {
          size += c.length;
          if (size > 256 * 1024) { req.destroy(); return done(self._fail('auth', 'bad_response', res.statusCode, Date.now() - started)); }
          chunks.push(c);
        });
        res.on('end', function () {
          const ms = Date.now() - started;
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (e) { /* ignore */ }
          if (res.statusCode === 401 || res.statusCode === 400) {
            return done(self._fail('auth', 'auth', res.statusCode, ms));
          }
          if (res.statusCode === 429) return done(self._fail('auth', 'rate_limited', res.statusCode, ms));
          if (res.statusCode < 200 || res.statusCode >= 300 || !json || typeof json.access_token !== 'string') {
            return done(self._fail('auth', res.statusCode >= 500 ? 'server' : 'bad_response', res.statusCode, ms));
          }
          const expiresIn = typeof json.expires_in === 'number' && json.expires_in > 0 ? json.expires_in : 86400;
          done(null, { accessToken: json.access_token, expiresAt: self.now() + expiresIn * 1000 });
        });
        res.on('error', function () { done(self._fail('auth', 'network', 0, Date.now() - started)); });
      });
      timer = setTimeout(function () { req.destroy(); done(self._fail('auth', 'timeout', 0, Date.now() - started)); }, self.cfg.timeoutMs || 10000);
      req.on('error', function () { done(self._fail('auth', 'network', 0, Date.now() - started)); });
      req.write(body);
      req.end();
    });
  }

  // ---------- Data GET ----------
  // path: 相對 apiBase，例如 'v2/Rail/THSR/Station'
  // opts: { query, cacheSeconds, accept }
  async get(path, opts) {
    opts = opts || {};
    const key = path + '|' + JSON.stringify(opts.query || {});
    const now = this.now();
    const ttl = (opts.cacheSeconds === undefined ? 0 : opts.cacheSeconds) * 1000;
    if (ttl > 0) {
      const hit = this.cache.get(key);
      if (hit && hit.expires > now) return { json: hit.json, cached: true, fetchedAt: hit.fetchedAt, status: 200, headers: hit.headers || {} };
    }
    const token = await this.getAccessToken(false);
    try {
      return await this._getOnce(path, opts, token, key, ttl);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'TDX_UNAUTHORIZED') {
        // Token 可能過期：強制重取一次再試
        const token2 = await this.getAccessToken(true);
        return this._getOnce(path, opts, token2, key, ttl);
      }
      throw e;
    }
  }

  _getOnce(path, opts, token, cacheKey, ttl) {
    const self = this;
    const started = Date.now();
    return new Promise(function (resolve, reject) {
      let u;
      try {
        u = new URL(path.replace(/^\//, ''), self.cfg.apiBase);
        const q = opts.query || {};
        Object.keys(q).forEach(function (k) {
          if (q[k] !== undefined && q[k] !== null && q[k] !== '') u.searchParams.set(k, String(q[k]));
        });
        if (!u.searchParams.has('$format')) u.searchParams.set('$format', 'JSON');
      } catch (e) { return reject(self._fail(path, 'config', 0, 0)); }
      const secure = u.protocol === 'https:';
      if (!secure && !(u.protocol === 'http:' && self.cfg.allowInsecure)) return reject(self._fail(path, 'config', 0, 0));
      const lib = secure ? https : http;
      let settled = false, timer = null;
      function done(err, val) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        err ? reject(err) : resolve(val);
      }
      const req = lib.request(u, {
        method: 'GET',
        headers: {
          Accept: opts.accept || 'application/json',
          Authorization: 'Bearer ' + token,
          'User-Agent': 'SmartLife-student-project (TDX API)'
        }
      }, function (res) {
        const chunks = [];
        let size = 0;
        res.on('data', function (c) {
          size += c.length;
          if (size > MAX_BODY) { req.destroy(); return done(self._fail(path, 'bad_response', res.statusCode, Date.now() - started)); }
          chunks.push(c);
        });
        res.on('end', function () {
          const ms = Date.now() - started;
          const s = res.statusCode;
          const headers = res.headers || {};
          if (s === 401) return done(self._fail(path, 'unauthorized', s, ms));
          if (s === 403) return done(self._fail(path, 'forbidden', s, ms));
          if (s === 404) return done(self._fail(path, 'not_found', s, ms));
          if (s === 429) return done(self._fail(path, 'rate_limited', s, ms));
          if (s === 400) return done(self._fail(path, 'bad_request', s, ms));
          if (s >= 500) return done(self._fail(path, 'server', s, ms));
          if (s < 200 || s >= 300) return done(self._fail(path, 'http', s, ms));
          let json;
          try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
          catch (e) { return done(self._fail(path, 'bad_response', s, ms)); }
          const fetchedAt = self.now();
          if (ttl > 0) {
            if (self.cache.size >= 40) self.cache.delete(self.cache.keys().next().value);
            self.cache.set(cacheKey, { json: json, fetchedAt: fetchedAt, expires: fetchedAt + ttl, headers: { 'last-modified': headers['last-modified'] } });
          }
          done(null, { json: json, cached: false, fetchedAt: fetchedAt, status: s, headers: headers });
        });
        res.on('error', function () { done(self._fail(path, 'network', 0, Date.now() - started)); });
      });
      timer = setTimeout(function () { req.destroy(); done(self._fail(path, 'timeout', 0, Date.now() - started)); }, self.cfg.timeoutMs || 15000);
      req.on('error', function () { done(self._fail(path, 'network', 0, Date.now() - started)); });
      req.end();
    });
  }

  _fail(endpoint, kind, status, ms) {
    // 日誌只記端點別名、狀態與耗時，不含金鑰與 Token
    this.log('診斷：endpoint=' + String(endpoint).slice(0, 80) + ' kind=' + kind + ' status=' + (status || 0) + ' ms=' + ms);
    const map = {
      auth: [401, 'TDX_AUTH_FAILED', 'TDX 認證失敗。請確認後端環境變數 TDX_CLIENT_ID／TDX_CLIENT_SECRET 正確，修正後重新啟動伺服器。'],
      unauthorized: [401, 'TDX_UNAUTHORIZED', 'TDX 拒絕存取（401）。Access Token 可能已失效，系統會自動重試。'],
      forbidden: [403, 'TDX_FORBIDDEN', '目前的 TDX 金鑰沒有權限讀取這項資料（403）。'],
      rate_limited: [429, 'TDX_RATE_LIMITED', '超過 TDX 方案的請求頻率上限（429），請稍候再試。'],
      bad_request: [502, 'TDX_BAD_REQUEST', 'TDX 不接受這個查詢條件（HTTP 400）。'],
      not_found: [404, 'TDX_NOT_FOUND', 'TDX 找不到對應的資料（HTTP 404）。'],
      timeout: [502, 'TDX_TIMEOUT', '連線交通部 TDX 逾時，請稍後再試。'],
      network: [502, 'TDX_UNREACHABLE', '目前無法連線到交通部 TDX。'],
      server: [502, 'TDX_SERVER', '交通部 TDX 服務暫時異常（HTTP ' + status + '），請稍後再試。'],
      bad_response: [502, 'TDX_BAD_FORMAT', 'TDX 回傳的資料格式無法解析。'],
      http: [502, 'TDX_HTTP_ERROR', 'TDX 回應了非預期的狀態（HTTP ' + status + '）。'],
      config: [502, 'TDX_CONFIG', 'TDX 連線設定不正確。']
    };
    const m = map[kind] || map.http;
    return new ApiError(m[0], m[1], m[2]);
  }
}

module.exports = { TdxClient: TdxClient, SOURCE_NAME: SOURCE_NAME, SOURCE_URL: SOURCE_URL };
