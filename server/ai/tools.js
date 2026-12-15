'use strict';
/*
 * AI 可呼叫的工具。原則：
 *  - 只能讀取「目前登入使用者」的資料（ctx.data 由 session 決定，工具無法指定其他使用者）。
 *  - 所有金額、比例、損益、預算、排序都由這裡的程式計算或由資料來源提供，AI 只負責理解與說明。
 *  - 寫入類操作只能「提出」（propose_*），存成待確認動作；使用者在畫面按下確認後才會真正執行。
 */
const dates = require('../dates');
const finance = require('../domain/finance');
const billsDomain = require('../domain/bills');
const savingsDomain = require('../domain/savings');
const transactions = require('../services/transactions');
const billsService = require('../services/bills');
const savingsService = require('../services/savings');
const stocksService = require('../services/stocks');
const compare = require('../services/compare');
const meals = require('../services/meals');
const { ApiError, newId, round2 } = require('../util');

const ACTION_TTL_MS = 15 * 60 * 1000;

function obj(props, required) {
  return { type: 'object', properties: props, required: required || [], additionalProperties: false };
}

const DEFINITIONS = [
  { name: 'get_monthly_summary', description: '取得本月（或指定月份）的收入、支出、可用餘額、未支付帳單預留、儲蓄預留、預算剩餘與月底預估。回答「這個月還剩多少錢」「月底大約剩多少」時使用。',
    parameters: obj({ month: { type: 'string', description: '格式 YYYY-MM；省略代表本月。非本月只提供已發生的收支。' } }) },
  { name: 'analyze_expenses', description: '分析指定期間的支出類別排行、占比、平均每日支出，以及與上一期比較與分類預算使用狀況。回答「哪一類支出最多」時使用。',
    parameters: obj({
      period: { type: 'string', enum: ['this_week', 'last_week', 'this_month', 'last_month', 'custom'] },
      from: { type: 'string', description: 'period=custom 時必填，YYYY-MM-DD' }, to: { type: 'string', description: 'period=custom 時必填，YYYY-MM-DD' },
      top_n: { type: 'integer', description: '最多回傳幾個類別，預設 8' }
    }, ['period']) },
  { name: 'get_upcoming_bills', description: '列出未支付與即將到期的固定帳單與訂閱（含逾期）。回答「還有哪些帳單沒繳」時使用。',
    parameters: obj({ days_ahead: { type: 'integer', description: '往後看幾天，預設 31' }, include_paid: { type: 'boolean', description: '是否一併列出本期已支付項目' } }) },
  { name: 'calculate_saving_plan', description: '省錢與儲蓄計算：給「每天少花多少、持續幾天」算出可節省金額；並回傳各儲蓄目標的完成比例與建議每月存款額。',
    parameters: obj({
      daily_reduction: { type: 'number', description: '每天減少的支出（新臺幣）' }, days: { type: 'integer', description: '持續天數' },
      goal_name: { type: 'string', description: '要套用的儲蓄目標名稱（可省略）' }
    }) },
  { name: 'get_stock_portfolio', description: '取得股票持有狀況：持股、投入成本、市值、未實現損益、已實現損益、股息，並附價格來源與更新時間。只提供紀錄，不做投資建議。', parameters: obj({}) },
  { name: 'search_products', description: '搜尋商品價格並由低到高比較。資料來源可能是 ECPRO 電商博士（momo、PChome、部分品牌官網，不含所有電商；沒有運費資料，shipping 為 null）、示範資料（isDemo=true）或使用者手動輸入，需依 dataSource 與 isDemo 說明。價格可能變動，請提醒以購物平台結帳頁為準，不可說「保證最低價」。',
    parameters: obj({ keyword: { type: 'string' }, max_price: { type: 'number', description: '價格上限' } }, ['keyword']) },
  { name: 'search_travel_prices', description: '搜尋台灣交通票價（台鐵／高鐵／公路客運）。資料來源可能是交通部 TDX（source=交通部 TDX）、示範資料（isDemo=true）或使用者手動輸入。需要 origin、destination、date、guests。mode 可選 all／tra／thsr／intercity。缺少條件時請先詢問，不要猜。不可宣稱涵蓋機票、捷運或全市公車票價。票價以業者公告為準。',
    parameters: obj({
      type: { type: 'string', enum: ['transport'], description: '僅支援 transport（住宿功能已移除）' },
      origin: { type: 'string' }, destination: { type: 'string' },
      date: { type: 'string', description: '出發日 YYYY-MM-DD' },
      guests: { type: 'integer', description: '人數' },
      mode: { type: 'string', enum: ['all', 'tra', 'thsr', 'intercity'], description: '交通方式，預設 all' },
      max_total: { type: 'number', description: '總價預算上限' }
    }, ['origin', 'destination', 'date', 'guests']) },
  { name: 'search_meals', description: '依每餐預算、飲食類別、關鍵字搜尋「使用者自行維護的菜單資料」（含來源與確認日期）。這不是 Google Places 附近餐廳搜尋；Places 只有店家價格等級、沒有單餐價格。至少需要預算、飲食類別或關鍵字其中一項。',
    parameters: obj({ max_price: { type: 'number' }, diet: { type: 'string', enum: ['葷食', '素食', '健康輕食', '高蛋白'] }, keyword: { type: 'string' } }) },
  { name: 'find_transactions', description: '查詢收支紀錄（取得紀錄 id，供修改或刪除時使用）。',
    parameters: obj({
      keyword: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, type: { type: 'string', enum: ['income', 'expense'] },
      category: { type: 'string' }, limit: { type: 'integer', description: '預設 10，最多 20' }
    }) },
  { name: 'propose_add_transaction', description: '提出新增一筆收支紀錄。不會直接寫入，需使用者在畫面確認。',
    parameters: obj({
      type: { type: 'string', enum: ['income', 'expense'] }, date: { type: 'string', description: 'YYYY-MM-DD，省略代表今天' },
      category: { type: 'string' }, amount: { type: 'number' }, title: { type: 'string' }, note: { type: 'string' }
    }, ['type', 'category', 'amount']) },
  { name: 'propose_update_transaction', description: '提出修改一筆既有收支紀錄（需先用 find_transactions 取得 id）。需使用者確認才會執行。',
    parameters: obj({
      transaction_id: { type: 'string' }, date: { type: 'string' }, category: { type: 'string' }, amount: { type: 'number' },
      title: { type: 'string' }, note: { type: 'string' }
    }, ['transaction_id']) },
  { name: 'propose_delete_transaction', description: '提出刪除一筆收支紀錄（需先用 find_transactions 取得 id）。需使用者確認才會執行。',
    parameters: obj({ transaction_id: { type: 'string' } }, ['transaction_id']) },
  { name: 'propose_mark_bill_paid', description: '提出將某張帳單標記為已支付（會同步記一筆支出）。需先用 get_upcoming_bills 取得帳單 id，且需使用者確認。',
    parameters: obj({ bill_id: { type: 'string' } }, ['bill_id']) }
];

