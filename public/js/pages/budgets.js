'use strict';
// 03. 預算與帳單管理：總預算、分類預算、固定帳單與訂閱

const BG = { bills: [], budgets: [] };

PAGES.budgets = async function (main, token) {
    const res = await Promise.all([api('GET', '/api/budgets'), api('GET', '/api/bills')]);
    if (isStale(token)) return;
    const b = res[0], bl = res[1];
    BG.bills = bl.items; BG.budgets = b.categoryBudgets;
    const s = b.summary, bud = s.budget;

    const top = '<div class="grid grid-cols-2 xl:grid-cols-4 gap-4">' +
        tile('每月總預算', bud.configured ? money(bud.monthlyBudget) : '尚未設定', '含儲蓄預留', 'text-slate-800') +
        tile('每月儲蓄預留', money(s.savings.reserve), '本月已存 ' + money(s.savings.savedThisMonth), 'text-blue-600') +
        tile('可花費預算', bud.configured ? money(bud.spendable) : '—', '總預算 − 儲蓄預留', 'text-slate-800') +
        tile('預算剩餘', bud.configured ? money(bud.remaining) : '—', '已用 ' + pct(bud.usedPct) + '（支出＋未繳帳單）', bud.remaining !== null && bud.remaining < 0 ? 'text-red-500' : 'text-emerald-600') + '</div>';

    const rule = '<div class="card-base p-5 bg-blue-50/50 border-blue-100"><h4 class="text-sm font-bold text-blue-700 mb-2"><i class="fa-solid fa-circle-info mr-1.5"></i>帳單怎麼計算才不會重複扣款？</h4><ul class="text-xs text-slate-600 space-y-1.5 leading-relaxed list-disc pl-5">' +
        '<li><strong>未支付</strong>的帳單（本月月底前到期，含逾期）會被「預留」：從可用餘額中先扣掉，但不算已支出。</li>' +
        '<li>按「標記已支付」後，系統會自動新增一筆對應的支出紀錄，同時該帳單不再預留 —— 同一筆錢只會被計算一次。</li>' +
        '<li>「改為未繳」會刪除那筆自動產生的支出；直接刪除該支出紀錄也會讓帳單回到未繳。</li>' +
        '<li>每月／每季／每年的帳單在已支付且到期日過後，會自動進入下一期並重設為未繳；沒付的帳單不會自動跳期。</li></ul></div>';

    const catList = b.categoryBudgets.length
        ? '<div class="space-y-4">' + b.categoryBudgets.map(function (c) {
            return '<div><div class="flex items-center justify-between mb-1.5 gap-2"><span class="text-sm font-semibold text-slate-700"><i class="fa-solid ' + catIcon(c.category) + ' text-blue-500 w-4"></i> ' + esc(c.category) + '</span><div class="flex items-center gap-1.5">' + budgetBadge(c) + '<button class="' + CLS.iconBtn + '" onclick="bgEditBudget(\'' + c.id + '\')" title="調整上限"><i class="fa-solid fa-pen text-xs"></i></button><button class="' + CLS.iconBtnDanger + '" onclick="bgDeleteBudget(\'' + c.id + '\')" title="刪除"><i class="fa-solid fa-trash text-xs"></i></button></div></div>' +
                budgetBar(c) + '<div class="flex justify-between text-[11px] text-slate-400 mt-1"><span>已用 ' + money(c.spent) + '</span><span>上限 ' + money(c.limit) + '</span></div></div>';
        }).join('') + '</div>'
        : emptyHtml('fa-list-check', '還沒有分類預算', '替餐費、交通等類別設定每月上限，超過警示門檻（目前 ' + App.settings.alertThreshold + '%）時會變色提醒。');

    function billRows(kind) {
        const items = BG.bills.filter(function (x) { return x.kind === kind; });
        if (!items.length) return emptyHtml(kind === 'subscription' ? 'fa-repeat' : 'fa-file-invoice', kind === 'subscription' ? '還沒有訂閱服務' : '還沒有固定帳單', kind === 'subscription' ? '新增 Netflix、Spotify 等訂閱，提前掌握扣款日。' : '新增房租、水電、手機費等固定帳單。');
        return '<div class="space-y-2.5">' + items.map(function (x) {
            return '<div class="p-3 rounded-xl border ' + (x.status === 'overdue' ? 'bg-red-50/50 border-red-100' : 'bg-slate-50/70 border-slate-100') + '"><div class="flex items-start justify-between gap-2"><div class="min-w-0"><p class="text-sm font-semibold text-slate-800 truncate">' + esc(x.name) + (x.demo ? ' ' + demoBadge() : '') + '</p><p class="text-xs text-slate-400 mt-0.5">' + x.cycleLabel + '・' + (x.paid ? '本期已於 ' + esc(x.paidDate) + ' 支付' : '到期 ' + esc(x.dueDate) + '（' + dueText(x) + '）') + '</p></div>' +
                '<div class="text-right shrink-0"><p class="text-sm font-bold text-slate-800 tabular">' + money(x.amount) + '</p>' + billStatusBadge(x) + '</div></div>' +
                '<div class="flex items-center justify-end gap-1 mt-2.5">' +
                (x.paid ? '<button onclick="bgUnpay(this,\'' + x.id + '\')" class="' + CLS.btnGhost + '">改為未繳</button>' : '<button onclick="bgPay(this,\'' + x.id + '\')" class="px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold inline-flex items-center gap-1.5"><i class="fa-solid fa-check"></i>標記已支付</button>') +
                '<button class="' + CLS.iconBtn + '" onclick="bgEditBill(\'' + x.id + '\')" title="編輯"><i class="fa-solid fa-pen"></i></button><button class="' + CLS.iconBtnDanger + '" onclick="bgDeleteBill(\'' + x.id + '\')" title="刪除"><i class="fa-solid fa-trash"></i></button></div></div>';
        }).join('') + '</div>';
    }

    main.innerHTML = '<div class="fade-in space-y-6">' + demoBanner() +
        '<div class="flex flex-wrap items-center justify-between gap-2"><h3 class="font-bold text-slate-800">本月預算總覽</h3><button onclick="openSettingsModal()" class="' + CLS.btnGhost + '"><i class="fa-solid fa-sliders"></i>調整總預算與警示門檻</button></div>' + top + rule +
        '<div class="grid grid-cols-1 xl:grid-cols-3 gap-6">' +
        '<div class="card-base p-6"><div class="flex items-center justify-between mb-4"><h3 class="font-bold text-slate-800 text-base">分類預算</h3><button onclick="bgEditBudget()" class="' + CLS.btnPrimary + '"><i class="fa-solid fa-plus"></i>新增</button></div>' + catList + '</div>' +
        '<div class="card-base p-6"><div class="flex items-center justify-between mb-1"><h3 class="font-bold text-slate-800 text-base">固定帳單</h3><button onclick="bgEditBill(null,\'bill\')" class="' + CLS.btnPrimary + '"><i class="fa-solid fa-plus"></i>新增</button></div><p class="text-xs text-slate-400 mb-4">本月未支付合計 ' + money(bl.summary.unpaidThisMonth) + '（' + bl.summary.unpaidCount + ' 筆' + (bl.summary.overdueCount ? '，其中 ' + bl.summary.overdueCount + ' 筆逾期' : '') + '）</p>' + billRows('bill') + '</div>' +
        '<div class="card-base p-6"><div class="flex items-center justify-between mb-1"><h3 class="font-bold text-slate-800 text-base">訂閱服務</h3><button onclick="bgEditBill(null,\'subscription\')" class="' + CLS.btnPrimary + '"><i class="fa-solid fa-plus"></i>新增</button></div><p class="text-xs text-slate-400 mb-4">每月固定支出約 ' + money(bl.summary.monthlyFixed) + '（季繳／年繳已換算成月均）</p>' + billRows('subscription') + '</div></div></div>';
};

