'use strict';
// 零依賴測試：node test/run.js
// 使用固定的「今天」（2026-12-14）與暫存資料夾，啟動真實的伺服器後以 HTTP 呼叫驗證。
// 測試不得使用使用者 .env 的設定（避免連到外部 ECPRO／Fugle）：環境變數優先於 .env
process.env.PRODUCT_PROVIDER = 'demo';
process.env.TRAVEL_PROVIDER = 'demo';
process.env.TDX_CLIENT_ID = '';
process.env.TDX_CLIENT_SECRET = '';
process.env.FUGLE_API_KEY = '';
process.env.UPSTASH_REDIS_REST_URL = ''; // 測試一律用檔案模式，避免誤連真實 Redis
process.env.UPSTASH_REDIS_REST_TOKEN = '';
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/app');
const dates = require('../server/dates');
const finance = require('../server/domain/finance');
const csv = require('../server/domain/csv');

const TODAY = '2026-12-14';
const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

function request(base, method, url, body, cookie, headers) {
  return new Promise(function (resolve, reject) {
    const u = new URL(url, base);
    const payload = body === undefined ? null : JSON.stringify(body);
    const h = Object.assign({}, headers || {});
    if (payload) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(payload); }
    if (cookie) h.Cookie = cookie;
    const req = http.request(u, { method: method, headers: h }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        const sc = res.headers['set-cookie'];
        resolve({ status: res.statusCode, json: json, text: text, headers: res.headers, cookie: sc ? sc[0].split(';')[0] : null });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function listen(server) {
  return new Promise(function (resolve) { server.listen(0, '127.0.0.1', function () { resolve('http://127.0.0.1:' + server.address().port); }); });
}

function client(base) {
  const c = { cookie: null };
  ['get', 'post', 'put', 'del'].forEach(function (m) {
    c[m] = async function (url, body) {
      const r = await request(base, m === 'del' ? 'DELETE' : m.toUpperCase(), url, body, c.cookie);
      if (r.cookie && /^sid=./.test(r.cookie)) c.cookie = r.cookie;
      return r;
    };
  });
  return c;
}

function ok(r, label) {
  assert.ok(r.json && r.json.ok, (label || '') + ' 預期成功，實際 ' + r.status + ' ' + r.text.slice(0, 300));
  return r.json.data;
}
function bad(r, status, code) {
  assert.strictEqual(r.status, status, '預期 HTTP ' + status + '，實際 ' + r.status + ' ' + r.text.slice(0, 300));
  if (code) assert.strictEqual(r.json.error.code, code);
  return r.json.error;
}

let tmp, app, base;
let mockLlm, llmScript;

async function setup() {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smartlife-test-'));
  // 模擬 OpenAI 相容的 LLM（依腳本逐步回應，用來測試工具呼叫流程）
  llmScript = [];
  mockLlm = http.createServer(function (req, res) {
    const chunks = [];
    req.on('data', function (c) { chunks.push(c); });
    req.on('end', function () {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      mockLlm.lastBody = body;
      mockLlm.calls = (mockLlm.calls || 0) + 1;
      const step = llmScript.shift();
      const msg = typeof step === 'function' ? step(body) : step;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: msg }] }));
    });
  });
  const llmBase = await listen(mockLlm);
  // 測試一律不使用真實的 Fugle 金鑰（避免 .env 影響測試結果、也避免測試連到外部）
  app = createApp({ dataDir: tmp, appToday: TODAY, fugle: { apiKey: '' }, ai: { apiKey: 'test-key', baseUrl: llmBase, model: 'mock', timeoutMs: 5000 } });
  base = await listen(app.server);
}

async function register(email) {
  const c = client(base);
  ok(await c.post('/api/auth/register', { email: email, password: 'password123', displayName: email.split('@')[0] }), 'register');
  return c;
}

// ---------------- 單元測試 ----------------
test('日期工具：月底與跨月邊界', function () {
  assert.strictEqual(dates.addMonthsClamped('2027-01-31', 1, 31), '2027-02-28');
  assert.strictEqual(dates.addMonthsClamped('2027-02-28', 1, 31), '2027-03-31');
  assert.strictEqual(dates.addMonthsClamped('2028-02-29', 12, 29), '2029-02-28');
  assert.strictEqual(dates.weekStart('2026-12-14'), '2026-12-14'); // 週一
  assert.strictEqual(dates.weekStart('2026-12-13'), '2026-12-07'); // 週日
  assert.strictEqual(dates.shiftMonth('2026-01', -1), '2025-12');
  assert.strictEqual(dates.isValidDate('2026-02-30'), false);
  assert.strictEqual(dates.diffDays('2026-12-14', '2027-01-01'), 18);
});

test('CSV 解析：引號、逗號、換行、BOM', function () {
  const rows = csv.parseCsv('\uFEFFa,b\r\n"x,1","line1\nline2"\r\n"he said ""hi""",z\r\n');
  assert.deepStrictEqual(rows, [['a', 'b'], ['x,1', 'line1\nline2'], ['he said "hi"', 'z']]);
  assert.throws(function () { csv.parseCsv('a,"b'); });
});

