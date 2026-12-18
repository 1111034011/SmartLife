'use strict';
const { createApp } = require('./app');

const major = parseInt(process.versions.node.split('.')[0], 10);
if (major < 12) {
  console.error('需要 Node.js 12 以上版本，目前為 ' + process.version);
  process.exit(1);
}

const app = createApp();
const cfg = app.cfg;

app.server.on('error', function (err) {
  if (err.code === 'EADDRINUSE') console.error('連接埠 ' + cfg.port + ' 已被占用，請在 .env 修改 PORT');
  else console.error(err);
  process.exit(1);
});

// 平台重啟／重新部署會送 SIGTERM：先把還沒寫到 Redis 的資料寫完再離開（最多等 8 秒）
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('收到 ' + signal + '，正在儲存資料後關閉…');
  const force = setTimeout(function () { process.exit(0); }, 8000);
  app.store.flush().then(function (done) {
    if (!done) console.error('[store] 仍有資料未能寫入 Redis');
  }).catch(function () {}).then(function () {
    clearTimeout(force);
    process.exit(0);
  });
}
process.on('SIGTERM', function () { shutdown('SIGTERM'); });
process.on('SIGINT', function () { shutdown('SIGINT'); });

app.ready.then(function () {
  app.server.listen(cfg.port, cfg.host, function () {
    const d = app.providers.describe();
    console.log('SmartLife 已啟動： http://' + (cfg.host === '0.0.0.0' ? 'localhost' : cfg.host) + ':' + cfg.port);
    console.log('資料儲存：' + app.store.describe());
    console.log('AI 助理：' + (cfg.ai.apiKey ? '已設定（模型 ' + cfg.ai.model + '）' : '未設定（請在 .env 填入 AI_API_KEY）'));
    // 只顯示「是否已設定」，絕不輸出金鑰內容
    console.log('Fugle 行情：' + (cfg.fugle.apiKey
      ? '已設定 FUGLE_API_KEY（股票頁使用 Fugle；' + (cfg.fugle.wsEnabled ? '盤中 WebSocket 即時推送＋REST 補充' : '僅 REST 定時查詢') + '）'
      : '未設定 FUGLE_API_KEY（股票頁顯示示範價格；請在 .env 填入 FUGLE_API_KEY）'));
    console.log('資料來源：商品=' + d.product.mode + '、旅遊=' + d.travel.mode + '、股價=' + d.stock.mode + (d.product.isDemo ? '（demo 模式會標示「示範資料」）' : ''));
  });
}).catch(function (err) {
  console.error('資料載入失敗，伺服器不啟動以免覆蓋既有資料：' + (err && err.message ? err.message : err));
  process.exit(1);
});
