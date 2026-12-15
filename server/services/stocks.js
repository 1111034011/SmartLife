'use strict';
const V = require('../validate');
const stocksDomain = require('../domain/stocks');
const demoData = require('../providers/demoData');
const fugleHub = require('../fugle/hub');
const { ApiError, newId, nowIso, round2 } = require('../util');

const SYMBOL_RE = /^[A-Z0-9][A-Z0-9.\-]{0,11}$/;

function normalizeTrade(input, today) {
  V.obj(input);
  const type = V.oneOf(input.type, 'type', '交易類型', ['buy', 'sell', 'dividend']);
  const symbol = V.str(input.symbol, 'symbol', '股票代號', { required: true, max: 12 }).toUpperCase();
  if (!SYMBOL_RE.test(symbol)) V.fail('symbol', '股票代號格式不正確（僅限英數字，例如 2330、0050、00878）');
  const known = demoData.STOCK_NAMES[symbol];
  const name = V.str(input.name, 'name', '股票名稱', { max: 30 }) || known || symbol;
  const sector = V.str(input.sector, 'sector', '產業分類', { max: 20 });
  const date = V.date(input.date, 'date', '交易日期', { min: '2000-01-01', max: today });
  const fee = V.money(input.fee, 'fee', '手續費／稅', { allowZero: true, required: false, def: 0, max: 1e7 });
  const note = V.str(input.note, 'note', '備註', { max: 100 });
  const out = { type: type, symbol: symbol, name: name, sector: sector, date: date, fee: fee, note: note, shares: 0, price: 0, amount: 0 };
  if (type === 'dividend') {
    out.amount = V.money(input.amount, 'amount', '股息總額', { max: 1e9 });
  } else {
    out.shares = V.int(input.shares, 'shares', '股數', { min: 1, max: 1e8 });
    out.price = V.money(input.price, 'price', '成交價格', { max: 1e7 });
  }
  return out;
}

function assertSequence(trades) {
  const r = stocksDomain.replay(trades);
  if (r.error) throw new ApiError(400, 'INVALID_TRADE_SEQUENCE', '這項變更會讓持股變成負數：' + r.error.message);
}

function createTrade(data, input, today, opts) {
  if (data.stockTrades.length >= 20000) throw new ApiError(400, 'LIMIT_REACHED', '交易紀錄已達上限');
  const f = normalizeTrade(input, today);
  const t = Object.assign({ id: newId() }, f, { createdAt: nowIso() });
  if (opts && opts.demo) t.demo = true;
  assertSequence(data.stockTrades.concat([t]));
  data.stockTrades.push(t);
  return t;
}

function findTrade(data, id) {
  const t = data.stockTrades.find(function (x) { return x.id === id; });
  if (!t) throw new ApiError(404, 'NOT_FOUND', '找不到這筆股票交易');
  return t;
}

function updateTrade(data, id, input, today) {
  const t = findTrade(data, id);
  const f = normalizeTrade(Object.assign({}, t, input), today);
  const next = Object.assign({}, t, f);
  assertSequence(data.stockTrades.map(function (x) { return x.id === id ? next : x; }));
  Object.assign(t, f);
  return t;
}

function removeTrade(data, id) {
  const t = findTrade(data, id);
  assertSequence(data.stockTrades.filter(function (x) { return x.id !== id; }));
  data.stockTrades = data.stockTrades.filter(function (x) { return x.id !== id; });
  return t;
}

function setManualPrice(data, symbol, input) {
  V.obj(input);
  symbol = String(symbol).toUpperCase();
  if (!SYMBOL_RE.test(symbol)) V.fail('symbol', '股票代號格式不正確');
  const price = V.money(input.price, 'price', '價格', { max: 1e7 });
  data.stockPrices[symbol] = { price: price, updatedAt: nowIso() };
  return { symbol: symbol, price: price, updatedAt: data.stockPrices[symbol].updatedAt };
}

function removeManualPrice(data, symbol) {
  symbol = String(symbol).toUpperCase();
  if (!data.stockPrices[symbol]) throw new ApiError(404, 'NOT_FOUND', '沒有這檔股票的手動價格');
  delete data.stockPrices[symbol];
}

function addWatch(data, input, opts) {
  V.obj(input);
  const symbol = V.str(input.symbol, 'symbol', '股票代號', { required: true, max: 12 }).toUpperCase();
  if (!SYMBOL_RE.test(symbol)) V.fail('symbol', '股票代號格式不正確（僅限英數字）');
  if (data.watchlist.some(function (w) { return w.symbol === symbol; })) throw new ApiError(409, 'DUPLICATE', symbol + ' 已在觀察清單中');
  if (data.watchlist.length >= 100) throw new ApiError(400, 'LIMIT_REACHED', '觀察清單已達上限');
  const name = V.str(input.name, 'name', '股票名稱', { max: 30 }) || demoData.STOCK_NAMES[symbol] || symbol;
  const w = { id: newId(), symbol: symbol, name: name, createdAt: nowIso() };
  if (opts && opts.demo) w.demo = true;
  data.watchlist.push(w);
  return w;
}

function removeWatch(data, id) {
  const before = data.watchlist.length;
  data.watchlist = data.watchlist.filter(function (w) { return w.id !== id; });
  if (data.watchlist.length === before) throw new ApiError(404, 'NOT_FOUND', '找不到這個觀察項目');
}

