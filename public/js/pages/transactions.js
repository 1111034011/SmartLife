'use strict';
// 02. 收入與支出管理：篩選、新增／編輯／刪除、常用快速記帳、CSV 匯入匯出

const TX = { filters: { q: '', from: '', to: '', type: 'all', category: 'all' }, items: [], frequent: [] };

function txQuery() {
    const f = TX.filters;
    return { q: f.q, from: f.from, to: f.to, type: f.type === 'all' ? '' : f.type, category: f.category === 'all' ? '' : f.category };
}

PAGES.transactions = async function (main, token) {
    let r, freq;
    try {
        const res = await Promise.all([api('GET', '/api/transactions' + qs(txQuery())), api('GET', '/api/transactions/frequent')]);
        r = res[0]; freq = res[1];
    } catch (e) {
        // 篩選條件不合法（例如起迄日顛倒）時，保留畫面並提示
        if (e.code === 'VALIDATION_ERROR') {
            showToast(e.message, 'warning');
            TX.filters.from = ''; TX.filters.to = '';
            const res2 = await Promise.all([api('GET', '/api/transactions' + qs(txQuery())), api('GET', '/api/transactions/frequent')]);
            r = res2[0]; freq = res2[1];
        } else throw e;
    }
    if (isStale(token)) return;
    TX.items = r.items; TX.frequent = freq.items;
    const f = TX.filters;
    const allCats = App.categories.expense.concat(App.categories.income.filter(function (c) { return App.categories.expense.indexOf(c) === -1; }));
    const filtered = f.q || f.from || f.to || f.type !== 'all' || f.category !== 'all';

    const quick = '<div class="card-base p-5"><div class="flex items-center justify-between mb-3"><h3 class="font-bold text-slate-800 text-sm"><i class="fa-solid fa-bolt text-amber-500 mr-1.5"></i>常用項目快速記帳</h3><span class="text-[11px] text-slate-400">' + (freq.derived ? '依你近 90 天常記的項目排序' : '預設範例；多記幾次後會改成你常用的項目') + '・以今天 (' + App.today + ') 記帳</span></div>' +
        '<div class="flex flex-wrap gap-2">' + freq.items.map(function (it, i) {
            return '<button onclick="quickAdd(this,' + i + ')" class="px-3 py-2 rounded-xl bg-slate-50 hover:bg-blue-50 border border-slate-200 hover:border-blue-200 text-xs font-semibold text-slate-700 hover:text-blue-600 transition-colors"><i class="fa-solid ' + catIcon(it.category) + ' mr-1.5 text-blue-500"></i>' + esc(it.title) + ' <span class="text-slate-400 font-medium">' + money(it.amount) + '</span></button>';
        }).join('') + '</div></div>';

    const filterBar = '<div class="card-base p-5"><div class="grid grid-cols-2 md:grid-cols-6 gap-3 items-end">' +
        '<div class="col-span-2"><label class="' + CLS.label + '">關鍵字（項目、備註、類別）</label><input id="txQ" type="search" value="' + esc(f.q) + '" placeholder="搜尋…" class="' + CLS.input + '"></div>' +
        '<div><label class="' + CLS.label + '">起始日期</label><input id="txFrom" type="date" value="' + esc(f.from) + '" max="' + App.today + '" class="' + CLS.input + '"></div>' +
        '<div><label class="' + CLS.label + '">結束日期</label><input id="txTo" type="date" value="' + esc(f.to) + '" max="' + App.today + '" class="' + CLS.input + '"></div>' +
        '<div><label class="' + CLS.label + '">類型</label><select id="txType" class="' + CLS.input + '"><option value="all">全部</option><option value="expense"' + (f.type === 'expense' ? ' selected' : '') + '>支出</option><option value="income"' + (f.type === 'income' ? ' selected' : '') + '>收入</option></select></div>' +
        '<div><label class="' + CLS.label + '">類別</label><select id="txCat" class="' + CLS.input + '"><option value="all">全部類別</option>' + allCats.map(function (c) { return '<option value="' + esc(c) + '"' + (f.category === c ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select></div></div>' +
        '<div class="mt-4 flex flex-wrap items-center gap-2"><button onclick="txApplyFilters()" class="' + CLS.btnPrimary + '"><i class="fa-solid fa-magnifying-glass"></i>套用篩選</button>' +
        (filtered ? '<button onclick="txResetFilters()" class="' + CLS.btnGhost + '">清除篩選</button>' : '') +
        '<span class="flex-1"></span><button onclick="openTransactionModal()" class="' + CLS.btnGreen + '"><i class="fa-solid fa-plus"></i>新增紀錄</button>' +
        '<button onclick="txExport()" class="' + CLS.btnGhost + '"><i class="fa-solid fa-file-arrow-down"></i>匯出 CSV</button>' +
        '<label class="' + CLS.btnGhost + ' cursor-pointer"><i class="fa-solid fa-file-arrow-up"></i>匯入 CSV<input id="txFile" type="file" accept=".csv,text/csv" class="hidden" onchange="txImport(this)"></label></div></div>';

    const s = r.summary;
    const summary = '<div class="grid grid-cols-3 gap-3"><div class="card-base p-4"><span class="text-xs text-slate-400">' + (filtered ? '符合條件' : '全部') + '收入</span><p class="text-lg font-bold text-emerald-600 tabular mt-1">' + money(s.income) + '</p></div>' +
        '<div class="card-base p-4"><span class="text-xs text-slate-400">支出</span><p class="text-lg font-bold text-red-500 tabular mt-1">' + money(s.expense) + '</p></div>' +
        '<div class="card-base p-4"><span class="text-xs text-slate-400">淨額（' + s.count + ' 筆）</span><p class="text-lg font-bold tabular mt-1 ' + (s.net < 0 ? 'text-red-500' : 'text-slate-800') + '">' + signedMoney(s.net) + '</p></div></div>';

    let table;
    if (!r.items.length) {
        table = emptyHtml('fa-receipt', filtered ? '沒有符合條件的紀錄' : '還沒有任何收支紀錄', filtered ? '試著放寬日期範圍或清除篩選條件。' : '點擊右上方「新增紀錄」開始記帳，或用上面的常用項目一鍵記錄。',
            filtered ? '<button onclick="txResetFilters()" class="' + CLS.btnGhost + '">清除篩選</button>' : '<button onclick="openTransactionModal()" class="' + CLS.btnPrimary + '">新增第一筆</button><button onclick="loadDemoData()" class="' + CLS.btnGhost + '">載入示範資料</button>');
    } else {
        table = '<div class="overflow-x-auto"><table class="w-full text-sm min-w-[640px]"><thead><tr class="text-xs text-slate-400 border-b border-slate-100 text-left"><th class="py-2.5 px-3 font-semibold">日期</th><th class="py-2.5 px-3 font-semibold">項目</th><th class="py-2.5 px-3 font-semibold">類別</th><th class="py-2.5 px-3 font-semibold text-right">金額</th><th class="py-2.5 px-3 font-semibold text-right">操作</th></tr></thead><tbody>' +
            r.items.map(function (t) {
                const inc = t.type === 'income';
                return '<tr class="border-b border-slate-50 hover:bg-slate-50/70"><td class="py-3 px-3 whitespace-nowrap text-slate-500 tabular">' + esc(t.date) + '</td>' +
                    '<td class="py-3 px-3 max-w-[260px]"><div class="font-semibold text-slate-800 truncate">' + esc(t.title) + (t.demo ? ' ' + demoBadge() : '') + (t.billId ? ' <span class="text-[10px] font-bold text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded">帳單</span>' : '') + '</div>' + (t.note ? '<div class="text-xs text-slate-400 truncate">' + esc(t.note) + '</div>' : '') + '</td>' +
                    '<td class="py-3 px-3 whitespace-nowrap"><span class="text-xs font-semibold px-2 py-1 rounded-lg ' + (inc ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600') + '"><i class="fa-solid ' + (inc ? 'fa-arrow-down' : catIcon(t.category)) + ' mr-1"></i>' + esc(t.category) + '</span></td>' +
                    '<td class="py-3 px-3 text-right font-bold tabular whitespace-nowrap ' + (inc ? 'text-emerald-600' : 'text-slate-800') + '">' + (inc ? '+' : '-') + money(t.amount) + '</td>' +
                    '<td class="py-3 px-3 text-right whitespace-nowrap"><button class="' + CLS.iconBtn + '" title="編輯" onclick="txEdit(\'' + t.id + '\')"><i class="fa-solid fa-pen"></i></button><button class="' + CLS.iconBtnDanger + '" title="刪除" onclick="txDelete(\'' + t.id + '\')"><i class="fa-solid fa-trash"></i></button></td></tr>';
            }).join('') + '</tbody></table></div>' +
            (r.truncated ? '<p class="text-xs text-amber-600 mt-3 px-3">符合的紀錄共 ' + r.total + ' 筆，畫面僅顯示最新 1000 筆；請縮小日期範圍查看其餘資料。</p>' : '');
    }

    main.innerHTML = '<div class="fade-in space-y-5">' + demoBanner() + quick + filterBar + summary + '<div class="card-base p-3 sm:p-4">' + table + '</div></div>';
    ['txQ'].forEach(function (id) {
        document.getElementById(id).addEventListener('keydown', function (e) { if (e.key === 'Enter') txApplyFilters(); });
    });
};

function txApplyFilters() {
    const from = document.getElementById('txFrom').value, to = document.getElementById('txTo').value;
    if (from && to && from > to) { showToast('起始日期不可晚於結束日期', 'warning'); return; }
    TX.filters = { q: document.getElementById('txQ').value.trim(), from: from, to: to, type: document.getElementById('txType').value, category: document.getElementById('txCat').value };
    refreshPage();
}
function txResetFilters() { TX.filters = { q: '', from: '', to: '', type: 'all', category: 'all' }; refreshPage(); }

async function quickAdd(btn, i) {
    const it = TX.frequent[i];
    if (!it) return;
    await withBusy(btn, async function () {
        // 每次點擊產生新的 requestId；後端以 requestId 防止同一次點擊重送造成重複記帳
        const r = await runAction(function () { return api('POST', '/api/transactions', { requestId: uid(), type: it.type, date: App.today, category: it.category, title: it.title, amount: it.amount, note: '' }); }, '已記錄：' + it.title + ' ' + money(it.amount));
        if (r) { if (r.warning) showToast(r.warning, 'warning'); await afterDataChange(); }
    });
}

function txEdit(id) {
    const t = TX.items.find(function (x) { return x.id === id; });
    if (t) openTransactionModal(t);
}
async function txDelete(id) {
    const t = TX.items.find(function (x) { return x.id === id; });
    if (!t) return;
    const ok = await confirmDialog({
        title: '刪除這筆紀錄？',
        message: '「' + t.title + '」' + money(t.amount) + '（' + t.date + '）將被永久刪除。' + (t.billId ? '這筆是帳單付款紀錄，刪除後該帳單會回到「未支付」狀態。' : ''),
        confirmLabel: '刪除', danger: true
    });
    if (!ok) return;
    const r = await runAction(function () { return api('DELETE', '/api/transactions/' + id); }, '已刪除紀錄');
    if (r) await afterDataChange();
}

async function txExport() {
    try {
        const res = await fetch('/api/transactions/export' + qs(txQuery()), { credentials: 'same-origin' });
        if (!res.ok) {
            let msg = '匯出失敗';
            try { msg = (await res.json()).error.message; } catch (e) { /* ignore */ }
            throw new Error(msg);
        }
        const blob = await res.blob();
        // 加上 BOM 讓 Excel 以 UTF-8 開啟中文
        const out = new Blob(['\uFEFF', blob], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(out);
        a.download = 'smartlife-transactions-' + App.today + '.csv';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
        showToast('已匯出目前篩選結果（' + TX.items.length + ' 筆）');
    } catch (e) { showToast(e.message || '匯出失敗', 'error'); }
}

async function txImport(input) {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { showToast('檔案超過 2MB，請分批匯入', 'warning'); return; }
    let text;
    try { text = await file.text(); } catch (e) { showToast('無法讀取檔案', 'error'); return; }
    text = text.replace(/^\uFEFF/, '');
    try {
        const r = await api('POST', '/api/transactions/import', { csv: text });
        showToast('匯入完成：新增 ' + r.imported + ' 筆' + (r.skipped ? '，略過 ' + r.skipped + ' 筆重複' : ''), r.imported ? 'success' : 'info');
        await afterDataChange();
    } catch (e) {
        const errs = e.details && e.details.errors;
        if (errs && errs.length) {
            openModalHtml('<div class="flex items-start gap-3"><div class="w-10 h-10 rounded-xl bg-red-50 text-red-500 flex items-center justify-center shrink-0"><i class="fa-solid fa-file-circle-exclamation"></i></div><div><h3 class="text-base font-bold text-slate-800">CSV 匯入失敗</h3><p class="text-sm text-slate-500 mt-1">' + esc(e.message) + '</p></div></div>' +
                '<div class="mt-4 max-h-64 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100 text-xs">' + errs.map(function (x) { return '<div class="px-3 py-2"><span class="font-bold text-red-600">第 ' + x.line + ' 列</span>　' + esc(x.message) + '</div>'; }).join('') + '</div>' +
                (e.details.totalErrors > errs.length ? '<p class="text-xs text-slate-400 mt-2">僅顯示前 ' + errs.length + ' 筆，共 ' + e.details.totalErrors + ' 筆問題。</p>' : '') +
                '<div class="pt-4 flex justify-end"><button type="button" onclick="modalStack[modalStack.length-1].close()" class="' + CLS.btnPrimary + '">知道了</button></div>');
        } else showToast(e.message, 'error');
    }
}
