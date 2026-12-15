'use strict';
/*
 * ECPRO 電商博士 商品比價 API 用戶端（只在後端執行）
 * ------------------------------------------------------------
 * 端點（公開、免 API Key，因此不送任何驗證標頭）：
 *   GET https://ecpro.tw/api/v1/products?q=關鍵字&max=最高價   商品搜尋，價格由低到高
 *   GET https://ecpro.tw/api/v1/products?compare=關鍵字         跨通路比價
 *   GET https://ecpro.tw/api/v1/products?history=offer_id       歷史價格
 *
 * 官方文件沒有列出回應欄位（OpenAPI 也沒收錄 /products），以下欄位是實際呼叫 API 後觀察到的結構：
 *   搜尋  { query, found, offers:[offer], note?, source }
 *   比價  { query, found, lowest:offer, by_channel:{ <channel>:offer }, candidates:[offer], note?, source }
 *   歷史  { summary:{product,channel,current_price,lowest_price,lowest_price_date,highest_price,
 *                    is_currently_lowest,records,buy_url}, offer:{…, in_stock}, history:[{d,price}], source }
 *   offer { id, channel, title, price, list_price, url, image, store_domain, updated_at }
 *   錯誤  HTTP 400 { error:"q required", usage }、HTTP 404 { error:"offer not found" }
 * 解析時只採用「實際存在且型別正確」的欄位；缺少的欄位保持 null，不補假資料。
 * 回應與預期不符時丟出 ECPRO_BAD_FORMAT，並在日誌留下不含機密、不含使用者關鍵字的診斷資訊。
 */
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { ApiError } = require('../util');

const SOURCE_NAME = 'ECPRO 電商博士';
const SOURCE_URL = 'https://ecpro.tw';
// 只對「實際觀察到」的通路代碼提供顯示名稱；其他代碼原樣顯示，不猜測
const CHANNEL_LABELS = { momo: 'momo', pchome: 'PChome', official: '品牌官網' };

const MAX_BODY = 2 * 1024 * 1024;

