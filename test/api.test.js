/**
 * 私人版 API（server.js）：啟動真正的 HTTP / WebSocket 伺服器，只把對外的資料來源換成假資料：
 * Yahoo 歷史 K 線、證交所即時報價（MIS）、新聞標題的 RSS。官方資料用暫存的 SQLite 資料庫。
 * 測試期間禁止連外部網路，確保結果不受網路狀況影響。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'api-'));
process.env.OFFICIAL_DB = path.join(tmp, 'official.db');
process.env.CALENDAR_FILE = path.join(tmp, 'holidays.json');
process.env.STOCKLIST_FILE = path.join(tmp, 'stocks.json');
process.env.MEDIA_GAP_MS = '1'; // 媒體新聞標題的 RSS 不限速

// 股票清單從快取檔載入
fs.writeFileSync(process.env.STOCKLIST_FILE, JSON.stringify([
  { code: '2317', name: '鴻海', market: 'tse', type: 'stock' },
  { code: '2330', name: '台積電', market: 'tse', type: 'stock' },
  { code: '6488', name: '環球晶', market: 'otc', type: 'stock' },
]));
const stocks = require('../lib/stocklist');
stocks.loadCache();

// ---------- 假的外部資料來源 ----------
const yahoo = require('../lib/yahoo');
const mis = require('../lib/twse');
const officialSync = require('../lib/official/sync');
const factorsService = require('../lib/factors-service');
const db = require('../lib/official/db');

const fake = { history: {}, quotes: {}, requested: [], probed: [] };
yahoo.getHistory = async (entry, tf) => {
  const h = fake.history[`${entry.code}|${tf}`];
  if (!h) throw new Error('Yahoo 連線失敗');
  return structuredClone(h);
};
mis.getQuotes = async (entries) => {
  fake.requested.push(...entries.map((e) => e && e.code));
  return Object.fromEntries(entries.filter((e) => e && fake.quotes[e.code]).map((e) => [e.code, fake.quotes[e.code]]));
};
mis.probe = async (code) => { fake.probed.push(code); return null; };
officialSync.syncTpexStock = async () => {};
factorsService.report = async () => null; // 還沒下載官方資料

const { server } = require('../server');

const realFetch = global.fetch;
let base;
global.fetch = (url, opts) => (String(url).startsWith(base) ? realFetch(url, opts) : Promise.reject(new Error(`測試不應連外部網路：${url}`)));

test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => {
  server.closeAllConnections();
  server.close();
  db.open().close(); // Windows 上要先關閉資料庫才能刪除
  fs.rmSync(tmp, { recursive: true, force: true });
});
test.beforeEach(() => {
  fake.history = {};
  fake.quotes = {};
  fake.requested = [];
  fake.probed = [];
});

async function get(p) {
  const r = await fetch(base + p);
  return { status: r.status, body: await r.json() };
}

/** 到 lastDate 為止的 n 個平日，價格用固定種子的隨機漫步（每次測試結果相同） */
function dailyCandles(n, lastDate) {
  const dates = [];
  const d = new Date(`${lastDate}T00:00:00Z`);
  while (dates.length < n) {
    if (d.getUTCDay() % 6 !== 0) dates.unshift(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  let seed = 7, price = 1000;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  return dates.map((time) => {
    const open = price;
    price = Math.round(price * (1 + (rand() - 0.5) * 0.04) * 100) / 100;
    return { time, open, high: Math.max(open, price) + 5, low: Math.min(open, price) - 5, close: price, volume: 20000, adjClose: price };
  });
}

/** 證交所即時報價；taipeiTime 是最後成交時間（台北） */
function quote(code, date, taipeiTime, fields) {
  const [hh, mm] = taipeiTime.split(':').map(Number);
  const ts = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), hh - 8, mm);
  return { code, name: code, date: date.replace(/-/g, ''), ts, ...fields };
}

test('/api/search：代號開頭的優先，其次比對名稱', async () => {
  assert.deepEqual((await get('/api/search?q=23')).body.map((s) => s.code), ['2317', '2330']);
  assert.deepEqual((await get('/api/search?q=台積')).body.map((s) => s.code), ['2330']);
  assert.deepEqual((await get('/api/search?q=')).body, []);
});

