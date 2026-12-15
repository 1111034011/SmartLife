'use strict';
// AI 聊天：全站懸浮視窗與 10 號專頁共用同一份對話狀態。
// 前端只呼叫本站後端 /api/ai/chat，不接觸任何 AI 金鑰。
const Chat = { messages: [], busy: false };
const CHAT_KEY = 'smartlife_chat_v1';
const WELCOME = '你好！我是 SmartLife AI 財務與消費助理。我會透過後端工具讀取你的收支、預算、帳單、股票與比價資料來回答；金額與損益都由程式計算。你也可以請我協助記帳，但任何新增、修改或刪除都會先讓你確認。';
const QUICK_PROMPTS = [
    '這個月還剩多少錢？', '我哪一類支出最多？', '這個月還有哪些帳單沒繳？', '依照目前的花費速度，月底大約會剩多少？',
    '如果接下來每天少花 30 元，20 天可以省多少？', '整理我的股票持有狀況。', '幫我找 150 元以內的素食餐點', '搜尋 3000 元以內的降噪耳機'
];
let isFloatingAIOpen = false;

function loadChat() {
    try { Chat.messages = JSON.parse(sessionStorage.getItem(CHAT_KEY) || '[]'); } catch (e) { Chat.messages = []; }
    if (!Array.isArray(Chat.messages)) Chat.messages = [];
}
function saveChat() {
    try { sessionStorage.setItem(CHAT_KEY, JSON.stringify(Chat.messages.slice(-60))); } catch (e) { /* ignore */ }
}
function resetChat() {
    Chat.messages = []; Chat.busy = false;
    try { sessionStorage.removeItem(CHAT_KEY); } catch (e) { /* ignore */ }
}

function renderMd(text) {
    let h = esc(text);
    h = h.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    h = h.replace(/\n/g, '<br>');
    return h;
}

function updateAIStatus() {
    const el = document.getElementById('floatingAIStatus');
    if (!el) return;
    el.innerHTML = App.ai && App.ai.configured
        ? '<span class="w-1.5 h-1.5 rounded-full bg-emerald-300 inline-block"></span> 已連線至後端 AI 服務'
        : '<span class="w-1.5 h-1.5 rounded-full bg-amber-300 inline-block"></span> AI 尚未設定（其他功能正常）';
    const q = document.getElementById('floatingQuick');
    if (q && !q.dataset.ready) {
        q.dataset.ready = '1';
        q.innerHTML = QUICK_PROMPTS.slice(0, 6).map(function (p, i) {
            return '<button type="button" data-q="' + i + '" class="px-2.5 py-1 rounded-full bg-white hover:bg-blue-50 text-slate-700 hover:text-blue-600 border border-slate-200 text-[11px] font-medium whitespace-nowrap transition-colors shrink-0">' + esc(p) + '</button>';
        }).join('');
        q.addEventListener('click', function (e) {
            const b = e.target.closest('button[data-q]');
            if (b) sendChat(QUICK_PROMPTS[Number(b.dataset.q)]);
        });
    }
}

function toggleFloatingAI(force) {
    isFloatingAIOpen = force !== undefined && force !== null ? force : !isFloatingAIOpen;
    const win = document.getElementById('floatingAIChatWindow');
    document.getElementById('floatingAIIconOpen').classList.toggle('hidden', isFloatingAIOpen);
    document.getElementById('floatingAIIconClose').classList.toggle('hidden', !isFloatingAIOpen);
    win.classList.toggle('hidden', !isFloatingAIOpen);
    win.classList.toggle('flex', isFloatingAIOpen);
    if (isFloatingAIOpen) {
        renderChatBoxes();
        setTimeout(function () { const i = document.getElementById('floatingAiInput'); if (i) i.focus(); }, 100);
    }
}
function expandFloatingAIToFullPage() { toggleFloatingAI(false); navigateTo('ai'); }

