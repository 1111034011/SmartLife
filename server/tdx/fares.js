'use strict';
/*
 * TDX 票價查詢（只串接官方有提供票價欄位的資料服務）
 * ------------------------------------------------------------
 * 端點（依 TDX Swagger／資料服務目錄確認）：
 *   台鐵車站 v2：GET /v2/Rail/TRA/Station
 *   台鐵起迄票價 v2：GET /v2/Rail/TRA/ODFare/{OriginStationID}/to/{DestinationStationID}
 *   高鐵車站 v2：GET /v2/Rail/THSR/Station
 *   高鐵起迄票價 v2：GET /v2/Rail/THSR/ODFare/{OriginStationID}/to/{DestinationStationID}
 *   公路客運票價 v2：GET /v2/Bus/RouteFare/InterCity
 *   （選用）台鐵／高鐵每日時刻表 OD，僅補班次時間，不當作票價來源
 *
 * 市區公車／捷運／機票：本專案未串接可用票價，不顯示對應運具選項。
 */
const { SOURCE_NAME } = require('./client');
const { ApiError } = require('../util');

const CITY_ALIASES = {
  台北: ['台北', '臺北', '台北市', '臺北市'],
  臺北: ['台北', '臺北', '台北市', '臺北市'],
  新北: ['新北', '新北市'],
  基隆: ['基隆', '基隆市'],
  桃園: ['桃園', '桃園市', '中壢'],
  新竹: ['新竹', '新竹市', '新竹縣'],
  苗栗: ['苗栗', '苗栗縣'],
  台中: ['台中', '臺中', '台中市', '臺中市'],
  臺中: ['台中', '臺中', '台中市', '臺中市'],
  彰化: ['彰化', '彰化縣'],
  南投: ['南投', '南投縣'],
  雲林: ['雲林', '雲林縣'],
  嘉義: ['嘉義', '嘉義市', '嘉義縣'],
  台南: ['台南', '臺南', '台南市', '臺南市'],
  臺南: ['台南', '臺南', '台南市', '臺南市'],
  高雄: ['高雄', '高雄市'],
  屏東: ['屏東', '屏東縣'],
  宜蘭: ['宜蘭', '宜蘭縣'],
  花蓮: ['花蓮', '花蓮縣'],
  台東: ['台東', '臺東', '台東縣', '臺東縣'],
  臺東: ['台東', '臺東', '台東縣', '臺東縣'],
  南港: ['南港'],
  板橋: ['板橋'],
  左營: ['左營']
};

const TRA_PREF = {
  台北: '臺北', 臺北: '臺北', 台北市: '臺北', 臺北市: '臺北',
  台中: '臺中', 臺中: '臺中', 台中市: '臺中', 臺中市: '臺中',
  台南: '臺南', 臺南: '臺南', 台南市: '臺南', 臺南市: '臺南',
  高雄: '高雄', 高雄市: '高雄',
  桃園: '桃園', 新竹: '新竹', 嘉義: '嘉義', 花蓮: '花蓮',
  台東: '臺東', 臺東: '臺東', 宜蘭: '宜蘭', 基隆: '基隆',
  彰化: '彰化', 苗栗: '苗栗', 南投: '南投', 雲林: '斗六',
  屏東: '屏東', 新北: '板橋', 板橋: '板橋', 南港: '南港'
};

const THSR_PREF = {
  台北: '台北', 臺北: '台北', 台北市: '台北', 臺北市: '台北',
  台中: '台中', 臺中: '台中', 台中市: '台中', 臺中市: '台中',
  台南: '台南', 臺南: '台南', 台南市: '台南', 臺南市: '台南',
  高雄: '左營', 高雄市: '左營', 左營: '左營',
  桃園: '桃園', 新竹: '新竹', 苗栗: '苗栗', 彰化: '彰化',
  雲林: '雲林', 嘉義: '嘉義', 板橋: '板橋', 南港: '南港'
};

