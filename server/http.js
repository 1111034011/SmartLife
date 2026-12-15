'use strict';
// 極簡 HTTP 路由 + 靜態檔案伺服。回應格式一律：
//   成功 { ok: true, data }
//   失敗 { ok: false, error: { code, message, details } }
const fs = require('fs');
const path = require('path');
const { ApiError } = require('./util');
const auth = require('./auth');
const dates = require('./dates');
const bills = require('./domain/bills');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.csv': 'text/csv; charset=utf-8'
};

const MAX_BODY = 3 * 1024 * 1024;
const COOKIE_NAME = 'sid';

class Raw {
  constructor(status, headers, body) { this.status = status; this.headers = headers; this.body = body; }
}

// Server-Sent Events：由路由處理函式回傳，handler 會接手回應串流。
//   opts.onOpen(sse)      連線建立後呼叫（可立刻 send 初始資料）
//   opts.onClose()        連線結束（瀏覽器關閉、斷線、伺服器結束）時呼叫，且只呼叫一次
//   opts.onKeepalive()    每個 keepalive 週期呼叫；回傳 false 代表應中止（例如登入已失效）
class Sse {
  constructor(opts) {
    this.opts = opts || {};
    this.res = null;
    this.closed = false;
    this.timer = null;
  }
  start(req, res) {
    const self = this;
    try { req.socket.setTimeout(0); req.socket.setNoDelay(true); req.socket.setKeepAlive(true, 30000); } catch (e) { /* ignore */ }
    this.res = res;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write('retry: 10000\n\n');
    function done() {
      if (self.closed) return;
      self.closed = true;
      clearInterval(self.timer);
      try { if (self.opts.onClose) self.opts.onClose(); } catch (e) { /* ignore */ }
    }
    req.socket.on('close', done);
    res.on('close', done);
    res.on('error', done);
    this.timer = setInterval(function () {
      let keep = true;
      try { if (self.opts.onKeepalive) keep = self.opts.onKeepalive() !== false; } catch (e) { keep = false; }
      if (!keep) return self.end();
      self.comment('keepalive');
    }, this.opts.keepaliveMs || 20000);
    this.timer.unref();
    if (this.opts.onOpen) this.opts.onOpen(this);
  }
  send(event, data) {
    if (this.closed || !this.res) return false;
    if (this.res.writableLength > 1024 * 1024) { this.end(); return false; }   // 客戶端讀不動，中止避免堆積記憶體
    this.res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
    return true;
  }
  comment(text) {
    if (this.closed || !this.res) return;
    this.res.write(': ' + text + '\n\n');
  }
  end() {
    if (this.closed) return;
    try { this.res.end(); } catch (e) { /* ignore */ }
    this.res.emit('close');
  }
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach(function (p) {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
}

function sendJson(res, status, payload, extraHeaders) {
  const body = JSON.stringify(payload);
  const headers = Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  }, extraHeaders || {});
  res.writeHead(status, headers);
  res.end(body);
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let size = 0;
    req.on('data', function (c) {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new ApiError(413, 'PAYLOAD_TOO_LARGE', '上傳內容過大（上限 3MB）'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', function () {
      if (!size) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new ApiError(400, 'INVALID_JSON', '請求內容不是有效的 JSON')); }
    });
    req.on('error', reject);
  });
}

function compile(pattern) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:([a-zA-Z]+)/g, function (_, k) { keys.push(k); return '([^/]+)'; }) + '$');
  return { re: re, keys: keys };
}

function createRouter() {
  const routes = [];
  function add(method, pattern, opts, handler) {
    if (typeof opts === 'function') { handler = opts; opts = {}; }
    const c = compile(pattern);
    routes.push({ method: method, re: c.re, keys: c.keys, auth: opts.auth !== false, handler: handler });
  }
  return {
    get: function (p, o, h) { add('GET', p, o, h); },
    post: function (p, o, h) { add('POST', p, o, h); },
    put: function (p, o, h) { add('PUT', p, o, h); },
    del: function (p, o, h) { add('DELETE', p, o, h); },
    match: function (method, pathname) {
      for (let i = 0; i < routes.length; i++) {
        const r = routes[i];
        if (r.method !== method) continue;
        const m = r.re.exec(pathname);
        if (m) {
          const params = {};
          r.keys.forEach(function (k, idx) { params[k] = decodeURIComponent(m[idx + 1]); });
          return { route: r, params: params };
        }
      }
      return null;
    },
    hasPath: function (pathname) { return routes.some(function (r) { return r.re.test(pathname); }); }
  };
}

