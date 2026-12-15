'use strict';
// 共用核心：全域狀態、API、格式化、彈窗、表單、圖表、路由。
// 注意：所有來自使用者或外部資料的文字，輸出到 HTML 前一律使用 esc() 跳脫。

const App = {
    user: null, settings: null, today: '', categories: { expense: [], income: [] },
    providers: null, places: { configured: false }, ai: { configured: false }, demoLoaded: false, options: {},
    page: 'dashboard', charts: {}, token: 0
};

const CHART_COLORS = ['#2563EB', '#10B981', '#F59E0B', '#8B5CF6', '#06B6D4', '#EC4899', '#6366F1', '#EF4444', '#84CC16', '#F97316'];
const CAT_ICONS = {
    '餐費': 'fa-utensils', '交通': 'fa-train-subway', '娛樂': 'fa-gamepad', '購物': 'fa-bag-shopping', '生活日用': 'fa-pump-soap',
    '固定帳單': 'fa-file-invoice', '訂閱服務': 'fa-repeat', '醫療保健': 'fa-kit-medical', '教育學習': 'fa-book'
};

// 共用 Tailwind 樣式字串（沿用原型的外觀）
const CLS = {
    input: 'w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-blue-500 bg-white',
    inputSm: 'px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-blue-500 bg-white',
    btnPrimary: 'px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-semibold shadow-sm transition-colors inline-flex items-center justify-center gap-1.5',
    btnGhost: 'px-3 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-600 inline-flex items-center justify-center gap-1.5 transition-colors',
    btnGreen: 'px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs sm:text-sm font-semibold transition-colors inline-flex items-center justify-center gap-1.5',
    btnDark: 'px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs sm:text-sm font-semibold transition-colors inline-flex items-center justify-center gap-1.5',
    iconBtn: 'p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors',
    iconBtnDanger: 'p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50 transition-colors',
    label: 'block text-xs font-semibold text-slate-600 mb-1'
};