test('/api/history：盤中用證交所即時報價接上今天的 K 棒', async () => {
  fake.history['2317|D'] = { candles: dailyCandles(30, '2026-12-10'), meta: {} };
  fake.quotes['2317'] = quote('2317', '2026-12-11', '13:30', { price: 212, open: 205, high: 210, low: 204, volume: 35000 });
  const { status, body } = await get('/api/history?code=2317');
  assert.equal(status, 200);
  assert.equal(body.candles.length, 31);
  // 最高價要包含最新成交價（212 > 盤中最高 210）
  assert.deepEqual(body.candles.at(-1), { time: '2026-12-11', open: 205, high: 212, low: 204, close: 212, volume: 35000 });
});

test('/api/history：08:30–09:00 的試撮價不是成交價，不接成 K 棒', async () => {
  fake.history['2317|D'] = { candles: dailyCandles(30, '2026-12-10'), meta: {} };
  fake.quotes['2317'] = quote('2317', '2026-12-11', '08:45', { price: 212, open: 212, high: 212, low: 212, volume: 0 });
  const { body } = await get('/api/history?code=2317');
  assert.equal(body.candles.length, 30);
  assert.equal(body.candles.at(-1).time, '2026-12-10');
});

test('/api/history：Yahoo 已有今天的 K 棒時，用即時價更新，成交量取較大的、保留還原價', async () => {
  const candles = dailyCandles(30, '2026-12-11');
  Object.assign(candles.at(-1), { close: 212, adjClose: 211.5, volume: 36000 });
  fake.history['2317|D'] = { candles, meta: {} };
  fake.quotes['2317'] = quote('2317', '2026-12-11', '13:30', { price: 212, open: 205, high: 213, low: 204, volume: 35000 });
  const { body } = await get('/api/history?code=2317');
  assert.equal(body.candles.length, 30);
  assert.deepEqual(body.candles.at(-1), { time: '2026-12-11', open: 205, high: 213, low: 204, close: 212, volume: 36000, adjClose: 211.5 });
});

test('/api/history：日線成交量改用官方總量（含零股、盤後），單位換成張', async () => {
  const candles = dailyCandles(10, '2026-12-11');
  fake.history['2330|D'] = { candles, meta: {} };
  const official = candles.slice(-3).map((c, i) => [c.time, '2330', 25000000 + i * 1000400]);
  db.upsert('vol_total', ['date', 'code', 'volume'], official);
  const { body } = await get('/api/history?code=2330');
  assert.deepEqual(body.candles.slice(-3).map((c) => [c.volume, c.volSrc]), [[25000, 'official'], [26000, 'official'], [27001, 'official']]);
  assert.ok(body.candles.slice(0, -3).every((c) => c.volume === 20000 && !c.volSrc), '沒有官方資料的日子維持原樣');
});

test('/api/history：週線成交量用官方日量加總，第一個不完整的週不替換', async () => {
  // 官方資料從 2026-11-25（星期三）開始：11/23 那一週只有三天，不能拿來替換
  const days = dailyCandles(13, '2026-12-11').map((c) => c.time).filter((d) => d >= '2026-11-25');
  db.upsert('vol_total', ['date', 'code', 'volume'], days.map((d) => [d, '6488', 1000000]));
  const weeks = ['2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07'];
  assert.deepEqual(weeks, weeks.map((w) => yahoo.bucketDate(w, 'W')), '週 K 的日期是該週星期一');
  fake.history['6488|W'] = { candles: weeks.map((time) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 7 })), meta: {} };
  const { body } = await get('/api/history?code=6488&tf=W');
  assert.deepEqual(body.candles.map((c) => c.volume), [7, 7, 5000, 5000]);
});