function actionCard(a, mi, ai) {
    const stateHtml = {
        pending: '<div class="flex gap-2 mt-2"><button onclick="resolveAction(' + mi + ',' + ai + ',true)" class="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold">確認執行</button><button onclick="resolveAction(' + mi + ',' + ai + ',false)" class="px-3 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 text-xs font-semibold">取消</button></div>',
        busy: '<div class="mt-2 text-xs text-slate-400"><span class="spinner"></span> 處理中…</div>',
        done: '<div class="mt-2 text-xs font-semibold text-emerald-600"><i class="fa-solid fa-circle-check mr-1"></i>' + esc(a.result || '已完成') + '</div>',
        cancelled: '<div class="mt-2 text-xs text-slate-400"><i class="fa-solid fa-ban mr-1"></i>已取消</div>',
        error: '<div class="mt-2 text-xs text-red-600"><i class="fa-solid fa-circle-exclamation mr-1"></i>' + esc(a.result || '執行失敗') + '</div>'
    }[a.status] || '';
    return '<div class="mt-2 p-2.5 rounded-xl bg-white border border-amber-200 text-xs"><div class="font-bold text-amber-700 mb-0.5"><i class="fa-solid fa-hand mr-1"></i>待你確認的資料異動</div><div class="text-slate-700">' + esc(a.summary) + '</div>' + stateHtml + '</div>';
}

function bubble(m, mi, compact) {
    const isUser = m.role === 'user';
    const size = compact ? 'text-xs max-w-[88%] px-3.5 py-2.5' : 'text-sm max-w-2xl px-4 py-3';
    const tone = isUser ? 'bg-blue-600 text-white rounded-br-md' : (m.error ? 'bg-amber-50 text-amber-900 border border-amber-200 rounded-bl-md' : 'bg-slate-100 text-slate-800 border border-slate-200/70 rounded-bl-md');
    const head = !isUser ? '<div class="flex items-center gap-1.5 text-[11px] font-bold ' + (m.error ? 'text-amber-600' : 'text-blue-600') + ' mb-1"><i class="fa-solid ' + (m.error ? 'fa-triangle-exclamation' : 'fa-robot') + '"></i> ' + (m.error ? '無法回覆' : 'AI 財務助理') + '</div>' : '';
    const acts = (m.actions || []).map(function (a, ai) { return actionCard(a, mi, ai); }).join('');
    const tools = m.tools && m.tools.length ? '<div class="mt-1.5 text-[10px] text-slate-400"><i class="fa-solid fa-screwdriver-wrench mr-1"></i>已查詢：' + esc(m.tools.join('、')) + '</div>' : '';
    return '<div class="flex ' + (isUser ? 'justify-end' : 'justify-start') + '"><div class="rounded-2xl leading-relaxed ' + size + ' ' + tone + '">' + head + '<div>' + renderMd(m.text) + '</div>' + acts + tools + '</div></div>';
}

function chatHtml(compact) {
    const first = bubble({ role: 'ai', text: WELCOME }, -1, compact);
    const rest = Chat.messages.map(function (m, i) { return bubble(m, i, compact); }).join('');
    const typing = Chat.busy ? '<div class="flex justify-start"><div class="rounded-2xl rounded-bl-md bg-slate-100 border border-slate-200/70 px-4 py-3"><span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span></div></div>' : '';
    return first + rest + typing;
}

function renderChatBoxes() {
    [['floatingChatBox', true], ['chatBox', false]].forEach(function (p) {
        const box = document.getElementById(p[0]);
        if (!box) return;
        box.innerHTML = chatHtml(p[1]);
        box.scrollTop = box.scrollHeight;
    });
    ['floatingAiInput', 'aiInput'].forEach(function (id) { const i = document.getElementById(id); if (i) i.disabled = Chat.busy; });
    ['floatingAiSend', 'aiSend'].forEach(function (id) { const b = document.getElementById(id); if (b) b.disabled = Chat.busy; });
}

function chatErrorText(err) {
    if (err.code === 'AI_NOT_CONFIGURED') return err.message + '\n\n你仍然可以使用左側選單的其他頁面，所有收支、預算、比價功能都不需要 AI。';
    return err.message || 'AI 發生未知錯誤，請稍後再試。';
}

