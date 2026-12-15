'use strict';
// 05. 儲蓄規劃與省錢方案

const SV = { goals: [], scen: [{ label: '少買一杯飲料', daily: 55, days: 30 }, { label: '自己帶午餐', daily: 80, days: 30 }, { label: '減少外送', daily: 120, days: 30 }], goalId: '', results: null };

PAGES.savings = async function (main, token) {
    const d = await api('GET', '/api/savings');
    if (isStale(token)) return;
    SV.goals = d.goals;
    if (SV.goalId && !d.goals.some(function (g) { return g.id === SV.goalId; })) SV.goalId = '';
    const t = d.totals;

    const goalCards = d.goals.length ? d.goals.map(function (g) {
        const p = g.progress;
        const status = p.done ? '<span class="text-[11px] font-bold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full">已達成</span>' : p.overdue ? '<span class="text-[11px] font-bold text-red-600 bg-red-50 px-2 py-0.5 rounded-full">已逾期</span>' : '<span class="text-[11px] font-bold text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full">進行中</span>';
        return '<div class="card-base p-5"><div class="flex items-start justify-between gap-2"><div class="min-w-0"><h4 class="font-bold text-slate-800 truncate">' + esc(g.name) + (g.demo ? ' ' + demoBadge() : '') + '</h4><p class="text-xs text-slate-400 mt-0.5">目標日 ' + esc(g.deadline) + (p.monthsLeft ? '（約剩 ' + p.monthsLeft + ' 個月）' : '') + '</p></div>' + status + '</div>' +
            '<div class="mt-4 flex items-end justify-between"><span class="text-2xl font-bold tabular text-slate-800">' + money(g.currentAmount) + '</span><span class="text-xs text-slate-400">目標 ' + money(g.targetAmount) + '</span></div>' +
            '<div class="mt-2 h-2.5 bg-slate-100 rounded-full overflow-hidden"><div class="h-full bg-gradient-to-r from-blue-600 to-emerald-500 rounded-full transition-all" style="width:' + p.pct + '%"></div></div>' +
            '<div class="flex justify-between text-xs text-slate-500 mt-1.5"><span>完成 ' + p.pct + '%</span><span>還差 ' + money(p.remaining) + '</span></div>' +
            (p.done ? '' : '<p class="text-xs text-slate-500 mt-3 p-2.5 rounded-lg bg-slate-50 leading-relaxed">' + (p.overdue ? '已超過目標日，建議一次補足 <strong>' + money(p.suggestedMonthly) + '</strong> 或調整目標日期。' : '要在目標日前達成，建議每月存入 <strong class="text-blue-600">' + money(p.suggestedMonthly) + '</strong>。') + '</p>') +
            '<div class="flex items-center justify-end gap-1 mt-3"><button onclick="svDeposit(\'' + g.id + '\')" class="' + CLS.btnPrimary + '"><i class="fa-solid fa-plus"></i>存入</button><button class="' + CLS.iconBtn + '" onclick="svEditGoal(\'' + g.id + '\')" title="編輯"><i class="fa-solid fa-pen"></i></button><button class="' + CLS.iconBtnDanger + '" onclick="svDeleteGoal(\'' + g.id + '\')" title="刪除"><i class="fa-solid fa-trash"></i></button></div></div>';
    }).join('') : '<div class="card-base p-2 md:col-span-2 xl:col-span-3">' + emptyHtml('fa-piggy-bank', '還沒有儲蓄目標', '建立目標（例如：旅遊基金、緊急預備金），系統會依期限計算每月該存多少。', '<button onclick="svEditGoal()" class="' + CLS.btnPrimary + '">建立第一個目標</button>') + '</div>';

    const deposits = d.deposits.length
        ? '<div class="divide-y divide-slate-100">' + d.deposits.map(function (x) {
            return '<div class="flex items-center justify-between py-2.5 gap-2"><div class="min-w-0"><p class="text-sm font-semibold text-slate-700 truncate">' + esc(x.goalName) + (x.demo ? ' ' + demoBadge() : '') + '</p><p class="text-xs text-slate-400">' + esc(x.date) + (x.note ? '・' + esc(x.note) : '') + '</p></div><div class="flex items-center gap-1 shrink-0"><span class="font-bold text-emerald-600 tabular text-sm">+' + money(x.amount) + '</span><button class="' + CLS.iconBtnDanger + '" onclick="svDeleteDeposit(\'' + x.id + '\')" title="刪除這筆存入"><i class="fa-solid fa-trash text-xs"></i></button></div></div>';
        }).join('') + '</div>'
        : emptyHtml('fa-clock-rotate-left', '還沒有存入紀錄', '');

    const scenRows = SV.scen.map(function (s, i) {
        return '<div class="grid grid-cols-12 gap-2 items-end"><div class="col-span-12 sm:col-span-5"><label class="' + CLS.label + '">情境名稱</label><input data-sc="label" data-i="' + i + '" value="' + esc(s.label) + '" maxlength="30" class="' + CLS.input + '"></div><div class="col-span-6 sm:col-span-4"><label class="' + CLS.label + '">每天少花 (NT$)</label><input data-sc="daily" data-i="' + i + '" type="number" min="1" step="any" value="' + esc(s.daily) + '" class="' + CLS.input + '"></div><div class="col-span-6 sm:col-span-3"><label class="' + CLS.label + '">持續天數</label><input data-sc="days" data-i="' + i + '" type="number" min="1" max="3650" step="1" value="' + esc(s.days) + '" class="' + CLS.input + '"></div></div>';
    }).join('');

    main.innerHTML = '<div class="fade-in space-y-6">' + demoBanner() +
        '<div class="grid grid-cols-2 lg:grid-cols-4 gap-4"><div class="card-base p-4"><span class="text-xs font-semibold text-slate-400">所有目標總額</span><p class="text-xl font-bold tabular mt-1.5">' + money(t.target) + '</p></div><div class="card-base p-4"><span class="text-xs font-semibold text-slate-400">已存入</span><p class="text-xl font-bold text-emerald-600 tabular mt-1.5">' + money(t.current) + '</p></div><div class="card-base p-4"><span class="text-xs font-semibold text-slate-400">整體完成度</span><p class="text-xl font-bold text-blue-600 tabular mt-1.5">' + t.pct + '%</p></div><div class="card-base p-4"><span class="text-xs font-semibold text-slate-400">本月儲蓄預留</span><p class="text-xl font-bold tabular mt-1.5">' + money(App.settings.savingsReserve) + '</p><p class="text-[11px] text-slate-400 mt-1">可在帳戶設定調整</p></div></div>' +
        '<div class="flex items-center justify-between"><h3 class="font-bold text-slate-800">儲蓄目標</h3><button onclick="svEditGoal()" class="' + CLS.btnPrimary + '"><i class="fa-solid fa-plus"></i>新增目標</button></div>' +
        '<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">' + goalCards + '</div>' +
        '<div class="grid grid-cols-1 xl:grid-cols-5 gap-6"><div class="card-base p-6 xl:col-span-3"><h3 class="font-bold text-slate-800 text-base mb-1">省錢情境試算</h3><p class="text-xs text-slate-400 mb-4">輸入「每天少花多少、持續幾天」，比較不同做法能省下多少（純試算，不會改動你的資料）。</p>' +
        '<div class="space-y-3">' + scenRows + '</div><div class="mt-4 flex flex-wrap items-end gap-3"><div class="flex-1 min-w-[180px]"><label class="' + CLS.label + '">套用到儲蓄目標（選填）</label><select id="scGoal" class="' + CLS.input + '"><option value="">不指定</option>' + d.goals.map(function (g) { return '<option value="' + g.id + '"' + (SV.goalId === g.id ? ' selected' : '') + '>' + esc(g.name) + '</option>'; }).join('') + '</select></div><button id="scBtn" onclick="svCalc(this)" class="' + CLS.btnGreen + '"><i class="fa-solid fa-calculator"></i>開始試算</button></div>' +
        '<div id="scResult" class="mt-5">' + svResultsHtml() + '</div></div>' +
        '<div class="card-base p-6 xl:col-span-2"><h3 class="font-bold text-slate-800 text-base mb-3">近期存入紀錄</h3>' + deposits + '</div></div></div>';
};

