'use strict';
// 資料儲存有兩種模式（API 完全相同）：
//
// 1) 檔案模式（預設）
//      data/system.json          使用者帳號與登入 Session
//      data/users/<userId>.json  每位使用者各自一個檔案（資料隔離由結構保證）
//    寫入採「先寫暫存檔再 rename」的原子寫入，避免寫到一半當機造成檔案損毀。
//
// 2) Upstash Redis 模式（設定 UPSTASH_REDIS_REST_URL 與 UPSTASH_REDIS_REST_TOKEN 後啟用）
//      <prefix>system          使用者帳號與登入 Session
//      <prefix>user:<userId>   每位使用者各自一個 key
//    給 Render 免費方案這類「重啟就清空本機檔案」的平台使用，資料存在平台外面。
//    啟動時先把全部資料載入記憶體，讀取不用等網路；寫入先更新記憶體，再非同步、合併地寫到 Redis，
//    失敗會自動重試，收到 SIGTERM 時 index.js 會呼叫 flush() 把尚未寫出的資料寫完。
//    只適合單一執行個體（Render 免費方案本來就只有一個）。
const fs = require('fs');
const path = require('path');
const { UpstashRest } = require('./upstash');

const USER_ID_RE = /^[a-f0-9]{16}$/;

function defaultUserData() {
  return {
    version: 1,
    settings: { displayName: '', monthlyBudget: 0, savingsReserve: 0, alertThreshold: 80 },
    transactions: [],
    categoryBudgets: [],
    bills: [],            // 固定帳單與訂閱（kind: bill | subscription）
    savingsGoals: [],
    savingsDeposits: [],
    stockTrades: [],      // buy | sell | dividend
    stockPrices: {},      // 使用者手動輸入的價格 { [symbol]: { price, updatedAt } }
    watchlist: [],
    favorites: [],        // 收藏的比價結果快照（product | hotel | transport）
    manualItems: [],      // 使用者手動新增的比價項目
    meals: [],
    pendingActions: [],   // AI 提出、等待使用者確認的資料異動
    demoLoaded: false
  };
}

function mergeUserData(parsed) {
  const data = Object.assign(defaultUserData(), parsed);
  data.settings = Object.assign(defaultUserData().settings, (parsed && parsed.settings) || {});
  return data;
}

function atomicWrite(file, text) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

