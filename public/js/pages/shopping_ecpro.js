'use strict';
// 07. 網購商品比價：ECPRO 電商博士 API 版（PRODUCT_PROVIDER=ecpro，預設）
// 瀏覽器只呼叫本站後端（/api/compare/products*），由後端轉送到 ECPRO 並整理回應；畫面只顯示 API 實際回傳的欄位。
// 共用的收藏、手動項目、來源徽章等小工具沿用 shopping.js。

Object.assign(SH, { view: 'search', result: null, cmp: null, err: null, busy: false, seq: 0 });

const SH_SOURCE_URL = 'https://ecpro.tw';
const SH_NOTICE = '價格與庫存可能變動，實際金額請以原購物平台結帳頁為準。';
const SH_CHANNEL_TONE = {
    momo: 'bg-pink-50 text-pink-700 border-pink-200', pchome: 'bg-orange-50 text-orange-700 border-orange-200', official: 'bg-violet-50 text-violet-700 border-violet-200'
};
const SH_EXAMPLES = ['藍牙喇叭', '氣炸鍋', '行動電源', '機械鍵盤'];
const SH_ERR_TITLE = {
    ECPRO_TIMEOUT: '查詢逾時', ECPRO_UNREACHABLE: '無法連線到 ECPRO', ECPRO_BAD_FORMAT: '回應格式錯誤', ECPRO_RATE_LIMITED: '查詢太頻繁',
    ECPRO_BUSY: '查詢太頻繁', RATE_LIMITED: '查詢太頻繁', ECPRO_SERVER: 'ECPRO 服務異常', ECPRO_BAD_REQUEST: '查詢條件不被接受',
    ECPRO_NOT_FOUND: '查無資料', NETWORK: '無法連線到本站伺服器', CLIENT_TIMEOUT: '等待回應逾時'
};

function shSourceLink(label) {
    return '<a href="' + SH_SOURCE_URL + '" target="_blank" rel="noopener noreferrer" class="font-bold underline hover:text-emerald-900">' + esc(label || 'ECPRO 電商博士') + '</a>';
}
function shAttribution() {
    return '<div class="card-base p-5 text-xs text-slate-500 leading-relaxed"><p><i class="fa-solid fa-circle-info text-slate-400 mr-1"></i>商品價格資料來源：' + shSourceLink('ECPRO 電商博士') + '（<a href="' + SH_SOURCE_URL + '" target="_blank" rel="noopener noreferrer" class="text-blue-600 hover:underline">' + SH_SOURCE_URL + '</a>）。' +
        '資料涵蓋 momo、PChome 與部分品牌官網，並非所有電商平台；沒有出現的商品不代表該通路沒有販售。' + esc(SH_NOTICE) + '本頁僅提供價格參考，不保證任何商品為最低價。</p></div>';
}
function shChannelBadge(it) {
    if (it.via === 'manual') return cmpSourceBadge(it);
    return '<span class="inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-bold ' + (SH_CHANNEL_TONE[it.channel] || 'bg-slate-50 text-slate-600 border-slate-200') + '">' + esc(it.platform) + '</span>';
}
function shImgFallback() {
    const d = document.createElement('div');
    d.className = 'w-[72px] h-[72px] shrink-0 rounded-xl bg-slate-100 flex items-center justify-center text-slate-300';
    d.innerHTML = '<i class="fa-regular fa-image"></i>';
    return d;
}

