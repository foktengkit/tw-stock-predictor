/**
 * 市場總覽（lib/overview.js）：漲跌停價、漲跌家數、排行，以及從官方資料庫計算最近一個交易日。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'overview-'));
process.env.OFFICIAL_DB = path.join(tmp, 'official.db');
const db = require('../lib/official/db');
const { compute, summarize, limitPrices } = require('../lib/overview');

test.after(() => {
  db.open().close(); // Windows 上要先關閉資料庫才能刪除
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('漲跌停價：參考價 ±10% 後依升降單位，漲停捨去、跌停進位（對照證交所公告價）', () => {
  assert.deepEqual(limitPrices(2195), { up: 2410, down: 1980 });  // 台積電：升降單位 5 元
  assert.deepEqual(limitPrices(1060), { up: 1165, down: 954 });   // 漲停 1166 → 1165；跌停 954（升降單位 1 元）
  assert.deepEqual(limitPrices(64.4), { up: 70.8, down: 58 });    // 70.84 → 70.8；57.96 → 58.0
  assert.deepEqual(limitPrices(9.5), { up: 10.45, down: 8.55 });  // 漲停跨過 10 元，改用 0.05 的升降單位
  assert.deepEqual(limitPrices(45.55), { up: 50.1, down: 41 });   // 50.105 跨過 50 元 → 0.1 的升降單位
});

test('漲跌家數與排行：只算普通股，沒有參考價的不列入，收盤剛好在漲跌停價才算漲跌停', () => {
  const rows = [
    { code: '2330', market: 'tse', close: 2145, ref: 2195, value: 51e9 },
    { code: '2317', market: 'tse', close: 225.5, ref: 225.5, value: 9e9 },
    { code: '2379', market: 'tse', close: 935, ref: 850, value: 17e9 },     // 漲停 935
    { code: '6488', market: 'otc', close: 765, ref: 850, value: 3e9 },      // 跌停 765
    { code: '7801', market: 'otc', close: 91.5, ref: 71.1, value: 1e8 },    // 新上市：+28.69%，沒有漲跌幅限制
    { code: '0050', market: 'tse', close: 60, ref: 50, value: 99e9 },       // ETF 不列入
    { code: '2881A', market: 'tse', close: 70, ref: 60, value: 1e9 },       // 特別股不列入
    { code: '7999', market: 'otc', close: 30, ref: undefined, value: 1e9 }, // 上市第一天，沒有參考價
  ];
  const r = summarize(rows, { nameOf: (c) => ({ 2330: '台積電' })[c], top: 3 });
  assert.deepEqual(r.total, { count: 5, up: 2, down: 2, flat: 1, limitUp: 1, limitDown: 1, value: 51e9 + 9e9 + 17e9 + 3e9 + 1e8 });
  assert.equal(r.markets.tse.count, 3);
  assert.equal(r.markets.otc.limitDown, 1);
  assert.deepEqual(r.gainers.map((x) => x.code), ['7801', '2379', '2317']);
  assert.deepEqual(r.losers.map((x) => x.code), ['6488', '2330', '2317']);
  assert.deepEqual(r.active.map((x) => x.code), ['2330', '2379', '2317']);
  assert.equal(r.gainers[0].limit, null, '超過 10% 的新上市股票不是漲停');
  assert.equal(r.gainers[1].limit, 'up');
  assert.equal(r.losers[0].limit, 'down');
  assert.equal(r.active[0].name, '台積電');
  assert.equal(r.active[1].name, '2379', '沒有名稱時用代號');
  assert.equal(r.losers[1].changePct, -2.28);
});

test('從資料庫計算：上市、上櫃各用自己的最新交易日，除權息當天用除權息參考價', () => {
  assert.equal(compute(), null, '還沒有每日行情時回傳 null');
  const cols = ['date', 'code', 'market', 'open', 'high', 'low', 'close', 'volume', 'value', 'trades'];
  db.upsert('daily', cols, [
    ['2026-12-21', '2330', 'tse', 0, 0, 0, 2195, 0, 0, 0],
    ['2026-12-22', '2330', 'tse', 0, 0, 0, 2145, 0, 51e9, 0],
    ['2026-12-21', '2412', 'tse', 0, 0, 0, 130, 0, 0, 0],
    ['2026-12-22', '2412', 'tse', 0, 0, 0, 125, 0, 2e9, 0],   // 除息：參考價 125 → 平盤，不是下跌
    ['2026-12-22', '6999', 'tse', 0, 0, 0, 50, 0, 1e8, 0],    // 新上市：前一天沒有收盤價
    // 上櫃資料晚一天：最新是 12/19
    ['2026-12-18', '6488', 'otc', 0, 0, 0, 800, 0, 0, 0],
    ['2026-12-19', '6488', 'otc', 0, 0, 0, 880, 0, 3e9, 0],
  ]);
  db.upsert('exright', ['date', 'code', 'prev_close', 'ref_price'], [['2026-12-22', '2412', 130, 125]]);
  db.upsert('index_daily', ['date', 'code', 'open', 'high', 'low', 'close'], [
    ['2026-12-19', 't00', 0, 0, 0, 39000], ['2026-12-22', 't00', 0, 0, 0, 38667.49],
  ]);
  const r = compute({ nameOf: (c) => c });
  assert.equal(r.date, '2026-12-22');
  assert.deepEqual(r.dates, { tse: '2026-12-22', otc: '2026-12-19' });
  assert.deepEqual([r.total.count, r.total.up, r.total.down, r.total.flat, r.total.limitUp], [3, 1, 1, 1, 1]);
  assert.equal(r.gainers[0].code, '6488');
  assert.equal(r.gainers[0].limit, 'up'); // 800 × 1.1 = 880
  assert.deepEqual(r.indices.t00, [['2026-12-19', 39000], ['2026-12-22', 38667.49]]);
  assert.equal(r.indices.o00, undefined);
});
