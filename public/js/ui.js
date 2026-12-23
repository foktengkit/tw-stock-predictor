/**
 * 介面小元件：股票頭像、圖示。
 * 放在獨立的新檔案：網站更新後的幾分鐘內，瀏覽器可能還在用舊快取的 util.js，
 * 新程式如果從舊檔案匯入新函式會整頁載入失敗；新檔案沒有舊快取，不會有這個問題。
 */
import { esc } from './util.js';

// 頭像配色（避開紅、綠，不和漲跌顏色混淆）
const AVATAR_COLORS = [
  ['#7c6cff', '#a99bff'], ['#3b82f6', '#60a5fa'], ['#0ea5e9', '#22d3ee'], ['#6366f1', '#818cf8'],
  ['#f59e0b', '#fbbf24'], ['#f97316', '#fb923c'], ['#d946ef', '#e879f9'], ['#8b5cf6', '#c084fc'],
  ['#64748b', '#94a3b8'], ['#0891b2', '#38bdf8'],
];

function avatarParts(code, name) {
  const ch = [...String(name || code || '').trim()][0] || '';
  let h = 7;
  for (const c of String(code || name || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const [a1, a2] = AVATAR_COLORS[h % AVATAR_COLORS.length];
  return { ch, a1, a2 };
}

/** 股票頭像：名稱的第一個字，顏色依代號固定 */
export function avatar(code, name, size = '') {
  const { ch, a1, a2 } = avatarParts(code, name);
  return `<span class="avatar ${size}" style="--a1:${a1};--a2:${a2}" aria-hidden="true">${esc(ch)}</span>`;
}

/** 更新畫面上已經存在的頭像 */
export function setAvatar(el, code, name) {
  if (!el) return;
  const { ch, a1, a2 } = avatarParts(code, name);
  el.textContent = ch;
  el.style.setProperty('--a1', a1);
  el.style.setProperty('--a2', a2);
}

// 線條圖示（24 × 24，顏色跟著文字）
const PATHS = {
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  alert: '<path d="M10.3 4.6 2.9 17.5A2 2 0 0 0 4.6 20.5h14.8a2 2 0 0 0 1.7-3L13.7 4.6a2 2 0 0 0-3.4 0z"/><path d="M12 9.5v4.5M12 17.2v.3"/>',
  coin: '<circle cx="12" cy="12" r="8.5"/><path d="M14.6 9.4c-.5-.9-1.5-1.4-2.6-1.4-1.5 0-2.6.8-2.6 1.9 0 2.7 5.2 1.4 5.2 4.1 0 1.1-1.1 2-2.6 2-1.2 0-2.2-.5-2.7-1.4M12 6.3V8M12 16v1.7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.4"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="0.8" fill="currentColor"/>',
  trend: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  'trend-down': '<path d="M3 7l6 6 4-4 8 8"/><path d="M15 17h6v-6"/>',
  bars: '<path d="M4 20h16M7 16v-5M12 16V6M17 16v-8"/>',
  shield: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
  dice: '<rect x="4" y="4" width="16" height="16" rx="4"/><circle cx="9" cy="9" r="1.1" fill="currentColor"/><circle cx="15" cy="15" r="1.1" fill="currentColor"/><circle cx="15" cy="9" r="1.1" fill="currentColor"/><circle cx="9" cy="15" r="1.1" fill="currentColor"/>',
  megaphone: '<path d="M3.5 10.2v3.6a1 1 0 0 0 1 1h2.7l8.3 4.2V5L7.2 9.2H4.5a1 1 0 0 0-1 1z"/><path d="M7.2 14.8 8.4 19h2.4l-1-4.2M19 9.3a3.2 3.2 0 0 1 0 5.4"/>',
  news: '<path d="M5 4.5h10.5a1 1 0 0 1 1 1V18a2 2 0 0 0 2 2H6.5A2.5 2.5 0 0 1 4 17.5v-12a1 1 0 0 1 1-1z"/><path d="M16.5 9H19a1 1 0 0 1 1 1v8a2 2 0 0 1-2 2M7.5 8.5h5.5M7.5 12h5.5M7.5 15.5h3.5"/>',
  external: '<path d="M14 4h6v6M20 4l-8.5 8.5"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
};

export const icon = (name, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${PATHS[name] || ''}</svg>`;