function nt(n) { return (n < 0 ? '-' : '') + 'NT$' + Math.abs(n).toLocaleString('en-US'); }

function missing(list, hint) {
  return { error: 'MISSING_PARAMETERS', missing: list, message: '缺少必要條件：' + list.join('、') + '。' + (hint || '請先向使用者詢問，不要自行假設。') };
}

function trimItem(it) {
  const out = {
    id: it.id, name: it.name || it.carrier, platform: it.platform || it.mode || '', kind: it.kind, total: it.total,
    source: it.source, updatedAt: it.updatedAt, isDemo: !!it.isDemo, entry: it.via
  };
  if (it.kind === 'product') { out.price = it.price; out.shipping = it.shipping; }
  if (it.kind === 'transport') {
    Object.assign(out, {
      route: it.origin + '→' + it.destination, mode: it.mode, trainType: it.trainType,
      ticketType: it.ticketType, fareClass: it.fareClass,
      departTime: it.departTime, arriveTime: it.arriveTime, pricePerPerson: it.pricePerPerson,
      conditions: it.conditions, dataService: it.dataService || ''
    });
  }
  if (it.url) out.url = it.url;
  return out;
}

function searchOutput(r, extra) {
  return Object.assign({
    count: r.count, items: r.items.slice(0, 8).map(trimItem),
    note: r.count > 8 ? '僅列出最便宜的 8 筆，共 ' + r.count + ' 筆' : '',
    dataSource: { isDemo: r.meta.isDemo, source: r.meta.source, updatedAt: r.meta.updatedAt, notice: r.meta.notice, providerError: r.meta.providerError || null }
  }, extra || {});
}

function pruneActions(data) {
  const now = Date.now();
  data.pendingActions = data.pendingActions.filter(function (a) { return a.status === 'pending' ? a.expiresAt > now : now - a.expiresAt < 3600 * 1000; });
}

