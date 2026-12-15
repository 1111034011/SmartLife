'use strict';
const { createApp } = require('./app');

const major = parseInt(process.versions.node.split('.')[0], 10);
if (major < 12) {
  console.error('需要 Node.js 12 以上版本，目前為 ' + process.version);
  process.exit(1);
}

const app = createApp();
const cfg = app.cfg;
app.server.listen(cfg.port, cfg.host, function () {
  const d = app.providers.describe();
  console.log('SmartLife 已啟動： http://' + (cfg.host === '0.0.0.0' ? 'localhost' : cfg.host) + ':' + cfg.port);
  console.log('資料資料夾：' + cfg.dataDir);
  console.log('AI 助理：' + (cfg.ai.apiKey ? '已設定（模型 ' + cfg.ai.model + '）' : '未設定（請在 .env 填入 AI_API_KEY）'));
  // 只顯示「是否已設定」，絕不輸出金鑰內容
  console.log('Fugle 行情：' + (cfg.fugle.apiKey
    ? '已設定 FUGLE_API_KEY（股票頁使用 Fugle；' + (cfg.fugle.wsEnabled ? '盤中 WebSocket 即時推送＋REST 補充' : '僅 REST 定時查詢') + '）'
    : '未設定 FUGLE_API_KEY（股票頁顯示示範價格；請在 .env 填入 FUGLE_API_KEY）'));
  console.log('資料來源：商品=' + d.product.mode + '、旅遊=' + d.travel.mode + '、股價=' + d.stock.mode + (d.product.isDemo ? '（demo 模式會標示「示範資料」）' : ''));
});

app.server.on('error', function (err) {
  if (err.code === 'EADDRINUSE') console.error('連接埠 ' + cfg.port + ' 已被占用，請在 .env 修改 PORT');
  else console.error(err);
  process.exit(1);
});