function md5(s) { return crypto.createHash('md5').update(s).digest('hex'); }
function isNum(n) { return typeof n === 'number' && isFinite(n); }
function str(v, max) { return typeof v === 'string' && v.trim() ? v.trim().slice(0, max || 300) : null; }
function httpUrl(v) {
  if (typeof v !== 'string' || v.length > 2000 || !/^https?:\/\//i.test(v)) return null;
  try { new URL(v); return v; } catch (e) { return null; }
}
function isoDate(v) {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return isNaN(t) ? null : new Date(t).toISOString();
}

function channelLabel(channel, storeDomain) {
  const base = CHANNEL_LABELS[channel] || channel || '未知通路';
  return channel === 'official' && storeDomain ? base + '（' + storeDomain + '）' : base;
}

// 單一 offer → 專案內部商品格式；缺少必要欄位（名稱、價格、通路）時回傳 null
function normalizeOffer(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const title = str(o.title, 200);
  const channel = str(o.channel, 40);
  if (!title || !channel || !isNum(o.price) || o.price < 0) return null;
  const offerId = str(o.id, 300);
  const url = httpUrl(o.url);
  const storeDomain = str(o.store_domain, 100);
  return {
    id: 'ec_' + md5(offerId || [channel, title, url || ''].join('|')).slice(0, 14),
    offerId: offerId,
    kind: 'product',
    name: title,
    channel: channel,
    platform: channelLabel(channel, storeDomain),
    storeDomain: storeDomain,
    price: o.price,
    listPrice: isNum(o.list_price) && o.list_price > 0 ? o.list_price : null,
    shipping: null,                 // ECPRO 沒有提供運費，不估算
    total: o.price,                 // 沒有運費資料，排序與篩選一律以標價為準
    url: url,
    image: httpUrl(o.image),
    promo: '',
    source: SOURCE_NAME,
    updatedAt: isoDate(o.updated_at) || '',
    isDemo: false,
    via: 'ecpro'
  };
}

class EcproClient {
  // cfg: { baseUrl, timeoutMs, cacheSeconds, maxPerMin, allowInsecure, now }
  constructor(cfg, opts) {
    this.cfg = cfg;
    this.log = (opts && opts.log) || function (m) { console.log('[ecpro] ' + m); };
    this.now = function () { return cfg.now ? cfg.now() : Date.now(); };
    this.cache = new Map();
    this.inflight = new Map();
    this.reqLog = [];
  }

  // ---------- 對外介面 ----------
  async search(p) {
    const params = { q: p.keyword };
    if (p.maxPrice !== null && p.maxPrice !== undefined) params.max = String(Math.floor(p.maxPrice));
    const r = await this._get('search', params);
    const j = r.json;
    if (!Array.isArray(j.offers)) this._badFormat('search', 'offers 不是陣列', r);
    const items = [];
    let skipped = 0;
    j.offers.forEach((o) => { const n = normalizeOffer(o); if (n) items.push(n); else skipped++; });
    if (j.offers.length && !items.length) this._badFormat('search', '所有 offer 都缺少必要欄位（title／price／channel）', r);
    if (skipped) this.log('搜尋結果有 ' + skipped + ' 筆缺少必要欄位而略過');
    return { items: items, meta: this._meta(r, j, { skipped: skipped }) };
  }

  async compare(p) {
    const r = await this._get('compare', { compare: p.keyword });
    const j = r.json;
    let candidates = [], lowest = null;
    const byChannel = {};
    if (Array.isArray(j.candidates)) {
      j.candidates.forEach((o) => { const n = normalizeOffer(o); if (n) candidates.push(n); });
      lowest = normalizeOffer(j.lowest);
      if (j.by_channel && typeof j.by_channel === 'object' && !Array.isArray(j.by_channel)) {
        Object.keys(j.by_channel).forEach((ch) => { const n = normalizeOffer(j.by_channel[ch]); if (n) byChannel[ch] = n; });
      }
      if (j.candidates.length && !candidates.length) this._badFormat('compare', '所有 candidates 都缺少必要欄位', r);
    } else if (j.found !== 0) {
      this._badFormat('compare', 'candidates 不是陣列（且 found 不是 0）', r);
    }
    candidates.sort((a, b) => a.price - b.price);
    const channels = Object.keys(byChannel).map((ch) => byChannel[ch]).sort((a, b) => a.price - b.price);
    if (!lowest && channels.length) lowest = channels[0];
    return { lowest: lowest, channels: channels, candidates: candidates, meta: this._meta(r, j, {}) };
  }

  async history(p) {
    const r = await this._get('history', { history: p.offerId });
    const j = r.json;
    if (!Array.isArray(j.history)) this._badFormat('history', 'history 不是陣列', r);
    const points = [];
    j.history.forEach((h) => { if (h && typeof h.d === 'string' && isNum(h.price)) points.push({ date: h.d.slice(0, 10), price: h.price }); });
    if (j.history.length && !points.length) this._badFormat('history', 'history 項目缺少 d／price', r);
    const s = j.summary && typeof j.summary === 'object' ? j.summary : {};
    const offer = normalizeOffer(j.offer);
    return {
      summary: {
        product: str(s.product, 200) || (offer && offer.name) || null,
        channel: str(s.channel, 40),
        currentPrice: isNum(s.current_price) ? s.current_price : null,
        lowestPrice: isNum(s.lowest_price) ? s.lowest_price : null,
        lowestPriceDate: str(s.lowest_price_date, 20),
        highestPrice: isNum(s.highest_price) ? s.highest_price : null,
        isCurrentlyLowest: typeof s.is_currently_lowest === 'boolean' ? s.is_currently_lowest : null,
        records: isNum(s.records) ? s.records : points.length,
        buyUrl: httpUrl(s.buy_url) || (offer && offer.url) || null
      },
      offer: offer,
      inStock: j.offer && (j.offer.in_stock === 1 || j.offer.in_stock === true) ? true : (j.offer && (j.offer.in_stock === 0 || j.offer.in_stock === false) ? false : null),
      history: points,
      meta: this._meta(r, j, {})
    };
  }

  // ---------- 內部 ----------
  _meta(r, j, extra) {
    return Object.assign({
      mode: 'ecpro', isDemo: false, source: SOURCE_NAME, sourceUrl: SOURCE_URL,
      queriedAt: new Date(r.fetchedAt).toISOString(), updatedAt: new Date(r.fetchedAt).toISOString(), cached: !!r.cached,
      found: isNum(j.found) ? j.found : null, apiNote: str(j.note, 200), notice: ''
    }, extra);
  }

  _badFormat(endpoint, reason, r) {
    this.log('診斷：回應格式與預期不符 endpoint=' + endpoint + ' status=' + (r.status || '?') + ' contentType=' + (r.contentType || '?') + ' bytes=' + (r.bytes || 0) + ' 原因=' + reason);
    throw new ApiError(502, 'ECPRO_BAD_FORMAT', 'ECPRO 回傳的資料格式與預期不符，無法顯示（已記錄診斷資訊）。');
  }

  _fail(endpoint, kind, status, ms, extra) {
    this.log('診斷：請求失敗 endpoint=' + endpoint + ' kind=' + kind + ' status=' + (status || 0) + ' ms=' + ms);
    const sec = Math.round((this.cfg.timeoutMs || 10000) / 1000);
    const map = {
      timeout: [502, 'ECPRO_TIMEOUT', 'ECPRO 回應逾時（超過 ' + sec + ' 秒），請稍後再試。'],
      network: [502, 'ECPRO_UNREACHABLE', '無法連線到 ECPRO（網路或對方服務暫時不可用），請稍後再試。'],
      bad_request: [502, 'ECPRO_BAD_REQUEST', 'ECPRO 不接受這個查詢條件（HTTP ' + status + '），請換個關鍵字再試。'],
      not_found: [404, 'ECPRO_NOT_FOUND', 'ECPRO 找不到這項商品的歷史價格資料（HTTP 404）。'],
      rate_limited: [429, 'ECPRO_RATE_LIMITED', 'ECPRO 要求降低查詢頻率（HTTP 429），請稍候再試。'],
      server: [502, 'ECPRO_SERVER', 'ECPRO 服務暫時發生錯誤（HTTP ' + status + '），請稍後再試。'],
      http: [502, 'ECPRO_HTTP_ERROR', 'ECPRO 回應了非預期的狀態（HTTP ' + status + '）。'],
      config: [502, 'ECPRO_CONFIG', 'ECPRO 連線設定不正確（只允許 https）。']
    };
    const m = map[kind] || map.http;
    const e = new ApiError(m[0], m[1], m[2]);
    if (extra && extra.retryAfter) e.details = { retryAfterSec: extra.retryAfter };
    throw e;
  }

  _limited() {
    const now = this.now();
    this.reqLog = this.reqLog.filter((t) => now - t < 60000);
    if (this.reqLog.length >= (this.cfg.maxPerMin || 30)) return true;
    this.reqLog.push(now);
    return false;
  }

  async _get(endpoint, params) {
    const key = endpoint + '|' + JSON.stringify(params);
    const now = this.now();
    const hit = this.cache.get(key);
    if (hit && hit.expires > now) return { json: hit.json, fetchedAt: hit.fetchedAt, cached: true, status: 200, contentType: 'application/json', bytes: hit.bytes };
    if (this.inflight.has(key)) return this.inflight.get(key);
    if (this._limited()) throw new ApiError(429, 'ECPRO_BUSY', '查詢太頻繁，請稍候幾秒再試。');
    const p = this._fetch(endpoint, params, key).then(
      (r) => { this.inflight.delete(key); return r; },
      (e) => { this.inflight.delete(key); throw e; }
    );
    this.inflight.set(key, p);
    return p;
  }

  async _fetch(endpoint, params, key) {
    const started = Date.now();
    let u;
    try {
      u = new URL('products', this.cfg.baseUrl);
      Object.keys(params).forEach((k) => u.searchParams.set(k, params[k]));
    } catch (e) { return this._fail(endpoint, 'config', 0, 0); }
    const secure = u.protocol === 'https:';
    if (!secure && !(u.protocol === 'http:' && this.cfg.allowInsecure)) return this._fail(endpoint, 'config', 0, 0);
    const res = await new Promise((resolve) => {
      let settled = false;
      const lib = secure ? https : http;
      const timeoutMs = this.cfg.timeoutMs || 10000;
      let timer = null;
      const done = (v) => { if (settled) return; settled = true; clearTimeout(timer); resolve(v); };
      // 只送 Accept 與 User-Agent；ECPRO 公開 API 不需要金鑰，也不送任何驗證標頭
      const req = lib.request(u, { method: 'GET', headers: { Accept: 'application/json', 'User-Agent': 'SmartLife-student-project (ECPRO public API)' } }, (r) => {
        const chunks = [];
        let size = 0;
        r.on('data', (c) => {
          size += c.length;
          if (size > MAX_BODY) { req.destroy(); return done({ kind: 'bad_size' }); }
          chunks.push(c);
        });
        r.on('end', () => done({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
        r.on('error', () => done({ kind: 'network' }));
      });
      timer = setTimeout(() => { req.destroy(); done({ kind: 'timeout' }); }, timeoutMs);
      req.on('error', () => done({ kind: 'network' }));
      req.end();
    });
    const ms = Date.now() - started;
    if (res.kind === 'timeout') return this._fail(endpoint, 'timeout', 0, ms);
    if (res.kind === 'network') return this._fail(endpoint, 'network', 0, ms);
    const ctype = String(res.headers && res.headers['content-type'] || '');
    const info = { status: res.status, contentType: ctype.split(';')[0], bytes: res.body ? res.body.length : 0 };
    if (res.kind === 'bad_size') return this._badFormat(endpoint, '回應超過大小上限', info);
    const s = res.status;
    if (s === 429) {
      const ra = parseInt(res.headers['retry-after'], 10);
      return this._fail(endpoint, 'rate_limited', s, ms, { retryAfter: isFinite(ra) ? ra : 0 });
    }
    if (s === 404) return this._fail(endpoint, 'not_found', s, ms);
    if (s === 400) return this._fail(endpoint, 'bad_request', s, ms);
    if (s >= 500) return this._fail(endpoint, 'server', s, ms);
    if (s < 200 || s >= 300) return this._fail(endpoint, 'http', s, ms);
    let json;
    try { json = JSON.parse(res.body.toString('utf8')); }
    catch (e) { return this._badFormat(endpoint, '不是有效的 JSON', info); }
    if (!json || typeof json !== 'object' || Array.isArray(json)) return this._badFormat(endpoint, 'JSON 最外層不是物件', info);
    const fetchedAt = this.now();
    // 有結果時依 API 的 Cache-Control（實測 300 秒）快取；查無結果只快取很短的時間，因為 ECPRO 之後可能補上資料
    const empty = json.found === 0;
    const ttl = (empty ? Math.min(60, this.cfg.cacheSeconds) : this.cfg.cacheSeconds) * 1000;
    if (ttl > 0) {
      if (this.cache.size >= 200) this.cache.delete(this.cache.keys().next().value);
      this.cache.set(key, { json: json, fetchedAt: fetchedAt, expires: fetchedAt + ttl, bytes: info.bytes });
    }
    return { json: json, fetchedAt: fetchedAt, cached: false, status: s, contentType: info.contentType, bytes: info.bytes };
  }
}

module.exports = { EcproClient: EcproClient, normalizeOffer: normalizeOffer, channelLabel: channelLabel, SOURCE_NAME: SOURCE_NAME, SOURCE_URL: SOURCE_URL };
