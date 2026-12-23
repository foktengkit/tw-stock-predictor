/**
 * 市場消息（lib/news.js、lib/govpress.js）：不連網路，用實際下載的官方回應測試
 * （test/fixtures/news，2026-12-23 下載，只保留部分資料列；金管會、央行 RSS 裡的 base64 圖片縮短成 AAAA）。
 * 重點是官方格式的怪地方：上市「主旨 」欄位名稱後面多一個空白、主旨每隔幾十個字就斷行、發言時間省略開頭的 0、
 * 處置清單混有權證與可轉債、沒有注意股票時證交所回傳一筆代號空白的資料、
 * 金管會 RSS 的連結在 CDATA 裡還寫成 &amp;、證期局每天一則多半只有「無」的每日新聞。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.OFFICIAL_DB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'news-')), 'official.db');
process.env.OFFICIAL_GAP_MS = '1'; // 不限速
process.env.OFFICIAL_RETRY_MS = '1'; // 重試不等待
const news = require('../lib/news');
const govpress = require('../lib/govpress');
const db = require('../lib/official/db');

/** JSON 回應解析成物件；RSS（.xml）維持原始文字 */
const fx = (name) => {
  const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'news', name), 'utf8');
  return name.endsWith('.xml') ? text : JSON.parse(text);
};
const FIX = {
  ann_tse: 't187ap04_L.json',
  ann_otc: 'mopsfin_t187ap04_O.json',
  disposal_tse: 'announcement_punish.json',
  disposal_otc: 'tpex_disposal_information.json',
  attention_tse: 'announcement_notice_empty.json',
  attention_otc: 'tpex_trading_warning_information.json',
  press: 'newsList.json',
  fsc: 'fsc_rss.xml',
  cbc: 'cbc_rss.xml',
};
const noSpace = (s) => String(s).replace(/\s/g, '');

test('解析工具：民國日期、省略開頭 0 的時間、國字數字、處置期間', () => {
  assert.equal(news.rocDate('1151222'), '2026-12-22');
  assert.equal(news.rocDate('115/12/21'), '2026-12-21');
  assert.equal(news.rocDate('９９０１０５'), '2010-01-05'); // 全形數字
  for (const bad of ['', null, '1151322', '115/2', 'abc']) assert.equal(news.rocDate(bad), null, String(bad));
  assert.equal(news.hms('62014'), '06:20:14');
  assert.equal(news.hms('213330'), '21:33:30');
  for (const bad of ['', '256000', '12:00', null]) assert.equal(news.hms(bad), null, String(bad));
  assert.deepEqual(['二', '十', '十五', '二十', '三十五', '5'].map(news.cnNum), [2, 10, 15, 20, 35, 5]);
  assert.deepEqual(news.periodOf('115/12/21～115/12/28'), ['2026-12-21', '2026-12-28']);
  assert.deepEqual(news.periodOf('1151223~1151230'), ['2026-12-23', '2026-12-30']);
  assert.deepEqual(news.periodOf('115/12/21'), [null, null]);
  // 斷行：中文直接接起來，英數字之間補空白
  assert.equal(news.oneLine('公告本公司名稱由「甲」更名為 \r\n「乙」'), '公告本公司名稱由「甲」更名為「乙」');
  assert.equal(news.oneLine('FBD Biologics\r\nLimited 公告'), 'FBD Biologics Limited 公告');
  // 說明：保留換行與縮排，只去掉行尾空白與 \r
  assert.equal(news.multiLine('1.事實發生日：115/12/22 \r\n    (1)續行\r\n\r\n\r\n\r\n2.其他'), '1.事實發生日：115/12/22\n    (1)續行\n\n2.其他');
});