// ---------- 卡片 ----------
function shEcCard(it, opts) {
    opts = opts || {};
    const manual = it.via === 'manual';
    const img = safeUrl(it.image);
    const imgHtml = img
        ? '<img src="' + esc(img) + '" alt="" loading="lazy" referrerpolicy="no-referrer" class="w-[72px] h-[72px] shrink-0 rounded-xl object-cover bg-slate-100" onerror="this.replaceWith(shImgFallback())">'
        : '<div class="w-[72px] h-[72px] shrink-0 rounded-xl bg-slate-100 flex items-center justify-center text-slate-300"><i class="fa-regular fa-image"></i></div>';
    const showList = it.listPrice && it.listPrice > it.price;
    const priceBlock = '<div class="mt-3 flex items-end justify-between gap-2"><div><p class="text-[11px] text-slate-400">' + (manual ? '商品價格' : 'ECPRO 回報價格') + '</p><p class="text-xl font-bold tabular ' + (opts.lowest ? 'text-emerald-600' : 'text-slate-800') + '">' + money(it.price) + '</p></div>' +
        '<div class="text-right text-xs text-slate-400">' + (showList ? '原價 <span class="line-through tabular">' + money(it.listPrice) + '</span><br>' : '') + (manual ? '運費 ' + (it.shipping ? money(it.shipping) : '免運') : '') + (opts.extra || '') + '</div></div>';
    const upd = manual ? '手動輸入・更新 ' + esc(fmtDateTime(it.updatedAt)) : (it.updatedAt ? '價格資料更新 ' + esc(fmtDateTime(it.updatedAt)) : '未提供價格更新時間');
    const link = safeUrl(it.url) ? cmpLink(it, '前往商品頁') : '<span class="text-[11px] text-slate-400">未提供商品連結</span>';
    const hist = !manual && it.offerId ? '<button onclick="shEcHistory(\'' + it.id + '\')" class="text-xs font-semibold text-slate-500 hover:text-blue-600"><i class="fa-solid fa-chart-line mr-1"></i>價格歷史</button>' : '';
    return '<div class="card-base p-4 flex flex-col ' + (opts.lowest ? 'ring-2 ring-emerald-300' : '') + '"><div class="flex items-start gap-3">' + imgHtml +
        '<div class="min-w-0 flex-1"><p class="text-sm font-bold text-slate-800 leading-snug" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">' + esc(it.name) + '</p><div class="mt-1.5 flex flex-wrap items-center gap-1.5">' + shChannelBadge(it) + (opts.lowest ? '<span class="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 text-[11px] font-bold">本次查詢最低價</span>' : '') + '</div></div>' + cmpFavBtn(it) + '</div>' +
        priceBlock +
        '<div class="flex items-center justify-between gap-2 mt-3 pt-3 border-t border-slate-100"><span class="text-[10px] text-slate-400">' + upd + '</span><div class="flex items-center gap-3">' + hist + link + '</div></div></div>';
}

// ---------- 狀態區塊 ----------
function shEcBanner(meta) {
    const cached = meta.cached ? '（此為快取結果，原始查詢時間如上）' : '';
    return '<div class="flex items-start gap-2 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800"><i class="fa-solid fa-plug-circle-check mt-0.5"></i><span>資料來源：' + shSourceLink('ECPRO 電商博士') +
        '（涵蓋 momo、PChome 與部分品牌官網，並非所有電商）・查詢時間 ' + esc(fmtDateTime(meta.queriedAt)) + '<span class="text-emerald-700">　這是向 ECPRO 查詢的時間，不是商品價格的更新時間；各商品的價格更新時間顯示在卡片上。' + cached + '</span></span></div>' +
        '<div class="flex items-start gap-2 px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 mt-2"><i class="fa-solid fa-triangle-exclamation mt-0.5"></i><span>' + esc(SH_NOTICE) + '</span></div>';
}
function shEcLoading() {
    return '<div class="card-base p-10 flex flex-col items-center justify-center text-slate-400 text-sm gap-3"><span class="spinner"></span><span>正在向 ECPRO 查詢商品價格…（最久約 ' + 10 + ' 秒）</span></div>';
}
function shEcError(err) {
    const title = SH_ERR_TITLE[err.code] || '查詢失敗';
    return '<div class="card-base p-8 text-center"><div class="w-12 h-12 mx-auto rounded-2xl bg-red-50 text-red-500 flex items-center justify-center mb-3"><i class="fa-solid fa-triangle-exclamation"></i></div>' +
        '<p class="font-semibold text-slate-800">' + esc(title) + '</p><p class="text-sm text-slate-500 mt-1 max-w-md mx-auto">' + esc(err.message) + '</p>' +
        '<p class="text-xs text-slate-400 mt-2">你輸入的關鍵字「' + esc(SH.keyword) + '」與價格上限已保留，可直接重試。</p>' +
        '<button onclick="shEcRun(SH.view)" class="' + CLS.btnPrimary + ' mt-4"><i class="fa-solid fa-rotate-right"></i>重試</button></div>';
}
function shEcEmpty(meta) {
    return '<div class="card-base">' + emptyHtml('fa-box-open', '找不到符合條件的商品', meta && meta.apiNote ? 'ECPRO 回覆：' + meta.apiNote : '換個關鍵字或放寬價格上限試試。') + '</div>';
}

