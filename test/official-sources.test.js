/**
 * 官方資料解析（lib/official/sources.js）：不連網路，用實際下載的官方回應測試。
 * 範例資料在 test/fixtures/official：2026-12-11（星期五）的盤後資料、2026-12-13（星期日）的「沒有資料」回應，
 * 只保留部分資料列，格式完全是官方原樣。
 *
 * 程式用「第幾欄」取值，官方改欄位順序時會默默取錯欄。所以這裡逐欄比對「欄位名稱」：
 * 解析結果必須等於範例資料裡「該名稱那一欄」的數值。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.OFFICIAL_GAP_MS = '1'; // 不限速
process.env.OFFICIAL_RETRY_MS = '1'; // 重試不等待
const src = require('../lib/official/sources');
const { num } = src;

const FIX = path.join(__dirname, 'fixtures', 'official');
const raw = (name) => fs.readFileSync(path.join(FIX, name));
const json = (name) => JSON.parse(raw(name));

/** 假的 fetch：網址包含 key 就回傳對應內容（函式可以依第幾次請求決定回應），並記下所有請求 */
function serve(routes) {
  const calls = [];
  global.fetch = async (url) => {
    calls.push(url);
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) throw new Error(`沒有預期的網址：${url}`);
    const body = typeof routes[key] === 'function' ? routes[key](calls.length) : routes[key];
    if (body instanceof Response) return body;
    return new Response(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  return calls;
}

/**
 * 逐列比對：parsed 的每個欄位 = 原始資料「該名稱那一欄」的數值。
 * columns 的值可以是欄位名稱，或多個欄位名稱的陣列（代表相加）。
 */
function assertColumns(rows, table, columns, { names = table.fields } = {}) {
  const at = (name) => {
    const i = names.findIndex((f) => String(f).trim() === name);
    assert.notEqual(i, -1, `官方資料找不到「${name}」欄位`);
    return i;
  };
  for (const row of rows) {
    const rawRow = table.data.find((r) => String(r[0]).trim() === row.code);
    for (const [key, name] of Object.entries(columns)) {
      const expected = [].concat(name).reduce((s, n) => s + (num(rawRow[at(n)]) || 0), 0);
      assert.equal(row[key] ?? 0, expected, `${row.code} 的 ${key} 應該是「${[].concat(name).join(' + ')}」`);
    }
  }
}

test('解析工具：千分位、HTML 標籤、「--」、民國日期、股票代號', () => {
  assert.equal(num('80,230,835,936'), 80230835936);
  assert.equal(num(' -7,111,153 '), -7111153);
  assert.equal(num('0.00'), 0);
  for (const empty of [null, undefined, '', '--', '---', '----', '-', '<p style= color:green>-</p>', '<p> </p>']) {
    assert.equal(num(empty), null, `「${empty}」應該是沒有數值`);
  }
  assert.equal(src.fromRoc('115/11/02'), '2026-11-02');
  assert.equal(src.fromRoc('115年07月01日'), '2026-07-01');
  assert.equal(src.fromRoc('99/1/5'), '2010-01-05');
  assert.equal(src.fromRoc('合計'), null);
  // 股票、特別股、ETF（含英文字尾）是；受益證券、ETN、存託憑證、權證不是
  for (const c of ['2330', '2881A', '0050', '006208', '00632R', '00400A']) assert.ok(src.isStockCode(c), c);
  for (const c of ['01001T', '020030', '910322', '2887Z1', '030001']) assert.ok(!src.isStockCode(c), c);
});

test('證交所每日收盤行情：從多個表格中找出個股表，欄位對應正確', async () => {
  const calls = serve({ 'afterTrading/MI_INDEX': raw('twse-daily.json') });
  const rows = await src.twseDaily('2026-12-11');
  assert.match(calls[0], /MI_INDEX\?date=20261211&type=ALLBUT0999/);

  const table = json('twse-daily.json').tables.find((t) => t.fields && t.fields[0] === '證券代號');
  assert.deepEqual(rows.map((r) => r.code), ['0050', '00625K', '2317', '2330'], '01001T（受益證券）不是股票，要排除');
  assertColumns(rows, table, { volume: '成交股數', trades: '成交筆數', value: '成交金額', open: '開盤價', high: '最高價', low: '最低價', close: '收盤價' });
  assert.deepEqual(rows.find((r) => r.code === '2330'), {
    date: '2026-12-11', code: '2330', market: 'tse',
    volume: 39832879, trades: 321247, value: 80230835936, open: 2010, high: 2035, low: 2000, close: 2010,
  });
  // 當天沒有成交：價格是「--」，不能變成 0
  const noTrade = rows.find((r) => r.code === '00625K');
  assert.equal(noTrade.close, null);
  assert.equal(noTrade.volume, 0);
});

test('櫃買中心每日收盤行情：欄位對應正確，「----」（沒有成交）是 null', async () => {
  const calls = serve({ 'afterTrading/otc': raw('tpex-daily.json') });
  const rows = await src.tpexDaily('2026-12-11');
  assert.match(calls[0], /date=2026%2F12%2F11/);
  assert.deepEqual(rows.map((r) => r.code), ['00411A', '2073', '6488'], '020001（ETN）要排除');
  assertColumns(rows, json('tpex-daily.json').tables[0], { close: '收盤', open: '開盤', high: '最高', low: '最低', volume: '成交股數', value: '成交金額(元)', trades: '成交筆數' });
  const t = rows.find((r) => r.code === '2073');
  assert.deepEqual([t.open, t.high, t.low, t.close], [null, null, null, null]);
});

test('櫃買個股日成交資訊：成交張數換算成股，民國日期轉成西元', async () => {
  const calls = serve({ 'afterTrading/tradingStock': raw('tpex-stock-month.json') });
  const rows = await src.tpexStockMonth('6488', '2026-11');
  assert.match(calls[0], /code=6488&date=2026%2F11%2F01/);
  const table = json('tpex-stock-month.json').tables[0];
  assert.equal(table.fields[1], '成交張數');
  assert.equal(rows.length, 21);
  assert.deepEqual(rows[0], { date: '2026-11-02', code: '6488', volume: 10402000 });
  assert.deepEqual(rows.at(-1), { date: '2026-11-30', code: '6488', volume: 6750000 });
});

test('證交所三大法人：外資 = 外陸資 + 外資自營商，四個數字加總一致', async () => {
  const calls = serve({ 'fund/T86': raw('twse-inst.json') });
  const rows = await src.twseInst('2026-12-11');
  assert.match(calls[0], /T86\?date=20261211&selectType=ALLBUT0999/);
  assert.deepEqual(rows.map((r) => r.code), ['00632R', '0050', '2317', '2330'], '020030（ETN）要排除');
  const j = json('twse-inst.json');
  assertColumns(rows, j, {
    foreign_net: ['外陸資買賣超股數(不含外資自營商)', '外資自營商買賣超股數'],
    trust_net: '投信買賣超股數',
    dealer_net: '自營商買賣超股數',
    total_net: '三大法人買賣超股數',
  });
  for (const r of rows) assert.equal(r.foreign_net + r.trust_net + r.dealer_net, r.total_net, r.code);
});

test('櫃買中心三大法人：用合計欄位，四個數字加總一致', async () => {
  const calls = serve({ '3itrade_hedge_result.php': raw('tpex-inst.json') });
  const rows = await src.tpexInst('2026-12-11');
  assert.match(calls[0], /d=115\/12\/11/, '櫃買中心用民國日期');
  const table = json('tpex-inst.json').tables[0];
  // 櫃買的欄位名稱重複（每組都叫「買進股數」…），只能靠位置：
  // 外資及陸資(不含外資自營商) 2–4、外資自營商 5–7、外資及陸資合計 8–10、投信 11–13、
  // 自營商(自行買賣) 14–16、自營商(避險) 17–19、自營商合計 20–22、三大法人合計 23
  assert.equal(table.fields.length, 24, '欄位數量改變，代表格式改了');
  assert.equal(table.fields[23], '三大法人買賣超股數合計');
  assert.deepEqual(rows.map((r) => r.code), ['00411A', '6488']);
  // 6488 的自營商兩組都有買賣，可以確認取的是「自營商合計」而不是其中一組
  assert.deepEqual(rows.find((r) => r.code === '6488'), {
    date: '2026-12-11', code: '6488', foreign_net: 265907, trust_net: 0, dealer_net: -122097, total_net: 143810,
  });
  for (const r of rows) assert.equal(r.foreign_net + r.trust_net + r.dealer_net, r.total_net, r.code);
});

test('證交所融資融券：找出個股表，融資、融券各自的欄位對應正確', async () => {
  const calls = serve({ 'marginTrading/MI_MARGN': raw('twse-margin.json') });
  const rows = await src.twseMargin('2026-12-11');
  assert.match(calls[0], /MI_MARGN\?date=20261211&selectType=ALL/);
  assert.equal(rows.length, 12, '910322（存託憑證）要排除');
  // 融資、融券的欄位名稱相同（都有「買進」「賣出」），用表頭的分組補上前綴
  const table = json('twse-margin.json').tables.find((t) => t.fields[0] === '代號');
  const names = table.groups.flatMap((g) => Array(g.span).fill(g.title)).map((g, i) => (g === '融資' || g === '融券' ? g : '') + table.fields[i]);
  assertColumns(rows, table, {
    margin_buy: '融資買進', margin_sell: '融資賣出', margin_balance: '融資今日餘額',
    short_buy: '融券買進', short_sell: '融券賣出', short_balance: '融券今日餘額',
  }, { names });
  assert.deepEqual(rows.find((r) => r.code === '2330'), {
    date: '2026-12-11', code: '2330', margin_buy: 891, margin_sell: 1249, margin_balance: 27298, short_buy: 1, short_sell: 0, short_balance: 2,
  });
});

test('櫃買中心融資融券：欄位對應正確', async () => {
  const calls = serve({ 'margin_bal_result.php': raw('tpex-margin.json') });
  const rows = await src.tpexMargin('2026-12-11');
  assert.match(calls[0], /d=115\/12\/11/);
  assert.equal(rows.length, 4);
  assertColumns(rows, json('tpex-margin.json').tables[0], {
    margin_buy: '資買', margin_sell: '資賣', margin_balance: '資餘額', short_sell: '券賣', short_buy: '券買', short_balance: '券餘額',
  });
});

test('除權除息：兩種民國日期格式，只留股票和 ETF', async () => {
  let calls = serve({ 'exRight/TWT49U': raw('twse-exright.json') });
  const tse = await src.twseExright('2026-07-01', '2026-07-31');
  assert.match(calls[0], /startDate=20260701&endDate=20260731/);
  assert.equal(json('twse-exright.json').fields[3], '除權息前收盤價');
  assert.equal(json('twse-exright.json').fields[4], '除權息參考價');
  // 2887Z1（特別股的子代號）、910861（存託憑證）排除
  assert.deepEqual(tse, [
    { date: '2026-07-01', code: '1101', prev_close: 24.05, ref_price: 23.25 },
    { date: '2026-07-01', code: '2881A', prev_close: 63.6, ref_price: 60.85 },
  ]);

  calls = serve({ 'exDailyQ_result.php': raw('tpex-exright.json') });
  const otc = await src.tpexExright('2026-07-01', '2026-07-31');
  assert.match(calls[0], /d=115\/07\/01&ed=115\/07\/31/);
  assert.equal(json('tpex-exright.json').tables[0].fields[3], '除權息前收盤價');
  assert.deepEqual(otc[0], { date: '2026-07-01', code: '2230', prev_close: 25.55, ref_price: 24.94 });
  assert.equal(otc.length, 3);
});

test('月營收：big5 網頁解析、跳過合計列、可用日期是次月 11 日（12 月跨年）', async () => {
  const html = raw('mops-revenue.html');
  let calls = serve({ 't21sc03_': html });
  const rows = await src.mopsRevenue('2026-10', 'sii', 0);
  assert.match(calls[0], /\/nas\/t21\/sii\/t21sc03_115_10_0\.html$/);
  assert.deepEqual(rows.map((r) => r.code), ['1101', '1102', '1103', '2330'], '產業合計、全部合計不是公司');
  assert.deepEqual(rows.find((r) => r.code === '2330'), {
    ym: '2026-10', code: '2330', revenue: 586890319, last_month: 511857399, last_year: 367473051,
    mom: 14.65, yoy: 59.7, cum_yoy: 43.29, available: '2026-11-11',
  });
  assert.equal(rows.find((r) => r.code === '1102').mom, -19.17);

  calls = serve({ 't21sc03_': html });
  const dec = await src.mopsRevenue('2026-12', 'otc', 1);
  assert.match(calls[0], /\/otc\/t21sc03_115_12_1\.html$/);
  assert.equal(dec[0].available, '2027-01-11');

  // 還沒公布時網站回傳很短的頁面
  serve({ 't21sc03_': '<html><body>查無資料</body></html>' });
  assert.equal(await src.mopsRevenue('2026-11', 'sii', 0), null);
});

test('指數月資料：加權指數（民國日期）、櫃買指數（西元日期）', async () => {
  let calls = serve({ 'TAIEX/MI_5MINS_HIST': raw('twse-index-month.json') });
  const tse = await src.twseIndexMonth('2026-11');
  assert.match(calls[0], /date=20261101/);
  assert.equal(tse.length, 21);
  assert.deepEqual(tse[0], { date: '2026-11-02', code: 't00', open: 45034.53, high: 45156.17, low: 44399.1, close: 44920.14 });

  calls = serve({ 'indexInfo/inx': raw('tpex-index-month.json') });
  const otc = await src.tpexIndexMonth('2026-11');
  assert.match(calls[0], /date=2026%2F11%2F01/);
  assert.equal(otc.length, 21);
  assert.deepEqual(otc.at(-1), { date: '2026-11-30', code: 'o00', open: 288.16, high: 303.17, low: 288.16, close: 303.09 });

  serve({ 'TAIEX/MI_5MINS_HIST': { stat: '很抱歉，沒有符合條件的資料!' } });
  assert.equal(await src.twseIndexMonth('2027-01'), null);
});

test('非交易日：六個每日資料來源都回傳 null（同步程式靠這個判斷休市）', async () => {
  const noData = json('no-data.json');
  serve({
    MI_INDEX: noData.twseDaily, 'afterTrading/otc': noData.tpexDaily, T86: noData.twseInst,
    '3itrade_hedge_result': noData.tpexInst, MI_MARGN: noData.twseMargin, margin_bal_result: noData.tpexMargin,
  });
  for (const name of Object.keys(noData)) {
    assert.equal(await src[name]('2026-12-13'), null, name);
  }
});

test('連線處理：404 和空白回應代表沒有資料；暫時故障會重試', async () => {
  serve({ MI_5MINS_HIST: new Response('Not Found', { status: 404 }) });
  assert.equal(await src.twseIndexMonth('2026-11'), null);

  serve({ MI_5MINS_HIST: '  ' });
  assert.equal(await src.twseIndexMonth('2026-11'), null);

  // 前兩次 HTTP 503，第三次成功
  const ok = raw('twse-index-month.json');
  const calls = serve({ MI_5MINS_HIST: (n) => (n <= 2 ? new Response('', { status: 503 }) : ok) });
  assert.equal((await src.twseIndexMonth('2026-11')).length, 21);
  assert.equal(calls.length, 3);
});

test('連線處理：一直回傳網頁而不是 JSON（被暫時限制存取）→ 試 4 次後回報錯誤', async () => {
  const calls = serve({ MI_5MINS_HIST: '<html>請稍後再試</html>' });
  await assert.rejects(src.twseIndexMonth('2026-11'), /回應不是 JSON/);
  assert.equal(calls.length, 4);
});