test('財務計算：空資料不會產生 NaN/Infinity', function () {
  const data = require('../server/store').defaultUserData();
  const s = finance.monthlySummary(data, TODAY);
  assert.strictEqual(s.income, 0);
  assert.strictEqual(s.availableBalance, 0);
  const f = finance.forecast(data, TODAY);
  assert.strictEqual(f.projectedEndBalance, 0);
  assert.strictEqual(f.confidence, 'none');
  const c = finance.comparePeriods(data, TODAY, 'month');
  assert.strictEqual(c.change.expensePct, null);
  assert.ok(isFinite(f.avgDailyVariable));
});

// ---------------- API 測試 ----------------
test('未登入不能存取；註冊、登入、登出', async function () {
  const anon = client(base);
  bad(await anon.get('/api/transactions'), 401, 'UNAUTHENTICATED');
  const a = client(base);
  bad(await a.post('/api/auth/register', { email: 'bad', password: 'password123' }), 400, 'VALIDATION_ERROR');
  bad(await a.post('/api/auth/register', { email: 'x@y.com', password: 'short' }), 400, 'VALIDATION_ERROR');
  ok(await a.post('/api/auth/register', { email: 'a@test.com', password: 'password123', displayName: 'Alice' }));
  bad(await client(base).post('/api/auth/register', { email: 'A@test.com', password: 'password123' }), 409, 'EMAIL_EXISTS');
  assert.strictEqual(ok(await a.get('/api/auth/me')).user.email, 'a@test.com');
  bad(await client(base).post('/api/auth/login', { email: 'a@test.com', password: 'wrongpass1' }), 401, 'INVALID_CREDENTIALS');
  const again = client(base);
  ok(await again.post('/api/auth/login', { email: 'a@test.com', password: 'password123' }));
  ok(await again.post('/api/auth/logout', {}));
  bad(await again.get('/api/auth/me'), 401);
});

test('使用者資料隔離：B 無法讀取或修改 A 的資料', async function () {
  const a = await register('iso-a@test.com');
  const b = await register('iso-b@test.com');
  const tx = ok(await a.post('/api/transactions', { type: 'expense', date: TODAY, category: '餐費', amount: 100, title: 'A 的午餐' })).transaction;
  assert.strictEqual(ok(await b.get('/api/transactions')).total, 0);
  bad(await b.put('/api/transactions/' + tx.id, { type: 'expense', date: TODAY, category: '餐費', amount: 1 }), 404);
  bad(await b.del('/api/transactions/' + tx.id), 404);
  assert.strictEqual(ok(await a.get('/api/transactions')).total, 1);
  const bill = ok(await a.post('/api/bills', { name: 'A 帳單', amount: 100, dueDate: '2026-12-20', cycle: 'monthly' })).bill;
  bad(await b.post('/api/bills/' + bill.id + '/pay', {}), 404);
  const goal = ok(await a.post('/api/savings/goals', { name: 'g', targetAmount: 1000, deadline: '2027-06-01' })).goal;
  bad(await b.post('/api/savings/goals/' + goal.id + '/deposit', { amount: 10 }), 404);
});

test('收支：驗證、未來日期、requestId 防重複、修改刪除', async function () {
  const c = await register('tx@test.com');
  bad(await c.post('/api/transactions', { type: 'expense', date: TODAY, category: '餐費', amount: -5 }), 400, 'VALIDATION_ERROR');
  bad(await c.post('/api/transactions', { type: 'expense', date: TODAY, category: '餐費', amount: 'abc' }), 400);
  bad(await c.post('/api/transactions', { type: 'expense', date: '2026-02-30', category: '餐費', amount: 5 }), 400);
  bad(await c.post('/api/transactions', { type: 'expense', date: '2026-12-15', category: '餐費', amount: 5 }), 400);
  bad(await c.post('/api/transactions', { type: 'other', date: TODAY, category: '餐費', amount: 5 }), 400);
  const r1 = ok(await c.post('/api/transactions', { type: 'expense', date: TODAY, category: '餐費', amount: 80, title: '早餐', requestId: 'req-1' }));
  const r2 = ok(await c.post('/api/transactions', { type: 'expense', date: TODAY, category: '餐費', amount: 80, title: '早餐', requestId: 'req-1' }));
  assert.strictEqual(r2.duplicate, true);
  assert.strictEqual(r1.transaction.id, r2.transaction.id);
  assert.strictEqual(ok(await c.get('/api/transactions')).total, 1);
  ok(await c.put('/api/transactions/' + r1.transaction.id, { type: 'expense', date: TODAY, category: '餐費', amount: 95, title: '早餐', note: '改價' }));
  assert.strictEqual(ok(await c.get('/api/transactions')).summary.expense, 95);
  ok(await c.del('/api/transactions/' + r1.transaction.id));
  assert.strictEqual(ok(await c.get('/api/transactions')).total, 0);
});

