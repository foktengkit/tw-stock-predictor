/**
 * 市場消息：上市櫃公司重大訊息、處置股票、注意股票，以及證交所、金管會、央行的新聞稿。
 * 證交所、櫃買中心的 OpenAPI（政府資料開放授權）與金管會、央行的 RSS（lib/govpress.js），存進官方資料庫（data/official.db）：
 *   - 重大訊息：開放資料每天清晨整批更新「前一天」的公告（櫃買中心再晚一天），不是即時的
 *   - 處置、注意股票：收盤後公布。注意股票只有「當天」的清單，所以每天的清單都存下來
 *   - 金管會、央行新聞稿：RSS 附全文，檔案比較大（壓縮後 0.3、1.4 MB），每 2 小時才重新抓一次
 * 這些資料表不在資料指紋（official/fingerprint.js）裡：只有消息更新時，不會觸發公開版重新發布。
 */
const db = require('./official/db');
const { request, isStockCode, num } = require('./official/sources');
const govpress = require('./govpress');

const KEEP_DAYS = 400;  // 資料庫保留約一年多
const GOV_KEEP_DAYS = 365; // 機關新聞稿可能提到個人（裁罰案），只保留一年
const STOCK_DAYS = 90;  // 個股頁顯示近 90 天的重大訊息
const FEED_LIMIT = 300; // 市場消息最多列出最近 300 則重大訊息
const PRESS_LIMIT = 40; // 新聞稿每個來源列出最近 40 則
const GOV_EVERY_MS = Number(process.env.NEWS_GOV_EVERY_MS) || 2 * 3600e3;

const TWSE = 'https://openapi.twse.com.tw/v1';
const TPEX = 'https://www.tpex.org.tw/openapi/v1';
const SOURCES = {
  ann_tse: { host: 'twse-openapi', url: `${TWSE}/opendata/t187ap04_L`, label: '上市公司每日重大訊息' },
  ann_otc: { host: 'tpex', url: `${TPEX}/mopsfin_t187ap04_O`, label: '上櫃公司每日重大訊息' },
  disposal_tse: { host: 'twse-openapi', url: `${TWSE}/announcement/punish`, label: '集中市場公布處置股票' },
  disposal_otc: { host: 'tpex', url: `${TPEX}/tpex_disposal_information`, label: '上櫃處置有價證券資訊' },
  attention_tse: { host: 'twse-openapi', url: `${TWSE}/announcement/notice`, label: '集中市場當日公布注意股票' },
  attention_otc: { host: 'tpex', url: `${TPEX}/tpex_trading_warning_information`, label: '上櫃注意股票資訊' },
  press: { host: 'twse-openapi', url: `${TWSE}/news/newsList`, label: '證交所新聞' },
  // rss：回應是 XML 文字；everyMs：距離上次成功抓取未滿這段時間就沿用資料庫的資料
  fsc: { host: 'fsc', url: govpress.SOURCES.fsc.url, label: '金管會新聞稿', rss: true, everyMs: GOV_EVERY_MS },
  cbc: { host: 'cbc', url: govpress.SOURCES.cbc.url, label: '中央銀行新聞稿', rss: true, everyMs: GOV_EVERY_MS },
};
/** 畫面上的來源名稱 */
const PRESS_SOURCES = { twse: '證交所', fsc: govpress.SOURCES.fsc.name, cbc: govpress.SOURCES.cbc.name };

const taipeiToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// ════════════════════════════════════════════════════════════════
// 解析：官方原始資料 → 統一格式
// ════════════════════════════════════════════════════════════════
const str = (v) => (v == null ? '' : String(v));
const list = (raw) => (Array.isArray(raw) ? raw : []);
/** 欄位名稱去掉前後空白：上市重大訊息的「主旨 」後面多一個空白 */
const trimKeys = (row) => Object.fromEntries(Object.entries(row && typeof row === 'object' ? row : {}).map(([k, v]) => [k.trim(), v]));
const halfWidth = (s) => str(s).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

