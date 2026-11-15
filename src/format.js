/** 日期与文本格式化。全部按本地时区处理，不碰 toISOString 的日期部分。 */

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function ymd(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseYmd(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(s, n) {
  const dt = parseYmd(s);
  dt.setDate(dt.getDate() + n);
  return ymd(dt);
}

export function daysBetween(aYmd, bYmd) {
  const a = parseYmd(aYmd);
  const b = parseYmd(bYmd);
  return Math.round((b - a) / 864e5);
}

export function hm(iso) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 相对时间：「刚刚」「14:20」「昨天」「3 天前」「3 月 8 日」 */
export function relative(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const today = ymd();
  const day = ymd(d);
  const diff = daysBetween(day, today);

  if (diff === 0) {
    const mins = Math.floor((Date.now() - d.getTime()) / 60000);
    if (mins < 1) return '刚刚';
    if (mins < 60) return `${mins} 分钟前`;
    return hm(iso);
  }
  if (diff === 1) return '昨天';
  if (diff < 7) return `${diff} 天前`;
  if (d.getFullYear() === new Date().getFullYear()) return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月`;
}

/** 时间线分组标题：「今天」「昨天」「3 月 8 日 周三」 */
export function dayLabel(iso) {
  const d = new Date(iso);
  const day = ymd(d);
  const diff = daysBetween(day, ymd());
  if (diff === 0) return '今天';
  if (diff === 1) return '昨天';
  if (diff === 2) return '前天';
  const base = `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  if (d.getFullYear() !== new Date().getFullYear()) return `${d.getFullYear()} 年 ${base}`;
  return `${base} ${WEEK[d.getDay()]}`;
}

/**
 * 时间点文案：给「这条是什么时候的事」用的。
 * 和 relative() 的区别是它回答"哪一刻"，不是"多久以前"。
 */
export function momentLabel(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const diff = daysBetween(ymd(d), ymd());
  const t = hm(iso);
  if (diff === 0) return `今天 ${t}`;
  if (diff === 1) return `昨天 ${t}`;
  if (diff === 2) return `前天 ${t}`;
  if (diff > 2 && diff < 7) return `${WEEK[d.getDay()]} ${t}`;
  if (d.getFullYear() !== new Date().getFullYear()) {
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${t}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()} ${t}`;
}

/** ISO → <input type="datetime-local"> 要的本地值 */
export function toLocalInput(value = new Date()) {
  const d = value instanceof Date ? value : new Date(value);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 这条记录是不是事后补记的：发生的那天和记下来的那天不是同一天。
 * 同一天里隔几小时补记很正常，不值得标记 —— 时间线上按时刻排已经看得出先后。
 */
export function isBackfilled(entry) {
  if (!entry?.occurred_at || !entry?.created_at) return false;
  return ymd(new Date(entry.occurred_at)) !== ymd(new Date(entry.created_at));
}

/** 截止日文案 */
export function dueLabel(due) {
  if (!due) return '';
  const today = ymd();
  const diff = daysBetween(today, due); // 正数 = 未来
  if (diff === 0) return '今天到期';
  if (diff === 1) return '明天到期';
  if (diff === 2) return '后天到期';
  if (diff > 0 && diff <= 6) return `${diff} 天后到期`;
  if (diff < 0) return `逾期 ${-diff} 天`;
  const d = parseYmd(due);
  if (d.getFullYear() !== new Date().getFullYear()) return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  return `${d.getMonth() + 1}/${d.getDate()} 到期`;
}

export function dueTone(due) {
  if (!due) return '';
  const today = ymd();
  const diff = daysBetween(today, due);
  if (diff < 0) return 'danger';
  if (diff === 0) return 'danger';
  if (diff <= 3) return 'warn';
  return '';
}

/** 简短日期用于标题旁：10/12 */
export function shortDate(due) {
  if (!due) return '';
  const d = parseYmd(due);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function truncate(text, n = 60) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

export function fileSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function greeting() {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 11) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}