test('篩選：日期區間、類別、類型、關鍵字', async function () {
  const c = await register('filter@test.com');
  const mk = function (date, type, cat, amount, title) { return c.post('/api/transactions', { type: type, date: date, category: cat, amount: amount, title: title }); };
  ok(await mk('2026-12-01', 'expense', '餐費', 100, '拉麵'));
  ok(await mk('2026-12-10', 'expense', '交通', 50, '捷運'));
  ok(await mk('2026-12-12', 'income', '打工薪水', 3000, '薪水'));
  assert.strictEqual(ok(await c.get('/api/transactions?from=2026-12-05&to=2026-12-31')).total, 2);
  assert.strictEqual(ok(await c.get('/api/transactions?category=' + encodeURIComponent('餐費'))).total, 1);
  assert.strictEqual(ok(await c.get('/api/transactions?type=income')).summary.income, 3000);
  assert.strictEqual(ok(await c.get('/api/transactions?q=' + encodeURIComponent('捷運'))).total, 1);
  bad(await c.get('/api/transactions?from=2026-12-31&to=2026-12-01'), 400);
});

test('帳單：標記已支付不會重複扣除，改為未繳可還原', async function () {
  const c = await register('bill@test.com');
  ok(await c.post('/api/transactions', { type: 'income', date: '2026-12-01', category: '生活費', amount: 10000 }));
  const bill = ok(await c.post('/api/bills', { name: '網路費', amount: 1000, dueDate: '2026-12-20', cycle: 'monthly' })).bill;
  let s = ok(await c.get('/api/dashboard')).summary;
  assert.strictEqual(s.unpaidBills.total, 1000);
  assert.strictEqual(s.expense, 0);
  assert.strictEqual(s.availableBalance, 9000);
  ok(await c.post('/api/bills/' + bill.id + '/pay', {}));
  s = ok(await c.get('/api/dashboard')).summary;
  assert.strictEqual(s.unpaidBills.total, 0);
  assert.strictEqual(s.expense, 1000);
  assert.strictEqual(s.availableBalance, 9000, '已支付後可用餘額不應再少 1000');
  bad(await c.post('/api/bills/' + bill.id + '/pay', {}), 409, 'ALREADY_PAID');
  ok(await c.post('/api/bills/' + bill.id + '/unpay', {}));
  s = ok(await c.get('/api/dashboard')).summary;
  assert.strictEqual(s.unpaidBills.total, 1000);
  assert.strictEqual(s.expense, 0);
  // 刪除關聯支出 → 帳單還原為未繳
  ok(await c.post('/api/bills/' + bill.id + '/pay', {}));
  const tx = ok(await c.get('/api/transactions?category=' + encodeURIComponent('固定帳單'))).items[0];
  bad(await c.put('/api/transactions/' + tx.id, { type: 'expense', date: TODAY, category: '餐費', amount: 1000 }), 400, 'LOCKED_FIELD');
  ok(await c.del('/api/transactions/' + tx.id));
  assert.strictEqual(ok(await c.get('/api/bills')).items[0].paid, false);
});

test('帳單：下個月才到期的不佔用本月、逾期仍計入、已付週期帳單自動滾動', async function () {
  const c = await register('bill2@test.com');
  ok(await c.post('/api/bills', { name: '下月到期', amount: 500, dueDate: '2027-01-05', cycle: 'monthly' }));
  ok(await c.post('/api/bills', { name: '已逾期', amount: 300, dueDate: '2026-12-01', cycle: 'monthly' }));
  assert.strictEqual(ok(await c.get('/api/dashboard')).summary.unpaidBills.total, 300);
  const list = ok(await c.get('/api/bills')).items;
  assert.strictEqual(list.find(function (b) { return b.name === '已逾期'; }).status, 'overdue');
  // 補繳逾期帳單：到期日已過 → 直接滾動到下一期（2027-01-01）且回到未繳
  const od = list.find(function (b) { return b.name === '已逾期'; });
  ok(await c.post('/api/bills/' + od.id + '/pay', {}));
  const after = ok(await c.get('/api/bills')).items.find(function (b) { return b.name === '已逾期'; });
  assert.strictEqual(after.dueDate, '2027-01-01');
  assert.strictEqual(after.paid, false);
  const s = ok(await c.get('/api/dashboard')).summary;
  assert.strictEqual(s.expense, 300);
  assert.strictEqual(s.unpaidBills.total, 0);
});

