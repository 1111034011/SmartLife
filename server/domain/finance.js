'use strict';
/*
 * 財務計算核心（所有金額由此產生，AI 與前端只負責呈現）
 * ------------------------------------------------------------
 * 名詞定義
 *   本月支出        本月所有「支出」紀錄（含已支付帳單所產生的支出）。紀錄日期不得晚於今天。
 *   固定支出        帳單支付所產生的支出，或類別為「固定帳單／訂閱服務」的支出。
 *   變動支出        本月支出扣除固定支出，用來推算日均花費。
 *   未支付預留      本月月底前到期但尚未支付的帳單（見 bills.js），不與「已支出」重複計算。
 *   待存儲蓄預留    max(0, 每月儲蓄預留 - 本月已存入儲蓄目標的金額)
 *   本月可用餘額    本月收入 - 本月支出 - 未支付預留 - 待存儲蓄預留（可為負數）
 *   預算剩餘        (每月總預算 - 儲蓄預留) - 本月支出 - 未支付預留（可為負數）
 *   月底預估餘額    本月可用餘額 - 日均變動支出 × 剩餘天數（假設本月不再有新收入）
 */
const dates = require('../dates');
const bills = require('./bills');
const { round2, round1, pctChange, sum } = require('../util');

const FIXED_CATS = ['固定帳單', '訂閱服務'];

function nt(n) { return (n < 0 ? '-' : '') + 'NT$' + Math.abs(Math.round(n * 100) / 100).toLocaleString('en-US'); }

function isFixed(tx) {
  return !!tx.billId || FIXED_CATS.indexOf(tx.category) !== -1;
}

function inRange(txs, from, to) {
  return txs.filter(function (t) { return t.date >= from && t.date <= to; });
}

function totals(txs) {
  let income = 0, expense = 0, fixed = 0;
  txs.forEach(function (t) {
    if (t.type === 'income') income += t.amount;
    else {
      expense += t.amount;
      if (isFixed(t)) fixed += t.amount;
    }
  });
  income = round2(income); expense = round2(expense); fixed = round2(fixed);
  return { income: income, expense: expense, net: round2(income - expense), fixedExpense: fixed, variableExpense: round2(expense - fixed) };
}

function breakdown(txs, type) {
  const map = {};
  let total = 0;
  txs.forEach(function (t) {
    if (t.type !== type) return;
    map[t.category] = (map[t.category] || 0) + t.amount;
    total += t.amount;
  });
  return Object.keys(map).map(function (c) {
    return { category: c, amount: round2(map[c]), share: total > 0 ? round1(map[c] / total * 100) : 0 };
  }).sort(function (a, b) { return b.amount - a.amount; });
}

function savedInMonth(data, ym) {
  const r = dates.monthRange(ym);
  return sum(data.savingsDeposits.filter(function (d) { return d.date >= r.from && d.date <= r.to; }), function (d) { return d.amount; });
}

function monthlySummary(data, today) {
  const ym = dates.monthKey(today);
  const r = dates.monthRange(ym);
  const day = dates.parseDate(today).d;
  const txs = inRange(data.transactions, r.from, today);
  const t = totals(txs);
  const unpaid = bills.unpaidReserve(data, today);
  const reserve = data.settings.savingsReserve || 0;
  const saved = savedInMonth(data, ym);
  const reserveRemaining = round2(Math.max(0, reserve - saved));
  const budget = data.settings.monthlyBudget || 0;
  const spendable = budget > 0 ? round2(budget - reserve) : null;
  return {
    month: ym, today: today, daysInMonth: r.days, daysElapsed: day, daysRemaining: r.days - day,
    income: t.income, expense: t.expense, net: t.net,
    fixedExpense: t.fixedExpense, variableExpense: t.variableExpense,
    unpaidBills: { total: unpaid.total, count: unpaid.count, items: unpaid.items },
    savings: { reserve: reserve, savedThisMonth: saved, reserveRemaining: reserveRemaining, progressPct: reserve > 0 ? round1(Math.min(saved / reserve, 1) * 100) : null },
    availableBalance: round2(t.income - t.expense - unpaid.total - reserveRemaining),
    budget: {
      configured: budget > 0, monthlyBudget: budget, spendable: spendable,
      remaining: spendable === null ? null : round2(spendable - t.expense - unpaid.total),
      usedPct: spendable && spendable > 0 ? round1((t.expense + unpaid.total) / spendable * 100) : null
    }
  };
}