function svResultsHtml() {
    const r = SV.results;
    if (!r) return '';
    return '<div class="grid grid-cols-1 sm:grid-cols-3 gap-3">' + r.results.map(function (x, i) {
        const g = x.goal;
        return '<div class="p-4 rounded-2xl border ' + (i === r.best ? 'border-emerald-300 bg-emerald-50/50' : 'border-slate-200 bg-slate-50/50') + '"><div class="flex items-center justify-between"><p class="text-sm font-bold text-slate-800 truncate">' + esc(x.label || '情境 ' + (i + 1)) + '</p>' + (i === r.best ? '<span class="text-[10px] font-bold text-emerald-600">省最多</span>' : '') + '</div>' +
            '<p class="text-xs text-slate-400 mt-0.5">每天 ' + money(x.dailyReduction) + ' × ' + x.days + ' 天</p><p class="text-2xl font-bold text-emerald-600 tabular mt-2">' + money(x.totalSaved) + '</p>' +
            '<p class="text-[11px] text-slate-400 mt-1">約等於每月 ' + money(x.perMonthEquivalent) + '、每年 ' + money(x.perYearEquivalent) + '</p>' +
            (g ? '<div class="mt-2 pt-2 border-t border-slate-200 text-xs text-slate-600"><p>「' + esc(g.name) + '」進度 ' + g.pctBefore + '% → <strong>' + g.pctAfter + '%</strong></p><p class="mt-0.5">' + (g.completes ? '<span class="text-emerald-600 font-semibold">可達成目標！</span>' : '還差 ' + money(g.remainingAfter)) + '</p></div>' : '') + '</div>';
    }).join('') + '</div>';
}

