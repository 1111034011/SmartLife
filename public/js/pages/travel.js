'use strict';
// 08. 交通票價查詢：出發地／目的地／日期／運具；後端串接交通部 TDX（或示範／自訂 API）

const TR = {
    searched: false, loading: false,
    origin: '', destination: '', date: '', mode: 'all', passengers: 1, maxTotal: '', sort: 'total_asc',
    result: null, error: ''
};
const TR_DEMO_ROUTES = [['台北', '台南'], ['台北', '台中']];
const TR_MODES = [
    { id: 'all', label: '全部（已串接）' },
    { id: 'tra', label: '台鐵' },
    { id: 'thsr', label: '高鐵' },
    { id: 'intercity', label: '公路客運' }
];

PAGES.travel = async function (main, token) {
    if (!TR.date) TR.date = addDaysStr(App.today, 14);
    const base = await Promise.all([api('GET', '/api/manual-items?kind=transport'), api('GET', '/api/favorites?kind=transport')]);
    let result = TR.result, error = TR.error;
    if (TR.searched && !TR.loading) {
        // 若上一輪已有結果／錯誤則沿用；送出時會清掉並重新查
    }
    if (TR.searched && TR.loading) {
        // 保留表單，下方顯示載入
    } else if (TR.searched && result === null && !error) {
        try {
            result = await api('GET', '/api/compare/transport' + qs({
                origin: TR.origin, destination: TR.destination, date: TR.date,
                mode: TR.mode, passengers: TR.passengers, maxTotal: TR.maxTotal, sort: TR.sort
            }));
            TR.result = result; TR.error = '';
        } catch (e) {
            error = e.message; TR.error = error; TR.result = null;
        }
    }
    if (isStale(token)) return;
    CMP.items = {};
    const prov = App.providers.travel || {};
    const tdxOk = prov.mode === 'tdx' && prov.tdxConfigured;
    const tdxNeedKey = prov.mode === 'tdx' && !prov.tdxConfigured;

    const form = '<form onsubmit="trSubmit(event)" class="grid grid-cols-2 md:grid-cols-12 gap-3 items-end">' +
        '<div class="col-span-1 md:col-span-2"><label class="' + CLS.label + '">出發地</label><input id="trOrg" required maxlength="30" value="' + esc(TR.origin) + '" placeholder="例如：台北、臺中" class="' + CLS.input + '"></div>' +
        '<div class="col-span-1 md:col-span-2"><label class="' + CLS.label + '">目的地</label><input id="trDest" required maxlength="30" value="' + esc(TR.destination) + '" placeholder="例如：台南、左營" class="' + CLS.input + '"></div>' +
        '<div class="col-span-1 md:col-span-2"><label class="' + CLS.label + '">出發日期</label><input id="trDate" type="date" required min="' + App.today + '" value="' + esc(TR.date) + '" class="' + CLS.input + '"></div>' +
        '<div class="col-span-1 md:col-span-2"><label class="' + CLS.label + '">交通方式</label><select id="trMode" class="' + CLS.input + '">' +
        TR_MODES.map(function (m) { return '<option value="' + m.id + '"' + (TR.mode === m.id ? ' selected' : '') + '>' + m.label + '</option>'; }).join('') +
        '</select></div>' +
        '<div class="col-span-1 md:col-span-1"><label class="' + CLS.label + '">人數</label><input id="trPax" type="number" min="1" max="9" step="1" value="' + esc(TR.passengers) + '" class="' + CLS.input + '"></div>' +
        '<div class="col-span-1 md:col-span-1"><label class="' + CLS.label + '">總價上限</label><input id="trMax" type="number" min="1" step="any" value="' + esc(TR.maxTotal) + '" placeholder="選填" class="' + CLS.input + '"></div>' +
        '<div class="col-span-1 md:col-span-2"><label class="' + CLS.label + '">排序</label><select id="trSort" class="' + CLS.input + '">' +
        [['total_asc', '票價低→高'], ['total_desc', '票價高→低'], ['depart_asc', '出發時間早→晚']].map(function (o) {
            return '<option value="' + o[0] + '"' + (TR.sort === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
        }).join('') + '</select></div>' +
        '<div class="col-span-2 md:col-span-12 flex flex-wrap gap-2"><button type="submit" class="' + CLS.btnPrimary + '"' + (TR.loading ? ' disabled' : '') + '><i class="fa-solid fa-magnifying-glass"></i>' + (TR.loading ? '搜尋中…' : '查詢票價') + '</button>' +
        '<button type="button" onclick="trSwap()" class="' + CLS.btnGhost + '" title="對調出發地與目的地"><i class="fa-solid fa-right-left"></i>對調</button></div></form>' +
        (prov.isDemo
            ? '<div class="flex flex-wrap items-center gap-1.5 mt-3"><span class="text-[11px] text-slate-400">示範路線：</span>' +
              TR_DEMO_ROUTES.map(function (r, i) {
                  return '<button type="button" onclick="trQuickRoute(' + i + ')" class="px-2.5 py-1 rounded-full bg-slate-50 hover:bg-blue-50 border border-slate-200 text-[11px] font-medium text-slate-600 hover:text-blue-600">' + r[0] + ' → ' + r[1] + '</button>';
              }).join('') + '</div>'
            : '');

    const scopeNote = '<div class="mt-3 px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-100 text-[11px] text-slate-500 leading-relaxed">' +
        '<p><strong class="text-slate-700">目前已串接票價：</strong>台鐵、高鐵、公路客運（InterCity）。</p>' +
        '<p class="mt-1">市區公車、捷運、國內外航班等，若 TDX 未提供可用票價欄位則<strong>不顯示票價、也不自行估算</strong>。票價與班次以營運業者公告為準，請於購票前再次確認。</p>' +
        (tdxNeedKey ? '<p class="mt-1 text-amber-700">尚未設定後端 <code>TDX_CLIENT_ID</code>／<code>TDX_CLIENT_SECRET</code>。請至 <a class="underline" href="https://tdx.transportdata.tw/" target="_blank" rel="noopener">交通部 TDX</a> 申請後填入 <code>.env</code> 並重啟伺服器。</p>' : '') +
        (prov.note ? '<p class="mt-1 text-amber-700">' + esc(prov.note) + '</p>' : '') +
        '</div>';

    let resultHtml;
    if (TR.loading) {
        resultHtml = '<div class="card-base p-10 text-center"><i class="fa-solid fa-spinner fa-spin text-2xl text-blue-500 mb-3"></i><p class="text-sm font-semibold text-slate-700">正在向交通部 TDX 查詢票價…</p><p class="text-xs text-slate-400 mt-1">公路客運資料量較大時可能需要稍候。</p></div>';
    } else if (error) {
        resultHtml = '<div class="px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-600">' + esc(error) + '</div>';
    } else if (result) {
        const items = result.items || [];
        const q = result.query || {};
        const meta = result.meta || {};
        const notices = result.notices || meta.notices || [];
        const partial = result.partialErrors || meta.partialErrors || [];
        const head = (q.origin || '') + ' → ' + (q.destination || '') + '・' + (q.date || '') + '・' + (q.passengers || 1) + ' 位旅客' +
            (q.mode && q.mode !== 'all' ? '・' + esc(trModeLabel(q.mode)) : '');
        const disc = result.disclaimer || meta.disclaimer || '票價與班次以營運業者公告為準，請於購票前再次確認。';
        resultHtml = sourceBanner(Object.assign({}, meta, {
            source: meta.source || '交通部 TDX',
            updatedAt: meta.updatedAt || meta.queriedAt || '',
            timeLabel: meta.timeLabel || (meta.updatedAt ? '資料時間' : '查詢時間')
        }), meta.timeLabel || (meta.updatedAt ? '資料時間' : '查詢時間')) +
            (notices.length ? '<ul class="mt-2 space-y-1">' + notices.map(function (n) {
                return '<li class="px-3 py-2 rounded-lg bg-amber-50 border border-amber-100 text-xs text-amber-800">' + esc(n) + '</li>';
            }).join('') + '</ul>' : '') +
            (partial.length ? '<ul class="mt-2 space-y-1">' + partial.map(function (e) {
                return '<li class="px-3 py-2 rounded-lg bg-orange-50 border border-orange-100 text-xs text-orange-800">' + esc(e.mode || '') + '：' + esc(e.message || '') + '</li>';
            }).join('') + '</ul>' : '') +
            '<p class="text-[11px] text-slate-400 mt-2">' + esc(disc) + '</p>' +
            '<div class="flex flex-wrap items-center justify-between mt-4 mb-3 gap-2"><h3 class="font-bold text-slate-800">查詢結果（' + (result.count != null ? result.count : items.length) + ' 筆）</h3><p class="text-xs text-slate-400">' + esc(head) + '</p></div>' +
            (items.length
                ? '<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">' + items.map(trTransportCard).join('') + '</div>'
                : emptyHtml('fa-train', '沒有符合的票價資料',
                    meta.providerError
                        ? '外部資料來源目前無法使用，請稍後再試，或手動新增票價。'
                        : (prov.isDemo
                            ? '示範資料只涵蓋少數國內路線（見上方範例）；你也可以手動新增票價。'
                            : '請調整起訖站名稱（建議用車站名）、交通方式或放寬價格上限。若該運具在 TDX 沒有票價欄位，本站不會顯示估算價格。')));
    } else {
        resultHtml = '<div class="card-base">' + emptyHtml('fa-train', '輸入出發地、目的地與日期查詢交通票價',
            tdxOk ? '資料來自交通部 TDX（台鐵／高鐵／公路客運票價）。結果會標示來源與資料時間。'
                : (prov.isDemo
                    ? '目前為示範模式，結果會明確標示「示範資料」，票價非即時、不保證可購買。'
                    : (tdxNeedKey
                        ? '請先設定 TDX 金鑰，或將 TRAVEL_PROVIDER=demo 以預覽畫面。'
                        : '資料來自你設定的旅遊 API 與手動輸入的項目。'))) + '</div>';
    }

    main.innerHTML = '<div class="fade-in space-y-6">' + demoBanner() +
        '<div class="card-base p-5">' + form + scopeNote + '</div><div>' + resultHtml + '</div>' +
        '<div class="grid grid-cols-1 xl:grid-cols-2 gap-6">' +
        cmpFavoritesCard(base[1].items, 'transport') +
        cmpManualCard(base[0].items, 'transport', '我的手動票價') +
        '</div></div>';
};

function trModeLabel(id) {
    for (let i = 0; i < TR_MODES.length; i++) if (TR_MODES[i].id === id) return TR_MODES[i].label;
    return id;
}

function trTransportCard(it, i) {
    const top = i === 0 && TR.sort === 'total_asc';
    const pax = it.passengers != null ? it.passengers : (it.adults != null ? it.adults : 1);
    const timeLine = it.departTime
        ? (esc(it.departTime) + (it.arriveTime ? ' → ' + esc(it.arriveTime) : '') + (it.durationMinutes != null ? '（約 ' + it.durationMinutes + ' 分）' : ''))
        : '班次時間未提供';
    const typeLine = [it.trainType, it.ticketType, it.fareClass].filter(Boolean).join('・');
    const samples = Array.isArray(it.sampleDepartures) && it.sampleDepartures.length
        ? '<details class="mt-2 text-[11px] text-slate-500"><summary class="cursor-pointer text-slate-600 font-medium">當日班次參考（' + it.sampleDepartures.length + '）</summary><ul class="mt-1 space-y-0.5 pl-1">' +
          it.sampleDepartures.slice(0, 6).map(function (s) {
              return '<li>' + esc(s.trainNo || '') + ' ' + esc(s.departTime || '') + (s.arriveTime ? ' → ' + esc(s.arriveTime) : '') + '</li>';
          }).join('') + '</ul></details>'
        : '';
    const linkLabel = it.urlLabel || (it.isDemo ? '前往平台查詢' : '前往官方資訊');
    const srcExtra = it.source ? '<span class="text-[10px] text-slate-400">' + esc(it.source) + (it.dataService ? '・' + esc(it.dataService) : '') + '</span>' : '';
    const timeLabel = it.timeLabel || (it.updatedAt ? '資料時間' : '查詢時間');
    const timeVal = it.updatedAt || it.queriedAt || '';
    return '<div class="card-base p-4 ' + (top ? 'ring-2 ring-emerald-300' : '') + '">' +
        '<div class="flex items-start justify-between gap-2"><div class="min-w-0">' +
        '<p class="text-sm font-bold text-slate-800 leading-snug">' + esc(it.carrier || it.trainType || it.mode) + '</p>' +
        '<p class="text-xs text-slate-500 mt-1"><span class="font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">' + esc(it.mode) + '</span> ' +
        esc(it.origin) + ' → ' + esc(it.destination) + '</p>' +
        (typeLine ? '<p class="text-[11px] text-slate-400 mt-1">' + esc(typeLine) + '</p>' : '') +
        '</div>' + cmpFavBtn(it) + '</div>' +
        '<div class="mt-3 flex items-end justify-between"><div><p class="text-[11px] text-slate-400">' + pax + ' 人總價</p>' +
        '<p class="text-xl font-bold text-emerald-600 tabular">' + money(it.total) + '</p></div>' +
        '<div class="text-xs text-slate-500 text-right">每人 ' + money(it.pricePerPerson) + '<br>' + timeLine + '</div></div>' +
        (it.travelDistance != null ? '<p class="text-[11px] text-slate-400 mt-2">行駛距離約 ' + esc(String(it.travelDistance)) + ' 公里</p>' : '') +
        trConditions(it) + samples +
        '<div class="flex items-center justify-between gap-2 mt-3 pt-3 border-t border-slate-100">' +
        '<div class="flex flex-col gap-1">' + cmpSourceBadge(it) + srcExtra +
        '<span class="text-[10px] text-slate-400">' + esc(timeLabel) + ' ' + esc(fmtDateTime(timeVal)) + '</span></div>' +
        (safeUrl(it.url) ? cmpLink(it, linkLabel) : '') +
        '</div></div>';
}
function trConditions(it) {
    return it.conditions && it.conditions.length
        ? '<ul class="mt-3 text-[11px] text-slate-500 space-y-0.5 list-disc pl-4">' + it.conditions.map(function (c) { return '<li>' + esc(c) + '</li>'; }).join('') + '</ul>'
        : '';
}

function trSubmit(e) {
    e.preventDefault();
    const g = function (id) { return document.getElementById(id).value; };
    TR.origin = g('trOrg').trim();
    TR.destination = g('trDest').trim();
    TR.date = g('trDate');
    TR.mode = g('trMode') || 'all';
    TR.passengers = g('trPax') || 1;
    TR.maxTotal = g('trMax');
    TR.sort = g('trSort');
    if (TR.origin && TR.origin === TR.destination) { showToast('出發地與目的地不可相同', 'warning'); return; }
    TR.searched = true;
    TR.loading = true;
    TR.result = null;
    TR.error = '';
    refreshPage();
    // 下一輪 render 會看到 loading；以微任務觸發實際查詢後再渲染
    setTimeout(function () {
        TR.loading = false;
        refreshPage();
    }, 0);
}
function trSwap() {
    const a = document.getElementById('trOrg');
    const b = document.getElementById('trDest');
    if (!a || !b) return;
    const t = a.value; a.value = b.value; b.value = t;
}
function trQuickRoute(i) {
    TR.origin = TR_DEMO_ROUTES[i][0];
    TR.destination = TR_DEMO_ROUTES[i][1];
    TR.mode = 'all';
    TR.searched = true;
    TR.loading = true;
    TR.result = null;
    TR.error = '';
    refreshPage();
    setTimeout(function () { TR.loading = false; refreshPage(); }, 0);
}
