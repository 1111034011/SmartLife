'use strict';
const V = require('../validate');
const dates = require('../dates');
const billsDomain = require('../domain/bills');
const transactions = require('./transactions');
const { ApiError, newId, nowIso } = require('../util');

function normalize(input, today) {
  V.obj(input);
  const kind = V.oneOf(input.kind, 'kind', '種類', ['bill', 'subscription'], { def: 'bill' });
  const name = V.str(input.name, 'name', kind === 'subscription' ? '服務名稱' : '帳單名稱', { required: true, max: 40 });
  const amount = V.money(input.amount, 'amount', '金額', { max: 1e7 });
  const cycle = V.oneOf(input.cycle, 'cycle', kind === 'subscription' ? '扣款週期' : '週期', billsDomain.CYCLES, { def: 'monthly' });
  const dueDate = V.date(input.dueDate, 'dueDate', kind === 'subscription' ? '下次扣款日' : '到期日', {
    min: '2000-01-01', max: dates.addDays(today, 365 * 3)
  });
  const note = V.str(input.note, 'note', '備註', { max: 100 });
  return { kind: kind, name: name, amount: amount, cycle: cycle, dueDate: dueDate, note: note };
}

function find(data, id) {
  const b = data.bills.find(function (x) { return x.id === id; });
  if (!b) throw new ApiError(404, 'NOT_FOUND', '找不到這筆帳單');
  return b;
}

function create(data, input, today, opts) {
  const f = normalize(input, today);
  if (data.bills.length >= 500) throw new ApiError(400, 'LIMIT_REACHED', '帳單數量已達上限');
  const bill = Object.assign({ id: newId() }, f, {
    anchorDay: dates.parseDate(f.dueDate).d, paid: false, paidTxId: null, paidDate: null, createdAt: nowIso()
  });
  if (opts && opts.demo) bill.demo = true;
  data.bills.push(bill);
  return bill;
}

function update(data, id, input, today) {
  const b = find(data, id);
  const f = normalize(Object.assign({}, b, input), today);
  const dayChanged = f.dueDate !== b.dueDate;
  Object.assign(b, f);
  if (dayChanged) b.anchorDay = dates.parseDate(f.dueDate).d;
  return b;
}

function remove(data, id) {
  const b = find(data, id);
  // 已產生的支出是真實發生的花費，保留但解除與帳單的關聯
  data.transactions.forEach(function (t) { if (t.billId === id) delete t.billId; });
  data.bills = data.bills.filter(function (x) { return x.id !== id; });
  return b;
}

function pay(data, id, today, input) {
  const b = find(data, id);
  if (b.paid) throw new ApiError(409, 'ALREADY_PAID', '「' + b.name + '」這一期已經標記為已支付');
  const date = V.date(input && input.date, 'date', '支付日期', { required: false, def: today, min: '2000-01-01', max: today });
  const res = transactions.create(data, {
    type: 'expense', date: date, category: b.kind === 'subscription' ? '訂閱服務' : '固定帳單', title: b.name,
    amount: b.amount, note: '帳單支付（到期日 ' + b.dueDate + '）'
  }, today, { billId: b.id });
  b.paid = true;
  b.paidTxId = res.tx.id;
  b.paidDate = date;
  const paidDueDate = b.dueDate;
  // 逾期補繳：到期日已過，直接進入下一期，避免畫面停在已過期的一期
  if (b.cycle !== 'once' && b.dueDate < today) billsDomain.rollover(data, today);
  return { bill: b, tx: res.tx, paidDueDate: paidDueDate };
}

function unpay(data, id) {
  const b = find(data, id);
  if (!b.paid) throw new ApiError(409, 'NOT_PAID', '「' + b.name + '」目前是未支付狀態');
  if (b.paidTxId) data.transactions = data.transactions.filter(function (t) { return t.id !== b.paidTxId; });
  b.paid = false;
  b.paidTxId = null;
  b.paidDate = null;
  return b;
}

function list(data, today) {
  const items = data.bills.slice().sort(function (a, b) {
    if (a.paid !== b.paid) return a.paid ? 1 : -1;
    return a.dueDate < b.dueDate ? -1 : 1;
  }).map(function (b) { return billsDomain.decorate(b, today); });
  const reserve = billsDomain.unpaidReserve(data, today);
  return {
    items: items,
    summary: {
      unpaidThisMonth: reserve.total, unpaidCount: reserve.count,
      monthlyFixed: Math.round(billsDomain.monthlyEquivalent(data) * 100) / 100,
      overdueCount: items.filter(function (b) { return b.status === 'overdue'; }).length
    }
  };
}

// ---------- 分類預算 ----------
function upsertBudget(data, input) {
  V.obj(input);
  const category = V.str(input.category, 'category', '類別', { required: true, max: 20 });
  const limit = V.money(input.limit, 'limit', '預算上限', { max: 1e8 });
  let b = data.categoryBudgets.find(function (x) { return x.category === category; });
  if (b) b.limit = limit;
  else {
    if (data.categoryBudgets.length >= 50) throw new ApiError(400, 'LIMIT_REACHED', '分類預算數量已達上限');
    b = { id: newId(), category: category, limit: limit };
    data.categoryBudgets.push(b);
  }
  return b;
}

function removeBudget(data, id) {
  const before = data.categoryBudgets.length;
  data.categoryBudgets = data.categoryBudgets.filter(function (b) { return b.id !== id; });
  if (data.categoryBudgets.length === before) throw new ApiError(404, 'NOT_FOUND', '找不到這個分類預算');
}

function updateSettings(data, input) {
  V.obj(input);
  const s = data.settings;
  const next = Object.assign({}, s);
  if (input.displayName !== undefined) next.displayName = V.str(input.displayName, 'displayName', '顯示名稱', { required: true, max: 30 });
  if (input.monthlyBudget !== undefined) next.monthlyBudget = V.money(input.monthlyBudget, 'monthlyBudget', '每月總預算', { allowZero: true, max: 1e8 });
  if (input.savingsReserve !== undefined) next.savingsReserve = V.money(input.savingsReserve, 'savingsReserve', '每月儲蓄預留', { allowZero: true, max: 1e8 });
  if (input.alertThreshold !== undefined) next.alertThreshold = V.int(input.alertThreshold, 'alertThreshold', '預算警示門檻', { min: 50, max: 99 });
  if (next.monthlyBudget > 0 && next.savingsReserve > next.monthlyBudget) {
    throw new ApiError(400, 'VALIDATION_ERROR', '儲蓄預留不可大於每月總預算', { field: 'savingsReserve' });
  }
  Object.assign(s, next);
  return s;
}

module.exports = { create: create, update: update, remove: remove, pay: pay, unpay: unpay, list: list, find: find, upsertBudget: upsertBudget, removeBudget: removeBudget, updateSettings: updateSettings };
