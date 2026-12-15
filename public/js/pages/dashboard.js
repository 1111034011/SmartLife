'use strict';
// 01. 儀表板：所有數字都來自後端依實際儲存資料計算的結果

function budgetBar(b) {
    const w = b.pct === null ? 0 : Math.min(100, b.pct);
    const color = b.status === 'over' ? 'bg-red-500' : b.status === 'warning' ? 'bg-amber-500' : 'bg-emerald-500';
    return '<div class="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden"><div class="h-full ' + color + ' rounded-full transition-all duration-500" style="width:' + w + '%"></div></div>';
}
function budgetBadge(b) {
    if (b.status === 'over') return '<span class="text-xs font-semibold text-red-600 bg-red-50 px-2 py-0.5 rounded-full">已超支 ' + money(Math.abs(b.remaining)) + '</span>';
    if (b.status === 'warning') return '<span class="text-xs font-semibold text-amber-600 bg-amber-50 px-2 py-0.5 rounded-full">接近上限 ' + b.pct + '%</span>';
    return '<span class="text-xs font-semibold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full">正常 ' + (b.pct === null ? '—' : b.pct + '%') + '</span>';
}
function billStatusBadge(b) {
    const m = { overdue: ['bg-red-50 text-red-600', '已逾期'], due_soon: ['bg-amber-50 text-amber-600', '即將到期'], upcoming: ['bg-slate-100 text-slate-500', '待支付'], paid: ['bg-emerald-50 text-emerald-600', '已支付'] }[b.status];
    return '<span class="text-[11px] font-semibold px-2 py-0.5 rounded-full ' + m[0] + '">' + m[1] + '</span>';
}
function dueText(b) {
    if (b.status === 'paid') return '本期已支付';
    if (b.daysUntilDue < 0) return '逾期 ' + (-b.daysUntilDue) + ' 天';
    if (b.daysUntilDue === 0) return '今天到期';
    return b.daysUntilDue + ' 天後到期';
}