function setSessionCookie(app, res, token, maxAgeSec) {
  const parts = [COOKIE_NAME + '=' + token, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=' + maxAgeSec];
  if (app.cfg.cookieSecure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', COOKIE_NAME + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
}

function serveStatic(app, req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  let file;
  try { file = path.normalize(path.join(app.cfg.publicDir, decodeURIComponent(rel))); }
  catch (e) { res.writeHead(400); return res.end('Bad request'); }
  if (file.indexOf(app.cfg.publicDir) !== 0) { res.writeHead(403); return res.end('Forbidden'); }
  fs.stat(file, function (err, st) {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('找不到頁面');
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache'
    });
    fs.createReadStream(file).pipe(res);
  });
}

function handler(app, router) {
  return async function (req, res) {
    securityHeaders(res);
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch (e) { res.writeHead(400); return res.end(); }
    const pathname = url.pathname;

    if (pathname.indexOf('/api/') !== 0) {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
      return serveStatic(app, req, res, pathname);
    }

    try {
      const matched = router.match(req.method, pathname);
      if (!matched) {
        if (router.hasPath(pathname)) throw new ApiError(405, 'METHOD_NOT_ALLOWED', '不支援的請求方法');
        throw new ApiError(404, 'NOT_FOUND', '找不到此 API');
      }
      // CSRF 防護：寫入類請求若帶有 Origin，必須與 Host 相符
      if (req.method !== 'GET') {
        const origin = req.headers.origin;
        if (origin) {
          let oh = '';
          try { oh = new URL(origin).host; } catch (e) { oh = ''; }
          if (oh !== req.headers.host) throw new ApiError(403, 'BAD_ORIGIN', '來源網域不被允許');
        }
      }
      const cookies = parseCookies(req.headers.cookie);
      const token = cookies[COOKIE_NAME] || '';
      const body = (req.method === 'GET' || req.method === 'DELETE') ? {} : await readBody(req);
      const query = {};
      url.searchParams.forEach(function (v, k) { query[k] = v; });
      const ctx = {
        app: app, req: req, res: res, params: matched.params, query: query, body: body,
        ip: req.socket.remoteAddress || '', token: token, today: dates.todayStr(app.cfg),
        user: null, data: null, dirty: false,
        setSession: function (t, maxAge) { setSessionCookie(app, res, t, maxAge); },
        clearSession: function () { clearSessionCookie(res); },
        save: function () { ctx.dirty = true; }
      };
      if (matched.route.auth) {
        const found = auth.findSession(app, token);
        if (!found) throw new ApiError(401, 'UNAUTHENTICATED', '請先登入');
        ctx.user = found.user;
        ctx.data = app.store.getUserData(found.user.id);
        if (bills.rollover(ctx.data, ctx.today)) ctx.dirty = true;
      }
      const result = await matched.route.handler(ctx);
      if (ctx.user && (req.method !== 'GET' || ctx.dirty)) app.store.saveUserData(ctx.user.id);
      // 追蹤清單／持股可能改變了：同步行情訂閱（新增股票就訂閱，移除就取消）
      if (ctx.user && req.method !== 'GET' && app.quotes) {
        try { app.quotes.syncUser(ctx.user.id); } catch (e) { console.error('[server error] 同步行情訂閱失敗'); }
      }
      if (result instanceof Sse) return result.start(req, res);
      if (result instanceof Raw) {
        res.writeHead(result.status, result.headers);
        return res.end(result.body);
      }
      return sendJson(res, 200, { ok: true, data: result === undefined ? null : result });
    } catch (err) {
      if (err instanceof ApiError) {
        return sendJson(res, err.status, { ok: false, error: { code: err.code, message: err.message, details: err.details } });
      }
      console.error('[server error]', req.method, req.url, err && err.stack ? err.stack : err);
      return sendJson(res, 500, { ok: false, error: { code: 'INTERNAL_ERROR', message: '伺服器發生錯誤，請稍後再試', details: null } });
    }
  };
}

module.exports = { createRouter: createRouter, handler: handler, Raw: Raw, Sse: Sse };