test('錯誤處理：缺少代號 400、找不到代號 404、內部錯誤 500，都回傳 JSON 錯誤訊息', async (t) => {
  assert.deepEqual(await get('/api/history'), { status: 400, body: { error: '缺少股票代號' } });
  assert.deepEqual(await get('/api/history?code=9999'), { status: 404, body: { error: '找不到代號 9999' } });
  assert.deepEqual(fake.probed, ['9999'], '清單裡沒有的代號，會先向證交所查詢');
  assert.equal((await get('/api/history?code=abc!')).status, 404);
  assert.deepEqual(fake.probed, ['9999'], '格式不對的代號不必查詢');

  t.mock.method(console, 'error', () => {}); // 500 會印出錯誤，測試時不顯示
  assert.deepEqual(await get('/api/history?code=2330&tf=M'), { status: 500, body: { error: 'Yahoo 連線失敗' } });
});

test('/api/quotes：找不到的代號直接略過，一次最多 100 個', async () => {
  fake.quotes['2330'] = quote('2330', '2026-12-11', '13:30', { price: 2010 });
  const { body } = await get('/api/quotes?codes=2330,2317,9999');
  assert.deepEqual(fake.requested, ['2330', '2317']);
  assert.deepEqual(Object.keys(body.quotes), ['2330']);

  const many = Array.from({ length: 150 }, (_, i) => `A${String(i).padStart(3, '0')}`).join(',');
  await get(`/api/quotes?codes=${many}`);
  assert.equal(fake.probed.length, 1 + 100);
});

test('/api/predict：未來 20 個交易日的預測路徑、80% 區間與技術面摘要', async () => {
  fake.history['2317|D'] = { candles: dailyCandles(300, '2026-12-11'), meta: {} };
  const { status, body } = await get('/api/predict?code=2317');
  assert.equal(status, 200);
  assert.equal(body.lastDate, '2026-12-11');
  assert.equal(body.path.length, 20);
  for (const p of body.path) {
    assert.ok(p.time > '2026-12-11' && new Date(`${p.time}T00:00:00Z`).getUTCDay() % 6 !== 0, `${p.time} 應該是之後的平日`);
    assert.ok(p.low80 < p.value && p.value < p.high80);
  }
  assert.deepEqual(body.horizons.map((h) => h.days), [1, 5, 10, 20]);
  assert.ok(body.models.length >= 4);
  assert.ok(body.technical, '附上技術面摘要');

  fake.history['2317|D'] = { candles: dailyCandles(100, '2026-12-11'), meta: {} };
  const short = await get('/api/predict?code=2317');
  assert.equal(short.status, 422);
  assert.match(short.body.error, /歷史資料不足/);
});

test('/api/chips：從官方資料庫讀出法人、融資融券、月營收；指數沒有籌碼資料', async () => {
  db.upsert('inst', ['date', 'code', 'foreign_net', 'trust_net', 'dealer_net', 'total_net'], [['2026-12-11', '2330', -7111153, 69978, -250455, -7291630]]);
  db.upsert('margin', ['date', 'code', 'margin_buy', 'margin_sell', 'margin_balance', 'short_sell', 'short_buy', 'short_balance'], [['2026-12-11', '2330', 891, 1249, 27298, 0, 1, 2]]);
  db.upsert('revenue', ['ym', 'code', 'revenue', 'last_month', 'last_year', 'mom', 'yoy', 'cum_yoy', 'available'], [['2026-10', '2330', 586890319, 511857399, 367473051, 14.65, 59.7, 43.29, '2026-11-11']]);
  const { status, body } = await get('/api/chips?code=2330');
  assert.equal(status, 200);
  assert.deepEqual(body.inst, [{ date: '2026-12-11', foreign_net: -7111153, trust_net: 69978, dealer_net: -250455, total_net: -7291630 }]);
  assert.equal(body.margin[0].margin_balance, 27298);
  assert.deepEqual(body.revenue.map((r) => [r.ym, r.yoy, r.available]), [['2026-10', 59.7, '2026-11-11']]);
  assert.equal(body.factors, null);
  assert.ok(body.coverage);

  assert.deepEqual(await get('/api/chips?code=t00'), { status: 404, body: { error: '指數沒有個股籌碼資料' } });
});

test('/api/factors：還沒下載官方資料時，提示先執行 npm run sync', async () => {
  const { status, body } = await get('/api/factors');
  assert.equal(status, 404);
  assert.match(body.error, /npm run sync/);
});