test('月底預估：公式與邊界', async function () {
  const c = await register('fc@test.com');
  ok(await c.put('/api/settings', { monthlyBudget: 20000, savingsReserve: 2000 }));
  ok(await c.post('/api/transactions', { type: 'income', date: '2026-12-05', category: '生活費', amount: 15000 }));
  ok(await c.post('/api/transactions', { type: 'expense', date: '2026-12-10', category: '餐費', amount: 1400 }));
  ok(await c.post('/api/bills', { name: '電信', amount: 600, dueDate: '2026-12-25', cycle: 'monthly' }));
  const a = ok(await c.get('/api/analytics?period=month'));
  const f = a.forecast;
  // 已過 14 天、剩 17 天；日均變動 = 1400/14 = 100；預估剩餘 = 1700
  assert.strictEqual(f.avgDailyVariable, 100);
  assert.strictEqual(f.projectedVariableRemaining, 1700);
  // 可用餘額 = 15000 - 1400 - 600 - 2000(待存預留) = 11000；月底 = 11000 - 1700 = 9300
  assert.strictEqual(f.availableBalance, 11000);
  assert.strictEqual(f.projectedEndBalance, 9300);
  assert.strictEqual(f.chart.actual[13], 1400);
  assert.strictEqual(f.chart.projected[30], 1400 + 1700 + 600);
  // 預算剩餘 = (20000 - 2000) - 1400 - 600 = 16000
  assert.strictEqual(ok(await c.get('/api/dashboard')).summary.budget.remaining, 16000);
  // 存入儲蓄後，待存預留減少
  const g = ok(await c.post('/api/savings/goals', { name: '旅行', targetAmount: 10000, deadline: '2027-06-30' })).goal;
  ok(await c.post('/api/savings/goals/' + g.id + '/deposit', { amount: 1500 }));
  assert.strictEqual(ok(await c.get('/api/dashboard')).summary.savings.reserveRemaining, 500);
  assert.strictEqual(ok(await c.get('/api/dashboard')).summary.savings.progressPct, 75);
});

test('週與月比較、類別分析', async function () {
  const c = await register('cmp@test.com');
  const add = function (date, cat, amt) { return c.post('/api/transactions', { type: 'expense', date: date, category: cat, amount: amt }); };
  ok(await add('2026-12-14', '餐費', 100));   // 本週（週一）
  ok(await add('2026-12-08', '餐費', 300));   // 上週二
  ok(await add('2026-12-07', '交通', 200));   // 上週一
  ok(await add('2026-12-13', '娛樂', 999));   // 上週日（本週不含）→ 上週完整
  const w = ok(await c.get('/api/analytics?period=week')).compare;
  // 今天是週一：本週只有 1 天 → 上週同期只比較上週一（200），另附上週完整 1499
  assert.strictEqual(w.current.expense, 100);
  assert.strictEqual(w.previous.expense, 200);
  assert.strictEqual(w.previousFull.expense, 1499);
  assert.strictEqual(w.change.expensePct, -50);
  const m = ok(await c.get('/api/analytics?period=month')).compare;
  assert.strictEqual(m.current.expense, 1599);
  assert.strictEqual(m.previous.expense, 0);
  assert.strictEqual(m.change.expensePct, null, '上期為 0 時不計算百分比');
  assert.strictEqual(m.current.avgDailyExpense, Math.round(1599 / 14 * 100) / 100);
  assert.strictEqual(m.current.byCategory[0].category, '娛樂');
});

test('CSV 匯入匯出：錯誤訊息、整批取消、去重、公式注入防護', async function () {
  const c = await register('csv@test.com');
  const miss = bad(await c.post('/api/transactions/import', { csv: '日期,類別\n2026-12-01,餐費' }), 400, 'CSV_MISSING_COLUMNS');
  assert.ok(miss.message.indexOf('類型') !== -1 && miss.message.indexOf('金額') !== -1);
  const badCsv = '日期,類型,類別,項目名稱,金額,備註\n2026-12-01,支出,餐費,拉麵,120,\n2026-13-01,支出,餐費,x,10,\n2026-12-02,轉帳,餐費,y,10,\n2026-12-03,支出,餐費,z,-5,\n2026-12-20,支出,餐費,future,5,';
  const e = bad(await c.post('/api/transactions/import', { csv: badCsv }), 400, 'CSV_INVALID');
  assert.strictEqual(e.details.totalErrors, 4);
  assert.strictEqual(e.details.errors[0].line, 3);
  assert.strictEqual(ok(await c.get('/api/transactions')).total, 0, '有錯誤時不得寫入任何資料');
  const good = '日期,類型,類別,項目名稱,金額,備註\n2026/12/1,支出,餐費,"拉麵, 大碗","1,120",\n2026-12-02,收入,打工薪水,薪水,NT$3000,"含獎金"';
  let r = ok(await c.post('/api/transactions/import', { csv: good }));
  assert.strictEqual(r.imported, 2);
  r = ok(await c.post('/api/transactions/import', { csv: good }));
  assert.strictEqual(r.imported, 0);
  assert.strictEqual(r.skipped, 2);
  ok(await c.post('/api/transactions', { type: 'expense', date: TODAY, category: '其他支出', amount: 10, title: '=HYPERLINK("http://x")' }));
  const exp = await request(base, 'GET', '/api/transactions/export', undefined, c.cookie);
  assert.strictEqual(exp.status, 200);
  assert.ok(exp.text.indexOf('"\'=HYPERLINK') !== -1, '應該對公式開頭字串做跳脫');
  assert.ok(exp.text.indexOf('拉麵, 大碗') !== -1);
  // 匯出後再匯入 → 全部略過（往返一致）
  const back = ok(await c.post('/api/transactions/import', { csv: exp.text }));
  assert.strictEqual(back.imported, 0);
  assert.strictEqual(back.skipped, 3);
});

