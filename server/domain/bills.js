'use strict';
/*
 * 帳單 / 訂閱 計算規則（全站唯一準則）
 * ------------------------------------------------------------
 * 1. 一張帳單同一時間只有「一期」：dueDate 為該期到期日，paid 表示該期是否已支付。
 * 2. 「標記已支付」會產生一筆關聯的支出紀錄（transaction.billId = bill.id）。
 *    此後這筆錢只存在於「已支出」，不再計入「未支付預留」。
 * 3. 「未支付預留」= paid === false 且 dueDate <= 本月月底 的帳單金額總和（含逾期）。
 *    下個月才到期的帳單不會佔用本月餘額。
 * 4. 「改為未繳」會刪除該關聯支出；刪除該關聯支出紀錄也會把帳單還原為未繳。
 * 5. 週期帳單（每月/每季/每年）在「已支付且今天已超過到期日」時，自動滾動到下一期並重設為未繳。
 *    未支付的帳單不會自動跳期（持續顯示為逾期，直到使用者處理）。
 */
const dates = require('../dates');
const { sum } = require('../util');

const CYCLES = ['monthly', 'quarterly', 'yearly', 'once'];
const CYCLE_LABEL = { monthly: '每月', quarterly: '每季', yearly: '每年', once: '單次' };
const CYCLE_MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };

function nextDueDate(bill) {
  const n = CYCLE_MONTHS[bill.cycle];
  if (!n) return bill.dueDate;
  return dates.addMonthsClamped(bill.dueDate, n, bill.anchorDay);
}

// 回傳是否有資料被修改
function rollover(data, today) {
  let changed = false;
  data.bills.forEach(function (b) {
    if (!b.paid || b.cycle === 'once' || b.dueDate >= today) return;
    let guard = 0;
    while (b.dueDate < today && guard++ < 600) b.dueDate = nextDueDate(b);
    b.paid = false;
    b.paidTxId = null;
    b.paidDate = null;
    changed = true;
  });
  return changed;
}

function billStatus(bill, today) {
  if (bill.paid) return 'paid';
  if (bill.dueDate < today) return 'overdue';
  if (dates.diffDays(today, bill.dueDate) <= 7) return 'due_soon';
  return 'upcoming';
}

function decorate(bill, today) {
  return Object.assign({}, bill, {
    status: billStatus(bill, today),
    daysUntilDue: dates.diffDays(today, bill.dueDate),
    cycleLabel: CYCLE_LABEL[bill.cycle] || bill.cycle
  });
}

// 本月月底（含）前到期且尚未支付的帳單
function unpaidReserve(data, today) {
  const end = dates.monthRange(dates.monthKey(today)).to;
  const items = data.bills
    .filter(function (b) { return !b.paid && b.dueDate <= end; })
    .sort(function (a, b) { return a.dueDate < b.dueDate ? -1 : 1; })
    .map(function (b) { return decorate(b, today); });
  return { total: sum(items, function (b) { return b.amount; }), count: items.length, items: items };
}

// 未來 N 天內（含逾期）需處理的未支付帳單
function upcoming(data, today, daysAhead) {
  const limit = dates.addDays(today, daysAhead);
  const items = data.bills
    .filter(function (b) { return !b.paid && b.dueDate <= limit; })
    .sort(function (a, b) { return a.dueDate < b.dueDate ? -1 : 1; })
    .map(function (b) { return decorate(b, today); });
  return { total: sum(items, function (b) { return b.amount; }), count: items.length, items: items };
}

// 每月固定費用（把季繳、年繳換算成月均）
function monthlyEquivalent(data) {
  return sum(data.bills.filter(function (b) { return b.cycle !== 'once'; }), function (b) {
    return b.amount / (CYCLE_MONTHS[b.cycle] || 1);
  });
}

module.exports = {
  CYCLES: CYCLES, CYCLE_LABEL: CYCLE_LABEL, rollover: rollover, billStatus: billStatus, decorate: decorate,
  unpaidReserve: unpaidReserve, upcoming: upcoming, monthlyEquivalent: monthlyEquivalent, nextDueDate: nextDueDate
};
