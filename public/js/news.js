/**
 * 市場消息與個股公告：
 *   MarketNews：市場總覽的「市場消息」卡片（重大訊息、媒體報導、處置・注意股票、官方新聞）
 *   NewsPanel：個股分析下方的「公告・新聞」分頁（這檔的重大訊息、處置／注意狀態、相關新聞）
 * 官方資料來自證交所、櫃買中心的開放資料（/api/news、/api/announcements）。
 * 官方新聞：證交所新聞稿（標題與連結）、金管會與央行新聞稿（展開時才下載全文，/api/press）。
 * 政府新聞稿不受著作權保護，兩機關網站並採政府資料開放授權條款，所以公開版也轉載；畫面上要有顯名聲明（PRESS_NOTE）。
 * 媒體新聞標題（/api/media，Yahoo股市、Google 新聞的 RSS）只有私人版有：RSS 條款只允許個人、非商業使用，
 * 公開版不轉載，只提供外部連結。
 */
import { api, esc, fmtPrice, MARKET_LABEL, STATIC } from './util.js';
import { avatar, icon } from './ui.js';

const WEEK = '日一二三四五六';
const STALE_MS = 5 * 60e3;
const PAGE = { ann: 20, press: 12, media: 20 };
const MEDIA = !STATIC;
const MEDIA_PAGE = 8; // 個股側欄先顯示幾則新聞標題
const MEDIA_NOTE = '新聞標題來自 Yahoo股市、Google 新聞的 RSS，條款只允許個人、非商業使用，所以只在私人版顯示；每 30 分鐘更新，點標題開啟原文，本站不轉載內文';
const LINKS_NOTE = '新聞媒體的報導有著作權，本站不轉載，只提供外部連結。';

const md = (iso) => (iso ? `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}` : '');
const weekday = (iso) => WEEK[new Date(`${iso}T00:00:00Z`).getUTCDay()];
const ymdSlash = (iso) => (iso ? iso.replace(/-/g, '/') : '');
const hm = (t) => (t ? t.slice(0, 5) : '');
const taipeiToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** ISO 時間 → 台北時間「12/23 06:15」 */
const stamp = (iso) => {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const d = new Date(t + 8 * 3600e3);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};
const keyOf = (a) => `${a.date}|${a.time}|${a.subject}`;
const isIndex = (code) => code === 't00' || code === 'o00';
const SOURCE_NOTE = '重大訊息來自證交所、櫃買中心的開放資料（同公開資訊觀測站），每天清晨更新前一個交易日的公告（上櫃再晚一天），不是即時的';

/**
 * 以瀏覽器的「今天」重新篩選處置期間（公開版的資料可能是前一天建置的）。
 * now：今天在處置期間內；否則是即將開始
 */
function activeDisposal(list, today = taipeiToday()) {
  return (list || [])
    .map((d) => ({ ...d, periods: (d.periods || [[d.start, d.end]]).filter(([, end]) => end >= today) }))
    .filter((d) => d.periods.length)
    .map((d) => ({ ...d, now: d.periods.some(([s, e]) => s <= today && today <= e) }));
}
const periodText = (d) => d.periods.map(([s, e]) => `${md(s)} – ${md(e)}`).join('、');

/** 公告說明全文（保留官方的換行與對齊） */
function detailHtml(it, openCode = null) {
  const meta = [it.rule && `符合條款 ${esc(it.rule)}`, it.factDate && `事實發生日 ${ymdSlash(it.factDate)}`].filter(Boolean).join(' · ');
  return `${it.detail ? `<div class="ann-text">${esc(it.detail)}</div>` : '<div class="muted">這則公告沒有說明內容</div>'}
    <div class="ann-meta"><span>${meta}</span>${openCode ? `<button class="link-btn" data-open="${esc(openCode)}">開啟 ${esc(openCode)} 個股分析 ›</button>` : ''}</div>`;
}