const TICKET_TYPE = { 1: '一般票', 2: '來回票', 3: '電子票證', 4: '回數票', 5: '定期票', 6: '團體票', 7: '悠遊卡', 8: '一卡通', 9: '愛金卡', 10: '有錢卡' };
const FARE_CLASS = { 1: '成人', 2: '學生', 3: '孩童', 4: '敬老', 5: '愛心', 6: '愛心孩童', 7: '團體', 8: '軍警', 9: '愛心優待' };
const TRAIN_TYPE = {
  1: '太魯閣', 2: '普悠瑪', 3: '自強', 4: '莒光', 5: '復興', 6: '區間', 7: '普快', 10: '區間快',
  11: '商務', 12: '標準', 13: '自由'
};

function zh(obj) {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  return obj.Zh_tw || obj.zh_tw || obj.En || obj.en || '';
}

function normalize(s) {
  return String(s || '').trim().replace(/\s+/g, '').replace(/台/g, '臺');
}

function variants(q) {
  const raw = String(q || '').trim();
  const set = {};
  function add(x) { if (x) set[x] = true; }
  add(raw);
  add(raw.replace(/台/g, '臺'));
  add(raw.replace(/臺/g, '台'));
  Object.keys(CITY_ALIASES).forEach(function (k) {
    if (raw.indexOf(k) >= 0 || normalize(raw).indexOf(normalize(k)) >= 0) {
      CITY_ALIASES[k].forEach(add);
    }
  });
  return Object.keys(set);
}

function pickStation(list, query, prefMap) {
  const v = variants(query);
  const nq = normalize(query);
  const prefName = prefMap[query] || prefMap[nq] || prefMap[String(query).replace(/臺/g, '台')] || null;
  const scored = [];
  list.forEach(function (st) {
    const name = zh(st.StationName);
    const nn = normalize(name);
    let score = 0;
    if (prefName && (name === prefName || nn === normalize(prefName))) score = 1000;
    else if (v.some(function (x) { return name === x || nn === normalize(x); })) score = 900;
    else if (v.some(function (x) { return nn.indexOf(normalize(x)) === 0 || name.indexOf(x) === 0; })) score = 700;
    else if (v.some(function (x) { return nn.indexOf(normalize(x)) >= 0 || name.indexOf(x) >= 0; })) score = 500;
    else if (st.StationAddress && v.some(function (x) { return String(st.StationAddress).indexOf(x) >= 0; })) score = 200;
    if (score > 0) scored.push({ st: st, score: score, name: name });
  });
  scored.sort(function (a, b) { return b.score - a.score; });
  return scored[0] || null;
}

function labelTicket(code) { return TICKET_TYPE[code] || (code != null ? '票種代碼 ' + code : ''); }
function labelClass(code) { return FARE_CLASS[code] || (code != null ? '票價等級 ' + code : ''); }
function labelTrain(code) { return TRAIN_TYPE[code] || (code != null ? '車種代碼 ' + code : ''); }

function officialUrl(mode) {
  if (mode === '台鐵') return 'https://www.railway.gov.tw/tra-tip-web/tip';
  if (mode === '高鐵') return 'https://www.thsrc.com.tw/';
  return '';
}

function iso(ms) {
  try { return new Date(ms).toISOString(); } catch (e) { return ''; }
}

function asArray(json) {
  if (Array.isArray(json)) return json;
  if (json && Array.isArray(json.Fares)) return [json];
  if (json && Array.isArray(json.StationFares)) return json.StationFares;
  return [];
}

class TdxFares {
  constructor(client, opts) {
    this.client = client;
    this.log = (opts && opts.log) || function () {};
    this.traStations = null;
    this.thsrStations = null;
    this.busFares = null;
    this.busFetchedAt = 0;
  }

