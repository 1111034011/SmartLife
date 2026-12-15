'use strict';
const crypto = require('crypto');
const { ApiError, newId, nowIso } = require('./util');
const V = require('./validate');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return 'scrypt$' + salt.toString('hex') + '$' + hash.toString('hex');
}

function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// 登入嘗試限流（記憶體內）：每個 ip+email 10 分鐘內最多 10 次失敗
const attempts = new Map();
function checkThrottle(key) {
  const now = Date.now();
  const rec = attempts.get(key);
  if (rec && now - rec.first > 10 * 60 * 1000) attempts.delete(key);
  const cur = attempts.get(key);
  if (cur && cur.count >= 10) {
    throw new ApiError(429, 'TOO_MANY_ATTEMPTS', '嘗試次數過多，請 10 分鐘後再試');
  }
}
function recordFailure(key) {
  const cur = attempts.get(key);
  if (cur) cur.count++; else attempts.set(key, { count: 1, first: Date.now() });
}

function publicUser(user) {
  return { id: user.id, email: user.email, displayName: user.displayName };
}

function createSession(app, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const ttl = app.cfg.sessionTtlDays * 86400 * 1000;
  const sys = app.store.sys;
  const now = Date.now();
  sys.sessions = sys.sessions.filter(function (s) { return s.expiresAt > now; });
  sys.sessions.push({ tokenHash: hashToken(token), userId: userId, expiresAt: now + ttl, createdAt: nowIso() });
  app.store.saveSystem();
  return { token: token, maxAgeSec: Math.floor(ttl / 1000) };
}

function register(app, body) {
  if (!app.cfg.allowRegistration) throw new ApiError(403, 'REGISTRATION_CLOSED', '目前不開放註冊新帳號');
  V.obj(body);
  const email = V.str(body.email, 'email', 'Email', { required: true, max: 120 }).toLowerCase();
  if (!EMAIL_RE.test(email)) V.fail('email', 'Email 格式不正確');
  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < 8) V.fail('password', '密碼至少需要 8 個字元');
  if (password.length > 200) V.fail('password', '密碼過長');
  const displayName = V.str(body.displayName, 'displayName', '顯示名稱', { max: 30, def: '' }) || email.split('@')[0];
  const sys = app.store.sys;
  if (sys.users.some(function (u) { return u.email === email; })) {
    throw new ApiError(409, 'EMAIL_EXISTS', '此 Email 已註冊過，請直接登入');
  }
  const user = { id: newId(), email: email, displayName: displayName, passwordHash: hashPassword(password), createdAt: nowIso() };
  sys.users.push(user);
  app.store.saveSystem();
  const data = app.store.getUserData(user.id);
  data.settings.displayName = displayName;
  app.store.saveUserData(user.id);
  return { user: user, session: createSession(app, user.id) };
}

function login(app, body, ip) {
  V.obj(body);
  const email = String(body.email || '').trim().toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  const key = ip + '|' + email;
  checkThrottle(key);
  const user = app.store.sys.users.find(function (u) { return u.email === email; });
  // 即使帳號不存在也做一次雜湊運算，避免從回應時間推測帳號是否存在
  const ok = user ? verifyPassword(password, user.passwordHash) : (verifyPassword(password, 'scrypt$00$00'), false);
  if (!ok) {
    recordFailure(key);
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Email 或密碼不正確');
  }
  attempts.delete(key);
  return { user: user, session: createSession(app, user.id) };
}

function findSession(app, token) {
  if (!token) return null;
  const h = hashToken(token);
  const now = Date.now();
  const s = app.store.sys.sessions.find(function (x) { return x.tokenHash === h && x.expiresAt > now; });
  if (!s) return null;
  const user = app.store.sys.users.find(function (u) { return u.id === s.userId; });
  return user ? { user: user, session: s } : null;
}

function destroySession(app, token) {
  if (!token) return;
  const h = hashToken(token);
  app.store.sys.sessions = app.store.sys.sessions.filter(function (s) { return s.tokenHash !== h; });
  app.store.saveSystem();
}

module.exports = { register: register, login: login, findSession: findSession, destroySession: destroySession, publicUser: publicUser };
