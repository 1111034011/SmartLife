'use strict';
// 07. 網購商品比價（同時提供比價頁共用的小工具：來源標示、收藏、手動項目）
// 商品資料來源：後端 provider（demo 示範資料或使用者設定的 HTTP JSON API）＋使用者手動輸入的項目。

const CMP = { items: {} };   // 目前畫面上的搜尋結果，供收藏按鈕查詢
const SH = { keyword: '', maxPrice: '', sort: 'total_asc', result: null, error: '' };

function safeUrl(u) { return /^https?:\/\/[^\s]+$/i.test(u || '') ? u : ''; }

function cmpSourceBadge(it) {
    if (it.via === 'manual') return '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 border border-blue-200 text-blue-700 text-[11px] font-bold"><i class="fa-solid fa-pen-to-square text-[9px]"></i>手動輸入</span>';
    if (it.isDemo) return demoBadge();
    if (it.via === 'tdx' || (it.source && String(it.source).indexOf('TDX') !== -1)) {
        return '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold"><i class="fa-solid fa-train text-[9px]"></i>交通部 TDX</span>';
    }
    return '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold"><i class="fa-solid fa-plug text-[9px]"></i>API 資料</span>';
}
function cmpFavBtn(it) {
    CMP.items[it.id] = it;
    return '<button onclick="cmpToggleFav(this,\'' + it.id + '\')" title="' + (it.favoriteId ? '取消收藏' : '加入收藏') + '" class="p-2 rounded-lg ' + (it.favoriteId ? 'text-red-500 bg-red-50' : 'text-slate-400 hover:text-red-500 hover:bg-red-50') + ' transition-colors"><i class="fa-' + (it.favoriteId ? 'solid' : 'regular') + ' fa-heart"></i></button>';
}
function cmpLink(it, label) {
    const u = safeUrl(it.url);
    return u ? '<a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer" class="text-xs font-semibold text-blue-600 hover:underline">' + esc(label || '前往查看') + ' <i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i></a>' : '';
}
function cmpFavPayload(it) {
    let detail = '';
    if (it.kind === 'product' && it.via === 'ecpro') detail = it.platform + (it.listPrice && it.listPrice > it.price ? '・原價 ' + money(it.listPrice) : '');
    else if (it.kind === 'product') detail = '運費 ' + money(it.shipping) + (it.promo ? '・' + it.promo : '');
    else if (it.kind === 'hotel') detail = it.city + '・' + it.checkIn + ' 起 ' + it.nights + ' 晚・' + it.guests + ' 人';
    else detail = it.origin + ' → ' + it.destination + '・' + it.date + ' ' + (it.departTime || '');
    return {
        kind: it.kind, itemId: it.id, title: it.kind === 'transport' ? it.carrier : it.name, platform: it.platform || it.mode || '', total: it.total, detail: detail,
        url: (safeUrl(it.url) || '').length <= 500 ? safeUrl(it.url) : '', source: it.source || '', updatedAt: it.updatedAt || '', isDemo: !!it.isDemo
    };
}
async function cmpToggleFav(btn, id) {
    const it = CMP.items[id];
    if (!it) return;
    await withBusy(btn, async function () {
        if (it.favoriteId) {
            if (await runAction(function () { return api('DELETE', '/api/favorites/' + it.favoriteId); }, '已取消收藏')) { refreshPage(); reloadFavQuietly(); }
        } else {
            if (await runAction(function () { return api('POST', '/api/favorites', cmpFavPayload(it)); }, '已加入收藏（價格為收藏當下的快照）')) { refreshPage(); }
        }
    });
}
function reloadFavQuietly() { /* 儀表板於進入時才讀取收藏，無需額外處理 */ }

