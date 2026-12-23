/**
 * 市場總覽：大盤指數（含近 60 個交易日走勢）、市場廣度、漲幅／跌幅／成交值排行、台灣 50 類股表現、上市上櫃統計、市場消息。
 * 漲跌家數與排行來自官方盤後全市場檔（/api/overview）；類股表現沿用熱力圖的台灣 50 成分股報價；
 * 市場消息（重大訊息、處置・注意股票、證交所新聞）由 news.js 負責。
 */
import { api, esc, fmtPrice, fmtChange, fmtPct, fmtBig, fmtInt, dir, arrow, isNum, MARKET_LABEL } from './util.js';
import { avatar, icon } from './ui.js';
import { MarketNews } from './news.js';

const INDEX = [
  { code: 't00', name: '加權指數', sub: 'TAIEX · 臺灣證券交易所' },
  { code: 'o00', name: '櫃買指數', sub: 'TPEx · 證券櫃檯買賣中心' },
];
const STALE_MS = 5 * 60e3;
const WEEK = '日一二三四五六';

const md = (iso) => (iso ? `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}` : '');
const ymdSlash = (iso) => (iso ? iso.replace(/-/g, '/') : '');
const weekday = (iso) => WEEK[new Date(`${iso}T00:00:00Z`).getUTCDay()];
/** MIS 報價日期 20261222 → 2026-12-22 */
const quoteDate = (q) => (q && /^\d{8}$/.test(q.date || '') ? `${q.date.slice(0, 4)}-${q.date.slice(4, 6)}-${q.date.slice(6, 8)}` : null);

/** 走勢面積圖（SVG）：顏色跟著 currentColor，主題切換時不必重畫 */
function sparkline(points, id) {
  if (!points || points.length < 2) return '';
  const W = 320, H = 96, PAD = 6;
  const ys = points.map((p) => p[1]);
  const min = Math.min(...ys), max = Math.max(...ys), span = max - min || 1;
  const x = (i) => ((i / (points.length - 1)) * W).toFixed(1);
  const y = (v) => (PAD + (1 - (v - min) / span) * (H - PAD * 2)).toFixed(1);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p[1])}`).join('');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity="0.3"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
    <path d="${line}L${W},${H}L0,${H}Z" fill="url(#${id})"/>
    <path d="${line}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
  </svg>`;
}

/** 漲跌家數環圈 */
function ring(t) {
  const R = 48, C = 2 * Math.PI * R, GAP = t.count ? 3 : 0;
  let start = 0;
  const seg = (n, cls) => {
    if (!n || !t.count) return '';
    const len = Math.max((n / t.count) * C - GAP, 1.5);
    const s = `<circle class="${cls}" r="${R}" cx="60" cy="60" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-start).toFixed(2)}"/>`;
    start += (n / t.count) * C;
    return s;
  };
  return `<svg viewBox="0 0 120 120" aria-hidden="true"><circle class="track" r="${R}" cx="60" cy="60"/>
    <g transform="rotate(-90 60 60)">${seg(t.up, 'up')}${seg(t.flat, 'flat')}${seg(t.down, 'down')}</g></svg>`;
}

/** 台灣 50 成分股依類股彙總：成交值加權平均漲跌幅 */
function sectorStats(items) {
  const map = new Map();
  for (const it of items || []) {
    if (!isNum(it.changePct) || !it.sector) continue;
    const s = map.get(it.sector) || { name: it.sector, w: 0, sum: 0, up: 0, down: 0, n: 0 };
    const w = it.value > 0 ? it.value : 1;
    s.w += w; s.sum += w * it.changePct; s.n++;
    if (it.changePct > 0) s.up++; else if (it.changePct < 0) s.down++;
    map.set(it.sector, s);
  }
  return [...map.values()].map((s) => ({ ...s, pct: s.sum / s.w })).sort((a, b) => b.pct - a.pct);
}

