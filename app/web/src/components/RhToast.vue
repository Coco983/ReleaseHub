<script setup>
/**
 * 轻量 toast 提示（全局单例）
 * 数据源统一来自 @/composables/useToast（模块级 reactive 数组），
 * 便于任意组件直接调用 toastSuccess / toastError。
 */
import { toastItems } from '@/composables/useToast';

const styles = {
  success: 'border-emerald-300 bg-emerald-50 text-emerald-800',
  error: 'border-red-300 bg-red-50 text-red-800',
  info: 'border-ink-300 bg-white text-ink-800',
};
const icons = { success: '✓', error: '✕', info: 'ℹ' };
</script>

<template>
  <Teleport to="body">
    <div class="fixed top-4 right-4 z-[100] flex flex-col gap-2 w-full max-w-sm pointer-events-none">
      <TransitionGroup
        enter-active-class="transition duration-200 ease-out"
        enter-from-class="opacity-0 translate-x-4"
        leave-active-class="transition duration-150 ease-in absolute"
        leave-to-class="opacity-0 translate-x-4"
      >
        <div
          v-for="t in toastItems"
          :key="t.id"
          class="flex items-start gap-2.5 rounded-lg border px-4 py-3 text-sm shadow-lift pointer-events-auto"
          :class="styles[t.type] || styles.info"
        >
          <span class="font-bold leading-none mt-0.5">{{ icons[t.type] || icons.info }}</span>
          <span class="flex-1 leading-relaxed">{{ t.message }}</span>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>