// ---------- 格式化 ----------
function esc(s) {
    return String(s === null || s === undefined ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function money(n) {
    if (n === null || n === undefined || n === '' || isNaN(Number(n))) return '—';
    const v = Math.round(Number(n) * 100) / 100;
    return (v < 0 ? '-' : '') + 'NT$' + Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 2 });
}
function signedMoney(n) {
    if (n === null || n === undefined) return '—';
    return (n > 0 ? '+' : '') + money(n);
}
function num(n, digits) {
    if (n === null || n === undefined || isNaN(Number(n))) return '—';
    return Number(n).toLocaleString('en-US', { maximumFractionDigits: digits === undefined ? 2 : digits });
}
function pct(n, withSign) {
    if (n === null || n === undefined || isNaN(Number(n))) return '—';
    return (withSign && n > 0 ? '+' : '') + n + '%';
}
function fmtDateTime(iso) {
    if (!iso) return '—';
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    const t = new Date(d.getTime() + 8 * 3600 * 1000).toISOString();
    return t.slice(0, 10) + ' ' + t.slice(11, 16);
}
function shortDate(s) { return s ? s.slice(5).replace('-', '/') : ''; }
function addDaysStr(s, n) {
    const d = new Date(s + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}
function uid() { return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
function debounce(fn, ms) {
    let t = null;
    return function () { const a = arguments, c = this; clearTimeout(t); t = setTimeout(function () { fn.apply(c, a); }, ms); };
}
function catIcon(c) { return CAT_ICONS[c] || 'fa-tag'; }

// ---------- API ----------
class ApiErr extends Error {
    constructor(message, code, details, status) { super(message); this.code = code; this.details = details; this.status = status; }
}

async function api(method, url, body) {
    let res;
    try {
        res = await fetch(url, {
            method: method, credentials: 'same-origin',
            headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
            body: body !== undefined ? JSON.stringify(body) : undefined
        });
    } catch (e) {
        throw new ApiErr('無法連線到伺服器，請確認網路或伺服器是否正在執行', 'NETWORK', null, 0);
    }
    let json = null;
    try { json = await res.json(); } catch (e) { json = null; }
    if (!json) throw new ApiErr('伺服器回應格式不正確（HTTP ' + res.status + '）', 'BAD_RESPONSE', null, res.status);
    if (!json.ok) {
        if (res.status === 401 && url.indexOf('/api/auth/') !== 0) {
            if (typeof showAuth === 'function') showAuth('登入已過期，請重新登入');
        }
        const e = json.error || {};
        throw new ApiErr(e.message || '發生未知錯誤', e.code, e.details, res.status);
    }
    return json.data;
}
function qs(params) {
    const p = [];
    Object.keys(params).forEach(function (k) {
        const v = params[k];
        if (v !== undefined && v !== null && v !== '') p.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
    });
    return p.length ? '?' + p.join('&') : '';
}

// ---------- Toast ----------
function showToast(msg, type) {
    type = type || 'success';
    const container = document.getElementById('toastContainer');
    const toast = document.createElement('div');
    const bg = type === 'success' ? 'bg-slate-800 text-white' : (type === 'warning' ? 'bg-amber-500 text-white' : (type === 'error' ? 'bg-red-600 text-white' : 'bg-blue-600 text-white'));
    const icon = type === 'success' ? 'fa-circle-check text-emerald-400' : (type === 'error' ? 'fa-circle-exclamation' : 'fa-circle-info');
    toast.className = bg + ' px-4 py-3 rounded-xl shadow-lg flex items-start gap-2.5 text-sm font-medium fade-in pointer-events-auto max-w-sm';
    toast.innerHTML = '<i class="fa-solid ' + icon + ' mt-0.5"></i><span>' + esc(msg) + '</span>';
    container.appendChild(toast);
    setTimeout(function () {
        toast.style.opacity = '0';
        toast.style.transition = 'opacity 0.3s ease';
        setTimeout(function () { toast.remove(); }, 300);
    }, type === 'error' || type === 'warning' ? 5200 : 2800);
}

// ---------- 彈窗 ----------
const modalStack = [];
function openModalHtml(html, opts) {
    opts = opts || {};
    const wrap = document.createElement('div');
    wrap.className = 'fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-[65] flex items-center justify-center p-4 overflow-y-auto';
    wrap.innerHTML = '<div class="bg-white rounded-2xl ' + (opts.wide ? 'max-w-2xl' : 'max-w-md') + ' w-full p-6 shadow-2xl border border-slate-100 fade-in my-auto" role="dialog" aria-modal="true">' + html + '</div>';
    wrap.addEventListener('mousedown', function (e) { if (e.target === wrap && !opts.static) close(); });
    document.getElementById('modalRoot').appendChild(wrap);
    const entry = { el: wrap, close: close };
    modalStack.push(entry);
    function close() {
        const i = modalStack.indexOf(entry);
        if (i !== -1) modalStack.splice(i, 1);
        wrap.remove();
        if (opts.onClose) opts.onClose();
    }
    return entry;
}
document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && modalStack.length) modalStack[modalStack.length - 1].close();
});

function confirmDialog(o) {
    return new Promise(function (resolve) {
        const m = openModalHtml(
            '<div class="flex items-start gap-3"><div class="w-10 h-10 rounded-xl ' + (o.danger ? 'bg-red-50 text-red-500' : 'bg-blue-50 text-blue-600') + ' flex items-center justify-center shrink-0"><i class="fa-solid ' + (o.danger ? 'fa-triangle-exclamation' : 'fa-circle-question') + '"></i></div>' +
            '<div class="min-w-0"><h3 class="text-base font-bold text-slate-800">' + esc(o.title || '請確認') + '</h3>' +
            '<p class="text-sm text-slate-500 mt-1.5 leading-relaxed">' + esc(o.message || '') + '</p></div></div>' +
            '<div class="pt-5 flex justify-end gap-2"><button type="button" data-r="0" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100">取消</button>' +
            '<button type="button" data-r="1" class="px-5 py-2 rounded-xl text-sm font-semibold text-white shadow-sm ' + (o.danger ? 'bg-red-500 hover:bg-red-600' : 'bg-blue-600 hover:bg-blue-700') + '">' + esc(o.confirmLabel || '確定') + '</button></div>',
            { onClose: function () { resolve(false); }, static: false }
        );
        m.el.querySelectorAll('button[data-r]').forEach(function (b) {
            b.addEventListener('click', function () {
                if (b.getAttribute('data-r') === '1') resolve(true);
                m.close();
            });
        });
    });
}