test('其他 API 都能正常回應：大盤、熱力圖、休市日曆、官方資料同步狀態', async () => {
  fake.quotes.t00 = quote('t00', '2026-12-11', '13:30', { price: 41119.55 });
  fake.quotes['2330'] = quote('2330', '2026-12-11', '13:30', { price: 2010, changePct: -1.2, volume: 39833 });
  const market = await get('/api/market');
  assert.equal(market.body.indices.t00.price, 41119.55);
  assert.ok(market.body.status);

  const heat = await get('/api/heatmap');
  assert.deepEqual(heat.body.items.map((x) => x.code), ['2330']);
  assert.equal(heat.body.items[0].value, 2010 * 39833 * 1000);

  const cal = await get('/api/calendar');
  assert.match(cal.body.today.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Array.isArray(cal.body.upcoming));

  const st = await get('/api/official/status');
  assert.equal(st.status, 200);
  assert.ok(st.body.coverage);
});

test('/api/overview：還沒有盤後行情時提示同步；有資料後回傳漲跌家數、排行與指數走勢', async () => {
  const before = await get('/api/overview');
  assert.equal(before.status, 404);
  assert.match(before.body.error, /npm run sync/);

  const cols = ['date', 'code', 'market', 'open', 'high', 'low', 'close', 'volume', 'value', 'trades'];
  db.upsert('daily', cols, [
    ['2026-12-10', '2330', 'tse', 0, 0, 0, 2035, 0, 0, 0], ['2026-12-11', '2330', 'tse', 0, 0, 0, 2010, 0, 80e9, 0],
    ['2026-12-10', '2317', 'tse', 0, 0, 0, 200, 0, 0, 0], ['2026-12-11', '2317', 'tse', 0, 0, 0, 220, 0, 9e9, 0],
    ['2026-12-10', '6488', 'otc', 0, 0, 0, 400, 0, 0, 0], ['2026-12-11', '6488', 'otc', 0, 0, 0, 400, 0, 2e9, 0],
  ]);
  db.upsert('index_daily', ['date', 'code', 'open', 'high', 'low', 'close'], [['2026-12-10', 't00', 0, 0, 0, 41500], ['2026-12-11', 't00', 0, 0, 0, 41119.55]]);
  const { status, body } = await get('/api/overview');
  assert.equal(status, 200);
  assert.equal(body.date, '2026-12-11');
  assert.deepEqual([body.total.count, body.total.up, body.total.down, body.total.flat, body.total.limitUp], [3, 1, 1, 1, 1]);
  assert.deepEqual(body.gainers.map((x) => [x.code, x.name, x.limit]), [['2317', '鴻海', 'up'], ['6488', '環球晶', null], ['2330', '台積電', null]]);
  assert.equal(body.active[0].code, '2330');
  assert.equal(body.indices.t00.length, 2);
  assert.ok(body.status);
});

test('/api/news、/api/announcements：市場消息與個股公告（從官方資料庫讀出，不連網路）', async () => {
  const news = require('../lib/news');
  const fx = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'news', n), 'utf8'));
  const xml = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'news', n), 'utf8');
  news.ingest('ann_tse', fx('t187ap04_L.json'));
  news.ingest('disposal_otc', fx('tpex_disposal_information.json'));
  news.ingest('press', fx('newsList.json'));
  news.ingest('fsc', xml('fsc_rss.xml'));
  news.ingest('cbc', xml('cbc_rss.xml'));

  const { status, body } = await get('/api/news');
  assert.equal(status, 200);
  assert.equal(body.announcements.length, 4);
  assert.equal(body.announcements[0].code, '7827');
  assert.ok(Array.isArray(body.disposal) && body.attention.tse && body.status);
  // 新聞稿：證交所、金管會、央行排在一起，列表不含內文
  const count = (k) => body.press.filter((p) => p.source === k).length;
  assert.deepEqual([count('twse'), count('fsc'), count('cbc')], [3, 5, 5]);
  assert.ok(body.press.every((p) => !('text' in p)));
  assert.deepEqual(body.pressSources, { twse: '證交所', fsc: '金管會', cbc: '央行' });

  const a = await get('/api/announcements?code=2327');
  assert.equal(a.status, 200);
  assert.equal(a.body.code, '2327');
  assert.deepEqual(a.body.items.map((x) => x.subject), ['本公司網路資安事件說明']);
  assert.match(a.body.items[0].detail, /事實發生日/);
  // 股票清單裡沒有的代號也可以查（只查資料庫，不會連到證交所）
  assert.deepEqual((await get('/api/announcements?code=9999')).body.items, []);
  assert.deepEqual(fake.probed, []);
  for (const bad of ['', 't00', '../x']) assert.equal((await get(`/api/announcements?code=${encodeURIComponent(bad)}`)).status, 400, bad);
});