/** 外部新聞連結：只給連結，不轉載內容 */
function newsLinks(code, name, market) {
  if (isIndex(code)) {
    return [
      ['Yahoo 股市・台股盤勢', 'tw.stock.yahoo.com', 'https://tw.stock.yahoo.com/tw-market'],
      ['Google 新聞・台股', 'news.google.com', `https://news.google.com/search?${new URLSearchParams({ q: '台股 大盤', hl: 'zh-TW', gl: 'TW', ceid: 'TW:zh-Hant' })}`],
    ];
  }
  return [
    ['Yahoo 股市新聞', 'tw.stock.yahoo.com', `https://tw.stock.yahoo.com/quote/${encodeURIComponent(code)}.${market === 'otc' ? 'TWO' : 'TW'}/news`],
    ['Google 新聞', 'news.google.com', `https://news.google.com/search?${new URLSearchParams({ q: `${code} ${name || ''}`.trim(), hl: 'zh-TW', gl: 'TW', ceid: 'TW:zh-Hant' })}`],
  ];
}
const extLink = ([label, host, url]) =>
  `<a class="ext" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${icon('news')}<span><b>${esc(label)}</b><small>${esc(host)}</small></span>${icon('external')}</a>`;

// ---------- 官方新聞：證交所、金管會、央行新聞稿 ----------
const PRESS_NAME = { twse: '證交所', fsc: '金管會', cbc: '央行' };
const AGENCY = { fsc: '金融監督管理委員會', cbc: '中央銀行' };
const LICENSE_URL = 'https://data.gov.tw/license';
const OMIT_LINE = /^〔(表格|圖片|以下內容較長)[，,]請看原文〕$/;

/**
 * 政府資料開放授權條款的「顯名聲明」（提供機關、年份、資料名稱＋固定的釋出說明與條款網址），
 * 加上不受著作權保護的依據、轉載範圍，以及「不是官方網站」。
 * 只列出這份清單裡真的有新聞稿的機關（例如某個機關這次抓不到、清單裡沒有它，就不寫它）
 */
function pressNote(items) {
  const years = {};
  for (const n of items) if (AGENCY[n.source]) (years[n.source] ||= new Set()).add(n.date.slice(0, 4));
  const credits = Object.keys(AGENCY).filter((s) => years[s]).map((s) => {
    const y = [...years[s]].sort();
    return `${AGENCY[s]} ${y.length > 1 ? `${y[0]}–${y[y.length - 1]}` : y[0]} 年新聞稿`;
  });
  const parts = [];
  if (credits.length) {
    parts.push(`${credits.join('、')}：此開放資料依政府資料開放授權條款 (Open Government Data License) 進行公眾釋出，`
      + `使用者於遵守本條款各項規定之前提下，得利用之。政府資料開放授權條款：<a href="${LICENSE_URL}" target="_blank" rel="noopener noreferrer">${LICENSE_URL}</a>。`
      + '新聞稿依著作權法第 9 條不受著作權保護；本站照原文轉載內文，不含表格、圖片與附件，並非官方網站');
  }
  if (items.some((n) => n.source === 'twse')) parts.push('證交所新聞稿只提供標題與連結');
  return parts.join('。') || '目前還沒有官方新聞';
}

/** 新聞稿列表：金管會、央行有內文 → 可以展開；證交所與沒有內文的（只有附件）→ 直接連到原文 */
function pressRows(items) {
  return `<div class="gp-list">${items.map((n) => {
    const head = `<time class="num">${md(n.date)}</time><span class="gp-src ${esc(n.source)}">${esc(PRESS_NAME[n.source] || n.source)}</span><span class="gp-title">${esc(n.title)}</span>`;
    if (!n.hasText || !n.id) return `<a class="gp-row" href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">${head}${icon('external')}</a>`;
    return `<details class="gp" data-press-id="${esc(n.id)}">
      <summary class="gp-row">${head}<span class="gp-caret" aria-hidden="true"></span></summary>
      <div class="gp-body"><div class="muted">載入內文中…</div></div>
    </details>`;
  }).join('')}</div>`;
}

/** 新聞稿內文：一行一段；〔表格，請看原文〕這類標示用淡色 */
function pressBody(p) {
  const lines = String(p.text || '').split('\n').filter(Boolean);
  const text = lines.length
    ? `<div class="gp-text">${lines.map((l) => `<p${OMIT_LINE.test(l) ? ' class="gp-omit"' : ''}>${esc(l)}</p>`).join('')}</div>`
    : '<div class="muted">這則新聞稿沒有文字內容（可能只有附件），請看原文</div>';
  return `${text}
    <div class="ann-meta"><span>轉載自${esc(p.agency || AGENCY[p.source] || '')}新聞稿 · ${ymdSlash(p.date)}${p.time ? ` ${esc(p.time)}` : ''} 發布</span>
      <a class="link-btn" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">看原文 ›</a></div>`;
}

const pressCache = new Map();
function pressText(id) {
  if (!pressCache.has(id)) pressCache.set(id, api(`/api/press?id=${encodeURIComponent(id)}`).catch((e) => { pressCache.delete(id); throw e; }));
  return pressCache.get(id);
}