test('重大訊息：上市「主旨 」欄位名稱多一個空白、上櫃欄位名稱不同；日期取發言日期（不是出表日期）', () => {
  const rawTse = fx(FIX.ann_tse);
  const tse = news.parseAnnouncements(rawTse, 'tse');
  assert.equal(tse.length, rawTse.length);
  const a = tse.find((r) => r.code === '2327');
  assert.deepEqual({ ...a, detail: undefined }, {
    date: '2026-12-22', time: '06:20:14', code: '2327', market: 'tse', name: '國巨*',
    subject: '本公司網路資安事件說明', rule: '第26款', factDate: '2026-12-20', detail: undefined,
  });
  assert.match(a.detail, /^1\.事實發生日:115\/12\/20\n2\.發生緣由/);
  assert.doesNotMatch(a.detail, /\r/);
  // 斷行的主旨接回一行，而且內容一個字都沒少
  for (const [i, r] of tse.entries()) {
    assert.doesNotMatch(r.subject, /[\r\n]/);
    assert.equal(noSpace(r.subject), noSpace(rawTse[i]['主旨 ']));
  }
  assert.match(tse.find((r) => r.time === '21:33:30').subject, /Limited公告，HCB303三特異性融合蛋白新藥獲/);

  const rawOtc = fx(FIX.ann_otc);
  const otc = news.parseAnnouncements(rawOtc, 'otc');
  assert.deepEqual(otc.map((r) => [r.code, r.name, r.date, r.time, r.market]), [
    ['3489', '長耀地產', '2026-12-21', '07:00:02', 'otc'],
    ['3629', '地心引力', '2026-12-21', '21:12:52', 'otc'],
  ]);
  assert.equal(rawOtc[0].Date, '1151222'); // 出表日期晚一天，不能拿來當發言日期
  assert.equal(otc[0].subject, '公告本公司名稱由「森寶開發股份有限公司」更名為「長耀地產投資股份有限公司」，公告期間：115年11月4日至116年2月3日');
});

test('處置股票：只留股票（排除權證、可轉債、存託憑證），擷取處置期間與撮合方式', () => {
  const tse = news.parseDisposal(fx(FIX.disposal_tse), 'tse');
  assert.deepEqual(tse.map((r) => r.code), ['1795', '6614']); // 059664 權證、911868 存託憑證
  const r = tse[0];
  assert.deepEqual([r.announced, r.start, r.end, r.reason, r.level], ['2026-12-17', '2026-12-18', '2026-12-24', '連續三次', '第一次處置']);
  assert.equal(r.measure, '約每 2 分鐘撮合一次，單筆 10 張、累積 30 張以上須預收款券');

  const otc = news.parseDisposal(fx(FIX.disposal_otc), 'otc');
  assert.deepEqual(otc.map((x) => [x.code, x.start, x.end]), [ // 41981 可轉債、711809 權證
    ['4198', '2026-12-23', '2026-12-30'], ['6241', '2026-12-23', '2026-12-30'], ['6241', '2026-12-18', '2026-12-24'],
  ]);
  assert.equal(otc[0].measure, '約每 2 分鐘撮合一次，單筆 10 張、累積 30 張以上須預收款券');
  assert.equal(otc[1].measure, '約每 2 分鐘撮合一次，須預收款券'); // 第二次處置：所有委託都要預收
  assert.equal(otc[0].level, null); // 上櫃沒有「第幾次處置」欄位

  // 處置措施的國字數字（上市寫「約每二分鐘」、以前的規定是「約每五分鐘、二十分鐘」）
  assert.equal(news.measureOf('以人工管制之撮合終端機執行撮合作業（約每二十分鐘撮合一次）。'), '約每 20 分鐘撮合一次');
  assert.equal(news.measureOf(''), null);
});

