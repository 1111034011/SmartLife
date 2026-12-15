'use strict';

// RFC 4180 風格解析：支援引號、逗號與換行包在欄位內、"" 跳脫、BOM、CRLF
function parseCsv(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = [];
  let row = [], field = '', inQuotes = false, i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"' && field === '') { inQuotes = true; i++; continue; }
    if (c === ',') { row.push(field); field = ''; i++; continue; }
    if (c === '\r') { i++; continue; }
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
    field += c; i++;
  }
  if (inQuotes) {
    const err = new Error('CSV 中有未結束的引號（"），請檢查檔案格式');
    err.code = 'CSV_UNCLOSED_QUOTE';
    throw err;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(function (r) { return !(r.length === 1 && r[0].trim() === ''); });
}

// 防止試算表公式注入：文字欄位若以 = + - @ 開頭，前面補單引號
function safeCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

function unsafeCell(s) {
  return /^'[=+\-@]/.test(s) ? s.slice(1) : s;
}

function toCsv(header, rows, textCols) {
  textCols = textCols || [];
  const lines = ['\uFEFF' + header.join(',')];
  rows.forEach(function (r) {
    lines.push(r.map(function (v, idx) {
      return textCols.indexOf(idx) !== -1 ? safeCell(v) : String(v);
    }).join(','));
  });
  return lines.join('\r\n') + '\r\n';
}

module.exports = { parseCsv: parseCsv, toCsv: toCsv, unsafeCell: unsafeCell };
