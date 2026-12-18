'use strict';
// Upstash Redis REST 客戶端（零依賴）。
// 只用到最少的指令：GET / SET，以 /pipeline 一次送多筆。
// Token 只放在 Authorization 標頭，錯誤訊息與日誌都不會包含 URL 的認證資訊或 Token。
const http = require('http');
const https = require('https');
const { URL } = require('url');

class UpstashRest {
  constructor(opts) {
    this.url = String(opts.url || '').replace(/\/+$/, '');
    this.token = opts.token || '';
    this.timeoutMs = opts.timeoutMs || 8000;
    this.allowInsecure = !!opts.allowInsecure;
  }

  _post(path, body) {
    const self = this;
    return new Promise(function (resolve, reject) {
      let u;
      try { u = new URL(self.url + path); } catch (e) { return reject(new Error('UPSTASH_REDIS_REST_URL 格式不正確')); }
      if (u.protocol !== 'https:' && !(self.allowInsecure && u.protocol === 'http:')) {
        return reject(new Error('UPSTASH_REDIS_REST_URL 必須是 https://'));
      }
      const payload = JSON.stringify(body);
      const lib = u.protocol === 'https:' ? https : http;
      const req = lib.request(u, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + self.token,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        }
      }, function (res) {
        const chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (e) { json = null; }
          if (res.statusCode === 401 || res.statusCode === 403) return reject(new Error('Upstash 驗證失敗（HTTP ' + res.statusCode + '），請檢查 UPSTASH_REDIS_REST_TOKEN'));
          if (res.statusCode < 200 || res.statusCode >= 300) {
            const msg = json && json.error ? String(json.error).slice(0, 200) : ('HTTP ' + res.statusCode);
            return reject(new Error('Upstash 回應錯誤：' + msg));
          }
          resolve(json);
        });
      });
      req.setTimeout(self.timeoutMs, function () { req.destroy(new Error('Upstash 連線逾時')); });
      req.on('error', function (e) { reject(new Error('無法連線到 Upstash：' + (e && e.message ? e.message : e))); });
      req.write(payload);
      req.end();
    });
  }

  // 一次送出多個指令，回傳對應的 result 陣列；任何一筆失敗就整批 reject
  async pipeline(commands) {
    if (!commands.length) return [];
    const out = await this._post('/pipeline', commands);
    if (!Array.isArray(out) || out.length !== commands.length) throw new Error('Upstash 回應格式不正確');
    return out.map(function (r) {
      if (r && r.error) throw new Error('Upstash 指令失敗：' + String(r.error).slice(0, 200));
      return r ? r.result : null;
    });
  }

  async get(key) { return (await this.pipeline([['GET', key]]))[0]; }
  async set(key, value) { await this.pipeline([['SET', key, value]]); }
}

module.exports = { UpstashRest: UpstashRest };
