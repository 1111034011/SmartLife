# SmartLife 技術文件與系統架構

> 智慧生活費與消費管理系統 — 期末專案技術說明  
> 倉庫：https://github.com/1111034011/SmartLife  
> 本文件描述**實際實作**的架構、資料流與外部 API 邊界，不含未完成功能的宣稱。

---

## 1. 系統概述

SmartLife 是給大學生使用的生活費與消費管理網站，涵蓋：

| 模組 | 頁面 | 核心能力 |
|---|---|---|
| 財務核心 | 01–05 | 收支、預算、帳單、分析預估、儲蓄 |
| 資產 | 06 | 持股／交易紀錄、即時或示範股價 |
| 比價 | 07–08 | 網購商品比價、交通票價查詢 |
| 生活 | 09 | Google 附近餐廳＋轉盤、自行維護菜單 |
| AI | 10 | 工具呼叫式財務助理（需確認才寫入） |

**設計原則**

1. **零 npm 相依**：Node.js 內建模組即可執行（`http`／`https`／`fs`／`crypto` 等）。
2. **金鑰只在後端**：瀏覽器從不持有第三方 API Key。
3. **真實資料與示範資料嚴格分開標示**：不混用、不拿假資料冒充 API。
4. **金額由後端計算**：AI 只解讀工具結果，不自行算帳。

---

## 2. 技術棧

| 層級 | 技術 |
|---|---|
| 執行環境 | Node.js ≥ 12.10 |
| 後端 | 自製 HTTP 伺服器（無 Express／框架） |
| 前端 | 原生 HTML／CSS／JavaScript（無 React／Vue） |
| UI | Tailwind CSS、Chart.js、Font Awesome（CDN） |
| 儲存 | JSON 檔案（每位使用者一份檔）；雲端可選 Upstash Redis |
| 驗證 | Cookie Session（HttpOnly、SameSite=Strict） |
| 部署 | Render Web Service（`render.yaml`）／Docker |
| 版控 | GitHub |
| 大語言模型 | **Groq Cloud**（OpenAI 相容 Chat Completions）；預設模型見下節 |

---

## 3. 已串接的外部 API 與大語言模型

本節列出專案**實際完成串接**的服務。金鑰一律由後端環境變數讀取，前端不持有。

### 3.1 總覽

| # | 服務名稱 | 用途頁面 | 協議／形式 | 是否需要金鑰 | 環境變數 |
|---|---|---|---|---|---|
| 1 | **Groq**（大語言模型） | 10. AI 財務助理 | HTTPS REST（OpenAI 相容） | 是 | `AI_API_KEY`、`AI_BASE_URL`、`AI_MODEL` |
| 2 | **ECPRO 電商博士** | 07. 網購商品比價 | HTTPS REST（公開 API） | 否 | `PRODUCT_PROVIDER=ecpro` |
| 3 | **Fugle 富果行情** | 06. 股票與資產 | HTTPS REST + WebSocket | 是 | `FUGLE_API_KEY` 等 |
| 4 | **交通部 TDX** | 08. 交通票價查詢 | OAuth2 Client Credentials + REST | 是 | `TDX_CLIENT_ID`、`TDX_CLIENT_SECRET` |
| 5 | **Google Places API (New)** | 09. 附近餐廳／轉盤 | HTTPS REST（Text Search） | 是 | `GOOGLE_PLACES_API_KEY` |
| 6 | **Upstash Redis**（選用，資料儲存） | 全站帳號與資料 | HTTPS REST（`/pipeline`） | 是 | `UPSTASH_REDIS_REST_URL`、`UPSTASH_REDIS_REST_TOKEN` |

未列入上表、**本專案未串接票價／菜單即時價**的項目：外送平台、航空公司機票價、捷運／市區公車票價（TDX 無可用票價欄位時不估價）。

### 3.2 大語言模型（LLM）

