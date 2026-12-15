'use strict';
// 內建「示範資料」。所有價格皆為示範用途，非即時資料，也不保證可訂購。
// 介面上凡使用到這些資料，一律會標示「示範資料」。
const DATASET_DATE = '2026-12-01';

const PLATFORM_SEARCH = {
  'momo購物網': function (q) { return 'https://www.momoshop.com.tw/search/searchShop.jsp?keyword=' + encodeURIComponent(q); },
  '蝦皮購物': function (q) { return 'https://shopee.tw/search?keyword=' + encodeURIComponent(q); },
  'PChome 24h購物': function (q) { return 'https://24h.pchome.com.tw/search/?q=' + encodeURIComponent(q); },
  'Yahoo奇摩購物中心': function (q) { return 'https://tw.buy.yahoo.com/search/product?p=' + encodeURIComponent(q); }
};

const PRODUCTS = [
  { keywords: ['耳機', '降噪', 'headphone', 'sony'], name: 'Sony WH-1000XM5 無線降噪耳罩式耳機', offers: [
    { platform: 'momo購物網', price: 8790, shipping: 0, promo: '示範：刷卡回饋' },
    { platform: '蝦皮購物', price: 8990, shipping: 0, promo: '示範：免運券' },
    { platform: 'PChome 24h購物', price: 8990, shipping: 0, promo: '' },
    { platform: 'Yahoo奇摩購物中心', price: 9190, shipping: 0, promo: '' }] },
  { keywords: ['耳機', '藍牙', 'airpods', 'apple'], name: 'Apple AirPods Pro 2 (USB-C)', offers: [
    { platform: 'PChome 24h購物', price: 6990, shipping: 0, promo: '' },
    { platform: 'momo購物網', price: 7090, shipping: 0, promo: '' },
    { platform: '蝦皮購物', price: 7190, shipping: 60, promo: '' }] },
  { keywords: ['鍵盤', 'keyboard', '機械'], name: 'Keychron K2 Pro 無線機械式鍵盤（茶軸）', offers: [
    { platform: '蝦皮購物', price: 2990, shipping: 0, promo: '' },
    { platform: 'PChome 24h購物', price: 3090, shipping: 0, promo: '' },
    { platform: 'momo購物網', price: 3190, shipping: 0, promo: '' }] },
  { keywords: ['氣炸鍋', '烤箱', '料理'], name: 'Philips 飛利浦 4.1L 健康氣炸鍋 HD9252', offers: [
    { platform: 'PChome 24h購物', price: 3490, shipping: 0, promo: '' },
    { platform: 'momo購物網', price: 3590, shipping: 0, promo: '' },
    { platform: 'Yahoo奇摩購物中心', price: 3690, shipping: 99, promo: '' }] },
  { keywords: ['行動電源', '充電', '電源', 'power'], name: 'Anker 737 24K 行動電源（140W）', offers: [
    { platform: 'momo購物網', price: 3290, shipping: 0, promo: '' },
    { platform: '蝦皮購物', price: 3390, shipping: 0, promo: '' },
    { platform: 'PChome 24h購物', price: 3490, shipping: 0, promo: '' }] },
  { keywords: ['保溫', '水壺', '杯', 'thermos'], name: 'THERMOS 膳魔師 真空保溫瓶 500ml', offers: [
    { platform: 'PChome 24h購物', price: 799, shipping: 60, promo: '' },
    { platform: '蝦皮購物', price: 829, shipping: 0, promo: '' },
    { platform: 'momo購物網', price: 899, shipping: 0, promo: '' }] },
  { keywords: ['滑鼠', 'mouse', 'logitech', '羅技'], name: '羅技 Logitech MX Master 3S 無線滑鼠', offers: [
    { platform: '蝦皮購物', price: 2790, shipping: 0, promo: '' },
    { platform: 'momo購物網', price: 2890, shipping: 0, promo: '' },
    { platform: 'PChome 24h購物', price: 2990, shipping: 0, promo: '' }] }
];

const DEMO_PRODUCT_KEYWORDS = ['降噪耳機', '機械鍵盤', '氣炸鍋', '行動電源', '保溫瓶', '無線滑鼠'];

const HOTELS = [
  { city: '東京', name: '上野車站前精選商務旅館（示範）', location: '近 JR 上野站步行約 2 分鐘', rating: 4.4, offers: [
    { site: 'Agoda', price: 2680, conditions: ['含稅', '免費取消'] },
    { site: 'Trip.com', price: 2790, conditions: ['含稅', '免費取消'] },
    { site: 'Booking.com', price: 2850, conditions: ['含稅', '限時免費取消'] }] },
  { city: '東京', name: '新宿歌舞伎町設計旅店（示範）', location: '新宿歌舞伎町商圈', rating: 4.6, offers: [
    { site: 'Trip.com', price: 4120, conditions: ['含早餐', '免費取消'] },
    { site: 'Agoda', price: 4290, conditions: ['含早餐'] },
    { site: 'Booking.com', price: 4350, conditions: ['含早餐', '免費取消'] }] },
  { city: '大阪', name: '難波心齋橋平價旅店（示範）', location: '近地鐵難波站步行約 5 分鐘', rating: 4.3, offers: [
    { site: 'Agoda', price: 2350, conditions: ['含稅'] },
    { site: 'Booking.com', price: 2480, conditions: ['含稅', '免費取消'] }] },
  { city: '台南', name: '中西區友愛街文創旅店（示範）', location: '中西區友愛街文創商圈', rating: 4.7, offers: [
    { site: 'Booking.com', price: 3150, conditions: ['含早餐', '免費取消'] },
    { site: 'Agoda', price: 3200, conditions: ['含早餐'] },
    { site: 'Trip.com', price: 3280, conditions: ['含早餐'] }] },
  { city: '台北', name: '西門町捷運站旁商旅（示範）', location: '近捷運西門站 1 號出口', rating: 4.2, offers: [
    { site: 'Agoda', price: 2290, conditions: ['含稅'] },
    { site: 'Booking.com', price: 2390, conditions: ['免費取消'] }] },
  { city: '台中', name: '逢甲夜市青年旅宿雙人房（示範）', location: '西屯區逢甲商圈', rating: 4.1, offers: [
    { site: 'Agoda', price: 1680, conditions: ['含稅'] },
    { site: 'Trip.com', price: 1720, conditions: ['免費取消'] }] }
];