test('/api/press：金管會、央行新聞稿全文（市場消息展開時才下載）', async () => {
  const p = await get('/api/press?id=fsc-202612160001');
  assert.equal(p.status, 200);
  assert.deepEqual([p.body.id, p.body.date, p.body.name, p.body.agency, p.body.omitted], ['fsc-202612160001', '2026-12-16', '金管會', '金融監督管理委員會', []]);
  assert.match(p.body.text, /證券代號4903/);
  assert.equal((await get('/api/press?id=fsc-202612169999')).status, 404);
  for (const bad of ['', 'twse-1', '../x', 'fsc-12', 'cbc-197391x']) assert.equal((await get(`/api/press?id=${encodeURIComponent(bad)}`)).status, 400, bad);
});

test('/api/media：媒體新聞標題（Yahoo股市、Google 新聞的 RSS 換成假資料）；沒有代號或指數 → 台股盤勢', async (t) => {
  const media = require('../lib/media');
  media.clear();
  const rss = (title) => `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>Yahoo股市 - 最新新聞</title>
    <item><title><![CDATA[${title}]]></title><link>https://tw.stock.yahoo.com/news/test.html</link><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`;
  const requested = [];
  const prev = global.fetch;
  global.fetch = (url, opts) => {
    const u = String(url);
    if (u.startsWith('https://tw.stock.yahoo.com/rss') || u.startsWith('https://news.google.com/rss')) {
      requested.push(u);
      const body = u.includes('google') ? '<rss version="2.0"><channel></channel></rss>' : rss(u.includes('s=2330') ? '測試：台積電新聞' : '測試：台股盤勢');
      return Promise.resolve(new Response(body, { status: 200 }));
    }
    return prev(url, opts);
  };
  t.after(() => { global.fetch = prev; });

  const s = await get('/api/media?code=2330');
  assert.equal(s.status, 200);
  assert.equal(s.body.code, '2330');
  assert.deepEqual(s.body.items.map((i) => [i.title, i.source]), [['測試：台積電新聞', 'Yahoo股市']]);
  assert.ok(requested.some((u) => decodeURIComponent(u.replace(/\+/g, ' ')).includes('2330 台積電 when:30d'))); // 名稱來自股票清單

  assert.deepEqual((await get('/api/media')).body.items.map((i) => i.title), ['測試：台股盤勢']);
  assert.deepEqual((await get('/api/media?code=t00')).body.items.map((i) => i.title), ['測試：台股盤勢']);
  for (const bad of ['../x', 'AB', '1234567']) assert.equal((await get(`/api/media?code=${encodeURIComponent(bad)}`)).status, 400, bad);
});

test('WebSocket：訂閱後立刻收到該股票和大盤指數的報價', async () => {
  fake.quotes = {
    t00: quote('t00', '2026-12-11', '13:30', { price: 41119.55 }),
    o00: quote('o00', '2026-12-11', '13:30', { price: 303.09 }),
    2330: quote('2330', '2026-12-11', '13:30', { price: 2010 }),
    2317: quote('2317', '2026-12-11', '13:30', { price: 212 }),
  };
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  try {
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    const message = new Promise((resolve) => ws.once('message', (m) => resolve(JSON.parse(m))));
    ws.send(JSON.stringify({ type: 'subscribe', codes: [' 2330 '] }));
    const msg = await message;
    assert.equal(msg.type, 'quotes');
    assert.deepEqual(Object.keys(msg.quotes).sort(), ['2330', 'o00', 't00']);
    assert.equal(msg.quotes['2330'].price, 2010);
  } finally {
    ws.close();
  }
});