function shSortItems(items) {
    const list = items.slice();
    const cmp = {
        total_asc: function (a, b) { return a.price - b.price || a.name.localeCompare(b.name); },
        price_asc: function (a, b) { return a.price - b.price || a.name.localeCompare(b.name); },
        total_desc: function (a, b) { return b.price - a.price; },
        platform: function (a, b) { return a.platform.localeCompare(b.platform) || a.price - b.price; }
    }[SH.sort] || function (a, b) { return a.price - b.price; };
    return list.sort(cmp);
}

function shEcSearchHtml(r) {
    const max = Number(SH.maxPrice) > 0 ? Number(SH.maxPrice) : null;
    let items = r.items;
    if (max !== null) items = items.filter(function (it) { return it.price <= max; });   // 前端再次確認價格上限
    const sorted = shSortItems(items);
    const apiCount = r.items.filter(function (it) { return it.via === 'ecpro'; }).length;
    let html = shEcBanner(r.meta);
    if (!sorted.length) return html + '<div class="mt-4">' + shEcEmpty(r.meta) + '</div>';
    const lowestPrice = Math.min.apply(null, sorted.map(function (it) { return it.price; }));
    html += '<div class="flex flex-wrap items-center justify-between gap-2 mt-4 mb-3"><h3 class="font-bold text-slate-800">搜尋結果（' + sorted.length + ' 筆）</h3><p class="text-xs text-slate-400">ECPRO 依價格由低到高回傳；最低價的可能是配件或周邊，請核對商品名稱。</p></div>' +
        '<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">' + sorted.map(function (it) {
            return shEcCard(it, { lowest: SH.sort !== 'platform' && it.price === lowestPrice && it.via === 'ecpro' && apiCount > 1 });
        }).join('') + '</div>';
    if (r.meta.skipped) html += '<p class="text-[11px] text-slate-400 mt-3">另有 ' + r.meta.skipped + ' 筆資料缺少名稱或價格，已略過未顯示。</p>';
    return html;
}

function shEcCompareHtml(c) {
    const max = Number(SH.maxPrice) > 0 ? Number(SH.maxPrice) : null;
    let channels = c.channels, candidates = c.candidates;
    if (max !== null) {
        channels = channels.filter(function (ch) { return ch.offer.price <= max; });
        candidates = candidates.filter(function (it) { return it.price <= max; });
    }
    let html = shEcBanner(c.meta);
    if (!candidates.length && !channels.length) return html + '<div class="mt-4">' + shEcEmpty(c.meta) + '</div>';
    const lowest = channels.length ? channels[0].offer : null;
    html += '<div class="mt-4"><div class="flex flex-wrap items-center justify-between gap-2 mb-3"><h3 class="font-bold text-slate-800">各通路最低價（' + channels.length + ' 個通路）</h3></div>' +
        '<p class="text-xs text-slate-400 mb-3">每張卡片是 ECPRO 在該通路找到、符合「' + esc(c.query.keyword) + '」的最低價商品，不保證是完全相同的型號，請先核對商品名稱與規格。差額由 ECPRO 回報的價格相減而得。' + (max !== null ? '已套用最高價格 ' + money(max) + '。' : '') + '</p>';
    if (channels.length < 2) html += '<p class="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2 mb-3">目前只有 ' + esc(channels.length ? channels[0].offer.platform : '單一通路') + ' 有符合的商品，無法跨通路比較。</p>';
    html += '<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">' + channels.map(function (ch) {
        const diff = lowest ? Math.round((ch.offer.price - lowest.price) * 100) / 100 : null;
        const extra = lowest && diff > 0 ? '<br><span class="text-red-500 font-semibold">比最低價高 ' + money(diff) + '</span>' : '';
        return shEcCard(ch.offer, { lowest: !!lowest && ch.offer.price === lowest.price && channels.length > 1, extra: extra });
    }).join('') + '</div></div>';
    html += '<div class="mt-6"><h3 class="font-bold text-slate-800 mb-3">所有符合的商品（' + candidates.length + ' 筆，依價格排序）</h3><div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">' +
        shSortItems(candidates).map(function (it) { return shEcCard(it, {}); }).join('') + '</div></div>';
    return html;
}

