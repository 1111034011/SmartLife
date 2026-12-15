'use strict';
const V = require('../validate');
const savingsDomain = require('../domain/savings');
const { ApiError, newId, nowIso, round2 } = require('../util');

function normalizeGoal(input) {
  V.obj(input);
  return {
    name: V.str(input.name, 'name', '目標名稱', { required: true, max: 40 }),
    targetAmount: V.money(input.targetAmount, 'targetAmount', '目標金額', { max: 1e9 }),
    currentAmount: V.money(input.currentAmount, 'currentAmount', '目前已存金額', { allowZero: true, required: false, def: 0, max: 1e9 }),
    deadline: V.date(input.deadline, 'deadline', '預計完成日期', { min: '2000-01-01', max: '2100-12-31' }),
    note: V.str(input.note, 'note', '備註', { max: 100 })
  };
}

function findGoal(data, id) {
  const g = data.savingsGoals.find(function (x) { return x.id === id; });
  if (!g) throw new ApiError(404, 'NOT_FOUND', '找不到這個儲蓄目標');
  return g;
}

function decorate(goal, today) {
  return Object.assign({}, goal, { progress: savingsDomain.goalProgress(goal, today) });
}

function createGoal(data, input, opts) {
  if (data.savingsGoals.length >= 50) throw new ApiError(400, 'LIMIT_REACHED', '儲蓄目標數量已達上限');
  const g = Object.assign({ id: newId() }, normalizeGoal(input), { createdAt: nowIso() });
  if (opts && opts.demo) g.demo = true;
  data.savingsGoals.push(g);
  return g;
}

function updateGoal(data, id, input) {
  const g = findGoal(data, id);
  const f = normalizeGoal(Object.assign({}, g, input));
  Object.assign(g, f);
  return g;
}

function removeGoal(data, id) {
  const g = findGoal(data, id);
  data.savingsGoals = data.savingsGoals.filter(function (x) { return x.id !== id; });
  data.savingsDeposits = data.savingsDeposits.filter(function (d) { return d.goalId !== id; });
  return g;
}

function deposit(data, goalId, input, today, opts) {
  const g = findGoal(data, goalId);
  V.obj(input);
  const amount = V.money(input.amount, 'amount', '存入金額', { max: 1e9 });
  const date = V.date(input.date, 'date', '存入日期', { required: false, def: today, min: '2000-01-01', max: today });
  const note = V.str(input.note, 'note', '備註', { max: 100 });
  const d = { id: newId(), goalId: goalId, goalName: g.name, amount: amount, date: date, note: note, createdAt: nowIso() };
  if (opts && opts.demo) d.demo = true;
  g.currentAmount = round2(g.currentAmount + amount);
  data.savingsDeposits.push(d);
  return { deposit: d, goal: g };
}

function removeDeposit(data, id) {
  const d = data.savingsDeposits.find(function (x) { return x.id === id; });
  if (!d) throw new ApiError(404, 'NOT_FOUND', '找不到這筆存入紀錄');
  const g = data.savingsGoals.find(function (x) { return x.id === d.goalId; });
  if (g) g.currentAmount = round2(Math.max(0, g.currentAmount - d.amount));
  data.savingsDeposits = data.savingsDeposits.filter(function (x) { return x.id !== id; });
  return d;
}

function list(data, today) {
  const goals = data.savingsGoals.map(function (g) { return decorate(g, today); });
  const target = goals.reduce(function (s, g) { return s + g.targetAmount; }, 0);
  const current = goals.reduce(function (s, g) { return s + Math.min(g.currentAmount, g.targetAmount); }, 0);
  const deposits = data.savingsDeposits.slice().sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return a.createdAt < b.createdAt ? 1 : -1;
  }).slice(0, 50);
  return {
    goals: goals, deposits: deposits,
    totals: { target: round2(target), current: round2(current), pct: target > 0 ? Math.round(current / target * 1000) / 10 : 0 }
  };
}

function scenarios(data, input, today) {
  V.obj(input);
  if (!Array.isArray(input.scenarios) || input.scenarios.length === 0) V.fail('scenarios', '請至少輸入一個情境');
  if (input.scenarios.length > 10) V.fail('scenarios', '一次最多比較 10 個情境');
  let goal = null;
  if (input.goalId) goal = findGoal(data, input.goalId);
  const results = input.scenarios.map(function (s, i) {
    V.obj(s);
    const p = 'scenarios[' + i + ']';
    return savingsDomain.scenario({
      label: V.str(s.label, p + '.label', '情境名稱', { max: 30 }),
      dailyReduction: V.money(s.dailyReduction, p + '.dailyReduction', '每天減少的支出', { max: 1e6 }),
      days: V.int(s.days, p + '.days', '天數', { min: 1, max: 3650 })
    }, goal, today);
  });
  return { results: results, goal: goal ? { id: goal.id, name: goal.name } : null };
}

module.exports = {
  createGoal: createGoal, updateGoal: updateGoal, removeGoal: removeGoal, deposit: deposit, removeDeposit: removeDeposit,
  list: list, findGoal: findGoal, decorate: decorate, scenarios: scenarios
};