/** 民國日期 1151222、115/12/22 → 2026-12-22 */
function rocDate(s) {
  const t = halfWidth(s).trim();
  const m = t.match(/^(\d{2,3})(\d{2})(\d{2})$/) || t.match(/^(\d{2,3})[/.-](\d{1,2})[/.-](\d{1,2})$/);
  if (!m) return null;
  const mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${Number(m[1]) + 1911}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** 發言時間 62014 → 06:20:14（官方省略開頭的 0） */
function hms(s) {
  const t = str(s).trim();
  if (!/^\d{1,6}$/.test(t)) return null;
  const p = t.padStart(6, '0');
  if (Number(p.slice(0, 2)) > 23 || Number(p.slice(2, 4)) > 59 || Number(p.slice(4)) > 59) return null;
  return `${p.slice(0, 2)}:${p.slice(2, 4)}:${p.slice(4)}`;
}

/** 主旨：官方每隔幾十個字就斷一次行。中文直接接起來，英文字或數字中間補一個空白 */
function oneLine(s) {
  return str(s).split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
    .reduce((out, p) => (/[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(p) ? `${out} ${p}` : out + p), '')
    .replace(/[ \t]{2,}/g, ' ');
}

/** 說明：保留原本的換行與縮排（常有對齊的表格），只統一換行符號、去掉行尾空白 */
function multiLine(s) {
  return str(s).replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const CN_DIGIT = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
/** 二 → 2、十 → 10、二十 → 20、三十五 → 35；阿拉伯數字照用 */
function cnNum(s) {
  if (/^\d+$/.test(s)) return Number(s);
  let n = 0, cur = 0;
  for (const ch of s) {
    if (ch === '十') { n += (cur || 1) * 10; cur = 0; } else if (CN_DIGIT[ch]) cur = CN_DIGIT[ch]; else return null;
  }
  return n + cur;
}

/**
 * 處置措施摘要（從官方說明文字擷取，規定改了也不用改程式）：
 * 「約每 2 分鐘撮合一次」與預收款券的門檻
 */
function measureOf(text) {
  const t = halfWidth(text).replace(/\s+/g, '');
  const out = [];
  const m = t.match(/約每([0-9一二三四五六七八九十]+)分鐘撮合一次/);
  if (m && cnNum(m[1])) out.push(`約每 ${cnNum(m[1])} 分鐘撮合一次`);
  const q = t.match(/單筆達([0-9一二三四五六七八九十]+)交易單位.{0,6}累積達([0-9一二三四五六七八九十]+)交易單位/);
  if (q && cnNum(q[1]) && cnNum(q[2])) out.push(`單筆 ${cnNum(q[1])} 張、累積 ${cnNum(q[2])} 張以上須預收款券`);
  else if (/收取全部之買進價金或賣出證券/.test(t)) out.push('須預收款券');
  return out.join('，') || null;
}

/** 處置期間「115/12/21～115/12/28」（上市）、「1151223~1151230」（上櫃） */
function periodOf(s) {
  const p = str(s).split(/[～~〜]/).map(rocDate);
  return p.length === 2 && p[0] && p[1] ? p : [null, null];
}

/** 重大訊息：上市（t187ap04_L）、上櫃（mopsfin_t187ap04_O）欄位名稱不同 */
function parseAnnouncements(raw, market) {
  return list(raw).map(trimKeys).map((r) => ({
    date: rocDate(r['發言日期']),
    time: hms(r['發言時間']),
    code: str(r['公司代號'] ?? r.SecuritiesCompanyCode).trim(),
    market,
    name: str(r['公司名稱'] ?? r.CompanyName).trim(),
    subject: oneLine(r['主旨']),
    rule: str(r['符合條款']).trim() || null,
    factDate: rocDate(r['事實發生日']),
    detail: multiLine(r['說明']) || null,
  })).filter((r) => r.date && r.time && /^[0-9A-Z]{4,6}$/.test(r.code) && r.subject);
}

/** 處置股票：只留股票（官方清單也有權證、可轉債） */
function parseDisposal(raw, market) {
  return list(raw).map(trimKeys).map((r) => {
    const [start, end] = periodOf(r.DispositionPeriod);
    return {
      code: str(r.Code ?? r.SecuritiesCompanyCode).trim(),
      market,
      name: str(r.Name ?? r.CompanyName).trim(),
      announced: rocDate(r.Date),
      start, end,
      reason: oneLine(r.ReasonsOfDisposition ?? r.DispositionReasons) || null,
      level: str(r.DispositionMeasures).trim() || null, // 只有上市有：第一次處置、第二次處置
      measure: measureOf(r.Detail ?? r.DisposalCondition),
    };
  }).filter((r) => isStockCode(r.code) && r.start && r.end);
}

/** 注意股票：當天沒有時，證交所回傳一筆代號空白的資料 */
function parseAttention(raw, market) {
  return list(raw).map(trimKeys).map((r) => ({
    date: rocDate(r.Date),
    code: str(r.Code ?? r.SecuritiesCompanyCode).trim(),
    market,
    name: str(r.Name ?? r.CompanyName).trim(),
    reason: oneLine(r.TradingInfoForAttention ?? r.TradingInformation) || null,
    close: num(r.ClosingPrice ?? r.ClosePrice),
  })).filter((r) => r.date && isStockCode(r.code));
}

/** 證交所新聞稿：連結只接受證交所網站（畫面上會直接變成超連結） */
function parsePress(raw) {
  return list(raw).map((r) => ({ date: rocDate(r && r.Date), title: oneLine(r && r.Title), url: str(r && r.Url).trim() }))
    .filter((r) => r.date && r.title && /^https:\/\/www\.twse\.com\.tw\/[^\s"'<>]*$/.test(r.url));
}

// ════════════════════════════════════════════════════════════════
// 寫入資料庫
// ════════════════════════════════════════════════════════════════
const PARSE = {
  ann_tse: (raw) => parseAnnouncements(raw, 'tse'),
  ann_otc: (raw) => parseAnnouncements(raw, 'otc'),
  disposal_tse: (raw) => parseDisposal(raw, 'tse'),
  disposal_otc: (raw) => parseDisposal(raw, 'otc'),
  attention_tse: (raw) => parseAttention(raw, 'tse'),
  attention_otc: (raw) => parseAttention(raw, 'otc'),
  press: parsePress,
  fsc: (xml) => govpress.parse(xml, 'fsc'),
  cbc: (xml) => govpress.parse(xml, 'cbc'),
};

const STORE = {
  ann: (rows) => db.upsert('announce', ['date', 'time', 'code', 'market', 'name', 'subject', 'rule', 'fact_date', 'detail'],
    rows.map((r) => [r.date, r.time, r.code, r.market, r.name, r.subject, r.rule, r.factDate, r.detail])),
  disposal: (rows) => db.upsert('disposal', ['code', 'market', 'name', 'announced', 'start_date', 'end_date', 'reason', 'level', 'measure'],
    rows.map((r) => [r.code, r.market, r.name, r.announced, r.start, r.end, r.reason, r.level, r.measure])),
  attention: (rows) => db.upsert('attention', ['date', 'code', 'market', 'name', 'reason', 'close'],
    rows.map((r) => [r.date, r.code, r.market, r.name, r.reason, r.close])),
  // 依官方列表「由舊到新」寫入：同一天的多則新聞，之後可以用 rowid 排回官方的順序
  press: (rows) => db.upsert('press', ['date', 'title', 'url'], rows.slice().reverse().map((r) => [r.date, r.title, r.url])),
  gov: (rows) => db.upsert('gov_press', ['id', 'source', 'date', 'time', 'title', 'url', 'text', 'omitted'],
    rows.slice().reverse().map((r) => [r.id, r.source, r.date, r.time, r.title, r.url, r.text, r.omitted.join(',') || null])),
};
const storeOf = (source) => (SOURCES[source] && SOURCES[source].rss ? 'gov' : source.replace(/_(tse|otc)$/, ''));

/** 解析一個來源的原始回應（不寫入資料庫；來源健康檢查也用這個） */
function parse(source, raw) {
  if (!PARSE[source]) throw new Error(`未知的消息來源：${source}`);
  return PARSE[source](raw);
}

/** 把一個來源的原始回應寫進資料庫，回傳寫入幾筆 */
function ingest(source, raw) {
  return STORE[storeOf(source)](parse(source, raw));
}

function logSource(source, status, rows, error = null) {
  db.open().prepare('INSERT OR REPLACE INTO news_log (source, status, rows, at, error) VALUES (?, ?, ?, ?, ?)')
    .run(source, status, rows, new Date().toISOString(), error);
}

function prune(today = taipeiToday()) {
  const cut = addDays(today, -KEEP_DAYS);
  const d = db.open();
  d.prepare('DELETE FROM announce WHERE date < ?').run(cut);
  d.prepare('DELETE FROM attention WHERE date < ?').run(cut);
  d.prepare('DELETE FROM disposal WHERE end_date < ?').run(cut);
  d.prepare('DELETE FROM press WHERE date < ?').run(cut);
  d.prepare('DELETE FROM gov_press WHERE date < ?').run(addDays(today, -GOV_KEEP_DAYS));
}

/** 這個來源上次成功抓取的時間還在 everyMs 之內 → 這次不抓 */
function fresh(source, s, now = Date.now()) {
  if (!s.everyMs) return false;
  const r = db.get("SELECT at FROM news_log WHERE source = ? AND status = 'ok'", source);
  return !!(r && now - Date.parse(r.at) < s.everyMs);
}

/**
 * 重新抓取所有消息來源。單一來源失敗不影響其他來源（沿用資料庫裡上次的資料），
 * 回傳 { ok: { 來源: 筆數 }, failed: { 來源: 錯誤訊息 }, skipped: [還不用重抓的來源] }。force：忽略 everyMs
 */
let running = null;
function refresh({ retries = 2, force = false } = {}) {
  if (running) return running;
  running = (async () => {
    const report = { ok: {}, failed: {}, skipped: [] };
    await Promise.all(Object.entries(SOURCES).map(async ([source, s]) => {
      if (!force && fresh(source, s)) { report.skipped.push(source); return; }
      try {
        const raw = await request(s.host, s.url, { retries, text: !!s.rss });
        if (s.rss) { if (typeof raw !== 'string') throw new Error('沒有收到 RSS（網址可能改了）'); }
        else if (raw != null && !Array.isArray(raw)) throw new Error('回應格式不是清單');
        const n = ingest(source, raw || []);
        logSource(source, 'ok', n);
        report.ok[source] = n;
      } catch (e) {
        logSource(source, 'error', 0, e.message);
        report.failed[source] = e.message;
      }
    }));
    prune();
    return report;
  })().finally(() => { running = null; });
  return running;
}

// ════════════════════════════════════════════════════════════════
// 查詢
// ════════════════════════════════════════════════════════════════
/** 依主旨關鍵字分類（只是方便篩選的提示；排越前面越優先） */
const TAGS = [
  ['法說會', /法人說明會|法說會|投資人說明會|法人座談會/],
  ['股利', /股利|配息|除息|除權|配股|股息|盈餘分配/],
  ['澄清', /澄清|媒體報導|報載|報導/],
  ['注意交易', /注意交易資訊/],
  ['庫藏股', /庫藏股|買回本公司股份|買回公司股份/],
  ['財務', /財務報告|財務報表|自結|營收|損益|獲利|虧損|減損/],
  ['募資', /增資|公司債|金融債|私募|募集|發行新股/],
  ['併購', /合併|收購|股份轉換|股份交換|分割/],
  ['背書貸與', /背書保證|資金貸與/],
  ['股東會', /股東(臨時)?會|股東常會/],
  ['人事', /董事長|總經理|執行長|發言人|經理人|主管(?!機關)|資安長|資訊安全長|永續長|獨立董事|代表人|董事.{0,8}(辭|異動|解任|改選|補選)|成員異動|委員.{0,4}異動/],
  ['資產', /取得或處分|使用權資產|購置|出售|地上權|訂購.{0,10}設備|(取得|處分).{0,60}(股權|股份|特別股|有價證券|不動產|土地|廠房|廠務|設備|資產|理財產品)/],
  ['研發', /新藥|臨床|藥證|專利|研發/],
  ['合約', /合約|契約|得標|承攬/],
  ['訴訟', /訴訟|法院|判決|仲裁|存證信函|投保中心/],
  ['董事會', /董事會/],
];
const tagOf = (subject) => (TAGS.find(([, re]) => re.test(subject)) || [null])[0];
const TAG_NAMES = TAGS.map(([t]) => t);

/** 名稱以股票清單為準（和畫面上其他地方一致），清單沒有才用公告上的簡稱 */
const withName = (nameOf) => (r) => ({ ...r, name: (nameOf && nameOf(r.code)) || r.name });

function since() {
  return (db.get('SELECT MIN(date) d FROM announce') || {}).d || null;
}

function updatedAt() {
  return (db.get("SELECT MAX(at) at FROM news_log WHERE status = 'ok'") || {}).at || null;
}

/**
 * 處置中或即將開始的處置股票，每檔一筆。處置期間還沒結束又再次被處置時（期間常會重疊），
 * periods 列出每一段期間；原因、措施取最新的那次
 */
function currentDisposal(today, code = null) {
  const rows = db.all(`SELECT code, market, name, announced, start_date AS start, end_date AS end, reason, level, measure
    FROM disposal WHERE end_date >= ? ${code ? 'AND code = ?' : ''} ORDER BY start_date, announced`, ...(code ? [today, code] : [today]));
  const by = new Map();
  for (const r of rows) {
    const e = by.get(r.code);
    if (!e) { by.set(r.code, { ...r, periods: [[r.start, r.end]] }); continue; }
    e.periods.push([r.start, r.end]);
    Object.assign(e, { name: r.name, announced: r.announced, reason: r.reason, level: r.level, measure: r.measure, end: r.end > e.end ? r.end : e.end });
  }
  return [...by.values()].sort((a, b) => str(b.announced).localeCompare(str(a.announced)) || a.code.localeCompare(b.code));
}

/** 上市、上櫃各自最近一次公布的注意股票 */
function latestAttention() {
  const out = {};
  for (const market of ['tse', 'otc']) {
    const d = (db.get('SELECT MAX(date) d FROM attention WHERE market = ?', market) || {}).d;
    out[market] = { date: d || null, items: d ? db.all('SELECT code, name, reason, close FROM attention WHERE market = ? AND date = ? ORDER BY code', market, d) : [] };
  }
  return out;
}

/**
 * 新聞稿：證交所、金管會、央行各取最近 limit 則，依日期由新到舊排在一起（不含內文；內文用 pressItem 另外取）。
 * 同一天：央行有發布時間的排前面，其餘維持各來源官方列表的順序。hasText：有沒有可以展開的內文
 */
function pressFeed(limit = PRESS_LIMIT) {
  const twse = db.all('SELECT date, title, url FROM press ORDER BY date DESC, rowid DESC LIMIT ?', limit)
    .map((r) => ({ source: 'twse', id: null, date: r.date, time: null, title: r.title, url: r.url, hasText: false }));
  const gov = Object.keys(govpress.SOURCES).flatMap((source) => db.all(`SELECT id, source, date, time, title, url, COALESCE(text, '') != '' AS hasText
    FROM gov_press WHERE source = ? ORDER BY date DESC, rowid DESC LIMIT ?`, source, limit).map((r) => ({ ...r, hasText: !!r.hasText })));
  return [...twse, ...gov].map((r, i) => [r, i])
    .sort(([a, i], [b, j]) => b.date.localeCompare(a.date) || (b.time || '').localeCompare(a.time || '') || i - j)
    .map(([r]) => r);
}

/** 一則金管會、央行新聞稿的全文；找不到 → null */
function pressItem(id) {
  if (!govpress.ID_RE.test(String(id))) return null;
  const r = db.get('SELECT id, source, date, time, title, url, text, omitted FROM gov_press WHERE id = ?', String(id));
  if (!r) return null;
  const s = govpress.SOURCES[r.source] || {};
  return { ...r, text: r.text || '', omitted: r.omitted ? r.omitted.split(',') : [], name: s.name, agency: s.agency };
}

/** 市場消息（市場總覽用）：最近的重大訊息（不含說明全文）、處置／注意股票、新聞稿（證交所、金管會、央行） */
function feed({ nameOf, today = taipeiToday(), limit = FEED_LIMIT } = {}) {
  const name = withName(nameOf);
  const announcements = db.all('SELECT date, time, code, market, name, subject, rule FROM announce ORDER BY date DESC, time DESC, code LIMIT ?', limit)
    .map((r) => ({ ...name(r), tag: tagOf(r.subject) }));
  const attention = latestAttention();
  for (const m of Object.values(attention)) m.items = m.items.map(name);
  return {
    updatedAt: updatedAt(),
    since: since(),
    today,
    tags: TAG_NAMES,
    announcements,
    disposal: currentDisposal(today).map(name),
    attention,
    press: pressFeed(),
    pressSources: PRESS_SOURCES,
    sources: db.all('SELECT source, status, rows, at, error FROM news_log ORDER BY source'),
  };
}

/** 個股的重大訊息（近 90 天，含說明全文）、處置與近期注意紀錄 */
function forCode(code, { today = taipeiToday(), days = STOCK_DAYS } = {}) {
  const items = db.all(`SELECT date, time, subject, rule, fact_date AS factDate, detail FROM announce
    WHERE code = ? AND date >= ? ORDER BY date DESC, time DESC`, code, addDays(today, -days)).map((r) => ({ ...r, tag: tagOf(r.subject) }));
  return {
    code,
    since: since(),
    today,
    days,
    items,
    disposal: currentDisposal(today, code),
    attention: db.all('SELECT date, reason, close FROM attention WHERE code = ? AND date >= ? ORDER BY date DESC', code, addDays(today, -30)),
  };
}

/** 有消息的代號（公開版逐檔輸出用） */
function codesWithNews({ today = taipeiToday(), days = STOCK_DAYS } = {}) {
  const rows = db.all(`SELECT code FROM announce WHERE date >= ?
    UNION SELECT code FROM disposal WHERE end_date >= ?
    UNION SELECT code FROM attention WHERE date >= ?`, addDays(today, -days), today, addDays(today, -30));
  return rows.map((r) => r.code);
}

module.exports = {
  SOURCES, PRESS_SOURCES, refresh, parse, ingest, prune, feed, forCode, codesWithNews, tagOf, pressFeed, pressItem,
  // 解析函式（測試用）
  rocDate, hms, oneLine, multiLine, measureOf, periodOf, cnNum, parseAnnouncements, parseDisposal, parseAttention, parsePress,
};
