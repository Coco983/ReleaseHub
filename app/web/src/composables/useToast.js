/**
 * 全局轻提示（Toast）单例
 * 模块级 reactive 数组，任何组件均可直接引入调用：
 *   import { toastSuccess, toastError, toastInfo } from '@/composables/useToast';
 */
import { reactive } from 'vue';

const items = reactive([]);
let seq = 0;

export function toast(message, type = 'info', duration = 3200) {
  const id = ++seq;
  items.push({ id, message: String(message ?? ''), type });
  setTimeout(() => {
    const idx = items.findIndex((t) => t.id === id);
    if (idx > -1) items.splice(idx, 1);
  }, duration);
}

export const toastSuccess = (m) => toast(m, 'success');
export const toastError = (m) => toast(m, 'error');
export const toastInfo = (m) => toast(m, 'info');

/** 供 RhToast.vue 渲染（保持既有组件 props 兼容） */
export const toastItems = items;

/** 组合式用法，返回响应式列表与提示方法 */
export function useToast() {
  return { items, toast, toastSuccess, toastError, toastInfo };
}

export default toast;