function shEcRender() {
    const box = document.getElementById('shResults');
    if (!box) return;
    CMP.items = {};   // 卡片產生時會登記到 CMP.items（收藏按鈕、價格歷史需要）
    let html;
    if (SH.busy) html = shEcLoading();
    else if (SH.err) html = shEcError(SH.err);
    else if (SH.view === 'compare' && SH.cmp) html = shEcCompareHtml(SH.cmp);
    else if (SH.view === 'search' && SH.result) {
        html = SH.result.meta.providerError
            ? shEcError({ code: SH.result.meta.providerErrorCode, message: SH.result.meta.providerError }) + (SH.result.items.length ? '<h3 class="font-bold text-slate-800 mt-4 mb-3">你手動新增的相符項目</h3><div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">' + shSortItems(SH.result.items).map(function (it) { return shEcCard(it, {}); }).join('') + '</div>' : '')
            : shEcSearchHtml(SH.result);
    } else html = '<div class="card-base">' + emptyHtml('fa-magnifying-glass', '輸入商品關鍵字開始比價', '資料來自 ECPRO 電商博士（momo、PChome 與部分品牌官網），按「搜尋」查看價格由低到高的商品，或按「跨通路比價」比較各通路最低價。') + '</div>';
    box.innerHTML = html;
}

function shEcSetBusy(busy) {
    SH.busy = busy;
    ['shBtnSearch', 'shBtnCompare'].forEach(function (id) { const b = document.getElementById(id); if (b) b.disabled = busy; });
}

// 執行查詢。view: 'search' | 'compare'；silent：以目前條件重新整理（例如收藏後更新愛心），不顯示載入畫面
async function shEcRun(view, silent) {
    if (SH.busy) return;
    if (!silent) {
        const kw = (document.getElementById('shKw') || {}).value;
        if (kw !== undefined) SH.keyword = kw.trim();
        SH.maxPrice = (document.getElementById('shMax') || {}).value || '';
        SH.sort = (document.getElementById('shSort') || {}).value || SH.sort;
        if (!SH.keyword) { showToast('請輸入商品關鍵字', 'warning'); return; }
        const mp = SH.maxPrice === '' ? null : Number(SH.maxPrice);
        if (mp !== null && (!isFinite(mp) || mp <= 0)) { showToast('最高價格必須是大於 0 的數字', 'warning'); return; }
        SH.view = view;
    }
    const seq = ++SH.seq;
    SH.err = null;
    shEcSetBusy(true);
    if (!silent) shEcRender();
    const url = view === 'compare'
        ? '/api/compare/products/compare' + qs({ keyword: SH.keyword, maxPrice: SH.maxPrice })
        : '/api/compare/products' + qs({ keyword: SH.keyword, maxPrice: SH.maxPrice, sort: SH.sort });
    let timer = null;
    try {
        const data = await Promise.race([
            api('GET', url),
            new Promise(function (_, reject) { timer = setTimeout(function () { reject(new ApiErr('等待伺服器回應逾時，請稍後再試。', 'CLIENT_TIMEOUT', null, 0)); }, 25000); })
        ]);
        if (seq !== SH.seq) return;
        if (view === 'compare') SH.cmp = data; else SH.result = data;
    } catch (e) {
        if (seq !== SH.seq) return;
        SH.err = { code: e.code || 'ERROR', message: e.message || '查詢失敗' };
    } finally {
        clearTimeout(timer);
        if (seq === SH.seq) { shEcSetBusy(false); if (App.page === 'shopping') shEcRender(); }
    }
}

