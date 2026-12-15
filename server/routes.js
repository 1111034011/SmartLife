'use strict';
const auth = require('./auth');
const dates = require('./dates');
const finance = require('./domain/finance');
const billsDomain = require('./domain/bills');
const V = require('./validate');
const { Raw, Sse } = require('./http');
const { ApiError, round1, newId } = require('./util');
const transactions = require('./services/transactions');
const billsService = require('./services/bills');
const savingsService = require('./services/savings');
const stocksService = require('./services/stocks');
const compare = require('./services/compare');
const meals = require('./services/meals');
const placesService = require('./services/places');
const demoSeed = require('./demoSeed');
const aiChat = require('./ai/chat');
const aiTools = require('./ai/tools');

// 商品查詢會轉送到外部的 ECPRO API，每位使用者每分鐘限制次數，避免連點或腳本造成大量請求
const productHits = new Map();
function productLimit(ctx) {
  if (ctx.app.providers.describe().product.mode !== 'ecpro') return;
  const now = Date.now();
  const list = (productHits.get(ctx.user.id) || []).filter(function (t) { return now - t < 60000; });
  if (list.length >= 20) throw new ApiError(429, 'RATE_LIMITED', '查詢太頻繁了，請稍候一下再試（每分鐘最多 20 次）');
  list.push(now);
  productHits.set(ctx.user.id, list);
}

// Google Places 搜尋：每位使用者每分鐘限制，避免連點刷額度
const placesHits = new Map();
function placesLimit(ctx) {
  const now = Date.now();
  const list = (placesHits.get(ctx.user.id) || []).filter(function (t) { return now - t < 60000; });
  if (list.length >= 12) throw new ApiError(429, 'RATE_LIMITED', '餐廳搜尋太頻繁了，請稍候一下再試（每分鐘最多 12 次）');
  list.push(now);
  placesHits.set(ctx.user.id, list);
}

function stockRealtime(app) { return !!app.providers.describe().stock.realtime; }

const chatHits = new Map();
function chatLimit(userId) {
  const now = Date.now();
  const list = (chatHits.get(userId) || []).filter(function (t) { return now - t < 60000; });
  if (list.length >= 15) throw new ApiError(429, 'RATE_LIMITED', '提問太頻繁了，請稍候一分鐘再試');
  list.push(now);
  chatHits.set(userId, list);
}

function bootstrap(ctx) {
  const app = ctx.app;
  return {
    user: auth.publicUser(Object.assign({}, ctx.user, { displayName: ctx.data.settings.displayName || ctx.user.displayName })),
    settings: ctx.data.settings,
    today: ctx.today,
    categories: transactions.categories(ctx.data),
    providers: app.providers.describe(),
    places: app.places.describe(),
    ai: { configured: aiChat.isConfigured(app.cfg), model: aiChat.isConfigured(app.cfg) ? app.cfg.ai.model : null },
    demoLoaded: demoSeed.hasDemo(ctx.data),
    options: {
      billCycles: billsDomain.CYCLE_LABEL,
      diets: meals.DIETS,
      transportModes: compare.TRANSPORT_MODES,
      placePriceLevels: placesService.ALLOWED_PRICE.map(function (c) {
        const labels = {
          PRICE_LEVEL_INEXPENSIVE: { code: c, label: '較便宜（$）', symbols: '$' },
          PRICE_LEVEL_MODERATE: { code: c, label: '中等（$$）', symbols: '$$' },
          PRICE_LEVEL_EXPENSIVE: { code: c, label: '較貴（$$$）', symbols: '$$$' },
          PRICE_LEVEL_VERY_EXPENSIVE: { code: c, label: '很貴（$$$$）', symbols: '$$$$' }
        };
        return labels[c];
      }).filter(Boolean)
    }
  };
}

