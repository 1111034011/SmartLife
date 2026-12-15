'use strict';
// 09. 餐點預算篩選／附近餐廳抽選
// - Google Places：附近餐廳搜尋＋轉盤（結果只在前端記憶體，不寫入資料庫）
// - 菜單價格篩選：使用者自行維護（含來源與確認日期）的餐點資料

const MS = {
    // 菜單價格篩選（既有）
    budget: '', diet: 'all', q: '', items: [],
    // Google Places（session only）
    place: {
        location: '', keyword: '', diet: 'all', priceLevel: 'all', mealBudget: '',
        loading: false, searched: false, error: '', result: null, notices: [],
        candidates: [],          // 轉盤候選（與本次搜尋結果同步）
        winner: null,            // 中選餐廳
        spinning: false,
        rotation: 0
    }
};

const PL_COLORS = ['#2563EB', '#10B981', '#F59E0B', '#8B5CF6', '#06B6D4', '#EC4899', '#6366F1', '#EF4444', '#84CC16', '#F97316', '#0EA5E9', '#D946EF'];

PAGES.meals = async function (main, token) {
    // ----- 菜單價格篩選資料 -----
    let r, err = '';
    try { r = await api('GET', '/api/meals' + qs({ budget: MS.budget, diet: MS.diet === 'all' ? '' : MS.diet, q: MS.q })); }
    catch (e) {
        if (e.code !== 'VALIDATION_ERROR') throw e;
        err = e.message; MS.budget = '';
        r = await api('GET', '/api/meals' + qs({ diet: MS.diet === 'all' ? '' : MS.diet, q: MS.q }));
    }
    if (isStale(token)) return;
    MS.items = r.items;

    const diets = ['all'].concat(App.options.diets);
    const dietColor = { '葷食': 'bg-orange-50 text-orange-600', '素食': 'bg-emerald-50 text-emerald-600', '健康輕食': 'bg-cyan-50 text-cyan-600', '高蛋白': 'bg-violet-50 text-violet-600' };
    const placesCfg = App.places || { configured: false };
    const priceOpts = (App.options && App.options.placePriceLevels) || [];

    // ========== A. Google 附近餐廳 ==========
    const pl = MS.place;
    const placeForm = '<form id="plForm" onsubmit="plSearch(event)" class="grid grid-cols-2 md:grid-cols-12 gap-3 items-end">' +
        '<div class="col-span-2 md:col-span-4"><label class="' + CLS.label + '">搜尋地點／地址 <span class="text-red-400">*</span></label>' +
        '<input id="plLoc" required maxlength="120" value="' + esc(pl.location) + '" placeholder="例如：台中科技大學、台中市北區" class="' + CLS.input + '"></div>' +
        '<div class="col-span-1 md:col-span-3"><label class="' + CLS.label + '">餐點或料理關鍵字</label>' +
        '<input id="plKw" maxlength="60" value="' + esc(pl.keyword) + '" placeholder="例如：素食、便當、火鍋" class="' + CLS.input + '"></div>' +
        '<div class="col-span-1 md:col-span-2"><label class="' + CLS.label + '">飲食偏好</label>' +
        '<select id="plDiet" class="' + CLS.input + '">' + diets.map(function (d) {
            return '<option value="' + esc(d) + '"' + (pl.diet === d ? ' selected' : '') + '>' + (d === 'all' ? '不限' : esc(d)) + '</option>';
        }).join('') + '</select></div>' +
        '<div class="col-span-1 md:col-span-3"><label class="' + CLS.label + '">店家價格等級</label>' +
        '<select id="plPrice" class="' + CLS.input + '"><option value="all"' + (pl.priceLevel === 'all' ? ' selected' : '') + '>不限（店家等級）</option>' +
        priceOpts.map(function (p) {
            return '<option value="' + esc(p.code) + '"' + (pl.priceLevel === p.code ? ' selected' : '') + '>' + esc(p.label) + '</option>';
        }).join('') + '</select></div>' +
        '<div class="col-span-1 md:col-span-3"><label class="' + CLS.label + '">單餐預算參考 (NT$)</label>' +
        '<input id="plMealBudget" type="number" min="1" step="any" value="' + esc(pl.mealBudget) + '" placeholder="選填，例如 100" class="' + CLS.input + '"></div>' +
        '<div class="col-span-2 md:col-span-9 flex flex-wrap gap-2">' +
        '<button type="submit" id="plSearchBtn" class="' + CLS.btnPrimary + '"' + (pl.loading ? ' disabled' : '') + '>' +
        '<i class="fa-solid ' + (pl.loading ? 'fa-spinner fa-spin' : 'fa-magnifying-glass') + '"></i>' + (pl.loading ? '搜尋中…' : '搜尋附近餐廳') + '</button>' +
        '<button type="button" onclick="plClear()" class="' + CLS.btnGhost + '"' + (pl.loading ? ' disabled' : '') + '><i class="fa-solid fa-eraser"></i>清除條件</button></div></form>' +
        '<p class="text-[11px] text-slate-400 mt-3 leading-relaxed">Google Places 回傳的是<strong class="text-slate-600">餐廳店家資料與整體價格等級（$～$$$$）</strong>，不是單一道餐點價格。' +
        '若你填了單餐預算，系統<strong class="text-slate-600">不會</strong>用店家等級假裝成餐點價格。搜尋結果只保留在本次畫面，不會寫入資料庫。</p>' +
        (!placesCfg.configured
            ? '<div class="mt-3 px-3 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">尚未設定 <code>GOOGLE_PLACES_API_KEY</code>。請在 Google Cloud 啟用 Places API (New)、設定帳單並建立金鑰後填入 <code>.env</code>，再重啟伺服器。</div>'
            : (placesCfg.note ? '<div class="mt-3 px-3 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">' + esc(placesCfg.note) + '</div>' : ''));

    let placeResults = '';
    if (pl.loading) {
        placeResults = '<div class="card-base p-10 text-center"><i class="fa-solid fa-spinner fa-spin text-2xl text-blue-500 mb-3"></i>' +
            '<p class="text-sm font-semibold text-slate-700">正在透過 Google Places 搜尋附近餐廳…</p></div>';
    } else if (pl.error) {
        placeResults = '<div class="px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-600">' + esc(pl.error) + '</div>';
    } else if (pl.searched && pl.result) {
        const items = pl.result.items || [];
        const notices = (pl.notices || []).concat(pl.result.notices || []);
        placeResults =
            (notices.length ? '<ul class="space-y-1 mb-3">' + notices.map(function (n) {
                return '<li class="px-3 py-2 rounded-lg bg-amber-50 border border-amber-100 text-xs text-amber-800">' + esc(n) + '</li>';
            }).join('') + '</ul>' : '') +
            (pl.result.meta && pl.result.meta.priceLevelNote && pl.mealBudget
                ? '<div class="mb-3 px-3 py-2 rounded-lg bg-slate-50 border border-slate-100 text-xs text-slate-600">' + esc(pl.result.meta.priceLevelNote) + '</div>'
                : '') +
            '<div class="flex flex-wrap items-center justify-between gap-2 mb-3">' +
            '<h4 class="font-bold text-slate-800 text-sm">附近餐廳結果（' + items.length + ' 家）</h4>' +
            '<p class="text-[11px] text-slate-400">來源：Google Places・查詢時間 ' + esc(fmtDateTime(pl.result.meta && pl.result.meta.queriedAt)) + '</p></div>' +
            (items.length
                ? '<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">' + items.map(plCard).join('') + '</div>'
                : emptyHtml('fa-store', '沒有找到餐廳', '請調整地點、關鍵字或放寬店家價格等級。本站不會用假資料冒充搜尋結果。')) +
            '<div class="mt-4 flex flex-wrap items-center gap-3 px-3 py-2 rounded-xl bg-slate-50 border border-slate-100">' +
            '<img src="https://maps.gstatic.com/mapfiles/api-3/images/google_white2.png" alt="Google" class="h-4 opacity-80" onerror="this.style.display=\'none\'">' +
            '<span class="text-[11px] text-slate-500">Google Maps 內容・' + esc((pl.result.meta && pl.result.meta.attribution) || '資料來自 Google Places') + '</span></div>';
    } else {
        placeResults = '<div class="card-base">' + emptyHtml('fa-map-location-dot', '輸入地點搜尋附近餐廳',
            placesCfg.configured
                ? '填寫地點後可搜尋 Google Places 的餐廳資料，並用下方轉盤隨機抽選。'
                : '請先設定後端 GOOGLE_PLACES_API_KEY，才能搜尋真實餐廳資料。') + '</div>';
    }

    const wheelHtml = plWheelSection();

    // ========== B. 菜單價格篩選 ==========
    const filters = '<div class="card-base p-5"><div class="grid grid-cols-2 md:grid-cols-12 gap-3 items-end"><div class="col-span-1 md:col-span-3"><label class="' + CLS.label + '">每餐預算上限 (NT$)</label><input id="mlBudget" type="number" min="1" step="any" value="' + esc(MS.budget) + '" placeholder="例如 120" class="' + CLS.input + '"></div>' +
        '<div class="col-span-1 md:col-span-4"><label class="' + CLS.label + '">關鍵字（餐點或店家）</label><input id="mlQ" value="' + esc(MS.q) + '" maxlength="40" class="' + CLS.input + '"></div>' +
        '<div class="col-span-2 md:col-span-3"><label class="' + CLS.label + '">飲食類別</label><select id="mlDiet" class="' + CLS.input + '">' + diets.map(function (d) { return '<option value="' + esc(d) + '"' + (MS.diet === d ? ' selected' : '') + '>' + (d === 'all' ? '全部' : esc(d)) + '</option>'; }).join('') + '</select></div>' +
        '<div class="col-span-2 md:col-span-2"><button onclick="mlApply()" class="' + CLS.btnPrimary + ' w-full"><i class="fa-solid fa-filter"></i>篩選</button></div></div>' +
        '<div class="flex flex-wrap gap-1.5 mt-3"><span class="text-[11px] text-slate-400 mr-1 self-center">快速預算：</span>' + [80, 100, 150, 200].map(function (b) { return '<button type="button" onclick="mlBudget(' + b + ')" class="px-2.5 py-1 rounded-full border text-[11px] font-medium ' + (Number(MS.budget) === b ? 'bg-blue-600 border-blue-600 text-white' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-blue-50') + '">≤ ' + b + '</button>'; }).join('') +
        '<button type="button" onclick="mlClear()" class="px-2.5 py-1 rounded-full border border-slate-200 text-[11px] text-slate-500 hover:bg-slate-50">清除</button></div></div>';

    let list;
    if (!r.totalCount) {
        list = '<div class="card-base">' + emptyHtml('fa-bowl-food', '還沒有任何菜單資料', '這區是你自行維護、具有來源與確認日期的餐點價格，與上方 Google 餐廳搜尋分開。', '<button onclick="mlEdit()" class="' + CLS.btnPrimary + '">新增餐點</button>' + (App.demoLoaded ? '' : '<button onclick="loadDemoData()" class="' + CLS.btnGhost + '">載入示範資料</button>')) + '</div>';
    } else if (!r.items.length) {
        list = '<div class="card-base">' + emptyHtml('fa-magnifying-glass', '沒有符合條件的餐點', '共有 ' + r.totalCount + ' 筆菜單資料，但沒有符合目前的預算、飲食類別與關鍵字。', '<button onclick="mlClear()" class="' + CLS.btnGhost + '">清除篩選</button>') + '</div>';
    } else {
        list = '<div class="flex flex-wrap items-center justify-between gap-2"><h3 class="font-bold text-slate-800">符合預算的菜單（' + r.count + ' / ' + r.totalCount + ' 筆）</h3>' + (r.stats ? '<p class="text-xs text-slate-400">價格範圍 ' + money(r.stats.min) + ' ～ ' + money(r.stats.max) + '・平均 ' + money(r.stats.avg) + '</p>' : '') + '</div>' +
            '<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">' + r.items.map(function (m) {
                return '<div class="card-base p-4"><div class="flex items-start justify-between gap-2"><div class="min-w-0"><p class="text-sm font-bold text-slate-800 leading-snug">' + esc(m.name) + '</p><p class="text-xs text-slate-500 mt-1"><i class="fa-solid fa-location-dot mr-1 text-slate-400"></i>' + esc(m.location) + '</p></div><p class="text-lg font-bold text-emerald-600 tabular shrink-0">' + money(m.price) + '</p></div>' +
                    '<div class="flex flex-wrap items-center gap-1.5 mt-3"><span class="text-[11px] font-bold px-2 py-0.5 rounded-md ' + (dietColor[m.diet] || 'bg-slate-100 text-slate-600') + '">' + esc(m.diet) + '</span>' + (m.demo ? demoBadge() : '<span class="text-[11px] font-bold px-2 py-0.5 rounded-md bg-blue-50 text-blue-700">自行輸入</span>') + '</div>' +
                    '<p class="text-[10px] text-slate-400 mt-2">來源：' + esc(m.source) + '・價格確認日 ' + esc(m.verifiedDate) + '（實際價格以店家為準）</p>' +
                    '<div class="flex items-center justify-between gap-2 mt-3 pt-3 border-t border-slate-100"><button onclick="mlRecord(this,\'' + m.id + '\')" class="' + CLS.btnGreen + '"><i class="fa-solid fa-receipt"></i>記為今日餐費</button><div><button class="' + CLS.iconBtn + '" onclick="mlEdit(\'' + m.id + '\')" title="編輯"><i class="fa-solid fa-pen"></i></button><button class="' + CLS.iconBtnDanger + '" onclick="mlDelete(\'' + m.id + '\')" title="刪除"><i class="fa-solid fa-trash"></i></button></div></div></div>';
            }).join('') + '</div>';
    }

    main.innerHTML = '<div class="fade-in space-y-8">' + demoBanner() +
        // Section A
        '<section class="space-y-4">' +
        '<div><h3 class="text-base font-bold text-slate-800">Google 附近餐廳搜尋與轉盤</h3>' +
        '<p class="text-xs text-slate-400 mt-1">資料來自 Google Places API（New）。只顯示店家資訊與整體價格等級，不會寫進資料庫或 CSV。</p></div>' +
        '<div class="card-base p-5">' + placeForm + '</div>' +
        '<div>' + placeResults + '</div>' +
        wheelHtml +
        '</section>' +
        // Section B
        '<section class="space-y-4 border-t border-slate-100 pt-6">' +
        '<div class="flex items-center justify-between gap-2"><div><h3 class="text-base font-bold text-slate-800">菜單價格篩選（自行維護）</h3>' +
        '<p class="text-xs text-slate-400 mt-1">與上方 Google 搜尋分開：只有你登錄、具來源與確認日期的餐點，才能用「每餐預算」精準篩選。</p></div>' +
        '<button onclick="mlEdit()" class="' + CLS.btnPrimary + ' shrink-0"><i class="fa-solid fa-plus"></i>新增餐點</button></div>' +
        (err ? '<div class="px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">' + esc(err) + '，已略過預算條件。</div>' : '') +
        filters + list +
        '</section></div>';

    const q = document.getElementById('mlQ');
    if (q) q.addEventListener('keydown', function (e) { if (e.key === 'Enter') mlApply(); });
};

function plCard(it) {
    const pl = it.priceLevel;
    const priceHtml = pl
        ? '<span class="text-[11px] font-bold px-2 py-0.5 rounded-md bg-amber-50 text-amber-700" title="店家整體價格等級，非單餐價格">店家等級 ' + esc(pl.symbols) + '（' + esc(pl.label) + '）</span>'
        : '<span class="text-[11px] text-slate-400">店家價格等級未提供</span>';
    const ratingHtml = it.rating != null
        ? '<span class="text-xs text-amber-600 font-semibold"><i class="fa-solid fa-star text-[10px]"></i> ' + esc(String(it.rating)) +
          (it.userRatingCount != null ? ' <span class="text-slate-400 font-normal">（' + esc(String(it.userRatingCount)) + '）</span>' : '') + '</span>'
        : '<span class="text-[11px] text-slate-400">評分未提供</span>';
    const maps = safeUrl(it.googleMapsUri);
    return '<div class="card-base p-4"><p class="text-sm font-bold text-slate-800 leading-snug">' + esc(it.name) + '</p>' +
        '<p class="text-xs text-slate-500 mt-1.5"><i class="fa-solid fa-location-dot mr-1 text-slate-400"></i>' + esc(it.address || '地址未提供') + '</p>' +
        '<div class="flex flex-wrap items-center gap-2 mt-3">' + priceHtml + ratingHtml + '</div>' +
        '<div class="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between gap-2">' +
        '<span class="text-[10px] text-slate-400">Google Places</span>' +
        (maps ? '<a href="' + esc(maps) + '" target="_blank" rel="noopener noreferrer" class="text-xs font-semibold text-blue-600 hover:underline">在 Google 地圖查看 <i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i></a>' : '<span class="text-[11px] text-slate-400">無地圖連結</span>') +
        '</div></div>';
}

function plWheelSection() {
    const pl = MS.place;
    const cands = pl.candidates || [];
    const n = cands.length;
    const canSpin = n >= 2 && !pl.spinning && !pl.loading;
    let tip = '';
    if (!pl.searched) tip = '搜尋成功後，餐廳會自動加入轉盤候選。';
    else if (n === 0) tip = '目前沒有候選餐廳。請先成功搜尋，或上一次搜尋沒有結果（舊候選已清空）。';
    else if (n === 1) tip = '目前只有 1 家餐廳，轉盤需要至少 2 家才能抽選。你仍可在上方查看結果。';
    else tip = '候選 ' + n + ' 家（僅含本次 Google Places 搜尋結果，不含範例或假資料）。';

    const labels = cands.map(function (c, i) {
        const name = (c.name || '餐廳').slice(0, 10);
        return { name: name, color: PL_COLORS[i % PL_COLORS.length] };
    });
    let gradient = '#e2e8f0';
    if (n >= 2) {
        const seg = 100 / n;
        gradient = 'conic-gradient(from -90deg,' + labels.map(function (l, i) {
            const a = (i * seg).toFixed(2);
            const b = ((i + 1) * seg).toFixed(2);
            return l.color + ' ' + a + '% ' + b + '%';
        }).join(',') + ')';
    }

    const legend = n
        ? '<div class="flex flex-wrap gap-1.5 justify-center mt-3">' + cands.map(function (c, i) {
            return '<span class="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-md bg-white border border-slate-200"><span class="w-2 h-2 rounded-full" style="background:' + PL_COLORS[i % PL_COLORS.length] + '"></span>' + esc((c.name || '').slice(0, 14)) + '</span>';
        }).join('') + '</div>'
        : '';

    const winner = pl.winner;
    const winnerHtml = winner
        ? '<div class="mt-4 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-center">' +
          '<p class="text-[11px] text-emerald-700 font-semibold">抽選結果</p>' +
          '<p class="text-lg font-bold text-slate-800 mt-1">' + esc(winner.name) + '</p>' +
          '<p class="text-xs text-slate-500 mt-1">' + esc(winner.address || '') + '</p>' +
          (safeUrl(winner.googleMapsUri)
              ? '<a href="' + esc(safeUrl(winner.googleMapsUri)) + '" target="_blank" rel="noopener noreferrer" class="inline-block mt-2 text-xs font-semibold text-blue-600 hover:underline">在 Google 地圖查看</a>'
              : '') +
          '</div>'
        : '';

    return '<div class="card-base p-5">' +
        '<div class="flex flex-wrap items-start justify-between gap-2 mb-3"><div><h4 class="font-bold text-slate-800">隨機轉盤抽選</h4>' +
        '<p class="text-[11px] text-slate-400 mt-0.5">' + esc(tip) + '</p></div></div>' +
        '<div class="flex flex-col items-center">' +
        '<div class="relative w-64 h-64 sm:w-72 sm:h-72">' +
        '<div class="absolute left-1/2 -top-1 -translate-x-1/2 z-10 w-0 h-0 border-l-[10px] border-r-[10px] border-t-[16px] border-l-transparent border-r-transparent border-t-blue-600"></div>' +
        '<div id="plWheel" class="w-full h-full rounded-full border-4 border-white shadow-inner transition-transform" style="background:' + gradient + '; transform: rotate(' + (pl.rotation || 0) + 'deg);' + (pl.spinning ? ' transition-duration: 4s; transition-timing-function: cubic-bezier(0.12, 0.75, 0.12, 1);' : ' transition-duration: 0s;') + '">' +
        (n >= 2 ? labels.map(function (l, i) {
            const seg = 360 / n;
            const mid = -90 + i * seg + seg / 2;
            return '<span class="absolute left-1/2 top-1/2 text-[9px] sm:text-[10px] font-bold text-white drop-shadow pointer-events-none max-w-[4.5rem] truncate text-center" style="transform: translate(-50%,-50%) rotate(' + mid + 'deg) translateY(-5.2rem) rotate(' + (-mid) + 'deg);">' + esc(l.name) + '</span>';
        }).join('') : '<div class="absolute inset-0 flex items-center justify-center text-xs text-slate-400">尚無候選</div>') +
        '<div class="absolute left-1/2 top-1/2 w-8 h-8 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow border border-slate-200"></div>' +
        '</div></div>' + legend +
        '<div class="flex flex-wrap gap-2 justify-center mt-4">' +
        '<button type="button" onclick="plSpin()" class="' + CLS.btnPrimary + '"' + (canSpin ? '' : ' disabled') + '><i class="fa-solid fa-dice"></i>' + (pl.spinning ? '抽選中…' : (winner ? '重新抽選' : '開始抽選')) + '</button>' +
        '<button type="button" onclick="plRemoveWinner()" class="' + CLS.btnGhost + '"' + (winner && !pl.spinning ? '' : ' disabled') + '><i class="fa-solid fa-user-minus"></i>移除中選後再抽</button>' +
        '</div>' + winnerHtml +
        '</div></div>';
}

async function plSearch(e) {
    if (e) e.preventDefault();
    const pl = MS.place;
    if (pl.loading) return;
    const loc = (document.getElementById('plLoc').value || '').trim();
    if (!loc) { showToast('請填寫搜尋地點／地址', 'warning'); return; }
    pl.location = loc;
    pl.keyword = (document.getElementById('plKw').value || '').trim();
    pl.diet = document.getElementById('plDiet').value || 'all';
    pl.priceLevel = document.getElementById('plPrice').value || 'all';
    pl.mealBudget = document.getElementById('plMealBudget').value || '';
    // 新搜尋：清除舊結果、轉盤與中選
    pl.loading = true;
    pl.searched = true;
    pl.error = '';
    pl.result = null;
    pl.notices = [];
    pl.candidates = [];
    pl.winner = null;
    pl.spinning = false;
    pl.rotation = 0;
    refreshPage();
    try {
        const body = {
            location: pl.location,
            keyword: pl.keyword,
            diet: pl.diet === 'all' ? '' : pl.diet,
            priceLevel: pl.priceLevel === 'all' ? '' : pl.priceLevel,
            mealBudget: pl.mealBudget || undefined
        };
        const data = await api('POST', '/api/places/search', body);
        pl.result = data;
        pl.notices = data.notices || [];
        pl.candidates = (data.items || []).slice();
        pl.winner = null;
        if (!pl.candidates.length) {
            pl.notices = pl.notices.concat(['沒有搜尋結果，已清空轉盤候選，避免抽到上次的餐廳。']);
        }
    } catch (err) {
        pl.error = err.message || '搜尋失敗';
        pl.result = null;
        pl.candidates = [];
        pl.winner = null;
    } finally {
        pl.loading = false;
        refreshPage();
    }
}

function plClear() {
    const pl = MS.place;
    if (pl.loading || pl.spinning) return;
    pl.location = ''; pl.keyword = ''; pl.diet = 'all'; pl.priceLevel = 'all'; pl.mealBudget = '';
    pl.searched = false; pl.error = ''; pl.result = null; pl.notices = [];
    pl.candidates = []; pl.winner = null; pl.spinning = false; pl.rotation = 0;
    refreshPage();
}

function plSpin() {
    const pl = MS.place;
    const cands = pl.candidates || [];
    if (pl.spinning || cands.length < 2) {
        if (cands.length < 2) showToast('轉盤需要至少 2 家餐廳', 'warning');
        return;
    }
    const n = cands.length;
    const index = Math.floor(Math.random() * n);
    const seg = 360 / n;
    const spins = 5 + Math.floor(Math.random() * 3);
    // 與畫面指針（頂端）對齊：停止時該分區中心在頂端
    const target = spins * 360 + (360 - (index * seg + seg / 2));
    pl.spinning = true;
    pl.winner = null;
    // 先重置 transition 再設定角度，確保動畫觸發
    pl.rotation = pl.rotation % 360;
    refreshPage();
    requestAnimationFrame(function () {
        requestAnimationFrame(function () {
            pl.rotation = (Math.floor(pl.rotation / 360) * 360) + target;
            const wheel = document.getElementById('plWheel');
            if (wheel) {
                wheel.style.transitionDuration = '4s';
                wheel.style.transitionTimingFunction = 'cubic-bezier(0.12, 0.75, 0.12, 1)';
                wheel.style.transform = 'rotate(' + pl.rotation + 'deg)';
            }
            setTimeout(function () {
                pl.spinning = false;
                pl.winner = cands[index];
                refreshPage();
            }, 4100);
        });
    });
}

function plRemoveWinner() {
    const pl = MS.place;
    if (!pl.winner || pl.spinning) return;
    const id = pl.winner.id;
    pl.candidates = (pl.candidates || []).filter(function (c) { return c.id !== id; });
    pl.winner = null;
    pl.rotation = pl.rotation % 360;
    if (pl.candidates.length < 2) {
        showToast('移除後不足 2 家，已停用抽選', 'warning');
    }
    refreshPage();
}

function mlApply() {
    MS.budget = document.getElementById('mlBudget').value;
    MS.q = document.getElementById('mlQ').value.trim();
    MS.diet = document.getElementById('mlDiet').value;
    refreshPage();
}
function mlBudget(b) { MS.budget = String(b); refreshPage(); }
function mlClear() { MS.budget = ''; MS.q = ''; MS.diet = 'all'; refreshPage(); }

async function mlRecord(btn, id) {
    const m = MS.items.find(function (x) { return x.id === id; });
    if (!m) return;
    await withBusy(btn, async function () {
        const r = await runAction(function () { return api('POST', '/api/transactions', { requestId: uid(), type: 'expense', date: App.today, category: '餐費', title: m.name, amount: m.price, note: m.location }); }, '已記錄餐費：' + m.name + ' ' + money(m.price));
        if (r) { if (r.warning) showToast(r.warning, 'warning'); await reloadBootstrap().catch(function () { }); }
    });
}

function mlEdit(id) {
    const cur = id ? MS.items.find(function (x) { return x.id === id; }) : null;
    formModal({
        title: cur ? '編輯餐點' : '新增餐點', values: cur || { diet: '葷食', source: '' },
        fields: [
            { name: 'name', label: '餐點名稱', type: 'text', required: true, maxlength: 50 },
            { name: 'price', label: '價格 (NT$)', type: 'number', required: true, min: 1, half: true },
            { name: 'diet', label: '飲食類別', type: 'select', half: true, options: App.options.diets.map(function (d) { return { value: d, label: d }; }) },
            { name: 'location', label: '店家與位置', type: 'text', required: true, maxlength: 80, placeholder: '例如：校門口某某便當' },
            { name: 'source', label: '資料來源（選填）', type: 'text', maxlength: 40, half: true, placeholder: '預設：使用者手動輸入' },
            { name: 'verifiedDate', label: '價格確認日期', type: 'date', half: true, max: App.today }
        ],
        onSubmit: async function (v) {
            if (!v.verifiedDate) v.verifiedDate = App.today;
            if (cur) await api('PUT', '/api/meals/' + id, v); else await api('POST', '/api/meals', v);
            showToast(cur ? '已更新餐點' : '已新增餐點');
            refreshPage();
        }
    });
}
async function mlDelete(id) {
    const m = MS.items.find(function (x) { return x.id === id; });
    if (!m || !(await confirmDialog({ title: '刪除「' + m.name + '」？', message: '只會刪除這筆餐點資料，不影響已記錄的餐費。', confirmLabel: '刪除', danger: true }))) return;
    if (await runAction(function () { return api('DELETE', '/api/meals/' + id); }, '已刪除餐點')) refreshPage();
}