test('儲蓄目標：進度、建議月存、存入與刪除存入、省錢情境', async function () {
  const c = await register('sv@test.com');
  const g = ok(await c.post('/api/savings/goals', { name: '筆電', targetAmount: 30000, currentAmount: 6000, deadline: '2027-06-14' })).goal;
  assert.strictEqual(g.progress.pct, 20);
  assert.strictEqual(g.progress.remaining, 24000);
  assert.strictEqual(g.progress.monthsLeft, 6);
  assert.strictEqual(g.progress.suggestedMonthly, 4000);
  const d = ok(await c.post('/api/savings/goals/' + g.id + '/deposit', { amount: 2000 }));
  assert.strictEqual(d.goal.currentAmount, 8000);
  bad(await c.post('/api/savings/goals/' + g.id + '/deposit', { amount: 0 }), 400);
  ok(await c.del('/api/savings/deposits/' + d.deposit.id));
  assert.strictEqual(ok(await c.get('/api/savings')).goals[0].currentAmount, 6000);
  const sc = ok(await c.post('/api/savings/scenarios', { goalId: g.id, scenarios: [{ label: 'A', dailyReduction: 30, days: 20 }, { label: 'B', dailyReduction: 100, days: 365 }] }));
  assert.strictEqual(sc.results[0].totalSaved, 600);
  assert.strictEqual(sc.results[1].totalSaved, 36500);
  assert.strictEqual(sc.results[1].goal.completes, true);
  bad(await c.post('/api/savings/scenarios', { scenarios: [{ dailyReduction: 30, days: 1.5 }] }), 400);
  // 已逾期的目標：建議一次補足
  const late = ok(await c.post('/api/savings/goals', { name: '逾期', targetAmount: 1000, currentAmount: 400, deadline: '2026-11-01' })).goal;
  assert.strictEqual(late.progress.overdue, true);
  assert.strictEqual(late.progress.suggestedMonthly, 600);
});

test('股票：成本、損益、賣出驗證、手動價格優先、示範價格標示', async function () {
  const c = await register('st@test.com');
  const t = function (o) { return c.post('/api/stocks/trades', Object.assign({ symbol: '2330', date: '2026-11-01', type: 'buy', shares: 100, price: 1000, fee: 100 }, o)); };
  ok(await t({}));
  ok(await t({ date: '2026-11-10', shares: 100, price: 1100, fee: 200 }));
  let p = ok(await c.get('/api/stocks/portfolio'));
  assert.strictEqual(p.holdings[0].shares, 200);
  assert.strictEqual(p.holdings[0].cost, 210300); // 100*1000+100 + 100*1100+200
  assert.strictEqual(p.holdings[0].quote.isDemo, true);
  assert.strictEqual(p.priceInfo.usesDemo, true);
  assert.strictEqual(p.holdings[0].price, 1065);
  ok(await c.put('/api/stocks/prices/2330', { price: 1200 }));
  p = ok(await c.get('/api/stocks/portfolio'));
  assert.strictEqual(p.holdings[0].quote.manual, true);
  assert.strictEqual(p.holdings[0].marketValue, 240000);
  assert.strictEqual(p.holdings[0].unrealizedPnl, 29700);
  bad(await t({ type: 'sell', date: '2026-11-20', shares: 300, price: 1100 }), 400, 'INVALID_TRADE_SEQUENCE');
  const sell = ok(await t({ type: 'sell', date: '2026-11-20', shares: 150, price: 1300, fee: 150 })).trade;
  p = ok(await c.get('/api/stocks/portfolio'));
  assert.strictEqual(p.holdings[0].shares, 50);
  assert.strictEqual(p.holdings[0].cost, 52575);
  assert.strictEqual(p.totals.realizedPnl, 37125); // 195000-150-157725（平均成本 1051.5）
  // 刪除較早的買進會讓賣出無法成立 → 拒絕
  const first = ok(await c.get('/api/stocks/trades')).items.filter(function (x) { return x.date === '2026-11-01'; })[0];
  bad(await c.del('/api/stocks/trades/' + first.id), 400, 'INVALID_TRADE_SEQUENCE');
  ok(await c.post('/api/stocks/trades', { symbol: '00878', type: 'dividend', date: '2026-12-01', amount: 500 }));
  ok(await c.post('/api/stocks/trades', { symbol: 'ZZZ1', type: 'buy', date: '2026-12-01', shares: 10, price: 50 }));
  p = ok(await c.get('/api/stocks/portfolio'));
  const unk = p.holdings.find(function (h) { return h.symbol === 'ZZZ1'; });
  assert.strictEqual(unk.price, null, '沒有價格來源的標的不得編造價格');
  assert.strictEqual(p.totals.unpricedCount, 1);
  assert.strictEqual(p.totals.dividends, 500);
  ok(await c.del('/api/stocks/trades/' + sell.id));
  bad(await c.post('/api/stocks/watchlist', { symbol: 'bad symbol!' }), 400);
  ok(await c.post('/api/stocks/watchlist', { symbol: '2454' }));
  bad(await c.post('/api/stocks/watchlist', { symbol: '2454' }), 409);
});

