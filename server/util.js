'use strict';
const crypto = require('crypto');

class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details || null;
  }
}

function newId() {
  return crypto.randomBytes(8).toString('hex');
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function round1(n) {
  return Math.round((Number(n) + Number.EPSILON) * 10) / 10;
}

// 百分比變化：基準為 0 時回傳 null（無法比較），不產生 Infinity / NaN
function pctChange(current, previous) {
  if (!isFinite(previous) || previous === 0) return null;
  return round1(((current - previous) / Math.abs(previous)) * 100);
}

function sum(list, pick) {
  let s = 0;
  for (let i = 0; i < list.length; i++) s += Number(pick ? pick(list[i]) : list[i]) || 0;
  return round2(s);
}

function nowIso() {
  return new Date().toISOString();
}

module.exports = { ApiError, newId, round2, round1, pctChange, sum, nowIso };