function monthSummaryFor(data, ym, today) {
  // 任意月份（歷史月份僅提供已發生的收支與類別，不含帳單預留與預估）
  if (ym === dates.monthKey(today)) return monthlySummary(data, today);
  const r = dates.monthRange(ym);
  const txs = inRange(data.transactions, r.from, r.to);
  const t = totals(txs);
  return {
    month: ym, income: t.income, expense: t.expense, net: t.net, fixedExpense: t.fixedExpense, variableExpense: t.variableExpense,
    expenseByCategory: breakdown(txs, 'expense'), incomeByCategory: breakdown(txs, 'income')
  };
}

function categoryBudgetStatus(data, today) {
  const ym = dates.monthKey(today);
  const r = dates.monthRange(ym);
  const txs = inRange(data.transactions, r.from, today).filter(function (t) { return t.type === 'expense'; });
  const threshold = data.settings.alertThreshold || 80;
  return data.categoryBudgets.map(function (b) {
    const spent = sum(txs.filter(function (t) { return t.category === b.category; }), function (t) { return t.amount; });
    const pct = b.limit > 0 ? round1(spent / b.limit * 100) : null;
    let status = 'ok';
    if (pct !== null && pct >= 100) status = 'over';
    else if (pct !== null && pct >= threshold) status = 'warning';
    return { id: b.id, category: b.category, limit: b.limit, spent: spent, remaining: round2(b.limit - spent), pct: pct, status: status, threshold: threshold };
  });
}

function trend(data, today, months) {
  const cur = dates.monthKey(today);
  const out = [];
  for (let i = months - 1; i >= 0; i--) {
    const ym = dates.shiftMonth(cur, -i);
    const r = dates.monthRange(ym);
    const t = totals(inRange(data.transactions, r.from, i === 0 ? today : r.to));
    out.push({ month: ym, income: t.income, expense: t.expense, partial: i === 0 });
  }
  return out;
}

function spanDays(from, to) { return dates.diffDays(from, to) + 1; }

function periodStats(data, from, to) {
  const txs = inRange(data.transactions, from, to);
  const t = totals(txs);
  const days = spanDays(from, to);
  return {
    from: from, to: to, days: days, income: t.income, expense: t.expense, net: t.net,
    fixedExpense: t.fixedExpense, variableExpense: t.variableExpense,
    avgDailyExpense: days > 0 ? round2(t.expense / days) : 0,
    byCategory: breakdown(txs, 'expense'), txCount: txs.length
  };
}

// 週：週一為起點；月：每月 1 日為起點。「上期」取相同天數以便公平比較，另附上期完整數字。
function comparePeriods(data, today, period) {
  let curFrom, prevFrom, prevFullTo;
  const elapsed = period === 'week' ? dates.diffDays(dates.weekStart(today), today) : dates.parseDate(today).d - 1;
  if (period === 'week') {
    curFrom = dates.weekStart(today);
    prevFrom = dates.addDays(curFrom, -7);
    prevFullTo = dates.addDays(curFrom, -1);
  } else {
    const ym = dates.monthKey(today);
    curFrom = dates.monthRange(ym).from;
    const pm = dates.monthRange(dates.shiftMonth(ym, -1));
    prevFrom = pm.from;
    prevFullTo = pm.to;
  }
  let prevTo = dates.addDays(prevFrom, elapsed);
  if (prevTo > prevFullTo) prevTo = prevFullTo; // 上月較短時以月底為界
  const cur = periodStats(data, curFrom, today);
  const prev = periodStats(data, prevFrom, prevTo);
  const prevFull = periodStats(data, prevFrom, prevFullTo);
  const cats = {};
  cur.byCategory.forEach(function (c) { cats[c.category] = { category: c.category, current: c.amount, previous: 0 }; });
  prev.byCategory.forEach(function (c) {
    if (!cats[c.category]) cats[c.category] = { category: c.category, current: 0, previous: 0 };
    cats[c.category].previous = c.amount;
  });
  const categoryChanges = Object.keys(cats).map(function (k) {
    const c = cats[k];
    return { category: c.category, current: c.current, previous: c.previous, diff: round2(c.current - c.previous), pct: pctChange(c.current, c.previous) };
  }).sort(function (a, b) { return b.current - a.current; });
  return {
    period: period, current: cur, previous: prev, previousFull: prevFull,
    change: { expensePct: pctChange(cur.expense, prev.expense), incomePct: pctChange(cur.income, prev.income), expenseDiff: round2(cur.expense - prev.expense), incomeDiff: round2(cur.income - prev.income) },
    categoryChanges: categoryChanges
  };
}

