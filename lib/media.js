/**
 * 媒體新聞標題（只有私人版使用）
 *
 * 來源是 Yahoo股市與 Google 新聞的 RSS，兩者的條款都只允許個人、非商業用途：
 *   Yahoo股市 RSS：「個人和非營利組織被允許在私人、非商業用途內免費使用」，須註明資料來源是「Yahoo股市」
 *   Google 新聞 RSS：只供在個人的 RSS 閱讀器裡顯示（personal, non-commercial use）
 * 私人版跑在自己的電腦上，等於個人的 RSS 閱讀器；公開版是公開網站，不放，只給外部連結。
 *
 * 新聞的著作權屬於各媒體，跟是否即時無關，所以只取標題、媒體名稱、時間與原文連結，不取內文；
 * 只放在記憶體裡 30 分鐘，不寫進資料庫。
 */
const UA = 'Mozilla/5.0 (compatible; tw-stock-observatory/1.0; personal RSS reader)';
const TTL_MS = Number(process.env.MEDIA_TTL_MS) || 30 * 60e3; // 每 30 分鐘才重新抓一次（測試可以調短）
const RETRY_TTL_MS = Math.min(TTL_MS, 5 * 60e3); // 有來源失敗時，5 分鐘後再試
const GAP_MS = Number(process.env.MEDIA_GAP_MS) || 1000; // 同一個網站的請求至少間隔 1 秒
const TIMEOUT_MS = 15000;
const MAX_ENTRIES = 300;
const DAY = 864e5;

const FEEDS = {
  yahoo: { name: 'Yahoo股市' },
  google: { name: 'Google 新聞' },
};

/** 原文連結只接受這兩個網站的 https 網址（RSS 內容不可信，避免 javascript: 之類的連結） */
const LINK_HOSTS = [/(^|\.)yahoo\.com$/, /^news\.google\.com$/];

/**
 * Google 新聞的搜尋結果只留新聞媒體（看 <source url> 的網域）：
 * 小型股的結果大多是報價頁、財報資料頁、論壇、券商、求職網站，不是「新聞媒體的報導」。
 * NEWS_HOSTS 只比對完整主機名稱（同一個網域底下也有資料頁，例如 MoneyDJ 的券商子網域、聚財網的 stock.）；
 * NEWS_DOMAINS 包含所有子網域。
 */
