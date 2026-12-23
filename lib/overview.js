/**
 * 市場總覽：用官方每日行情（盤後全市場檔）統計漲跌家數、漲跌停、成交值，
 * 以及漲幅、跌幅、成交值排行與指數近期走勢。
 * 私人版 /api/overview 與公開版建置（data/overview.json）共用同一份計算。
 *
 * 只統計上市櫃普通股（4 碼數字代號）：不含 ETF（00 開頭）、特別股（字母結尾）與存託憑證（6 碼）。
 */
const db = require('./official/db');

const COMMON = /^[1-9]\d{3}$/;
const SPARK_DAYS = 60;

const round2 = (v) => Math.round(v * 100) / 100;

/** 股票的升降單位（臺灣證券交易所、櫃買中心相同） */
function tickOf(price) {
  if (price < 10) return 0.01;
  if (price < 50) return 0.05;
  if (price < 100) return 0.1;
  if (price < 500) return 0.5;
  if (price < 1000) return 1;
  return 5;
}

/** 漲跌停價：參考價 ±10%，再依該價位的升降單位，漲停無條件捨去、跌停無條件進位 */
function limitPrices(ref) {
  const up = ref * 1.1, down = ref * 0.9;
  const tu = tickOf(up), td = tickOf(down);
  return { up: round2(Math.floor(up / tu + 1e-9) * tu), down: round2(Math.ceil(down / td - 1e-9) * td) };
}

const blank = () => ({ count: 0, up: 0, down: 0, flat: 0, limitUp: 0, limitDown: 0, value: 0 });

/**
 * rows：[{ code, market, close, value, ref }]，ref 是參考價（前一交易日收盤；除權息當天用除權息參考價）。
 * 沒有參考價的（新上市第一天、前一天沒有成交）不列入。
 */
function summarize(rows, { nameOf = () => '', top = 8 } = {}) {
  const markets = { tse: blank(), otc: blank() };
  const total = blank();
  const items = [];
  for (const r of rows) {
    const m = markets[r.market];
    if (!m || !COMMON.test(r.code) || !(r.close > 0) || !(r.ref > 0)) continue;
    const change = round2(r.close - r.ref);
    const changePct = round2((change / r.ref) * 100);
    const lim = limitPrices(r.ref);
    // 收盤價剛好等於漲跌停價才算（新上市前 5 個交易日沒有漲跌幅限制，可能超過 10%）
    const limit = Math.abs(r.close - lim.up) < 1e-6 ? 'up' : Math.abs(r.close - lim.down) < 1e-6 ? 'down' : null;
    for (const t of [m, total]) {
      t.count++;
      t.value += r.value || 0;
      if (change > 0) t.up++;
      else if (change < 0) t.down++;
      else t.flat++;
      if (limit === 'up') t.limitUp++;
      if (limit === 'down') t.limitDown++;
    }
    items.push({ code: r.code, name: nameOf(r.code) || r.code, market: r.market, price: r.close, change, changePct, value: r.value || 0, limit });
  }
  const rank = (cmp) => [...items].sort(cmp).slice(0, top);
  return {
    markets,
    total,
    gainers: rank((a, b) => b.changePct - a.changePct || b.value - a.value),
    losers: rank((a, b) => a.changePct - b.changePct || b.value - a.value),
    active: rank((a, b) => b.value - a.value),
  };
}

/** 從官方資料庫計算最近一個交易日的市場總覽；資料庫還沒有每日行情時回傳 null */
function compute({ nameOf, top } = {}) {
  const dates = {};
  const rows = [];
  for (const market of ['tse', 'otc']) {
    const d = (db.get('SELECT MAX(date) d FROM daily WHERE market = ?', market) || {}).d;
    if (!d) continue;
    dates[market] = d;
    const prev = (db.get('SELECT MAX(date) d FROM daily WHERE market = ? AND date < ?', market, d) || {}).d;
    const prevClose = new Map(prev ? db.all('SELECT code, close FROM daily WHERE market = ? AND date = ? AND close > 0', market, prev).map((r) => [r.code, r.close]) : []);
    const exRef = new Map(db.all('SELECT code, ref_price FROM exright WHERE date = ? AND ref_price > 0', d).map((r) => [r.code, r.ref_price]));
    for (const r of db.all('SELECT code, close, value FROM daily WHERE market = ? AND date = ? AND close > 0', market, d)) {
      rows.push({ code: r.code, market, close: r.close, value: r.value, ref: exRef.get(r.code) ?? prevClose.get(r.code) });
    }
  }
  if (!rows.length) return null;

  // 指數近 60 個交易日收盤（總覽卡片的走勢圖）
  const indices = {};
  for (const code of ['t00', 'o00']) {
    const ir = db.all('SELECT date, close FROM index_daily WHERE code = ? AND close > 0 ORDER BY date DESC LIMIT ?', code, SPARK_DAYS + 1).reverse();
    if (ir.length) indices[code] = ir.map((r) => [r.date, r.close]);
  }
  return { date: [dates.tse, dates.otc].filter(Boolean).sort().pop(), dates, ...summarize(rows, { nameOf, top }), indices };
}

module.exports = { compute, summarize, limitPrices, tickOf };
