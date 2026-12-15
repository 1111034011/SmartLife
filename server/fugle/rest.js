'use strict';
// Fugle REST：GET {restBase}intraday/quote/{symbol}，標頭 X-API-KEY。
// 金鑰只放在 HTTP 標頭；所有錯誤訊息都是固定文字，不含金鑰、標頭或回應內容。
const http = require('http');
const https = require('https');

class FugleError extends Error {
  // kind: auth | forbidden | rate_limited | not_found | server | timeout | network | bad_response | config
  constructor(kind, message, extra) {
    super(message);
    this.kind = kind;
    this.status = (extra && extra.status) || 0;
    this.retryAfterMs = (extra && extra.retryAfterMs) || 0;
  }
}

const MESSAGES = {
  auth: 'Fugle API Key 驗證失敗（401）。請確認後端環境變數 FUGLE_API_KEY 正確且未過期，修正後重新啟動伺服器。',
  forbidden: '目前的 Fugle 金鑰或方案沒有權限讀取這項行情（403）。',
  rate_limited: '超過 Fugle 方案的請求速率上限（429），系統會暫停查詢一段時間後自動恢復。',
  not_found: '查無此股票代號，請確認代號是否正確。',
  server: 'Fugle 行情服務暫時異常，請稍後再試。',
  timeout: '連線 Fugle 行情服務逾時。',
  network: '目前無法連線到 Fugle 行情服務。',
  bad_response: 'Fugle 回傳的資料格式不正確。',
  config: '尚未設定 Fugle API Key（後端環境變數 FUGLE_API_KEY）。'
};

function fugleError(kind, extra) { return new FugleError(kind, MESSAGES[kind], extra); }

function fetchQuote(f, symbol, timeoutMs) {
  return new Promise(function (resolve, reject) {
    if (!f.apiKey) return reject(fugleError('config'));
    let u;
    try { u = new URL('intraday/quote/' + encodeURIComponent(symbol), f.restBase); }
    catch (e) { return reject(fugleError('network')); }
    const secure = u.protocol === 'https:';
    if (!secure && !(u.protocol === 'http:' && f.allowInsecure)) return reject(fugleError('config'));
    const lib = secure ? https : http;
    let settled = false;
    function done(err, val) { if (settled) return; settled = true; err ? reject(err) : resolve(val); }
    const req = lib.request(u, { method: 'GET', headers: { 'X-API-KEY': f.apiKey, Accept: 'application/json' } }, function (res) {
      const chunks = [];
      let size = 0;
      res.on('data', function (c) {
        size += c.length;
        if (size > 1024 * 1024) { req.destroy(); return done(fugleError('bad_response')); }
        chunks.push(c);
      });
      res.on('end', function () {
        const s = res.statusCode;
        if (s === 401) return done(fugleError('auth', { status: s }));
        if (s === 403) return done(fugleError('forbidden', { status: s }));
        if (s === 429) {
          const ra = parseInt(res.headers['retry-after'], 10);
          return done(fugleError('rate_limited', { status: s, retryAfterMs: isFinite(ra) ? Math.min(ra, 600) * 1000 : 0 }));
        }
        if (s === 400 || s === 404) return done(fugleError('not_found', { status: s }));
        if (s >= 500) return done(fugleError('server', { status: s }));
        if (s < 200 || s >= 300) return done(fugleError('bad_response', { status: s }));
        try {
          const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!json || typeof json !== 'object') return done(fugleError('bad_response'));
          done(null, json);
        } catch (e) { done(fugleError('bad_response')); }
      });
      res.on('error', function () { done(fugleError('network')); });
    });
    req.setTimeout(timeoutMs || 8000, function () { req.destroy(); done(fugleError('timeout')); });
    req.on('error', function () { done(fugleError('network')); });
    req.end();
  });
}

function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
function usToMs(us) { const n = num(us); return n === null ? null : Math.floor(n / 1000); }

// 依官方文件的欄位解析（lastTrade.price → closePrice → lastPrice）；未提供的欄位保持 null，不推測
function normalizeQuote(raw) {
  if (!raw || typeof raw.symbol !== 'string') return null;
  const lt = raw.lastTrade && typeof raw.lastTrade === 'object' ? raw.lastTrade : null;
  let price = null, priceTimeUs = null;
  if (lt && num(lt.price) !== null) { price = lt.price; priceTimeUs = lt.time; }
  else if (num(raw.closePrice) !== null) { price = raw.closePrice; priceTimeUs = raw.closeTime; }
  else if (num(raw.lastPrice) !== null) { price = raw.lastPrice; priceTimeUs = raw.lastUpdated; }
  return {
    symbol: raw.symbol,
    name: typeof raw.name === 'string' ? raw.name : '',
    date: typeof raw.date === 'string' ? raw.date : '',
    price: price,
    priceTimeMs: usToMs(priceTimeUs) || usToMs(raw.lastUpdated),
    officialChange: num(raw.change), officialChangePercent: num(raw.changePercent),
    officialPrice: num(raw.lastPrice) !== null ? raw.lastPrice : num(raw.closePrice),
    referencePrice: num(raw.referencePrice) !== null ? raw.referencePrice : num(raw.previousClose),
    previousClose: num(raw.previousClose),
    openPrice: num(raw.openPrice), highPrice: num(raw.highPrice), lowPrice: num(raw.lowPrice),
    volume: raw.total && num(raw.total.tradeVolume) !== null ? raw.total.tradeVolume : null,
    isClose: raw.isClose === true,
    isTrial: raw.isTrial === true && !lt,
    halted: !!(raw.tradingHalt && raw.tradingHalt.isHalted === true)
  };
}

module.exports = { fetchQuote: fetchQuote, normalizeQuote: normalizeQuote, FugleError: FugleError, fugleError: fugleError, MESSAGES: MESSAGES };