function svReadScenarios() {
    document.querySelectorAll('[data-sc]').forEach(function (el) {
        const i = Number(el.dataset.i), k = el.dataset.sc;
        SV.scen[i][k] = el.value;
    });
    SV.goalId = document.getElementById('scGoal').value;
}
async function svCalc(btn) {
    svReadScenarios();
    const rows = SV.scen.filter(function (s) { return String(s.daily).trim() !== '' || String(s.days).trim() !== ''; });
    if (!rows.length) { showToast('請至少輸入一個情境', 'warning'); return; }
    await withBusy(btn, async function () {
        const r = await runAction(function () {
            return api('POST', '/api/savings/scenarios', { goalId: SV.goalId || undefined, scenarios: rows.map(function (s) { return { label: s.label, dailyReduction: s.daily, days: s.days }; }) });
        });
        if (!r) return;
        let best = 0;
        r.results.forEach(function (x, i) { if (x.totalSaved > r.results[best].totalSaved) best = i; });
        SV.results = { results: r.results, best: r.results.length > 1 ? best : -1 };
        document.getElementById('scResult').innerHTML = svResultsHtml();
    });
}

function svEditGoal(id) {
    const cur = id ? SV.goals.find(function (g) { return g.id === id; }) : null;
    formModal({
        title: cur ? '編輯儲蓄目標' : '新增儲蓄目標',
        values: cur || { name: '', targetAmount: '', currentAmount: 0, deadline: addDaysStr(App.today, 180), note: '' },
        fields: [
            { name: 'name', label: '目標名稱', type: 'text', required: true, maxlength: 40, placeholder: '例如：日本旅遊基金' },
            { name: 'targetAmount', label: '目標金額 (NT$)', type: 'number', required: true, min: 1, half: true },
            { name: 'currentAmount', label: '目前已存 (NT$)', type: 'number', min: 0, half: true, hint: cur ? '建議用「存入」新增，歷史才完整' : '' },
            { name: 'deadline', label: '預計完成日期', type: 'date', required: true },
            { name: 'note', label: '備註（選填）', type: 'text', maxlength: 100 }
        ],
        onSubmit: async function (v) {
            if (cur) await api('PUT', '/api/savings/goals/' + id, v); else await api('POST', '/api/savings/goals', v);
            showToast(cur ? '已更新目標' : '已建立目標');
            await afterDataChange();
        }
    });
}
function svDeposit(id) {
    const g = SV.goals.find(function (x) { return x.id === id; });
    if (!g) return;
    formModal({
        title: '存入「' + g.name + '」', subtitle: '目前 ' + money(g.currentAmount) + ' / ' + money(g.targetAmount),
        values: { amount: g.progress.suggestedMonthly || '', date: App.today, note: '' },
        fields: [
            { name: 'amount', label: '存入金額 (NT$)', type: 'number', required: true, min: 0.01, hint: '預設帶入建議每月存入金額，可自行修改' },
            { name: 'date', label: '存入日期', type: 'date', required: true, max: App.today },
            { name: 'note', label: '備註（選填）', type: 'text', maxlength: 100 }
        ],
        submitLabel: '確認存入',
        onSubmit: async function (v) {
            await api('POST', '/api/savings/goals/' + id + '/deposit', v);
            showToast('已存入 ' + money(v.amount));
            await afterDataChange();
        }
    });
}
async function svDeleteGoal(id) {
    const g = SV.goals.find(function (x) { return x.id === id; });
    if (!g || !(await confirmDialog({ title: '刪除「' + g.name + '」？', message: '這個目標及其存入紀錄會一併刪除，無法復原。', confirmLabel: '刪除', danger: true }))) return;
    if (await runAction(function () { return api('DELETE', '/api/savings/goals/' + id); }, '已刪除目標')) await afterDataChange();
}
async function svDeleteDeposit(id) {
    if (!(await confirmDialog({ title: '刪除這筆存入紀錄？', message: '該目標的已存金額會同步減少。', confirmLabel: '刪除', danger: true }))) return;
    if (await runAction(function () { return api('DELETE', '/api/savings/deposits/' + id); }, '已刪除存入紀錄')) await afterDataChange();
}
