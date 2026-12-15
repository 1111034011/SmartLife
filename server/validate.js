'use strict';
// 輸入驗證：失敗時丟出 ApiError(400, VALIDATION_ERROR)，訊息為使用者看得懂的繁體中文。
const { ApiError, round2 } = require('./util');
const dates = require('./dates');

function fail(field, message) {
  throw new ApiError(400, 'VALIDATION_ERROR', message, { field: field });
}

function str(v, field, label, opts) {
  opts = opts || {};
  const max = opts.max || 100;
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
    if (opts.required) fail(field, label + '為必填欄位');
    return opts.def !== undefined ? opts.def : '';
  }
  if (typeof v !== 'string' && typeof v !== 'number') fail(field, label + '格式不正確');
  const s = String(v).trim();
  if (s.length > max) fail(field, label + '不可超過 ' + max + ' 個字');
  return s;
}

function money(v, field, label, opts) {
  opts = opts || {};
  if (v === undefined || v === null || v === '') {
    if (opts.required === false) return opts.def !== undefined ? opts.def : null;
    fail(field, label + '為必填欄位');
  }
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim());
  if (!isFinite(n)) fail(field, label + '必須是數字');
  const min = opts.min !== undefined ? opts.min : 0;
  const max = opts.max !== undefined ? opts.max : 1e9;
  if (opts.allowZero) {
    if (n < 0) fail(field, label + '不可為負數');
  } else if (n <= 0) {
    fail(field, label + '必須大於 0');
  }
  if (n < min) fail(field, label + '不可小於 ' + min);
  if (n > max) fail(field, label + '超出合理範圍（上限 ' + max.toLocaleString('en-US') + '）');
  return round2(n);
}

function int(v, field, label, opts) {
  opts = opts || {};
  if (v === undefined || v === null || v === '') {
    if (opts.required === false) return opts.def !== undefined ? opts.def : null;
    fail(field, label + '為必填欄位');
  }
  const n = Number(v);
  if (!isFinite(n) || Math.floor(n) !== n) fail(field, label + '必須是整數');
  if (opts.min !== undefined && n < opts.min) fail(field, label + '不可小於 ' + opts.min);
  if (opts.max !== undefined && n > opts.max) fail(field, label + '不可大於 ' + opts.max);
  return n;
}

function date(v, field, label, opts) {
  opts = opts || {};
  if (v === undefined || v === null || v === '') {
    if (opts.required === false) return opts.def !== undefined ? opts.def : '';
    fail(field, label + '為必填欄位');
  }
  if (!dates.isValidDate(v)) fail(field, label + '格式不正確，請使用 YYYY-MM-DD 且為真實存在的日期');
  if (opts.min && v < opts.min) fail(field, label + '不可早於 ' + opts.min);
  if (opts.max && v > opts.max) fail(field, label + '不可晚於 ' + opts.max);
  return v;
}

function oneOf(v, field, label, list, opts) {
  opts = opts || {};
  if (v === undefined || v === null || v === '') {
    if (opts.def !== undefined) return opts.def;
    fail(field, label + '為必填欄位');
  }
  if (list.indexOf(v) === -1) fail(field, label + '必須是以下其中之一：' + list.join('、'));
  return v;
}

function obj(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    throw new ApiError(400, 'VALIDATION_ERROR', '請求內容格式不正確');
  }
  return v;
}

module.exports = { fail: fail, str: str, money: money, int: int, date: date, oneOf: oneOf, obj: obj };
