/**
 * 金管會、中央銀行新聞稿：解析兩個機關的官方 RSS（附新聞稿全文）。
 *
 * 公開版也可以轉載的依據：
 *   - 著作權法第 9 條：新聞稿屬於「公文」，不得為著作權之標的
 *   - 兩個機關的「網站資料開放宣告」：網站資料採「政府資料開放授權條款－第 1 版」，可重製、公開傳輸，使用時應註明出處
 * 轉載方式：
 *   - 標題、內文照原文，只把 HTML 轉成純文字段落（不改寫、不摘要）
 *   - 表格、圖片不轉載（重新排版容易出錯），在原來的位置標示〔表格，請看原文〕；附件只留連結文字，不下載
 *   - 畫面上標明出處、附原文連結與授權條款的顯名聲明；不使用機關的標誌
 *   - 新聞稿可能提到個人（裁罰案，官方已遮蔽姓名），照原文顯示，資料庫只保留一年（lib/news.js）
 */
const SOURCES = {
  fsc: {
    name: '金管會',
    agency: '金融監督管理委員會',
    url: 'https://www.fsc.gov.tw/RSS/Messages?serno=201202290009&language=chinese',
    /** 原文網址裡的 dataserno（例如 202612220002）是新聞稿的編號 */
    idOf: (url) => {
      const m = url.match(/^https:\/\/www\.fsc\.gov\.tw\/[^\s"'<>]*[?&]dataserno=(\d{6,16})(?:&|$)/);
      return m ? `fsc-${m[1]}` : null;
    },
  },
  cbc: {
    name: '央行',
    agency: '中央銀行',
    url: 'https://www.cbc.gov.tw/tw/rss-302-1.xml',
    idOf: (url) => {
      const m = url.match(/^https:\/\/www\.cbc\.gov\.tw\/tw\/cp-302-(\d{3,12})-[0-9a-z]{1,12}-1\.html$/i);
      return m ? `cbc-${m[1]}` : null;
    },
  },
};
/** 畫面、API 用的代號格式（伺服器與公開版都用這個檢查 ?id=） */
const ID_RE = /^(fsc|cbc)-\d{3,16}$/;
/** 原文連結只接受這兩個機關的網站（畫面上會變成超連結） */
const SAFE_URL = /^https:\/\/www\.(fsc|cbc)\.gov\.tw\/[^\s"'<>]*$/;

const TABLE = '〔表格，請看原文〕';
const IMAGE = '〔圖片，請看原文〕';
const TOO_LONG = '〔以下內容較長，請看原文〕';
const MAX_TEXT = 20000; // 實測最長約 3,700 字；超過的大概是格式出了問題，只留前面

// ════════════════════════════════════════════════════════════════
// HTML → 純文字
// ════════════════════════════════════════════════════════════════
const ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", hellip: '…', mdash: '—', ndash: '–', minus: '−',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', middot: '·', bull: '•', times: '×', divide: '÷',
  plusmn: '±', deg: '°', permil: '‰', le: '≤', ge: '≥', yen: '¥', copy: '©', reg: '®', egrave: 'è', eacute: 'é',
  emsp: ' ', ensp: ' ', thinsp: ' ',
};
function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
  });
}

/** 由內往外取代某種標籤（表格裡還有表格時，非貪婪的比對會停在內層的結尾） */
function replaceInnermost(html, tag, fn) {
  const re = new RegExp(`<${tag}\\b[^>]*>((?:(?!<${tag}\\b)[\\s\\S])*?)</${tag}\\s*>`, 'gi');
  for (let i = 0; i < 20; i++) {
    const next = html.replace(re, fn);
    if (next === html) break;
    html = next;
  }
  return html;
}

const BLOCK = /<\/?(p|div|br|li|ul|ol|h[1-6]|tr|blockquote|section|article|header|footer|hr|dl|dt|dd|figure|figcaption|center|pre)\b[^>]*>/gi;
const MARKERS = new Set([TABLE, IMAGE]);

/**
 * 新聞稿 HTML → 純文字，一段一行。回傳 { text, omitted }：omitted 是沒有轉載的內容種類（表格、圖片）
 */