// 以欄位規格產生表單彈窗：fields = [{name,label,type,options,required,min,max,step,half,hint,placeholder,showIf}]
function formModal(spec) {
    const values = Object.assign({}, spec.values || {});
    const fields = spec.fields;
    function fieldHtml(f) {
        const id = 'ff_' + f.name;
        const v = values[f.name] !== undefined && values[f.name] !== null ? values[f.name] : '';
        const req = f.required ? ' required' : '';
        let input;
        if (f.type === 'select') {
            input = '<select id="' + id + '" name="' + f.name + '" class="' + CLS.input + '"' + req + '>' + f.options.map(function (o) {
                return '<option value="' + esc(o.value) + '"' + (String(o.value) === String(v) ? ' selected' : '') + '>' + esc(o.label) + '</option>';
            }).join('') + '</select>';
        } else if (f.type === 'textarea') {
            input = '<textarea id="' + id + '" name="' + f.name + '" rows="' + (f.rows || 3) + '" class="' + CLS.input + '" placeholder="' + esc(f.placeholder || '') + '">' + esc(v) + '</textarea>';
        } else if (f.type === 'segmented') {
            input = '<input type="hidden" id="' + id + '" name="' + f.name + '" value="' + esc(v) + '">' +
                '<div class="grid grid-cols-' + f.options.length + ' gap-2 p-1 bg-slate-100 rounded-xl" data-seg="' + f.name + '">' + f.options.map(function (o) {
                    return '<button type="button" data-v="' + esc(o.value) + '" class="py-2 rounded-lg text-sm font-semibold transition-all"></button>';
                }).join('') + '</div>';
        } else {
            const t = f.type || 'text';
            input = '<input id="' + id + '" name="' + f.name + '" type="' + t + '" value="' + esc(v) + '"' + req +
                (f.min !== undefined ? ' min="' + f.min + '"' : '') + (f.max !== undefined ? ' max="' + f.max + '"' : '') +
                (t === 'number' ? ' step="' + (f.step || 'any') + '" inputmode="decimal"' : '') +
                (f.maxlength ? ' maxlength="' + f.maxlength + '"' : '') +
                (f.list ? ' list="' + id + '_list"' : '') +
                ' placeholder="' + esc(f.placeholder || '') + '" class="' + CLS.input + (t === 'number' ? ' font-semibold' : '') + '" autocomplete="off">' +
                (f.list ? '<datalist id="' + id + '_list">' + f.list.map(function (x) { return '<option value="' + esc(x) + '">'; }).join('') + '</datalist>' : '');
        }
        return '<div data-field="' + f.name + '" class="' + (f.half ? 'col-span-1' : 'col-span-2') + '"><label class="' + CLS.label + '" for="' + id + '">' + esc(f.label) + (f.required ? ' <span class="text-red-400">*</span>' : '') + '</label>' + input +
            (f.hint ? '<p class="text-[11px] text-slate-400 mt-1 leading-relaxed">' + esc(f.hint) + '</p>' : '') + '</div>';
    }
    const html =
        '<div class="flex items-center justify-between pb-4 border-b border-slate-100"><div class="min-w-0"><h3 class="text-lg font-bold text-slate-800">' + esc(spec.title) + '</h3>' +
        (spec.subtitle ? '<p class="text-xs text-slate-400 mt-0.5">' + esc(spec.subtitle) + '</p>' : '') + '</div>' +
        '<button type="button" data-act="close" class="text-slate-400 hover:text-slate-600 p-1" aria-label="關閉"><i class="fa-solid fa-xmark"></i></button></div>' +
        '<form novalidate class="mt-4"><div class="grid grid-cols-2 gap-3">' + fields.map(fieldHtml).join('') + '</div>' +
        '<div data-role="error" class="hidden mt-4 text-xs px-3 py-2 rounded-xl bg-red-50 text-red-600 border border-red-200"></div>' +
        '<div class="pt-4 flex justify-end gap-2"><button type="button" data-act="close" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100">取消</button>' +
        '<button type="submit" class="px-5 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-sm inline-flex items-center gap-2">' + esc(spec.submitLabel || '儲存') + '</button></div></form>';
    const m = openModalHtml(html, { wide: spec.wide });
    const form = m.el.querySelector('form');
    const errBox = form.querySelector('[data-role="error"]');
    const submitBtn = form.querySelector('button[type="submit"]');
    m.el.querySelectorAll('[data-act="close"]').forEach(function (b) { b.addEventListener('click', function () { m.close(); }); });

    function readValues() {
        const out = {};
        fields.forEach(function (f) {
            const el = form.elements[f.name];
            if (!el) return;
            if (f.showIf && !f.showIf(currentValues())) return;
            out[f.name] = el.value;
        });
        return out;
    }
    function currentValues() {
        const out = {};
        fields.forEach(function (f) { const el = form.elements[f.name]; if (el) out[f.name] = el.value; });
        return out;
    }
    function refreshVisibility() {
        const cv = currentValues();
        fields.forEach(function (f) {
            if (!f.showIf) return;
            const w = form.querySelector('[data-field="' + f.name + '"]');
            const show = !!f.showIf(cv);
            w.classList.toggle('hidden', !show);
            const el = form.elements[f.name];
            if (el) { el.disabled = !show; if (f.required) el.required = show; } // 隱藏欄位不參與瀏覽器驗證
        });
        form.querySelectorAll('[data-seg]').forEach(function (seg) {
            const name = seg.getAttribute('data-seg');
            const f = fields.find(function (x) { return x.name === name; });
            const cur = form.elements[name].value;
            seg.querySelectorAll('button').forEach(function (b, i) {
                const o = f.options[i];
                const active = String(o.value) === String(cur);
                b.textContent = o.label;
                b.className = 'py-2 rounded-lg text-sm font-semibold transition-all ' + (active ? 'bg-white shadow-sm ' + (o.color || 'text-blue-600') : 'text-slate-500');
            });
        });
    }
    form.querySelectorAll('[data-seg]').forEach(function (seg) {
        seg.addEventListener('click', function (e) {
            const b = e.target.closest('button[data-v]');
            if (!b) return;
            form.elements[seg.getAttribute('data-seg')].value = b.getAttribute('data-v');
            refreshVisibility();
            if (spec.onChange) spec.onChange(currentValues(), form);
        });
    });
    form.addEventListener('input', function () { refreshVisibility(); if (spec.onChange) spec.onChange(currentValues(), form); });
    form.addEventListener('change', function () { refreshVisibility(); if (spec.onChange) spec.onChange(currentValues(), form); });
    refreshVisibility();
    if (spec.onChange) spec.onChange(currentValues(), form);

    function showError(msg, field) {
        errBox.textContent = msg;
        errBox.classList.remove('hidden');
        form.querySelectorAll('.field-error').forEach(function (x) { x.classList.remove('field-error'); });
        if (field && form.elements[field]) { form.elements[field].classList.add('field-error'); form.elements[field].focus(); }
    }
    form.addEventListener('submit', async function (e) {
        e.preventDefault();
        errBox.classList.add('hidden');
        form.querySelectorAll('.field-error').forEach(function (x) { x.classList.remove('field-error'); });
        if (!form.checkValidity()) {
            // 讓瀏覽器顯示原生的必填／範圍提示
            form.reportValidity();
            return;
        }
        const label = submitBtn.innerHTML;
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span class="spinner" style="border-top-color:#fff;border-color:rgba(255,255,255,.4)"></span> 處理中…';
        try {
            await spec.onSubmit(readValues());
            m.close();
        } catch (err) {
            showError(err.message || '發生未知錯誤', err.details && err.details.field);
            submitBtn.disabled = false;
            submitBtn.innerHTML = label;
        }
    });
    const first = form.querySelector('input:not([type=hidden]),select,textarea');
    if (first) setTimeout(function () { first.focus(); }, 50);
    return m;
}