test('商品／交通票價：示範資料標示、排序、驗證、手動項目、收藏', async function () {
  const c = await register('cmp2@test.com');
  const r = ok(await c.get('/api/compare/products?keyword=' + encodeURIComponent('耳機')));
  assert.strictEqual(r.meta.isDemo, true);
  assert.ok(r.items.length > 0 && r.items.every(function (i) { return i.isDemo === true; }));
  for (let i = 1; i < r.items.length; i++) assert.ok(r.items[i - 1].total <= r.items[i].total, '應由低到高排序');
  assert.strictEqual(ok(await c.get('/api/compare/products?keyword=' + encodeURIComponent('不存在的東西xyz'))).count, 0);
  bad(await c.get('/api/compare/products'), 400);
  const m = ok(await c.post('/api/manual-items', { kind: 'product', name: '降噪耳機手動', platform: '店面', price: 100, shipping: 0 })).item;
  const r2 = ok(await c.get('/api/compare/products?keyword=' + encodeURIComponent('耳機')));
  assert.strictEqual(r2.items[0].id, 'm_' + m.id);
  assert.strictEqual(r2.items[0].isDemo, false);
  const fav = ok(await c.post('/api/favorites', { kind: 'product', itemId: r.items[0].id, title: r.items[0].name, platform: r.items[0].platform, total: r.items[0].total, isDemo: true }));
  bad(await c.post('/api/favorites', { kind: 'product', itemId: r.items[0].id, title: 'x', total: 1 }), 409);
  assert.ok(ok(await c.get('/api/compare/products?keyword=' + encodeURIComponent('耳機'))).items.some(function (i) { return i.favoriteId === fav.favorite.id; }));
  // 住宿已移除
  bad(await c.get('/api/compare/hotels?destination=' + encodeURIComponent('東京') + '&checkIn=2026-12-20&checkOut=2026-12-23&guests=2'), 410, 'HOTEL_REMOVED');
  const t = ok(await c.get('/api/compare/transport?origin=' + encodeURIComponent('台北') + '&destination=' + encodeURIComponent('台南') + '&date=2026-12-20&passengers=2'));
  assert.ok(t.items.length >= 3);
  assert.strictEqual(t.items[0].total, t.items[0].pricePerPerson * 2);
  assert.ok(t.meta.isDemo && t.meta.notice);
  assert.ok(t.disclaimer);
  const rev = ok(await c.get('/api/compare/transport?origin=' + encodeURIComponent('台南') + '&destination=' + encodeURIComponent('台北') + '&date=2026-12-20&passengers=1'));
  assert.ok(rev.items.length >= 3);
  bad(await c.get('/api/compare/transport?origin=' + encodeURIComponent('台北') + '&destination=' + encodeURIComponent('台北') + '&date=2026-12-20&passengers=1'), 400);
  const onlyThsr = ok(await c.get('/api/compare/transport?origin=' + encodeURIComponent('台北') + '&destination=' + encodeURIComponent('台南') + '&date=2026-12-20&passengers=1&mode=thsr'));
  assert.ok(onlyThsr.items.length >= 1 && onlyThsr.items.every(function (i) { return i.mode === '高鐵'; }));
});

test('外部 API adapter：http provider 正常、失敗時降級並保留手動項目', async function () {
  const mock = http.createServer(function (req, res) {
    if (req.url.indexOf('fail') !== -1) { res.writeHead(500); return res.end('boom'); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ items: [{ name: '外部商品', platform: 'X商店', price: 500, shipping: 60, url: 'https://example.com/p' }, { name: '壞資料', price: 'abc' }] }));
  });
  const mockBase = await listen(mock);
  const app2 = createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'smartlife-t2-')), appToday: TODAY, providers: { product: { mode: 'http', url: mockBase + '/search', key: 'k' } } });
  const base2 = await listen(app2.server);
  const c = client(base2);
  ok(await c.post('/api/auth/register', { email: 'p@test.com', password: 'password123' }));
  const r = ok(await c.get('/api/compare/products?keyword=abc'));
  assert.strictEqual(r.meta.isDemo, false);
  assert.strictEqual(r.items.length, 1);
  assert.strictEqual(r.items[0].total, 560);
  const r2 = ok(await c.get('/api/compare/products?keyword=fail'));
  assert.ok(r2.meta.providerError, '外部 API 失敗應回報 providerError 而不是 500');
  assert.strictEqual(r2.count, 0);
  app2.server.close(); mock.close();
});

