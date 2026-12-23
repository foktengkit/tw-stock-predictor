# 台股觀測站

[![測試](https://github.com/foktengkit/tw-stock-predictor/actions/workflows/ci.yml/badge.svg)](https://github.com/foktengkit/tw-stock-predictor/actions/workflows/ci.yml) [![公開版網站](https://github.com/foktengkit/tw-stock-predictor/actions/workflows/publish.yml/badge.svg)](https://github.com/foktengkit/tw-stock-predictor/actions/workflows/publish.yml) [![官方資料來源檢查](https://github.com/foktengkit/tw-stock-predictor/actions/workflows/check-sources.yml/badge.svg)](https://github.com/foktengkit/tw-stock-predictor/actions/workflows/check-sources.yml)

台灣股市看盤與股價預測網站：可互動的 K 線圖、統計模型預測、技術分析、籌碼與月營收，以及市場總覽與市場消息。

**線上試用（不用安裝）：<https://foktengkit.github.io/tw-stock-predictor/>**

[![台股觀測站公開版：台積電日 K 線與 AI 預測線（80% 區間）、自選股、收盤報價，下方是預測力檢驗與 20 日預測](docs/screenshots/main.png)](https://foktengkit.github.io/tw-stock-predictor/)

## 兩個版本

| | 私人版（在自己電腦執行） | 公開版（網站） |
| --- | --- | --- |
| 報價 | 盤中即時（延遲約 30–60 秒） | 收盤資料，官方公布後約 15 分鐘內更新 |
| 資料來源 | 證交所即時報價、Yahoo、官方盤後資料 | 只用官方盤後資料 |
| K 線 | 分線、日線、週線、月線 | 日線、週線、月線 |
| 新聞 | 媒體新聞標題（每 30 分鐘更新）、金管會與央行新聞稿 | 央行新聞稿；媒體新聞只提供外部連結 |

公開版只放官方盤後資料，因為轉播即時行情需要授權。新聞標題也一樣：Yahoo股市、Google 新聞的 RSS 只允許個人、非商業使用，所以只在私人版顯示。金管會、央行的新聞稿則不受著作權保護（著作權法第 9 條），兩個機關也用政府資料開放授權條款開放網站內容，所以可以轉載。不過金管會網站會拒絕 GitHub 雲端主機的連線（HTTP 403），而公開版是在 GitHub 上建置的，所以公開版只有央行新聞稿；每次建置仍會試著抓金管會，哪天抓得到就會自動出現。

## 功能

- **K 線圖**：多種圖表樣式與技術指標（均線、布林通道、RSI、MACD、KD 等）
- **AI 預測**：4 個統計模型合併預測未來 20 個交易日，畫在圖上並附回測準確率
- **技術分析**：26 項指標的偏多／偏空統計
- **籌碼・營收**：三大法人、融資融券、月營收，以及「這些資料能不能預測股價強弱」的檢驗
- **市場總覽**：大盤指數走勢、上漲／下跌家數、漲幅榜、跌幅榜、成交值排行、類股表現
- **市場消息**：上市櫃公司重大訊息（依主旨分類、可展開全文）、處置與注意股票、官方新聞（證交所、金管會、央行的新聞稿，金管會與央行可展開全文；公開版沒有金管會）；個股頁列出該股的公告與相關新聞（私人版顯示媒體新聞標題，公開版連到外部新聞網站）
- **其他**：台灣 50 熱力圖、搜尋全部上市櫃股票、自選股、深淺色主題、手機版

**市場總覽**

![市場總覽：加權與櫃買指數走勢、上漲／下跌家數、漲幅榜、跌幅榜、成交值排行](docs/screenshots/overview.png)

**市場消息**

![市場消息：上市櫃公司重大訊息，依主旨自動分類](docs/screenshots/news.png)

**籌碼・營收**

![籌碼・營收分頁：三大法人、融資融券、月營收](docs/screenshots/chips.png)

**因子檢驗**

![因子檢驗表：各因子的 IC、t 值、多重檢定校正後的判定，以及長期檢驗](docs/screenshots/factors.png)

**技術分析**

![技術分析：26 項指標的偏多／偏空統計](docs/screenshots/tech.png)

**台灣 50 熱力圖**（淺色主題）

![台灣 50 熱力圖：面積是成交值、顏色是漲跌幅](docs/screenshots/heatmap.png)

## 技術重點

- **回測不偷看未來資料**：每次回測只用當時以前的資料，並有自動測試檢查這一點。
- **結果不好也照實呈現**：預測會和兩個簡單基準比較；實測沒有打敗基準，網站就直接標示「未優於基準」。
- **用統計方法檢驗籌碼與月營收**：12 個檢定做多重檢定校正。唯一顯著的因子扣掉交易成本後幾乎沒有剩，所以沒有加進預測。
- **資料正確性**：查出 Yahoo 的成交量少算了零股等交易，改用官方總量；還原權息自行用官方除權息資料計算。
- **依法律限制設計架構**：即時行情需要授權、媒體 RSS 只允許個人使用，所以分成私人版和只放官方資料的公開版；不受著作權保護的政府新聞稿照原文轉載，並依授權條款附上顯名聲明。
- **自動化**：每次推送自動測試與程式碼檢查；官方資料一公布就自動建置、發布，發布後再用瀏覽器自動檢查網站。

使用技術：Node.js（Express、WebSocket、SQLite）、原生 JavaScript、TradingView Lightweight Charts、Python（pandas）、GitHub Actions、GitHub Pages

## 在自己電腦執行

需要 Node.js 22.13 以上。

```bash
npm install
npm run sync     # 第一次下載官方資料，約 1.5–2 小時（可以中斷，下次會接著抓）
npm start        # 然後打開 http://localhost:3000
```

Windows 也可以直接雙擊 `start.bat`。

## 使用聲明

- **僅供個人研究與學習，不構成投資建議。** 檢驗結果顯示，預測與技術指標扣除交易成本後沒有可靠的預測力。
- **請勿把即時報價架成公開網站轉播。** 即時報價的版權屬於證交所及各資料提供者，轉播需要另外取得授權，請只在自己的電腦上執行私人版。
- **盤後資料**來自證交所、櫃買中心與公開資訊觀測站，依政府資料開放授權條款註明出處後使用。
- **新聞媒體的報導**有著作權（跟是否即時無關），本站不轉載內文。私人版顯示 Yahoo股市、Google 新聞 RSS 提供的標題與原文連結，兩者的 RSS 條款只允許個人、非商業使用，所以只在自己的電腦上顯示；公開版只提供外部連結。
- **金管會、中央銀行的新聞稿**依著作權法第 9 條不受著作權保護，兩個機關的網站內容也採[政府資料開放授權條款－第 1 版](https://data.gov.tw/license)。本站照原文轉載文字（表格、圖片、附件請看原文），附原文連結與授權條款要求的顯名聲明，不使用機關標誌；本站不是官方網站。
- 程式碼以 [MIT 授權](LICENSE)釋出，資料不在授權範圍內。圖表使用 [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts)（Apache-2.0），並依授權保留其標誌。

## 詳細說明

- [預測模型與因子檢驗](docs/research.md)：模型怎麼做、怎麼回測，以及檢驗結果
- [技術細節](docs/technical.md)：資料來源、成交量為什麼和 Yahoo 不同、休市日曆、公開版架構、CI/CD、專案結構、API
- [Python 虛擬交易回測](backtest/README.md)
