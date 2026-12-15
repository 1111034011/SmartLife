'use strict';
/*
 * 外部資料來源介面（可替換的 adapter）
 * ------------------------------------------------------------
 * product.search({ keyword })                       → { items, meta }
 * travel.searchTransport({ origin, destination, date, passengers, mode }) → { items, meta }
 * stock.getQuotes(symbols)                          → { quotes: { [symbol]: quote }, meta }
 *
 * travel.mode = tdx（預設）：交通部 TDX 票價（台鐵／高鐵／公路客運）；金鑰只在後端。
 * travel.mode = demo：內建示範資料，meta.isDemo = true，介面一律標示「示範資料」。
 * travel.mode = http：呼叫使用者設定的 JSON API（契約見 README），meta.isDemo = false。
 * 住宿房價功能已移除；searchHotels 一律回傳 410。
 */
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { ApiError, round2 } = require('../util');
const demo = require('./demoData');
const fugleHub = require('../fugle/hub');
const dates = require('../dates');

function hid(prefix, parts) {
  return prefix + '_' + crypto.createHash('md5').update(parts.join('|')).digest('hex').slice(0, 10);
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/臺/g, '台').replace(/\s+/g, '');
}

const CITY_ALIASES = {
  '台北': ['台北', 'taipei', 'tpe', '松山'],
  '台中': ['台中', 'taichung', 'rmq'],
  '台南': ['台南', 'tainan', 'tna'],
  '高雄': ['高雄', 'kaohsiung', 'khh', '左營'],
  '東京': ['東京', 'tokyo', 'nrt', 'hnd', '成田', '羽田'],
  '大阪': ['大阪', 'osaka', 'kix', 'itm']
};
function canonCity(s) {
  const n = norm(s);
  if (!n) return '';
  const keys = Object.keys(CITY_ALIASES);
  for (let i = 0; i < keys.length; i++) {
    const hit = CITY_ALIASES[keys[i]].some(function (a) { return n.indexOf(a) !== -1; });
    if (hit) return keys[i];
  }
  return n;
}

// ---------- HTTP JSON 通用呼叫 ----------
function fetchJson(urlStr, key, timeoutMs) {
  return new Promise(function (resolve, reject) {
    let u;
    try { u = new URL(urlStr); } catch (e) { return reject(new ApiError(502, 'PROVIDER_ERROR', '外部 API 網址設定不正確')); }
    const lib = u.protocol === 'https:' ? https : http;
    const headers = { Accept: 'application/json' };
    if (key) headers.Authorization = 'Bearer ' + key;
    const req = lib.request(u, { method: 'GET', headers: headers }, function (res) {
      const chunks = [];
      let size = 0;
      res.on('data', function (c) {
        size += c.length;
        if (size > 2 * 1024 * 1024) { req.destroy(); reject(new ApiError(502, 'PROVIDER_ERROR', '外部 API 回應過大')); return; }
        chunks.push(c);
      });
      res.on('end', function () {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new ApiError(502, 'PROVIDER_ERROR', '外部 API 回應錯誤（HTTP ' + res.statusCode + '）'));
        }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (e) { reject(new ApiError(502, 'PROVIDER_ERROR', '外部 API 回傳的不是有效 JSON')); }
      });
    });
    req.setTimeout(timeoutMs || 10000, function () { req.destroy(); reject(new ApiError(502, 'PROVIDER_TIMEOUT', '外部 API 連線逾時')); });
    req.on('error', function () { reject(new ApiError(502, 'PROVIDER_ERROR', '無法連線到外部 API')); });
    req.end();
  });
}

function withParams(base, params) {
  const u = new URL(base);
  Object.keys(params).forEach(function (k) {
    if (params[k] !== undefined && params[k] !== null && params[k] !== '') u.searchParams.set(k, String(params[k]));
  });
  return u.toString();
}

function demoMeta(extra) {
  return Object.assign({
    mode: 'demo', isDemo: true, source: '示範資料（內建，非即時）', updatedAt: demo.DATASET_DATE,
    notice: '以下為示範資料，價格非即時、不保證可訂購或購買，僅供功能展示。'
  }, extra || {});
}