// 收藏清單（商品／住宿／交通共用）
function cmpFavoritesCard(items, kind) {
    const body = items.length
        ? '<div class="space-y-2">' + items.map(function (f) {
            const reached = f.targetPrice !== null && f.total <= f.targetPrice;
            return '<div class="p-3 rounded-xl bg-slate-50 border border-slate-100"><div class="flex items-start justify-between gap-2"><div class="min-w-0"><p class="text-sm font-semibold text-slate-800 truncate">' + esc(f.title) + '</p><p class="text-xs text-slate-400 truncate">' + esc(f.platform) + (f.detail ? '・' + esc(f.detail) : '') + '</p></div><div class="text-right shrink-0"><p class="text-sm font-bold text-emerald-600 tabular">' + money(f.total) + '</p><p class="text-[10px] text-slate-400">收藏時價格</p></div></div>' +
                '<div class="flex flex-wrap items-center justify-between gap-2 mt-2"><div class="flex items-center gap-1.5">' + (f.isDemo ? demoBadge() : '') + '<span class="text-[11px] text-slate-400">' + esc(f.source) + '</span>' + (f.targetPrice !== null ? '<span class="text-[11px] font-semibold px-2 py-0.5 rounded-full ' + (reached ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500') + '">目標 ' + money(f.targetPrice) + (reached ? '（收藏價已達標）' : '') + '</span>' : '') + '</div>' +
                '<div class="flex items-center gap-1">' + cmpLink(f, '查看') + '<button class="' + CLS.iconBtn + '" onclick="cmpSetTarget(\'' + f.id + '\')" title="設定目標價"><i class="fa-solid fa-bullseye text-xs"></i></button><button class="' + CLS.iconBtnDanger + '" onclick="cmpRemoveFav(\'' + f.id + '\')" title="取消收藏"><i class="fa-solid fa-xmark"></i></button></div></div></div>';
        }).join('') + '</div>'
        : emptyHtml('fa-heart', '還沒有收藏', '搜尋後點擊愛心即可收藏；收藏會記下當下的價格與來源。');
    CMP.favs = (CMP.favs || {});
    items.forEach(function (f) { CMP.favs[f.id] = f; });
    return '<div class="card-base p-6"><h3 class="font-bold text-slate-800 text-base mb-1">我的收藏</h3><p class="text-xs text-slate-400 mb-4">收藏顯示的是收藏當下的價格快照，不會自動更新；請重新搜尋取得最新價格。</p>' + body + '</div>';
}
function cmpSetTarget(id) {
    const f = CMP.favs[id];
    if (!f) return;
    formModal({
        title: '設定目標價', subtitle: f.title, values: { targetPrice: f.targetPrice === null ? '' : f.targetPrice },
        fields: [{ name: 'targetPrice', label: '目標價 (NT$)', type: 'number', min: 0, hint: '留空代表不設定。收藏價格 ≤ 目標價時會標示達標。' }],
        onSubmit: async function (v) { await api('PUT', '/api/favorites/' + id, { targetPrice: v.targetPrice }); showToast('已更新目標價'); refreshPage(); }
    });
}
async function cmpRemoveFav(id) {
    if (await runAction(function () { return api('DELETE', '/api/favorites/' + id); }, '已取消收藏')) refreshPage();
}

// 手動項目清單與表單（kind: product | hotel | transport）
function cmpManualCard(items, kind, title) {
    CMP.manual = CMP.manual || {};
    items.forEach(function (m) { CMP.manual[m.id] = m; });
    const sub = function (m) {
        if (kind === 'product') return esc(m.platform) + '・商品價 ' + money(m.price) + '＋運費 ' + money(m.shipping);
        if (kind === 'hotel') return esc(m.city) + '・' + esc(m.platform) + '・每晚 ' + money(m.pricePerNight);
        return esc(m.origin) + ' → ' + esc(m.destination) + '・' + esc(m.mode) + '・每人 ' + money(m.pricePerPerson);
    };
    const body = items.length
        ? '<div class="space-y-2">' + items.map(function (m) {
            return '<div class="flex items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 border border-slate-100"><div class="min-w-0"><p class="text-sm font-semibold text-slate-800 truncate">' + esc(m.name || m.carrier) + '</p><p class="text-xs text-slate-400 truncate">' + sub(m) + '</p></div><div class="flex items-center gap-1 shrink-0"><button class="' + CLS.iconBtn + '" onclick="cmpEditManual(\'' + m.id + '\')" title="編輯"><i class="fa-solid fa-pen"></i></button><button class="' + CLS.iconBtnDanger + '" onclick="cmpDeleteManual(\'' + m.id + '\')" title="刪除"><i class="fa-solid fa-trash"></i></button></div></div>';
        }).join('') + '</div>'
        : emptyHtml('fa-pen-to-square', '還沒有手動項目', '看到店家或平台上的報價時可自行加入，之後搜尋同類條件時會一起比價。');
    return '<div class="card-base p-6"><div class="flex items-center justify-between mb-1"><h3 class="font-bold text-slate-800 text-base">' + esc(title) + '</h3><button onclick="cmpEditManual(null,\'' + kind + '\')" class="' + CLS.btnGhost + '"><i class="fa-solid fa-plus"></i>新增</button></div><p class="text-xs text-slate-400 mb-4">手動輸入的價格由你自行負責確認，搜尋結果會標示「手動輸入」。</p>' + body + '</div>';
}
function manualFields(kind) {
    const url = { name: 'url', label: '連結（選填）', type: 'url', maxlength: 500, placeholder: 'https://…' };
    const note = { name: 'note', label: '備註（選填）', type: 'text', maxlength: 100 };
    if (kind === 'product') return [
        { name: 'name', label: '商品名稱', type: 'text', required: true, maxlength: 80, hint: '搜尋關鍵字需包含在名稱中才會被比價帶出' },
        { name: 'platform', label: '平台或店家', type: 'text', required: true, maxlength: 30, half: true },
        { name: 'price', label: '商品價格 (NT$)', type: 'number', required: true, min: 1, half: true },
        { name: 'shipping', label: '運費 (NT$)', type: 'number', min: 0, half: true }, url, note];
    if (kind === 'hotel') return [
        { name: 'name', label: '住宿名稱', type: 'text', required: true, maxlength: 80 },
        { name: 'city', label: '目的地城市', type: 'text', required: true, maxlength: 20, half: true, placeholder: '例如：東京' },
        { name: 'platform', label: '訂房平台', type: 'text', required: true, maxlength: 30, half: true },
        { name: 'pricePerNight', label: '每晚房價 (NT$)', type: 'number', required: true, min: 1, half: true },
        { name: 'location', label: '位置說明', type: 'text', maxlength: 80, half: true },
        { name: 'conditions', label: '住宿條件（選填）', type: 'text', maxlength: 100 }, url, note];
    return [
        { name: 'carrier', label: '交通業者／班次', type: 'text', required: true, maxlength: 60 },
        { name: 'mode', label: '交通方式', type: 'select', options: App.options.transportModes.map(function (m) { return { value: m, label: m }; }), half: true },
        { name: 'pricePerPerson', label: '每人票價 (NT$)', type: 'number', required: true, min: 1, half: true },
        { name: 'origin', label: '出發地', type: 'text', required: true, maxlength: 20, half: true },
        { name: 'destination', label: '目的地', type: 'text', required: true, maxlength: 20, half: true },
        { name: 'departTime', label: '出發時間', type: 'time', half: true },
        { name: 'arriveTime', label: '抵達時間', type: 'time', half: true },
        { name: 'conditions', label: '票務條件（選填）', type: 'text', maxlength: 100 }, url, note];
}
function cmpEditManual(id, kind) {
    const cur = id ? CMP.manual[id] : null;
    kind = cur ? cur.kind : kind;
    formModal({
        title: (cur ? '編輯' : '新增') + '手動' + ({ product: '商品報價', hotel: '住宿報價', transport: '交通票價' })[kind],
        values: cur || (kind === 'product' ? { shipping: 0 } : kind === 'transport' ? { mode: '高鐵' } : {}),
        fields: manualFields(kind),
        onSubmit: async function (v) {
            const body = Object.assign({ kind: kind }, v);
            if (cur) await api('PUT', '/api/manual-items/' + id, body); else await api('POST', '/api/manual-items', body);
            showToast(cur ? '已更新' : '已新增手動項目');
            refreshPage();
        }
    });
}
async function cmpDeleteManual(id) {
    const m = CMP.manual[id];
    if (!m || !(await confirmDialog({ title: '刪除這個手動項目？', message: '「' + (m.name || m.carrier) + '」將被刪除。', confirmLabel: '刪除', danger: true }))) return;
    if (await runAction(function () { return api('DELETE', '/api/manual-items/' + id); }, '已刪除')) refreshPage();
}

// ---------- 商品頁 ----------
PAGES.shopping = async function (main, token) {
    const res = await Promise.all([api('GET', '/api/manual-items?kind=product'), api('GET', '/api/favorites?kind=product')]);
    if (App.providers.product.mode === 'ecpro') { if (isStale(token)) return; return shEcPage(main, res); }
    let result = null; SH.error = '';
    if (SH.keyword) {
        try { result = await api('GET', '/api/compare/products' + qs({ keyword: SH.keyword, maxPrice: SH.maxPrice, sort: SH.sort })); }
        catch (e) { SH.error = e.message; }
    }
    if (isStale(token)) return;
    CMP.items = {};
    const prov = App.providers.product;
    const chips = prov.isDemo ? '<div class="flex flex-wrap items-center gap-1.5 mt-3"><span class="text-[11px] text-slate-400">示範資料可搜尋：</span>' + App.providers.demoProductKeywords.map(function (k) {
        return '<button type="button" onclick="shSearch(\'' + esc(k) + '\')" class="px-2.5 py-1 rounded-full bg-slate-50 hover:bg-blue-50 border border-slate-200 text-[11px] font-medium text-slate-600 hover:text-blue-600">' + esc(k) + '</button>';
    }).join('') + '</div>' : '';

    let resultHtml = '';
    if (SH.error) resultHtml = '<div class="px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-600">' + esc(SH.error) + '</div>';
    else if (result) {
        const items = result.items;
        resultHtml = sourceBanner(result.meta, '資料時間') + (prov.note ? '<p class="text-xs text-amber-600 mt-2">' + esc(prov.note) + '</p>' : '') +
            '<div class="flex items-center justify-between mt-4 mb-3"><h3 class="font-bold text-slate-800">搜尋結果（' + result.count + ' 筆）</h3><p class="text-xs text-slate-400">總價 = 商品價 + 運費</p></div>' +
            (items.length ? '<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">' + items.map(function (it, i) {
                return '<div class="card-base p-4 ' + (i === 0 && sh_sortedByTotal() ? 'ring-2 ring-emerald-300' : '') + '"><div class="flex items-start justify-between gap-2"><div class="min-w-0"><p class="text-sm font-bold text-slate-800 leading-snug">' + esc(it.name) + '</p><p class="text-xs text-slate-500 mt-1"><i class="fa-solid fa-store mr-1 text-slate-400"></i>' + esc(it.platform) + '</p></div>' + cmpFavBtn(it) + '</div>' +
                    '<div class="mt-3 flex items-end justify-between"><div><p class="text-[11px] text-slate-400">含運總價</p><p class="text-xl font-bold text-emerald-600 tabular">' + money(it.total) + '</p></div><p class="text-xs text-slate-500 text-right">商品 ' + money(it.price) + '<br>運費 ' + (it.shipping === null ? '未提供（未計入）' : it.shipping ? money(it.shipping) : '免運') + '</p></div>' +
                    (it.promo ? '<p class="text-xs text-amber-700 bg-amber-50 rounded-lg px-2.5 py-1.5 mt-3">' + esc(it.promo) + '</p>' : '') +
                    '<div class="flex items-center justify-between gap-2 mt-3 pt-3 border-t border-slate-100"><div class="flex flex-col gap-1">' + cmpSourceBadge(it) + '<span class="text-[10px] text-slate-400">更新 ' + esc(fmtDateTime(it.updatedAt)) + '</span></div>' + cmpLink(it, it.via === 'provider' && it.isDemo ? '前往平台搜尋' : '前往查看') + '</div></div>';
            }).join('') + '</div>'
            : emptyHtml('fa-box-open', '找不到符合條件的商品', result.meta.providerError ? '外部資料來源目前無法使用，請稍後再試，或手動新增報價。' : (prov.isDemo ? '示範資料只包含少數關鍵字（見上方範例），也可以放寬價格上限或自行新增手動報價。' : '換個關鍵字或放寬價格上限試試。')));
    } else resultHtml = '<div class="card-base">' + emptyHtml('fa-magnifying-glass', '輸入商品關鍵字開始比價', prov.isDemo ? '目前使用示範資料，結果會明確標示為「示範資料」，價格非即時。' : '資料來自你設定的商品 API 與手動輸入的項目。') + '</div>';

    main.innerHTML = '<div class="fade-in space-y-6">' + demoBanner() +
        '<div class="card-base p-5"><form onsubmit="shSubmit(event)" class="grid grid-cols-2 md:grid-cols-12 gap-3 items-end"><div class="col-span-2 md:col-span-5"><label class="' + CLS.label + '">商品關鍵字</label><input id="shKw" required maxlength="60" value="' + esc(SH.keyword) + '" placeholder="例如：降噪耳機" class="' + CLS.input + '"></div>' +
        '<div class="col-span-1 md:col-span-3"><label class="' + CLS.label + '">總價上限 (NT$，選填)</label><input id="shMax" type="number" min="1" step="any" value="' + esc(SH.maxPrice) + '" class="' + CLS.input + '"></div>' +
        '<div class="col-span-1 md:col-span-2"><label class="' + CLS.label + '">排序</label><select id="shSort" class="' + CLS.input + '">' + [['total_asc', '總價低→高'], ['total_desc', '總價高→低'], ['price_asc', '商品價低→高'], ['platform', '平台名稱']].map(function (o) { return '<option value="' + o[0] + '"' + (SH.sort === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></div>' +
        '<div class="col-span-2 md:col-span-2"><button type="submit" class="' + CLS.btnPrimary + ' w-full"><i class="fa-solid fa-magnifying-glass"></i>比價</button></div></form>' + chips + '</div>' +
        '<div id="shResults">' + resultHtml + '</div>' +
        '<div class="grid grid-cols-1 xl:grid-cols-2 gap-6">' + cmpFavoritesCard(res[1].items, 'product') + cmpManualCard(res[0].items, 'product', '我的手動商品報價') + '</div></div>';
};
function sh_sortedByTotal() { return SH.sort === 'total_asc'; }
function shSubmit(e) {
    e.preventDefault();
    SH.keyword = document.getElementById('shKw').value.trim();
    SH.maxPrice = document.getElementById('shMax').value;
    SH.sort = document.getElementById('shSort').value;
    if (!SH.keyword) { showToast('請輸入商品關鍵字', 'warning'); return; }
    refreshPage();
}
function shSearch(k) { SH.keyword = k; refreshPage(); }