function forecast(data, today) {
  const s = monthlySummary(data, today);
  const ym = s.month;
  const r = dates.monthRange(ym);
  const txs = inRange(data.transactions, r.from, today).filter(function (t) { return t.type === 'expense'; });
  const varTxs = txs.filter(function (t) { return !isFixed(t); });
  const varDays = {};
  varTxs.forEach(function (t) { varDays[t.date] = true; });
  const avg = s.daysElapsed > 0 ? round2(s.variableExpense / s.daysElapsed) : 0;
  const projVar = round2(avg * s.daysRemaining);
  const endBalance = round2(s.availableBalance - projVar);
  const projectedMonthExpense = round2(s.expense + s.unpaidBills.total + projVar);
  let confidence = 'ok';
  if (s.variableExpense <= 0) confidence = 'none';
  else if (Object.keys(varDays).length < 3 || s.daysElapsed < 5) confidence = 'low';

  // 每日累計支出曲線（實際 + 預估）
  const actual = [], projected = [], labels = [];
  const perDay = {};
  txs.forEach(function (t) { perDay[t.date] = (perDay[t.date] || 0) + t.amount; });
  const billAt = {};
  s.unpaidBills.items.forEach(function (b) {
    const d = b.dueDate < dates.addDays(today, 1) ? dates.addDays(today, 1) : b.dueDate;
    billAt[d] = (billAt[d] || 0) + b.amount;
  });
  let cum = 0, pcum = 0;
  for (let d = 1; d <= r.days; d++) {
    const ds = ym + '-' + (d < 10 ? '0' + d : d);
    labels.push(d);
    if (ds <= today) {
      cum += perDay[ds] || 0;
      actual.push(round2(cum));
      projected.push(ds === today ? round2(cum) : null);
      pcum = cum;
    } else {
      pcum += avg + (billAt[ds] || 0);
      actual.push(null);
      projected.push(round2(pcum));
    }
  }
  if (s.daysRemaining === 0 && s.unpaidBills.total > 0) projected[projected.length - 1] = round2(cum + s.unpaidBills.total);

  const basis = [
    { key: 'income', label: '本月收入', value: s.income, sign: '+' },
    { key: 'expense', label: '本月已支出（含已支付帳單）', value: s.expense, sign: '-' },
    { key: 'unpaid', label: '未支付帳單預留（' + s.unpaidBills.count + ' 筆）', value: s.unpaidBills.total, sign: '-' },
    { key: 'reserve', label: '待存儲蓄預留', value: s.savings.reserveRemaining, sign: '-' },
    { key: 'avg', label: '日均變動支出（' + nt(s.variableExpense) + ' ÷ 已過 ' + s.daysElapsed + ' 天）', value: avg, sign: null },
    { key: 'projVar', label: '預估剩餘變動支出（' + nt(avg) + ' × 剩餘 ' + s.daysRemaining + ' 天）', value: projVar, sign: '-' }
  ];
  const notes = ['假設本月不再有新收入，且日均變動支出維持目前水準。', '固定帳單支付產生的支出不納入日均推算，未支付帳單另以實際金額預留。'];
  if (confidence === 'none') notes.push('本月尚無變動支出紀錄，預估未包含日常花費，僅供參考。');
  if (confidence === 'low') notes.push('目前資料天數較少（變動支出不足 3 天或月初），預估準確度有限。');
  if (s.income === 0) notes.push('本月尚未記錄任何收入，可用餘額可能為負數。');

  return {
    month: ym, daysElapsed: s.daysElapsed, daysRemaining: s.daysRemaining, daysInMonth: s.daysInMonth,
    income: s.income, expense: s.expense, unpaidBills: s.unpaidBills.total, reserveRemaining: s.savings.reserveRemaining,
    availableBalance: s.availableBalance, avgDailyVariable: avg, projectedVariableRemaining: projVar,
    projectedEndBalance: endBalance, projectedMonthExpense: projectedMonthExpense,
    confidence: confidence, basis: basis, notes: notes,
    chart: { labels: labels, actual: actual, projected: projected }
  };
}

module.exports = {
  FIXED_CATS: FIXED_CATS, isFixed: isFixed, inRange: inRange, totals: totals, breakdown: breakdown,
  monthlySummary: monthlySummary, monthSummaryFor: monthSummaryFor, categoryBudgetStatus: categoryBudgetStatus,
  trend: trend, periodStats: periodStats, comparePeriods: comparePeriods, forecast: forecast, savedInMonth: savedInMonth
};