test('餐點：新增、篩選、空結果、修改、刪除', async function () {
  const c = await register('meal@test.com');
  const m = ok(await c.post('/api/meals', { name: '雞腿便當', price: 110, location: '阿嬤便當・近校門', diet: '葷食' })).meal;
  ok(await c.post('/api/meals', { name: '蔬食沙拉', price: 135, location: '植感小館', diet: '素食' }));
  bad(await c.post('/api/meals', { name: 'x', price: 0, location: 'y', diet: '葷食' }), 400);
  bad(await c.post('/api/meals', { name: 'x', price: 10, location: 'y', diet: '亂填' }), 400);
  assert.strictEqual(ok(await c.get('/api/meals?budget=120')).count, 1);
  assert.strictEqual(ok(await c.get('/api/meals?budget=200&diet=' + encodeURIComponent('素食'))).count, 1);
  assert.strictEqual(ok(await c.get('/api/meals?budget=50')).count, 0);
  assert.strictEqual(ok(await c.get('/api/meals?q=' + encodeURIComponent('校門'))).count, 1);
  ok(await c.put('/api/meals/' + m.id, { price: 99 }));
  assert.strictEqual(ok(await c.get('/api/meals?budget=100')).count, 1);
  ok(await c.del('/api/meals/' + m.id));
  assert.strictEqual(ok(await c.get('/api/meals')).totalCount, 1);
});

test('示範資料：載入、儀表板由資料計算、清除', async function () {
  const c = await register('demo@test.com');
  assert.strictEqual(ok(await c.get('/api/dashboard')).isEmpty, true);
  ok(await c.post('/api/demo/load', {}));
  bad(await c.post('/api/demo/load', {}), 409);
  const d = ok(await c.get('/api/dashboard'));
  assert.strictEqual(d.isEmpty, false);
  assert.strictEqual(d.summary.income, 28500);
  assert.ok(d.trend.length === 6 && d.trend[4].income > 0);
  assert.ok(d.stocks.holdings.length === 4);
  const before = d.summary.expense;
  ok(await c.post('/api/transactions', { type: 'expense', date: TODAY, category: '餐費', amount: 100 }));
  assert.strictEqual(ok(await c.get('/api/dashboard')).summary.expense, before + 100);
  ok(await c.del('/api/demo'));
  const e = ok(await c.get('/api/dashboard'));
  assert.strictEqual(e.summary.income, 0);
  assert.strictEqual(e.summary.expense, 100);
  assert.strictEqual(ok(await c.get('/api/bootstrap')).settings.monthlyBudget, 0);
});

test('AI：未設定時回傳友善錯誤，其他功能正常', async function () {
  const app3 = createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'smartlife-t3-')), appToday: TODAY, ai: { apiKey: '' } });
  const base3 = await listen(app3.server);
  const c = client(base3);
  ok(await c.post('/api/auth/register', { email: 'noai@test.com', password: 'password123' }));
  const e = bad(await c.post('/api/ai/chat', { messages: [{ role: 'user', content: '嗨' }] }), 503, 'AI_NOT_CONFIGURED');
  assert.ok(e.message.indexOf('AI_API_KEY') !== -1);
  assert.strictEqual(ok(await c.get('/api/bootstrap')).ai.configured, false);
  ok(await c.get('/api/dashboard'));
  app3.server.close();
});

test('AI：工具呼叫流程（讀取資料）— 金額由後端工具提供', async function () {
  const c = await register('ai1@test.com');
  ok(await c.post('/api/transactions', { type: 'income', date: '2026-12-01', category: '生活費', amount: 20000 }));
  ok(await c.post('/api/transactions', { type: 'expense', date: '2026-12-02', category: '餐費', amount: 1234 }));
  let toolResult = null;
  llmScript = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_monthly_summary', arguments: '{}' } }] },
    function (body) {
      const last = body.messages[body.messages.length - 1];
      assert.strictEqual(last.role, 'tool');
      toolResult = JSON.parse(last.content);
      return { role: 'assistant', content: '你本月可用餘額為 NT$' + toolResult.availableBalance };
    }
  ];
  const r = ok(await c.post('/api/ai/chat', { messages: [{ role: 'user', content: '這個月還剩多少錢？' }] }));
  assert.strictEqual(toolResult.availableBalance, 18766);
  assert.deepStrictEqual(r.toolsUsed, ['get_monthly_summary']);
  assert.ok(r.reply.indexOf('18766') !== -1);
  assert.ok(mockLlm.lastBody.messages[0].content.indexOf('示範資料') !== -1);
  assert.ok(mockLlm.lastBody.tools.length >= 8);
  const names = mockLlm.lastBody.tools.map(function (t) { return t.function.name; });
  ['get_monthly_summary', 'analyze_expenses', 'get_upcoming_bills', 'calculate_saving_plan', 'get_stock_portfolio', 'search_products', 'search_travel_prices', 'search_meals'].forEach(function (n) {
    assert.ok(names.indexOf(n) !== -1, '缺少工具 ' + n);
  });
});

