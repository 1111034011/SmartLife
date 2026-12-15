'use strict';
/*
 * Google Places API (New) — 後端代理用戶端
 * ------------------------------------------------------------
 * Text Search：POST https://places.googleapis.com/v1/places:searchText
 * 金鑰只從後端環境變數 GOOGLE_PLACES_API_KEY 讀取，絕不回傳前端或寫入日誌。
 * FieldMask 僅要求畫面會用到的欄位，避免不必要費用。
 *
 * 注意：priceLevel 是店家整體價格等級，不是單一道餐點價格。
 */
const http = require('http');
const https = require('https');
const { URL } = require('url');
const { ApiError } = require('../util');

const SOURCE_NAME = 'Google Places';
const SOURCE_URL = 'https://developers.google.com/maps/documentation/places/web-service';
const SEARCH_PATH = 'v1/places:searchText';
const FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.googleMapsUri',
  'places.priceLevel',
  'places.rating',
  'places.userRatingCount',
  'places.location'
].join(',');

const PRICE_LEVELS = {
  PRICE_LEVEL_FREE: { code: 'PRICE_LEVEL_FREE', rank: 0, label: '免費', symbols: '免費' },
  PRICE_LEVEL_INEXPENSIVE: { code: 'PRICE_LEVEL_INEXPENSIVE', rank: 1, label: '較便宜', symbols: '$' },
  PRICE_LEVEL_MODERATE: { code: 'PRICE_LEVEL_MODERATE', rank: 2, label: '中等', symbols: '$$' },
  PRICE_LEVEL_EXPENSIVE: { code: 'PRICE_LEVEL_EXPENSIVE', rank: 3, label: '較貴', symbols: '$$$' },
  PRICE_LEVEL_VERY_EXPENSIVE: { code: 'PRICE_LEVEL_VERY_EXPENSIVE', rank: 4, label: '很貴', symbols: '$$$$' }
};

const MAX_BODY = 2 * 1024 * 1024;

function priceInfo(code) {
  if (!code || !PRICE_LEVELS[code]) return null;
  const p = PRICE_LEVELS[code];
  return { code: p.code, rank: p.rank, label: p.label, symbols: p.symbols };
}

function zhName(displayName) {
  if (!displayName) return '';
  if (typeof displayName === 'string') return displayName.trim();
  return String(displayName.text || displayName.name || '').trim();
}

class PlacesClient {
  // cfg: { apiKey, baseUrl, timeoutMs, maxPerMin, allowInsecure, now }
  constructor(cfg, opts) {
    this.cfg = cfg || {};
    this.log = (opts && opts.log) || function (m) { console.log('[places] ' + m); };
    this.now = function () { return cfg && cfg.now ? cfg.now() : Date.now(); };
    this.reqLog = [];
  }

  isConfigured() {
    return !!(this.cfg.apiKey && String(this.cfg.apiKey).trim());
  }

  describe() {
    return {
      configured: this.isConfigured(),
      source: SOURCE_NAME,
      sourceUrl: SOURCE_URL,
      note: this.isConfigured()
        ? ''
        : '尚未設定後端環境變數 GOOGLE_PLACES_API_KEY，無法搜尋附近餐廳。'
    };
  }

