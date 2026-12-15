'use strict';
const V = require('../validate');
const dates = require('../dates');
const csv = require('../domain/csv');
const finance = require('../domain/finance');
const bills = require('../domain/bills');
const { ApiError, newId, nowIso, round2, sum } = require('../util');

const EXPENSE_CATEGORIES = ['餐費', '交通', '娛樂', '購物', '生活日用', '固定帳單', '訂閱服務', '醫療保健', '教育學習', '其他支出'];
const INCOME_CATEGORIES = ['打工薪水', '生活費', '獎學金', '投資股息', '其他收入'];
const MAX_TX = 50000;

function normalize(input, today) {
  V.obj(input);
  const type = V.oneOf(input.type, 'type', '交易類型', ['income', 'expense']);
  const date = V.date(input.date, 'date', '日期', { min: '2000-01-01', max: today });
  const category = V.str(input.category, 'category', '類別', { required: true, max: 20 });
  const amount = V.money(input.amount, 'amount', '金額', { max: 1e8 });
  const title = V.str(input.title, 'title', '項目名稱', { max: 60 }) || category;
  const note = V.str(input.note, 'note', '備註', { max: 200 });
  return { type: type, date: date, category: category, title: title, amount: amount, note: note };
}

// 手動記一筆「固定帳單/訂閱」類支出時，若與未支付帳單金額相同，提醒使用者改用「標記已支付」，避免重複計算
function duplicateBillWarning(data, tx, today) {
  if (tx.type !== 'expense' || tx.billId) return null;
  const reserve = bills.unpaidReserve(data, today);
  const hit = reserve.items.find(function (b) {
    return b.amount === tx.amount || (tx.title && tx.title.indexOf(b.name) !== -1);
  });
  if (!hit) return null;
  return '提醒：你有一筆尚未支付的帳單「' + hit.name + '」（NT$' + hit.amount.toLocaleString('en-US') + '）。若這筆支出就是它，請到「預算與帳單」按「標記已支付」，系統會自動記帳，避免重複扣除。';
}

function create(data, input, today, opts) {
  opts = opts || {};
  if (opts.requestId) {
    const dup = data.transactions.find(function (t) { return t.requestId === opts.requestId; });
    if (dup) return { tx: dup, duplicate: true, warning: null };
  }
  if (data.transactions.length >= MAX_TX) throw new ApiError(400, 'LIMIT_REACHED', '紀錄筆數已達上限（' + MAX_TX + '）');
  const f = normalize(input, today);
  const tx = Object.assign({ id: newId() }, f, { createdAt: nowIso(), updatedAt: nowIso() });
  if (opts.requestId) tx.requestId = String(opts.requestId).slice(0, 64);
  if (opts.billId) tx.billId = opts.billId;
  if (opts.demo) tx.demo = true;
  const warning = opts.billId ? null : duplicateBillWarning(data, tx, today);
  data.transactions.push(tx);
  return { tx: tx, duplicate: false, warning: warning };
}

function find(data, id) {
  const tx = data.transactions.find(function (t) { return t.id === id; });
  if (!tx) throw new ApiError(404, 'NOT_FOUND', '找不到這筆收支紀錄');
  return tx;
}

function update(data, id, input, today) {
  const tx = find(data, id);
  const f = normalize(Object.assign({}, tx, input), today);
  if (tx.billId && (f.type !== tx.type || f.category !== tx.category)) {
    throw new ApiError(400, 'LOCKED_FIELD', '這筆支出由帳單「標記已支付」自動產生，不能修改類型或類別；如需調整請到「預算與帳單」處理。');
  }
  Object.assign(tx, f, { updatedAt: nowIso() });
  return tx;
}

function remove(data, id) {
  const tx = find(data, id);
  data.transactions = data.transactions.filter(function (t) { return t.id !== id; });
  if (tx.billId) {
    const b = data.bills.find(function (x) { return x.id === tx.billId; });
    if (b && b.paidTxId === id) { b.paid = false; b.paidTxId = null; b.paidDate = null; }
  }
  return tx;
}