function liveMeta(cfgUrl, items) {
  let host = '';
  try { host = new URL(cfgUrl).host; } catch (e) { host = ''; }
  return { mode: 'http', isDemo: false, source: '外部 API（' + host + '）', updatedAt: new Date().toISOString(), notice: '' };
}

function pos(n) { return typeof n === 'number' && isFinite(n) && n >= 0; }

// ---------- 商品 ----------
function demoProducts(keyword) {
  const q = norm(keyword);
  const items = [];
  demo.PRODUCTS.forEach(function (p) {
    const hit = !q || p.keywords.some(function (k) { return q.indexOf(norm(k)) !== -1; }) || norm(p.name).indexOf(q) !== -1;
    if (!hit) return;
    p.offers.forEach(function (o) {
      const url = demo.PLATFORM_SEARCH[o.platform] ? demo.PLATFORM_SEARCH[o.platform](p.name) : '';
      items.push({
        id: hid('p', [p.name, o.platform]), kind: 'product', name: p.name, platform: o.platform, price: o.price,
        shipping: o.shipping, total: round2(o.price + (o.shipping || 0)), url: url, promo: o.promo || '',
        source: '示範資料（非即時）', updatedAt: demo.DATASET_DATE, isDemo: true, via: 'provider'
      });
    });
  });
  return items;
}

function normalizeProducts(raw, meta) {
  const arr = raw && Array.isArray(raw.items) ? raw.items : [];
  const items = [];
  arr.forEach(function (r) {
    if (!r || typeof r.name !== 'string' || !pos(Number(r.price))) return;
    const price = Number(r.price);
    const shipping = r.shipping === undefined || r.shipping === null ? null : Number(r.shipping);
    items.push({
      id: hid('p', [r.name, r.platform || '', String(r.url || '')]), kind: 'product', name: String(r.name).slice(0, 200),
      platform: String(r.platform || '未知平台').slice(0, 60), price: round2(price), shipping: pos(shipping) ? shipping : null,
      total: round2(price + (pos(shipping) ? shipping : 0)), url: /^https?:\/\//.test(r.url || '') ? r.url : '',
      promo: String(r.promo || '').slice(0, 120), source: meta.source, updatedAt: String(r.updatedAt || meta.updatedAt),
      isDemo: false, via: 'provider'
    });
  });
  return items;
}

// ---------- 住宿 ----------
function demoHotels(p) {
  const dest = canonCity(p.destination);
  const nights = Math.max(1, dates.diffDays(p.checkIn, p.checkOut));
  const rooms = Math.max(1, Math.ceil(p.guests / 2));
  const items = [];
  demo.HOTELS.forEach(function (h) {
    if (canonCity(h.city) !== dest) return;
    h.offers.forEach(function (o) {
      const urlFn = demo.HOTEL_SITE_URL[o.site];
      items.push({
        id: hid('h', [h.name, o.site, p.checkIn, p.checkOut, p.guests]), kind: 'hotel', name: h.name, city: h.city,
        location: h.location, rating: h.rating, platform: o.site, pricePerNight: o.price, nights: nights, rooms: rooms,
        total: round2(o.price * nights * rooms), guests: p.guests, checkIn: p.checkIn, checkOut: p.checkOut,
        conditions: o.conditions, url: urlFn ? urlFn(h.city) : '', source: '示範資料（非即時）',
        updatedAt: demo.DATASET_DATE, isDemo: true, via: 'provider'
      });
    });
  });
  return items;
}