  // params: { location, keyword, diet, priceLevels[], maxResultCount }
  async searchRestaurants(params) {
    if (!this.isConfigured()) {
      throw new ApiError(503, 'PLACES_NOT_CONFIGURED', '尚未設定後端環境變數 GOOGLE_PLACES_API_KEY。請在 Google Cloud 啟用 Places API (New)、建立金鑰後填入 .env 並重啟伺服器。');
    }
    this._throttle();

    const location = String(params.location || '').trim();
    const keyword = String(params.keyword || '').trim();
    const diet = String(params.diet || '').trim();
    const parts = [];
    if (keyword) parts.push(keyword);
    if (diet && diet !== '全部' && diet !== 'all') parts.push(diet);
    parts.push('餐廳');
    if (location) parts.push(location);
    const textQuery = parts.join(' ').replace(/\s+/g, ' ').trim();

    const body = {
      textQuery: textQuery,
      includedType: 'restaurant',
      languageCode: 'zh-TW',
      regionCode: 'TW',
      maxResultCount: Math.max(1, Math.min(20, Number(params.maxResultCount) || 12))
    };
    if (Array.isArray(params.priceLevels) && params.priceLevels.length) {
      body.priceLevels = params.priceLevels.filter(function (c) {
        return c && c !== 'PRICE_LEVEL_FREE' && PRICE_LEVELS[c];
      });
      if (!body.priceLevels.length) delete body.priceLevels;
    }

    const res = await this._post(SEARCH_PATH, body);
    const places = Array.isArray(res.json && res.json.places) ? res.json.places : [];
    const items = [];
    places.forEach(function (p) {
      const name = zhName(p.displayName);
      if (!name) return;
      const id = typeof p.id === 'string' && p.id ? p.id : '';
      const mapsUri = typeof p.googleMapsUri === 'string' && /^https?:\/\//i.test(p.googleMapsUri) ? p.googleMapsUri : '';
      const price = priceInfo(p.priceLevel);
      const loc = p.location && typeof p.location === 'object'
        ? {
          latitude: typeof p.location.latitude === 'number' ? p.location.latitude : null,
          longitude: typeof p.location.longitude === 'number' ? p.location.longitude : null
        }
        : null;
      items.push({
        id: id || ('place_' + name + '_' + (p.formattedAddress || '')).slice(0, 120),
        name: name.slice(0, 120),
        address: typeof p.formattedAddress === 'string' ? p.formattedAddress.slice(0, 300) : '',
        googleMapsUri: mapsUri,
        priceLevel: price,
        rating: typeof p.rating === 'number' && isFinite(p.rating) ? p.rating : null,
        userRatingCount: typeof p.userRatingCount === 'number' && isFinite(p.userRatingCount) ? p.userRatingCount : null,
        location: loc,
        source: SOURCE_NAME
      });
    });

    return {
      items: items,
      count: items.length,
      query: {
        location: location,
        keyword: keyword,
        diet: diet || '',
        priceLevels: body.priceLevels || [],
        textQuery: textQuery
      },
      meta: {
        source: SOURCE_NAME,
        sourceUrl: SOURCE_URL,
        isDemo: false,
        queriedAt: new Date(this.now()).toISOString(),
        attribution: '資料來自 Google Places。地圖與店家資訊請遵守 Google Maps Platform 服務條款與顯示規範。',
        priceLevelNote: 'Google Places 提供的是店家整體價格等級（$～$$$$），不是單一道餐點價格，無法用來確認是否符合「例如 100 元以內」的單餐預算。',
        fieldMask: FIELD_MASK
      }
    };
  }

  _throttle() {
    const now = this.now();
    this.reqLog = this.reqLog.filter(function (t) { return now - t < 60000; });
    const max = Math.max(1, this.cfg.maxPerMin || 30);
    if (this.reqLog.length >= max) {
      throw new ApiError(429, 'PLACES_RATE_LIMITED', '搜尋太頻繁了，請稍候再試（本站每分鐘對外請求有上限）。');
    }
    this.reqLog.push(now);
  }

