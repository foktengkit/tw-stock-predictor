/**
 * 媒體新聞標題（lib/media.js）：不連網路，用假的 RSS 測試（test/fixtures/media：格式照實際的 Yahoo股市、Google 新聞 RSS，
 * 標題是虛構的；{{3h}} 代表 3 小時前，讀檔時換成實際時間，測試結果不會因為日期過了而改變）。
 * 重點：只留新聞媒體、過濾公告轉貼與論壇、標題要提到這檔、去掉重複、擋掉不安全的連結、來源失敗時沿用上次的結果。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.MEDIA_GAP_MS = '1'; // 不限速
process.env.MEDIA_TTL_MS = '200'; // 30 分鐘的快取縮短成 200 毫秒
const media = require('../lib/media');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fixture = (name, now = Date.now()) => fs.readFileSync(path.join(__dirname, 'fixtures', 'media', name), 'utf8')
  .replace(/\{\{(\d+)h\}\}/g, (_, h) => new Date(now - Number(h) * 3600e3).toUTCString());

/** 假的 fetch：記錄網址；routes[主機] 是 RSS 字串、HTTP 狀態碼或 Error（測試中途可以改） */
function stubFetch(t, routes) {
  const calls = [];
  const real = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    const r = routes[new URL(u).hostname];
    if (r instanceof Error) throw r;
    if (typeof r === 'number') return new Response('error', { status: r });
    if (r == null) throw new Error(`沒有設定假資料：${u}`);
    return new Response(r, { status: 200, headers: { 'content-type': 'application/xml' } });
  };
  t.after(() => { global.fetch = real; });
  return calls;
}

const STOCK_2330 = [
  '鉅亨網｜測試新聞：台積電美國亞利桑那廠進度超前', // 鏡週刊的「（完整版）」是同一則
  'Yahoo股市｜測試新聞：台積電先進製程產能滿載 明年資本支出續增',
  'Yahoo股市｜測試新聞：AI 伺服器需求強勁 台積電、鴻海同步受惠', // 經濟日報的同一則只留 Yahoo 的直接連結
  'MoneyDJ理財網｜測試新聞：台積電法人說明會重點整理', // 去掉「- 頭條新聞 - 新聞」
  'Yahoo股市｜測試新聞：半導體族群走強 台股終場收紅', // Yahoo 依代號歸類，標題不必提到台積電
  'LINE TODAY｜測試新聞：外資調升台積電目標價', // 去掉轉載標示「| 測試週刊」
  '工商時報｜測試新聞：台積電｜三大重點一次看', // 一般媒體標題裡的「｜」保留
  '中央社 CNA｜測試新聞：台積電&聯發科 攜手開發新晶片',
  'Yahoo股市｜測試新聞：台積電法說會&營收展望 一次看',
];

test('RSS 解析：CDATA、實體、Google 的 <source> 與網域；不取內文', () => {
  const y = media.parseRss(fixture('yahoo-stock.xml'));
  assert.equal(y.length, 9);
  assert.equal(y[0].title, '測試新聞：台積電先進製程產能滿載 明年資本支出續增');
  assert.equal(y[0].link, 'https://tw.stock.yahoo.com/news/test-capacity-000001.html');
  assert.ok(Math.abs(Date.parse(y[0].time) - (Date.now() - 2 * 3600e3)) < 5000);
  assert.equal(y.find((i) => i.link.includes('entity')).title, '測試新聞：台積電法說會&營收展望 一次看');
  assert.equal(y.find((i) => i.link.includes('notime')).time, null);
  assert.ok(!JSON.stringify(y).includes('內文第一段'));

  const g = media.parseRss(fixture('google-search.xml'));
  assert.equal(g.length, 12);
  assert.deepEqual([g[0].title, g[0].source, g[0].sourceUrl], ['測試新聞：台積電美國亞利桑那廠進度超前 - 鉅亨網', '鉅亨網', 'https://news.cnyes.com']);
  assert.equal(media.parseRss('<html>不是 RSS</html>').length, 0);
});

test('標題整理：拆出媒體名稱、去掉網站分類；只有轉載站才去掉「| 原始媒體」', () => {
  assert.deepEqual(media.splitTitle('營收創高 - 頭條新聞 - 新聞 - MoneyDJ理財網', 'MoneyDJ理財網'), { title: '營收創高', source: 'MoneyDJ理財網' });
  assert.deepEqual(media.splitTitle('營收創高- 日報 - 工商時報', '工商時報'), { title: '營收創高', source: '工商時報' });
  assert.deepEqual(media.splitTitle('後市回歸獲利- 投資理財- 工商時報 - 中時新聞網', '中時新聞網'), { title: '後市回歸獲利', source: '中時新聞網' });
  assert.deepEqual(media.splitTitle('沒有 source 元素的標題 - 某媒體', ''), { title: '沒有 source 元素的標題', source: '某媒體' });
  assert.equal(media.splitTitle('外資調升目標價| 測試週刊 - LINE TODAY', 'LINE TODAY', { repost: true }).title, '外資調升目標價');
  assert.equal(media.splitTitle('台積電｜三大重點一次看 - 工商時報', '工商時報').title, '台積電｜三大重點一次看');
});