test('注意股票：沒有注意股票時證交所回傳一筆代號空白的資料；上櫃排除權證', () => {
  assert.deepEqual(news.parseAttention(fx(FIX.attention_tse), 'tse'), []);
  const otc = news.parseAttention(fx(FIX.attention_otc), 'otc');
  assert.deepEqual(otc.map((r) => [r.date, r.code, r.close]), [['2026-12-22', '3259', 10.05], ['2026-12-22', '3529', 4025]]);
  assert.match(otc[0].reason, /^最近六個營業日\(含當日\)累積之最後成交價漲幅達46\.59%/);
  // 證交所有資料時的格式（欄位名稱同上面的空白資料；日期可能是 1151222 或 115/12/22）
  const tse = news.parseAttention([
    { Number: '1', Code: '2330', Name: '台積電', NumberOfAnnouncement: '1', TradingInfoForAttention: '最近六個營業日累積之最後成交價漲幅達 32.1%', Date: '115/12/22', ClosingPrice: '1,450.00', PE: '28.5' },
  ], 'tse');
  assert.deepEqual(tse.map((r) => [r.date, r.code, r.close]), [['2026-12-22', '2330', 1450]]);
});

test('證交所新聞：連結只接受證交所網站', () => {
  const rows = news.parsePress([
    ...fx(FIX.press),
    { Title: '惡意連結', Url: 'javascript:alert(1)', Date: '1151222' },
    { Title: '別的網站', Url: 'https://example.com/a', Date: '1151222' },
    { Title: '缺日期', Url: 'https://www.twse.com.tw/zh/a', Date: '' },
  ]);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.date), ['2026-12-22', '2026-12-21', '2026-12-21']);
  assert.ok(rows.every((r) => r.url.startsWith('https://www.twse.com.tw/')));
});

test('金管會、央行新聞稿：解析 RSS（連結的 &amp;、日期與時間、沒有內容的每日新聞、連結不是機關網站）', () => {
  const fsc = govpress.parseFeed(fx(FIX.fsc), 'fsc');
  assert.deepEqual([fsc.total, fsc.items.length, fsc.skipped, fsc.invalid], [7, 5, 1, 1]); // 12/22 的每日新聞全是「無」；example.com 的連結
  assert.deepEqual(fsc.items.map((x) => [x.id, x.date, x.time]), [
    ['fsc-202612220002', '2026-12-22', null], ['fsc-202612220001', '2026-12-22', null], ['fsc-202612160001', '2026-12-16', null],
    ['fsc-202612040001', '2026-12-04', null], ['fsc-202512300004', '2025-12-30', null],
  ]);
  const first = fsc.items[0];
  assert.equal(first.url, 'https://www.fsc.gov.tw/ch/home.jsp?id=96&parentpath=0,2&mcustomize=news_view.jsp&dataserno=202612220002&toolsflag=Y&dtable=News');
  assert.equal(first.title, '預告修正「保險商品銷售前程序作業準則」，以鼓勵保險商品創新及強化保險業對通路別費用適足性管理');
  assert.match(first.text, /^為促進保險業推動多元化保險商品/); // 開頭的 &nbsp; 縮排去掉
  // 有實際內容的每日新聞保留（上櫃公司增資停止生效、證券商處分案）
  assert.match(fsc.items[2].text, /聯合光纖通信股份有限公司（上櫃公司，證券代號4903）/);
  assert.match(fsc.items[2].text, /處大展證券新臺幣60萬元罰鍰/);
  assert.equal(fsc.items[3].text, ''); // 外資新聞稿只有附件
  assert.deepEqual(fsc.items[4].omitted, ['表格']);
  assert.equal(fsc.items[4].text.split('\n').filter((l) => l === govpress.TABLE).length, 3);

  const cbc = govpress.parseFeed(fx(FIX.cbc), 'cbc');
  assert.deepEqual([cbc.total, cbc.items.length, cbc.skipped, cbc.invalid], [5, 5, 0, 0]);
  // 央行有發布時間（RSS 是格林威治時間，換成台北時間）
  assert.deepEqual(cbc.items.map((x) => [x.id, x.date, x.time]), [
    ['cbc-197392', '2026-12-22', '16:22'], ['cbc-197391', '2026-12-22', '16:20'], ['cbc-195309', '2026-12-10', '11:00'],
    ['cbc-192924', '2026-09-24', '16:21'], ['cbc-182576', '2025-06-05', '16:20'],
  ]);
  const [clarify, rates] = cbc.items;
  assert.deepEqual(clarify.text.split('\n').slice(0, 3), ['中央銀行新聞稿 115年12月22日發布', '<網址：https：//www.cbc.gov.tw> (115)新聞發布第207號', '媒體報導學者對央行匯率政策及政府成立主權基金相關議題之看法，與事實不符']);
  assert.deepEqual(rates.omitted, ['圖片']);
  assert.ok(rates.text.includes(govpress.IMAGE) && !rates.text.includes('base64'));
  assert.match(cbc.items[4].text, /\n1\. 外匯存底投資運用收益。\n2\. 主要貨幣對美元之匯率變動。\n3\. /); // <ol> 編號
  for (const it of [...fsc.items, ...cbc.items]) {
    assert.match(it.url, govpress.SAFE_URL);
    assert.match(it.id, govpress.ID_RE);
  }
});

