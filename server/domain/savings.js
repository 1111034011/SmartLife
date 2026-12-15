'use strict';
const dates = require('../dates');
const { round2, round1 } = require('../util');

// 距離目標日還有幾個月（至少 1，已逾期則為 0）
function monthsLeft(today, deadline) {
  if (!deadline) return null;
  const days = dates.diffDays(today, deadline);
  if (days <= 0) return 0;
  return Math.max(1, Math.ceil(days / 30.4375));
}

function goalProgress(goal, today) {
  const target = goal.targetAmount;
  const current = goal.currentAmount;
  const remaining = round2(Math.max(0, target - current));
  const pct = target > 0 ? round1(Math.min(100, current / target * 100)) : 0;
  const months = monthsLeft(today, goal.deadline);
  const done = remaining === 0;
  let suggestedMonthly = 0;
  if (!done) {
    // 已逾期（months === 0）時建議一次補足剩餘金額
    suggestedMonthly = months === null || months === 0 ? remaining : Math.ceil(remaining / months);
  }
  return {
    pct: pct, remaining: remaining, done: done, monthsLeft: months,
    overdue: !done && months === 0, suggestedMonthly: suggestedMonthly
  };
}

// 省錢情境：每天少花 dailyReduction，持續 days 天
function scenario(input, goal, today) {
  const daily = input.dailyReduction;
  const days = input.days;
  const total = round2(daily * days);
  const out = {
    label: input.label || '', dailyReduction: daily, days: days, totalSaved: total,
    perMonthEquivalent: round2(daily * 30), perYearEquivalent: round2(daily * 365)
  };
  if (goal) {
    const p = goalProgress(goal, today);
    const newCurrent = round2(goal.currentAmount + total);
    out.goal = {
      id: goal.id, name: goal.name, targetAmount: goal.targetAmount, currentAmount: goal.currentAmount,
      pctBefore: p.pct,
      pctAfter: goal.targetAmount > 0 ? round1(Math.min(100, newCurrent / goal.targetAmount * 100)) : 0,
      remainingBefore: p.remaining,
      remainingAfter: round2(Math.max(0, goal.targetAmount - newCurrent)),
      completes: newCurrent >= goal.targetAmount
    };
  }
  return out;
}

module.exports = { goalProgress: goalProgress, scenario: scenario, monthsLeft: monthsLeft };
