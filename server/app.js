'use strict';
const http = require('http');
const { buildConfig } = require('./config');
const { Store } = require('./store');
const { createProviders } = require('./providers');
const { QuoteHub } = require('./fugle/hub');
const { EcproClient } = require('./ecpro/client');
const { TdxClient } = require('./tdx/client');
const { TdxFares } = require('./tdx/fares');
const { PlacesClient } = require('./places/client');
const httpLayer = require('./http');
const routes = require('./routes');
const stocksService = require('./services/stocks');

function createApp(overrides) {
  const cfg = buildConfig(overrides);
  const store = new Store(cfg.dataDir, cfg.redis);
  const quotes = new QuoteHub(cfg.fugle, cfg.fugle.log ? { log: cfg.fugle.log } : undefined);
  // 某位使用者目前需要的行情代號（持股＋觀察清單），新增／移除時會據此同步訂閱
  quotes.setSymbolResolver(function (userId) { return stocksService.trackedSymbols(store.getUserData(userId)); });
  const ecpro = new EcproClient(cfg.ecpro, cfg.ecpro.log ? { log: cfg.ecpro.log } : undefined);
  const tdxClient = new TdxClient(cfg.tdx, cfg.tdx.log ? { log: cfg.tdx.log } : undefined);
  const tdxFares = new TdxFares(tdxClient, cfg.tdx.log ? { log: cfg.tdx.log } : undefined);
  const places = new PlacesClient(cfg.places, cfg.places.log ? { log: cfg.places.log } : undefined);
  const app = {
    cfg: cfg, store: store, quotes: quotes, ecpro: ecpro, tdx: tdxClient, tdxFares: tdxFares, places: places,
    providers: createProviders(cfg, quotes, ecpro, tdxFares)
  };
  const router = httpLayer.createRouter();
  routes.register(router);
  app.server = http.createServer(httpLayer.handler(app, router));
  // Redis 模式要先把資料載入記憶體；檔案模式這是立即完成的 Promise
  app.ready = store.init();
  app.ready.catch(function () { /* 由呼叫端（index.js）處理並結束程序 */ });
  app.server.on('close', function () { quotes.stop(); });
  return app;
}

module.exports = { createApp: createApp };