function htmlToText(html) {
  const omitted = new Set();
  const table = () => { omitted.add('表格'); return `\n${TABLE}\n`; };
  let h = String(html || '').replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  h = replaceInnermost(h, 'table', table);
  h = h.replace(/<table\b[\s\S]*$/i, table); // 沒有結尾的表格：後面都是表格內容
  h = h.replace(/<img\b[^>]*>/gi, () => { omitted.add('圖片'); return `\n${IMAGE}\n`; });
  h = replaceInnermost(h, 'ol', (m, inner) => { let n = 0; return `\n${inner.replace(/<li\b[^>]*>/gi, () => `\n${++n}. `)}\n`; });
  h = h.replace(/<li\b[^>]*>/gi, '\n・');
  h = h.replace(BLOCK, '\n').replace(/<[^>]*>/g, '');
  const lines = [];
  for (const raw of decodeEntities(h).split('\n')) {
    const line = raw.replace(/[ \t\r\f\v\u00a0\u2002\u2003\u2009\u200b]+/g, ' ').replace(/^[\s\u3000]+|[\s\u3000]+$/g, '').replace(/\u3000{2,}/g, '\u3000');
    if (!line || (MARKERS.has(line) && lines[lines.length - 1] === line)) continue;
    lines.push(line);
  }
  let text = lines.join('\n');
  if (text.length > MAX_TEXT) {
    const cut = text.lastIndexOf('\n', MAX_TEXT);
    text = `${text.slice(0, cut > 0 ? cut : MAX_TEXT)}\n${TOO_LONG}`;
  }
  return { text, omitted: [...omitted] };
}

// ════════════════════════════════════════════════════════════════
// RSS
// ════════════════════════════════════════════════════════════════
/** 元素內容：CDATA 照原樣，其餘解開實體 */
function field(block, tag) {
  const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}\\s*>`, 'i'));
  if (!m) return '';
  const c = m[1].match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return c ? c[1] : decodeEntities(m[1]);
}

/**
 * 證期局每天發一則「每日新聞」，大部分日子只有固定的標題和「無」，這種就不列出來；
 * 有實際內容（公司增資停止生效、裁罰案、董監持股異動等）才保留
 */
const DIGEST = /證券期貨局每日新聞/;
const DIGEST_BOILERPLATE = /^([壹貳參肆伍陸柒捌玖拾]、(公開發行公司等動態|證券投資信託基金案件)|[一二三四五六七八九十]+、(預計)?\d+年\d+月\d+日?生效(\/核准)?[。．]?|.*[:：]\s*無[。．]?)$/;
const isEmptyDigest = (title, text) => DIGEST.test(title) && text.split('\n').every((l) => !l || DIGEST_BOILERPLATE.test(l));

/**
 * 解析一個機關的 RSS。回傳 { items, total, skipped, invalid }：
 *   items：[{ id, source, date, time, title, url, text, omitted }]，依 RSS 的順序（新到舊）
 *   skipped：沒有內容的每日新聞；invalid：缺標題、日期或連結格式不對（格式改了的警訊）
 */
function parseFeed(xml, source) {
  const s = SOURCES[source];
  if (!s) throw new Error(`未知的新聞稿來源：${source}`);
  const str = String(xml || '');
  if (!/<rss\b|<channel\b/i.test(str)) throw new Error('回應不是 RSS');
  const blocks = [...str.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item\s*>/gi)].map((m) => m[1]);
  const items = [];
  let skipped = 0, invalid = 0;
  for (const b of blocks) {
    // 金管會的連結在 CDATA 裡還寫成 &amp;，要再解一次
    const url = decodeEntities(field(b, 'link')).trim();
    const title = decodeEntities(field(b, 'title')).replace(/\s+/g, ' ').trim();
    const pub = field(b, 'pubDate').trim();
    const t = Date.parse(pub);
    const id = s.idOf(url);
    if (!id || !title || !Number.isFinite(t) || !SAFE_URL.test(url)) { invalid++; continue; }
    const { text, omitted } = htmlToText(field(b, 'description'));
    if (isEmptyDigest(title, text)) { skipped++; continue; }
    const local = new Date(t + 8 * 3600e3).toISOString(); // 台北時間
    items.push({
      id, source, date: local.slice(0, 10),
      time: /\b00:00:00\b/.test(pub) ? null : local.slice(11, 16), // 金管會只有日期（時間都是 00:00:00）
      title, url, text, omitted,
    });
  }
  return { items, total: blocks.length, skipped, invalid };
}

/** 給 lib/news.js 用：解析不到任何一則就當成失敗（沿用資料庫裡上次的資料） */
function parse(xml, source) {
  const r = parseFeed(xml, source);
  if (!r.total) throw new Error('RSS 裡沒有任何新聞稿');
  if (!r.items.length && r.invalid) throw new Error(`${r.total} 則新聞稿都解析不出來（格式可能改了）`);
  return r.items;
}

module.exports = { SOURCES, ID_RE, SAFE_URL, TABLE, IMAGE, TOO_LONG, MAX_TEXT, parse, parseFeed, htmlToText, decodeEntities, isEmptyDigest };