// 價格解析：使用者手動輸入 > 資料來源（示範或外部 API）；皆無則為 null（不編造價格）
async function resolveQuotes(app, data, symbols) {
  const unique = Array.from(new Set(symbols));
  const quotes = {};
  const need = [];
  unique.forEach(function (s) {
    const m = data.stockPrices[s];
    if (m) {
      quotes[s] = { price: m.price, source: 'manual', sourceLabel: '手動輸入', updatedAt: m.updatedAt, isDemo: false, manual: true };
    } else need.push(s);
  });
  let meta = null, providerError = null;
  if (need.length) {
    try {
      const r = await app.providers.stock.getQuotes(need);
      meta = r.meta;
      Object.keys(r.quotes).forEach(function (s) { quotes[s] = r.quotes[s]; });
    } catch (e) {
      providerError = e instanceof ApiError ? e.message : '取得股價失敗';
    }
  }
  return finishResolve(quotes, meta, providerError, unique);
}

function finishResolve(quotes, meta, providerError, symbols) {
  const symbolInfo = meta && meta.symbolInfo ? Object.assign({}, meta.symbolInfo) : {};
  symbols.forEach(function (s) { if (quotes[s] && quotes[s].manual) symbolInfo[s] = { status: 'manual', statusLabel: '手動輸入', message: '' }; });
  return { quotes: quotes, meta: meta, providerError: providerError, symbolInfo: symbolInfo, feed: meta && meta.feed ? meta.feed : null };
}

// 目前使用者需要行情的代號：持股（股數 > 0）＋觀察清單
function trackedSymbols(data) {
  const pos = stocksDomain.replay(data.stockTrades).positions;
  const held = Object.keys(pos).filter(function (s) { return pos[s].shares > 0; });
  const out = held.slice();
  data.watchlist.forEach(function (w) { if (out.indexOf(w.symbol) === -1) out.push(w.symbol); });
  return out;
}

// 同步版本（不發任何外部請求）：只讀取中樞快取，供即時推送使用。手動價格優先。
function peekQuotes(app, data) {
  const symbols = trackedSymbols(data);
  const quotes = {};
  const need = [];
  symbols.forEach(function (s) {
    const m = data.stockPrices[s];
    if (m) quotes[s] = { price: m.price, source: 'manual', sourceLabel: '手動輸入', updatedAt: m.updatedAt, isDemo: false, manual: true };
    else need.push(s);
  });
  const map = app.quotes.peek(need);
  const info = {};
  need.forEach(function (s) {
    const d = map[s];
    info[s] = { status: d.status, statusLabel: d.statusLabel, message: d.message, name: d.name };
    const q = fugleHub.toPortfolioQuote(d);
    if (q) quotes[s] = q;
  });
  return finishResolve(quotes, { symbolInfo: info, feed: app.quotes.feedStatus(), source: 'Fugle 富果行情' }, null, symbols);
}

// 以「股」為單位。市值 = 持有股數 × 現價（不扣預估的賣出手續費與證交稅）；
// 成本 = Σ(買進股數 × 成交價 + 手續費)，賣出時依平均成本扣除；未實現損益 = 市值 − 成本。
function buildPortfolio(data, rq) {
  const p = stocksDomain.portfolio(data.stockTrades, rq.quotes);
  p.holdings.forEach(function (h) {
    h.info = rq.symbolInfo[h.symbol] || null;
    h.displayName = (h.quote && h.quote.name) || (h.info && h.info.name) || h.name;
  });
  const watchlist = data.watchlist.map(function (w) {
    const q = rq.quotes[w.symbol] || null;
    const info = rq.symbolInfo[w.symbol] || null;
    return { id: w.id, symbol: w.symbol, name: w.name, displayName: (q && q.name) || (info && info.name) || w.name, quote: q, price: q ? q.price : null, demo: !!w.demo, info: info };
  });
  const usesDemo = Object.keys(rq.quotes).some(function (s) { return rq.quotes[s].isDemo; });
  const usesManual = Object.keys(rq.quotes).some(function (s) { return rq.quotes[s].manual; });
  const usesFugle = Object.keys(rq.quotes).some(function (s) { return rq.quotes[s].source === 'fugle'; });
  const latest = Object.keys(rq.quotes).map(function (s) { return rq.quotes[s].updatedAt; }).filter(Boolean).sort().pop() || null;
  return {
    holdings: p.holdings, closed: p.closed, totals: p.totals, watchlist: watchlist,
    priceInfo: {
      usesDemo: usesDemo, usesManual: usesManual, usesFugle: usesFugle, providerError: rq.providerError,
      providerNotice: rq.meta ? rq.meta.notice : '', latestUpdatedAt: latest, providerSource: rq.meta ? rq.meta.source : '',
      feed: rq.feed, symbolInfo: rq.symbolInfo
    }
  };
}

async function getPortfolio(app, data) {
  const rq = await resolveQuotes(app, data, trackedSymbols(data));
  return buildPortfolio(data, rq);
}

// 即時推送用：不發外部請求，直接用中樞目前的快取計算
function livePortfolio(app, data) {
  return buildPortfolio(data, peekQuotes(app, data));
}

function listTrades(data, q) {
  const sym = q && q.symbol ? String(q.symbol).toUpperCase() : '';
  return stocksDomain.sortTrades(data.stockTrades).reverse().filter(function (t) { return !sym || t.symbol === sym; }).slice(0, 500);
}

module.exports = {
  createTrade: createTrade, updateTrade: updateTrade, removeTrade: removeTrade, setManualPrice: setManualPrice,
  removeManualPrice: removeManualPrice, addWatch: addWatch, removeWatch: removeWatch, getPortfolio: getPortfolio,
  listTrades: listTrades, resolveQuotes: resolveQuotes, trackedSymbols: trackedSymbols, livePortfolio: livePortfolio, buildPortfolio: buildPortfolio
};