function propose(ctx, type, payload, summary) {
  pruneActions(ctx.data);
  if (ctx.data.pendingActions.filter(function (a) { return a.status === 'pending'; }).length >= 20) {
    throw new ApiError(400, 'TOO_MANY_PENDING', '待確認的動作太多，請先處理或取消既有的待確認項目');
  }
  const a = { id: newId(), type: type, payload: payload, summary: summary, status: 'pending', createdAt: new Date().toISOString(), expiresAt: Date.now() + ACTION_TTL_MS };
  ctx.data.pendingActions.push(a);
  ctx.newPending.push(publicAction(a));
  ctx.save();
  return { pending_action_id: a.id, status: 'awaiting_user_confirmation', summary: summary, instruction: '尚未執行。請告知使用者：畫面下方已出現確認卡片，按下「確認」才會真正寫入，也可以取消。' };
}

function publicAction(a) {
  return { id: a.id, type: a.type, summary: a.summary, status: a.status, expiresAt: a.expiresAt };
}

function describeTx(t) { return t.date + '・' + (t.type === 'income' ? '收入' : '支出') + '・' + t.category + '・' + t.title + '・' + nt(t.amount); }

const HANDLERS = {
  get_monthly_summary: async function (a, ctx) {
    const ym = a.month || dates.monthKey(ctx.today);
    if (!dates.isValidMonth(ym)) return { error: 'INVALID_MONTH', message: 'month 必須是 YYYY-MM 格式' };
    if (ym !== dates.monthKey(ctx.today)) return finance.monthSummaryFor(ctx.data, ym, ctx.today);
    const s = finance.monthlySummary(ctx.data, ctx.today);
    const f = finance.forecast(ctx.data, ctx.today);
    return {
      month: s.month, asOf: ctx.today, daysElapsed: s.daysElapsed, daysRemaining: s.daysRemaining,
      income: s.income, expense: s.expense, fixedExpense: s.fixedExpense, variableExpense: s.variableExpense,
      unpaidBills: { total: s.unpaidBills.total, count: s.unpaidBills.count, items: s.unpaidBills.items.map(function (b) { return { id: b.id, name: b.name, amount: b.amount, dueDate: b.dueDate, status: b.status }; }) },
      savings: s.savings, availableBalance: s.availableBalance,
      availableBalanceFormula: '本月收入 − 本月支出 − 未支付帳單預留 − 待存儲蓄預留',
      budget: s.budget,
      forecast: { avgDailyVariableExpense: f.avgDailyVariable, projectedVariableRemaining: f.projectedVariableRemaining, projectedEndOfMonthBalance: f.projectedEndBalance, confidence: f.confidence, notes: f.notes },
      categoryBudgets: finance.categoryBudgetStatus(ctx.data, ctx.today)
    };
  },

  analyze_expenses: async function (a, ctx) {
    const today = ctx.today;
    const topN = Math.min(Math.max(parseInt(a.top_n, 10) || 8, 1), 20);
    let out;
    if (a.period === 'this_week' || a.period === 'this_month') {
      const c = finance.comparePeriods(ctx.data, today, a.period === 'this_week' ? 'week' : 'month');
      out = { period: a.period, current: c.current, previous: c.previous, previousFull: { expense: c.previousFull.expense, income: c.previousFull.income }, change: c.change, categoryChanges: c.categoryChanges.slice(0, topN) };
      out.current = Object.assign({}, c.current, { byCategory: c.current.byCategory.slice(0, topN) });
      out.previous = { from: c.previous.from, to: c.previous.to, expense: c.previous.expense, income: c.previous.income, avgDailyExpense: c.previous.avgDailyExpense };
      if (a.period === 'this_month') out.categoryBudgets = finance.categoryBudgetStatus(ctx.data, today);
    } else {
      let from, to;
      if (a.period === 'last_week') { const ws = dates.weekStart(today); from = dates.addDays(ws, -7); to = dates.addDays(ws, -1); }
      else if (a.period === 'last_month') { const r = dates.monthRange(dates.shiftMonth(dates.monthKey(today), -1)); from = r.from; to = r.to; }
      else if (a.period === 'custom') {
        if (!a.from || !a.to) return missing(['from', 'to'], '自訂期間需要起訖日期。');
        if (!dates.isValidDate(a.from) || !dates.isValidDate(a.to) || a.from > a.to) return { error: 'INVALID_RANGE', message: '日期區間不正確' };
        from = a.from; to = a.to > today ? today : a.to;
      } else return { error: 'INVALID_PERIOD', message: 'period 不正確' };
      const st = finance.periodStats(ctx.data, from, to);
      out = { period: a.period, stats: Object.assign({}, st, { byCategory: st.byCategory.slice(0, topN) }) };
    }
    return out;
  },

  get_upcoming_bills: async function (a, ctx) {
    const days = Math.min(Math.max(parseInt(a.days_ahead, 10) || 31, 1), 400);
    const up = billsDomain.upcoming(ctx.data, ctx.today, days);
    const res = {
      asOf: ctx.today, daysAhead: days, unpaidTotal: up.total, count: up.count,
      items: up.items.map(function (b) { return { id: b.id, name: b.name, kind: b.kind, amount: b.amount, dueDate: b.dueDate, daysUntilDue: b.daysUntilDue, status: b.status, cycle: b.cycleLabel }; })
    };
    if (a.include_paid) {
      res.paidThisCycle = ctx.data.bills.filter(function (b) { return b.paid; }).map(function (b) { return { id: b.id, name: b.name, amount: b.amount, paidDate: b.paidDate }; });
    }
    return res;
  },

  calculate_saving_plan: async function (a, ctx) {
    const list = savingsService.list(ctx.data, ctx.today);
    const out = {
      goals: list.goals.map(function (g) { return { id: g.id, name: g.name, targetAmount: g.targetAmount, currentAmount: g.currentAmount, deadline: g.deadline, completionPct: g.progress.pct, remaining: g.progress.remaining, suggestedMonthlyDeposit: g.progress.suggestedMonthly, overdue: g.progress.overdue }; })
    };
    if (a.daily_reduction !== undefined || a.days !== undefined) {
      if (a.daily_reduction === undefined || a.days === undefined) return missing([a.daily_reduction === undefined ? 'daily_reduction' : 'days'], '省錢試算需要「每天少花多少」與「持續幾天」。');
      let goal = null;
      if (a.goal_name) {
        goal = ctx.data.savingsGoals.find(function (g) { return g.name.indexOf(a.goal_name) !== -1 || a.goal_name.indexOf(g.name) !== -1; }) || null;
        if (!goal) out.goalNotFound = '找不到名稱包含「' + a.goal_name + '」的儲蓄目標';
      }
      const r = savingsService.scenarios(ctx.data, { goalId: goal ? goal.id : null, scenarios: [{ dailyReduction: a.daily_reduction, days: a.days }] }, ctx.today);
      out.scenario = r.results[0];
    }
    return out;
  },

  get_stock_portfolio: async function (a, ctx) {
    const p = await stocksService.getPortfolio(ctx.app, ctx.data);
    return {
      totals: p.totals,
      holdings: p.holdings.map(function (h) {
        return { symbol: h.symbol, name: h.name, shares: h.shares, avgCost: h.avgCost, cost: h.cost, price: h.price, marketValue: h.marketValue, unrealizedPnl: h.unrealizedPnl, pnlPct: h.pnlPct,
          priceSource: h.quote ? h.quote.sourceLabel : '無價格', priceUpdatedAt: h.quote ? h.quote.updatedAt : null, priceIsDemo: h.quote ? h.quote.isDemo : null };
      }),
      priceInfo: p.priceInfo,
      disclaimer: '僅為資產紀錄與資訊整理，不構成投資建議。'
    };
  },

  search_products: async function (a, ctx) {
    if (!a.keyword) return missing(['keyword']);
    const r = await compare.searchProducts(ctx.app, ctx.data, { keyword: a.keyword, maxPrice: a.max_price });
    return searchOutput(r, { cheapestFirst: true });
  },

  search_travel_prices: async function (a, ctx) {
    if (a.type && a.type !== 'transport') {
      return { error: 'HOTEL_REMOVED', message: '住宿房價功能已移除。請改查交通票價（type=transport），並提供 origin、destination、date、guests。' };
    }
    const m = [];
    if (!a.origin) m.push('origin');
    if (!a.destination) m.push('destination');
    if (!a.date) m.push('date');
    if (!a.guests) m.push('guests');
    if (m.length) return missing(m);
    const r = await compare.searchTransport(ctx.app, ctx.data, {
      origin: a.origin, destination: a.destination, date: a.date,
      passengers: a.guests, mode: a.mode || 'all', maxTotal: a.max_total
    }, ctx.today);
    return searchOutput(r, {
      query: r.query,
      disclaimer: r.disclaimer,
      notices: r.notices,
      noteExtra: '僅涵蓋已串接且 TDX 有票價欄位的運具（台鐵／高鐵／公路客運）。不含機票價格。'
    });
  },

  search_meals: async function (a, ctx) {
    if (a.max_price === undefined && !a.diet && !a.keyword) return missing(['max_price 或 diet 或 keyword'], '請先詢問使用者每餐預算或飲食偏好。');
    const r = meals.search(ctx.data, { budget: a.max_price, diet: a.diet, q: a.keyword });
    return {
      count: r.count, stats: r.stats, dataNote: '餐點資料來自使用者自己登錄的資料庫（含來源與確認日期），標示 demo 者為示範資料。',
      items: r.items.slice(0, 10).map(function (m) { return { id: m.id, name: m.name, price: m.price, location: m.location, diet: m.diet, source: m.source, verifiedDate: m.verifiedDate, isDemo: !!m.demo }; })
    };
  },

  find_transactions: async function (a, ctx) {
    const limit = Math.min(Math.max(parseInt(a.limit, 10) || 10, 1), 20);
    const r = transactions.list(ctx.data, { q: a.keyword, from: a.from, to: a.to, type: a.type, category: a.category });
    return { total: r.total, items: r.items.slice(0, limit).map(function (t) { return { id: t.id, date: t.date, type: t.type, category: t.category, title: t.title, amount: t.amount, note: t.note, linkedToBill: !!t.billId }; }) };
  },

  propose_add_transaction: async function (a, ctx) {
    const input = { type: a.type, date: a.date || ctx.today, category: a.category, amount: a.amount, title: a.title, note: a.note };
    const f = transactions.normalize(input, ctx.today);
    return propose(ctx, 'add_transaction', f, '新增' + describeTx(f));
  },

  propose_update_transaction: async function (a, ctx) {
    const tx = transactions.find(ctx.data, a.transaction_id);
    const patch = {};
    ['date', 'category', 'amount', 'title', 'note'].forEach(function (k) { if (a[k] !== undefined) patch[k] = a[k]; });
    if (!Object.keys(patch).length) return missing(['要修改的欄位'], '請問使用者要修改哪些欄位。');
    const merged = transactions.normalize(Object.assign({}, tx, patch), ctx.today);
    return propose(ctx, 'update_transaction', { id: tx.id, patch: patch }, '修改紀錄：' + describeTx(tx) + ' → ' + describeTx(merged));
  },

  propose_delete_transaction: async function (a, ctx) {
    const tx = transactions.find(ctx.data, a.transaction_id);
    return propose(ctx, 'delete_transaction', { id: tx.id }, '刪除紀錄：' + describeTx(tx) + (tx.billId ? '（此筆由帳單支付產生，刪除後帳單會還原為未支付）' : ''));
  },

  propose_mark_bill_paid: async function (a, ctx) {
    const b = billsService.find(ctx.data, a.bill_id);
    if (b.paid) return { error: 'ALREADY_PAID', message: '「' + b.name + '」這一期已經是已支付狀態' };
    return propose(ctx, 'mark_bill_paid', { id: b.id }, '將帳單「' + b.name + '」（' + nt(b.amount) + '，到期日 ' + b.dueDate + '）標記為已支付，並記一筆 ' + nt(b.amount) + ' 的支出');
  }
};