/** 展開新聞稿時才下載內文 */
async function fillPress(det) {
  const box = det.querySelector('.gp-body');
  if (!box || box.dataset.loaded) return;
  box.dataset.loaded = '1';
  try {
    box.innerHTML = pressBody(await pressText(det.dataset.pressId));
  } catch (e) {
    delete box.dataset.loaded;
    box.innerHTML = `<div class="muted">內文載入失敗：${esc(e.message)}</div>`;
  }
}

// ---------- 媒體新聞標題（私人版） ----------
const tpe = (iso) => new Date(Date.parse(iso) + 8 * 3600e3).toISOString(); // 台北時間「2026-12-22T14:05…」
/** 1 小時內「12 分鐘前」、24 小時內「3 小時前」、更早「12/20」 */
function ago(iso, now = Date.now()) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const min = Math.floor((now - t) / 60e3);
  if (min < 1) return '剛剛';
  if (min < 60) return `${min} 分鐘前`;
  if (min < 1440) return `${Math.floor(min / 60)} 小時前`;
  return md(tpe(iso).slice(0, 10));
}
const mediaLink = (n, inner) => `<a href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;

/** 個股側欄：標題、媒體・時間 */
function mediaCompact(items) {
  return `<ul class="media-list">${items.map((n) => `<li>${mediaLink(n, `<span class="m-title">${esc(n.title)}</span>
    <span class="m-meta"><b>${esc(n.source)}</b><time>${ago(n.time)}</time></span>`)}</li>`).join('')}</ul>`;
}

/** 市場消息卡片、大盤分頁：依日期分組，每列「時間 標題 媒體」；只畫前 limit 則，日期旁的則數算全部 */
function mediaRows(items, limit) {
  const perDay = new Map();
  for (const n of items) { const d = tpe(n.time).slice(0, 10); perDay.set(d, (perDay.get(d) || 0) + 1); }
  const rows = [];
  let day = null;
  for (const n of items.slice(0, limit)) {
    const t = tpe(n.time);
    if (t.slice(0, 10) !== day) {
      day = t.slice(0, 10);
      rows.push(`<div class="ann-day">${md(day)}（${weekday(day)}）<small>${perDay.get(day)} 則</small></div>`);
    }
    rows.push(mediaLink(n, `<time class="num">${t.slice(11, 16)}</time><span class="m-title">${esc(n.title)}</span><span class="m-src">${esc(n.source)}</span>${icon('external')}`));
  }
  return `<div class="media-rows">${rows.join('')}</div>`;
}

/** 有來源這次沒抓到（伺服器會沿用上次的結果，5 分鐘後重試） */
function mediaWarn(d) {
  const bad = (d.sources || []).filter((s) => !s.ok);
  return bad.length ? `<div class="m-warn">${icon('info')}${bad.map((s) => esc(s.name)).join('、')}暫時連不上，稍後會自動重試</div>` : '';
}

/** 5 分鐘內同一檔只問一次伺服器（伺服器每 30 分鐘才向 Yahoo、Google 重新抓） */
const mediaCache = new Map();
function mediaNews(code) {
  const key = code || 'market';
  const c = mediaCache.get(key);
  if (c && Date.now() - c.at < STALE_MS) return c.p;
  const p = api(code ? `/api/media?code=${encodeURIComponent(code)}` : '/api/media').catch((e) => { mediaCache.delete(key); throw e; });
  mediaCache.set(key, { at: Date.now(), p });
  return p;
}

/** 個股消息：5 分鐘內同一檔只下載一次（市場消息展開說明、個股分頁共用） */
const stockCache = new Map();
function stockNews(code) {
  const c = stockCache.get(code);
  if (c && Date.now() - c.at < STALE_MS) return c.p;
  const p = api(`/api/announcements?code=${encodeURIComponent(code)}`).catch((e) => { stockCache.delete(code); throw e; });
  stockCache.set(code, { at: Date.now(), p });
  return p;
}

// ════════════════════════════════════════════════════════════════
// 市場總覽的「市場消息」卡片
// ════════════════════════════════════════════════════════════════
export class MarketNews {
  constructor({ onSelect } = {}) {
    this.onSelect = onSelect;
    this.el = null;
    this.data = null;
    this.error = null;
    this.loadedAt = 0;
    this.loading = false;
    this.tab = 'ann';
    this.tag = '';
    this.psrc = ''; // 官方新聞的來源篩選
    this.shown = { ...PAGE };
    this.media = null;
    this.mediaError = null;
    this.mediaAt = 0;
    this.mediaLoading = false;
  }

  /** 資料超過 5 分鐘才重新下載 */
  async load() {
    this.loadMedia();
    if (this.loading || (this.data && Date.now() - this.loadedAt < STALE_MS)) return;
    this.loading = true;
    try {
      this.data = await api('/api/news');
      this.error = null;
      this.loadedAt = Date.now();
      stockCache.clear();
    } catch (e) {
      this.error = e.message;
    } finally {
      this.loading = false;
    }
    this.render();
  }

  /** 媒體新聞標題（只有私人版）：跟官方資料分開下載，外部網站比較慢也不會擋住其他分頁 */
  async loadMedia() {
    if (!MEDIA || this.mediaLoading || (this.media && Date.now() - this.mediaAt < STALE_MS)) return;
    this.mediaLoading = true;
    try {
      this.media = await mediaNews(null);
      this.mediaError = null;
      this.mediaAt = Date.now();
    } catch (e) {
      this.mediaError = e.message;
    } finally {
      this.mediaLoading = false;
    }
    // 正在看「媒體報導」才整張重畫（重畫會收合其他分頁已展開的公告），否則只更新分頁上的則數
    if (this.tab === 'media') { this.render(); return; }
    const cnt = this.el && this.el.isConnected && this.el.querySelector('[data-ntab="media"] .cnt');
    if (cnt) cnt.textContent = this.media ? this.media.items.length : '';
  }

  /** 卡片外框（市場總覽每次重畫時放進版面，再呼叫 attach） */
  html() {
    return `<article class="ov-card news" aria-label="市場消息">${this.inner()}</article>`;
  }

  attach(el) {
    this.el = el;
    if (!el) return;
    el.addEventListener('click', (e) => this.onClick(e));
    // 展開公告、新聞稿時才下載全文（toggle 事件不會冒泡，要用捕獲階段）
    el.addEventListener('toggle', (e) => {
      if (!e.target.open) return;
      if (e.target.matches('details.ann')) this.fillDetail(e.target);
      else if (e.target.matches('details.gp')) fillPress(e.target);
    }, true);
  }

  /** 重畫（例如按「顯示更多」）時，已經展開的公告、新聞稿維持展開（內文都有快取，不會重新下載） */
  render() {
    if (!this.el || !this.el.isConnected) return;
    const open = new Set([...this.el.querySelectorAll('details[open]')].map((d) => d.dataset.key || d.dataset.pressId));
    this.el.innerHTML = this.inner();
    if (!open.size) return;
    for (const d of this.el.querySelectorAll('details.ann, details.gp')) if (open.has(d.dataset.key || d.dataset.pressId)) d.open = true;
  }

  onClick(e) {
    const t = e.target.closest('[data-ntab], [data-tag], [data-psrc], [data-more], [data-open]');
    if (!t) return;
    if (t.dataset.open) { this.onSelect && this.onSelect(t.dataset.open); return; }
    if (t.dataset.ntab) this.tab = t.dataset.ntab;
    else if (t.dataset.tag != null) { this.tag = t.dataset.tag; this.shown.ann = PAGE.ann; }
    else if (t.dataset.psrc != null) { this.psrc = t.dataset.psrc; this.shown.press = PAGE.press; }
    else if (t.dataset.more) this.shown[t.dataset.more] += 30;
    this.render();
  }

  async fillDetail(det) {
    const box = det.querySelector('.ann-detail');
    if (box.dataset.loaded) return;
    box.dataset.loaded = '1';
    const code = det.dataset.annCode;
    try {
      const j = await stockNews(code);
      const it = j.items.find((x) => keyOf(x) === det.dataset.key);
      box.innerHTML = it ? detailHtml(it, code) : `<div class="muted">找不到這則公告的說明</div>
        <div class="ann-meta"><span></span><button class="link-btn" data-open="${esc(code)}">開啟 ${esc(code)} 個股分析 ›</button></div>`;
    } catch (e) {
      delete box.dataset.loaded;
      box.innerHTML = `<div class="muted">說明載入失敗：${esc(e.message)}</div>`;
    }
  }

  inner() {
    const d = this.data;
    if (!d) {
      return `<header class="ov-h"><h3>${icon('megaphone')}市場消息</h3></header>
        <div class="news-empty">${this.error ? `${icon('alert')}市場消息載入失敗：${esc(this.error)}` : '<div class="spinner"></div>載入市場消息中…'}</div>`;
    }
    const dsp = activeDisposal(d.disposal);
    const att = d.attention || { tse: { items: [] }, otc: { items: [] } };
    const tabs = [
      ['ann', '重大訊息', d.announcements.length],
      ...(MEDIA ? [['media', '媒體報導', this.media ? this.media.items.length : '']] : []),
      ['warn', '處置・注意股', dsp.length + att.tse.items.length + att.otc.items.length],
      ['press', '官方新聞', d.press.length],
    ];
    const onMedia = MEDIA && this.tab === 'media';
    const body = this.tab === 'warn' ? this.warnTab(dsp, att) : this.tab === 'press' ? this.pressTab() : onMedia ? this.mediaTab() : this.annTab();
    const updated = d.updatedAt ? `更新於 ${stamp(d.updatedAt)}` : '';
    const note = onMedia
      ? `${MEDIA_NOTE}。${this.media && this.media.updatedAt ? `更新於 ${stamp(this.media.updatedAt)}` : ''}`
      : this.tab === 'press' ? `${pressNote(d.press)}。${updated}`
        : `${SOURCE_NOTE}；分類依主旨關鍵字自動判斷，僅供參考。${updated}`;
    return `<header class="ov-h news-h">
        <h3>${icon('megaphone')}市場消息</h3>
        <div class="seg news-tabs" role="tablist" aria-label="市場消息分類">${tabs.map(([k, label, n]) =>
          `<button role="tab" data-ntab="${k}" class="${this.tab === k ? 'active' : ''}" aria-selected="${this.tab === k}">${label}<span class="cnt num">${n}</span></button>`).join('')}</div>
      </header>
      <div class="news-body">${body}</div>
      <p class="ov-note">${note}</p>`;
  }

  mediaTab() {
    const m = this.media;
    if (!m) {
      return `<div class="news-empty">${this.mediaError ? `${icon('alert')}新聞標題暫時無法取得：${esc(this.mediaError)}` : '<div class="spinner"></div>載入新聞標題中…'}</div>`;
    }
    if (!m.items.length) return `${mediaWarn(m)}<div class="news-empty">${icon('info')}目前沒有新聞標題</div>`;
    const rest = m.items.length - this.shown.media;
    return `${mediaWarn(m)}${mediaRows(m.items, this.shown.media)}
      ${rest > 0 ? `<button class="more-btn" data-more="media">顯示更多（還有 ${rest} 則）</button>` : ''}`;
  }

  annTab() {
    const all = this.data.announcements;
    if (!all.length) return `<div class="news-empty">${icon('info')}還沒有重大訊息資料</div>`;
    const counts = new Map();
    for (const a of all) counts.set(a.tag || '其他', (counts.get(a.tag || '其他') || 0) + 1);
    const tags = [...counts].filter(([t]) => t !== '其他').sort((a, b) => b[1] - a[1]);
    if (counts.has('其他')) tags.push(['其他', counts.get('其他')]);
    if (this.tag && !counts.has(this.tag)) this.tag = '';
    const list = this.tag ? all.filter((a) => (a.tag || '其他') === this.tag) : all;
    const perDay = new Map();
    for (const a of list) perDay.set(a.date, (perDay.get(a.date) || 0) + 1);
    const rows = [];
    let day = null;
    for (const a of list.slice(0, this.shown.ann)) {
      if (a.date !== day) {
        day = a.date;
        rows.push(`<div class="ann-day">${md(day)}（${weekday(day)}）<small>${perDay.get(day)} 則</small></div>`);
      }
      rows.push(`<details class="ann" data-ann-code="${esc(a.code)}" data-key="${esc(keyOf(a))}">
        <summary>
          <time class="num">${hm(a.time)}</time>${avatar(a.code, a.name, 'sm')}
          <span class="ann-co"><b>${esc(a.name)}</b><small>${esc(a.code)} · ${MARKET_LABEL[a.market] || ''}</small></span>
          <span class="ann-subj">${esc(a.subject)}</span>
          <span class="ann-tag">${esc(a.tag || '')}</span>
        </summary>
        <div class="ann-detail"><div class="muted">載入說明中…</div></div>
      </details>`);
    }
    const rest = list.length - this.shown.ann;
    return `<div class="tag-row" role="group" aria-label="依主旨分類篩選">
        <button class="tag-chip ${this.tag ? '' : 'active'}" data-tag="">全部<small class="num">${all.length}</small></button>
        ${tags.map(([t, n]) => `<button class="tag-chip ${this.tag === t ? 'active' : ''}" data-tag="${esc(t)}">${esc(t)}<small class="num">${n}</small></button>`).join('')}
      </div>
      <div class="ann-list">${rows.join('')}</div>
      ${rest > 0 ? `<button class="more-btn" data-more="ann">顯示更多（還有 ${rest} 則）</button>` : ''}`;
  }

  warnTab(dsp, att) {
    const co = (code, name, market) => `${avatar(code, name, 'sm')}<span class="w-co"><b>${esc(name)}</b><small>${esc(code)} · ${MARKET_LABEL[market] || ''}</small></span>`;
    const dspRows = dsp.map((x) => `<button class="wrow dsp" data-open="${esc(x.code)}" title="開啟 ${esc(x.code)} ${esc(x.name)}">
        ${co(x.code, x.name, x.market)}
        <span class="w-period"><span class="st ${x.now ? 'now' : 'soon'}">${x.now ? '處置中' : '即將處置'}</span><b class="num">${periodText(x)}</b></span>
        <span class="w-why">${esc(x.reason || '')}${x.level ? `・${esc(x.level)}` : ''}<small>${esc(x.measure || '')}</small></span>
      </button>`).join('');
    const attItems = ['tse', 'otc'].flatMap((m) => att[m].items.map((x) => ({ ...x, market: m })));
    const attRows = attItems.map((x) => `<button class="wrow att" data-open="${esc(x.code)}" title="${esc(x.reason || '')}">
        ${co(x.code, x.name, x.market)}
        <span class="w-why clamp">${esc(x.reason || '')}</span>
        <span class="w-close num">${x.close != null ? fmtPrice(x.close) : '—'}<small>收盤</small></span>
      </button>`).join('');
    const attDates = ['tse', 'otc'].filter((m) => att[m].date).map((m) => `${MARKET_LABEL[m]} ${md(att[m].date)}`).join('、');
    return `<div class="warn-grid">
        <section>
          <h4>${icon('alert')}處置股票<small>${dsp.length} 檔 · 處置期間內或即將開始</small></h4>
          <div class="w-list">${dspRows || '<div class="news-empty">目前沒有處置中的股票</div>'}</div>
        </section>
        <section>
          <h4>${icon('info')}注意股票<small>${attItems.length} 檔${attDates ? ` · ${attDates} 公布` : ''}</small></h4>
          <div class="w-list">${attRows || '<div class="news-empty">最近一次公布沒有注意股票</div>'}</div>
        </section>
      </div>
      <p class="w-note">處置股票：交易異常持續發生，改用人工管制的撮合方式（例如約每幾分鐘撮合一次），大額或全部委託須預收款券。注意股票：當天的漲跌幅、週轉率等交易資訊異常，公告提醒投資人注意，本身不限制交易。</p>`;
  }

  pressTab() {
    const all = this.data.press;
    if (!all.length) return `<div class="news-empty">${icon('info')}還沒有官方新聞資料</div>`;
    const counts = new Map();
    for (const n of all) counts.set(n.source, (counts.get(n.source) || 0) + 1);
    if (this.psrc && !counts.has(this.psrc)) this.psrc = '';
    const list = this.psrc ? all.filter((n) => n.source === this.psrc) : all;
    const rest = list.length - this.shown.press;
    const chip = (k, label, n) => `<button class="tag-chip ${this.psrc === k ? 'active' : ''}" data-psrc="${k}">${label}<small class="num">${n}</small></button>`;
    return `<div class="tag-row" role="group" aria-label="依發布機關篩選">
        ${chip('', '全部', all.length)}
        ${Object.keys(PRESS_NAME).filter((k) => counts.has(k)).map((k) => chip(k, PRESS_NAME[k], counts.get(k))).join('')}
      </div>
      ${pressRows(list.slice(0, this.shown.press))}
      ${rest > 0 ? `<button class="more-btn" data-more="press">顯示更多（還有 ${rest} 則）</button>` : ''}`;
  }
}

// ════════════════════════════════════════════════════════════════
// 個股分析的「公告・新聞」分頁
// ════════════════════════════════════════════════════════════════
export class NewsPanel {
  /**
   * @param symbol  () => 目前的商品（名稱、市場；外部新聞連結用）
   * @param onBadge (level, title) => 分頁上的提示點：'dsp' 處置、'att' 注意、'new' 近 3 天有公告、null 沒有
   * @param onMarket () => 切換到市場總覽
   */
  constructor(el, { symbol, onBadge, onMarket } = {}) {
    this.el = el;
    this.symbol = symbol || (() => null);
    this.onBadge = onBadge;
    this.onMarket = onMarket;
    this.code = null;
    this.data = null;
    this.error = null;
    this.loadId = 0;
    this.market = null; // 指數頁用的市場消息（官方新聞）
    this.marketAt = 0;
    this.media = null; // 媒體新聞標題（私人版）
    this.mediaError = null;
    this.mediaFor = null; // 已經開始下載哪一檔的新聞標題
    this.mediaShown = MEDIA_PAGE;
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-act="market"]') && this.onMarket) this.onMarket();
      if (e.target.closest('[data-act="media-more"]')) { this.mediaShown += 12; this.paintMedia(); }
    });
    // 大盤頁的官方新聞：展開時才下載內文
    el.addEventListener('toggle', (e) => { if (e.target.open && e.target.matches('details.gp')) fillPress(e.target); }, true);
  }

  get visible() { return !this.el.hidden; }

  /** 切換股票時呼叫：在背景下載這檔的消息（更新分頁提示點），分頁開著才畫出來 */
  async load(code) {
    const id = ++this.loadId;
    this.code = code;
    this.data = null;
    this.error = null;
    this.media = null;
    this.mediaError = null;
    this.mediaFor = null;
    this.mediaShown = isIndex(code) ? 12 : MEDIA_PAGE;
    if (this.onBadge) this.onBadge(null);
    if (this.visible) this.render();
    try {
      if (isIndex(code)) {
        if (!this.market || Date.now() - this.marketAt > STALE_MS) { this.market = await api('/api/news'); this.marketAt = Date.now(); }
        this.data = { index: true };
      } else {
        this.data = await stockNews(code);
      }
    } catch (e) {
      this.error = e.message;
    }
    if (id !== this.loadId) return;
    this.updateBadge();
    if (this.visible) this.render();
  }

  /** 切換到這個分頁、或商品名稱更新時呼叫 */
  show() { this.render(); }

  updateBadge() {
    if (!this.onBadge) return;
    const d = this.data;
    if (!d || d.index) { this.onBadge(null); return; }
    const today = taipeiToday();
    const dsp = activeDisposal(d.disposal, today);
    if (dsp.length) { this.onBadge('dsp', dsp[0].now ? '處置中' : '即將處置'); return; }
    if ((d.attention || []).some((a) => a.date >= addDays(today, -5))) { this.onBadge('att', '近期列為注意股票'); return; }
    if ((d.items || []).some((a) => a.date >= addDays(today, -3))) { this.onBadge('new', '近 3 天有重大訊息'); return; }
    this.onBadge(null);
  }

  render() {
    if (this.error) { this.el.innerHTML = `<div class="np-empty">${icon('alert')} 消息載入失敗：${esc(this.error)}</div>`; return; }
    if (!this.data) { this.el.innerHTML = '<div class="skeleton"><div class="spinner"></div>載入消息中…</div>'; return; }
    this.el.innerHTML = this.data.index ? this.indexHtml() : this.stockHtml();
    if (MEDIA) this.loadMedia();
  }

  /** 分頁打開時才下載新聞標題（切換股票只更新提示點，不必每檔都去抓外部網站） */
  async loadMedia() {
    const code = this.code;
    if (this.mediaFor === code) return;
    this.mediaFor = code;
    let data = null;
    let error = null;
    try { data = await mediaNews(isIndex(code) ? null : code); } catch (e) { error = e.message; }
    if (code !== this.code) return; // 已經換到別檔
    this.media = data;
    this.mediaError = error;
    if (error) this.mediaFor = null; // 下次打開分頁再試
    this.paintMedia();
  }

  /** 只更新新聞區塊，不重畫整個分頁（重畫會收合已展開的公告） */
  paintMedia() {
    const box = this.el.querySelector('[data-media]');
    if (box) box.innerHTML = this.mediaHtml();
  }

  mediaHtml() {
    if (this.mediaError) return `<div class="np-empty">${icon('alert')}新聞標題暫時無法取得<small>${esc(this.mediaError)}</small></div>`;
    const m = this.media;
    if (!m) return '<div class="np-empty"><div class="spinner"></div>載入新聞標題中…</div>';
    if (!m.items.length) return `${mediaWarn(m)}<div class="np-empty">最近沒有相關新聞</div>`;
    const rest = m.items.length - this.mediaShown;
    return `${mediaWarn(m)}${isIndex(this.code) ? mediaRows(m.items, this.mediaShown) : mediaCompact(m.items.slice(0, this.mediaShown))}
      ${rest > 0 ? `<button class="more-btn" data-act="media-more">顯示更多（還有 ${rest} 則）</button>` : ''}
      <p class="np-note">${m.items.length} 則 · 更新於 ${stamp(m.updatedAt)}</p>`;
  }

  stockHtml() {
    const d = this.data;
    const s = this.symbol();
    const sym = s && s.code === this.code ? s : { code: this.code, name: '', market: null };
    const today = taipeiToday();
    const alerts = activeDisposal(d.disposal, today).map((x) => `<div class="np-alert dsp">${icon('alert')}<div>
        <b>${x.now ? '處置中' : '即將處置'}：${periodText(x)}</b>
        <span>${esc(x.reason || '')}${x.level ? `・${esc(x.level)}` : ''}${x.measure ? `<br>${esc(x.measure)}` : ''}</span></div></div>`);
    const att = d.attention || [];
    if (att.length) {
      alerts.push(`<div class="np-alert att">${icon('info')}<div>
        <b>近 30 天列為注意股票 ${att.length} 次，最近一次 ${md(att[0].date)}</b><span>${esc(att[0].reason || '')}</span></div></div>`);
    }
    const items = d.items.map((it) => `<details class="np-ann">
        <summary><time class="num">${md(it.date)}<small>${hm(it.time)}</small></time><span class="ann-subj">${esc(it.subject)}</span>${it.tag ? `<span class="ann-tag">${esc(it.tag)}</span>` : ''}</summary>
        <div class="ann-detail">${detailHtml(it)}</div>
      </details>`).join('');
    const empty = `<div class="np-empty">近 ${d.days || 90} 天沒有重大訊息${d.since ? `<small>（本站自 ${ymdSlash(d.since)} 起收錄）</small>` : ''}</div>`;
    // 私人版：新聞標題放主欄（兩欄排列），側欄放原網站連結；公開版沒有新聞標題，側欄就是「相關新聞」連結
    return `<div class="np">
      <div class="np-main">
        ${alerts.join('')}
        ${MEDIA ? `<h4>相關新聞<small>Yahoo股市・Google 新聞</small></h4><div class="np-media" data-media>${this.mediaHtml()}</div>` : ''}
        <h4>重大訊息<small>近 ${d.days || 90} 天 · ${d.items.length} 則${d.since && d.items.length ? ` · 自 ${ymdSlash(d.since)} 起收錄` : ''}</small></h4>
        <div class="np-list">${items || empty}</div>
      </div>
      <aside class="np-side">
        <h4>${MEDIA ? '在原網站看更多' : '相關新聞'}</h4>
        ${newsLinks(this.code, sym.name, sym.market).map(extLink).join('')}
        <p class="np-note">${MEDIA ? `${MEDIA_NOTE}。` : LINKS_NOTE}</p>
        <p class="np-note">${SOURCE_NOTE}。</p>
      </aside>
    </div>`;
  }

  indexHtml() {
    const press = (this.market && this.market.press) || [];
    const shown = press.slice(0, 12);
    return `<div class="np">
      <div class="np-main">
        ${MEDIA ? `<h4>台股新聞<small>Yahoo股市・Google 新聞</small></h4><div class="np-media" data-media>${this.mediaHtml()}</div>` : ''}
        <h4>官方新聞<small>${press.length ? `${Object.keys(PRESS_NAME).filter((k) => press.some((n) => n.source === k)).map((k) => PRESS_NAME[k]).join('・')} · 最近 ${shown.length} 則` : ''}</small></h4>
        ${press.length ? pressRows(shown) : '<div class="np-empty">還沒有官方新聞資料</div>'}
        ${press.length ? `<p class="np-note gp-note">${pressNote(shown)}。</p>` : ''}
      </div>
      <aside class="np-side">
        <h4>全市場消息</h4>
        <button class="ext" data-act="market">${icon('megaphone')}<span><b>市場總覽・市場消息</b><small>重大訊息、處置與注意股票、官方新聞</small></span><span class="go">›</span></button>
        ${newsLinks(this.code).map(extLink).join('')}
        <p class="np-note">${MEDIA ? `${MEDIA_NOTE}。` : LINKS_NOTE}</p>
      </aside>
    </div>`;
  }
}