test('金管會、央行新聞稿：內文照原文，除了表格、圖片以外一個字都沒少、也沒多', () => {
  // 不依賴實作的對照：去掉表格與標籤、解開實體、去掉所有空白後，兩邊要完全一樣
  const expected = (html) => {
    let h = html;
    while (/<table\b/i.test(h)) h = h.replace(/<table\b(?:(?!<table\b)[\s\S])*?<\/table>/gi, '');
    return govpress.decodeEntities(h.replace(/<[^>]*>/g, '')).replace(/\s/g, '');
  };
  let checked = 0;
  for (const source of ['fsc', 'cbc']) {
    const xml = fx(FIX[source]);
    const items = govpress.parseFeed(xml, source).items;
    for (const block of xml.match(/<item\b[\s\S]*?<\/item>/g)) {
      const id = (block.match(/dataserno=(\d+)/) || block.match(/cp-302-(\d+)-/) || [])[1];
      const it = items.find((x) => x.id === `${source}-${id}`);
      const html = (block.match(/<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>/) || [])[1];
      if (!it || !html || /<(ol|ul)\b/i.test(html)) continue; // 清單會多出編號
      const got = it.text.split('\n').filter((l) => l !== govpress.TABLE && l !== govpress.IMAGE).join('').replace(/\s/g, '');
      assert.equal(got, expected(html), it.id);
      checked++;
    }
  }
  assert.ok(checked >= 8, `只比對了 ${checked} 則`);
});

test('HTML 轉純文字：巢狀表格、沒有結尾的表格、圖片、清單、實體、空白、太長', () => {
  const t = (html) => govpress.htmlToText(html);
  assert.deepEqual(t('<p>前言</p><table><tr><td>外<table><tr><td>內</td></tr></table>尾</td></tr></table><p>結語</p>'),
    { text: `前言\n${govpress.TABLE}\n結語`, omitted: ['表格'] });
  assert.deepEqual(t('<p>前</p><table><tr><td>沒有結尾'), { text: `前\n${govpress.TABLE}`, omitted: ['表格'] });
  assert.deepEqual(t('<p>圖一</p><img src="data:image/png;base64,AAAA"><img src="a.jpg"><p>圖後</p>'), { text: `圖一\n${govpress.IMAGE}\n圖後`, omitted: ['圖片'] }); // 連續的標示只留一個
  assert.equal(t('<ol><li>甲</li><li>乙</li></ol><ul><li>丙</li></ul>').text, '1. 甲\n2. 乙\n・丙');
  assert.equal(t('<p>&nbsp;&nbsp;中央銀行新聞稿&nbsp; &nbsp; 115年&hellip;&#x2014;&#8212;&lt;b&gt;</p>').text, '中央銀行新聞稿 115年…——<b>');
  assert.equal(t('<p>　　為促進　　市場發展　</p><br><br><p>第二段</p>').text, '為促進　市場發展\n第二段');
  assert.equal(t('<script>alert(1)</script><style>p{}</style><!-- 註解 --><p onclick="x()">安全</p>').text, '安全');
  assert.deepEqual(t(''), { text: '', omitted: [] });
  const long = t(Array.from({ length: 400 }, (_, i) => `<p>${String(i).padStart(3, '0')}${'字'.repeat(97)}</p>`).join(''));
  assert.ok(long.text.length <= govpress.MAX_TEXT + govpress.TOO_LONG.length + 1, String(long.text.length));
  assert.ok(long.text.endsWith(`\n${govpress.TOO_LONG}`));
  assert.ok(long.text.split('\n').slice(0, -1).every((l) => l.length === 100), '在段落之間截斷');
});