export class MarketOverview {
  constructor(el, { onSelect, onHeatmap } = {}) {
    this.el = el;
    this.onSelect = onSelect;
    this.onHeatmap = onHeatmap;
    this.data = null;       // /api/overview
    this.quotes = {};       // 指數即時報價
    this.sectors = null;    // 類股彙總
    this.error = null;
    this.loadedAt = 0;
    this.loadId = 0;
    this.news = new MarketNews({ onSelect });
    el.addEventListener('click', (e) => {
      if (e.target.closest('.ov-card.news')) return; // 市場消息卡片自己處理
      if (e.target.closest('[data-act="heat"]')) { this.onHeatmap && this.onHeatmap(); return; }
      const t = e.target.closest('[data-code]');
      if (t && this.onSelect) this.onSelect(t.dataset.code);
    });
    el.addEventListener('keydown', (e) => {
      const t = e.target.closest('.idx-card[data-code]');
      if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); this.onSelect && this.onSelect(t.dataset.code); }
    });
  }

  get visible() { return !this.el.hidden; }

  /** 切換到總覽時呼叫：資料超過 5 分鐘才重新下載 */
  show() {
    if (!this.loadedAt || Date.now() - this.loadedAt > STALE_MS) this.load();
    else this.news.load(); // 市場消息有自己的更新時間
  }

  /** 官方盤後資料更新了：下次顯示時重新下載（正在顯示就立刻更新） */
  invalidate() {
    this.loadedAt = 0;
    if (this.visible) this.load();
  }

  /**
   * 盤後統計一到就先畫出來；指數即時報價與類股（私人版要向證交所查詢，偶爾較慢）到了再各自補上
   */
  async load() {
    const id = ++this.loadId;
    const current = () => id === this.loadId;
    if (!this.data && !this.error) this.el.innerHTML = '<div class="skeleton"><div class="spinner"></div>載入市場資料中…</div>';
    this.news.load();
    api('/api/market').then((j) => { if (current()) this.updateIndices(j.indices); }).catch(() => {});
    api('/api/heatmap').then((j) => sectorStats(j.items), () => []).then((s) => {
      if (!current()) return;
      this.sectors = s;
      const card = this.el.querySelector('.ov-card.sectors');
      if (card) card.outerHTML = this.sectorCard();
    });
    try {
      this.data = await api('/api/overview');
      this.error = null;
    } catch (e) {
      this.data = null;
      this.error = e.message;
    }
    if (!current()) return;
    this.loadedAt = Date.now();
    this.render();
  }

  /** 即時報價推播（私人版）：只更新指數卡片 */
  updateIndices(quotes) {
    let changed = false;
    for (const { code } of INDEX) if (quotes[code]) { this.quotes[code] = quotes[code]; changed = true; }
    if (!changed || !this.visible || !this.el.querySelector('.idx-card')) return;
    for (const def of INDEX) {
      const card = this.el.querySelector(`.idx-card[data-code="${def.code}"]`);
      if (card) card.outerHTML = this.indexCard(def);
    }
  }

  render() {
    const d = this.data;
    const head = `<div class="ov-head">
      <div><h2>市場總覽</h2>
        <p>${d ? `${ymdSlash(d.date)}（${weekday(d.date)}）收盤 · 漲跌家數與排行統計上市櫃普通股 ${fmtInt(d.total.count)} 檔` : '大盤指數與台灣 50 類股表現'}</p></div>
      <span class="ov-src">${icon('info')}資料來源：證交所、櫃買中心盤後資料</span>
    </div>`;
    const body = d
      ? [this.indexCard(INDEX[0]), this.indexCard(INDEX[1]), this.breadthCard(d.total),
        this.rankCard('gainers', '漲幅榜', 'trend', d.gainers, 'price'), this.rankCard('losers', '跌幅榜', 'trend-down', d.losers, 'price'),
        this.rankCard('active', '成交值排行', 'coin', d.active, 'value'),
        this.sectorCard(), this.statsCard(d)].join('')
      : [this.indexCard(INDEX[0]), this.indexCard(INDEX[1]),
        `<article class="ov-card ov-empty">${icon('alert')}<div><b>尚無盤後統計資料</b><p>${esc(this.error || '')}</p></div></article>`,
        this.sectorCard()].join('');
    this.el.innerHTML = `${head}<div class="ov-grid">${body}${this.news.html()}</div>`;
    this.news.attach(this.el.querySelector('.ov-card.news'));
  }

  indexCard({ code, name, sub }) {
    let pts = (this.data && this.data.indices && this.data.indices[code]) || [];
    let q = this.quotes[code];
    // 即時報價還沒到：先用盤後收盤價
    if (!q && pts.length > 1) {
      const last = pts[pts.length - 1][1], prev = pts[pts.length - 2][1];
      q = { price: last, change: last - prev, changePct: ((last - prev) / prev) * 100, open: null, high: null, low: null };
    }
    // 盤中（私人版）：把今天的即時價接在走勢最後
    const qd = quoteDate(q);
    if (q && isNum(q.price) && pts.length && qd && qd > pts[pts.length - 1][0]) pts = [...pts, [qd, q.price]];
    const first = pts.length ? pts[0][1] : null, last = pts.length ? pts[pts.length - 1][1] : null;
    const periodPct = first && last ? ((last - first) / first) * 100 : null;
    const cls = q ? dir(q.change) : 'flat';
    const cell = (k, v, c = '') => `<div><dt>${k}</dt><dd class="num ${c}">${v}</dd></div>`;
    return `<article class="ov-card idx-card" data-code="${code}" tabindex="0" role="button" aria-label="開啟${name} K 線">
      <div class="ic-top">${avatar(code, name, 'lg')}
        <div class="ic-name"><b>${name}</b><small>${sub}</small></div>
        <span class="ic-go">K 線 ›</span></div>
      <div class="ic-price">${q && isNum(q.price)
        ? `<b class="num ${cls}">${fmtPrice(q.price)}</b><span class="chg-pill num ${cls}">${arrow(q.change)} ${fmtChange(q.change)} (${fmtPct(q.changePct)})</span>`
        : '<b class="num">—</b>'}</div>
      <div class="ic-spark ${dir(periodPct)}">${sparkline(pts, `spark-${code}`)}
        ${pts.length > 1 ? `<div class="ic-axis"><span>${md(pts[0][0])}</span><span>近 ${pts.length - 1} 個交易日</span><span>${md(pts[pts.length - 1][0])}</span></div>` : ''}</div>
      <dl class="ic-stats">
        ${cell('開盤', q ? fmtPrice(q.open) : '—')}${cell('最高', q ? fmtPrice(q.high) : '—')}${cell('最低', q ? fmtPrice(q.low) : '—')}
        ${cell(`${Math.max(pts.length - 1, 0)} 日漲跌`, isNum(periodPct) ? fmtPct(periodPct) : '—', dir(periodPct))}
      </dl>
    </article>`;
  }

  breadthCard(t) {
    const pct = (n) => (t.count ? Math.round((n / t.count) * 100) : 0);
    const upMore = t.up >= t.down;
    return `<article class="ov-card breadth">
      <header class="ov-h"><h3>${icon('target')}市場廣度</h3><small>普通股 ${fmtInt(t.count)} 檔</small></header>
      <div class="br-main">
        <div class="ring">${ring(t)}<div class="ring-c"><b class="num ${upMore ? 'up' : 'down'}">${pct(upMore ? t.up : t.down)}%</b><span>${upMore ? '上漲' : '下跌'}家數</span></div></div>
        <ul class="br-list">
          <li><i class="dot up"></i><span>上漲</span><b class="num up">${fmtInt(t.up)}</b><small>漲停 ${fmtInt(t.limitUp)}</small></li>
          <li><i class="dot flat"></i><span>平盤</span><b class="num">${fmtInt(t.flat)}</b><small>${pct(t.flat)}%</small></li>
          <li><i class="dot down"></i><span>下跌</span><b class="num down">${fmtInt(t.down)}</b><small>跌停 ${fmtInt(t.limitDown)}</small></li>
        </ul>
      </div>
      <div class="br-foot"><span>普通股成交值</span><b class="num">${fmtBig(t.value)}</b></div>
    </article>`;
  }

  rankCard(key, title, ic, rows, mode) {
    const list = rows.map((r, i) => {
      const cls = dir(r.change);
      const tag = r.limit ? `<span class="lim ${r.limit}">${r.limit === 'up' ? '漲停' : '跌停'}</span>` : '';
      return `<button class="rk-row" data-code="${esc(r.code)}" title="開啟 ${esc(r.code)} ${esc(r.name)}">
        <span class="rk-n">${i + 1}</span>${avatar(r.code, r.name, 'sm')}
        <span class="rk-s"><b>${esc(r.name)}${tag}</b><small>${esc(r.code)} · ${MARKET_LABEL[r.market] || ''}</small></span>
        <span class="rk-v num">${mode === 'value' ? fmtBig(r.value) : fmtPrice(r.price)}${mode === 'value' ? `<small>${fmtPrice(r.price)}</small>` : ''}</span>
        <span class="chg-pill sm num ${cls}">${fmtPct(r.changePct)}</span>
      </button>`;
    }).join('');
    return `<article class="ov-card rank ${key}">
      <header class="ov-h"><h3>${icon(ic)}${title}</h3><small>前 ${rows.length} 名</small></header>
      <div class="rk-list">${list || '<div class="muted">沒有資料</div>'}</div>
    </article>`;
  }

  sectorCard() {
    const s = this.sectors;
    const max = s && s.length ? Math.max(...s.map((x) => Math.abs(x.pct)), 0.5) : 1;
    const rows = (s || []).map((x) => {  // s 是 null：類股資料還在載入
      const p = Math.round(x.pct * 100) / 100 || 0; // 避免顯示 -0.00%
      const w = (Math.abs(p) / max) * 50;
      const cls = dir(p);
      return `<div class="sec-row" title="${esc(x.name)}：${x.n} 檔，上漲 ${x.up}、下跌 ${x.down}">
        <span class="sec-name">${esc(x.name)}<small>漲 ${x.up}・跌 ${x.down}</small></span>
        <span class="sec-track"><i class="${cls}" style="${p >= 0 ? 'left:50%' : `left:${(50 - w).toFixed(2)}%`};width:${w.toFixed(2)}%"></i></span>
        <b class="num ${cls}">${fmtPct(p)}</b></div>`;
    }).join('');
    return `<article class="ov-card sectors">
      <header class="ov-h"><h3>${icon('trend')}台灣 50 類股表現</h3><button class="link-btn" data-act="heat">熱力圖 ›</button></header>
      <div class="sec-list">${rows || `<div class="muted">${s ? '沒有資料' : '載入中…'}</div>`}</div>
      <p class="ov-note">類股內個股依成交值加權的平均漲跌幅</p>
    </article>`;
  }

  statsCard(d) {
    const m = d.markets, t = d.total;
    const row = (label, k, fmt = fmtInt, cls = '') => `<tr><td>${label}</td><td class="r ${cls}">${fmt(m.tse[k])}</td><td class="r ${cls}">${fmt(m.otc[k])}</td><td class="r ${cls}"><b>${fmt(t[k])}</b></td></tr>`;
    return `<article class="ov-card mstats">
      <header class="ov-h"><h3>${icon('bars')}上市／上櫃統計</h3><small>${d.dates.tse && d.dates.otc && d.dates.tse !== d.dates.otc ? `上市 ${md(d.dates.tse)}、上櫃 ${md(d.dates.otc)}` : md(d.date)} 普通股</small></header>
      <div class="tscroll"><table class="t"><thead><tr><th></th><th class="r">上市</th><th class="r">上櫃</th><th class="r">合計</th></tr></thead><tbody>
        ${row('成交值', 'value', fmtBig)}
        ${row('上漲家數', 'up', fmtInt, 'up')}${row('　漲停', 'limitUp', fmtInt, 'up')}
        ${row('下跌家數', 'down', fmtInt, 'down')}${row('　跌停', 'limitDown', fmtInt, 'down')}
        ${row('平盤家數', 'flat')}${row('統計檔數', 'count')}
      </tbody></table></div>
    </article>`;
  }
}