function normalizeHotels(raw, meta, p) {
  const arr = raw && Array.isArray(raw.items) ? raw.items : [];
  const nights = Math.max(1, dates.diffDays(p.checkIn, p.checkOut));
  const items = [];
  arr.forEach(function (r) {
    if (!r || typeof r.name !== 'string') return;
    let perNight = Number(r.pricePerNight);
    let total = Number(r.total);
    if (!pos(perNight) && pos(total)) perNight = round2(total / nights);
    if (!pos(total) && pos(perNight)) total = round2(perNight * nights);
    if (!pos(total)) return;
    items.push({
      id: hid('h', [r.name, r.platform || '', p.checkIn, p.checkOut, String(r.url || '')]), kind: 'hotel', name: String(r.name).slice(0, 200),
      city: String(r.city || p.destination), location: String(r.location || '').slice(0, 120), rating: pos(Number(r.rating)) ? Number(r.rating) : null,
      platform: String(r.platform || '未知平台').slice(0, 60), pricePerNight: perNight, nights: nights, rooms: pos(Number(r.rooms)) ? Number(r.rooms) : 1,
      total: total, guests: p.guests, checkIn: p.checkIn, checkOut: p.checkOut,
      conditions: Array.isArray(r.conditions) ? r.conditions.map(String).slice(0, 8) : [],
      url: /^https?:\/\//.test(r.url || '') ? r.url : '', source: meta.source, updatedAt: String(r.updatedAt || meta.updatedAt),
      isDemo: false, via: 'provider'
    });
  });
  return items;
}

// ---------- 交通 ----------
function demoTransport(p) {
  const o = canonCity(p.origin), d = canonCity(p.destination);
  const items = [];
  function push(r, flip) {
    const origin = flip ? r.destination : r.origin;
    const destination = flip ? r.origin : r.destination;
    items.push({
      id: hid('t', [r.carrier, origin, destination, r.departTime, p.date]), kind: 'transport', mode: r.mode, carrier: r.carrier,
      origin: origin, destination: destination, date: p.date, departTime: r.departTime, arriveTime: r.arriveTime,
      pricePerPerson: r.price, passengers: p.passengers, total: round2(r.price * p.passengers), conditions: r.conditions,
      url: r.url, source: '示範資料（非即時）', updatedAt: demo.DATASET_DATE, isDemo: true, via: 'provider'
    });
  }
  demo.ROUTES.forEach(function (r) {
    if (canonCity(r.origin) === o && canonCity(r.destination) === d) push(r, false);
    else if (demo.GROUND[r.mode] && canonCity(r.origin) === d && canonCity(r.destination) === o) push(r, true);
  });
  return items;
}

function normalizeTransport(raw, meta, p) {
  const arr = raw && Array.isArray(raw.items) ? raw.items : [];
  const items = [];
  arr.forEach(function (r) {
    if (!r || typeof r.carrier !== 'string' || !pos(Number(r.price))) return;
    const price = Number(r.price);
    items.push({
      id: hid('t', [r.carrier, r.departTime || '', p.origin, p.destination, p.date, String(r.url || '')]), kind: 'transport',
      mode: String(r.mode || '').slice(0, 20), carrier: String(r.carrier).slice(0, 80), origin: String(r.origin || p.origin), destination: String(r.destination || p.destination),
      date: p.date, departTime: String(r.departTime || ''), arriveTime: String(r.arriveTime || ''), pricePerPerson: price,
      passengers: p.passengers, total: round2(price * p.passengers),
      conditions: Array.isArray(r.conditions) ? r.conditions.map(String).slice(0, 8) : [],
      url: /^https?:\/\//.test(r.url || '') ? r.url : '', source: meta.source, updatedAt: String(r.updatedAt || meta.updatedAt),
      isDemo: false, via: 'provider'
    });
  });
  return items;
}

// ---------- 股票報價 ----------
function demoQuotes(symbols) {
  const quotes = {};
  symbols.forEach(function (s) {
    if (demo.STOCK_QUOTES[s] !== undefined) {
      quotes[s] = { price: demo.STOCK_QUOTES[s], source: 'demo', sourceLabel: '示範資料（非即時）', updatedAt: demo.DATASET_DATE, isDemo: true, manual: false };
    }
  });
  return quotes;
}