// ---------- 通用版面片段 ----------
function loadingHtml(text) {
    return '<div class="fade-in card-base p-10 flex flex-col items-center justify-center text-slate-400 text-sm gap-3"><span class="spinner"></span><span>' + esc(text || '載入中…') + '</span></div>';
}
function errorHtml(err, retryFn) {
    return '<div class="fade-in card-base p-8 text-center"><div class="w-12 h-12 mx-auto rounded-2xl bg-red-50 text-red-500 flex items-center justify-center mb-3"><i class="fa-solid fa-triangle-exclamation"></i></div>' +
        '<p class="font-semibold text-slate-800">資料載入失敗</p><p class="text-sm text-slate-500 mt-1">' + esc(err && err.message ? err.message : String(err)) + '</p>' +
        '<button onclick="' + (retryFn || 'refreshPage()') + '" class="' + CLS.btnPrimary + ' mt-4">重新載入</button></div>';
}
function emptyHtml(icon, title, desc, actionHtml) {
    return '<div class="text-center py-10 px-4"><div class="w-12 h-12 mx-auto rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mb-3"><i class="fa-solid ' + icon + '"></i></div>' +
        '<p class="font-semibold text-slate-700 text-sm">' + esc(title) + '</p>' + (desc ? '<p class="text-xs text-slate-400 mt-1 max-w-sm mx-auto leading-relaxed">' + esc(desc) + '</p>' : '') +
        (actionHtml ? '<div class="mt-4 flex flex-wrap gap-2 justify-center">' + actionHtml + '</div>' : '') + '</div>';
}
function demoBadge(text) {
    return '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-700 text-[11px] font-bold whitespace-nowrap"><i class="fa-solid fa-flask text-[9px]"></i>' + esc(text || '示範資料') + '</span>';
}
function sourceBanner(meta, label) {
    if (!meta) return '';
    if (meta.providerError) {
        return '<div class="flex items-start gap-2 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700"><i class="fa-solid fa-circle-exclamation mt-0.5"></i><span>外部資料來源暫時無法使用：' + esc(meta.providerError) + '。仍會顯示你手動新增的項目。</span></div>';
    }
    if (meta.isDemo) {
        return '<div class="flex items-start gap-2 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800"><i class="fa-solid fa-flask mt-0.5"></i><span><strong>示範資料模式。</strong>' + esc(meta.notice || '價格非即時、不保證可購買或訂購。') + ' 要串接真實來源，請參考 README 的「外部資料來源」設定。</span></div>';
    }
    return '<div class="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800"><i class="fa-solid fa-plug-circle-check"></i><span>資料來源：' + esc(meta.source) + '・' + esc(label || '查詢時間') + '：' + esc(fmtDateTime(meta.updatedAt)) + '</span></div>';
}
function pageHeaderNote(html) { return '<p class="text-xs text-slate-400">' + html + '</p>'; }