function tile(label, value, sub, cls) {
    return '<div class="card-base p-4"><span class="text-xs font-semibold text-slate-400">' + esc(label) + '</span><p class="text-xl font-bold tabular mt-1.5 ' + cls + '">' + value + '</p><p class="text-[11px] text-slate-400 mt-1">' + esc(sub) + '</p></div>';
}

function bgEditBudget(id) {
    const cur = id ? BG.budgets.find(function (x) { return x.id === id; }) : null;
    const used = BG.budgets.map(function (x) { return x.category; });
    const opts = App.categories.expense.filter(function (c) { return cur ? c === cur.category : used.indexOf(c) === -1; }).map(function (c) { return { value: c, label: c }; });
    if (!opts.length) { showToast('所有支出類別都已設定預算', 'info'); return; }
    formModal({
        title: cur ? '調整分類預算' : '新增分類預算', values: cur || { category: opts[0].value, limit: '' },
        fields: [
            { name: 'category', label: '支出類別', type: 'select', options: opts },
            { name: 'limit', label: '每月上限 (NT$)', type: 'number', required: true, min: 1, hint: '以本月（每月 1 日起）累計的支出計算' }
        ],
        onSubmit: async function (v) {
            await api('POST', '/api/budgets', { category: cur ? cur.category : v.category, limit: v.limit });
            showToast('已儲存分類預算');
            await afterDataChange();
        }
    });
}
async function bgDeleteBudget(id) {
    const c = BG.budgets.find(function (x) { return x.id === id; });
    if (!c || !(await confirmDialog({ title: '刪除「' + c.category + '」預算？', message: '只會移除預算上限，不會影響已記錄的支出。', confirmLabel: '刪除', danger: true }))) return;
    if (await runAction(function () { return api('DELETE', '/api/budgets/' + id); }, '已刪除分類預算')) await afterDataChange();
}