function createProviders(cfg, hub, ecpro, tdxFares) {
  const pc = cfg.providers;
  // 商品比價：PRODUCT_PROVIDER=ecpro（預設）→ ECPRO 電商博士公開 API；demo → 示範資料；http → 自訂 JSON API
  const ecproOn = !!ecpro && pc.product.mode === 'ecpro';
  function needEcpro() {
    if (!ecproOn) throw new ApiError(400, 'COMPARE_UNSUPPORTED', '目前的商品資料來源不是 ECPRO，不支援這個功能（請將 PRODUCT_PROVIDER 設為 ecpro）。');
    return ecpro;
  }
  // 股價來源：設定了 FUGLE_API_KEY 就用 Fugle（除非 STOCK_PROVIDER=http）；否則示範資料
  const fugleOn = !!(hub && cfg.fugle && cfg.fugle.apiKey) && pc.stock.mode !== 'http';
  const tdxOn = !!tdxFares && pc.travel.mode === 'tdx';
  const tdxConfigured = !!(cfg.tdx && cfg.tdx.clientId && cfg.tdx.clientSecret);
  function resolved(c) {
    if (c.mode === 'http' && c.url) return { live: true };
    return { live: false, misconfigured: c.mode === 'http' && !c.url };
  }
  const prodMode = resolved(pc.product), travelMode = resolved(pc.travel), stockMode = resolved(pc.stock);

  return {
    describe: function () {
      function d(c, r) {
        return { mode: r.live ? 'http' : 'demo', isDemo: !r.live, note: r.misconfigured ? '已設定為 http 但缺少 API 網址，目前使用示範資料' : '' };
      }
      let stock = d(pc.stock, stockMode);
      if (fugleOn) stock = { mode: 'fugle', isDemo: false, realtime: true, fugleConfigured: true, note: '' };
      else {
        stock.realtime = false; stock.fugleConfigured = false;
        if (pc.stock.mode === 'fugle') stock.note = '已選擇 Fugle，但尚未設定後端環境變數 FUGLE_API_KEY，目前顯示示範價格';
      }
      let product = d(pc.product, prodMode);
      if (ecproOn) product = { mode: 'ecpro', isDemo: false, live: true, supportsCompare: true, source: 'ECPRO 電商博士', sourceUrl: 'https://ecpro.tw', note: '' };
      else {
        product.supportsCompare = false;
        if (pc.product.mode === 'ecpro') product.note = '已選擇 ECPRO，但用戶端未啟用，目前使用示範資料';
      }
      let travel;
      if (tdxOn) {
        travel = {
          mode: 'tdx', isDemo: false, live: tdxConfigured, tdxConfigured: tdxConfigured,
          source: '交通部 TDX', sourceUrl: 'https://tdx.transportdata.tw/',
          modes: tdxFares.describeModes(),
          note: tdxConfigured ? '' : '已選擇 TDX，但尚未設定後端環境變數 TDX_CLIENT_ID／TDX_CLIENT_SECRET'
        };
      } else if (pc.travel.mode === 'demo' || !travelMode.live) {
        travel = Object.assign(d(pc.travel, travelMode), {
          tdxConfigured: false,
          modes: [
            { id: 'tra', name: '台鐵', hasFare: true },
            { id: 'thsr', name: '高鐵', hasFare: true },
            { id: 'intercity', name: '公路客運', hasFare: true }
          ],
          note: travelMode.misconfigured ? travelMode.note || d(pc.travel, travelMode).note : (pc.travel.mode === 'tdx' ? 'TDX 用戶端未啟用' : '')
        });
      } else {
        travel = Object.assign(d(pc.travel, travelMode), { tdxConfigured: false, modes: [] });
      }
      return { product: product, travel: travel, stock: stock, demoProductKeywords: demo.DEMO_PRODUCT_KEYWORDS, stockNames: demo.STOCK_NAMES };
    },
    product: {
      compare: async function (params) { return needEcpro().compare(params); },
      history: async function (params) { return needEcpro().history(params); },
      search: async function (params) {
        if (ecproOn) return ecpro.search(params);
        if (!prodMode.live) return { items: demoProducts(params.keyword), meta: demoMeta() };
        const meta = liveMeta(pc.product.url);
        const raw = await fetchJson(withParams(pc.product.url, { q: params.keyword }), pc.product.key, 10000);
        return { items: normalizeProducts(raw, meta), meta: meta };
      }
    },
    travel: {
      searchHotels: async function () {
        throw new ApiError(410, 'HOTEL_REMOVED', '住宿房價功能已移除此站；請改用「交通票價查詢」。');
      },
      searchTransport: async function (p) {
        if (tdxOn) {
          const r = await tdxFares.search({
            origin: p.origin, destination: p.destination, date: p.date,
            mode: p.mode || 'all', adults: p.passengers
          });
          const items = (r.items || []).map(function (it) {
            return Object.assign({}, it, {
              date: p.date,
              passengers: p.passengers,
              total: round2((it.pricePerPerson != null ? it.pricePerPerson : 0) * p.passengers)
            });
          });
          return {
            items: items,
            meta: {
              mode: 'tdx', isDemo: false, source: r.source || '交通部 TDX',
              sourceUrl: 'https://tdx.transportdata.tw/',
              updatedAt: r.queriedAt || new Date().toISOString(),
              queriedAt: r.queriedAt,
              timeLabel: '查詢時間',
              notice: '',
              disclaimer: r.disclaimer,
              notices: r.notices || [],
              partialErrors: r.partialErrors || [],
              modes: r.modes || []
            },
            notices: r.notices || [],
            partialErrors: r.partialErrors || [],
            disclaimer: r.disclaimer
          };
        }
        if (pc.travel.mode === 'demo' || !travelMode.live) {
          let items = demoTransport(p);
          if (p.mode && p.mode !== 'all') {
            const map = { tra: '台鐵', thsr: '高鐵', intercity: '客運', bus: '客運' };
            const want = map[p.mode] || p.mode;
            items = items.filter(function (it) { return it.mode === want || (want === '客運' && it.mode === '公路客運'); });
          }
          return { items: items, meta: demoMeta({ notice: '以下為示範資料，票價非即時、不保證可購買；示範票價與出發日期無關，且與 TDX 實際資料分開標示。' }) };
        }
        const meta = liveMeta(pc.travel.url);
        const raw = await fetchJson(withParams(pc.travel.url, { type: 'transport', origin: p.origin, destination: p.destination, date: p.date, passengers: p.passengers, mode: p.mode }), pc.travel.key, 15000);
        return { items: normalizeTransport(raw, meta, p), meta: meta };
      }
    },
    stock: {
      getQuotes: async function (symbols) {
        if (fugleOn) {
          const map = await hub.getQuotes(symbols);
          const quotes = {}, info = {};
          symbols.forEach(function (s) {
            const d = map[s];
            info[s] = { status: d.status, statusLabel: d.statusLabel, message: d.message, name: d.name };
            const q = fugleHub.toPortfolioQuote(d);
            if (q) quotes[s] = q;
          });
          return { quotes: quotes, meta: { mode: 'fugle', isDemo: false, source: 'Fugle 富果行情', updatedAt: new Date().toISOString(), notice: '', feed: hub.feedStatus(), symbolInfo: info } };
        }
        if (!symbols.length) return { quotes: {}, meta: demoMeta() };
        if (!stockMode.live) return { quotes: demoQuotes(symbols), meta: demoMeta({ notice: '示範價格並非即時報價，請以手動輸入或合法行情來源為準。' }) };
        const meta = liveMeta(pc.stock.url);
        const raw = await fetchJson(withParams(pc.stock.url, { symbols: symbols.join(',') }), pc.stock.key, 10000);
        const quotes = {};
        (raw && Array.isArray(raw.quotes) ? raw.quotes : []).forEach(function (q) {
          if (!q || typeof q.symbol !== 'string' || !pos(Number(q.price))) return;
          quotes[q.symbol.toUpperCase()] = { price: Number(q.price), source: 'http', sourceLabel: meta.source, updatedAt: String(q.updatedAt || meta.updatedAt), isDemo: false, manual: false };
        });
        return { quotes: quotes, meta: meta };
      }
    }
  };
}

module.exports = { createProviders: createProviders, canonCity: canonCity, norm: norm };