function list(data, q) {
  const kw = String(q.q || '').trim().toLowerCase();
  const from = q.from && dates.isValidDate(q.from) ? q.from : '';
  const to = q.to && dates.isValidDate(q.to) ? q.to : '';
  if (q.from && !from) V.fail('from', '起始日期格式不正確');
  if (q.to && !to) V.fail('to', '結束日期格式不正確');
  if (from && to && from > to) V.fail('from', '起始日期不可晚於結束日期');
  const items = data.transactions.filter(function (t) {
    if (from && t.date < from) return false;
    if (to && t.date > to) return false;
    if (q.type && q.type !== 'all' && t.type !== q.type) return false;
    if (q.category && q.category !== 'all' && t.category !== q.category) return false;
    if (kw && (t.title + ' ' + (t.note || '') + ' ' + t.category).toLowerCase().indexOf(kw) === -1) return false;
    return true;
  }).sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return a.createdAt < b.createdAt ? 1 : -1;
  });
  const t = finance.totals(items);
  return { items: items.slice(0, 1000), total: items.length, truncated: items.length > 1000, summary: { income: t.income, expense: t.expense, net: t.net, count: items.length } };
}

function categories(data) {
  const exp = EXPENSE_CATEGORIES.slice(), inc = INCOME_CATEGORIES.slice();
  data.transactions.forEach(function (t) {
    const list2 = t.type === 'income' ? inc : exp;
    if (list2.indexOf(t.category) === -1) list2.push(t.category);
  });
  return { expense: exp, income: inc };
}

const DEFAULT_PRESETS = [
  { type: 'expense', category: '餐費', title: '早餐', amount: 65 },
  { type: 'expense', category: '餐費', title: '午餐', amount: 110 },
  { type: 'expense', category: '交通', title: '捷運通勤', amount: 30 },
  { type: 'expense', category: '餐費', title: '飲料／咖啡', amount: 55 }
];

// 常用項目：近 90 天出現 2 次以上的相同支出，依次數排序；不足時補預設
function frequent(data, today) {
  const from = dates.addDays(today, -90);
  const map = {};
  data.transactions.forEach(function (t) {
    if (t.type !== 'expense' || t.billId || t.date < from) return;
    const k = t.category + '|' + t.title + '|' + t.amount;
    if (!map[k]) map[k] = { type: 'expense', category: t.category, title: t.title, amount: t.amount, count: 0, last: '' };
    map[k].count++;
    if (t.date > map[k].last) map[k].last = t.date;
  });
  const derived = Object.keys(map).map(function (k) { return map[k]; }).filter(function (x) { return x.count >= 2; })
    .sort(function (a, b) { return b.count - a.count || (a.last < b.last ? 1 : -1); }).slice(0, 6);
  const out = derived.map(function (d) { return { type: d.type, category: d.category, title: d.title, amount: d.amount, count: d.count }; });
  for (let i = 0; i < DEFAULT_PRESETS.length && out.length < 4; i++) {
    const p = DEFAULT_PRESETS[i];
    if (!out.some(function (o) { return o.title === p.title && o.amount === p.amount; })) out.push(Object.assign({ count: 0 }, p));
  }
  return { items: out, derived: derived.length > 0 };
}

// ---------- CSV ----------
const ALIASES = {
  date: ['日期', 'date'], type: ['類型', '交易類型', '收支', 'type'], category: ['類別', '分類', 'category'],
  title: ['項目名稱', '項目', '名稱', 'title', 'name'], amount: ['金額', 'amount'], note: ['備註', 'note', 'memo']
};
const LABELS = { date: '日期', type: '類型', category: '類別', amount: '金額' };

function exportCsv(data, q) {
  const r = list(data, q || {});
  const rows = r.items.map(function (t) {
    return [t.date, t.type === 'income' ? '收入' : '支出', t.category, t.title, t.amount, t.note || ''];
  });
  return csv.toCsv(['日期', '類型', '類別', '項目名稱', '金額', '備註'], rows, [2, 3, 5]);
}

function parseType(v) {
  const s = String(v || '').trim().toLowerCase();
  if (['收入', 'income', 'in', '+'].indexOf(s) !== -1) return 'income';
  if (['支出', 'expense', 'out', '-'].indexOf(s) !== -1) return 'expense';
  return null;
}

function parseCsvDate(v) {
  const s = String(v || '').trim();
  const m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})$/.exec(s);
  if (!m) return null;
  const out = m[1] + '-' + (m[2].length < 2 ? '0' : '') + m[2] + '-' + (m[3].length < 2 ? '0' : '') + m[3];
  return dates.isValidDate(out) ? out : null;
}