  describeModes() {
    return [
      { id: 'tra', name: '台鐵', hasFare: true, dataService: '臺鐵票價資料／起迄站票價 v2' },
      { id: 'thsr', name: '高鐵', hasFare: true, dataService: '高鐵票價資料／起迄站票價 v2' },
      { id: 'intercity', name: '公路客運', hasFare: true, dataService: '公路客運票價資料／路線票價 InterCity v2' }
    ];
  }

  async search(params) {
    if (!this.client.isConfigured()) {
      throw new ApiError(503, 'TDX_NOT_CONFIGURED', '尚未設定後端環境變數 TDX_CLIENT_ID／TDX_CLIENT_SECRET。請至交通部 TDX 申請金鑰後填入 .env 並重啟伺服器。');
    }
    const origin = String(params.origin || '').trim();
    const destination = String(params.destination || '').trim();
    const date = String(params.date || '').trim();
    const mode = String(params.mode || 'all').trim().toLowerCase();
    const adults = Math.max(1, Math.min(9, Number(params.adults) || 1));
    if (!origin || !destination) throw new ApiError(400, 'VALIDATION', '請填寫出發地與目的地。');
    if (normalize(origin) === normalize(destination)) throw new ApiError(400, 'VALIDATION', '出發地與目的地不可相同。');

    const want = {
      tra: mode === 'all' || mode === 'tra' || mode === '台鐵',
      thsr: mode === 'all' || mode === 'thsr' || mode === '高鐵',
      intercity: mode === 'all' || mode === 'intercity' || mode === 'bus' || mode === '公路客運'
    };

    const queriedAt = iso(Date.now());
    const items = [];
    const notices = [];
    const errors = [];

    async function run(label, fn) {
      try {
        const part = await fn();
        if (part && part.items) part.items.forEach(function (x) { items.push(x); });
        if (part && part.notice) notices.push(part.notice);
      } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        errors.push({ mode: label, code: e && e.code ? e.code : 'TDX_ERROR', message: msg });
      }
    }

    const self = this;
    if (want.tra) await run('台鐵', function () { return self._searchTra(origin, destination, date, adults, queriedAt); });
    if (want.thsr) await run('高鐵', function () { return self._searchThsr(origin, destination, date, adults, queriedAt); });
    if (want.intercity) await run('公路客運', function () { return self._searchIntercity(origin, destination, adults, queriedAt); });

    items.sort(function (a, b) {
      const pa = a.pricePerPerson == null ? Infinity : a.pricePerPerson;
      const pb = b.pricePerPerson == null ? Infinity : b.pricePerPerson;
      return pa - pb;
    });

    if (!items.length && errors.length && !notices.length) {
      // 全部運具都失敗 → 拋出第一個錯誤
      throw new ApiError(errors[0].code === 'TDX_AUTH_FAILED' || errors[0].code === 'TDX_NOT_CONFIGURED' ? 401 : 502,
        errors[0].code, errors[0].message);
    }