test('證期局每日新聞：只有固定標題和「無」的不列出，有實際內容才保留', () => {
  const title = '金融監督管理委員會證券期貨局每日新聞（115年12月22日）';
  const empty = ['壹、公開發行公司等動態', '一、預計115年12月23日生效。', '二、停止公開發行案件：無。', '貳、證券投資信託基金案件',
    '一、115年12月22日生效/核准:無。', '二、自行補正案/停止申報生效案/解除申報生效案：無。'].join('\n');
  assert.equal(govpress.isEmptyDigest(title, empty), true);
  assert.equal(govpress.isEmptyDigest(title, ''), true);
  assert.equal(govpress.isEmptyDigest(title, `${empty}\n參、上市公司115年10月份董事監察人持股異動及設解質情形`), false);
  assert.equal(govpress.isEmptyDigest('同意華南商業銀行申請於日本設立東京分行', empty), false); // 不是每日新聞
  assert.throws(() => govpress.parseFeed('<html>系統維護中</html>', 'fsc'), /不是 RSS/);
  assert.throws(() => govpress.parse('<rss><channel></channel></rss>', 'cbc'), /沒有任何新聞稿/);
  assert.throws(() => govpress.parse('<rss><channel><item><title>x</title><link>https://example.com/</link></item></channel></rss>', 'cbc'), /解析不出來/);
});

test('分類：依主旨關鍵字，排越前面越優先', () => {
  assert.equal(news.tagOf('公告本公司召開法人說明會相關資訊'), '法說會');
  assert.equal(news.tagOf('公告本公司董事會決議股利分派'), '股利'); // 股利排在董事會前面
  assert.equal(news.tagOf('公告本公司會計主管異動'), '人事');
  assert.equal(news.tagOf('本公司取得主管機關核准函'), null); // 主管機關不是人事
  assert.equal(news.tagOf('代子公司公告取得Foxconn EV Netherlands Axle System B.V.股權'), '資產');
  assert.equal(news.tagOf('公告本公司名稱變更'), null);
});

