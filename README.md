# SmartLife 智慧生活費與消費管理系統

大學生生活費與消費管理網站：收支、預算、帳單、儲蓄、股票紀錄、比價、餐點篩選，以及會呼叫後端工具的 AI 財務助理。
介面沿用原型 `code_artifact.html` 的版面與配色（原檔保留作為視覺參考，實際網站在 `public/`）。

**技術文件與系統架構**（分層、資料流、**已串接 API／大語言模型**、部署）：見 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 第 3 章。

### 已串接的外部服務與 LLM（摘要）

| 服務 | 用途 | 現行設定 |
|---|---|---|
| **Groq**（大語言模型） | AI 財務助理（tool calling） | 平台 Groq Cloud；API `https://api.groq.com/openai/v1`；模型 **`openai/gpt-oss-120b`**（舊預設 `llama-3.3-70b-versatile` 已下架） |
| **ECPRO** | 網購商品比價 | 公開 API，免金鑰 |
| **Fugle 富果** | 台股行情 REST／WebSocket | 需 `FUGLE_API_KEY` |
| **交通部 TDX** | 台鐵／高鐵／公路客運票價 | Client Credentials：`TDX_CLIENT_ID`／`SECRET` |
| **Google Places API (New)** | 附近餐廳搜尋與轉盤 | Text Search；需 `GOOGLE_PLACES_API_KEY`；結果不落庫 |

## 線上部署（可公開瀏覽）

本專案是 **Node.js 後端 + 前端**，不能只用 GitHub Pages（Pages 只適合純靜態網站）。建議用 [Render](https://render.com/) 免費方案：

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/1111034011/SmartLife)

