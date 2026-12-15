'use strict';
// 04. 財務分析與月底預估

const AN = { period: 'month' };

function changeBadge(p, invert) {
    // 支出增加為壞事（invert=true 時紅色表示上升）
    if (p === null || p === undefined) return '<span class="text-[11px] font-semibold text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full">上期為 0，無法比較</span>';
    if (p === 0) return '<span class="text-[11px] font-semibold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">與上期持平</span>';
    const up = p > 0;
    const bad = invert ? up : !up;
    return '<span class="text-[11px] font-semibold px-2 py-0.5 rounded-full ' + (bad ? 'text-red-600 bg-red-50' : 'text-emerald-600 bg-emerald-50') + '"><i class="fa-solid ' + (up ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down') + ' mr-1"></i>' + pct(p, true) + '</span>';
}

PAGES.analytics = async function (main, token) {
    const d = await api('GET', '/api/analytics' + qs({ period: AN.period }));
    if (isStale(token)) return;
    const c = d.compare, cur = c.current, prev = c.previous, f = d.forecast;
    const isWeek = d.period === 'week';
    const curName = isWeek ? '本週' : '本月', prevName = isWeek ? '上週' : '上月';

    const toggle = '<div class="inline-grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl">' + [['week', '週比較'], ['month', '月比較']].map(function (p) {
        return '<button onclick="anSetPeriod(\'' + p[0] + '\')" class="px-5 py-1.5 rounded-lg text-sm font-semibold transition-all ' + (AN.period === p[0] ? 'bg-white shadow-sm text-blue-600' : 'text-slate-500') + '">' + p[1] + '</button>';
    }).join('') + '</div>';

    const kpis = '<div class="grid grid-cols-2 xl:grid-cols-4 gap-4">' +
        '<div class="card-base p-4"><span class="text-xs font-semibold text-slate-400">' + curName + '支出</span><p class="text-xl font-bold text-slate-800 tabular mt-1.5">' + money(cur.expense) + '</p><div class="mt-2">' + changeBadge(c.change.expensePct, true) + '</div><p class="text-[11px] text-slate-400 mt-1.5">' + prevName + '同期 ' + money(prev.expense) + '（' + prev.from.slice(5) + '～' + prev.to.slice(5) + '）</p></div>' +
        '<div class="card-base p-4"><span class="text-xs font-semibold text-slate-400">' + curName + '收入</span><p class="text-xl font-bold text-slate-800 tabular mt-1.5">' + money(cur.income) + '</p><div class="mt-2">' + changeBadge(c.change.incomePct, false) + '</div><p class="text-[11px] text-slate-400 mt-1.5">' + prevName + '同期 ' + money(prev.income) + '</p></div>' +
        '<div class="card-base p-4"><span class="text-xs font-semibold text-slate-400">日均支出</span><p class="text-xl font-bold text-slate-800 tabular mt-1.5">' + money(cur.avgDailyExpense) + '</p><p class="text-[11px] text-slate-400 mt-3">' + curName + '已過 ' + cur.days + ' 天（' + cur.from.slice(5) + '～' + cur.to.slice(5) + '）</p><p class="text-[11px] text-slate-400 mt-1">' + prevName + '同期日均 ' + money(prev.avgDailyExpense) + '</p></div>' +
        '<div class="card-base p-4"><span class="text-xs font-semibold text-slate-400">' + curName + '淨額</span><p class="text-xl font-bold tabular mt-1.5 ' + (cur.net < 0 ? 'text-red-500' : 'text-emerald-600') + '">' + signedMoney(cur.net) + '</p><p class="text-[11px] text-slate-400 mt-3">' + prevName + '完整期間：支出 ' + money(c.previousFull.expense) + '</p><p class="text-[11px] text-slate-400 mt-1">（' + c.previousFull.from + ' ～ ' + c.previousFull.to + '）</p></div></div>';

    const catTable = c.categoryChanges.length
        ? '<div class="overflow-x-auto"><table class="w-full text-sm min-w-[460px]"><thead><tr class="text-xs text-slate-400 border-b border-slate-100 text-left"><th class="py-2 px-2 font-semibold">類別</th><th class="py-2 px-2 font-semibold text-right">' + curName + '</th><th class="py-2 px-2 font-semibold text-right">' + prevName + '同期</th><th class="py-2 px-2 font-semibold text-right">差額</th><th class="py-2 px-2 font-semibold text-right">變動</th></tr></thead><tbody>' +
            c.categoryChanges.map(function (x) {
                return '<tr class="border-b border-slate-50"><td class="py-2.5 px-2 font-semibold text-slate-700"><i class="fa-solid ' + catIcon(x.category) + ' text-blue-500 w-4"></i> ' + esc(x.category) + '</td><td class="py-2.5 px-2 text-right tabular">' + money(x.current) + '</td><td class="py-2.5 px-2 text-right tabular text-slate-500">' + money(x.previous) + '</td><td class="py-2.5 px-2 text-right tabular ' + (x.diff > 0 ? 'text-red-500' : x.diff < 0 ? 'text-emerald-600' : 'text-slate-400') + '">' + signedMoney(x.diff) + '</td><td class="py-2.5 px-2 text-right">' + (x.pct === null ? '<span class="text-[11px] text-slate-400">新增</span>' : '<span class="text-xs font-semibold ' + (x.pct > 0 ? 'text-red-500' : x.pct < 0 ? 'text-emerald-600' : 'text-slate-400') + '">' + pct(x.pct, true) + '</span>') + '</td></tr>';
            }).join('') + '</tbody></table></div>'
        : emptyHtml('fa-chart-column', curName + '與' + prevName + '同期都沒有支出紀錄', '記幾筆支出後，這裡會顯示各類別的比較。');

    const confLabel = { none: ['bg-slate-100 text-slate-500', '資料不足'], low: ['bg-amber-50 text-amber-600', '準確度有限'], ok: ['bg-emerald-50 text-emerald-600', '資料充足'] }[f.confidence];
    const forecastCard = '<div class="card-base p-6"><div class="flex flex-wrap items-center justify-between gap-2 mb-1"><h3 class="font-bold text-slate-800 text-base">月底可用餘額預估</h3><span class="text-xs font-semibold px-2.5 py-1 rounded-full ' + confLabel[0] + '">' + confLabel[1] + '</span></div>' +
        '<p class="text-xs text-slate-400">本月已過 ' + f.daysElapsed + ' 天，剩 ' + f.daysRemaining + ' 天</p>' +
        '<div class="grid grid-cols-1 lg:grid-cols-5 gap-6 mt-4"><div class="lg:col-span-2"><div class="p-4 rounded-2xl ' + (f.projectedEndBalance < 0 ? 'bg-red-50 border border-red-100' : 'bg-gradient-to-br from-blue-600 to-blue-700 text-white') + '"><span class="text-xs ' + (f.projectedEndBalance < 0 ? 'text-red-500' : 'text-blue-100') + '">預估月底可用餘額</span><p class="text-3xl font-bold tabular mt-1 ' + (f.projectedEndBalance < 0 ? 'text-red-600' : '') + '">' + money(f.projectedEndBalance) + '</p>' +
        (f.projectedEndBalance < 0 ? '<p class="text-xs text-red-500 mt-2">以目前的花費速度，月底會透支。建議降低日常開銷或調整預算。</p>' : '<p class="text-xs text-blue-100 mt-2">預估本月總支出 ' + money(f.projectedMonthExpense) + '（含未繳帳單）</p>') + '</div>' +
        '<div class="mt-4 space-y-2 text-sm">' + f.basis.map(function (b) {
            return '<div class="flex items-start justify-between gap-3 py-1.5 border-b border-slate-50 last:border-0"><span class="text-xs text-slate-500 leading-relaxed">' + esc(b.label) + '</span><span class="font-semibold tabular whitespace-nowrap ' + (b.sign === '+' ? 'text-emerald-600' : b.sign === '-' ? 'text-slate-700' : 'text-blue-600') + '">' + (b.sign || '') + money(b.value) + '</span></div>';
        }).join('') + '<div class="flex items-center justify-between pt-2 text-sm font-bold"><span>預估月底可用餘額</span><span class="tabular">' + money(f.projectedEndBalance) + '</span></div></div></div>' +
        '<div class="lg:col-span-3"><p class="text-xs font-semibold text-slate-500 mb-2">本月累計支出：實際與預估（含未繳帳單於到期日入帳）</p><div class="h-64"><canvas id="anForecastChart"></canvas></div></div></div>' +
        '<ul class="mt-4 text-[11px] text-slate-400 space-y-1 list-disc pl-5">' + f.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul></div>';

    main.innerHTML = '<div class="fade-in space-y-6">' + demoBanner() +
        '<div class="flex flex-wrap items-center justify-between gap-3">' + toggle + '<p class="text-xs text-slate-400">' + (isWeek ? '一週從星期一開始；與上週相同天數的區間比較' : '與上月相同天數的區間比較；下方另列上月完整數字') + '</p></div>' + kpis +
        '<div class="grid grid-cols-1 lg:grid-cols-2 gap-6"><div class="card-base p-6"><h3 class="font-bold text-slate-800 text-base mb-1">類別支出比較</h3><p class="text-xs text-slate-400 mb-4">' + curName + ' vs ' + prevName + '同期</p>' + (c.categoryChanges.length ? '<div class="h-64"><canvas id="anCatChart"></canvas></div>' : emptyHtml('fa-chart-simple', '沒有可比較的支出', '')) + '</div>' +
        '<div class="card-base p-6"><h3 class="font-bold text-slate-800 text-base mb-4">類別變動明細</h3>' + catTable + '</div></div>' +
        '<div class="card-base p-6"><h3 class="font-bold text-slate-800 text-base mb-1">近 6 個月收支趨勢</h3><p class="text-xs text-slate-400 mb-4">當月為累計至今的數字</p><div class="h-64"><canvas id="anTrendChart"></canvas></div></div>' + forecastCard + '</div>';

    if (c.categoryChanges.length) {
        makeChart('anCat', 'anCatChart', {
            type: 'bar',
            data: { labels: c.categoryChanges.map(function (x) { return x.category; }), datasets: [{ label: curName, data: c.categoryChanges.map(function (x) { return x.current; }), backgroundColor: '#2563EB', borderRadius: 6 }, { label: prevName + '同期', data: c.categoryChanges.map(function (x) { return x.previous; }), backgroundColor: '#CBD5E1', borderRadius: 6 }] },
            options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'top', align: 'end', labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { callbacks: { label: function (x) { return x.dataset.label + '：' + money(x.parsed.y); } } } }, scales: { y: { beginAtZero: true, grid: { color: '#F1F5F9' }, border: { display: false } }, x: { grid: { display: false } } } }
        });
    }
    makeChart('anTrend', 'anTrendChart', {
        type: 'line',
        data: { labels: d.trend.map(function (t) { return t.month.slice(2) + (t.partial ? '(累計)' : ''); }), datasets: [{ label: '收入', data: d.trend.map(function (t) { return t.income; }), borderColor: '#10B981', backgroundColor: 'rgba(16,185,129,.1)', fill: true, tension: 0.3 }, { label: '支出', data: d.trend.map(function (t) { return t.expense; }), borderColor: '#2563EB', backgroundColor: 'rgba(37,99,235,.1)', fill: true, tension: 0.3 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'top', align: 'end', labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { callbacks: { label: function (x) { return x.dataset.label + '：' + money(x.parsed.y); } } } }, scales: { y: { beginAtZero: true, grid: { color: '#F1F5F9' }, border: { display: false } }, x: { grid: { display: false } } } }
    });
    makeChart('anForecast', 'anForecastChart', {
        type: 'line',
        data: { labels: f.chart.labels, datasets: [{ label: '實際累計支出', data: f.chart.actual, borderColor: '#2563EB', backgroundColor: 'rgba(37,99,235,.1)', fill: true, tension: 0.2, pointRadius: 0, spanGaps: false }, { label: '預估累計支出', data: f.chart.projected, borderColor: '#F59E0B', borderDash: [6, 4], tension: 0.2, pointRadius: 0, spanGaps: false }] },
        options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, plugins: { legend: { position: 'top', align: 'end', labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { callbacks: { title: function (it) { return f.month.slice(5) + '/' + it[0].label; }, label: function (x) { return x.dataset.label + '：' + money(x.parsed.y); } } } }, scales: { y: { beginAtZero: true, grid: { color: '#F1F5F9' }, border: { display: false } }, x: { grid: { display: false }, ticks: { maxTicksLimit: 10 } } } }
    });
};

function anSetPeriod(p) { AN.period = p; refreshPage(); }