test('AI：條件不足時工具回報缺少參數；寫入需使用者確認', async function () {
  const c = await register('ai2@test.com');
  let missingResult = null;
  llmScript = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search_travel_prices', arguments: JSON.stringify({ type: 'transport', origin: '台北' }) } }] },
    function (body) { missingResult = JSON.parse(body.messages[body.messages.length - 1].content); return { role: 'assistant', content: '請問目的地、出發日期與人數？' }; }
  ];
  ok(await c.post('/api/ai/chat', { messages: [{ role: 'user', content: '幫我查台北出發的票價' }] }));
  assert.strictEqual(missingResult.error, 'MISSING_PARAMETERS');
  assert.deepStrictEqual(missingResult.missing, ['destination', 'date', 'guests']);

  llmScript = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'propose_add_transaction', arguments: JSON.stringify({ type: 'expense', category: '餐費', amount: 150, title: '晚餐' }) } }] },
    { role: 'assistant', content: '已提出，請在下方確認。' }
  ];
  const r = ok(await c.post('/api/ai/chat', { messages: [{ role: 'user', content: '幫我記一筆晚餐 150' }] }));
  assert.strictEqual(r.pendingActions.length, 1);
  assert.strictEqual(ok(await c.get('/api/transactions')).total, 0, '確認前不得寫入');
  const id = r.pendingActions[0].id;
  // 他人不能確認我的動作
  const other = await register('ai2-other@test.com');
  bad(await other.post('/api/ai/actions/' + id + '/confirm', {}), 404);
  const done = ok(await c.post('/api/ai/actions/' + id + '/confirm', {}));
  assert.ok(done.message.indexOf('已新增') !== -1);
  assert.strictEqual(ok(await c.get('/api/transactions')).total, 1);
  bad(await c.post('/api/ai/actions/' + id + '/confirm', {}), 409, 'ACTION_CLOSED');
  // 取消
  llmScript = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'c3', type: 'function', function: { name: 'propose_add_transaction', arguments: JSON.stringify({ type: 'expense', category: '餐費', amount: 999 }) } }] },
    { role: 'assistant', content: 'ok' }
  ];
  const r2 = ok(await c.post('/api/ai/chat', { messages: [{ role: 'user', content: '記 999' }] }));
  ok(await c.post('/api/ai/actions/' + r2.pendingActions[0].id + '/cancel', {}));
  bad(await c.post('/api/ai/actions/' + r2.pendingActions[0].id + '/confirm', {}), 409);
  assert.strictEqual(ok(await c.get('/api/transactions')).total, 1);
  // 無效工具參數（金額為負）→ 工具回報錯誤，不產生待確認動作
  llmScript = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'c4', type: 'function', function: { name: 'propose_add_transaction', arguments: JSON.stringify({ type: 'expense', category: '餐費', amount: -5 }) } }] },
    { role: 'assistant', content: '金額不正確' }
  ];
  const r3 = ok(await c.post('/api/ai/chat', { messages: [{ role: 'user', content: '記 -5' }] }));
  assert.strictEqual(r3.pendingActions.length, 0);
});

test('AI：上游錯誤對應成友善訊息', async function () {
  const bad401 = http.createServer(function (req, res) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"invalid key"}}'); });
  const b = await listen(bad401);
  const app4 = createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'smartlife-t4-')), appToday: TODAY, ai: { apiKey: 'x', baseUrl: b, model: 'm', timeoutMs: 3000 } });
  const base4 = await listen(app4.server);
  const c = client(base4);
  ok(await c.post('/api/auth/register', { email: 'e@test.com', password: 'password123' }));
  bad(await c.post('/api/ai/chat', { messages: [{ role: 'user', content: 'hi' }] }), 502, 'AI_AUTH_ERROR');
  bad(await c.post('/api/ai/chat', { messages: [] }), 400);
  app4.server.close(); bad401.close();
  const app5 = createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'smartlife-t5-')), appToday: TODAY, ai: { apiKey: 'x', baseUrl: 'http://127.0.0.1:1', model: 'm', timeoutMs: 3000 } });
  const base5 = await listen(app5.server);
  const c5 = client(base5);
  ok(await c5.post('/api/auth/register', { email: 'e2@test.com', password: 'password123' }));
  bad(await c5.post('/api/ai/chat', { messages: [{ role: 'user', content: 'hi' }] }), 502, 'AI_UNREACHABLE');
  app5.server.close();
});

test('靜態頁面與安全標頭、CSRF Origin 檢查', async function () {
  const r = await request(base, 'GET', '/', undefined, null);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers['x-content-type-options'], 'nosniff');
  const t = await request(base, 'GET', '/../package.json', undefined, null);
  assert.ok(t.status === 404 || t.status === 403 || t.text.indexOf('smartlife') === -1);
  const c = await register('csrf@test.com');
  const evil = await request(base, 'POST', '/api/transactions', { type: 'expense', date: TODAY, category: '餐費', amount: 1 }, c.cookie, { Origin: 'http://evil.example' });
  assert.strictEqual(evil.status, 403);
  const bad404 = await request(base, 'GET', '/api/nope', undefined, c.cookie);
  assert.strictEqual(bad404.status, 404);
  assert.strictEqual(bad404.json.ok, false);
});

(async function main() {
  await setup();
  let failed = 0;
  for (let i = 0; i < tests.length; i++) {
    const t = tests[i];
    try {
      await t.fn();
      console.log('  ✓ ' + t.name);
    } catch (e) {
      failed++;
      console.log('  ✗ ' + t.name + '\n      ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e));
    }
  }
  console.log('\n' + (tests.length - failed) + '/' + tests.length + ' 通過');
  app.server.close(); mockLlm.close();
  setTimeout(function () { process.exit(failed ? 1 : 0); }, 50);
})();