const HOTEL_SITE_URL = {
  'Agoda': function (q) { return 'https://www.agoda.com/zh-tw/search?textToSearch=' + encodeURIComponent(q); },
  'Booking.com': function (q) { return 'https://www.booking.com/searchresults.zh-tw.html?ss=' + encodeURIComponent(q); },
  'Trip.com': function (q) { return 'https://tw.trip.com/hotels/list?keyword=' + encodeURIComponent(q); }
};

// 交通：price 為每人單程示範票價。地面路線另自動產生回程。
const ROUTES = [
  { origin: '台北', destination: '台南', mode: '高鐵', carrier: '台灣高鐵 標準車廂', departTime: '09:21', arriveTime: '11:05', price: 1350, conditions: ['自由座與對號座價格不同', '發車前可依規定退換票'], url: 'https://irs.thsrc.com.tw/IMINT/' },
  { origin: '台北', destination: '台南', mode: '高鐵', carrier: '台灣高鐵 早鳥優惠', departTime: '10:21', arriveTime: '12:05', price: 1080, conditions: ['早鳥限量優惠', '需提前購買，退換票限制較多'], url: 'https://irs.thsrc.com.tw/IMINT/' },
  { origin: '台北', destination: '台南', mode: '台鐵', carrier: '台鐵 自強號', departTime: '08:10', arriveTime: '12:36', price: 738, conditions: ['對號座'], url: 'https://www.railway.gov.tw/tra-tip-web/tip' },
  { origin: '台北', destination: '台中', mode: '高鐵', carrier: '台灣高鐵 標準車廂', departTime: '08:30', arriveTime: '09:29', price: 700, conditions: ['發車前可依規定退換票'], url: 'https://irs.thsrc.com.tw/IMINT/' },
  { origin: '台北', destination: '台中', mode: '台鐵', carrier: '台鐵 自強號', departTime: '07:40', arriveTime: '10:21', price: 375, conditions: ['對號座'], url: 'https://www.railway.gov.tw/tra-tip-web/tip' },
  { origin: '台北', destination: '台中', mode: '客運', carrier: '國道客運', departTime: '09:00', arriveTime: '12:00', price: 290, conditions: ['依路況可能延誤'], url: 'https://www.google.com/search?q=' + encodeURIComponent('台北 台中 國道客運') },
  { origin: '台北', destination: '東京', mode: '飛機', carrier: '酷航 Scoot（廉價航空）', departTime: '06:40', arriveTime: '10:45', price: 4280, conditions: ['含 10kg 手提行李', '托運與餐點另購', '改期需手續費'], url: 'https://www.flyscoot.com/zh_TW' },
  { origin: '台北', destination: '東京', mode: '飛機', carrier: '星宇航空', departTime: '08:30', arriveTime: '12:30', price: 9650, conditions: ['含 23kg 托運行李', '含機上餐飲'], url: 'https://www.starlux-airlines.com/zh-TW' },
  { origin: '台北', destination: '大阪', mode: '飛機', carrier: '樂桃航空 Peach', departTime: '07:20', arriveTime: '10:50', price: 5200, conditions: ['含 7kg 手提行李', '托運與餐點另購'], url: 'https://www.flypeach.com/tw' }
];

const GROUND = { '高鐵': true, '台鐵': true, '客運': true };

const STOCK_NAMES = {
  '2330': '台積電', '0050': '元大台灣50', '00878': '國泰永續高股息', '2317': '鴻海', '2454': '聯發科',
  '006208': '富邦台50', '2881': '富邦金', '2412': '中華電', '2882': '國泰金', '1301': '台塑'
};

// 示範價格：僅供展示，非即時報價
const STOCK_QUOTES = {
  '2330': 1065, '0050': 196.2, '00878': 22.85, '2317': 192.5, '2454': 1385,
  '006208': 112.4, '2881': 91.2, '2412': 128.5, '2882': 68.4, '1301': 62.1
};

module.exports = {
  DATASET_DATE: DATASET_DATE, PLATFORM_SEARCH: PLATFORM_SEARCH, PRODUCTS: PRODUCTS, DEMO_PRODUCT_KEYWORDS: DEMO_PRODUCT_KEYWORDS,
  HOTELS: HOTELS, HOTEL_SITE_URL: HOTEL_SITE_URL, ROUTES: ROUTES, GROUND: GROUND, STOCK_NAMES: STOCK_NAMES, STOCK_QUOTES: STOCK_QUOTES
};