| 項目 | 內容 |
|---|---|
| 雲端平台 | [Groq Cloud](https://console.groq.com/) |
| API 形態 | OpenAI 相容：`POST {AI_BASE_URL}/chat/completions` |
| 預設 Base URL | `https://api.groq.com/openai/v1` |
| **目前預設模型 ID** | **`openai/gpt-oss-120b`** |
| 能力需求 | 必須支援 **tool calling**（函式／工具呼叫） |
| 程式位置 | `server/ai/chat.js`（請求）、`server/ai/tools.js`（工具定義與執行） |
| 前端入口 | `public/js/chat.js` → `POST /api/ai/chat` |
| 未設定金鑰時 | 畫面顯示「AI 尚未設定」，**其他功能仍可用** |

**模型沿革（務必寫入報告）**

| 時期 | 模型 ID | 說明 |
|---|---|---|
| 專案初期預設 | `llama-3.3-70b-versatile`（Meta Llama 3.3 70B） | 支援 tool calling；後經 Groq 對免費／開發者方案**於 2026-08-16 下架** |
| 現行預設 | `openai/gpt-oss-120b` | Groq 官方建議之替代模型（OpenAI GPT-OSS 120B，於 Groq 託管推論） |
| 可選替代 | `openai/gpt-oss-20b` | 較小、較快；同樣可經 `AI_MODEL` 切換 |

設定方式（`.env` 或 Render Environment）：

```env
AI_API_KEY=gsk_…          # 於 https://console.groq.com/keys 申請
AI_BASE_URL=https://api.groq.com/openai/v1
AI_MODEL=openai/gpt-oss-120b
```

**AI 運作方式**：採「ReAct／工具迴圈」——模型可呼叫後端定義的工具（如 `get_monthly_summary`、`search_products`、`search_travel_prices`、`calculate_saving_plan` 等）；金額與查詢結果由工具回傳，模型負責理解與說明。寫入類操作（記帳等）僅產生待確認動作，使用者按下確認後才真正寫入。

也可改接其他 OpenAI 相容服務：只要改 `AI_BASE_URL`／`AI_API_KEY`／`AI_MODEL`，且該模型支援 tool calling。

### 3.3 ECPRO 電商博士（商品比價）

| 項目 | 內容 |
|---|---|
| 服務 | [ECPRO](https://ecpro.tw/) 公開商品比價 API |
| Base URL | `https://ecpro.tw/api/v1/` |
| 認證 | 無需 API Key |
| 程式 | `server/ecpro/client.js` |
| 本站 API | `GET /api/compare/products`、`/compare`、`/history` |
| 涵蓋通路（依 API 回傳） | momo、PChome、部分品牌官網等 |
| 限制 | 無運費欄位時不估算運費；非全網電商 |

### 3.4 Fugle 富果（台股行情）

| 項目 | 內容 |
|---|---|
| 服務 | [Fugle Market Data](https://developer.fugle.tw/) |
| REST | `https://api.fugle.tw/marketdata/v1.0/stock/` |
| WebSocket | `wss://api.fugle.tw/marketdata/v1.0/stock/streaming` |
| 認證 | `FUGLE_API_KEY`（後端） |
| 程式 | `server/fugle/`（hub、rest、wsclient、frames） |
| 本站 API | `/api/stocks/portfolio`、`/api/stocks/stream`（SSE 推到前端） |
| 未設金鑰 | 顯示標示為「示範資料」的價格 |

### 3.5 交通部 TDX（交通票價）

| 項目 | 內容 |
|---|---|
| 服務 | [交通部運輸資料流通服務 TDX](https://tdx.transportdata.tw/) |
| Token URL | `https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token` |
| 授權流程 | OAuth 2.0 **Client Credentials**（`grant_type=client_credentials`） |
| 資料 Base | `https://tdx.transportdata.tw/api/basic/` |
| 認證後 | `Authorization: Bearer <access_token>`；依 `expires_in` **快取 Token** |
| 環境變數 | `TDX_CLIENT_ID`、`TDX_CLIENT_SECRET` |
| 程式 | `server/tdx/client.js`、`server/tdx/fares.js` |
| 本站 API | `GET /api/compare/transport` |

**實際呼叫的資料服務端點**

| 運具 | 端點（摘要） |
|---|---|
| 台鐵車站 | `GET /v2/Rail/TRA/Station` |
| 台鐵起迄票價 | `GET /v2/Rail/TRA/ODFare/{Origin}/to/{Dest}` |
| 高鐵車站 | `GET /v2/Rail/THSR/Station` |
| 高鐵起迄票價 | `GET /v2/Rail/THSR/ODFare/{Origin}/to/{Dest}` |
| 公路客運票價 | `GET /v2/Bus/RouteFare/InterCity` |
| （選用）時刻 | 台鐵／高鐵 `DailyTimetable/OD/...`（只補班次時間，不當票價來源） |

### 3.6 Google Places API (New)（附近餐廳）

| 項目 | 內容 |
|---|---|
| 服務 | [Google Places API (New)](https://developers.google.com/maps/documentation/places/web-service) |
| 端點 | `POST https://places.googleapis.com/v1/places:searchText` |
| 認證 | Header `X-Goog-Api-Key`；FieldMask 限制欄位 |
| 環境變數 | `GOOGLE_PLACES_API_KEY` |
| 程式 | `server/places/client.js` |
| 本站 API | `POST /api/places/search` |
| 回傳欄位（FieldMask） | `id`、`displayName`、`formattedAddress`、`googleMapsUri`、`priceLevel`、`rating`、`userRatingCount`、`location` |
| 落庫政策 | **不寫入資料庫**；僅當次畫面與轉盤使用 |
| 價格語意 | `priceLevel`＝店家整體等級（$～$$$$），**不是**單餐價格 |

### 3.7 前端 UI 使用的 CDN（非業務 API，但屬外部資源）

| 資源 | 用途 |
|---|---|
| Tailwind CSS | 樣式 |
| Chart.js | 圖表 |
| Font Awesome | 圖示 |
| Google Fonts（若有） | 字型 |

---

## 4. 整體系統架構

```mermaid
flowchart TB
  subgraph Client["瀏覽器 public/"]
    UI["頁面 JS<br/>hash 路由 #/dashboard …"]
    Chat["chat.js AI 對話"]
  end

  subgraph Server["Node.js server/"]
    HTTP["http.js<br/>靜態檔 + API + CSRF"]
    Routes["routes.js"]
    Auth["auth.js"]
    Store["store.js<br/>JSON 檔案"]
    Domain["domain/<br/>純計算"]
    Services["services/"]
    Providers["providers/"]
    AI["ai/chat + tools"]
  end

  subgraph External["外部服務（後端代理）"]
    Groq["Groq / OpenAI 相容 LLM"]
    Ecpro["ECPRO 商品比價"]
    Fugle["Fugle 行情 REST/WS"]
    TDX["交通部 TDX"]
    Places["Google Places API New"]
  end

  UI -->|fetch /api/* Cookie| HTTP
  Chat --> HTTP
  HTTP --> Auth
  HTTP --> Routes
  Routes --> Services
  Routes --> AI
  Services --> Domain
  Services --> Store
  Services --> Providers
  AI --> Services
  AI --> Groq
  Providers --> Ecpro
  Providers --> Fugle
  Providers --> TDX
  PlacesClient["places/client"] --> Places
  Routes --> PlacesClient
```

### 請求生命週期（簡述）

1. 瀏覽器載入 `public/index.html` 與各頁 JS。  
2. 登入後取得 Session Cookie；後續 API 帶 Cookie。  
3. `http.js` 解析路徑、驗證 Session、檢查 CSRF（非 GET 的 Origin）、呼叫 `routes.js`。  
4. Service 讀寫 `store`、必要時經 Provider／Client 呼叫外部 API。  
5. 回應統一格式：`{ ok: true, data }` 或 `{ ok: false, error: { code, message, details } }`。

---

## 5. 目錄結構

```
SmartLife/
├── public/                 # 前端靜態資源
│   ├── index.html          # 殼層、側邊導覽、CDN
│   └── js/
│       ├── core.js         # API、格式化、路由、共用 UI
│       ├── app.js          # 啟動、登入畫面
│       ├── chat.js         # AI 對話浮層
│       └── pages/*.js      # 各功能頁
├── server/
│   ├── index.js            # 行程進入點
│   ├── app.js              # 組裝設定、Store、Clients、Router
│   ├── config.js           # .env / 環境變數
│   ├── http.js             # HTTP 層、靜態檔、Router
│   ├── routes.js           # 全部 REST API
│   ├── auth.js / store.js / validate.js / dates.js / util.js
│   ├── domain/             # 無 I/O 的純計算（可單元測試）
│   ├── services/           # 業務用例（交易、帳單、比價…）
│   ├── providers/          # 可替換資料來源 adapter
│   ├── fugle/ ecpro/ tdx/ places/  # 各外部 API 用戶端
│   └── ai/                 # LLM 呼叫與工具定義
├── test/                   # 零依賴整合／單元測試（含 mock）
├── docs/ARCHITECTURE.md    # 本文件
├── .env.example            # 環境變數範本（無真實金鑰）
├── render.yaml / Dockerfile / Procfile
└── README.md
```

---

## 6. 分層說明

### 6.1 前端（`public/`）

- **路由**：`location.hash`（例如 `#/travel`），由 `core.js` 的 `PAGES` 對應。  
- **資料流**：頁面呼叫 `api(method, url, body)` → 後端；結果以 DOM 字串模板渲染，輸出一律 `esc()`。  
- **狀態**：以頁面級物件保存在記憶體（如 `TR`、`MS`、`SH`），重新整理會清空；**不把 Google Places 結果寫入後端**。  
- **即時行情**：股票頁用 `EventSource` 連 `GET /api/stocks/stream`（SSE）。

### 6.2 HTTP 與路由

| 元件 | 職責 |
|---|---|
| `http.js` | 建立 server、靜態檔、安全標頭、body 上限、Router |
| `routes.js` | 註冊 `/api/*`；多數需登入 |
| `auth.js` | 註冊／登入、scrypt、session、節流 |
| `validate.js` | 輸入驗證（字串、金額、日期、列舉） |

### 6.3 Domain vs Service

- **`domain/`**：純函式計算（可用餘額、預算、股票成本、CSV 解析），不碰檔案與網路。  
- **`services/`**：組裝用例、呼叫 domain、讀寫 store、呼叫 providers。

### 6.4 Providers 與外部 Client

```mermaid
flowchart LR
  subgraph Providers
    P[providers/index.js]
  end
  P -->|商品| E[ecpro 或 demo 或 http]
  P -->|交通| T[tdx 或 demo 或 http]
  P -->|股價| F[fugle 或 demo 或 http]
  Routes2[routes /api/places] --> PL[places/client]
```

| 來源 | 模式 | 金鑰環境變數 | 前端 API |
|---|---|---|---|
| 商品比價 | `ecpro`／`demo`／`http` | （ECPRO 免金鑰） | `/api/compare/products*` |
| 交通票價 | `tdx`／`demo`／`http` | `TDX_CLIENT_ID`／`SECRET` | `/api/compare/transport` |
| 股價 | Fugle（有金鑰時）／`demo`／`http` | `FUGLE_API_KEY` | `/api/stocks/*` |
| 附近餐廳 | Places | `GOOGLE_PLACES_API_KEY` | `POST /api/places/search` |
| AI | Groq 相容 | `AI_API_KEY` | `POST /api/ai/chat` |

---

## 7. 資料儲存架構

```mermaid
erDiagram
  SYSTEM ||--o{ USER : has
  SYSTEM ||--o{ SESSION : has
  USER ||--|| USER_FILE : "data/users/{id}.json"

  USER_FILE {
    object settings
    array transactions
    array categoryBudgets
    array bills
    array savingsGoals
    array savingsDeposits
    array stockTrades
    object stockPrices
    array watchlist
    array favorites
    array manualItems
    array meals
    array pendingActions
  }
```

| 檔案 | 內容 |
|---|---|
| `data/system.json` | 帳號（密碼雜湊）、Session |
| `data/users/<userId>.json` | 該使用者全部業務資料 |

- 寫入採「暫存檔 → rename」原子寫入。  
- **不持久化**：Google Places 搜尋結果、轉盤抽選結果（僅前端記憶體）。  
- **Upstash Redis 模式**（設定 `UPSTASH_REDIS_REST_URL`／`UPSTASH_REDIS_REST_TOKEN` 後啟用）：同樣的資料改存成 key `smartlife:system` 與 `smartlife:user:<id>`，透過 Upstash REST `/pipeline` 的 `GET`／`SET` 存取（`server/upstash.js`）。啟動時全量載入記憶體；寫入為「先更新記憶體、再非同步合併寫出」，失敗指數退避重試，SIGTERM 時 `flush()`；連不上則拒絕啟動。  
- Render 免費方案的本機磁碟不持久（休眠、重新部署、重啟都會清空），雲端部署務必啟用 Redis 模式，否則帳號與記帳資料會消失。

---

## 8. 功能模組與 API 對照

### 8.1 財務核心

| 功能 | 主要 API | 計算位置 |
|---|---|---|
| 儀表板 | `GET /api/dashboard` | `domain/finance` |
| 收支 CRUD／CSV | `/api/transactions*` | `services/transactions` + `domain/csv` |
| 預算／帳單 | `/api/budgets`、`/api/bills*` | `domain/bills`、`domain/finance` |
| 分析預估 | `GET /api/analytics` | `domain/finance` |
| 儲蓄／省錢情境 | `/api/savings*` | `domain/savings` |

### 8.2 股票

| 功能 | API | 外部 |
|---|---|---|
| 投資組合 | `GET /api/stocks/portfolio` | Fugle REST（選用） |
| 即時推送 | `GET /api/stocks/stream`（SSE） | Fugle WebSocket／REST 輪詢 |
| 交易／觀察清單 | `/api/stocks/trades*`、`watchlist` | — |

### 8.3 商品比價（ECPRO）

- 後端 `ecpro/client.js` 轉送公開 API（搜尋／跨通路比價／歷史價）。  
- 前端 `shopping_ecpro.js`；標示來源「ECPRO 電商博士」。  
- 每使用者每分鐘請求上限（節流）。

### 8.4 交通票價（TDX）

```mermaid
sequenceDiagram
  participant B as 瀏覽器
  participant S as SmartLife 後端
  participant A as TDX Auth
  participant D as TDX Data API

  B->>S: GET /api/compare/transport
  alt Token 快取未過期
    S->>D: Bearer Access Token
  else 需換發
    S->>A: client_credentials
    A-->>S: access_token + expires_in
    S->>D: Bearer Access Token
  end
  D-->>S: 票價 JSON
  S-->>B: 整理後 items（來源：交通部 TDX）
```

實際串接：台鐵／高鐵 ODFare、公路客運 RouteFare InterCity；金鑰不進前端。

### 8.5 餐點／附近餐廳

| 區塊 | 資料來源 | 是否落庫 |
|---|---|---|
| Google 附近餐廳＋轉盤 | Places Text Search | **否**（當次畫面） |
| 菜單價格篩選 | 使用者／示範 `meals` | **是** |

Places 只提供店家 `priceLevel`（$～$$$$），**不是**單餐價格；介面會明確說明。

### 8.6 AI 助理

```mermaid
sequenceDiagram
  participant U as 使用者
  participant FE as 前端 chat.js
  participant BE as ai/chat.js
  participant LLM as Groq
  participant T as ai/tools.js

  U->>FE: 自然語言問題
  FE->>BE: POST /api/ai/chat
  loop 工具呼叫（上限次數）
    BE->>LLM: messages + tools
    LLM-->>BE: tool_calls 或最終文字
    BE->>T: 執行工具（讀資料／propose 寫入）
    T-->>BE: 工具結果
  end
  BE-->>FE: reply + pendingActions
  U->>FE: 確認／取消待辦
  FE->>BE: confirm / cancel
```

- 預設模型：`openai/gpt-oss-120b`（Groq；舊 `llama-3.3-70b-versatile` 已下架）。  
- 寫入類工具只產生 `pendingActions`，使用者確認後才真正改資料。

---

## 9. 安全性設計

| 項目 | 實作 |
|---|---|
| 密碼 | scrypt 雜湊 |
| Session | HttpOnly Cookie、SameSite=Strict；token 存雜湊 |
| CSRF | 非 GET 檢查 `Origin` 與 Host |
| XSS | 前端 `esc()`；不插入未跳脫 HTML |
| 路徑穿越 | 靜態檔路徑正規化 |
| 金鑰 | 僅環境變數／`.env`；`.gitignore` 排除 `.env` |
| 節流 | 登入失敗、商品查詢、Places、AI 聊天 |
| 資料隔離 | 每位使用者獨立 JSON，API 不接受跨使用者 id |

---

## 10. 測試策略

| 檔案 | 範圍 |
|---|---|
| `test/run.js` | 財務、CRUD、CSV、示範資料、AI 工具流程（mock LLM） |
| `test/fugle.js` | Fugle hub／錯誤處理（mock） |
| `test/ecpro.js` | ECPRO 代理與比價（mock） |
| `test/tdx.js` | TDX Token 快取與票價（mock） |
| `test/places.js` | Places FieldMask／代理／不落庫（mock） |

指令：`npm test`（不連外網、不讀使用者真實金鑰）。

---

## 11. 部署架構

```mermaid
flowchart LR
  Dev["本機開發<br/>npm start"] --> GH["GitHub<br/>1111034011/SmartLife"]
  GH --> Render["Render Web Service<br/>node server/index.js"]
  Render --> Env["Environment<br/>AI_API_KEY 等"]
  User["使用者瀏覽器"] --> Render
```

| 項目 | 說明 |
|---|---|
| 啟動指令 | `node server/index.js` |
| 雲端 HOST | 偵測到平台 `PORT` 時預設 `0.0.0.0` |
| 金鑰 | 在 Render Environment 設定，**不要**推 `.env` 到 GitHub |
| Blueprint | `render.yaml` |

---

## 12. 關鍵計算規則（摘要）

詳見 README「計算規則」。核心公式：

- **可用餘額** = 本月收入 − 本月支出 − 未支付帳單預留 − 待存儲蓄預留  
- **未支付預留** = 未付且到期日 ≤ 本月月底的帳單（含逾期）  
- **股票** = 移動平均成本；賣超拒絕；無價格者不編造市值  

---

## 13. 外部 API 能力邊界（誠實聲明）

完整端點與模型見 **§3**。此表強調「能／不能」：

| 服務 | 能提供 | 不能／未提供 |
|---|---|---|
| Groq（`openai/gpt-oss-120b`） | 對話、tool calling、財務說明 | 未設 `AI_API_KEY` 則 AI 停用；不直接寫入資料庫（須使用者確認） |
| ECPRO | 標價、通路 | 運費（shipping 常為 null）；非全網電商 |
| TDX | 台鐵／高鐵／公路客運票價 | 機票價、全市公車／捷運票價（無欄位則不估） |
| Places | 店名、地址、評分、店家價格等級 | 單一道餐點價格 |
| Fugle | 台股報價 | 下單、投資建議 |

---

## 14. 相關文件

| 文件 | 用途 |
|---|---|
| [README.md](../README.md) | 快速開始、環境變數、部署、功能現況 |
| [.env.example](../.env.example) | 環境變數範本 |
| [render.yaml](../render.yaml) | Render Blueprint |

---

*文件版本與程式碼主線同步；若實作變更請同步更新本檔。*