  _post(path, bodyObj) {
    const self = this;
    const started = Date.now();
    return new Promise(function (resolve, reject) {
      let u;
      try {
        u = new URL(path.replace(/^\//, ''), self.cfg.baseUrl || 'https://places.googleapis.com/');
      } catch (e) {
        return reject(self._fail('config', 0, 0));
      }
      const secure = u.protocol === 'https:';
      if (!secure && !(u.protocol === 'http:' && self.cfg.allowInsecure)) {
        return reject(self._fail('config', 0, 0));
      }
      const payload = JSON.stringify(bodyObj);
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
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          'X-Goog-Api-Key': self.cfg.apiKey,
          'X-Goog-FieldMask': FIELD_MASK,
          Accept: 'application/json',
          'User-Agent': 'SmartLife-student-project (Places API New)'
        }
      }, function (res) {
        const chunks = [];
        let size = 0;
        res.on('data', function (c) {
          size += c.length;
          if (size > MAX_BODY) { req.destroy(); return done(self._fail('bad_response', res.statusCode, Date.now() - started)); }
          chunks.push(c);
        });
        res.on('end', function () {
          const ms = Date.now() - started;
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (e) { /* ignore */ }
          const s = res.statusCode;
          if (s === 401 || s === 403) return done(self._fail('auth', s, ms));
          if (s === 429) return done(self._fail('rate_limited', s, ms));
          if (s === 400) return done(self._fail('bad_request', s, ms, json));
          if (s >= 500) return done(self._fail('server', s, ms));
          if (s < 200 || s >= 300) return done(self._fail('http', s, ms));
          if (!json || typeof json !== 'object') return done(self._fail('bad_response', s, ms));
          // 無結果時 Google 常回 {} 或不含 places，視為成功空陣列
          done(null, { json: json, status: s, ms: ms });
        });
        res.on('error', function () { done(self._fail('network', 0, Date.now() - started)); });
      });
      timer = setTimeout(function () {
        req.destroy();
        done(self._fail('timeout', 0, Date.now() - started));
      }, self.cfg.timeoutMs || 12000);
      req.on('error', function () { done(self._fail('network', 0, Date.now() - started)); });
      req.write(payload);
      req.end();
    });
  }

  _fail(kind, status, ms, json) {
    this.log('診斷：kind=' + kind + ' status=' + (status || 0) + ' ms=' + ms);
    const map = {
      auth: [401, 'PLACES_AUTH_FAILED', 'Google Places 拒絕存取。請確認 GOOGLE_PLACES_API_KEY 正確，且已啟用 Places API (New)、帳單帳戶與金鑰限制設定。'],
      rate_limited: [429, 'PLACES_QUOTA', '已超過 Google Places API 配額或頻率限制，請稍後再試。'],
      bad_request: [502, 'PLACES_BAD_REQUEST', 'Google Places 不接受這個搜尋條件。請調整地點或關鍵字後再試。'],
      timeout: [502, 'PLACES_TIMEOUT', '連線 Google Places 逾時，請稍後再試。'],
      network: [502, 'PLACES_UNREACHABLE', '目前無法連線到 Google Places。'],
      server: [502, 'PLACES_SERVER', 'Google Places 服務暫時異常，請稍後再試。'],
      bad_response: [502, 'PLACES_BAD_FORMAT', 'Google Places 回傳的資料格式無法解析。'],
      http: [502, 'PLACES_HTTP_ERROR', 'Google Places 回應了非預期的狀態（HTTP ' + status + '）。'],
      config: [502, 'PLACES_CONFIG', 'Google Places 連線設定不正確。']
    };
    const m = map[kind] || map.http;
    // 不把 Google 錯誤細節中的金鑰或完整 raw body 回傳前端
    if (kind === 'bad_request' && json && json.error && json.error.message) {
      const msg = String(json.error.message).slice(0, 160);
      if (msg.indexOf('API key') === -1 && msg.indexOf('key') === -1) {
        return new ApiError(m[0], m[1], m[2] + '（' + msg + '）');
      }
    }
    return new ApiError(m[0], m[1], m[2]);
  }
}

module.exports = {
  PlacesClient: PlacesClient,
  SOURCE_NAME: SOURCE_NAME,
  SOURCE_URL: SOURCE_URL,
  PRICE_LEVELS: PRICE_LEVELS,
  FIELD_MASK: FIELD_MASK
};