function shEcSubmit(e) { e.preventDefault(); shEcRun('search'); }
function shEcSort() { SH.sort = document.getElementById('shSort').value; if (!SH.busy && !SH.err) shEcRender(); }
function shEcExample(k) { const el = document.getElementById('shKw'); if (el) el.value = k; shEcRun('search'); }

// ---------- 價格歷史（?history=offer_id） ----------
async function shEcHistory(id) {
    const it = CMP.items[id];
    if (!it || !it.offerId) return;
    const entry = openModalHtml('<div id="shHistBody">' + shEcLoading() + '</div>', { wide: true, onClose: function () { if (App.charts.shHist) { App.charts.shHist.destroy(); delete App.charts.shHist; } } });
    const body = entry.el.querySelector('#shHistBody');
    let d;
    try { d = await api('GET', '/api/compare/products/history' + qs({ offerId: it.offerId })); }
    catch (e) {
        body.innerHTML = '<div class="text-center py-6"><p class="font-semibold text-slate-800">' + esc(SH_ERR_TITLE[e.code] || '查詢失敗') + '</p><p class="text-sm text-slate-500 mt-1">' + esc(e.message) + '</p><button class="' + CLS.btnGhost + ' mt-4" onclick="modalStack[modalStack.length-1].close()">關閉</button></div>';
        return;
    }
    if (!body.isConnected) return;
    const s = d.summary;
    const tileH = function (label, val, sub) { return '<div class="rounded-xl bg-slate-50 border border-slate-100 p-3"><p class="text-[11px] text-slate-400">' + esc(label) + '</p><p class="text-base font-bold tabular text-slate-800 mt-0.5">' + val + '</p>' + (sub ? '<p class="text-[10px] text-slate-400 mt-0.5">' + esc(sub) + '</p>' : '') + '</div>'; };
    body.innerHTML = '<div class="flex items-start justify-between gap-3 mb-4"><div class="min-w-0"><h3 class="font-bold text-slate-800 text-base leading-snug">價格歷史</h3><p class="text-xs text-slate-500 mt-1">' + esc(s.product || it.name) + '</p></div><button class="' + CLS.iconBtn + '" onclick="modalStack[modalStack.length-1].close()" aria-label="關閉"><i class="fa-solid fa-xmark"></i></button></div>' +
        '<div class="grid grid-cols-2 md:grid-cols-4 gap-3">' + tileH('目前價格', s.currentPrice === null ? '—' : money(s.currentPrice), s.isCurrentlyLowest === true ? '為 ECPRO 紀錄中的最低價' : '') +
        tileH('紀錄中最低', s.lowestPrice === null ? '—' : money(s.lowestPrice), s.lowestPriceDate || '') + tileH('紀錄中最高', s.highestPrice === null ? '—' : money(s.highestPrice), '') + tileH('紀錄筆數', num(s.records, 0), '') + '</div>' +
        (d.history.length ? '<div class="h-56 mt-4"><canvas id="shHistChart"></canvas></div>' : '<p class="text-sm text-slate-400 text-center py-8">ECPRO 沒有這項商品的歷史價格紀錄點。</p>') +
        '<p class="text-[11px] text-slate-400 mt-3 leading-relaxed">歷史價格是 ECPRO 取得價格時留下的紀錄點，並非每天都有紀錄。' + (d.inStock === false ? '庫存狀態：ECPRO 標示目前無庫存。' : '') + '</p>' +
        '<div class="flex items-center justify-between mt-3 pt-3 border-t border-slate-100 text-[11px] text-slate-400"><span>來源：<a href="' + SH_SOURCE_URL + '" target="_blank" rel="noopener noreferrer" class="text-blue-600 hover:underline">ECPRO 電商博士</a>・查詢時間 ' + esc(fmtDateTime(d.meta.queriedAt)) + '</span>' + (safeUrl(s.buyUrl) ? '<a href="' + esc(s.buyUrl) + '" target="_blank" rel="noopener noreferrer" class="text-xs font-semibold text-blue-600 hover:underline">前往商品頁 <i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i></a>' : '') + '</div>';
    if (d.history.length) {
        makeChart('shHist', 'shHistChart', {
            type: 'line',
            data: { labels: d.history.map(function (h) { return h.date; }), datasets: [{ data: d.history.map(function (h) { return h.price; }), borderColor: '#2563EB', backgroundColor: 'rgba(37,99,235,0.08)', fill: true, tension: 0.2, pointRadius: 3 }] },
            options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: function (c) { return money(c.parsed.y); } } } }, scales: { y: { ticks: { callback: function (v) { return 'NT$' + v; } } } } }
        });
    }
}