function createToolbox(app, ctx) {
  const c = Object.assign({ app: app, newPending: [] }, ctx);
  return {
    ctx: c,
    definitions: DEFINITIONS.map(function (d) { return { type: 'function', function: d }; }),
    run: async function (name, args) {
      const h = HANDLERS[name];
      if (!h) return { error: 'UNKNOWN_TOOL', message: '沒有名為 ' + name + ' 的工具' };
      try {
        return await h(args || {}, c);
      } catch (e) {
        if (e instanceof ApiError) return { error: e.code, message: e.message, details: e.details };
        console.error('[tool error]', name, e && e.stack ? e.stack : e);
        return { error: 'TOOL_FAILED', message: '工具執行失敗' };
      }
    }
  };
}

// ---------- 使用者確認後執行 ----------
function executeAction(data, today, action) {
  if (action.type === 'add_transaction') {
    const r = transactions.create(data, action.payload, today, { requestId: 'ai_' + action.id });
    return '已新增：' + describeTx(r.tx);
  }
  if (action.type === 'update_transaction') {
    const tx = transactions.update(data, action.payload.id, action.payload.patch, today);
    return '已修改：' + describeTx(tx);
  }
  if (action.type === 'delete_transaction') {
    const tx = transactions.remove(data, action.payload.id);
    return '已刪除：' + describeTx(tx);
  }
  if (action.type === 'mark_bill_paid') {
    const r = billsService.pay(data, action.payload.id, today, {});
    return '已將「' + r.bill.name + '」標記為已支付並記帳 ' + nt(r.tx.amount);
  }
  throw new ApiError(400, 'UNKNOWN_ACTION', '不支援的動作類型');
}

module.exports = { createToolbox: createToolbox, executeAction: executeAction, publicAction: publicAction, pruneActions: pruneActions, DEFINITIONS: DEFINITIONS };