PAGES.dashboard = async function (main, token) {
    const d = await api('GET', '/api/dashboard');
    if (isStale(token)) return;
    const s = d.summary;
    const monthNum = Number(s.month.slice(5));
    const emptyBanner = d.isEmpty ? '<div class="card-base p-5 bg-gradient-to-r from-blue-50 to-emerald-50 border-blue-100"><div class="flex flex-wrap items-center justify-between gap-3"><div><h3 class="font-bold text-slate-800">歡迎使用 SmartLife！</h3><p class="text-sm text-slate-500 mt-1">目前還沒有任何資料。你可以先記一筆收支，或載入「示範資料」快速看看每個頁面如何運作。</p></div><div class="flex gap-2"><button onclick="openTransactionModal()" class="' + CLS.btnPrimary + '"><i class="fa-solid fa-plus"></i>記第一筆帳</button><button onclick="loadDemoData()" class="' + CLS.btnGhost + ' bg-white"><i class="fa-solid fa-flask"></i>載入示範資料</button></div></div></div>' : '';
    const bud = s.budget;
    const budgetCard = bud.configured
        ? '<div class="flex items-center justify-between mb-2"><h3 class="font-bold text-slate-800 text-base">本月預算執行</h3><span class="text-xs font-semibold px-2.5 py-1 rounded-full ' + (bud.usedPct >= 100 ? 'bg-red-50 text-red-600' : bud.usedPct >= 85 ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-emerald-600') + '">已用 ' + pct(bud.usedPct) + '</span></div>' +
          '<p class="text-xs text-slate-400">可花費預算 ' + money(bud.spendable) + '（總預算 ' + money(bud.monthlyBudget) + ' − 儲蓄預留 ' + money(s.savings.reserve) + '）</p>' +
          '<div class="mt-3"><div class="w-full h-3 bg-slate-100 rounded-full overflow-hidden"><div class="h-full ' + (bud.usedPct >= 100 ? 'bg-red-500' : bud.usedPct >= 85 ? 'bg-amber-500' : 'bg-blue-600') + ' rounded-full" style="width:' + Math.min(100, bud.usedPct || 0) + '%"></div></div></div>' +
          '<div class="mt-3 space-y-1.5 text-xs"><div class="flex justify-between"><span class="text-slate-500">本月已支出</span><span class="font-semibold text-slate-700">' + money(s.expense) + '</span></div>' +
          '<div class="flex justify-between"><span class="text-slate-500">未支付帳單預留</span><span class="font-semibold text-slate-700">' + money(s.unpaidBills.total) + '</span></div>' +
          '<div class="flex justify-between pt-1.5 border-t border-slate-100"><span class="text-slate-500">預算剩餘</span><span class="font-bold ' + (bud.remaining < 0 ? 'text-red-500' : 'text-emerald-600') + '">' + money(bud.remaining) + '</span></div></div>'
        : '<h3 class="font-bold text-slate-800 text-base mb-2">本月預算執行</h3>' + emptyHtml('fa-bullseye', '尚未設定每月總預算', '設定後就能追蹤預算使用比例與剩餘金額。', '<button onclick="openSettingsModal()" class="' + CLS.btnPrimary + '">設定預算</button>');

    const catBudgets = d.categoryBudgets.length
        ? '<div class="space-y-3">' + d.categoryBudgets.map(function (b) {
            return '<div><div class="flex items-center justify-between text-xs mb-1.5"><span class="font-semibold text-slate-700"><i class="fa-solid ' + catIcon(b.category) + ' text-blue-500 w-4"></i> ' + esc(b.category) + '</span>' + budgetBadge(b) + '</div>' + budgetBar(b) +
                '<div class="flex justify-between text-[11px] text-slate-400 mt-1"><span>已用 ' + money(b.spent) + '</span><span>上限 ' + money(b.limit) + '（剩 ' + money(Math.max(0, b.remaining)) + '）</span></div></div>';
        }).join('') + '</div>'
        : emptyHtml('fa-list-check', '還沒有分類預算', '到「預算與帳單」為餐費、交通等類別設定上限。', '<button onclick="navigateTo(\'budgets\')" class="' + CLS.btnGhost + '">前往設定</button>');

    const bills = d.upcomingBills.items.length
        ? '<div class="space-y-2.5">' + d.upcomingBills.items.map(function (b) {
            return '<div class="flex items-center justify-between gap-2 p-3 rounded-xl bg-slate-50/80 border border-slate-100"><div class="flex items-center gap-3 min-w-0"><div class="w-9 h-9 rounded-lg ' + (b.status === 'overdue' ? 'bg-red-50 text-red-500' : 'bg-amber-50 text-amber-600') + ' flex items-center justify-center text-[11px] font-bold shrink-0">' + shortDate(b.dueDate) + '</div><div class="min-w-0"><p class="text-sm font-semibold text-slate-800 truncate">' + esc(b.name) + '</p><p class="text-xs text-slate-400">' + (b.kind === 'subscription' ? '訂閱・' : '帳單・') + b.cycleLabel + '・' + dueText(b) + '</p></div></div>' +
                '<div class="flex items-center gap-2 shrink-0"><span class="text-sm font-bold text-slate-800">' + money(b.amount) + '</span><button onclick="dashPayBill(this,\'' + b.id + '\')" class="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-emerald-50 hover:text-emerald-600 hover:border-emerald-200 text-xs font-semibold text-slate-600 transition-colors">標記已支付</button></div></div>';
        }).join('') + '</div>'
        : emptyHtml('fa-circle-check', '31 天內沒有未支付的帳單', '新增固定帳單或訂閱後，會在這裡提醒到期日。');

    const st = d.stocks;
    const stockCard = st.holdings.length
        ? '<div class="grid grid-cols-2 gap-3 text-sm"><div><span class="text-xs text-slate-400 block">投入成本</span><strong>' + money(st.totals.costBasis) + '</strong></div><div><span class="text-xs text-slate-400 block">目前市值</span><strong class="text-blue-600">' + (st.totals.holdingCount - st.totals.unpricedCount > 0 ? money(st.totals.marketValue) : '—') + '</strong></div>' +
          '<div class="col-span-2"><span class="text-xs text-slate-400 block">未實現損益</span>' + (st.totals.pnlPct === null ? '<strong class="text-slate-400">尚無價格</strong>' : '<strong class="' + (st.totals.unrealizedPnl >= 0 ? 'text-red-500' : 'text-emerald-600') + '">' + signedMoney(st.totals.unrealizedPnl) + '（' + pct(st.totals.pnlPct, true) + '）</strong>') + '</div></div>' +
          '<div class="mt-3 text-[11px] text-slate-400 flex flex-wrap items-center gap-1.5">' + (st.priceInfo.usesDemo ? demoBadge('示範價格') : '') + (st.priceInfo.usesFugle ? '<span class="px-2 py-0.5 rounded-md bg-blue-50 text-blue-600 font-semibold">Fugle 行情・非即時畫面，詳見股票頁</span>' : '') + (st.priceInfo.usesManual ? '<span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 font-semibold">含手動價格</span>' : '') + '<span>價格更新：' + esc(fmtDateTime(st.priceInfo.latestUpdatedAt)) + '</span></div>'
        : emptyHtml('fa-chart-line', '尚無股票持有紀錄', '', '<button onclick="navigateTo(\'stocks\')" class="' + CLS.btnGhost + '">新增交易</button>');

    const favs = d.favorites.length
        ? '<div class="space-y-2">' + d.favorites.map(function (f) {
            return '<div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-100"><div class="min-w-0"><p class="text-sm font-semibold text-slate-800 truncate">' + esc(f.title) + '</p><p class="text-[11px] text-slate-400 truncate">' + esc(f.platform) + (f.isDemo ? ' ' : '') + '</p></div><div class="text-right shrink-0"><span class="text-sm font-bold text-emerald-600">' + money(f.total) + '</span>' + (f.isDemo ? '<div>' + demoBadge() + '</div>' : '') + '</div></div>';
        }).join('') + '</div>'
        : emptyHtml('fa-heart', '還沒有收藏的比價項目', '', '<button onclick="navigateTo(\'shopping\')" class="' + CLS.btnGhost + '">去比價</button>');

    const sv = d.savings;
    const savCard = sv.goals.length
        ? sv.goals.map(function (g) { return '<div class="mb-2.5 last:mb-0"><div class="flex justify-between text-xs mb-1"><span class="font-semibold text-slate-700 truncate pr-2">' + esc(g.name) + '</span><span class="text-slate-400 shrink-0">' + g.progress.pct + '%</span></div><div class="h-2 bg-slate-100 rounded-full overflow-hidden"><div class="h-full bg-gradient-to-r from-blue-600 to-emerald-500 rounded-full" style="width:' + g.progress.pct + '%"></div></div></div>'; }).join('')
        : '<p class="text-xs text-slate-400">尚未建立儲蓄目標。</p>';

    main.innerHTML =
        '<div class="fade-in space-y-6">' + demoBanner() + emptyBanner +
        '<div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-5">' +
        kpiCard('本月收入', money(s.income), 'fa-arrow-down-long', 'emerald', monthNum + ' 月累計收入') +
        kpiCard('本月支出', money(s.expense), 'fa-arrow-up-long', 'red', '含已支付帳單；固定支出 ' + money(s.fixedExpense)) +
        '<div class="card-base p-5 bg-gradient-to-br from-blue-600 to-blue-700 text-white border-none"><div class="flex items-center justify-between"><span class="text-xs font-medium text-blue-100">本月可用餘額</span><span class="text-[11px] bg-white/20 px-2 py-0.5 rounded-full">剩 ' + s.daysRemaining + ' 天</span></div>' +
        '<div class="mt-3"><span class="text-2xl font-bold tracking-tight tabular">' + money(s.availableBalance) + '</span></div>' +
        '<p class="text-[11px] text-blue-100 mt-2 leading-relaxed">= 收入 − 支出 − 未支付帳單 ' + money(s.unpaidBills.total) + ' − 待存儲蓄 ' + money(s.savings.reserveRemaining) + '</p>' +
        '<div class="mt-2 pt-2 border-t border-white/15 flex items-center justify-between text-xs text-blue-100"><span>月底預估</span><strong class="text-white text-sm">' + money(d.forecast.projectedEndBalance) + '</strong></div></div>' +
        '<div class="card-base p-5"><div class="flex items-center justify-between"><span class="text-xs font-semibold text-slate-400">儲蓄進度</span><div class="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center"><i class="fa-solid fa-piggy-bank"></i></div></div>' +
        (s.savings.reserve > 0
            ? '<div class="mt-3"><span class="text-2xl font-bold text-slate-800 tabular">' + money(s.savings.savedThisMonth) + '</span><span class="text-xs text-slate-400"> / ' + money(s.savings.reserve) + '</span></div><div class="mt-2 h-2 bg-slate-100 rounded-full overflow-hidden"><div class="h-full bg-emerald-500 rounded-full" style="width:' + s.savings.progressPct + '%"></div></div><p class="text-xs text-slate-400 mt-2">本月預留進度 ' + s.savings.progressPct + '%・所有目標 ' + sv.totals.pct + '%</p>'
            : '<div class="mt-3"><span class="text-2xl font-bold text-slate-800 tabular">' + sv.totals.pct + '%</span></div><p class="text-xs text-slate-400 mt-2">所有儲蓄目標完成度（' + money(sv.totals.current) + ' / ' + money(sv.totals.target) + '）。可在設定中加入每月儲蓄預留。</p>') + '</div></div>' +

        '<div class="grid grid-cols-1 lg:grid-cols-3 gap-6">' +
        '<div class="card-base p-6 lg:col-span-2"><div class="flex flex-wrap items-center justify-between gap-2 mb-4"><div><h3 class="font-bold text-slate-800 text-base">近 6 個月收入與支出趨勢</h3><p class="text-xs text-slate-400">' + d.trend[0].month + ' ～ ' + d.trend[5].month + '（本月為累計至今）</p></div><button onclick="navigateTo(\'analytics\')" class="text-xs font-semibold text-blue-600 hover:underline">查看深度分析 →</button></div><div class="h-64 w-full"><canvas id="dashTrendChart"></canvas></div></div>' +
        '<div class="card-base p-6"><h3 class="font-bold text-slate-800 text-base mb-1">本月支出類別比例</h3><p class="text-xs text-slate-400 mb-3">共 ' + money(s.expense) + '</p>' +
        (d.categoryBreakdown.length ? '<div class="h-48 relative"><canvas id="dashCatChart"></canvas></div>' : emptyHtml('fa-chart-pie', '本月還沒有支出紀錄', '')) + '</div></div>' +

        '<div class="grid grid-cols-1 lg:grid-cols-12 gap-6">' +
        '<div class="card-base p-6 lg:col-span-4">' + budgetCard + '</div>' +
        '<div class="card-base p-6 lg:col-span-4"><div class="flex items-center justify-between mb-4"><h3 class="font-bold text-slate-800 text-base">分類預算使用進度</h3><button onclick="navigateTo(\'budgets\')" class="text-xs text-blue-600 font-semibold hover:underline">管理</button></div>' + catBudgets + '</div>' +
        '<div class="card-base p-6 lg:col-span-4"><div class="flex items-center justify-between mb-4"><div class="flex items-center gap-2"><h3 class="font-bold text-slate-800 text-base">未繳帳單與即將扣款</h3>' + (d.upcomingBills.count ? '<span class="text-xs font-bold bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full">' + d.upcomingBills.count + ' 筆</span>' : '') + '</div><button onclick="navigateTo(\'budgets\')" class="text-xs text-blue-600 font-semibold hover:underline">管理全部</button></div>' + bills + '</div></div>' +

        '<div class="grid grid-cols-1 lg:grid-cols-12 gap-6">' +
        '<div class="card-base p-6 lg:col-span-4"><div class="flex items-center justify-between mb-3"><h3 class="font-bold text-slate-800 text-base">股票資產摘要</h3><button onclick="navigateTo(\'stocks\')" class="text-xs text-blue-600 font-semibold hover:underline">明細</button></div>' + stockCard + '</div>' +
        '<div class="card-base p-6 lg:col-span-4"><div class="flex items-center justify-between mb-3"><h3 class="font-bold text-slate-800 text-base">近期收藏的比價項目</h3><button onclick="navigateTo(\'shopping\')" class="text-xs text-blue-600 font-semibold hover:underline">前往比價</button></div>' + favs + '</div>' +
        '<div class="lg:col-span-4 space-y-6">' +
        '<div class="card-base p-5 bg-gradient-to-r from-emerald-50/80 via-blue-50/60 to-white border-blue-100"><div class="flex items-start gap-3.5"><div class="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-sm"><i class="fa-solid fa-robot"></i></div><div class="flex-1 min-w-0"><h4 class="text-sm font-bold text-slate-800">AI 財務助理</h4><p class="text-xs text-slate-500 mt-1 leading-relaxed">用自然語言問預算、帳單、月底餘額或幫你找便宜的商品與餐點。數字都由後端工具計算。</p>' +
        '<div class="mt-3 flex flex-wrap gap-1.5"><button onclick="toggleFloatingAI(true);sendChat(\'這個月還剩多少錢？\')" class="px-2.5 py-1 rounded-full bg-white border border-slate-200 hover:border-blue-300 text-[11px] font-medium text-slate-600">這個月還剩多少錢？</button><button onclick="toggleFloatingAI(true);sendChat(\'這個月還有哪些帳單沒繳？\')" class="px-2.5 py-1 rounded-full bg-white border border-slate-200 hover:border-blue-300 text-[11px] font-medium text-slate-600">還有哪些帳單沒繳？</button></div>' +
        '<button onclick="navigateTo(\'ai\')" class="mt-3 text-xs font-semibold text-blue-600 hover:underline">開啟完整 AI 對話 →</button></div></div></div>' +
        '<div class="card-base p-5"><h3 class="font-bold text-slate-800 text-sm mb-3">儲蓄目標進度</h3>' + savCard + '</div></div></div></div>';

    makeChart('dashTrend', 'dashTrendChart', {
        type: 'bar',
        data: {
            labels: d.trend.map(function (t) { return Number(t.month.slice(5)) + '月' + (t.partial ? '(累計)' : ''); }),
            datasets: [
                { label: '收入', data: d.trend.map(function (t) { return t.income; }), backgroundColor: '#10B981', borderRadius: 6, barPercentage: 0.45 },
                { label: '支出', data: d.trend.map(function (t) { return t.expense; }), backgroundColor: '#2563EB', borderRadius: 6, barPercentage: 0.45 }
            ]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { position: 'top', align: 'end', labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { callbacks: { label: function (c) { return c.dataset.label + '：' + money(c.parsed.y); } } } },
            scales: { y: { beginAtZero: true, grid: { color: '#F1F5F9' }, border: { display: false } }, x: { grid: { display: false }, border: { display: false } } }
        }
    });
    if (d.categoryBreakdown.length) {
        makeChart('dashCat', 'dashCatChart', {
            type: 'doughnut',
            data: { labels: d.categoryBreakdown.map(function (c) { return c.category; }), datasets: [{ data: d.categoryBreakdown.map(function (c) { return c.amount; }), backgroundColor: CHART_COLORS, borderWidth: 2, borderColor: '#fff' }] },
            options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { position: 'right', labels: { usePointStyle: true, boxWidth: 8, font: { size: 11 } } }, tooltip: { callbacks: { label: function (c) { return c.label + '：' + money(c.parsed); } } } } }
        });
    }
};

function kpiCard(label, value, icon, color, sub) {
    return '<div class="card-base p-5"><div class="flex items-center justify-between"><span class="text-xs font-semibold text-slate-400">' + esc(label) + '</span><div class="w-9 h-9 rounded-xl bg-' + color + '-50 text-' + (color === 'red' ? 'red-500' : color + '-600') + ' flex items-center justify-center"><i class="fa-solid ' + icon + '"></i></div></div>' +
        '<div class="mt-3"><span class="text-2xl font-bold text-slate-800 tabular">' + value + '</span></div><p class="text-xs text-slate-400 mt-2">' + esc(sub) + '</p></div>';
}

async function dashPayBill(btn, id) {
    await withBusy(btn, async function () {
        const r = await runAction(function () { return api('POST', '/api/bills/' + id + '/pay', {}); }, '已標記為已支付並自動記一筆支出');
        if (r) await afterDataChange();
    });
}