// ---------- 頁面 ----------
function shEcPage(main, res) {
    const hadResult = (SH.view === 'compare' ? SH.cmp : SH.result);
    SH.busy = false; SH.seq++;
    main.innerHTML = '<div class="fade-in space-y-6">' + demoBanner() +
        '<div class="card-base p-5"><form onsubmit="shEcSubmit(event)" class="grid grid-cols-2 md:grid-cols-12 gap-3 items-end"><div class="col-span-2 md:col-span-4"><label class="' + CLS.label + '">商品關鍵字</label><input id="shKw" required maxlength="60" value="' + esc(SH.keyword) + '" placeholder="例如：藍牙喇叭" class="' + CLS.input + '"></div>' +
        '<div class="col-span-1 md:col-span-2"><label class="' + CLS.label + '">最高價格 (NT$，選填)</label><input id="shMax" type="number" min="1" step="1" value="' + esc(SH.maxPrice) + '" class="' + CLS.input + '"></div>' +
        '<div class="col-span-1 md:col-span-2"><label class="' + CLS.label + '">排序</label><select id="shSort" onchange="shEcSort()" class="' + CLS.input + '">' + [['total_asc', '價格低→高'], ['total_desc', '價格高→低'], ['platform', '平台名稱']].map(function (o) { return '<option value="' + o[0] + '"' + (SH.sort === o[0] || (o[0] === 'total_asc' && SH.sort === 'price_asc') ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></div>' +
        '<div class="col-span-1 md:col-span-2"><button type="submit" id="shBtnSearch" class="' + CLS.btnPrimary + ' w-full"><i class="fa-solid fa-magnifying-glass"></i>搜尋</button></div>' +
        '<div class="col-span-1 md:col-span-2"><button type="button" id="shBtnCompare" onclick="shEcRun(\'compare\')" class="' + CLS.btnGreen + ' w-full" title="使用 ECPRO 的跨通路比價（compare）"><i class="fa-solid fa-scale-balanced"></i>跨通路比價</button></div></form>' +
        '<div class="flex flex-wrap items-center gap-1.5 mt-3"><span class="text-[11px] text-slate-400">試試看：</span>' + SH_EXAMPLES.map(function (k) { return '<button type="button" onclick="shEcExample(\'' + esc(k) + '\')" class="px-2.5 py-1 rounded-full bg-slate-50 hover:bg-blue-50 border border-slate-200 text-[11px] font-medium text-slate-600 hover:text-blue-600">' + esc(k) + '</button>'; }).join('') +
        '<span class="text-[11px] text-slate-400 ml-1">「搜尋」列出價格由低到高的商品；「跨通路比價」比較 momo、PChome、品牌官網各通路的最低價。</span></div></div>' +
        '<div id="shResults"></div>' +
        '<div class="grid grid-cols-1 xl:grid-cols-2 gap-6">' + cmpFavoritesCard(res[1].items, 'product') + cmpManualCard(res[0].items, 'product', '我的手動商品報價') + '</div>' +
        shAttribution() + '</div>';
    shEcRender();
    // 從別頁回來或收藏後重新渲染：以相同條件靜默更新一次（後端有 5 分鐘快取），讓收藏愛心與資料保持正確
    if (hadResult && SH.keyword) shEcRun(SH.view, true);
}