test('寫入資料庫與查詢：最新的重大訊息、處置中的股票（重疊期間合併）、各市場最近一次的注意股票', () => {
  for (const [source, file] of Object.entries(FIX)) news.ingest(source, fx(file));
  const f = news.feed({ today: '2026-12-23', nameOf: (c) => (c === '2327' ? '國巨' : undefined) });

  assert.deepEqual(f.announcements.map((a) => [a.date, a.time, a.code]), [
    ['2026-12-22', '21:33:30', '7827'], ['2026-12-22', '15:36:02', '7827'], ['2026-12-22', '11:51:48', '9925'], ['2026-12-22', '06:20:14', '2327'],
    ['2026-12-21', '21:12:52', '3629'], ['2026-12-21', '07:00:02', '3489'],
  ]);
  assert.equal(f.announcements.find((a) => a.code === '2327').name, '國巨'); // 名稱以股票清單為準
  assert.equal(f.announcements.find((a) => a.code === '9925').tag, '法說會');
  assert.ok(f.announcements.every((a) => !('detail' in a)), '市場消息不含說明全文');
  assert.equal(f.since, '2026-12-21');

  assert.deepEqual(f.disposal.map((d) => [d.code, d.start, d.end]), [
    ['4198', '2026-12-23', '2026-12-30'], ['6241', '2026-12-18', '2026-12-30'], ['6614', '2026-12-21', '2026-12-30'], ['1795', '2026-12-18', '2026-12-24'],
  ]);
  const twice = f.disposal.find((d) => d.code === '6241');
  assert.deepEqual(twice.periods, [['2026-12-18', '2026-12-24'], ['2026-12-23', '2026-12-30']]);
  assert.equal(twice.measure, '約每 2 分鐘撮合一次，須預收款券'); // 取最新的那次處置
  // 處置期間結束就不再列出
  assert.deepEqual(news.feed({ today: '2026-12-25' }).disposal.map((d) => [d.code, d.periods.length]), [['4198', 1], ['6241', 1], ['6614', 1]]);

  assert.deepEqual(f.attention.tse, { date: null, items: [] });
  assert.equal(f.attention.otc.date, '2026-12-22');
  assert.deepEqual(f.attention.otc.items.map((x) => x.code), ['3259', '3529']);
  // 新聞稿：三個來源依日期排在一起；同一天央行（有發布時間）排前面，其餘維持官方列表的順序
  assert.deepEqual(f.press.map((p) => `${p.date} ${p.source}${p.time ? ` ${p.time}` : ''}`), [
    '2026-12-22 cbc 16:22', '2026-12-22 cbc 16:20', '2026-12-22 twse', '2026-12-22 fsc', '2026-12-22 fsc',
    '2026-12-21 twse', '2026-12-21 twse', '2026-12-16 fsc', '2026-12-10 cbc 11:00', '2026-12-04 fsc',
    '2026-09-24 cbc 16:21', '2025-12-30 fsc', '2025-06-05 cbc 16:20',
  ]);
  assert.equal(f.press.filter((p) => p.source === 'twse')[2].title, fx(FIX.press)[2].Title); // 同一天的新聞維持官方的順序
  assert.deepEqual(f.press.filter((p) => p.source === 'fsc').slice(0, 2).map((p) => p.id), ['fsc-202612220002', 'fsc-202612220001']);
  assert.ok(f.press.every((p) => !('text' in p)), '列表不含內文');
  assert.deepEqual(f.press.filter((p) => !p.hasText).map((p) => p.id), [null, null, null, 'fsc-202612040001']); // 證交所沒有內文、外資新聞稿只有附件
  assert.deepEqual(f.pressSources, { twse: '證交所', fsc: '金管會', cbc: '央行' });
  const item = news.pressItem('cbc-197391');
  assert.deepEqual({ ...item, text: undefined }, {
    id: 'cbc-197391', source: 'cbc', date: '2026-12-22', time: '16:20', title: '115年11月五大銀行新承做放款平均利率',
    url: 'https://www.cbc.gov.tw/tw/cp-302-197391-7c8eb-1.html', text: undefined, omitted: ['圖片'], name: '央行', agency: '中央銀行',
  });
  assert.match(item.text, /新承做放款加權平均利率為2\.223％/);
  for (const bad of ['fsc-1234', '../x', '', 'twse-1', 'fsc-202612220002 OR 1=1']) assert.equal(news.pressItem(bad), null, bad);

  // 再寫一次同樣的資料不會重複，順序也一樣
  for (const [source, file] of Object.entries(FIX)) news.ingest(source, fx(file));
  assert.equal(news.feed({ today: '2026-12-23' }).announcements.length, 6);
  assert.equal(db.get('SELECT COUNT(*) n FROM press').n, 3);
  assert.equal(db.get('SELECT COUNT(*) n FROM gov_press').n, 10);
  assert.deepEqual(news.feed({ today: '2026-12-23' }).press.map((p) => p.id), f.press.map((p) => p.id));
});