function importCsv(data, text, today) {
  if (typeof text !== 'string' || !text.trim()) throw new ApiError(400, 'CSV_EMPTY', '檔案是空的，請選擇有內容的 CSV 檔');
  let rows;
  try { rows = csv.parseCsv(text); } catch (e) { throw new ApiError(400, 'CSV_INVALID', e.message); }
  if (rows.length < 2) throw new ApiError(400, 'CSV_EMPTY', 'CSV 只有標題列或沒有資料列，沒有可匯入的內容');
  if (rows.length - 1 > 5000) throw new ApiError(400, 'CSV_TOO_LARGE', 'CSV 資料超過 5000 列，請分批匯入');
  const header = rows[0].map(function (h) { return h.trim().toLowerCase(); });
  const col = {};
  Object.keys(ALIASES).forEach(function (k) {
    for (let i = 0; i < header.length; i++) {
      if (ALIASES[k].indexOf(header[i]) !== -1) { col[k] = i; break; }
    }
  });
  const missing = Object.keys(LABELS).filter(function (k) { return col[k] === undefined; }).map(function (k) { return LABELS[k]; });
  if (missing.length) {
    throw new ApiError(400, 'CSV_MISSING_COLUMNS', 'CSV 缺少必要欄位：' + missing.join('、') + '。標題列必須包含「日期、類型、類別、金額」（可選「項目名稱、備註」）。目前讀到的標題：' + rows[0].map(function (h) { return h.trim(); }).join('、'));
  }
  function cell(r, k) { return col[k] === undefined || r[col[k]] === undefined ? '' : csv.unsafeCell(String(r[col[k]]).trim()); }

  // 既有紀錄的計數表：讓重複匯入同一份檔案時不會產生重複紀錄
  const existing = {};
  function keyOf(t) { return [t.type, t.date, t.category, t.title, t.amount, t.note || ''].join('|'); }
  data.transactions.forEach(function (t) { const k = keyOf(t); existing[k] = (existing[k] || 0) + 1; });

  const errors = [];
  const good = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const line = i + 1;
    const date = parseCsvDate(cell(r, 'date'));
    const type = parseType(cell(r, 'type'));
    const rawAmount = cell(r, 'amount').replace(/NT\$|\$|,|元|\s/gi, '');
    const amountNum = rawAmount === '' ? NaN : Number(rawAmount);
    let msg = null;
    if (!date) msg = '日期「' + cell(r, 'date') + '」格式不正確（請用 YYYY-MM-DD 或 YYYY/M/D，且為真實存在的日期）';
    else if (date > today) msg = '日期 ' + date + ' 晚於今天，系統不接受未來日期的收支紀錄';
    else if (!type) msg = '類型「' + cell(r, 'type') + '」無法辨識（請填「收入」或「支出」）';
    else if (!cell(r, 'category')) msg = '類別不可為空白';
    else if (!isFinite(amountNum)) msg = '金額「' + cell(r, 'amount') + '」不是有效數字';
    else if (amountNum <= 0) msg = '金額必須大於 0（收入或支出請用「類型」欄區分，不要用負數）';
    else if (amountNum > 1e8) msg = '金額超出合理範圍';
    else if (cell(r, 'category').length > 20) msg = '類別不可超過 20 個字';
    if (msg) { errors.push({ line: line, message: msg }); continue; }
    const category = cell(r, 'category');
    good.push({ type: type, date: date, category: category, title: (cell(r, 'title') || category).slice(0, 60), amount: round2(amountNum), note: cell(r, 'note').slice(0, 200) });
  }
  if (errors.length) {
    throw new ApiError(400, 'CSV_INVALID', 'CSV 有 ' + errors.length + ' 列資料有問題，已全部取消匯入（沒有任何資料被寫入）。請修正後重新上傳。', { errors: errors.slice(0, 20), totalErrors: errors.length });
  }
  let skipped = 0;
  const toAdd = [];
  good.forEach(function (g) {
    const k = keyOf(g);
    if (existing[k] > 0) { existing[k]--; skipped++; return; }
    toAdd.push(g);
  });
  if (data.transactions.length + toAdd.length > MAX_TX) throw new ApiError(400, 'LIMIT_REACHED', '匯入後將超過紀錄筆數上限（' + MAX_TX + '）');
  toAdd.forEach(function (g) {
    data.transactions.push(Object.assign({ id: newId() }, g, { createdAt: nowIso(), updatedAt: nowIso() }));
  });
  return { imported: toAdd.length, skipped: skipped, total: good.length };
}

module.exports = {
  EXPENSE_CATEGORIES: EXPENSE_CATEGORIES, INCOME_CATEGORIES: INCOME_CATEGORIES, create: create, update: update, remove: remove,
  list: list, find: find, categories: categories, frequent: frequent, exportCsv: exportCsv, importCsv: importCsv, normalize: normalize
};
