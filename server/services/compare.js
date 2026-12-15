'use strict';
// 商品／住宿／票價查詢（資料來源 provider + 使用者手動項目）與收藏
const V = require('../validate');
const { canonCity, norm } = require('../providers');
const { ApiError, newId, nowIso, round2 } = require('../util');

const KINDS = ['product', 'hotel', 'transport']; // hotel 僅保留既有手動／收藏相容，搜尋 API 已移除
const TRANSPORT_MODES = ['高鐵', '台鐵', '公路客運', '客運', '其他'];

function url(v, field) {
  const s = V.str(v, field, '連結', { max: 500 });
  if (s && !/^https?:\/\/[^\s]+$/i.test(s)) V.fail(field, '連結必須以 http:// 或 https:// 開頭');
  return s;
}

function time(v, field, label) {
  const s = V.str(v, field, label, { max: 5 });
  if (s && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) V.fail(field, label + '格式應為 HH:MM（24 小時制）');
  return s;
}

// ---------- 手動項目 ----------
function normalizeManual(input) {
  V.obj(input);
  const kind = V.oneOf(input.kind, 'kind', '種類', KINDS);
  const base = { kind: kind, note: V.str(input.note, 'note', '備註', { max: 100 }), url: url(input.url, 'url') };
  if (kind === 'product') {
    return Object.assign(base, {
      name: V.str(input.name, 'name', '商品名稱', { required: true, max: 80 }),
      platform: V.str(input.platform, 'platform', '平台或來源', { required: true, max: 30 }),
      price: V.money(input.price, 'price', '價格', { max: 1e8 }),
      shipping: V.money(input.shipping, 'shipping', '運費', { allowZero: true, required: false, def: 0, max: 1e6 })
    });
  }
  if (kind === 'hotel') {
    return Object.assign(base, {
      name: V.str(input.name, 'name', '住宿名稱', { required: true, max: 80 }),
      city: V.str(input.city, 'city', '目的地城市', { required: true, max: 20 }),
      location: V.str(input.location, 'location', '位置說明', { max: 80 }),
      platform: V.str(input.platform, 'platform', '訂房平台或來源', { required: true, max: 30 }),
      pricePerNight: V.money(input.pricePerNight, 'pricePerNight', '每晚房價', { max: 1e7 }),
      conditions: V.str(input.conditions, 'conditions', '住宿條件', { max: 100 })
    });
  }
  return Object.assign(base, {
    carrier: V.str(input.carrier, 'carrier', '交通業者／班次', { required: true, max: 60 }),
    mode: V.oneOf(input.mode, 'mode', '交通方式', TRANSPORT_MODES, { def: '其他' }),
    origin: V.str(input.origin, 'origin', '出發地', { required: true, max: 20 }),
    destination: V.str(input.destination, 'destination', '目的地', { required: true, max: 20 }),
    departTime: time(input.departTime, 'departTime', '出發時間'),
    arriveTime: time(input.arriveTime, 'arriveTime', '抵達時間'),
    pricePerPerson: V.money(input.pricePerPerson, 'pricePerPerson', '每人票價', { max: 1e7 }),
    conditions: V.str(input.conditions, 'conditions', '票務條件', { max: 100 })
  });
}

function createManual(data, input) {
  if (data.manualItems.length >= 500) throw new ApiError(400, 'LIMIT_REACHED', '手動項目數量已達上限');
  const m = Object.assign({ id: newId() }, normalizeManual(input), { updatedAt: nowIso() });
  data.manualItems.push(m);
  return m;
}

function findManual(data, id) {
  const m = data.manualItems.find(function (x) { return x.id === id; });
  if (!m) throw new ApiError(404, 'NOT_FOUND', '找不到這個手動項目');
  return m;
}

function updateManual(data, id, input) {
  const m = findManual(data, id);
  const f = normalizeManual(Object.assign({}, m, input, { kind: m.kind }));
  Object.assign(m, f, { updatedAt: nowIso() });
  return m;
}