test('個股消息：近 90 天的重大訊息（含說明全文）、處置、近 30 天的注意紀錄', () => {
  const a = news.forCode('2327', { today: '2026-12-23' });
  assert.equal(a.items.length, 1);
  assert.match(a.items[0].detail, /資安/);
  assert.deepEqual([a.items[0].factDate, a.items[0].rule, a.since, a.days], ['2026-12-20', '第26款', '2026-12-21', 90]);
  assert.deepEqual(news.forCode('7827', { today: '2026-12-23' }).items.map((x) => x.time), ['21:33:30', '15:36:02']);
  assert.equal(news.forCode('2327', { today: '2027-04-01' }).items.length, 0); // 超過 90 天
  assert.equal(news.forCode('6241', { today: '2026-12-23' }).disposal[0].periods.length, 2);
  assert.deepEqual(news.forCode('3259', { today: '2026-12-23' }).attention.map((x) => x.date), ['2026-12-22']);
  assert.deepEqual(news.forCode('9999', { today: '2026-12-23' }), { code: '9999', since: '2026-12-21', today: '2026-12-23', days: 90, items: [], disposal: [], attention: [] });
  const codes = news.codesWithNews({ today: '2026-12-23' });
  for (const c of ['2327', '7827', '3489', '6241', '1795', '3259']) assert.ok(codes.includes(c), c);
  assert.ok(!codes.includes('059664'));
});

test('重新抓取：單一來源失敗不影響其他來源，沿用資料庫裡上次的資料，並記下錯誤', async () => {
  const realFetch = global.fetch;
  const calls = [];
  let cbcDown = true;
  global.fetch = async (url) => {
    calls.push(url);
    if (url.includes('tpex_disposal_information')) return new Response('error', { status: 500 });
    if (url.includes('announcement/notice')) return new Response('{"message":"系統維護中"}');
    if (url.includes('cbc.gov.tw') && cbcDown) return new Response('<html>系統維護中</html>');
    const src = Object.entries(news.SOURCES).find(([, s]) => s.url === url);
    const body = src ? fx(FIX[src[0]]) : [];
    return new Response(typeof body === 'string' ? body : JSON.stringify(body));
  };
  try {
    const r = await news.refresh({ retries: 2 });
    assert.deepEqual(Object.keys(r.failed).sort(), ['attention_tse', 'cbc', 'disposal_otc']);
    assert.match(r.failed.disposal_otc, /HTTP 500/);
    assert.match(r.failed.attention_tse, /不是清單/);
    assert.match(r.failed.cbc, /不是 RSS/);
    assert.equal(r.ok.ann_tse, 4);
    assert.equal(r.ok.fsc, 5);
    assert.equal(calls.filter((u) => u.includes('tpex_disposal_information')).length, 2); // 重試一次
    // 上櫃處置抓取失敗：沿用資料庫裡上次的資料
    assert.ok(news.feed({ today: '2026-12-23' }).disposal.some((d) => d.code === '4198'));
    const log = Object.fromEntries(news.feed().sources.map((s) => [s.source, s]));
    assert.equal(log.disposal_otc.status, 'error');
    assert.equal(log.ann_tse.status, 'ok');
    assert.ok(news.feed().updatedAt);

    // 金管會、央行的 RSS 比較大：2 小時內成功抓過就不再抓；上次失敗的下次照樣重試；force 一律重抓
    cbcDown = false;
    calls.length = 0;
    const r2 = await news.refresh({ retries: 2 });
    assert.deepEqual(r2.skipped, ['fsc']);
    assert.equal(r2.ok.cbc, 5);
    assert.ok(!calls.some((u) => u.includes('fsc.gov.tw')));
    assert.equal(calls.filter((u) => u.includes('cbc.gov.tw')).length, 1);
    const r3 = await news.refresh({ retries: 2, force: true });
    assert.deepEqual([r3.skipped, r3.ok.fsc, r3.ok.cbc], [[], 5, 5]);
  } finally {
    global.fetch = realFetch;
  }
});

test('清理：只保留約一年的資料（機關新聞稿剛好一年）', () => {
  news.ingest('cbc', fx(FIX.cbc));
  news.prune('2026-06-05'); // 2025-06-05 的央行新聞稿剛好滿一年，還留著
  assert.ok(news.pressItem('cbc-182576'));
  news.prune('2026-06-06');
  assert.equal(news.pressItem('cbc-182576'), null);
  news.prune('2028-06-01');
  for (const t of ['announce', 'disposal', 'attention', 'press', 'gov_press']) assert.equal(db.get(`SELECT COUNT(*) n FROM ${t}`).n, 0, t);
});