async function sendChat(text) {
    text = String(text || '').trim();
    if (!text || Chat.busy) return;
    if (text.length > 500) { showToast('問題請控制在 500 字以內', 'warning'); return; }
    Chat.messages.push({ role: 'user', text: text });
    Chat.busy = true;
    renderChatBoxes();
    const history = Chat.messages.filter(function (m) { return !m.error; }).map(function (m) { return { role: m.role === 'user' ? 'user' : 'assistant', content: m.text }; }).slice(-10);
    try {
        const r = await api('POST', '/api/ai/chat', { messages: history });
        Chat.messages.push({
            role: 'ai', text: r.reply, tools: r.toolsUsed,
            actions: (r.pendingActions || []).map(function (a) { return { id: a.id, summary: a.summary, status: 'pending' }; })
        });
    } catch (err) {
        Chat.messages.push({ role: 'ai', text: chatErrorText(err), error: true });
    }
    Chat.busy = false;
    saveChat();
    renderChatBoxes();
    if (isFloatingAIOpen && App.page !== 'ai') { /* 浮動視窗已更新 */ }
}

function handleChatSubmit(e, where) {
    e.preventDefault();
    const input = document.getElementById(where === 'floating' ? 'floatingAiInput' : 'aiInput');
    const q = input.value.trim();
    if (!q) return;
    input.value = '';
    sendChat(q);
}

async function resolveAction(mi, ai, confirm) {
    const m = Chat.messages[mi];
    const a = m && m.actions && m.actions[ai];
    if (!a || a.status !== 'pending') return;
    a.status = 'busy';
    renderChatBoxes();
    try {
        const r = await api('POST', '/api/ai/actions/' + a.id + (confirm ? '/confirm' : '/cancel'), {});
        a.status = confirm ? 'done' : 'cancelled';
        a.result = r.message;
        if (confirm) { showToast(r.message); await afterDataChange(); }
    } catch (err) {
        a.status = 'error';
        a.result = err.message;
    }
    saveChat();
    renderChatBoxes();
}

PAGES.ai = async function (main) {
    main.innerHTML =
        '<div class="fade-in space-y-3">' +
        (App.ai.configured ? '' : '<div class="flex items-start gap-2 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800"><i class="fa-solid fa-plug-circle-xmark mt-0.5"></i><span><strong>AI 助理尚未設定。</strong>請在後端 <code>.env</code> 設定 <code>AI_API_KEY</code> 後重新啟動伺服器（見 README）。未設定時送出問題會看到說明訊息，其他頁面完全不受影響。</span></div>') +
        '<div class="h-[calc(100vh-' + (App.ai.configured ? '135' : '215') + 'px)] min-h-[420px] flex flex-col card-base overflow-hidden">' +
        '<div class="p-4 bg-slate-50/80 border-b border-slate-200/70 shrink-0"><div class="flex items-center gap-2 mb-2"><span class="text-xs font-bold text-blue-600"><i class="fa-solid fa-wand-magic-sparkles mr-1"></i>一鍵提問（AI 會透過後端工具讀取你的資料）：</span></div>' +
        '<div class="flex flex-wrap gap-2">' + QUICK_PROMPTS.map(function (q, i) {
            return '<button type="button" data-q="' + i + '" class="px-3 py-1.5 rounded-full bg-white hover:bg-blue-50 text-slate-700 hover:text-blue-600 border border-slate-200 hover:border-blue-200 text-xs font-medium transition-all">' + esc(q) + '</button>';
        }).join('') + '</div></div>' +
        '<div id="chatBox" class="flex-1 overflow-y-auto p-5 space-y-4 bg-white"></div>' +
        '<form onsubmit="handleChatSubmit(event, \'page\')" class="p-4 bg-slate-50 border-t border-slate-200/70 flex gap-3 shrink-0">' +
        '<input type="text" id="aiInput" maxlength="500" autocomplete="off" placeholder="輸入問題，例如：幫我分析這個月的餐費是否超標？" class="flex-1 min-w-0 px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:border-blue-500">' +
        '<button type="submit" id="aiSend" class="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold flex items-center gap-2 shadow-sm"><span>發送</span><i class="fa-solid fa-paper-plane text-xs"></i></button></form></div></div>';
    main.querySelectorAll('button[data-q]').forEach(function (b) {
        b.addEventListener('click', function () { sendChat(QUICK_PROMPTS[Number(b.dataset.q)]); });
    });
    renderChatBoxes();
};