async function dashboard(ctx) {
  const d = ctx.data, today = ctx.today;
  const summary = finance.monthlySummary(d, today);
  const f = finance.forecast(d, today);
  const r = dates.monthRange(summary.month);
  const monthTxs = finance.inRange(d.transactions, r.from, today);
  const portfolio = await stocksService.getPortfolio(ctx.app, d);
  const sav = savingsService.list(d, today);
  const up = billsDomain.upcoming(d, today, 31);
  return {
    isEmpty: d.transactions.length === 0 && d.bills.length === 0 && d.savingsGoals.length === 0 && d.stockTrades.length === 0,
    demoLoaded: demoSeed.hasDemo(d),
    summary: summary,
    forecast: { projectedEndBalance: f.projectedEndBalance, avgDailyVariable: f.avgDailyVariable, confidence: f.confidence },
    trend: finance.trend(d, today, 6),
    categoryBreakdown: finance.breakdown(monthTxs, 'expense'),
    categoryBudgets: finance.categoryBudgetStatus(d, today),
    upcomingBills: { total: up.total, count: up.count, items: up.items.slice(0, 6) },
    stocks: { totals: portfolio.totals, holdings: portfolio.holdings.slice(0, 4), priceInfo: portfolio.priceInfo },
    favorites: compare.listFavorites(d).slice(0, 4),
    savings: { totals: sav.totals, goals: sav.goals.slice(0, 3) }
  };
}

function analytics(ctx) {
  const period = V.oneOf(ctx.query.period, 'period', '期間', ['week', 'month'], { def: 'month' });
  const cmp = finance.comparePeriods(ctx.data, ctx.today, period);
  return {
    period: period, compare: cmp, forecast: finance.forecast(ctx.data, ctx.today),
    trend: finance.trend(ctx.data, ctx.today, 6), budgets: finance.categoryBudgetStatus(ctx.data, ctx.today)
  };
}

