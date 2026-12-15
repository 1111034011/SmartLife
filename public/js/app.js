'use strict';
// 啟動、登入與登出

let authMode = 'login';

function setAuthMode(mode) {
    authMode = mode;
    const isLogin = mode === 'login';
    document.getElementById('tabLogin').className = 'py-2 rounded-lg text-sm font-semibold transition-all ' + (isLogin ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
    document.getElementById('tabRegister').className = 'py-2 rounded-lg text-sm font-semibold transition-all ' + (!isLogin ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500');
    document.getElementById('authNameWrap').classList.toggle('hidden', isLogin);
    document.getElementById('authPwHint').classList.toggle('hidden', isLogin);
    document.getElementById('authPassword').autocomplete = isLogin ? 'current-password' : 'new-password';
    document.getElementById('authSubmit').textContent = isLogin ? '登入' : '建立帳號並登入';
    document.getElementById('authError').classList.add('hidden');
}

function showAuth(notice) {
    App.user = null;
    runPageCleanups();
    destroyCharts();
    resetChat();
    document.getElementById('appShell').classList.add('hidden');
    document.getElementById('authScreen').classList.remove('hidden');
    const n = document.getElementById('authNotice');
    n.textContent = notice || '';
    n.classList.toggle('hidden', !notice);
    while (modalStack.length) modalStack[modalStack.length - 1].close();
    toggleFloatingAI(false);
    document.getElementById('authPassword').value = '';
}

async function startApp() {
    const b = await api('GET', '/api/bootstrap');
    applyBootstrap(b);
    loadChat();
    document.getElementById('authScreen').classList.add('hidden');
    document.getElementById('appShell').classList.remove('hidden');
    if (!/^#\/[a-z]+/.test(location.hash)) history.replaceState(null, '', '#/dashboard');
    renderPage();
}

async function logout() {
    try { await api('POST', '/api/auth/logout', {}); } catch (e) { /* 即使失敗也回到登入畫面 */ }
    showAuth('你已登出');
}

function boot() {
    setAuthMode('login');
    document.getElementById('tabLogin').addEventListener('click', function () { setAuthMode('login'); });
    document.getElementById('tabRegister').addEventListener('click', function () { setAuthMode('register'); });
    document.getElementById('authForm').addEventListener('submit', async function (e) {
        e.preventDefault();
        const err = document.getElementById('authError');
        const btn = document.getElementById('authSubmit');
        err.classList.add('hidden');
        const email = document.getElementById('authEmail').value.trim();
        const password = document.getElementById('authPassword').value;
        if (!email || !password) { err.textContent = '請輸入 Email 與密碼'; err.classList.remove('hidden'); return; }
        const label = btn.textContent;
        btn.disabled = true; btn.textContent = '處理中…';
        try {
            if (authMode === 'register') {
                await api('POST', '/api/auth/register', { email: email, password: password, displayName: document.getElementById('authName').value.trim() });
            } else {
                await api('POST', '/api/auth/login', { email: email, password: password });
            }
            document.getElementById('authNotice').classList.add('hidden');
            await startApp();
        } catch (ex) {
            err.textContent = ex.message;
            err.classList.remove('hidden');
        }
        btn.disabled = false; btn.textContent = label;
    });

    api('GET', '/api/auth/me').then(startApp).catch(function (e) {
        if (e.code === 'NETWORK') { showAuth('無法連線到伺服器，請確認後端已啟動（npm start）。'); return; }
        showAuth('');
    });
}

window.addEventListener('DOMContentLoaded', boot);