    return {
      items: items,
      count: items.length,
      queriedAt: queriedAt,
      source: SOURCE_NAME,
      modes: this.describeModes(),
      notices: notices,
      partialErrors: errors,
      disclaimer: '票價與班次以營運業者公告為準，請於購票前再次確認。本站僅串接交通部 TDX 公開票價資料，不保證即時有位或促銷價。'
    };
  }

  async _traStationList() {
    if (this.traStations) return this.traStations;
    const res = await this.client.get('v2/Rail/TRA/Station', { cacheSeconds: 6 * 3600 });
    const list = Array.isArray(res.json) ? res.json : [];
    this.traStations = list;
    return list;
  }

  async _thsrStationList() {
    if (this.thsrStations) return this.thsrStations;
    const res = await this.client.get('v2/Rail/THSR/Station', { cacheSeconds: 6 * 3600 });
    const list = Array.isArray(res.json) ? res.json : [];
    this.thsrStations = list;
    return list;
  }

  async _searchTra(origin, destination, date, adults, queriedAt) {
    const list = await this._traStationList();
    const o = pickStation(list, origin, TRA_PREF);
    const d = pickStation(list, destination, TRA_PREF);
    if (!o || !d) {
      return { items: [], notice: '台鐵：找不到符合「' + origin + '」或「' + destination + '」的車站名稱，請改用車站名（例如：臺北、臺中）。' };
    }
    if (o.st.StationID === d.st.StationID) {
      return { items: [], notice: '台鐵：解析後的起訖站相同（' + o.name + '），請改用更明確的站名。' };
    }
    const path = 'v2/Rail/TRA/ODFare/' + encodeURIComponent(o.st.StationID) + '/to/' + encodeURIComponent(d.st.StationID);
    const res = await this.client.get(path, { cacheSeconds: 3600 });
    const rows = asArray(res.json);
    const items = [];
    const dataUpdated = (rows[0] && rows[0].UpdateTime) || '';
    rows.forEach(function (row) {
      const trainType = row.TrainType;
      const fares = Array.isArray(row.Fares) ? row.Fares : [];
      fares.forEach(function (f) {
        const price = Number(f.Price);
        if (!(price >= 0)) return;
        const ticketType = f.TicketType;
        const fareClass = f.FareClass;
        // 預設只列成人一般票，其餘可在前端篩選；仍全部回傳供排序
        items.push({
          id: 'tdx-tra-' + o.st.StationID + '-' + d.st.StationID + '-' + trainType + '-' + ticketType + '-' + fareClass,
          kind: 'transport',
          mode: '台鐵',
          modeId: 'tra',
          carrier: '臺灣鐵路',
          trainType: labelTrain(trainType),
          trainTypeCode: trainType,
          origin: o.name,
          destination: d.name,
          originId: o.st.StationID,
          destinationId: d.st.StationID,
          ticketType: labelTicket(ticketType),
          ticketTypeCode: ticketType,
          fareClass: labelClass(fareClass),
          fareClassCode: fareClass,
          pricePerPerson: price,
          total: price * adults,
          adults: adults,
          travelDistance: row.TravelDistance != null ? row.TravelDistance : null,
          departTime: '',
          arriveTime: '',
          durationMinutes: null,
          conditions: [],
          url: officialUrl('台鐵'),
          urlLabel: '前往官方資訊',
          source: SOURCE_NAME,
          dataService: '臺鐵票價／v2/Rail/TRA/ODFare',
          updatedAt: dataUpdated,
          queriedAt: queriedAt,
          timeLabel: dataUpdated ? '資料時間' : '查詢時間',
          isDemo: false,
          via: 'tdx'
        });
      });
    });

    // 可選：補當天時刻表（失敗不影響票價）
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && items.length) {
      try {
        await this._enrichRailTimetable('tra', o.st.StationID, d.st.StationID, date, items);
      } catch (e) { /* ignore */ }
    }

    if (!items.length) {
      return { items: [], notice: '台鐵：' + o.name + ' → ' + d.name + ' 目前沒有可用票價資料。' };
    }
    return { items: items };
  }

  async _searchThsr(origin, destination, date, adults, queriedAt) {
    const list = await this._thsrStationList();
    const o = pickStation(list, origin, THSR_PREF);
    const d = pickStation(list, destination, THSR_PREF);
    if (!o || !d) {
      return { items: [], notice: '高鐵：找不到符合「' + origin + '」或「' + destination + '」的車站，請改用高鐵站名（例如：台北、台中、左營）。' };
    }
    if (o.st.StationID === d.st.StationID) {
      return { items: [], notice: '高鐵：解析後的起訖站相同（' + o.name + '）。' };
    }
    const path = 'v2/Rail/THSR/ODFare/' + encodeURIComponent(o.st.StationID) + '/to/' + encodeURIComponent(d.st.StationID);
    const res = await this.client.get(path, { cacheSeconds: 3600 });
    const rows = asArray(res.json);
    const items = [];
    const dataUpdated = (rows[0] && rows[0].UpdateTime) || '';
    rows.forEach(function (row) {
      const trainType = row.TrainType;
      const fares = Array.isArray(row.Fares) ? row.Fares : [];
      fares.forEach(function (f) {
        const price = Number(f.Price);
        if (!(price >= 0)) return;
        items.push({
          id: 'tdx-thsr-' + o.st.StationID + '-' + d.st.StationID + '-' + trainType + '-' + f.TicketType + '-' + f.FareClass,
          kind: 'transport',
          mode: '高鐵',
          modeId: 'thsr',
          carrier: '台灣高鐵',
          trainType: labelTrain(trainType) || '高鐵',
          trainTypeCode: trainType,
          origin: o.name,
          destination: d.name,
          originId: o.st.StationID,
          destinationId: d.st.StationID,
          ticketType: labelTicket(f.TicketType),
          ticketTypeCode: f.TicketType,
          fareClass: labelClass(f.FareClass),
          fareClassCode: f.FareClass,
          pricePerPerson: price,
          total: price * adults,
          adults: adults,
          travelDistance: row.TravelDistance != null ? row.TravelDistance : null,
          departTime: '',
          arriveTime: '',
          durationMinutes: null,
          conditions: [],
          url: officialUrl('高鐵'),
          urlLabel: '前往官方資訊',
          source: SOURCE_NAME,
          dataService: '高鐵票價／v2/Rail/THSR/ODFare',
          updatedAt: dataUpdated,
          queriedAt: queriedAt,
          timeLabel: dataUpdated ? '資料時間' : '查詢時間',
          isDemo: false,
          via: 'tdx'
        });
      });
    });

    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && items.length) {
      try {
        await this._enrichRailTimetable('thsr', o.st.StationID, d.st.StationID, date, items);
      } catch (e) { /* ignore */ }
    }

    if (!items.length) {
      return { items: [], notice: '高鐵：' + o.name + ' → ' + d.name + ' 目前沒有可用票價資料。' };
    }
    return { items: items };
  }

  async _enrichRailTimetable(kind, oid, did, date, items) {
    const path = kind === 'thsr'
      ? 'v2/Rail/THSR/DailyTimetable/OD/' + encodeURIComponent(oid) + '/to/' + encodeURIComponent(did) + '/' + date
      : 'v2/Rail/TRA/DailyTimetable/OD/' + encodeURIComponent(oid) + '/to/' + encodeURIComponent(did) + '/' + date;
    const res = await this.client.get(path, { cacheSeconds: 600 });
    const rows = Array.isArray(res.json) ? res.json : [];
    if (!rows.length) return;
    // 取最早幾班，附在票價結果的 sampleDepartures（不假造票價）
    const samples = [];
    rows.slice(0, 8).forEach(function (r) {
      const info = r.DailyTrainInfo || r.TrainInfo || {};
      const stopTimes = Array.isArray(r.StopTimes) ? r.StopTimes : [];
      let dep = '', arr = '';
      if (stopTimes.length >= 2) {
        dep = stopTimes[0].DepartureTime || stopTimes[0].ArrivalTime || '';
        arr = stopTimes[stopTimes.length - 1].ArrivalTime || stopTimes[stopTimes.length - 1].DepartureTime || '';
      } else if (r.OriginStopTime || r.DestinationStopTime) {
        dep = (r.OriginStopTime && (r.OriginStopTime.DepartureTime || r.OriginStopTime.ArrivalTime)) || '';
        arr = (r.DestinationStopTime && (r.DestinationStopTime.ArrivalTime || r.DestinationStopTime.DepartureTime)) || '';
      }
      samples.push({
        trainNo: info.TrainNo || r.TrainNo || '',
        departTime: dep,
        arriveTime: arr,
        trainTypeName: zh(info.TrainTypeName) || zh(info.TrainTypeName) || ''
      });
    });
    items.forEach(function (it) {
      it.sampleDepartures = samples;
      if (samples[0]) {
        it.departTime = samples[0].departTime || '';
        it.arriveTime = samples[0].arriveTime || '';
        if (it.departTime && it.arriveTime) {
          const dm = parseHM(it.departTime);
          const am = parseHM(it.arriveTime);
          if (dm != null && am != null) {
            let diff = am - dm;
            if (diff < 0) diff += 24 * 60;
            it.durationMinutes = diff;
          }
        }
      }
    });
  }

  async _busFareList() {
    const now = Date.now();
    if (this.busFares && now - this.busFetchedAt < 6 * 3600 * 1000) return this.busFares;
    const res = await this.client.get('v2/Bus/RouteFare/InterCity', { cacheSeconds: 6 * 3600 });
    const list = Array.isArray(res.json) ? res.json : [];
    this.busFares = list;
    this.busFetchedAt = now;
    return list;
  }

  async _searchIntercity(origin, destination, adults, queriedAt) {
    const list = await this._busFareList();
    const ov = variants(origin).map(normalize);
    const dv = variants(destination).map(normalize);
    const items = [];
    const seen = {};

    function matchStop(name) {
      const nn = normalize(name);
      return ov.some(function (x) { return nn.indexOf(x) >= 0; }) || dv.some(function (x) { return nn.indexOf(x) >= 0; });
    }
    function isOrigin(name) {
      const nn = normalize(name);
      return ov.some(function (x) { return nn.indexOf(x) >= 0; });
    }
    function isDest(name) {
      const nn = normalize(name);
      return dv.some(function (x) { return nn.indexOf(x) >= 0; });
    }

    list.forEach(function (route) {
      const routeName = zh(route.RouteName) || route.RouteID || '公路客運';
      const op = zh(route.OperatorName) || route.OperatorID || '客運業者';
      const updateTime = route.UpdateTime || '';

      // ODFares：起迄站對票價
      const odfs = Array.isArray(route.ODFares) ? route.ODFares : [];
      odfs.forEach(function (od) {
        const aName = zh(od.OriginStopName) || od.OriginStopID || '';
        const bName = zh(od.DestinationStopName) || od.DestinationStopID || '';
        if (!(isOrigin(aName) && isDest(bName)) && !(isOrigin(bName) && isDest(aName))) return;
        const fares = Array.isArray(od.Fares) ? od.Fares : (od.Price != null ? [{ Price: od.Price, TicketType: od.TicketType, FareClass: od.FareClass }] : []);
        fares.forEach(function (f) {
          const price = Number(f.Price != null ? f.Price : f.FarePrice);
          if (!(price >= 0) || price === -1) return; // TDX：-1 表示無資料
          const key = route.RouteID + '|' + aName + '|' + bName + '|' + price + '|' + f.TicketType + '|' + f.FareClass;
          if (seen[key]) return;
          seen[key] = true;
          items.push({
            id: 'tdx-bus-' + key,
            kind: 'transport',
            mode: '公路客運',
            modeId: 'intercity',
            carrier: op,
            trainType: routeName,
            origin: isOrigin(aName) ? aName : bName,
            destination: isDest(bName) ? bName : aName,
            ticketType: labelTicket(f.TicketType),
            ticketTypeCode: f.TicketType,
            fareClass: labelClass(f.FareClass),
            fareClassCode: f.FareClass,
            pricePerPerson: price,
            total: price * adults,
            adults: adults,
            travelDistance: null,
            departTime: '',
            arriveTime: '',
            durationMinutes: null,
            conditions: route.RouteID ? ['路線代碼 ' + route.RouteID] : [],
            url: '',
            urlLabel: '',
            source: SOURCE_NAME,
            dataService: '公路客運票價／v2/Bus/RouteFare/InterCity',
            updatedAt: updateTime,
            queriedAt: queriedAt,
            timeLabel: updateTime ? '資料時間' : '查詢時間',
            isDemo: false,
            via: 'tdx'
          });
        });
      });

      // StageFares：分段票價（僅在站名能對到起迄關鍵字時納入）
      const stages = Array.isArray(route.StageFares) ? route.StageFares : [];
      stages.forEach(function (st) {
        const aName = zh(st.OriginStageName) || zh(st.OriginStopName) || '';
        const bName = zh(st.DestinationStageName) || zh(st.DestinationStopName) || '';
        if (!aName || !bName) return;
        if (!(isOrigin(aName) && isDest(bName)) && !(isOrigin(bName) && isDest(aName))) return;
        const fares = Array.isArray(st.Fares) ? st.Fares : [];
        fares.forEach(function (f) {
          const price = Number(f.Price != null ? f.Price : f.FarePrice);
          if (!(price >= 0) || price === -1) return;
          const key = 'stage|' + route.RouteID + '|' + aName + '|' + bName + '|' + price;
          if (seen[key]) return;
          seen[key] = true;
          items.push({
            id: 'tdx-bus-' + key,
            kind: 'transport',
            mode: '公路客運',
            modeId: 'intercity',
            carrier: op,
            trainType: routeName + '（分段）',
            origin: isOrigin(aName) ? aName : bName,
            destination: isDest(bName) ? bName : aName,
            ticketType: labelTicket(f.TicketType),
            ticketTypeCode: f.TicketType,
            fareClass: labelClass(f.FareClass),
            fareClassCode: f.FareClass,
            pricePerPerson: price,
            total: price * adults,
            adults: adults,
            travelDistance: null,
            departTime: '',
            arriveTime: '',
            durationMinutes: null,
            conditions: ['分段票價'],
            url: '',
            urlLabel: '',
            source: SOURCE_NAME,
            dataService: '公路客運票價／v2/Bus/RouteFare/InterCity',
            updatedAt: updateTime,
            queriedAt: queriedAt,
            timeLabel: updateTime ? '資料時間' : '查詢時間',
            isDemo: false,
            via: 'tdx'
          });
        });
      });

      // 若只有整線單一票價欄位、且路線名稱含起迄城市關鍵字
      if (!odfs.length && !stages.length && route.Price != null) {
        const rn = normalize(routeName);
        const hasO = ov.some(function (x) { return rn.indexOf(x) >= 0; });
        const hasD = dv.some(function (x) { return rn.indexOf(x) >= 0; });
        if (hasO && hasD) {
          const price = Number(route.Price);
          if (price >= 0 && price !== -1) {
            const key = 'route|' + route.RouteID + '|' + price;
            if (!seen[key]) {
              seen[key] = true;
              items.push({
                id: 'tdx-bus-' + key,
                kind: 'transport',
                mode: '公路客運',
                modeId: 'intercity',
                carrier: op,
                trainType: routeName,
                origin: origin,
                destination: destination,
                ticketType: '路線票價',
                fareClass: '',
                pricePerPerson: price,
                total: price * adults,
                adults: adults,
                conditions: ['依路線名稱關鍵字比對；實際起迄站請向業者確認'],
                url: '',
                urlLabel: '',
                source: SOURCE_NAME,
                dataService: '公路客運票價／v2/Bus/RouteFare/InterCity',
                updatedAt: updateTime,
                queriedAt: queriedAt,
                timeLabel: updateTime ? '資料時間' : '查詢時間',
                isDemo: false,
                via: 'tdx'
              });
            }
          }
        }
      }
    });

    // 限制回傳筆數，避免一次塞爆
    items.sort(function (a, b) { return a.pricePerPerson - b.pricePerPerson; });
    const trimmed = items.slice(0, 40);
    if (!trimmed.length) {
      return {
        items: [],
        notice: '公路客運：在 InterCity 票價資料中，找不到同時符合「' + origin + '」與「' + destination + '」站名關鍵字的票價。市區公車或無票價欄位的路線不會顯示。'
      };
    }
    return { items: trimmed };
  }
}

function parseHM(s) {
  const m = String(s || '').match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

module.exports = { TdxFares: TdxFares };