1. 點上方按鈕，或開啟 [Render Dashboard](https://dashboard.render.com/) → **New** → **Blueprint** → 選取此倉庫（會讀取 `render.yaml`）
2. 用 GitHub 登入 Render 並授權此倉庫
3. 建立服務後，在 **Environment** 依需要填入金鑰（`AI_API_KEY`、`FUGLE_API_KEY`、`TDX_*`、`GOOGLE_PLACES_API_KEY` 等；未填仍可瀏覽，對應功能會顯示提示）
4. 部署完成後會得到類似 `https://smartlife-xxxx.onrender.com` 的網址（免費方案首次開啟可能要等幾十秒喚醒）

也可使用倉庫內的 `Dockerfile` 部署到任何支援 Docker 的平台。本機開發仍用下方指令。

## 快速開始

需要 Node.js 12.10 以上（無任何 npm 相依套件，不需要 `npm install`）。

```bash
cp .env.example .env     # Windows PowerShell：Copy-Item .env.example .env
npm start                # 開啟 http://127.0.0.1:3000 ，先註冊一個帳號
npm test                 # 自動化測試（一般功能、Fugle、ECPRO、TDX、Places；皆使用本機 mock，不會連到外部）
```

### 交通票價（交通部 TDX）

「08. 交通票價查詢」預設透過後端呼叫 [交通部 TDX](https://tdx.transportdata.tw/)：

1. 至 TDX 申請應用程式，取得 Client ID／Client Secret  
2. 填入 `.env` 的 `TDX_CLIENT_ID`、`TDX_CLIENT_SECRET`（可維持 `TRAVEL_PROVIDER=tdx`）  
3. 重啟 `npm start`  

瀏覽器**從不**持有 TDX 憑證；前端只呼叫本站 `GET /api/compare/transport`。後端以 Client Credentials 取得 Access Token，並依 `expires_in` 快取。

目前有真實票價串接的運具：**台鐵、高鐵、公路客運（InterCity）**。市區公車／捷運／航班若 TDX 無可用票價欄位則不顯示估算價。畫面會標示來源「交通部 TDX」與資料／查詢時間，並提醒以業者公告為準。

若尚未申請金鑰，可暫時設 `TRAVEL_PROVIDER=demo` 預覽標示為「示範資料」的畫面（不會與 TDX 結果混用）。

### 附近餐廳（Google Places API New）

「09. 餐點／附近餐廳」上方為 **Google 附近餐廳搜尋與轉盤**，下方為自行維護的**菜單價格篩選**（兩者分開標示）：

1. 在 [Google Cloud Console](https://console.cloud.google.com/) 建立專案並設定**帳單帳戶**  
2. 啟用 **Places API (New)**  
3. 建立 API 金鑰，並限制只能呼叫 Places API（建議加上 HTTP referrer／IP 限制）  
4. 將金鑰填入 `.env` 的 `GOOGLE_PLACES_API_KEY=`（不要提交到 Git）  
5. 重啟 `npm start`  

瀏覽器只呼叫本站 `POST /api/places/search`；金鑰留在後端。搜尋結果**只用於當次畫面與轉盤**，不會寫入資料庫或 CSV。  
Google Places 回傳的是餐廳店家與**整體價格等級（$～$$$$）**，**沒有**單一道餐點價格；填「100 元以內」時畫面會明確說明無法用店家等級確認單餐預算。可精準篩選單餐價的，只有下方「菜單價格篩選」裡你自行登錄的資料。

第一次登入後，儀表板會提供「載入示範資料」按鈕，一鍵看到所有頁面的運作；之後可一鍵清除，不會動到你自己新增的資料。
前端的 Tailwind、Chart.js、FontAwesome 與字型由 CDN 載入（與原型相同），所以瀏覽器需要連網。

## 環境變數（`.env`）

| 變數 | 預設 | 說明 |
|---|---|---|
| `PORT` / `HOST` | 3000 / 127.0.0.1 | 預設只綁本機。要讓區網裝置連線才改 `0.0.0.0`，上線務必加 HTTPS |
| `DATA_DIR` | `./data` | 資料資料夾（檔案模式） |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | 空 | 兩個都填就改存 Upstash Redis（雲端部署用，見「資料庫啟動方式」） |
| `SESSION_TTL_DAYS` | 14 | 登入有效天數 |
| `ALLOW_REGISTRATION` | true | 自用部署完成後可改 `false` |
| `COOKIE_SECURE` | false | 使用 HTTPS 時設 `true` |
| `AI_API_KEY` | 空 | 未設定時 AI 聊天會顯示友善說明，其他功能不受影響 |
| `AI_BASE_URL` | Groq | 任何 OpenAI 相容 `/chat/completions` 服務 |
| `AI_MODEL` | `openai/gpt-oss-120b` | 必須支援 tool calling（Groq；舊的 `llama-3.3-70b-versatile` 已下架） |
| `AI_TIMEOUT_MS` | 30000 | |
| `PRODUCT_PROVIDER` | `ecpro` | `ecpro`（ECPRO 電商博士公開 API）、`demo` 或 `http` |
| `TRAVEL_PROVIDER` | `tdx` | `tdx`（交通部 TDX 票價）、`demo` 或 `http` |
| `STOCK_PROVIDER` | demo | `demo` 或 `http` |
| `*_API_URL` / `*_API_KEY` | 空 | `http` 模式的網址與 Bearer 金鑰 |
| `TDX_CLIENT_ID` / `TDX_CLIENT_SECRET` | 空 | **交通部 TDX** Client Credentials，只存在後端。申請：https://tdx.transportdata.tw/ |
| `TDX_TIMEOUT_MS` | 15000 | 呼叫 TDX 的逾時（毫秒） |
| `GOOGLE_PLACES_API_KEY` | 空 | **Google Places API (New)** 金鑰，只存在後端。需啟用 Places API (New) 與帳單 |
| `GOOGLE_PLACES_TIMEOUT_MS` | 12000 | 呼叫 Places 的逾時（毫秒） |
| `GOOGLE_PLACES_MAX_PER_MIN` | 30 | 本站每分鐘最多向 Google Places 發出幾次請求 |
| `ECPRO_TIMEOUT_MS` | 10000 | 呼叫 ECPRO 的逾時（毫秒） |
| `ECPRO_CACHE_SECONDS` | 300 | 相同查詢的快取秒數（API 回應標示可快取 300 秒） |
| `ECPRO_MAX_PER_MIN` | 30 | 本站每分鐘最多向 ECPRO 發出幾次請求 |
| `FUGLE_API_KEY` | 空 | **Fugle 富果行情金鑰**，只存在後端環境變數。填了股票頁就改用 Fugle，詳見下一節 |
| `FUGLE_WS_ENABLED` | true | `false` 則不使用 WebSocket，只用 REST 定時查詢 |
| `FUGLE_WS_MAX_SUBSCRIPTIONS` | 5 | WebSocket 最多同時訂閱幾檔（免費方案上限 5） |
| `FUGLE_POLL_SECONDS` | 20 | REST 輪詢間隔（秒，最小 5） |
| `FUGLE_REST_MAX_PER_MIN` | 45 | 每分鐘 REST 請求上限（免費方案 60，預設留餘裕） |

`.env` 已被 `.gitignore` 排除（含 `.env.*`，只有 `.env.example` 可提交，且只放空白範例值）。所有金鑰只存在後端，前端拿不到。

## Fugle 富果台股行情（股票頁股價）

股票頁的股價來源是 [Fugle 富果 Market Data API](https://developer.fugle.tw/docs/data/http-api/getting-started/)。**金鑰只被後端讀取**：

- 瀏覽器**從不**直接呼叫 Fugle，也拿不到金鑰。前端只連回本站：`GET /api/stocks/portfolio`（載入）與 `GET /api/stocks/stream`（SSE 即時推送）。
- 金鑰只出現在兩個地方：REST 請求標頭 `X-API-KEY`（`server/fugle/rest.js`）與 WebSocket 的 `auth` 訊息（`server/fugle/hub.js`）。不寫入日誌、錯誤訊息、API 回應、`localStorage` 或任何前端檔案；`/api/bootstrap` 只回報「是否已設定」。
- `.env`、`.env.*`、`*.pem`、`*.key`、`secrets/` 都被 `.gitignore` 排除。

### 設定與啟動

1. 到 <https://developer.fugle.tw/> 申請 API Key（說明見 [金鑰文件](https://developer.fugle.tw/docs/key/)）。
2. 在專案根目錄的 `.env` 填入（等號後面直接貼，不加引號）：
   ```
   FUGLE_API_KEY=你的金鑰
   ```
   也可以改用系統環境變數：PowerShell `$env:FUGLE_API_KEY="你的金鑰"; npm start`，macOS／Linux `FUGLE_API_KEY=你的金鑰 npm start`。
3. `npm start`。啟動訊息會顯示「Fugle 行情：已設定 FUGLE_API_KEY …」（只顯示有沒有設定，不會印出金鑰）。**修改金鑰後必須重新啟動伺服器。**
4. 登入後開啟「06. 股票與資產管理」。

設定了 `FUGLE_API_KEY` 之後會自動使用 Fugle（此時 `STOCK_PROVIDER=demo` 會被忽略；`STOCK_PROVIDER=http` 則優先使用你自己的 JSON API）。沒設定時股票頁會明確顯示「尚未設定 API Key」，並以標示「示範資料」的價格呈現。

### 怎麼確認行情有在更新

- 股票頁上方的色塊會直接說明連線狀況，例如「已連線 Fugle WebSocket 即時行情（訂閱 3 / 5 檔）」。
- 「股價看板」每檔股票一張卡片：代號、名稱、最新價、漲跌與漲跌幅、成交時間、資料來源（WebSocket 推送／REST 查詢）、最後更新時間與狀態標籤。盤中卡片上的「成交時間」與「最後更新」會隨著成交跳動。
- 狀態標籤：**即時更新中**（WebSocket 訂閱正常、今日有成交）、**定時更新中**（REST 輪詢，非逐筆即時）、**休市／最近行情**（非交易時段，顯示最近一個交易日的行情）、**已連線・等待今日成交**、**連線中斷**（保留最後成功的價格並標示更新時間）、**尚未設定 API Key**，另有「API Key 驗證失敗」「已達速率限制」「方案不支援」「查無此代號」。**舊價格不會被標示為即時。**
- 也可直接開 `GET /api/stocks/feed`（登入後）查看中樞狀態（JSON，不含金鑰）。

### 運作方式：WebSocket 為主，REST 補充

由後端單一「行情中樞」（`server/fugle/hub.js`）連 Fugle，所有使用者共用同一把金鑰的額度：

| 項目 | 做法 |
|---|---|
| 即時推送 | 盤中（週一至週五約 08:30–13:35，台北時間）連 `wss://api.fugle.tw/marketdata/v1.0/stock/streaming`，**先送 `auth`，收到 `authenticated` 才訂閱** `trades` 頻道；成交資料經 SSE 推給瀏覽器（每位使用者最多約每秒一次） |
| REST | `GET https://api.fugle.tw/marketdata/v1.0/stock/intraday/quote/{symbol}`：用於載入頁面時補齊價格、休市時取得最近行情、WebSocket 不可用或超出訂閱上限的股票。以 `FUGLE_POLL_SECONDS` 輪詢，並受每分鐘請求數上限限制（前端不會自己輪詢） |
| 需求導向 | 只有「有人開著股票頁」才會連線與訂閱；沒人看 60 秒後自動斷線。新增持股／觀察股票就訂閱，移除就取消訂閱（同一檔多人同看只訂閱一次，不會重複訂閱） |
| 斷線 | 指數退避自動重連（約 1、2、4…最多 60 秒，加隨機抖動），重連後重新驗證並重新訂閱；每 30 秒送 `ping`，並回應伺服器的 ping；逾時視為斷線 |
| 錯誤 | **401** 立即停止所有請求並顯示「API Key 驗證失敗」（改正金鑰重啟才會再試）；**429** 依 `Retry-After`（沒有則 60 秒）暫停；**403／方案不支援**暫停並說明；**不存在的代號**只影響該檔，10 分鐘內不重查；**5xx／逾時**指數退避並保留最後成功價格；WebSocket 回報 1001（超過訂閱數）時自動降到實際上限、其餘改用 REST；1003／1013（連線數已滿）、1008（驗證次數過多）都會停止重試並說明 |

免費方案（Basic）限制為 60 次 REST／分鐘、1 條 WebSocket 連線、5 檔訂閱；實際額度以你的方案為準。如果你同時用同一把金鑰在別的程式開了 WebSocket，可能會顯示「連線數已達上限」。

> 本專案沒有使用任何 npm 套件，Node 12 也沒有內建 WebSocket，所以 `server/fugle/frames.js`、`wsclient.js` 是依 RFC 6455 自行實作的最小用戶端（含 TLS 握手、遮罩、分段、ping/pong），已針對 RFC 範例與真實的 Fugle 伺服器做過握手測試。

### 市值與損益怎麼算（由後端計算，非 AI）

- 股數以**股**為單位（1 張 = 1,000 股）。
- **市值** = 持有股數 × 現價（Fugle 最新價或你手動輸入的價格；**未**扣除預估的賣出手續費與證交稅）。
- **投入成本** = 目前持股的移動平均成本（買進股數 × 成交價 + 手續費；賣出時依平均成本扣除）。
- **未實現損益** = 市值 − 投入成本；報酬率 = 未實現損益 ÷ 投入成本。取得不到價格的持股不會編造價格，會從市值與損益中排除並標示。
- 漲跌 = 最新價 − 參考價（昨收），漲跌幅 = 漲跌 ÷ 參考價。

本頁僅作資產資訊的顯示與紀錄，不會下單、不預測走勢，也不構成任何投資建議。

## 資料庫啟動方式

沒有外部資料庫要啟動。資料以 JSON 檔存放在 `DATA_DIR`：

- `system.json`：使用者帳號（scrypt 雜湊密碼）與登入 session（只存 token 的 SHA-256）。
- `users/<id>.json`：每位使用者一個檔案（收支、預算、帳單、儲蓄、股票、收藏、餐點…），**資料隔離由檔案分離保證**。
- 寫入採「暫存檔＋rename」的原子寫入；伺服器第一次啟動會自動建立資料夾。備份就是複製整個資料夾。

這個設計適合個人／小組使用。若要多人同時大量使用，應改成真正的資料庫（`server/store.js` 是唯一碰觸儲存的地方）。

### 雲端部署：改存 Upstash Redis（Render 免費方案必做）

Render 免費方案在休眠、重新部署或重啟時會**清空本機檔案**，帳號與記帳資料會一起消失（症狀：關掉網頁再開就得重新註冊）。設定 Upstash Redis 後，資料改存平台外面，重啟不會消失：

1. 到 [Upstash](https://upstash.com) 註冊並建立 Redis 資料庫（Region 選離你近的，例如東京或新加坡）。
2. 在資料庫頁面的 **REST API** 區塊複製 `UPSTASH_REDIS_REST_URL` 與 `UPSTASH_REDIS_REST_TOKEN`。
3. 在 Render → 服務 → **Environment** 新增這兩個變數並儲存，服務會自動重新部署。也可以在同一頁的 **Secret Files** 新增檔名 `.env`、貼上整份本機 `.env` 內容（程式會讀 `/etc/secrets/.env`；平台注入 `PORT` 時會忽略檔案裡的 `PORT`／`HOST`）。
4. 啟動 Logs 出現 `資料儲存：Upstash Redis` 就是成功。

運作方式：啟動時把全部資料載入記憶體，寫入時先更新記憶體再非同步合併寫到 Redis，失敗會自動重試，收到 SIGTERM（重啟）時會先寫完再關閉。連不上 Redis 時伺服器會拒絕啟動，避免用空資料覆蓋雲端。Token 只存在後端環境變數。限制：只支援單一執行個體；每位使用者的資料存成一個 key，需小於 Upstash 的單次請求大小上限（免費方案約 1 MB，個人記帳遠低於此）。換成 Redis 之後，原本本機 `data/` 的舊帳號不會自動搬移。

## AI 助理設定（Groq 範例）

1. 到 <https://console.groq.com/keys> 申請金鑰。
2. 在 `.env` 填 `AI_API_KEY=gsk_...`，重啟 `npm start`；啟動訊息與 AI 頁面會顯示已連線。
3. 前端只呼叫本站 `POST /api/ai/chat`，後端帶著金鑰呼叫 LLM，LLM 透過工具讀取**目前登入者**的資料。

可用工具：`get_monthly_summary`、`analyze_expenses`、`get_upcoming_bills`、`calculate_saving_plan`、`get_stock_portfolio`、`search_products`、`search_travel_prices`、`search_meals`，另有 `find_transactions`。
數字全部由程式計算，系統提示要求模型不得編造；示範資料會被標示。
**寫入保護**：AI 想新增／修改／刪除收支或標記帳單已付時，只會產生「待確認動作」（15 分鐘內有效），必須由你在聊天視窗按「確認執行」才會寫入。
聊天每位使用者每分鐘最多 15 次。

## ECPRO 電商博士商品比價

商品比價頁（`PRODUCT_PROVIDER=ecpro`，預設）使用 [ECPRO 電商博士](https://ecpro.tw) 的公開商品比價 API。**不需要 API Key**，後端也不會送任何驗證標頭。瀏覽器只呼叫本站，由後端轉送並整理回應。

資料涵蓋 **momo、PChome 與部分品牌官網**，不是所有電商平台。沒出現的商品不代表該通路沒有販售。頁面會標示來源「ECPRO 電商博士」並附連結 `https://ecpro.tw`。價格可能與結帳時不同，本頁不宣稱保證最低價。

### 後端實際呼叫的網址

端點：`https://ecpro.tw/api/v1/products`

| 用途 | 參數 |
|---|---|
| 關鍵字搜尋 | `q=關鍵字`；有填最高價時再加 `max=最高價` |
| 跨通路比價 | `compare=關鍵字` |
| 歷史價格 | `history=offer_id`（使用搜尋結果裡 API 回傳的商品 `id`） |

官方文件沒有完整列出回應欄位。本專案是依實際呼叫觀察到的 JSON 轉換，只採用存在且型別正確的欄位：

- 搜尋：`query`、`found`、`offers[]`、`note`、`source`
- 比價：`query`、`found`、`lowest`、`by_channel`、`candidates[]`、`source`
- 歷史：`summary`（`product`、`channel`、`current_price`、`lowest_price`、`lowest_price_date`、`highest_price`、`is_currently_lowest`、`records`、`buy_url`）、`offer`（含 `in_stock`）、`history[]`（`d`、`price`）、`source`
- 每筆商品：`id`、`channel`、`title`、`price`、`list_price`、`url`、`image`、`store_domain`、`updated_at`

API **沒有提供**運費、庫存（搜尋結果）、評價、優惠說明。這些欄位畫面不會補假資料；ECPRO 商品的價格就是 API 回報的標價，不含運費。`list_price` 沒有或不大於售價時不顯示原價。沒有 `url` 就不顯示商品連結，也不自行拼網址。沒有 `image` 就只顯示圖示佔位。

`channel` 實際出現過 `momo`、`pchome`、`official`（品牌官網，另帶 `store_domain`）。其他代碼原樣顯示，不猜測名稱。

### 頁面怎麼用

1. 開啟「07. 網購商品比價」，輸入關鍵字，可選填最高價格。
2. 按「搜尋」：後端帶 `q`（與 `max`）查詢，結果預設依價格由低到高。前端會再確認一次價格上限。
3. 按「跨通路比價」：後端帶 `compare`，畫面列出各通路的最低價商品，以及所有符合的商品。若填了最高價，比價結果也會再篩一次（`compare` 參數本身沒有最高價）。
4. 有 `id` 的商品可按「價格歷史」查看 ECPRO 留下的歷史價格點。
5. 查詢失敗時關鍵字會保留，可按「重試」。查詢中按鈕會停用，避免連續點擊。

各商品卡片上的時間是 API 的 `updated_at`（價格資料更新時間）。結果區上方的「查詢時間」是本站向 ECPRO 查詢的時間，不是商品價格的更新時間。

### 錯誤

畫面會顯示可讀的說明，不會只留下錯誤代碼：逾時、無法連線、回應格式不符、HTTP 400／429／5xx、查無資料。後端日誌只記錄端點、狀態與耗時，不記錄關鍵字。

## 哪些功能用示範資料、哪些接了真實 API

| 功能 | 目前狀態 |
|---|---|
| 登入、收支、預算、帳單、儲蓄、股票紀錄、分析與預估 | 真實運算，使用你自己輸入的資料 |
| 網購商品比價 | 預設使用 **ECPRO 電商博士**公開 API（momo、PChome、部分品牌官網；見上節）。價格是 API 回報的標價，不是示範資料。可改 `PRODUCT_PROVIDER=demo`（畫面會標示「示範資料」）或 `http`。也可手動新增報價 |
| 交通票價查詢 | 預設 **交通部 TDX**（台鐵／高鐵／公路客運票價；需 `TDX_CLIENT_ID`／`TDX_CLIENT_SECRET`）。住宿房價已移除。可改 `TRAVEL_PROVIDER=demo`（標示示範資料）或 `http`，並可手動新增票價 |
| 股價 | 設定 `FUGLE_API_KEY` 後使用 **Fugle 富果台股行情**（WebSocket 即時＋REST 補充，見上節；**已用本機 mock 完整測試，並對真實 Fugle 伺服器驗證過 WebSocket 握手與錯誤金鑰的回應，但尚未用有效金鑰實測盤中行情**）。沒設定金鑰時為**示範價格**（標示「尚未設定 API Key」）。另可接 `STOCK_PROVIDER=http`，或對每檔持股手動輸入價格（優先於資料來源）。沒有價格的標的不會被編造，會從市值與損益中排除並標示 |
| 附近餐廳／轉盤 | 設定 `GOOGLE_PLACES_API_KEY` 後使用 **Google Places API (New)** Text Search；結果不落庫。未設定金鑰時顯示清楚提示，不用假餐廳冒充 |
| 菜單價格篩選 | 與 Places 分開：沒有串接外送平台；資料由你自行維護（含來源與確認日期），或載入示範資料 |
| AI 助理 | 設定 `AI_API_KEY` 後才可用；**目前只用 mock LLM 測試過整條流程，尚未用真實的 Groq 金鑰實測** |

專案沒有也不假設任何第三方 API 可用。`http` 模式的 adapter 只對本機 mock 伺服器測試過，實際的第三方服務需要你提供符合下列格式的 API（或修改 `server/providers/index.js`）。外部 API 失敗時畫面會顯示錯誤並仍保留手動項目，不會出現 500。

### `http` 模式 JSON 格式（皆為 `GET`，帶 `Authorization: Bearer <KEY>`）

- 商品：`GET {PRODUCT_API_URL}?q=關鍵字` → `{"items":[{"name","platform","price","shipping","url","promo","updatedAt"}]}`
- 交通：`GET {TRAVEL_API_URL}?type=transport&origin&destination&date&passengers` → `{"items":[{"mode","carrier","origin","destination","departTime","arriveTime","price"（每人）,"conditions":[],"url","updatedAt"}]}`（住宿 `type=hotel` 已不再提供）
- 股價：`GET {STOCK_API_URL}?symbols=2330,0050` → `{"quotes":[{"symbol","price","updatedAt"}]}`

缺少必要欄位（名稱、價格）的項目會被略過；網址只接受 `http(s)://`。

## 計算規則（全站一致）

- **帳單**：一張帳單同一時間只有「一期」。「標記已支付」會自動新增一筆連動的支出（`billId`），之後這筆錢只算「已支出」，不再算「未支付預留」；「改為未繳」會刪除該支出，直接刪除該支出也會讓帳單回到未繳。因此同一筆帳單**不會同時被計成已花費與待付預留**。週期帳單在已付且過了到期日後自動進入下一期；沒付的不會自動跳期（顯示逾期）。
- **未支付預留** = 未支付且到期日 ≤ 本月月底的帳單（含逾期）。
- **可用餘額** = 本月收入 − 本月支出 − 未支付預留 − 尚未存入的儲蓄預留。
- **預算剩餘** = (每月總預算 − 儲蓄預留) − 本月支出 − 未支付預留。
- **月底預估** = 可用餘額 − 日均變動支出 × 剩餘天數（日均 = 本月變動支出 ÷ 已過天數；固定帳單另以實際金額預留；假設不再有新收入）。頁面會列出每一項依據，資料不足時標示「準確度有限」。
- **週月比較**：週從星期一起算；與上期**相同天數**比較，另列上期完整數字；上期為 0 時顯示「無法比較」而不是無限大。
- **股票**：移動平均成本；賣出超過持股的交易（新增、修改、刪除皆會檢查）會被拒絕。紅色獲利、綠色虧損（台股慣例）。只做紀錄與資訊整理，不下單、不預測。
- 收支日期不可晚於今天；金額必須大於 0；CSV 匯入任一列有誤就整批取消並指出行號，重複匯入同一份檔案會略過已存在的紀錄，並防止試算表公式注入。

## 安全性

密碼 scrypt 雜湊、HttpOnly + SameSite=Strict Cookie、登入失敗節流（10 次／10 分鐘）、非 GET 請求檢查 Origin（CSRF）、安全標頭、請求大小上限 3MB、靜態檔路徑穿越防護、所有輸出經 `esc()` 跳脫（XSS）、每位使用者資料分檔。

## 專案結構

```
server/        index.js 啟動、http.js 路由／靜態檔、routes.js 全部 API、store.js 儲存、auth.js
  domain/      純計算：bills / finance / savings / stocks / csv（有單元測試）
  services/    transactions / bills / savings / stocks / compare / meals
  providers/   可替換的外部資料來源 adapter ＋ 示範資料
  fugle/       Fugle 行情：hub.js（行情中樞：訂閱、重連、節流、狀態）、rest.js、wsclient.js／frames.js（WebSocket）
  ecpro/       ECPRO 商品比價用戶端（client.js：搜尋、比價、歷史價格、快取與錯誤處理）
  tdx/         交通部 TDX：client.js（Token 快取＋Bearer GET）、fares.js（台鐵／高鐵／公路客運票價）
  places/      Google Places API (New)：client.js（Text Search、FieldMask、錯誤處理）
  ai/          chat.js（LLM 呼叫）、tools.js（工具與待確認動作）
public/        index.html、js/core.js（共用）、js/chat.js、js/app.js、js/pages/*.js
test/run.js    一般功能測試；test/fugle.js；test/ecpro.js；test/tdx.js；test/places.js；npm test 全部都跑
```

API 一律回傳 `{ok:true,data}` 或 `{ok:false,error:{code,message,details}}`，涵蓋驗證錯誤（400）、找不到（404）、外部 API 失敗（502，已降級處理）與伺服器錯誤（500）。
