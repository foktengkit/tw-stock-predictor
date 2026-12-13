# 台股觀測站

[![測試](https://github.com/foktengkit/tw-stock-predictor/actions/workflows/ci.yml/badge.svg)](https://github.com/foktengkit/tw-stock-predictor/actions/workflows/ci.yml) [![公開版網站](https://github.com/foktengkit/tw-stock-predictor/actions/workflows/publish.yml/badge.svg)](https://github.com/foktengkit/tw-stock-predictor/actions/workflows/publish.yml) [![官方資料來源檢查](https://github.com/foktengkit/tw-stock-predictor/actions/workflows/check-sources.yml/badge.svg)](https://github.com/foktengkit/tw-stock-predictor/actions/workflows/check-sources.yml)

台灣股市看盤與股價預測網站，介面參考 TradingView：可互動的 K 線圖、統計模型預測、技術分析、籌碼與月營收。

**線上試用（不用安裝）：<https://foktengkit.github.io/tw-stock-predictor/>**

[![台股觀測站：台積電日 K 線、AI 預測線與 80% 區間、自選股、報價與預測回測](docs/screenshots/main.png)](https://foktengkit.github.io/tw-stock-predictor/)

## 兩個版本

| | 私人版（在自己電腦執行） | 公開版（網站） |
| --- | --- | --- |
| 報價 | 盤中即時（延遲約 30–60 秒） | 收盤資料，官方公布後約 15 分鐘內更新 |
| 資料來源 | 證交所即時報價、Yahoo、官方盤後資料 | 只用官方盤後資料 |
| K 線 | 分線、日線、週線、月線 | 日線、週線、月線 |

公開版只放官方盤後資料，因為轉播即時行情需要授權。

## 功能

- **K 線圖**：多種圖表樣式與技術指標（均線、布林通道、RSI、MACD、KD 等）
- **AI 預測**：4 個統計模型合併預測未來 20 個交易日，畫在圖上並附回測準確率
- **技術分析**：26 項指標的偏多／偏空統計
- **籌碼・營收**：三大法人、融資融券、月營收，以及「這些資料能不能預測股價強弱」的檢驗
- **其他**：台灣 50 熱力圖、搜尋全部上市櫃股票、自選股、深淺色主題、手機版

<details>
<summary>更多畫面</summary>

**籌碼・營收**

![籌碼・營收分頁：三大法人、融資融券、月營收](docs/screenshots/chips.png)

**因子檢驗**

![因子檢驗表](docs/screenshots/factors.png)

**技術分析**

![技術分析儀表板](docs/screenshots/tech.png)

**台灣 50 熱力圖**

![台灣 50 熱力圖](docs/screenshots/heatmap.png)

</details>

## 技術重點

- **回測不偷看未來資料**：每次回測只用當時以前的資料，並有自動測試檢查這一點。
- **結果不好也照實呈現**：預測會和兩個簡單基準比較；實測沒有打敗基準，網站就直接標示「未優於基準」。
- **用統計方法檢驗籌碼與月營收**：12 個檢定做多重檢定校正。唯一顯著的因子扣掉交易成本後幾乎沒有剩，所以沒有加進預測。
- **資料正確性**：查出 Yahoo 的成交量少算了零股等交易，改用官方總量；還原權息自行用官方除權息資料計算。
- **依法律限制設計架構**：即時行情需要授權，所以分成私人版和只放官方資料的公開版。
- **自動化**：每次推送自動測試；官方資料一公布就自動建置、發布，發布後再用瀏覽器自動檢查網站。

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
- 程式碼以 [MIT 授權](LICENSE)釋出，資料不在授權範圍內。圖表使用 [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts)（Apache-2.0），並依授權保留其標誌。

## 詳細說明

- [預測模型與因子檢驗](docs/research.md)：模型怎麼做、怎麼回測，以及檢驗結果
- [技術細節](docs/technical.md)：資料來源、成交量為什麼和 Yahoo 不同、休市日曆、公開版架構、CI/CD、專案結構、API
- [Python 虛擬交易回測](backtest/README.md)