function mkdirp(dir) {
  if (!fs.existsSync(dir)) {
    mkdirp(path.dirname(dir));
    try { fs.mkdirSync(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
}

class Store {
  // redisCfg：{ url, token, prefix, timeoutMs, allowInsecure }；url／token 都有值才啟用 Redis 模式
  constructor(dir, redisCfg) {
    this.dir = dir;
    this.sys = { users: [], sessions: [] };
    this.cache = new Map();
    this.remote = null;

    if (redisCfg && redisCfg.url && redisCfg.token) {
      this.mode = 'redis';
      this.remote = new UpstashRest(redisCfg);
      this.prefix = redisCfg.prefix || 'smartlife:';
      this.pending = new Map();     // key -> 最新一版要寫出的 JSON 文字
      this.flushing = null;
      this.retryTimer = null;
      this.failures = 0;
      return;
    }

    this.mode = 'file';
    this.usersDir = path.join(dir, 'users');
    mkdirp(this.usersDir);
    this.sysFile = path.join(dir, 'system.json');
    if (fs.existsSync(this.sysFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.sysFile, 'utf8'));
        this.sys = { users: parsed.users || [], sessions: parsed.sessions || [] };
      } catch (e) {
        throw new Error('無法讀取 ' + this.sysFile + '，檔案可能已損毀：' + e.message);
      }
    }
  }

  describe() {
    return this.mode === 'redis' ? 'Upstash Redis（資料存在平台外，重啟不會消失）' : ('本機 JSON 檔案：' + this.dir);
  }

  // 啟動時呼叫一次。檔案模式沒有事要做；Redis 模式把帳號與所有使用者資料載入記憶體。
  // 連不上 Redis 時直接拋錯讓伺服器不要啟動——否則會用空資料開始服務，之後的寫入會蓋掉雲端的真實資料。
  async init() {
    if (this.mode !== 'redis') return;
    const sysText = await this.remote.get(this.prefix + 'system');
    if (sysText) {
      let parsed;
      try { parsed = JSON.parse(sysText); } catch (e) { throw new Error('Redis 內的帳號資料格式損毀：' + e.message); }
      this.sys = { users: parsed.users || [], sessions: parsed.sessions || [] };
    }
    const ids = this.sys.users.map(function (u) { return u.id; }).filter(function (id) { return USER_ID_RE.test(String(id)); });
    const self = this;
    // 分批讀取，避免單次請求過大
    for (let i = 0; i < ids.length; i += 50) {
      const part = ids.slice(i, i + 50);
      const texts = await this.remote.pipeline(part.map(function (id) { return ['GET', self.prefix + 'user:' + id]; }));
      for (let j = 0; j < part.length; j++) {
        if (!texts[j]) continue;
        let parsed;
        try { parsed = JSON.parse(texts[j]); } catch (e) { throw new Error('Redis 內使用者 ' + part[j] + ' 的資料格式損毀：' + e.message); }
        this.cache.set(part[j], mergeUserData(parsed));
      }
    }
  }

  // ---- Redis 寫入佇列（合併＋重試）----
  _enqueue(key, text) {
    this.pending.set(key, text);
    this._kick();
  }

  _kick() {
    if (this.flushing || this.retryTimer || !this.pending.size) return;
    const self = this;
    this.flushing = this._drain().then(function () {
      self.flushing = null;
      self._kick();
    });
  }

  async _drain() {
    while (this.pending.size) {
      const batch = Array.from(this.pending.entries());
      try {
        await this.remote.pipeline(batch.map(function (e) { return ['SET', e[0], e[1]]; }));
        const self = this;
        batch.forEach(function (e) { if (self.pending.get(e[0]) === e[1]) self.pending.delete(e[0]); });
        this.failures = 0;
      } catch (e) {
        this.failures++;
        const delay = Math.min(30000, 1000 * Math.pow(2, this.failures - 1));
        console.error('[store] 寫入 Upstash 失敗，' + Math.round(delay / 1000) + ' 秒後重試：' + e.message);
        const self = this;
        this.retryTimer = setTimeout(function () { self.retryTimer = null; self._kick(); }, delay);
        if (this.retryTimer.unref) this.retryTimer.unref();
        return;
      }
    }
  }

  // 把尚未寫出的資料寫完；全部寫成功回傳 true。檔案模式永遠是 true。
  async flush() {
    if (this.mode !== 'redis') return true;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this._kick();
    while (this.flushing) await this.flushing;
    return this.pending.size === 0;
  }

  // ---- 對外 API ----
  saveSystem() {
    const text = JSON.stringify(this.sys);
    if (this.mode === 'redis') return this._enqueue(this.prefix + 'system', text);
    atomicWrite(this.sysFile, text);
  }

  userFile(userId) {
    if (!USER_ID_RE.test(String(userId))) throw new Error('invalid user id');
    return path.join(this.usersDir, userId + '.json');
  }

  getUserData(userId) {
    if (this.cache.has(userId)) return this.cache.get(userId);
    if (!USER_ID_RE.test(String(userId))) throw new Error('invalid user id');
    let data = defaultUserData();
    if (this.mode === 'file') {
      const file = this.userFile(userId);
      if (fs.existsSync(file)) {
        try {
          data = mergeUserData(JSON.parse(fs.readFileSync(file, 'utf8')));
        } catch (e) {
          throw new Error('無法讀取 ' + file + '，檔案可能已損毀：' + e.message);
        }
      }
    }
    this.cache.set(userId, data);
    return data;
  }

  saveUserData(userId) {
    const data = this.cache.get(userId);
    if (!data) return;
    const text = JSON.stringify(data);
    if (this.mode === 'redis') return this._enqueue(this.prefix + 'user:' + userId, text);
    atomicWrite(this.userFile(userId), text);
  }
}

module.exports = { Store: Store, defaultUserData: defaultUserData };