function register(router) {
  const R = router;

  R.get('/api/health', { auth: false }, function () { return { status: 'ok' }; });

  // ---------- 帳號 ----------
  R.post('/api/auth/register', { auth: false }, function (ctx) {
    const r = auth.register(ctx.app, ctx.body);
    ctx.setSession(r.session.token, r.session.maxAgeSec);
    return { user: auth.publicUser(r.user) };
  });
  R.post('/api/auth/login', { auth: false }, function (ctx) {
    const r = auth.login(ctx.app, ctx.body, ctx.ip);
    ctx.setSession(r.session.token, r.session.maxAgeSec);
    return { user: auth.publicUser(r.user) };
  });
  R.post('/api/auth/logout', { auth: false }, function (ctx) {
    auth.destroySession(ctx.app, ctx.token);
    ctx.clearSession();
    return { loggedOut: true };
  });
  R.get('/api/auth/me', function (ctx) { return { user: auth.publicUser(ctx.user) }; });
  R.get('/api/bootstrap', bootstrap);

  R.put('/api/settings', function (ctx) {
    const s = billsService.updateSettings(ctx.data, ctx.body);
    if (s.displayName && s.displayName !== ctx.user.displayName) {
      ctx.user.displayName = s.displayName;
      ctx.app.store.saveSystem();
    }
    return bootstrap(ctx);
  });

  R.post('/api/demo/load', function (ctx) {
    if (!demoSeed.loadDemo(ctx.data, ctx.today)) throw new ApiError(409, 'DEMO_ALREADY_LOADED', '示範資料已經載入過了');
    return bootstrap(ctx);
  });
  R.del('/api/demo', function (ctx) {
    demoSeed.clearDemo(ctx.data);
    return bootstrap(ctx);
  });

  R.get('/api/dashboard', dashboard);
  R.get('/api/analytics', analytics);

  // ---------- 收支 ----------
  R.get('/api/transactions', function (ctx) { return transactions.list(ctx.data, ctx.query); });
  R.get('/api/transactions/frequent', function (ctx) { return transactions.frequent(ctx.data, ctx.today); });
  R.get('/api/transactions/export', function (ctx) {
    const body = transactions.exportCsv(ctx.data, ctx.query);
    return new Raw(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="smartlife-transactions-' + ctx.today + '.csv"',
      'Cache-Control': 'no-store'
    }, body);
  });
  R.post('/api/transactions/import', function (ctx) {
    V.obj(ctx.body);
    return transactions.importCsv(ctx.data, ctx.body.csv, ctx.today);
  });
  R.post('/api/transactions', function (ctx) {
    const r = transactions.create(ctx.data, ctx.body, ctx.today, { requestId: ctx.body.requestId });
    return { transaction: r.tx, duplicate: r.duplicate, warning: r.warning };
  });
  R.put('/api/transactions/:id', function (ctx) {
    return { transaction: transactions.update(ctx.data, ctx.params.id, V.obj(ctx.body), ctx.today) };
  });
  R.del('/api/transactions/:id', function (ctx) {
    transactions.remove(ctx.data, ctx.params.id);
    return { deleted: true };
  });

  // ---------- 預算與帳單 ----------
  R.get('/api/budgets', function (ctx) {
    return { categoryBudgets: finance.categoryBudgetStatus(ctx.data, ctx.today), summary: finance.monthlySummary(ctx.data, ctx.today), categories: transactions.categories(ctx.data) };
  });
  R.post('/api/budgets', function (ctx) { return { budget: billsService.upsertBudget(ctx.data, ctx.body) }; });
  R.del('/api/budgets/:id', function (ctx) { billsService.removeBudget(ctx.data, ctx.params.id); return { deleted: true }; });

  R.get('/api/bills', function (ctx) { return billsService.list(ctx.data, ctx.today); });
  R.post('/api/bills', function (ctx) { return { bill: billsService.create(ctx.data, ctx.body, ctx.today) }; });
  R.put('/api/bills/:id', function (ctx) { return { bill: billsService.update(ctx.data, ctx.params.id, V.obj(ctx.body), ctx.today) }; });
  R.del('/api/bills/:id', function (ctx) { billsService.remove(ctx.data, ctx.params.id); return { deleted: true }; });
  R.post('/api/bills/:id/pay', function (ctx) {
    const r = billsService.pay(ctx.data, ctx.params.id, ctx.today, ctx.body);
    return { bill: billsDomain.decorate(r.bill, ctx.today), transaction: r.tx };
  });
  R.post('/api/bills/:id/unpay', function (ctx) {
    return { bill: billsDomain.decorate(billsService.unpay(ctx.data, ctx.params.id), ctx.today) };
  });

  // ---------- 儲蓄 ----------
  R.get('/api/savings', function (ctx) { return savingsService.list(ctx.data, ctx.today); });
  R.post('/api/savings/goals', function (ctx) { return { goal: savingsService.decorate(savingsService.createGoal(ctx.data, ctx.body), ctx.today) }; });
  R.put('/api/savings/goals/:id', function (ctx) { return { goal: savingsService.decorate(savingsService.updateGoal(ctx.data, ctx.params.id, V.obj(ctx.body)), ctx.today) }; });
  R.del('/api/savings/goals/:id', function (ctx) { savingsService.removeGoal(ctx.data, ctx.params.id); return { deleted: true }; });
  R.post('/api/savings/goals/:id/deposit', function (ctx) {
    const r = savingsService.deposit(ctx.data, ctx.params.id, ctx.body, ctx.today);
    return { deposit: r.deposit, goal: savingsService.decorate(r.goal, ctx.today) };
  });
  R.del('/api/savings/deposits/:id', function (ctx) { savingsService.removeDeposit(ctx.data, ctx.params.id); return { deleted: true }; });
  R.post('/api/savings/scenarios', function (ctx) { return savingsService.scenarios(ctx.data, ctx.body, ctx.today); });

  // ---------- 股票 ----------
  R.get('/api/stocks/portfolio', function (ctx) { return stocksService.getPortfolio(ctx.app, ctx.data); });
  // 行情連線狀態（不含任何金鑰資訊）
  R.get('/api/stocks/feed', function (ctx) {
    const hub = ctx.app.quotes;
    return { configured: hub.isConfigured(), active: stockRealtime(ctx.app), feed: hub.feedStatus() };
  });
  // 即時行情推送（SSE）：由後端中樞連 Fugle，瀏覽器只連回本站，不接觸金鑰
  R.get('/api/stocks/stream', function (ctx) {
    const app = ctx.app, hub = app.quotes, userId = ctx.user.id, token = ctx.token;
    if (!stockRealtime(app)) throw new ApiError(409, 'REALTIME_UNAVAILABLE', '尚未設定後端環境變數 FUGLE_API_KEY，無法使用即時行情推送');
    if (hub.userWatchCount(userId) >= 3) throw new ApiError(429, 'TOO_MANY_STREAMS', '同時開啟的即時連線過多，請關閉其他分頁後再試');
    const clientId = newId();
    let timer = null, lastSend = 0, listener = null, sched = null;
    return new Sse({
      keepaliveMs: 20000,
      onOpen: function (sse) {
        function push() {
          timer = null;
          if (sse.closed) return;
          lastSend = Date.now();
          const p = stocksService.livePortfolio(app, app.store.getUserData(userId));
          p.serverTime = new Date().toISOString();
          sse.send('portfolio', p);
        }
        function schedule() {
          if (timer || sse.closed) return;
          timer = setTimeout(push, Math.max(0, 1000 - (Date.now() - lastSend)));   // 每位使用者最多約每秒推送一次
        }
        sched = schedule;
        hub.watch(clientId, userId, stocksService.trackedSymbols(app.store.getUserData(userId)));
        listener = function (ev) {
          if (ev.userId && ev.userId !== userId) return;
          if (ev.symbols && ev.symbols.length) {
            const mine = stocksService.trackedSymbols(app.store.getUserData(userId));
            if (!ev.symbols.some(function (s) { return mine.indexOf(s) !== -1; })) return;
          }
          schedule();
        };
        hub.on('update', listener);
        push();
      },
      onKeepalive: function () {
        if (!auth.findSession(app, token)) return false;   // 已登出或工作階段過期
        if (sched) sched();   // 定時重推一次，讓「資料過舊」等依時間變化的狀態也能更新
        return true;
      },
      onClose: function () {
        if (listener) hub.removeListener('update', listener);
        clearTimeout(timer);
        hub.unwatch(clientId);
      }
    });
  });
  R.get('/api/stocks/trades', function (ctx) { return { items: stocksService.listTrades(ctx.data, ctx.query) }; });
  R.post('/api/stocks/trades', function (ctx) { return { trade: stocksService.createTrade(ctx.data, ctx.body, ctx.today) }; });
  R.put('/api/stocks/trades/:id', function (ctx) { return { trade: stocksService.updateTrade(ctx.data, ctx.params.id, V.obj(ctx.body), ctx.today) }; });
  R.del('/api/stocks/trades/:id', function (ctx) { stocksService.removeTrade(ctx.data, ctx.params.id); return { deleted: true }; });
  R.put('/api/stocks/prices/:symbol', function (ctx) { return stocksService.setManualPrice(ctx.data, ctx.params.symbol, ctx.body); });
  R.del('/api/stocks/prices/:symbol', function (ctx) { stocksService.removeManualPrice(ctx.data, ctx.params.symbol); return { deleted: true }; });
  R.post('/api/stocks/watchlist', function (ctx) { return { item: stocksService.addWatch(ctx.data, ctx.body) }; });
  R.del('/api/stocks/watchlist/:id', function (ctx) { stocksService.removeWatch(ctx.data, ctx.params.id); return { deleted: true }; });

  // ---------- 比價 ----------
  R.get('/api/compare/products', function (ctx) { productLimit(ctx); return compare.searchProducts(ctx.app, ctx.data, ctx.query); });
  R.get('/api/compare/products/compare', function (ctx) { productLimit(ctx); return compare.compareProducts(ctx.app, ctx.data, ctx.query); });
  R.get('/api/compare/products/history', function (ctx) { productLimit(ctx); return compare.productHistory(ctx.app, ctx.query); });
  R.get('/api/compare/hotels', function (ctx) { return compare.searchHotels(ctx.app, ctx.data, ctx.query, ctx.today); });
  R.get('/api/compare/transport', function (ctx) { return compare.searchTransport(ctx.app, ctx.data, ctx.query, ctx.today); });
  R.get('/api/manual-items', function (ctx) {
    return { items: ctx.data.manualItems.filter(function (m) { return !ctx.query.kind || m.kind === ctx.query.kind; }) };
  });
  R.post('/api/manual-items', function (ctx) { return { item: compare.createManual(ctx.data, ctx.body) }; });
  R.put('/api/manual-items/:id', function (ctx) { return { item: compare.updateManual(ctx.data, ctx.params.id, V.obj(ctx.body)) }; });
  R.del('/api/manual-items/:id', function (ctx) { compare.removeManual(ctx.data, ctx.params.id); return { deleted: true }; });
  R.get('/api/favorites', function (ctx) { return { items: compare.listFavorites(ctx.data, ctx.query.kind) }; });
  R.post('/api/favorites', function (ctx) { return { favorite: compare.addFavorite(ctx.data, ctx.body) }; });
  R.put('/api/favorites/:id', function (ctx) { return { favorite: compare.updateFavorite(ctx.data, ctx.params.id, ctx.body) }; });
  R.del('/api/favorites/:id', function (ctx) { compare.removeFavorite(ctx.data, ctx.params.id); return { deleted: true }; });

  // ---------- 餐點（使用者自行維護的菜單價格） ----------
  R.get('/api/meals', function (ctx) { return meals.search(ctx.data, ctx.query); });
  R.post('/api/meals', function (ctx) { return { meal: meals.create(ctx.data, ctx.body, ctx.today) }; });
  R.put('/api/meals/:id', function (ctx) { return { meal: meals.update(ctx.data, ctx.params.id, V.obj(ctx.body), ctx.today) }; });
  R.del('/api/meals/:id', function (ctx) { meals.remove(ctx.data, ctx.params.id); return { deleted: true }; });

  // ---------- Google Places 附近餐廳（結果不寫入資料庫） ----------
  R.post('/api/places/search', async function (ctx) {
    placesLimit(ctx);
    return placesService.search(ctx.app, ctx.body || {});
  });

  // ---------- AI ----------
  R.post('/api/ai/chat', async function (ctx) {
    chatLimit(ctx.user.id);
    V.obj(ctx.body);
    const r = await aiChat.chat(ctx.app, { data: ctx.data, today: ctx.today, save: ctx.save }, ctx.body.messages);
    return r;
  });
  R.get('/api/ai/actions', function (ctx) {
    aiTools.pruneActions(ctx.data);
    return { items: ctx.data.pendingActions.filter(function (a) { return a.status === 'pending'; }).map(aiTools.publicAction) };
  });
  function findAction(ctx) {
    const a = ctx.data.pendingActions.find(function (x) { return x.id === ctx.params.id; });
    if (!a) throw new ApiError(404, 'NOT_FOUND', '找不到這個待確認的動作');
    if (a.status !== 'pending') throw new ApiError(409, 'ACTION_CLOSED', '這個動作已經處理過了（狀態：' + a.status + '）');
    if (a.expiresAt < Date.now()) { a.status = 'expired'; ctx.save(); throw new ApiError(410, 'ACTION_EXPIRED', '這個動作已逾時，請重新向 AI 提出'); }
    return a;
  }
  R.post('/api/ai/actions/:id/confirm', function (ctx) {
    const a = findAction(ctx);
    const message = aiTools.executeAction(ctx.data, ctx.today, a);
    a.status = 'done';
    return { message: message, action: aiTools.publicAction(a) };
  });
  R.post('/api/ai/actions/:id/cancel', function (ctx) {
    const a = findAction(ctx);
    a.status = 'cancelled';
    return { action: aiTools.publicAction(a) };
  });
}

module.exports = { register: register };
