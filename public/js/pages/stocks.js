'use strict';
// 06. 股票與資產管理：只做紀錄與資訊呈現，不下單、不預測、不提供投資建議
// 行情由「後端」向 Fugle 富果取得，瀏覽器只透過同源的 /api/stocks/stream（SSE）接收；前端沒有、也不需要任何 API Key。

const ST = {
    holdings: [], trades: [], watch: [], last: null,
    es: null, gen: 0, conn: 'off',       // conn: off | connecting | open | lost | paused
    retryTimer: null, retryCount: 0, hideTimer: null
};
const SECTORS = ['半導體', '電子', '金融', '傳產', 'ETF', '航運', '生技', '其他'];

function pnlClass(v) { return v === null || v === undefined ? 'text-slate-400' : v > 0 ? 'text-red-500' : v < 0 ? 'text-emerald-600' : 'text-slate-500'; }

// ---------- 行情狀態的呈現 ----------
const ST_TONES = {
    emerald: { pill: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
    blue: { pill: 'bg-blue-50 text-blue-700 border-blue-200', dot: 'bg-blue-500' },
    sky: { pill: 'bg-sky-50 text-sky-700 border-sky-200', dot: 'bg-sky-500' },
    slate: { pill: 'bg-slate-100 text-slate-600 border-slate-200', dot: 'bg-slate-400' },
    amber: { pill: 'bg-amber-50 text-amber-700 border-amber-200', dot: 'bg-amber-500' },
    red: { pill: 'bg-red-50 text-red-700 border-red-200', dot: 'bg-red-500' }
};
const ST_STATUS_TONE = {
    live: 'emerald', polling: 'blue', closed: 'slate', waiting: 'sky', disconnected: 'amber', rate_limited: 'amber',
    auth_failed: 'red', forbidden: 'red', error: 'red', not_found: 'red', pending: 'slate', no_key: 'amber'
};

function stProv() { return (App.providers && App.providers.stock) || {}; }
function stConnLost() { return ST.conn === 'lost' || ST.conn === 'paused'; }

// 時間：台北時間，今天只顯示時分秒
function stTs(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    const t = new Date(d.getTime() + 8 * 3600 * 1000).toISOString();
    return (t.slice(0, 10) === App.today ? '' : t.slice(5, 10).replace('-', '/') + ' ') + t.slice(11, 19);
}

function stPill(label, tone, pulse) {
    const c = ST_TONES[tone] || ST_TONES.slate;
    return '<span class="inline-flex items-center gap-1.5 text-[11px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ' + c.pill + '"><span class="w-1.5 h-1.5 rounded-full ' + c.dot + (pulse ? ' animate-pulse' : '') + '"></span>' + esc(label) + '</span>';
}

// 單一股票的報價呈現：狀態標籤、說明、資料來源。舊價格絕不標示為即時。
function stView(q, info) {
    const prov = stProv();
    if (q && q.manual) return { label: '手動輸入', tone: 'blue', caption: '你手動輸入的價格，不會自動更新', source: '手動輸入', live: false };
    if (q && q.isDemo) {
        return { label: prov.fugleConfigured === false ? '尚未設定 API Key' : '示範資料', tone: 'amber', caption: '示範價格，非即時行情', source: '示範資料', live: false };
    }
    if (q && q.source === 'http') return { label: '外部資料來源', tone: 'blue', caption: '價格來自你設定的外部資料來源', source: q.sourceLabel || '外部資料來源', live: false };
    const status = (info && info.status) || (q && q.status) || 'pending';
    let label = (info && info.statusLabel) || (q && q.statusLabel) || '取得行情中…';
    let tone = ST_STATUS_TONE[status] || 'slate';
    const hasPrice = !!(q && q.price !== null && q.price !== undefined);
    const msg = (info && info.message) || (q && q.message) || '';
    let caption = msg;
    if (!caption) {
        if (status === 'live') caption = '即時成交價（WebSocket 推送）';
        else if (status === 'polling') caption = '約每 ' + (((App.stFeed && App.stFeed.pollSeconds) || 20)) + ' 秒查詢一次，並非逐筆即時';
        else if (status === 'closed') caption = '休市中，顯示最近一個交易日的行情';
        else if (status === 'pending') caption = '正在向行情來源取得資料…';
        else if (hasPrice) caption = '目前無法取得最新價格，顯示的是最後一次成功取得的價格';
    }
    let live = status === 'live';
    if (stConnLost() && prov.realtime && status !== 'not_found' && status !== 'auth_failed' && status !== 'no_key') {
        label = '連線中斷'; tone = 'amber'; live = false;
        caption = ST.conn === 'paused' ? '分頁在背景過久，已暫停更新；回到此分頁會自動恢復。顯示的是最後收到的價格' : '與伺服器的即時連線已中斷，正在重新連線。顯示的是最後收到的價格，並非即時';
    }
    const src = q ? ('Fugle 富果・' + (q.via === 'ws' ? 'WebSocket 推送' : 'REST 查詢')) : 'Fugle 富果';
    return { label: label, tone: tone, caption: caption, source: src, live: live };
}

function stCards(p) {
    const seen = {};
    const items = [];
    p.holdings.forEach(function (h) { seen[h.symbol] = true; items.push({ symbol: h.symbol, name: h.displayName || h.name, quote: h.quote, info: h.info, holding: h }); });
    p.watchlist.forEach(function (w) { if (seen[w.symbol]) return; seen[w.symbol] = true; items.push({ symbol: w.symbol, name: w.displayName || w.name, quote: w.quote, info: w.info, holding: null, watchId: w.id }); });
    return items;
}

function stCardHtml(c) {
    const q = c.quote, v = stView(q, c.info);
    const hasP = !!(q && q.price !== null && q.price !== undefined);
    const ch = q && q.change !== null && q.change !== undefined ? q.change : null;
    const chp = q && q.changePercent !== null && q.changePercent !== undefined ? q.changePercent : null;
    const cc = pnlClass(ch);
    const arrow = ch === null ? '' : ch > 0 ? '▲' : ch < 0 ? '▼' : '';
    const h = c.holding;
    const priceCls = v.live ? 'text-slate-900' : (hasP ? 'text-slate-700' : 'text-slate-300');
    const rows = [
        ['成交時間', q && q.tradeTime ? stTs(q.tradeTime) : '—'],
        ['資料來源', v.source],
        ['最後更新', q && q.updatedAt ? stTs(q.updatedAt) : '—']
    ].map(function (r) { return '<div class="flex justify-between gap-2"><dt class="text-slate-400">' + r[0] + '</dt><dd class="text-slate-600 tabular text-right">' + esc(r[1]) + '</dd></div>'; }).join('');
    return '<div class="rounded-2xl border ' + (v.live ? 'border-emerald-200' : 'border-slate-100') + ' bg-white p-4 shadow-sm flex flex-col gap-2" data-sym="' + esc(c.symbol) + '">' +
        '<div class="flex items-start justify-between gap-2"><div class="min-w-0"><p class="font-bold text-slate-800 truncate">' + esc(c.name) + '</p><p class="text-xs text-slate-400">' + esc(c.symbol) + (h ? '・持有 ' + num(h.shares, 0) + ' 股' : '・觀察中') + '</p></div>' + stPill(v.label, v.tone, v.live) + '</div>' +
        '<div class="flex items-end justify-between gap-2"><p class="text-2xl font-extrabold tabular ' + priceCls + '">' + (hasP ? money(q.price) : '—') + '</p>' +
        '<p class="text-sm font-semibold tabular text-right ' + cc + '">' + (ch === null ? '<span class="text-xs font-normal text-slate-400">漲跌 —</span>' : arrow + ' ' + num(Math.abs(ch), 2) + '<span class="text-xs ml-1">(' + (ch > 0 ? '+' : ch < 0 ? '-' : '') + num(Math.abs(chp === null ? 0 : chp), 2) + '%)</span>') + '</p></div>' +
        (q && q.isTrial ? '<p class="text-[11px] text-amber-600">目前為試撮價格，非實際成交價。</p>' : '') +
        '<p class="text-[11px] leading-relaxed ' + (v.tone === 'red' || v.tone === 'amber' ? 'text-amber-700' : 'text-slate-400') + '">' + esc(v.caption || '') + '</p>' +
        '<dl class="text-[11px] space-y-0.5 border-t border-slate-50 pt-2">' + rows + '</dl>' +
        (h && hasP ? '<p class="text-[11px] text-slate-500 border-t border-slate-50 pt-2">市值 <span class="tabular font-semibold">' + money(h.marketValue) + '</span>・未實現損益 <span class="tabular font-semibold ' + pnlClass(h.unrealizedPnl) + '">' + signedMoney(h.unrealizedPnl) + ' (' + pct(h.pnlPct, true) + ')</span></p>' : '') +
        '</div>';
}

function stBannerHtml(p) {
    const t = p.totals, info = p.priceInfo, prov = stProv();
    const box = function (cls, icon, html) { return '<div class="flex items-start gap-2 px-4 py-3 rounded-xl border text-xs ' + cls + '"><i class="fa-solid ' + icon + ' mt-0.5"></i><span>' + html + '</span></div>'; };
    if (info.providerError) return box('bg-red-50 border-red-200 text-red-700', 'fa-circle-exclamation', '股價資料來源暫時無法使用：' + esc(info.providerError) + '。未取得價格的標的不會計入市值與損益，你可以手動輸入價格。');
    if (prov.realtime && info.feed) {
        const f = info.feed;
        const cls = { ok: 'bg-emerald-50 border-emerald-200 text-emerald-800', info: 'bg-slate-50 border-slate-200 text-slate-600', warn: 'bg-amber-50 border-amber-200 text-amber-800', error: 'bg-red-50 border-red-200 text-red-700' }[f.level] || 'bg-slate-50 border-slate-200 text-slate-600';
        const icon = { ok: 'fa-satellite-dish', info: 'fa-circle-info', warn: 'fa-triangle-exclamation', error: 'fa-circle-exclamation' }[f.level] || 'fa-circle-info';
        let extra = '';
        if (stConnLost()) extra = '<br><strong>瀏覽器與本站的即時連線中斷，正在重新連線。</strong>目前顯示的是最後收到的價格，並非即時。';
        if (info.usesManual) extra += '<br>部分價格為手動輸入，不會隨行情更新。';
        return box(cls, icon, '<strong>Fugle 富果行情：</strong>' + esc(f.text) + extra);
    }
    if (prov.fugleConfigured === false && info.usesDemo) {
        return box('bg-amber-50 border-amber-200 text-amber-800', 'fa-key', '<strong>尚未設定 API Key。</strong>目前顯示的是示範價格（非即時）。請在後端 <code>.env</code> 設定 <code>FUGLE_API_KEY</code> 後重新啟動伺服器，即可顯示 Fugle 富果的台股行情。也可對任何持股「手動輸入價格」。');
    }
    if (info.usesDemo) return box('bg-amber-50 border-amber-200 text-amber-800', 'fa-flask', '<strong>示範股價。</strong>' + esc(info.providerNotice || '價格非即時，僅供示範') + '（資料時間 ' + esc(fmtDateTime(info.latestUpdatedAt)) + '）。可對任何持股「手動輸入價格」以取代；要接真實報價請見 README。');
    if (info.usesManual || info.providerSource) return box('bg-emerald-50 border-emerald-200 text-emerald-800', 'fa-plug-circle-check', '價格來源：' + esc(info.providerSource || '手動輸入') + (info.usesManual ? '（含手動輸入）' : '') + '・更新時間 ' + esc(fmtDateTime(info.latestUpdatedAt)));
    if (t.holdingCount) return box('bg-slate-50 border-slate-200 text-slate-600', 'fa-circle-info', '目前沒有設定股價來源，市值與損益需要價格才能計算。請對持股「手動輸入價格」，或在後端 .env 設定 FUGLE_API_KEY。');
    return '';
}

function stKpisHtml(p) {
    const t = p.totals;
    const anyPriced = t.holdingCount - t.unpricedCount > 0;
    return '<div class="grid grid-cols-2 xl:grid-cols-5 gap-4">' +
        tile('投入成本', money(t.costBasis), '移動平均成本，含手續費', 'text-slate-800') +
        tile('目前市值', anyPriced ? money(t.marketValue) : '—', t.unpricedCount ? t.unpricedCount + ' 檔沒有價格，未計入' : '股數 × 現價', 'text-blue-600') +
        tile('未實現損益', t.pnlPct === null ? '—' : signedMoney(t.unrealizedPnl), t.pnlPct === null ? '需要價格才能計算' : pct(t.pnlPct, true), pnlClass(t.pnlPct === null ? null : t.unrealizedPnl)) +
        tile('已實現損益', signedMoney(t.realizedPnl), '賣出後落袋的損益', pnlClass(t.realizedPnl)) +
        tile('累計股息', money(t.dividends), '已扣除補充保費等費用', 'text-emerald-600') + '</div>';
}

function stConnHtml(p) {
    const prov = stProv();
    if (!prov.realtime) return '';
    const map = {
        connecting: stPill('正在連線即時推送…', 'slate', true), open: stPill('已連線，自動更新中', 'emerald', true),
        lost: stPill('連線中斷，重新連線中…', 'amber', true), paused: stPill('已暫停更新（分頁在背景）', 'amber', false), off: ''
    };
    return map[ST.conn] || '';
}

function stCardsSectionHtml(p) {
    const cards = stCards(p);
    const head = '<div class="flex flex-wrap items-center justify-between gap-2 mb-4"><div><h3 class="font-bold text-slate-800 text-base">股價看板</h3><p class="text-xs text-slate-400 mt-0.5">每檔股票的最新價、漲跌、成交時間與資料狀態；舊價格不會被標示為即時。</p></div><div class="flex items-center gap-2">' + stConnHtml(p) + '</div></div>';
    if (!cards.length) return head + emptyHtml('fa-chart-line', '還沒有追蹤的股票', '新增一筆買進交易，或把股票加入觀察清單，這裡就會顯示行情。', '<button onclick="stAddWatch()" class="' + CLS.btnGhost + '">加入觀察清單</button>');
    return head + '<div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">' + cards.map(stCardHtml).join('') + '</div>';
}

function stHoldingsHtml(p) {
    if (!p.holdings.length) return emptyHtml('fa-chart-line', '目前沒有持股', '新增一筆「買進」交易後，這裡會顯示持股、成本與損益。', '<button onclick="stTrade()" class="' + CLS.btnPrimary + '">新增交易</button>');
    return '<div class="overflow-x-auto"><table class="w-full text-sm min-w-[760px]"><thead><tr class="text-xs text-slate-400 border-b border-slate-100 text-left"><th class="py-2.5 px-2 font-semibold">股票</th><th class="py-2.5 px-2 font-semibold text-right">股數</th><th class="py-2.5 px-2 font-semibold text-right">平均成本</th><th class="py-2.5 px-2 font-semibold text-right">現價</th><th class="py-2.5 px-2 font-semibold text-right">市值</th><th class="py-2.5 px-2 font-semibold text-right">未實現損益</th><th class="py-2.5 px-2 font-semibold text-right">操作</th></tr></thead><tbody>' +
        p.holdings.map(function (h) {
            const q = h.quote, v = stView(q, h.info);
            return '<tr class="border-b border-slate-50 hover:bg-slate-50/70"><td class="py-3 px-2"><p class="font-semibold text-slate-800">' + esc(h.displayName || h.name) + '</p><p class="text-xs text-slate-400">' + esc(h.symbol) + (h.sector ? '・' + esc(h.sector) : '') + '</p></td>' +
                '<td class="py-3 px-2 text-right tabular">' + num(h.shares, 0) + '</td><td class="py-3 px-2 text-right tabular">' + money(h.avgCost) + '</td>' +
                '<td class="py-3 px-2 text-right tabular">' + (q ? money(q.price) + '<p class="text-[10px] ' + (v.tone === 'emerald' ? 'text-emerald-600' : v.tone === 'blue' ? 'text-blue-500' : v.tone === 'slate' ? 'text-slate-400' : v.tone === 'red' ? 'text-red-500' : 'text-amber-600') + '">' + esc(v.label) + '</p>' : '<span class="text-xs text-slate-400">無價格</span>' + (h.info ? '<p class="text-[10px] text-slate-400">' + esc(v.label) + '</p>' : '')) + '</td>' +
                '<td class="py-3 px-2 text-right tabular">' + (q ? money(h.marketValue) : '—') + '</td>' +
                '<td class="py-3 px-2 text-right tabular ' + pnlClass(h.unrealizedPnl) + '">' + (q ? signedMoney(h.unrealizedPnl) + '<p class="text-[11px]">' + pct(h.pnlPct, true) + '</p>' : '—') + '</td>' +
                '<td class="py-3 px-2 text-right whitespace-nowrap"><button class="' + CLS.btnGhost + '" onclick="stPrice(\'' + esc(h.symbol) + '\')">' + (q && q.manual ? '改價格' : '手動價格') + '</button>' + (q && q.manual ? '<button class="' + CLS.iconBtnDanger + '" title="移除手動價格" onclick="stClearPrice(\'' + esc(h.symbol) + '\')"><i class="fa-solid fa-rotate-left"></i></button>' : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        '<p class="text-[11px] text-slate-400 mt-3 px-2 leading-relaxed">股數以「股」為單位（1 張 = 1,000 股）。市值 = 持有股數 × 現價，未扣除預估的賣出手續費與證交稅；未實現損益 = 市值 − 投入成本（成本含買進手續費，以移動平均法計算）。以上皆由系統依你的交易紀錄計算，僅供資產紀錄參考。</p>';
}

function stWatchHtml(p) {
    if (!p.watchlist.length) return emptyHtml('fa-eye', '觀察清單是空的', '加入想追蹤的股票代號。');
    return '<div class="space-y-2">' + p.watchlist.map(function (w) {
        const v = stView(w.quote, w.info);
        return '<div class="flex items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 border border-slate-100"><div class="min-w-0"><p class="text-sm font-semibold text-slate-800 truncate">' + esc(w.displayName || w.name) + (w.demo ? ' ' + demoBadge() : '') + '</p><p class="text-xs text-slate-400">' + esc(w.symbol) + '</p></div><div class="flex items-center gap-1 shrink-0"><div class="text-right mr-1">' +
            (w.price !== null ? '<span class="text-sm font-bold tabular">' + money(w.price) + '</span>' : '<span class="text-xs text-slate-400">無價格</span>') + '<div class="mt-0.5">' + stPill(v.label, v.tone, v.live) + '</div></div><button class="' + CLS.iconBtnDanger + '" onclick="stRemoveWatch(\'' + w.id + '\')" title="移除"><i class="fa-solid fa-xmark"></i></button></div></div>';
    }).join('') + '</div>';
}

function stSectorData(p) {
    const sec = {};
    p.holdings.forEach(function (h) { const k = h.sector || '未分類'; sec[k] = (sec[k] || 0) + (h.marketValue !== null ? h.marketValue : h.cost); });
    return sec;
}
function stDrawSector(p) {
    const sec = stSectorData(p), keys = Object.keys(sec);
    const cur = App.charts.stSector;
    const vals = keys.map(function (k) { return Math.round(sec[k] * 100) / 100; });
    if (cur && document.getElementById('stSectorChart') && JSON.stringify(cur.data.labels) === JSON.stringify(keys)) {
        cur.data.datasets[0].data = vals;
        cur.update('none');
        return;
    }
    if (!keys.length) return;
    makeChart('stSector', 'stSectorChart', {
        type: 'doughnut',
        data: { labels: keys, datasets: [{ data: vals, backgroundColor: CHART_COLORS, borderWidth: 2, borderColor: '#fff' }] },
        options: { responsive: true, maintainAspectRatio: false, cutout: '60%', plugins: { legend: { position: 'bottom', labels: { usePointStyle: true, boxWidth: 8, font: { size: 11 } } }, tooltip: { callbacks: { label: function (c) { return c.label + '：' + money(c.parsed); } } } } }
    });
}

// 以最新的 portfolio 資料更新「會隨行情變動」的區塊（不重畫交易明細，也不會讓畫面空白）
function stApply(p) {
    if (!p) return;
    ST.last = p; ST.holdings = p.holdings; ST.watch = p.watchlist;
    App.stFeed = p.priceInfo && p.priceInfo.feed;
    const set = function (id, html) { const el = document.getElementById(id); if (el) el.innerHTML = html; };
    if (!document.getElementById('stCards')) return;
    set('stBanner', stBannerHtml(p));
    set('stKpis', stKpisHtml(p));
    set('stCards', stCardsSectionHtml(p));
    set('stHoldings', stHoldingsHtml(p));
    set('stWatch', stWatchHtml(p));
    const secKeys = Object.keys(stSectorData(p));
    const chartBox = document.getElementById('stSectorBox');
    if (chartBox) {
        if (!secKeys.length) { chartBox.innerHTML = emptyHtml('fa-chart-pie', '沒有可顯示的持股', ''); if (App.charts.stSector) { App.charts.stSector.destroy(); delete App.charts.stSector; } }
        else {
            if (!document.getElementById('stSectorChart')) { if (App.charts.stSector) { App.charts.stSector.destroy(); delete App.charts.stSector; } chartBox.innerHTML = '<div class="h-56"><canvas id="stSectorChart"></canvas></div>'; }
            stDrawSector(p);
        }
    }
}

// ---------- 即時推送（SSE） ----------
function stStop() {
    ST.gen++;
    if (ST.es) { try { ST.es.close(); } catch (e) { /* ignore */ } ST.es = null; }
    clearTimeout(ST.retryTimer); ST.retryTimer = null;
    clearTimeout(ST.hideTimer); ST.hideTimer = null;
}
function stStart() {
    stStop();
    const prov = stProv();
    if (!prov.realtime || typeof EventSource === 'undefined') { ST.conn = 'off'; return; }
    const gen = ST.gen;
    ST.conn = 'connecting';
    const es = new EventSource('/api/stocks/stream');
    ST.es = es;
    es.onopen = function () { if (ST.es !== es) return; ST.conn = 'open'; ST.retryCount = 0; if (ST.last) stApply(ST.last); };
    es.addEventListener('portfolio', function (ev) {
        if (ST.es !== es || App.page !== 'stocks') return;
        let p = null;
        try { p = JSON.parse(ev.data); } catch (e) { return; }
        ST.conn = 'open';
        stApply(p);
    });
    es.onerror = function () {
        if (ST.es !== es) return;
        ST.conn = 'lost';
        if (ST.last) stApply(ST.last);
        // readyState CLOSED：伺服器以錯誤狀態拒絕（登入過期、連線數過多…），瀏覽器不會自動重試，改用退避重試
        if (es.readyState === 2) {
            try { es.close(); } catch (e) { /* ignore */ }
            ST.es = null;
            stScheduleAgain(gen);
        }
    };
}
function stScheduleAgain(gen) {
    ST.retryCount++;
    const delay = Math.min(60000, 5000 * Math.pow(2, Math.min(ST.retryCount - 1, 4)));
    ST.retryTimer = setTimeout(async function () {
        if (gen !== ST.gen || App.page !== 'stocks' || !App.user) return;
        try { await api('GET', '/api/stocks/feed'); } catch (e) { if (e && e.status === 401) return; stScheduleAgain(gen); return; }
        if (gen === ST.gen && App.page === 'stocks') stStart();
    }, delay);
}
PAGE_CLEANUPS.push(stStop);
// 分頁長時間在背景時暫停連線（節省共用的行情額度），回到前景自動恢復
document.addEventListener('visibilitychange', function () {
    if (App.page !== 'stocks' || !App.user) return;
    if (document.hidden) {
        clearTimeout(ST.hideTimer);
        ST.hideTimer = setTimeout(function () { stStop(); ST.conn = 'paused'; if (ST.last) stApply(ST.last); }, 120000);
    } else {
        clearTimeout(ST.hideTimer);
        if (ST.conn === 'paused') refreshPage();
    }
});

PAGES.stocks = async function (main, token) {
    const res = await Promise.all([api('GET', '/api/stocks/portfolio'), api('GET', '/api/stocks/trades')]);
    if (isStale(token)) return;
    const p = res[0];
    ST.holdings = p.holdings; ST.trades = res[1].items; ST.watch = p.watchlist; ST.last = p;
    App.stFeed = p.priceInfo && p.priceInfo.feed;
    if (!stProv().realtime) ST.conn = 'off'; else if (ST.conn === 'off' || ST.conn === 'paused') ST.conn = 'connecting';
    const secKeys = Object.keys(stSectorData(p));

    const trades = ST.trades.length
        ? '<div class="overflow-x-auto"><table class="w-full text-sm min-w-[620px]"><thead><tr class="text-xs text-slate-400 border-b border-slate-100 text-left"><th class="py-2 px-2 font-semibold">日期</th><th class="py-2 px-2 font-semibold">類型</th><th class="py-2 px-2 font-semibold">股票</th><th class="py-2 px-2 font-semibold text-right">股數</th><th class="py-2 px-2 font-semibold text-right">價格</th><th class="py-2 px-2 font-semibold text-right">金額</th><th class="py-2 px-2 font-semibold text-right">操作</th></tr></thead><tbody>' +
            ST.trades.slice(0, 60).map(function (x) {
                const lab = { buy: ['買進', 'bg-red-50 text-red-600'], sell: ['賣出', 'bg-emerald-50 text-emerald-700'], dividend: ['股息', 'bg-blue-50 text-blue-600'] }[x.type];
                return '<tr class="border-b border-slate-50"><td class="py-2.5 px-2 text-slate-500 tabular whitespace-nowrap">' + esc(x.date) + '</td><td class="py-2.5 px-2"><span class="text-xs font-bold px-2 py-0.5 rounded-md ' + lab[1] + '">' + lab[0] + '</span></td>' +
                    '<td class="py-2.5 px-2"><span class="font-semibold text-slate-700">' + esc(x.name) + '</span> <span class="text-xs text-slate-400">' + esc(x.symbol) + '</span>' + (x.demo ? ' ' + demoBadge() : '') + '</td>' +
                    '<td class="py-2.5 px-2 text-right tabular">' + (x.type === 'dividend' ? '—' : num(x.shares, 0)) + '</td><td class="py-2.5 px-2 text-right tabular">' + (x.type === 'dividend' ? '—' : money(x.price)) + '</td>' +
                    '<td class="py-2.5 px-2 text-right tabular font-semibold">' + money(x.type === 'dividend' ? x.amount : x.shares * x.price) + (x.fee ? '<p class="text-[10px] text-slate-400 font-normal">手續費 ' + money(x.fee) + '</p>' : '') + '</td>' +
                    '<td class="py-2.5 px-2 text-right whitespace-nowrap"><button class="' + CLS.iconBtn + '" onclick="stTrade(\'' + x.id + '\')" title="編輯"><i class="fa-solid fa-pen"></i></button><button class="' + CLS.iconBtnDanger + '" onclick="stDeleteTrade(\'' + x.id + '\')" title="刪除"><i class="fa-solid fa-trash"></i></button></td></tr>';
            }).join('') + '</tbody></table></div>' + (ST.trades.length > 60 ? '<p class="text-xs text-slate-400 mt-2 px-2">僅顯示最新 60 筆交易。</p>' : '')
        : emptyHtml('fa-receipt', '還沒有交易紀錄', '');

    main.innerHTML = '<div class="fade-in space-y-6">' + demoBanner() + '<div id="stBanner">' + stBannerHtml(p) + '</div>' +
        '<div class="flex flex-wrap items-center justify-between gap-2"><p class="text-xs text-slate-400">本頁僅作資產紀錄與資訊整理，不下單、不預測走勢，也不構成投資建議。紅色代表上漲／獲利、綠色代表下跌／虧損（台股慣例）。</p><button onclick="stTrade()" class="' + CLS.btnPrimary + '"><i class="fa-solid fa-plus"></i>新增交易</button></div>' +
        '<div id="stKpis">' + stKpisHtml(p) + '</div>' +
        '<div class="card-base p-6" id="stCards">' + stCardsSectionHtml(p) + '</div>' +
        '<div class="grid grid-cols-1 xl:grid-cols-3 gap-6"><div class="card-base p-6 xl:col-span-2"><h3 class="font-bold text-slate-800 text-base mb-4">目前持股</h3><div id="stHoldings">' + stHoldingsHtml(p) + '</div></div>' +
        '<div class="card-base p-6"><h3 class="font-bold text-slate-800 text-base mb-1">產業分布</h3><p class="text-xs text-slate-400 mb-3">以市值計（無價格者以成本計）</p><div id="stSectorBox">' + (secKeys.length ? '<div class="h-56"><canvas id="stSectorChart"></canvas></div>' : emptyHtml('fa-chart-pie', '沒有可顯示的持股', '')) + '</div></div></div>' +
        '<div class="grid grid-cols-1 xl:grid-cols-3 gap-6"><div class="card-base p-6 xl:col-span-2"><h3 class="font-bold text-slate-800 text-base mb-4">交易明細</h3>' + trades + '</div>' +
        '<div class="card-base p-6"><div class="flex items-center justify-between mb-4"><h3 class="font-bold text-slate-800 text-base">觀察清單</h3><button onclick="stAddWatch()" class="' + CLS.btnGhost + '"><i class="fa-solid fa-plus"></i>加入</button></div><div id="stWatch">' + stWatchHtml(p) + '</div></div></div></div>';

    if (secKeys.length) stDrawSector(p);
    stStart();
};

function stTrade(id) {
    const cur = id ? ST.trades.find(function (x) { return x.id === id; }) : null;
    const known = ST.holdings.map(function (h) { return h.symbol; });
    formModal({
        title: cur ? '編輯股票交易' : '新增股票交易', subtitle: '賣出股數不可超過當時持股；系統以移動平均成本計算損益',
        values: cur || { type: 'buy', symbol: '', name: '', sector: '', date: App.today, shares: '', price: '', amount: '', fee: 0, note: '' },
        fields: [
            { name: 'type', label: '交易類型', type: 'segmented', options: [{ value: 'buy', label: '買進', color: 'text-red-600' }, { value: 'sell', label: '賣出', color: 'text-emerald-700' }, { value: 'dividend', label: '股息', color: 'text-blue-600' }] },
            { name: 'symbol', label: '股票代號', type: 'text', required: true, half: true, maxlength: 12, placeholder: '例如 2330、0050', list: known },
            { name: 'name', label: '股票名稱', type: 'text', half: true, maxlength: 30, placeholder: '可留白，已知代號會自動帶入' },
            { name: 'sector', label: '產業分類', type: 'text', half: true, maxlength: 20, list: SECTORS },
            { name: 'date', label: '交易日期', type: 'date', required: true, half: true, max: App.today },
            { name: 'shares', label: '股數（股）', type: 'number', required: true, min: 1, step: 1, half: true, hint: '以「股」為單位，1 張 = 1,000 股', showIf: function (v) { return v.type !== 'dividend'; } },
            { name: 'price', label: '成交價格 (NT$)', type: 'number', required: true, min: 0.01, half: true, showIf: function (v) { return v.type !== 'dividend'; } },
            { name: 'amount', label: '股息總額 (NT$)', type: 'number', required: true, min: 0.01, showIf: function (v) { return v.type === 'dividend'; } },
            { name: 'fee', label: '手續費／交易稅 (NT$)', type: 'number', min: 0, hint: '賣出時請含證交稅；股息請填補充保費等費用' },
            { name: 'note', label: '備註（選填）', type: 'text', maxlength: 100 }
        ],
        onSubmit: async function (v) {
            if (cur) await api('PUT', '/api/stocks/trades/' + id, v); else await api('POST', '/api/stocks/trades', v);
            showToast(cur ? '已更新交易' : '已新增交易');
            await afterDataChange();
        }
    });
}
async function stDeleteTrade(id) {
    const x = ST.trades.find(function (t) { return t.id === id; });
    if (!x || !(await confirmDialog({ title: '刪除這筆交易？', message: x.date + ' ' + x.symbol + ' ' + ({ buy: '買進', sell: '賣出', dividend: '股息' })[x.type] + '。若刪除後會讓持股變成負數，系統會拒絕。', confirmLabel: '刪除', danger: true }))) return;
    if (await runAction(function () { return api('DELETE', '/api/stocks/trades/' + id); }, '已刪除交易')) await afterDataChange();
}
function stPrice(symbol) {
    const h = ST.holdings.find(function (x) { return x.symbol === symbol; });
    formModal({
        title: '手動輸入 ' + symbol + ' 價格', subtitle: '手動價格優先於資料來源；之後可隨時移除以還原',
        values: { price: h && h.price !== null ? h.price : '' },
        fields: [{ name: 'price', label: '目前價格 (NT$)', type: 'number', required: true, min: 0.01 }],
        onSubmit: async function (v) {
            await api('PUT', '/api/stocks/prices/' + encodeURIComponent(symbol), { price: v.price });
            showToast('已更新 ' + symbol + ' 價格');
            await afterDataChange();
        }
    });
}
async function stClearPrice(symbol) {
    if (await runAction(function () { return api('DELETE', '/api/stocks/prices/' + encodeURIComponent(symbol)); }, '已移除手動價格')) await afterDataChange();
}
function stAddWatch() {
    formModal({
        title: '加入觀察清單', values: { symbol: '', name: '' },
        fields: [
            { name: 'symbol', label: '股票代號', type: 'text', required: true, maxlength: 12, placeholder: '例如 2454' },
            { name: 'name', label: '股票名稱（選填）', type: 'text', maxlength: 30 }
        ],
        onSubmit: async function (v) { await api('POST', '/api/stocks/watchlist', v); showToast('已加入觀察清單'); await afterDataChange(); }
    });
}
async function stRemoveWatch(id) {
    if (await runAction(function () { return api('DELETE', '/api/stocks/watchlist/' + id); }, '已移除')) await afterDataChange();
}