function removeManual(data, id) {
  findManual(data, id);
  data.manualItems = data.manualItems.filter(function (x) { return x.id !== id; });
}

// ---------- 搜尋 ----------
function favoriteMap(data) {
  const map = {};
  data.favorites.forEach(function (f) { map[f.itemId] = f.id; });
  return map;
}

function finish(items, meta, data, providerError, sort, sorters) {
  const favs = favoriteMap(data);
  items.forEach(function (it) { it.favoriteId = favs[it.id] || null; });
  items.sort(sorters[sort] || sorters.total_asc);
  return { items: items, meta: Object.assign({}, meta, { providerError: providerError }), count: items.length };
}

function byTotalAsc(a, b) { return a.total - b.total || (a.name || a.carrier || '').localeCompare(b.name || b.carrier || ''); }

async function searchProducts(app, data, q) {
  const keyword = V.str(q.keyword, 'keyword', '商品關鍵字', { required: true, max: 60 });
  const maxPrice = q.maxPrice ? V.money(q.maxPrice, 'maxPrice', '預算上限', { max: 1e8 }) : null;
  const sort = V.oneOf(q.sort, 'sort', '排序', ['total_asc', 'total_desc', 'price_asc', 'platform'], { def: 'total_asc' });
  let items = [], meta = { mode: 'demo', isDemo: true, source: '', updatedAt: '', notice: '' }, providerError = null;
  const live = app.providers.describe().product;
  try {
    const r = await app.providers.product.search({ keyword: keyword, maxPrice: maxPrice });
    items = r.items; meta = r.meta;
  } catch (e) {
    providerError = e instanceof ApiError ? e.message : '資料來源查詢失敗';
    meta = { mode: live.mode, isDemo: false, source: live.mode === 'ecpro' ? 'ECPRO 電商博士' : '外部 API', sourceUrl: live.sourceUrl || '', updatedAt: '', notice: '', providerErrorCode: e instanceof ApiError ? e.code : 'PROVIDER_ERROR' };
  }
  const kw = norm(keyword);
  data.manualItems.filter(function (m) { return m.kind === 'product' && norm(m.name).indexOf(kw) !== -1; }).forEach(function (m) {
    items.push({
      id: 'm_' + m.id, kind: 'product', name: m.name, platform: m.platform, price: m.price, shipping: m.shipping,
      total: round2(m.price + m.shipping), url: m.url, promo: m.note, source: '手動輸入', updatedAt: m.updatedAt, isDemo: false, via: 'manual', manualId: m.id
    });
  });
  if (maxPrice !== null) items = items.filter(function (it) { return it.total <= maxPrice; });
  return finish(items, meta, data, providerError, sort, {
    total_asc: byTotalAsc, total_desc: function (a, b) { return b.total - a.total; },
    price_asc: function (a, b) { return a.price - b.price; }, platform: function (a, b) { return a.platform.localeCompare(b.platform) || a.total - b.total; }
  });
}

// ---------- ECPRO：跨通路比價與歷史價格 ----------
async function compareProducts(app, data, q) {
  const keyword = V.str(q.keyword, 'keyword', '商品關鍵字', { required: true, max: 60 });
  // compare 參數本身沒有最高價；若使用者有填，後端再以 ECPRO 回報的價格篩一次
  const maxPrice = q.maxPrice ? V.money(q.maxPrice, 'maxPrice', '最高價格', { max: 1e8 }) : null;
  const r = await app.providers.product.compare({ keyword: keyword });
  const favs = favoriteMap(data);
  const keep = function (it) { return maxPrice === null || it.price <= maxPrice; };
  const mark = function (it) { it.favoriteId = favs[it.id] || null; return it; };
  const channelsRaw = r.channels.filter(keep).map(mark);
  const candidates = r.candidates.filter(keep).map(mark);
  let lowest = channelsRaw.length ? channelsRaw[0] : (r.lowest && keep(r.lowest) ? mark(r.lowest) : null);
  if (lowest && !channelsRaw.some(function (it) { return it.id === lowest.id; }) && channelsRaw.length) lowest = channelsRaw[0];
  const channels = channelsRaw.map(function (it) {
    return { channel: it.channel, offer: it, diff: lowest ? round2(it.price - lowest.price) : null, isLowest: !!lowest && it.price === lowest.price };
  });
  return { query: { keyword: keyword, maxPrice: maxPrice }, meta: r.meta, lowest: lowest, channels: channels, candidates: candidates, count: candidates.length };
}