// ---------- 圖表 ----------
function makeChart(key, canvasId, config) {
    const el = document.getElementById(canvasId);
    if (!el || typeof Chart === 'undefined') return null;
    if (App.charts[key]) { App.charts[key].destroy(); }
    App.charts[key] = new Chart(el.getContext('2d'), config);
    return App.charts[key];
}
function destroyCharts() {
    Object.keys(App.charts).forEach(function (k) { try { App.charts[k].destroy(); } catch (e) { /* ignore */ } });
    App.charts = {};
}

// ---------- 頁面框架 ----------
const PAGES = {};
const pageMeta = {
    dashboard: { title: '01. 儀表板總覽', subtitle: '掌握本月收支、可用餘額、預算進度與資產動態' },
    transactions: { title: '02. 收入與支出管理', subtitle: '新增、查詢、修改與刪除收支，支援篩選與 CSV 匯入匯出' },
    budgets: { title: '03. 預算與帳單管理', subtitle: '設定總預算與分類預算，追蹤固定帳單與訂閱' },
    analytics: { title: '04. 財務分析與預估', subtitle: '週月比較、類別分析與月底可用餘額預估' },
    savings: { title: '05. 儲蓄規劃與省錢方案', subtitle: '多目標存款進度追蹤與省錢情境試算' },
    stocks: { title: '06. 股票與資產管理', subtitle: '持股成本與損益紀錄、交易明細與觀察清單' },
    shopping: { title: '07. 網購商品比價', subtitle: '商品搜尋、排序、收藏與手動比價項目' },
    travel: { title: '08. 交通票價查詢', subtitle: '台鐵／高鐵／公路客運票價（交通部 TDX）、排序與收藏' },
    meals: { title: '09. 餐點預算篩選', subtitle: '附近餐廳搜尋與轉盤抽選（Google Places）、以及自行維護的菜單價格篩選' },
    ai: { title: '10. AI 財務與消費助理', subtitle: '用自然語言查詢你的財務資料；資料異動需經你確認' }
};

function toggleSidebar() {
    document.getElementById('sidebar').classList.toggle('-translate-x-full');
    document.getElementById('mobileOverlay').classList.toggle('hidden');
}
function navigateTo(key) {
    if (location.hash === '#/' + key) { renderPage(); return; }
    location.hash = '#/' + key;
}
function currentRouteKey() {
    const m = /^#\/([a-z]+)/.exec(location.hash);
    return m && PAGES[m[1]] ? m[1] : 'dashboard';
}
function isStale(token) { return token !== App.token; }
// 頁面離開／重新渲染／登出時要做的清理（例如關閉即時行情連線）；各頁面 push 自己的函式
const PAGE_CLEANUPS = [];
function runPageCleanups() {
    PAGE_CLEANUPS.forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } });
}
function refreshPage() { renderPage(true); }