test('名稱與搜尋字串：去掉 *、-KY（在 Google 是萬用字元與排除）；股票比對名稱，ETF 也比對代號', () => {
  assert.equal(media.baseName('矽力*-KY'), '矽力');
  assert.equal(media.baseName('華德動能-創'), '華德動能');
  assert.equal(media.baseName('漢康-KY創'), '漢康');
  assert.equal(media.baseName('群創'), '群創'); // 名稱本身以「創」結尾
  assert.equal(media.baseName(undefined), '');
  assert.equal(media.stockQuery('6415', '矽力*-KY'), '6415 矽力 when:30d -site:cmoney.tw');
  assert.equal(media.stockQuery('9999', undefined), '9999 when:30d -site:cmoney.tw');
  assert.deepEqual(media.mentionsOf('1216', '統一'), ['統一']); // 4 位數代號常撞到別的數字
  assert.deepEqual(media.mentionsOf('00878', '國泰永續高股息'), ['00878', '國泰永續高股息']);
  assert.deepEqual(media.mentionsOf('9999', undefined), ['9999']);
});

test('過濾：只留新聞媒體、擋掉不安全的連結、公告轉貼、權證、別家公司的法說會、標題沒提到這檔', () => {
  const g = (title, sourceUrl, link = 'https://news.google.com/rss/articles/x') =>
    ({ title: `${title} - 測試媒體`, link, time: new Date().toISOString(), source: '測試媒體', sourceUrl });
  const item = (raw) => media.toItem(raw, 'google', { mention: ['統一'], strict: true });

  assert.ok(item(g('統一營收創新高', 'https://money.udn.com')));
  assert.ok(item(g('統一營收創新高', 'https://www.moneydj.com')));
  for (const site of ['https://www.wantgoo.com', 'https://5850web.moneydj.com', 'https://stock.wearn.com', 'https://www.facebook.com', 'https://hao.cnyes.com', '', 'not a url']) {
    assert.equal(item(g('統一營收創新高', site)), null, site);
  }
  assert.equal(item(g('1216松山高中籃球賽', 'https://udn.com')), null); // 標題沒提到統一
  assert.equal(item(g('陽明統一65購02 可留意', 'https://money.udn.com')), null); // 權證
  assert.equal(item(g('【公告】統一代子公司公告取得設備', 'https://udn.com')), null);
  assert.equal(item(g('統一代重要子公司公告董事會決議', 'https://udn.com')), null);
  assert.equal(item(g('日成-KY 12/15參加統一證舉辦之法說會', 'https://udn.com')), null); // 別家公司參加統一證辦的法說會
  assert.ok(item(g('統一 12/15參加凱基證舉辦之法說會', 'https://udn.com')));
  for (const link of ['javascript:alert(1)', 'http://news.google.com/x', 'https://evil.example.com/x', 'https://news.google.com.evil.example/x', '']) {
    assert.equal(item(g('統一營收創新高', 'https://udn.com', link)), null, link);
  }

  // Yahoo：標題原樣保留（條款不得修改），來源標示 Yahoo股市
  const y = media.toItem({ title: '統一 - 營收創新高', link: 'https://tw.stock.yahoo.com/news/a.html', time: new Date().toISOString() }, 'yahoo', { mention: ['統一'] });
  assert.deepEqual([y.title, y.source, y.via, y.url], ['統一 - 營收創新高', 'Yahoo股市', 'yahoo', 'https://tw.stock.yahoo.com/news/a.html']);
});

test('合併：同一則只留一次（先出現的優先）、去掉太舊的、依時間新到舊', () => {
  const now = Date.parse('2026-12-23T00:00:00Z');
  const at = (h) => new Date(now - h * 3600e3).toISOString();
  const yahoo = [
    { title: '台積電 AI 伺服器需求強勁', time: at(3), via: 'yahoo' },
    { title: '很久以前的新聞標題', time: at(24 * 100), via: 'yahoo' },
  ];
  const google = [
    { title: '台積電AI伺服器需求強勁！', time: at(2), via: 'google' }, // 只差空白與標點
    { title: '台積電美國亞利桑那廠進度超前', time: at(1), via: 'google' },
    { title: '台積電美國亞利桑那廠進度超前（完整版）', time: at(1.5), via: 'google' }, // 前一則是它的開頭
    { title: '外資調升目標價', time: at(5), via: 'google' },
  ];
  const out = media.merge([yahoo, google], { limit: 10, maxAgeDays: 90, now });
  assert.deepEqual(out.map((i) => [i.title, i.via]), [
    ['台積電美國亞利桑那廠進度超前', 'google'],
    ['台積電 AI 伺服器需求強勁', 'yahoo'],
    ['外資調升目標價', 'google'],
  ]);
  assert.equal(media.merge([yahoo, google], { limit: 2, maxAgeDays: 90, now }).length, 2);
});

