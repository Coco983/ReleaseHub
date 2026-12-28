/**
 * 阅读页深浅色
 * ---------------------------------------------------------------
 * 只作用于知识库阅读相关路由：进入时给 <html> 打 data-kb-theme，
 * 离开时摘掉。这样门户其他页面（首页/视频/安装包）仍是原来的浅色，
 * 不会出现「改了一个开关，全站配色都塌」的情况。
 *
 * 首次进入跟随系统偏好，用户手动切换后记住选择（wb_ 前缀）。
 */
import { ref } from 'vue';

const KEY = 'wb_kb_theme';
const theme = ref('light');

function readStored() {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch {
    /* 隐私模式下 localStorage 可能不可用，跟随系统即可 */
  }
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

theme.value = readStored();

export function useKbTheme() {
  function apply(next) {
    theme.value = next === 'dark' ? 'dark' : 'light';
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.kbTheme = theme.value;
    }
    try {
      localStorage.setItem(KEY, theme.value);
    } catch {
      /* 记不住就算了，不影响本次阅读 */
    }
  }

  function mount() {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.kbTheme = theme.value;
    }
  }

  function unmount() {
    if (typeof document !== 'undefined') {
      delete document.documentElement.dataset.kbTheme;
    }
  }

  function toggle() {
    apply(theme.value === 'dark' ? 'light' : 'dark');
  }

  return { theme, apply, toggle, mount, unmount };
}