async function renderPage(keepScroll) {
    const key = currentRouteKey();
    const main = document.getElementById('mainContent');
    const changed = App.page !== key;
    App.page = key;
    const token = ++App.token;
    document.querySelectorAll('.nav-item').forEach(function (b) { b.classList.toggle('active', b.dataset.page === key); });
    document.getElementById('headerTitle').textContent = pageMeta[key].title;
    document.getElementById('headerSubtitle').textContent = pageMeta[key].subtitle;
    const sidebar = document.getElementById('sidebar');
    if (!sidebar.classList.contains('-translate-x-full') && window.innerWidth < 1024) toggleSidebar();
    runPageCleanups();
    destroyCharts();
    const prevScroll = main.scrollTop;
    if (!keepScroll || changed) { main.innerHTML = loadingHtml(); main.scrollTop = 0; }
    try {
        await PAGES[key](main, token);
        if (keepScroll && !changed && !isStale(token)) main.scrollTop = prevScroll;
    } catch (err) {
        if (isStale(token)) return;
        main.innerHTML = errorHtml(err);
    }
}
window.addEventListener('hashchange', function () { if (App.user) renderPage(); });

function updateHeader() {
    const parts = App.today.split('-').map(Number);
    const dim = new Date(Date.UTC(parts[0], parts[1], 0)).getUTCDate();
    document.getElementById('headerMonth').textContent = parts[0] + '年 ' + parts[1] + '月（剩餘 ' + (dim - parts[2]) + ' 天）';
    const name = App.settings.displayName || App.user.displayName || App.user.email;
    document.getElementById('sidebarUserName').textContent = name;
    const ch = (name || '?').charAt(0).toUpperCase();
    document.getElementById('sidebarAvatar').textContent = ch;
    document.getElementById('headerAvatar').textContent = ch;
}

function applyBootstrap(b) {
    App.user = b.user; App.settings = b.settings; App.today = b.today; App.categories = b.categories;
    App.providers = b.providers; App.places = b.places || { configured: false }; App.ai = b.ai; App.demoLoaded = b.demoLoaded; App.options = b.options;
    updateHeader();
    if (typeof updateAIStatus === 'function') updateAIStatus();
}
async function reloadBootstrap() { applyBootstrap(await api('GET', '/api/bootstrap')); }

// ---------- 共用動作：收支表單、設定、示範資料 ----------
function txFormFields() {
    const catOptions = function (type) {
        return (type === 'income' ? App.categories.income : App.categories.expense).map(function (c) { return { value: c, label: c }; });
    };
    return { catOptions: catOptions };
}

function openTransactionModal(editTx) {
    const isEdit = !!(editTx && editTx.id);
    const initial = isEdit ? editTx : { type: 'expense', date: App.today, category: '餐費', title: '', amount: '', note: '' };
    const locked = isEdit && !!editTx.billId;
    let typeNow = initial.type;
    const f = formModal({
        title: isEdit ? '編輯收支紀錄' : '新增收支紀錄',
        subtitle: locked ? '此筆由帳單「標記已支付」自動產生，類型與類別已鎖定' : '',
        values: initial,
        fields: [
            { name: 'type', label: '交易類型', type: 'segmented', options: [{ value: 'expense', label: '支出', color: 'text-red-600' }, { value: 'income', label: '收入', color: 'text-emerald-600' }] },
            { name: 'date', label: '日期', type: 'date', required: true, half: true, max: App.today },
            { name: 'category', label: '類別', type: 'select', half: true, options: txFormFields().catOptions(initial.type).concat(isEdit && txFormFields().catOptions(initial.type).every(function (o) { return o.value !== initial.category; }) ? [{ value: initial.category, label: initial.category }] : []) },
            { name: 'title', label: '項目名稱', type: 'text', placeholder: '例如：午餐便當、打工薪水（可留白，將使用類別名稱）', maxlength: 60 },
            { name: 'amount', label: '金額 (NT$)', type: 'number', required: true, min: 0.01, placeholder: '0' },
            { name: 'note', label: '備註（選填）', type: 'text', maxlength: 200, placeholder: '補充說明…' }
        ],
        submitLabel: '儲存紀錄',
        onChange: function (v, form) {
            if (v.type !== typeNow) {
                typeNow = v.type;
                const sel = form.elements.category;
                sel.innerHTML = txFormFields().catOptions(v.type).map(function (o) { return '<option value="' + esc(o.value) + '">' + esc(o.label) + '</option>'; }).join('');
            }
            if (locked) { form.elements.category.disabled = true; form.querySelectorAll('[data-seg] button').forEach(function (b) { b.disabled = true; }); }
        },
        onSubmit: async function (v) {
            const body = { type: v.type, date: v.date, category: locked ? editTx.category : v.category, title: v.title, amount: v.amount, note: v.note };
            if (locked) body.type = editTx.type;
            let res;
            if (isEdit) res = await api('PUT', '/api/transactions/' + editTx.id, body);
            else res = await api('POST', '/api/transactions', Object.assign({ requestId: uid() }, body));
            showToast(isEdit ? '已更新收支紀錄' : '已新增' + (body.type === 'income' ? '收入' : '支出') + '：' + (body.title || body.category));
            if (res.warning) showToast(res.warning, 'warning');
            await afterDataChange();
        }
    });
    return f;
}