const NEWS_HOSTS = new Set([
  'tw.stock.yahoo.com', 'tw.news.yahoo.com', 'tw.finance.yahoo.com', 'hk.finance.yahoo.com',
  'news.cnyes.com', 'm.cnyes.com', 'moneydj.com', 'm.moneydj.com', 'news.wearn.com', 'today.line.me',
  'news.pchome.com.tw', 'ec.ltn.com.tw', 'stock.ltn.com.tw', 'news.ltn.com.tw', 'n.yam.com',
]);
const NEWS_DOMAINS = [
  'cna.com.tw', 'udn.com', 'chinatimes.com', 'ctee.com.tw', 'money-link.com.tw', 'setn.com', 'ettoday.net',
  'ebc.net.tw', 'tvbs.com.tw', 'ttv.com.tw', 'cts.com.tw', 'ftvnews.com.tw', 'pts.org.tw', 'ustv.com.tw', 'mnews.tw',
  'mirrormedia.mg', 'storm.mg', 'upmedia.mg', 'thenewslens.com', 'newtalk.tw', 'nownews.com', 'ftnn.com.tw',
  'businesstoday.com.tw', 'businessweekly.com.tw', 'wealth.com.tw', 'moneyweekly.com.tw', 'cw.com.tw', 'gvm.com.tw',
  'cmmedia.com.tw', 'technews.tw', 'bnext.com.tw', 'digitimes.com.tw', 'inside.com.tw', 'nextapple.com', 'ctwant.com',
  'cnews.com.tw', 'rti.org.tw', 'bcc.com.tw', 'peoplenews.tw', 'taisounds.com', 'juksy.com', 'uanalyze.com.tw',
  'gbimonthly.com', 'genetinfo.com', 'geneonline.news',
];
function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}
function isNewsSite(url) {
  const host = hostOf(url);
  return !!host && (NEWS_HOSTS.has(host) || NEWS_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`)));
}

/**
 * 不顯示：與官方重大訊息重複的公告轉貼、論壇貼文與討論牆、報價頁、券商明細、沒有標題的頁面、
 * 權證推薦（「陽明統一65購02」：統一證發行的權證，跟統一企業無關）
 */
const JUNK = /【公告】|本公司公告|公告本公司|代(重要)?子公司|之子公司|金控代|股市爆料同學會|^討論牆|個股概覽|單一券商|^新聞內容-|\s-\s(價格|報價|股價)(\s|$)|\d{2}[購售]\d{2}/;
/** 「日成-KY 12/15參加統一證舉辦之法說會」：別家公司參加這家券商辦的法說會，Yahoo 也歸在統一底下 */
const CONFERENCE = /參加.{1,12}(舉辦|主辦)/;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- RSS 解析（格式很單純，不需要 XML 套件） ----------
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
  });
}

/** 元素內容 → 純文字：CDATA 原樣保留，其餘解開實體；去掉標籤、合併空白 */
function textOf(raw) {
  let out = '';
  let last = 0;
  for (const m of raw.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)) {
    out += decodeEntities(raw.slice(last, m.index)) + m[1];
    last = m.index + m[0].length;
  }
  out += decodeEntities(raw.slice(last));
  return out.replace(/<\/?[a-z][^>]*>/gi, '').replace(/\s+/g, ' ').trim();
}

/** RSS 2.0 → [{ title, link, time (ISO), source, sourceUrl }]；source 是 Google 新聞的 <source>（原始媒體） */
function parseRss(xml) {
  const items = [];
  for (const m of String(xml).matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = m[1];
    const pick = (tag) => {
      const x = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
      return x ? textOf(x[1]) : '';
    };
    const src = block.match(/<source\b[^>]*\burl="([^"]*)"/i);
    const t = Date.parse(pick('pubDate'));
    items.push({
      title: pick('title'),
      link: pick('link'),
      time: Number.isFinite(t) ? new Date(t).toISOString() : null,
      source: pick('source'),
      sourceUrl: src ? decodeEntities(src[1]) : '',
    });
  }
  return items;
}

function safeUrl(link) {
  try {
    const u = new URL(link);
    return u.protocol === 'https:' && LINK_HOSTS.some((re) => re.test(u.hostname)) ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * 搜尋與比對用的名稱：「矽力*-KY」→「矽力」（* 在 Google 是萬用字元、-KY 是排除 KY）、
 * 「漢康-KY創」「華德動能-創」→ 去掉創新板的「創」；「群創」本來就叫這個名字，不動
 */
const baseName = (name) => String(name || '')
  .replace(/[*＊]/g, '')
  .replace(/[-－]創$/, '')
  .replace(/(KY)創$/i, '$1')
  .replace(/[-－]KY$/i, '')
  .replace(/^F-/, '')
  .trim();

/**
 * Google 新聞的標題結尾是「 - 媒體名稱」，拆成標題與媒體；
 * 再去掉網站附加的分類（「- 頭條新聞 - 新聞」「- 日報」）與轉載標示（LINE TODAY 的「| 原始媒體」）
 */
const SECTION_TAIL = /(\s*-\s*(頭條新聞|新聞|台股|日報|產業|證券|上市櫃|財經|財經要聞|投資理財|理財|基金|國際|焦點|要聞|股市|金融|科技|產經|工商時報))+\s*$/;
const REPOST_TAIL = /\s*[|｜]\s*[^|｜]{1,16}$/;
function splitTitle(title, source, { repost = false } = {}) {
  let t = title;
  let s = source;
  if (s && t.endsWith(` - ${s}`)) t = t.slice(0, -(s.length + 3));
  else if (!s && t.lastIndexOf(' - ') > 0) {
    const i = t.lastIndexOf(' - ');
    s = t.slice(i + 3).trim();
    t = t.slice(0, i);
  }
  t = t.replace(SECTION_TAIL, '');
  if (repost) t = t.replace(REPOST_TAIL, ''); // 只有轉載站才去掉（一般標題也會用「｜」分段）
  t = t.trim();
  return { title: t || title, source: s };
}

/**
 * RSS 項目 → 顯示用的項目；不合格的回傳 null。
 * Yahoo 的標題原樣顯示（Yahoo RSS 條款：不得修改），來源標示「Yahoo股市」
 * @param mention 個股的名稱或代號（mentionsOf）；strict：標題一定要提到（Google 的搜尋結果較雜）
 */
function toItem(raw, via, { mention = null, strict = false } = {}) {
  const url = safeUrl(raw.link);
  if (!url || !raw.time || !raw.title) return null;
  if (via === 'google' && !isNewsSite(raw.sourceUrl)) return null;
  const { title, source } = via === 'google'
    ? splitTitle(raw.title, raw.source, { repost: /(^|\.)today\.line\.me$/.test(hostOf(raw.sourceUrl)) })
    : { title: raw.title, source: FEEDS.yahoo.name };
  if (JUNK.test(title)) return null;
  if (mention) {
    if (strict && !mention.some((w) => title.includes(w))) return null;
    if (CONFERENCE.test(title) && !mention.some((w) => title.startsWith(w))) return null;
  }
  return { title, url, time: raw.time, source: source || FEEDS[via].name, via };
}

const normTitle = (t) => t.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();

/**
 * 合併多個來源：去掉太舊的、同一則（標題相同或一個是另一個的開頭）只留先出現的，
 * 依時間新到舊排列。lists 的順序就是優先順序（Yahoo 的直接連結優先於 Google 的轉址）
 */
function merge(lists, { limit, maxAgeDays, now = Date.now() }) {
  const seen = [];
  const kept = [];
  for (const it of lists.flat()) {
    const t = Date.parse(it.time);
    if (!(now - t <= maxAgeDays * DAY)) continue;
    const n = normTitle(it.title);
    if (n.length < 4) continue;
    if (seen.some((s) => s === n || (Math.min(s.length, n.length) >= 12 && (s.startsWith(n) || n.startsWith(s))))) continue;
    seen.push(n);
    kept.push(it);
  }
  return kept.sort((a, b) => Date.parse(b.time) - Date.parse(a.time)).slice(0, limit);
}

// ---------- 下載 ----------
const hosts = {};
/** 同一個網站排隊、間隔 GAP_MS（連續切換好幾檔股票時不會一次打一堆請求） */
function polite(host, fn) {
  const l = (hosts[host] ||= { chain: Promise.resolve(), last: 0 });
  const p = l.chain.then(async () => {
    const wait = l.last + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    try { return await fn(); } finally { l.last = Date.now(); }
  });
  l.chain = p.catch(() => {});
  return p;
}

async function fetchFeed(url) {
  return polite(new URL(url).hostname, async () => {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.8' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const xml = await r.text();
    if (!/<rss\b|<channel\b/i.test(xml)) throw new Error('回應不是 RSS');
    return parseRss(xml);
  });
}

const yahooUrl = (code) => (code ? `https://tw.stock.yahoo.com/rss?s=${encodeURIComponent(code)}` : 'https://tw.stock.yahoo.com/rss?category=tw-market');
const googleUrl = (q) => `https://news.google.com/rss/search?${new URLSearchParams({ q, hl: 'zh-TW', gl: 'TW', ceid: 'TW:zh-Hant' })}`;

/** 個股：代號加名稱、近 30 天、排除論壇（CMoney 的股市爆料同學會佔掉大部分結果） */
function stockQuery(code, name) {
  return [code, baseName(name), 'when:30d', '-site:cmoney.tw'].filter(Boolean).join(' ');
}
const MARKET_QUERY = '台股 when:2d -site:cmoney.tw';

// ---------- 快取 ----------
const cache = new Map(); // key → { at, ttl, data }
const inflight = new Map();

async function cached(key, build) {
  const c = cache.get(key);
  if (c && Date.now() - c.at < c.ttl) return c.data;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    try {
      const data = await build(c && c.data);
      cache.delete(key); // 重新放到最後面：超過上限時刪最久沒更新的
      cache.set(key, { at: Date.now(), ttl: data.sources.every((s) => s.ok) ? TTL_MS : RETRY_TTL_MS, data });
      while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
      return data;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}

/**
 * 同時抓 Yahoo 與 Google；有一邊失敗時沿用上次那一邊的結果，兩邊都失敗且沒有舊資料才丟錯
 * @param feeds [[key, url, toItemOptions]]
 */
async function collect({ code, feeds, prev, limit, maxAgeDays }) {
  const settled = await Promise.allSettled(feeds.map(([, url]) => fetchFeed(url)));
  const sources = feeds.map(([key], i) => ({
    key,
    name: FEEDS[key].name,
    ok: settled[i].status === 'fulfilled',
    ...(settled[i].status === 'rejected' && { error: settled[i].reason.message }),
  }));
  if (!sources.some((s) => s.ok) && !prev) {
    throw Object.assign(new Error(`新聞來源暫時無法連線（${sources.map((s) => `${s.name}：${s.error}`).join('、')}）`), { status: 502 });
  }
  const lists = feeds.map(([key, , opts], i) => (settled[i].status === 'fulfilled'
    ? settled[i].value.map((raw) => toItem(raw, key, opts)).filter(Boolean)
    : (prev ? prev.items.filter((it) => it.via === key) : [])));
  return {
    code,
    updatedAt: new Date().toISOString(),
    refreshMinutes: TTL_MS / 60e3,
    items: merge(lists, { limit, maxAgeDays }),
    sources,
  };
}

/**
 * 搜尋結果的標題要提到哪些字：股票看名稱（4 位數代號常撞到其他數字，例如「1216松山高中」），
 * ETF 的報導多半只寫代號（00878），名稱太短或沒有名稱時也用代號
 */
function mentionsOf(code, name) {
  const base = baseName(name);
  if (base.length < 2) return [code];
  return code.startsWith('00') ? [code, base] : [base];
}

/** 個股的相關新聞（近 90 天、最多 40 則） */
function forStock({ code, name }) {
  const mention = mentionsOf(code, name);
  return cached(`s:${code}`, (prev) => collect({
    code,
    prev,
    limit: 40,
    maxAgeDays: 90,
    feeds: [
      ['yahoo', yahooUrl(code), { mention }], // Yahoo 依代號歸類，標題不一定提到名稱
      ['google', googleUrl(stockQuery(code, name)), { mention, strict: true }], // 搜尋結果較雜：標題要提到名稱
    ],
  }));
}

/** 台股盤勢新聞（近 3 天、最多 60 則） */
function market() {
  return cached('market', (prev) => collect({
    code: null,
    prev,
    limit: 60,
    maxAgeDays: 3,
    feeds: [
      ['yahoo', yahooUrl(null)],
      ['google', googleUrl(MARKET_QUERY)],
    ],
  }));
}

function clear() {
  cache.clear();
  inflight.clear();
}

module.exports = { forStock, market, clear, parseRss, toItem, merge, baseName, mentionsOf, splitTitle, safeUrl, isNewsSite, stockQuery, FEEDS };
