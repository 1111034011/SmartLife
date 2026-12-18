'use strict';
// 設定載入：不依賴 dotenv。process.env 的優先權高於 .env 檔。
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function loadDotEnv(file) {
  const out = {};
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return out; }
  text.split(/\r?\n/).forEach(function (line) {
    const t = line.trim();
    if (!t || t[0] === '#') return;
    const i = t.indexOf('=');
    if (i < 1) return;
    const key = t.slice(0, i).trim();
    let val = t.slice(i + 1).trim();
    const q = val[0];
    if ((q === '"' || q === "'") && val[val.length - 1] === q && val.length >= 2) val = val.slice(1, -1);
    out[key] = val;
  });
  return out;
}

// Render「Secret Files」上傳的檔案會放在 /etc/secrets/；專案根目錄的 .env 優先
const SECRET_ENV_FILE = '/etc/secrets/.env';

function buildConfig(overrides) {
  const fileEnv = Object.assign({}, loadDotEnv(SECRET_ENV_FILE), loadDotEnv(path.join(ROOT, '.env')));
  // 平台（Render 等）有注入 PORT 時，本機 .env 的 PORT=3000／HOST=127.0.0.1 若被整份上傳會綁錯位址而 502，
  // 所以這兩個一律以平台為準
  if (process.env.PORT) { delete fileEnv.PORT; delete fileEnv.HOST; }
  function env(name, def) {
    const v = process.env[name] !== undefined ? process.env[name] : fileEnv[name];
    return (v === undefined || v === '') ? def : v;
  }
  function bool(name, def) {
    const v = env(name, undefined);
    if (v === undefined) return def;
    return /^(1|true|yes|on)$/i.test(String(v));
  }
  function int(name, def) {
    const n = parseInt(env(name, ''), 10);
    return isFinite(n) ? n : def;
  }
  const dataDir = env('DATA_DIR', './data');
  const cfg = {
    root: ROOT,
    publicDir: path.join(ROOT, 'public'),
    // 雲端平台（Render／Railway 等）會注入 PORT；此時預設綁 0.0.0.0 才能對外服務
    port: int('PORT', 3000),
    // Render 只會把外部流量轉到 0.0.0.0；就算環境變數被設成 HOST=127.0.0.1 也要覆蓋，否則整站 502
    host: process.env.RENDER ? '0.0.0.0' : env('HOST', process.env.PORT ? '0.0.0.0' : '127.0.0.1'),
    dataDir: path.isAbsolute(dataDir) ? dataDir : path.resolve(ROOT, dataDir),
    // Upstash Redis（選用）：Render 免費方案重啟會清空本機檔案，設定後帳號與資料改存雲端。
    // URL／Token 只存在後端環境變數，不會傳到前端或寫進日誌
    redis: {
      url: env('UPSTASH_REDIS_REST_URL', ''),
      token: env('UPSTASH_REDIS_REST_TOKEN', ''),
      prefix: env('REDIS_KEY_PREFIX', 'smartlife:'),
      timeoutMs: Math.max(2000, int('UPSTASH_TIMEOUT_MS', 8000)),
      allowInsecure: false
    },
    sessionTtlDays: int('SESSION_TTL_DAYS', 14),
    allowRegistration: bool('ALLOW_REGISTRATION', true),
    cookieSecure: bool('COOKIE_SECURE', false),
    appToday: env('APP_TODAY', ''),
    ai: {
      apiKey: env('AI_API_KEY', env('GROQ_API_KEY', '')),
      baseUrl: env('AI_BASE_URL', 'https://api.groq.com/openai/v1').replace(/\/+$/, ''),
      // Groq：llama-3.3-70b-versatile 已於 2026-08-16 對免費／開發者方案下架
      model: env('AI_MODEL', 'openai/gpt-oss-120b'),
      timeoutMs: int('AI_TIMEOUT_MS', 30000)
    },
    // Fugle 富果行情：金鑰只存在後端環境變數，絕不會傳到前端或寫進日誌
    fugle: {
      apiKey: env('FUGLE_API_KEY', ''),
      restBase: 'https://api.fugle.tw/marketdata/v1.0/stock/',
      wsUrl: 'wss://api.fugle.tw/marketdata/v1.0/stock/streaming',
      wsEnabled: bool('FUGLE_WS_ENABLED', true),
      wsMaxSubscriptions: Math.max(0, int('FUGLE_WS_MAX_SUBSCRIPTIONS', 5)),
      pollSeconds: Math.max(5, int('FUGLE_POLL_SECONDS', 20)),
      restMaxPerMin: Math.max(1, int('FUGLE_REST_MAX_PER_MIN', 45)),
      allowInsecure: false
    },
    // ECPRO 電商博士商品比價 API：公開 API，不需要金鑰
    ecpro: {
      baseUrl: 'https://ecpro.tw/api/v1/',
      timeoutMs: Math.max(1000, int('ECPRO_TIMEOUT_MS', 10000)),
      cacheSeconds: Math.max(0, int('ECPRO_CACHE_SECONDS', 300)),
      maxPerMin: Math.max(1, int('ECPRO_MAX_PER_MIN', 30)),
      allowInsecure: false
    },
    // Google Places API (New)：金鑰只存在後端；申請 https://console.cloud.google.com/
    places: {
      apiKey: env('GOOGLE_PLACES_API_KEY', ''),
      baseUrl: env('GOOGLE_PLACES_BASE_URL', 'https://places.googleapis.com/'),
      timeoutMs: Math.max(3000, int('GOOGLE_PLACES_TIMEOUT_MS', 12000)),
      maxPerMin: Math.max(1, int('GOOGLE_PLACES_MAX_PER_MIN', 30)),
      allowInsecure: false
    },
    // 交通部 TDX：Client ID／Secret 只存在後端；申請 https://tdx.transportdata.tw/
    tdx: {
      clientId: env('TDX_CLIENT_ID', ''),
      clientSecret: env('TDX_CLIENT_SECRET', ''),
      tokenUrl: env('TDX_TOKEN_URL', 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token'),
      apiBase: env('TDX_API_BASE', 'https://tdx.transportdata.tw/api/basic/'),
      timeoutMs: Math.max(3000, int('TDX_TIMEOUT_MS', 15000)),
      allowInsecure: false
    },
    providers: {
      product: { mode: env('PRODUCT_PROVIDER', 'ecpro').toLowerCase(), url: env('PRODUCT_API_URL', ''), key: env('PRODUCT_API_KEY', '') },
      // tdx（預設）：交通部 TDX 票價；demo：標示示範資料；http：自訂 JSON API
      travel: { mode: env('TRAVEL_PROVIDER', 'tdx').toLowerCase(), url: env('TRAVEL_API_URL', ''), key: env('TRAVEL_API_KEY', '') },
      stock: { mode: env('STOCK_PROVIDER', 'demo'), url: env('STOCK_API_URL', ''), key: env('STOCK_API_KEY', '') }
    }
  };
  if (overrides) {
    Object.keys(overrides).forEach(function (k) {
      if (overrides[k] && typeof overrides[k] === 'object' && !Array.isArray(overrides[k]) && cfg[k]) {
        cfg[k] = Object.assign({}, cfg[k], overrides[k]);
      } else {
        cfg[k] = overrides[k];
      }
    });
  }
  return cfg;
}

module.exports = { buildConfig: buildConfig };