async function afterDataChange() {
    await reloadBootstrap().catch(function () { });
    refreshPage();
}

function openSettingsModal() {
    formModal({
        title: '帳戶與個人財務設定', subtitle: App.user.email,
        values: App.settings,
        fields: [
            { name: 'displayName', label: '顯示名稱', type: 'text', required: true, maxlength: 30 },
            { name: 'monthlyBudget', label: '每月總預算 (NT$)', type: 'number', min: 0, half: true, hint: '包含儲蓄預留；0 代表尚未設定' },
            { name: 'savingsReserve', label: '每月儲蓄預留 (NT$)', type: 'number', min: 0, half: true, hint: '本月存入儲蓄目標的金額會抵減待存預留' },
            { name: 'alertThreshold', label: '預算警示門檻', type: 'select', options: [{ value: 70, label: '達 70% 時橘色提醒' }, { value: 80, label: '達 80% 時橘色提醒' }, { value: 90, label: '達 90% 時橘色提醒' }] }
        ],
        submitLabel: '儲存設定',
        onSubmit: async function (v) {
            applyBootstrap(await api('PUT', '/api/settings', v));
            showToast('已更新個人設定');
            refreshPage();
        }
    });
}

async function loadDemoData() {
    const ok = await confirmDialog({ title: '載入示範資料？', message: '會加入一份標示為「示範資料」的範例收支、帳單、儲蓄、股票與餐點，讓你先看看各頁面如何運作。之後可在儀表板一鍵清除，不會影響你自己新增的資料。', confirmLabel: '載入示範資料' });
    if (!ok) return;
    try {
        applyBootstrap(await api('POST', '/api/demo/load', {}));
        showToast('已載入示範資料');
        refreshPage();
    } catch (e) { showToast(e.message, 'error'); }
}
async function clearDemoData() {
    const ok = await confirmDialog({ title: '清除示範資料？', message: '只會移除標示為「示範資料」的項目，你自己新增的資料會保留。', confirmLabel: '清除示範資料', danger: true });
    if (!ok) return;
    try {
        applyBootstrap(await api('DELETE', '/api/demo'));
        showToast('已清除示範資料');
        refreshPage();
    } catch (e) { showToast(e.message, 'error'); }
}
function demoBanner() {
    if (!App.demoLoaded) return '';
    return '<div class="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800"><span><i class="fa-solid fa-flask mr-1.5"></i>目前帳戶包含<strong>示範資料</strong>（非真實財務紀錄）。</span><button onclick="clearDemoData()" class="font-semibold underline hover:text-amber-900">清除示範資料</button></div>';
}

// 防連點：包住 async 動作，執行期間禁用按鈕
async function withBusy(btn, fn) {
    if (btn && btn.disabled) return;
    if (btn) btn.disabled = true;
    try { return await fn(); }
    finally { if (btn) btn.disabled = false; }
}
async function runAction(fn, okMsg) {
    try {
        const r = await fn();
        if (okMsg) showToast(okMsg);
        return r;
    } catch (e) {
        showToast(e.message || '操作失敗', 'error');
        return undefined;
    }
}