async function productHistory(app, q) {
  const offerId = V.str(q.offerId, 'offerId', '商品代碼', { required: true, max: 300 });
  if (/[\u0000-\u001f]/.test(offerId)) V.fail('offerId', '商品代碼格式不正確');
  return app.providers.product.history({ offerId: offerId });
}

async function searchHotels() {
  throw new ApiError(410, 'HOTEL_REMOVED', '住宿房價功能已移除此站；請改用「交通票價查詢」（／api/compare/transport）。');
}

async function searchTransport(app, data, q, today) {
  const origin = V.str(q.origin, 'origin', '出發地', { required: true, max: 30 });
  const destination = V.str(q.destination, 'destination', '目的地', { required: true, max: 30 });
  if (canonCity(origin) === canonCity(destination)) V.fail('destination', '出發地與目的地不可相同');
  const date = V.date(q.date, 'date', '出發日期', { min: today });
  const passengers = V.int(q.passengers === undefined || q.passengers === '' ? 1 : Number(q.passengers), 'passengers', '人數', { min: 1, max: 9 });
  const mode = V.oneOf(q.mode === undefined || q.mode === '' ? 'all' : String(q.mode).toLowerCase(), 'mode', '交通方式',
    ['all', 'tra', 'thsr', 'intercity', 'bus', '台鐵', '高鐵', '公路客運'], { def: 'all' });
  const maxTotal = q.maxTotal ? V.money(q.maxTotal, 'maxTotal', '預算上限', { max: 1e8 }) : null;
  const sort = V.oneOf(q.sort, 'sort', '排序', ['total_asc', 'total_desc', 'depart_asc'], { def: 'total_asc' });
  const params = { origin: origin, destination: destination, date: date, passengers: passengers, mode: mode };
  let items = [], meta = { mode: 'demo', isDemo: true, source: '', updatedAt: '', notice: '' }, providerError = null;
  let notices = [], partialErrors = [], disclaimer = '';
  try {
    const r = await app.providers.travel.searchTransport(params);
    items = r.items; meta = r.meta;
    notices = r.notices || (r.meta && r.meta.notices) || [];
    partialErrors = r.partialErrors || (r.meta && r.meta.partialErrors) || [];
    disclaimer = r.disclaimer || (r.meta && r.meta.disclaimer) || '';
  } catch (e) {
    if (e instanceof ApiError && (e.code === 'TDX_AUTH_FAILED' || e.code === 'TDX_NOT_CONFIGURED' || e.code === 'TDX_UNAUTHORIZED')) {
      throw e;
    }
    providerError = e instanceof ApiError ? e.message : '資料來源查詢失敗';
    const desc = app.providers.describe().travel;
    meta = {
      mode: desc.mode || 'http', isDemo: false,
      source: desc.source || '外部 API', sourceUrl: desc.sourceUrl || '',
      updatedAt: '', notice: '', providerErrorCode: e instanceof ApiError ? e.code : 'PROVIDER_ERROR'
    };
  }
  data.manualItems.filter(function (m) {
    return m.kind === 'transport' && canonCity(m.origin) === canonCity(origin) && canonCity(m.destination) === canonCity(destination);
  }).forEach(function (m) {
    items.push({
      id: 'm_' + m.id + '_' + date, kind: 'transport', mode: m.mode, carrier: m.carrier, origin: m.origin, destination: m.destination, date: date,
      departTime: m.departTime, arriveTime: m.arriveTime, pricePerPerson: m.pricePerPerson, passengers: passengers,
      total: round2(m.pricePerPerson * passengers), conditions: m.conditions ? [m.conditions] : [], url: m.url, urlLabel: m.url ? '前往查看' : '',
      source: '手動輸入', updatedAt: m.updatedAt, isDemo: false, via: 'manual', manualId: m.id
    });
  });
  if (maxTotal !== null) items = items.filter(function (it) { return it.total <= maxTotal; });
  return Object.assign(finish(items, meta, data, providerError, sort, {
    total_asc: byTotalAsc, total_desc: function (a, b) { return b.total - a.total; },
    depart_asc: function (a, b) { return (a.departTime || '99:99').localeCompare(b.departTime || '99:99') || a.total - b.total; }
  }), {
    query: params,
    notices: notices,
    partialErrors: partialErrors,
    disclaimer: disclaimer || '票價與班次以營運業者公告為準，請於購票前再次確認。'
  });
}

