/**
 * 列表页通用工具：空态、错误态、格式化
 */

/** 数字千分位 */
export function formatNumber(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('zh-CN');
}

/** 字节数格式化 */
export function formatBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(b) / Math.log(1024)));
  return `${(b / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/** 秒 → 时长 */
export function formatDuration(seconds) {
  const s = Number(seconds) || 0;
  if (s <= 0) return '—';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  if (m < 60) return `${m}:${String(sec).padStart(2, '0')}`;
  const h = Math.floor(m / 60);
  return `${h}:${String(m % 60).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

/** 时间戳 → 相对时间 / 完整时间 */
export function formatTime(input) {
  if (!input) return '—';
  const t = new Date(String(input).replace(' ', 'T'));
  if (Number.isNaN(t.getTime())) return String(input);
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
}

export function formatClock(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 提取错误信息 */
export function errorMessage(e, fallback = '操作失败') {
  return e?.message || e?.data?.message || fallback;
}
