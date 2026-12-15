'use strict';
// 「載入示範資料」：產生一份以「今天」為基準的假資料，所有項目都帶 demo:true，介面會標示「示範資料」，
// 並可一鍵清除。示範資料是為了讓使用者先看到各頁面運作，並非真實財務紀錄。
const dates = require('./dates');
const bills = require('./domain/bills');
const { newId, nowIso, round2 } = require('./util');

function pad(n) { return n < 10 ? '0' + n : String(n); }

function loadDemo(data, today) {
  if (data.demoLoaded) return false;
  const ym = dates.monthKey(today);
  const todayDay = dates.parseDate(today).d;
  const dim = dates.monthRange(ym).days;
  function cur(day) { return ym + '-' + pad(Math.min(day, todayDay)); }
  function curDue(day) { return ym + '-' + pad(Math.min(day, dim)); }
  const created = nowIso();

  function addTx(type, date, category, title, amount, note, extra) {
    const tx = Object.assign({ id: newId(), type: type, date: date, category: category, title: title, amount: amount, note: note || '', createdAt: created, updatedAt: created, demo: true }, extra || {});
    data.transactions.push(tx);
    return tx;
  }

  // 本月收支
  [[11, '餐費', '校門口健康餐盒', 115, '雞胸肉藜麥飯'], [11, '交通', '悠遊卡加值', 500, '捷運與公車通勤'], [10, '娛樂', '週末電影票', 380, '與朋友聚會'],
    [9, '餐費', '超商咖啡與三明治', 85, '早餐'], [8, '購物', '冬季針織衫', 890, '換季添購'], [7, '生活日用', '洗衣精與衛生紙', 340, '全聯採買'],
    [4, '餐費', '拉麵店晚餐', 240, '豚骨拉麵'], [2, '娛樂', 'Steam 特賣遊戲', 590, '獨立遊戲']].forEach(function (r) {
    addTx('expense', cur(r[0]), r[1], r[2], r[3], r[4]);
  });
  addTx('income', cur(10), '打工薪水', '設計工作室兼職薪資', 8500, '本月上旬結算');
  addTx('income', cur(5), '生活費', '家人匯入本月生活費', 15000, '');
  addTx('income', cur(3), '獎學金', '系上學業獎學金', 5000, '');

  // 前 5 個月（供趨勢圖）
  for (let i = 1; i <= 5; i++) {
    const m = dates.shiftMonth(ym, -i);
    const d = function (day) { return m + '-' + pad(day); };
    const wobble = (i * 37) % 11;
    addTx('income', d(5), '生活費', '家人匯入生活費', 15000, '');
    addTx('income', d(12), '打工薪水', '兼職薪資', 5000 + wobble * 300, '');
    addTx('expense', d(5), '固定帳單', '學生套房房租', 6500, '');
    addTx('expense', d(8), '餐費', '當月餐費（彙整）', 4800 + wobble * 120, '');
    addTx('expense', d(15), '交通', '當月交通（彙整）', 1100 + wobble * 30, '');
    addTx('expense', d(20), '娛樂', '當月娛樂（彙整）', 700 + wobble * 50, '');
    addTx('expense', d(25), '購物', '當月購物（彙整）', 900 + wobble * 80, '');
  }

  // 固定帳單與訂閱
  [['bill', '學生套房房租', 6500, 5, true], ['subscription', 'Spotify 學生方案', 75, 1, true], ['bill', '電信 5G 學生專案', 599, 15, false],
    ['bill', '通勤月票', 1200, 18, false], ['subscription', 'Netflix 共享分攤', 115, 22, false], ['subscription', 'iCloud+ 200GB', 90, 26, false]].forEach(function (r) {
    const due = curDue(r[3]);
    const b = { id: newId(), kind: r[0], name: r[1], amount: r[2], cycle: 'monthly', dueDate: due, anchorDay: r[3], note: '', paid: false, paidTxId: null, paidDate: null, createdAt: created, demo: true };
    if (r[4] && r[3] <= todayDay) {
      const tx = addTx('expense', due, r[0] === 'subscription' ? '訂閱服務' : '固定帳單', r[1], r[2], '帳單支付（到期日 ' + due + '）', { billId: b.id });
      b.paid = true; b.paidTxId = tx.id; b.paidDate = due;
    }
    data.bills.push(b);
  });
  bills.rollover(data, today);

  // 分類預算
  [['餐費', 6000], ['交通', 1500], ['娛樂', 1200], ['購物', 1500], ['生活日用', 1000]].forEach(function (r) {
    if (!data.categoryBudgets.some(function (b) { return b.category === r[0]; })) data.categoryBudgets.push({ id: newId(), category: r[0], limit: r[1], demo: true });
  });
  if (!(data.settings.monthlyBudget > 0) && !(data.settings.savingsReserve > 0)) {
    data.settings.monthlyBudget = 22000;
    data.settings.savingsReserve = 4000;
    data.demoSettingsApplied = { monthlyBudget: 22000, savingsReserve: 4000 };
  }

  // 儲蓄目標
  const goals = [
    { name: '日本東京 5 日自由行基金', targetAmount: 35000, currentAmount: 24500, months: 4 },
    { name: 'MacBook Air 學習筆電', targetAmount: 32900, currentAmount: 18200, months: 6 },
    { name: '畢業後緊急預備金', targetAmount: 50000, currentAmount: 31000, months: 9 }
  ].map(function (g) {
    const goal = { id: newId(), name: g.name, targetAmount: g.targetAmount, currentAmount: g.currentAmount, deadline: dates.addMonthsClamped(today, g.months, dates.parseDate(today).d), note: '', createdAt: created, demo: true };
    data.savingsGoals.push(goal);
    return goal;
  });
  function addDeposit(goal, amount, date, note) {
    data.savingsDeposits.push({ id: newId(), goalId: goal.id, goalName: goal.name, amount: amount, date: date, note: note, createdAt: created, demo: true });
  }
  addDeposit(goals[0], 2500, cur(10), '兼職薪水撥入');
  addDeposit(goals[1], 1500, cur(5), '每月固定儲蓄');
  addDeposit(goals[2], 3000, dates.shiftMonth(ym, -1) + '-28', '上月結餘轉存');

  // 股票
  function fee(shares, price) { return Math.max(20, Math.round(shares * price * 0.001425)); }
  [['2330', '台積電', '半導體', 45, 890, -200], ['0050', '元大台灣50', '市值型ETF', 220, 168.5, -170], ['00878', '國泰永續高股息', '高股息ETF', 1500, 21.4, -150], ['2317', '鴻海', '電子代工', 120, 175, -120]].forEach(function (r) {
    data.stockTrades.push({ id: newId(), type: 'buy', symbol: r[0], name: r[1], sector: r[2], date: dates.addDays(today, r[5]), shares: r[3], price: r[4], fee: fee(r[3], r[4]), amount: 0, note: '示範買進', createdAt: created, demo: true });
  });
  data.stockTrades.push({ id: newId(), type: 'dividend', symbol: '00878', name: '國泰永續高股息', sector: '高股息ETF', date: dates.addDays(today, -60), shares: 0, price: 0, fee: 0, amount: 4680, note: '示範股息', createdAt: created, demo: true });
  [['2454', '聯發科'], ['006208', '富邦台50'], ['2881', '富邦金']].forEach(function (r) {
    data.watchlist.push({ id: newId(), symbol: r[0], name: r[1], createdAt: created, demo: true });
  });

  // 餐點
  [['舒肥雞胸藜麥健康餐', 125, '綠野輕食廚房・步行約 3 分鐘', '健康輕食', -1], ['招牌滷雞腿便當', 110, '阿嬤古早味便當・步行約 4 分鐘', '葷食', -3],
    ['野菇時蔬溫沙拉', 135, '植感蔬食小館・步行約 5 分鐘', '素食', 0], ['炙燒鮭魚高蛋白丼', 185, '漁夫日式食堂・步行約 7 分鐘', '高蛋白', -6],
    ['番茄豆腐蛋花湯麵', 95, '學府麵食館・步行約 2 分鐘', '素食', -2], ['香煎板腱牛排雙蛋餐盒', 148, '肌力食堂・步行約 6 分鐘', '高蛋白', 0]].forEach(function (r) {
    data.meals.push({ id: newId(), name: r[0], price: r[1], location: r[2], diet: r[3], source: '示範資料', verifiedDate: dates.addDays(today, r[4]), createdAt: created, demo: true });
  });

  // 收藏
  [{ kind: 'product', itemId: 'demo_fav_1', title: 'Sony WH-1000XM5 無線降噪耳罩式耳機', platform: 'momo購物網', total: 8790, detail: '價格 NT$8,790 ＋ 運費 NT$0', targetPrice: 8500 },
    { kind: 'product', itemId: 'demo_fav_2', title: 'Keychron K2 Pro 無線機械式鍵盤（茶軸）', platform: '蝦皮購物', total: 2990, detail: '價格 NT$2,990 ＋ 運費 NT$0', targetPrice: 2800 }].forEach(function (f) {
    data.favorites.push(Object.assign({ id: newId(), url: '', source: '示範資料（非即時）', updatedAt: '2026-12-01', isDemo: true, savedAt: created, demo: true }, f));
  });

  data.demoLoaded = true;
  return true;
}