function bgEditBill(id, kindDefault) {
    const cur = id ? BG.bills.find(function (x) { return x.id === id; }) : null;
    const kind = cur ? cur.kind : kindDefault;
    const sub = kind === 'subscription';
    const cycles = Object.keys(App.options.billCycles).map(function (k) { return { value: k, label: App.options.billCycles[k] }; });
    formModal({
        title: (cur ? '編輯' : '新增') + (sub ? '訂閱服務' : '固定帳單'),
        subtitle: cur && cur.paid ? '本期已支付；修改金額不會改變已產生的支出紀錄' : '',
        values: cur || { name: '', amount: '', cycle: 'monthly', dueDate: addDaysStr(App.today, 7), note: '' },
        fields: [
            { name: 'name', label: sub ? '服務名稱' : '帳單名稱', type: 'text', required: true, maxlength: 40, placeholder: sub ? '例如：Netflix' : '例如：手機月租費' },
            { name: 'amount', label: '金額 (NT$)', type: 'number', required: true, min: 1, half: true },
            { name: 'cycle', label: sub ? '扣款週期' : '週期', type: 'select', options: cycles, half: true },
            { name: 'dueDate', label: sub ? '下次扣款日' : '到期日', type: 'date', required: true },
            { name: 'note', label: '備註（選填）', type: 'text', maxlength: 100 }
        ],
        onSubmit: async function (v) {
            const body = { kind: kind, name: v.name, amount: v.amount, cycle: v.cycle, dueDate: v.dueDate, note: v.note };
            if (cur) await api('PUT', '/api/bills/' + id, body); else await api('POST', '/api/bills', body);
            showToast(cur ? '已更新' : '已新增' + (sub ? '訂閱' : '帳單'));
            await afterDataChange();
        }
    });
}
async function bgDeleteBill(id) {
    const x = BG.bills.find(function (b) { return b.id === id; });
    if (!x || !(await confirmDialog({ title: '刪除「' + x.name + '」？', message: '已經因為支付而產生的支出紀錄會保留，只是不再與這張帳單連動。', confirmLabel: '刪除', danger: true }))) return;
    if (await runAction(function () { return api('DELETE', '/api/bills/' + id); }, '已刪除')) await afterDataChange();
}
async function bgPay(btn, id) {
    await withBusy(btn, async function () {
        const r = await runAction(function () { return api('POST', '/api/bills/' + id + '/pay', {}); });
        if (r) { showToast('已標記為已支付，並自動記一筆 ' + money(r.transaction.amount) + ' 的支出'); await afterDataChange(); }
    });
}
async function bgUnpay(btn, id) {
    const x = BG.bills.find(function (b) { return b.id === id; });
    if (!(await confirmDialog({ title: '改為未繳？', message: '會同時刪除「' + (x ? x.name : '') + '」自動產生的那筆支出紀錄。', confirmLabel: '改為未繳', danger: true }))) return;
    await withBusy(btn, async function () {
        if (await runAction(function () { return api('POST', '/api/bills/' + id + '/unpay', {}); }, '已改為未繳並移除對應支出')) await afterDataChange();
    });
}
