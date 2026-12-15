'use strict';
// Google Places 附近餐廳搜尋（結果不寫入資料庫；僅當次回應給前端）
const V = require('../validate');
const { PRICE_LEVELS } = require('../places/client');

const ALLOWED_PRICE = Object.keys(PRICE_LEVELS).filter(function (k) { return k !== 'PRICE_LEVEL_FREE'; });

function search(app, body) {
  V.obj(body);
  const location = V.str(body.location, 'location', '搜尋地點／地址', { required: true, max: 120 });
  const keyword = V.str(body.keyword, 'keyword', '餐點或料理關鍵字', { required: false, max: 60 });
  const dietRaw = V.str(body.diet, 'diet', '飲食偏好', { required: false, max: 20 });
  const diet = !dietRaw || dietRaw === 'all' || dietRaw === '全部' ? '' : dietRaw;
  let priceLevels = [];
  if (body.priceLevels !== undefined && body.priceLevels !== null && body.priceLevels !== '') {
    const arr = Array.isArray(body.priceLevels) ? body.priceLevels : [body.priceLevels];
    priceLevels = arr.map(function (x) { return String(x); }).filter(function (c) {
      return ALLOWED_PRICE.indexOf(c) !== -1;
    });
  } else if (body.priceLevel) {
    const one = String(body.priceLevel);
    if (one && one !== 'all' && ALLOWED_PRICE.indexOf(one) !== -1) priceLevels = [one];
  }
  const mealBudget = body.mealBudget !== undefined && body.mealBudget !== null && body.mealBudget !== ''
    ? V.money(body.mealBudget, 'mealBudget', '單餐預算', { max: 100000 })
    : null;

  return app.places.searchRestaurants({
    location: location,
    keyword: keyword || '',
    diet: diet,
    priceLevels: priceLevels,
    maxResultCount: 12
  }).then(function (r) {
    const notices = [];
    if (mealBudget !== null) {
      notices.push('Google Places 提供店家整體價格等級，沒有提供單一道餐點價格，因此無法確認是否符合此餐點預算。');
    }
    if (!r.items.length) {
      notices.push('找不到符合條件的餐廳。請試著換個地點、關鍵字，或放寬店家價格等級。');
    }
    return {
      items: r.items,
      count: r.count,
      query: Object.assign({}, r.query, { mealBudget: mealBudget }),
      meta: r.meta,
      notices: notices,
      // 明確告知前端：此結果僅供本次畫面使用，後端未持久化
      persistence: 'session_only'
    };
  });
}

module.exports = { search: search, ALLOWED_PRICE: ALLOWED_PRICE };
