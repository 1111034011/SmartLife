'use strict';
// JSON 檔案儲存：
//   data/system.json          使用者帳號與登入 Session
//   data/users/<userId>.json  每位使用者各自一個檔案（資料隔離由結構保證）
// 寫入採「先寫暫存檔再 rename」的原子寫入，避免寫到一半當機造成檔案損毀。
const fs = require('fs');
const path = require('path');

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
  constructor(dir) {
    this.dir = dir;
    this.usersDir = path.join(dir, 'users');
    mkdirp(this.usersDir);
    this.sysFile = path.join(dir, 'system.json');
    this.sys = { users: [], sessions: [] };
    if (fs.existsSync(this.sysFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.sysFile, 'utf8'));
        this.sys = { users: parsed.users || [], sessions: parsed.sessions || [] };
      } catch (e) {
        throw new Error('無法讀取 ' + this.sysFile + '，檔案可能已損毀：' + e.message);
      }
    }
    this.cache = new Map();
  }

  saveSystem() {
    atomicWrite(this.sysFile, JSON.stringify(this.sys));
  }

  userFile(userId) {
    if (!USER_ID_RE.test(String(userId))) throw new Error('invalid user id');
    return path.join(this.usersDir, userId + '.json');
  }

  getUserData(userId) {
    if (this.cache.has(userId)) return this.cache.get(userId);
    const file = this.userFile(userId);
    let data = defaultUserData();
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        data = Object.assign(defaultUserData(), parsed);
        data.settings = Object.assign(defaultUserData().settings, parsed.settings || {});
      } catch (e) {
        throw new Error('無法讀取 ' + file + '，檔案可能已損毀：' + e.message);
      }
    }
    this.cache.set(userId, data);
    return data;
  }

  saveUserData(userId) {
    const data = this.cache.get(userId);
    if (!data) return;
    atomicWrite(this.userFile(userId), JSON.stringify(data));
  }
}

module.exports = { Store: Store, defaultUserData: defaultUserData };