test('個股：同時抓 Yahoo 與 Google，合併後只留這檔的新聞報導；快取期間不重抓', async (t) => {
  media.clear();
  const calls = stubFetch(t, { 'tw.stock.yahoo.com': fixture('yahoo-stock.xml'), 'news.google.com': fixture('google-search.xml') });
  const r = await media.forStock({ code: '2330', name: '台積電' });

  assert.equal(calls.length, 2);
  assert.equal(new URL(calls.find((u) => u.includes('yahoo'))).searchParams.get('s'), '2330');
  const g = new URL(calls.find((u) => u.includes('google')));
  assert.equal(g.pathname, '/rss/search');
  assert.deepEqual([g.searchParams.get('q'), g.searchParams.get('hl'), g.searchParams.get('ceid')], ['2330 台積電 when:30d -site:cmoney.tw', 'zh-TW', 'TW:zh-Hant']);

  assert.equal(r.code, '2330');
  assert.deepEqual(r.items.map((i) => `${i.source}｜${i.title}`), STOCK_2330);
  assert.ok(r.items.every((i) => /^https:\/\/(tw\.stock\.yahoo\.com|news\.google\.com)\//.test(i.url)));
  assert.deepEqual(r.sources.map((s) => [s.key, s.name, s.ok]), [['yahoo', 'Yahoo股市', true], ['google', 'Google 新聞', true]]);
  assert.ok(!JSON.stringify(r).includes('內文'));

  await media.forStock({ code: '2330', name: '台積電' });
  assert.equal(calls.length, 2, '快取期間不應重抓');
});

test('來源失敗：沿用上次那一邊的結果並標示；兩邊都失敗又沒有舊資料才回錯誤', async (t) => {
  media.clear();
  const routes = { 'tw.stock.yahoo.com': fixture('yahoo-stock.xml'), 'news.google.com': fixture('google-search.xml') };
  stubFetch(t, routes);
  const first = await media.forStock({ code: '2330', name: '台積電' });

  routes['news.google.com'] = 503;
  await sleep(250); // 等快取過期
  const second = await media.forStock({ code: '2330', name: '台積電' });
  assert.deepEqual(second.sources.map((s) => [s.key, s.ok, s.error]), [['yahoo', true, undefined], ['google', false, 'HTTP 503']]);
  assert.deepEqual(second.items.map((i) => i.title), first.items.map((i) => i.title)); // Google 那邊沿用上次的

  media.clear();
  routes['tw.stock.yahoo.com'] = new Error('連線逾時');
  await assert.rejects(media.forStock({ code: '2330', name: '台積電' }), (e) =>
    e.status === 502 && e.message.includes('Yahoo股市：連線逾時') && e.message.includes('Google 新聞：HTTP 503'));

  routes['tw.stock.yahoo.com'] = '<html><body>請完成驗證</body></html>'; // 被導到驗證頁之類的
  await assert.rejects(media.forStock({ code: '2317', name: '鴻海' }), /回應不是 RSS/);
});

test('台股盤勢：Yahoo 的台股盤勢分類加 Google「台股」搜尋，不要求標題提到特定股票，只留 3 天內', async (t) => {
  media.clear();
  const calls = stubFetch(t, { 'tw.stock.yahoo.com': fixture('yahoo-stock.xml'), 'news.google.com': fixture('google-search.xml') });
  const r = await media.market();
  assert.equal(new URL(calls.find((u) => u.includes('yahoo'))).searchParams.get('category'), 'tw-market');
  assert.equal(new URL(calls.find((u) => u.includes('google'))).searchParams.get('q'), '台股 when:2d -site:cmoney.tw');
  assert.equal(r.code, null);
  const titles = r.items.map((i) => i.title);
  assert.ok(titles.includes('測試新聞：半導體設備股集體走高')); // 個股模式會因為沒提到台積電而過濾
  assert.ok(titles.includes('測試公司12/30參加台積電舉辦之供應鏈論壇'));
  assert.ok(!titles.some((x) => /【公告】|即時股價行情|股市爆料同學會|購02|舊聞/.test(x)));
  assert.equal(r.items.length, 11);
});
