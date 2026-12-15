'use strict';
const V = require('../validate');
const { ApiError, newId, nowIso } = require('../util');

const DIETS = ['葷食', '素食', '健康輕食', '高蛋白'];

function normalize(input, today) {
  V.obj(input);
  return {
    name: V.str(input.name, 'name', '餐點名稱', { required: true, max: 50 }),
    price: V.money(input.price, 'price', '價格', { max: 100000 }),
    location: V.str(input.location, 'location', '店家與位置', { required: true, max: 80 }),
    diet: V.oneOf(input.diet, 'diet', '飲食類別', DIETS),
    source: V.str(input.source, 'source', '資料來源', { max: 40 }) || '使用者手動輸入',
    verifiedDate: V.date(input.verifiedDate, 'verifiedDate', '確認日期', { required: false, def: today, min: '2000-01-01', max: today })
  };
}

function create(data, input, today, opts) {
  if (data.meals.length >= 1000) throw new ApiError(400, 'LIMIT_REACHED', '餐點資料已達上限');
  const m = Object.assign({ id: newId() }, normalize(input, today), { createdAt: nowIso() });
  if (opts && opts.demo) m.demo = true;
  data.meals.push(m);
  return m;
}

function find(data, id) {
  const m = data.meals.find(function (x) { return x.id === id; });
  if (!m) throw new ApiError(404, 'NOT_FOUND', '找不到這筆餐點資料');
  return m;
}

function update(data, id, input, today) {
  const m = find(data, id);
  Object.assign(m, normalize(Object.assign({}, m, input), today));
  return m;
}

function remove(data, id) {
  find(data, id);
  data.meals = data.meals.filter(function (m) { return m.id !== id; });
}

function search(data, q) {
  const maxPrice = q.budget !== undefined && q.budget !== '' ? V.money(q.budget, 'budget', '每餐預算', { max: 100000 }) : null;
  const diet = q.diet && q.diet !== 'all' && q.diet !== '全部' ? V.oneOf(q.diet, 'diet', '飲食類別', DIETS) : null;
  const kw = String(q.q || '').trim().toLowerCase();
  const items = data.meals.filter(function (m) {
    if (maxPrice !== null && m.price > maxPrice) return false;
    if (diet && m.diet !== diet) return false;
    if (kw && (m.name + ' ' + m.location).toLowerCase().indexOf(kw) === -1) return false;
    return true;
  }).sort(function (a, b) { return a.price - b.price || a.name.localeCompare(b.name); });
  const prices = items.map(function (m) { return m.price; });
  return {
    items: items, count: items.length, totalCount: data.meals.length,
    stats: items.length ? { min: Math.min.apply(null, prices), max: Math.max.apply(null, prices), avg: Math.round(prices.reduce(function (s, p) { return s + p; }, 0) / prices.length) } : null
  };
}

module.exports = { DIETS: DIETS, create: create, update: update, remove: remove, find: find, search: search };
