'use strict';
// 日期一律以 'YYYY-MM-DD' 字串表示，並用 UTC 運算，避免時區造成日期邊界錯誤。
const RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RE_MONTH = /^(\d{4})-(\d{2})$/;

function pad(n) { return n < 10 ? '0' + n : String(n); }

function parseDate(s) {
  if (typeof s !== 'string') return null;
  const m = RE.exec(s);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y: y, m: mo, d: d };
}

function isValidDate(s) { return parseDate(s) !== null; }

function isValidMonth(s) {
  const m = typeof s === 'string' ? RE_MONTH.exec(s) : null;
  return !!m && +m[2] >= 1 && +m[2] <= 12;
}

function fmt(y, m, d) { return y + '-' + pad(m) + '-' + pad(d); }

function toUtc(s) {
  const p = parseDate(s);
  return Date.UTC(p.y, p.m - 1, p.d);
}

function fromUtc(ms) {
  const dt = new Date(ms);
  return fmt(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function addDays(s, n) { return fromUtc(toUtc(s) + n * 86400000); }

// b - a（天數）
function diffDays(a, b) { return Math.round((toUtc(b) - toUtc(a)) / 86400000); }

function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

function monthKey(s) { return s.slice(0, 7); }

function monthRange(ym) {
  const m = RE_MONTH.exec(ym);
  const y = +m[1], mo = +m[2];
  return { from: fmt(y, mo, 1), to: fmt(y, mo, daysInMonth(y, mo)), days: daysInMonth(y, mo) };
}

function shiftMonth(ym, n) {
  const m = RE_MONTH.exec(ym);
  const idx = (+m[1]) * 12 + (+m[2] - 1) + n;
  return Math.floor(idx / 12) + '-' + pad((idx % 12) + 1);
}

// 星期一為一週起點
function weekStart(s) {
  const dow = new Date(toUtc(s)).getUTCDay();
  return addDays(s, -((dow + 6) % 7));
}

// 日期加 n 個月；以 anchorDay（原始日）為準，遇到小月自動退到月底
function addMonthsClamped(s, n, anchorDay) {
  const p = parseDate(s);
  const ym = shiftMonth(p.y + '-' + pad(p.m), n);
  const y = +ym.slice(0, 4), m = +ym.slice(5, 7);
  const day = Math.min(anchorDay || p.d, daysInMonth(y, m));
  return fmt(y, m, day);
}

function todayStr(cfg) {
  if (cfg && cfg.appToday && isValidDate(cfg.appToday)) return cfg.appToday;
  // 以台北時間（UTC+8）判斷「今天」
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

module.exports = {
  parseDate: parseDate, isValidDate: isValidDate, isValidMonth: isValidMonth, addDays: addDays,
  diffDays: diffDays, daysInMonth: daysInMonth, monthKey: monthKey, monthRange: monthRange,
  shiftMonth: shiftMonth, weekStart: weekStart, addMonthsClamped: addMonthsClamped, todayStr: todayStr
};