function clearDemo(data) {
  const removedBills = {}, removedGoals = {};
  data.bills.forEach(function (b) { if (b.demo) removedBills[b.id] = true; });
  data.savingsGoals.forEach(function (g) { if (g.demo) removedGoals[g.id] = true; });
  data.transactions = data.transactions.filter(function (t) { return !t.demo; });
  data.transactions.forEach(function (t) { if (t.billId && removedBills[t.billId]) delete t.billId; });
  data.bills = data.bills.filter(function (b) { return !b.demo; });
  data.categoryBudgets = data.categoryBudgets.filter(function (b) { return !b.demo; });
  data.savingsGoals = data.savingsGoals.filter(function (g) { return !g.demo; });
  data.savingsDeposits = data.savingsDeposits.filter(function (d) { return !d.demo && !removedGoals[d.goalId]; });
  data.stockTrades = data.stockTrades.filter(function (t) { return !t.demo; });
  data.watchlist = data.watchlist.filter(function (w) { return !w.demo; });
  data.favorites = data.favorites.filter(function (f) { return !f.demo; });
  data.meals = data.meals.filter(function (m) { return !m.demo; });
  const d = data.demoSettingsApplied;
  if (d && data.settings.monthlyBudget === d.monthlyBudget && data.settings.savingsReserve === d.savingsReserve) {
    data.settings.monthlyBudget = 0;
    data.settings.savingsReserve = 0;
  }
  delete data.demoSettingsApplied;
  data.demoLoaded = false;
}

function hasDemo(data) {
  return data.demoLoaded === true;
}

module.exports = { loadDemo: loadDemo, clearDemo: clearDemo, hasDemo: hasDemo };