// ---------- 收藏 ----------
function normalizeFavorite(input) {
  V.obj(input);
  const kind = V.oneOf(input.kind, 'kind', '種類', KINDS);
  return {
    kind: kind,
    itemId: V.str(input.itemId, 'itemId', '項目代碼', { required: true, max: 120 }),
    title: V.str(input.title, 'title', '名稱', { required: true, max: 120 }),
    platform: V.str(input.platform, 'platform', '平台', { max: 60 }),
    total: V.money(input.total, 'total', '價格', { allowZero: true, max: 1e9 }),
    detail: V.str(input.detail, 'detail', '說明', { max: 200 }),
    url: url(input.url, 'url'),
    source: V.str(input.source, 'source', '資料來源', { max: 80 }),
    updatedAt: V.str(input.updatedAt, 'updatedAt', '更新時間', { max: 40 }),
    isDemo: input.isDemo === true,
    targetPrice: input.targetPrice === undefined || input.targetPrice === null || input.targetPrice === '' ? null : V.money(input.targetPrice, 'targetPrice', '目標價', { max: 1e9 })
  };
}

function addFavorite(data, input) {
  const f = normalizeFavorite(input);
  const dup = data.favorites.find(function (x) { return x.itemId === f.itemId; });
  if (dup) throw new ApiError(409, 'DUPLICATE', '這個項目已經收藏過了');
  if (data.favorites.length >= 300) throw new ApiError(400, 'LIMIT_REACHED', '收藏數量已達上限');
  const fav = Object.assign({ id: newId() }, f, { savedAt: nowIso() });
  data.favorites.push(fav);
  return fav;
}

function updateFavorite(data, id, input) {
  const fav = data.favorites.find(function (x) { return x.id === id; });
  if (!fav) throw new ApiError(404, 'NOT_FOUND', '找不到這個收藏');
  V.obj(input);
  fav.targetPrice = input.targetPrice === undefined || input.targetPrice === null || input.targetPrice === '' ? null : V.money(input.targetPrice, 'targetPrice', '目標價', { max: 1e9 });
  return fav;
}

function removeFavorite(data, id) {
  const before = data.favorites.length;
  data.favorites = data.favorites.filter(function (x) { return x.id !== id; });
  if (data.favorites.length === before) throw new ApiError(404, 'NOT_FOUND', '找不到這個收藏');
}

function listFavorites(data, kind) {
  return data.favorites.filter(function (f) { return !kind || f.kind === kind; })
    .sort(function (a, b) { return a.savedAt < b.savedAt ? 1 : -1; });
}

module.exports = {
  TRANSPORT_MODES: TRANSPORT_MODES, createManual: createManual, updateManual: updateManual, removeManual: removeManual,
  searchProducts: searchProducts, compareProducts: compareProducts, productHistory: productHistory, searchHotels: searchHotels, searchTransport: searchTransport,
  addFavorite: addFavorite, updateFavorite: updateFavorite, removeFavorite: removeFavorite, listFavorites: listFavorites
};
