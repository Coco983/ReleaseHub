<script setup>
/**
 * 轻量 toast 提示（全局单例）
 * 数据源统一来自 @/composables/useToast（模块级 reactive 数组），
 * 便于任意组件直接调用 toastSuccess / toastError。
 *
 * 视觉：白面 + 1px 发丝线 + 左侧一枚彩色状态图标，
 * 不用整块彩色底（彩色大块在暖纸页面上会显得吵）。
 */
import { toastItems } from '@/composables/useToast';
import KbIcon from '@/components/kb/KbIcon.vue';

const TONE = {
  success: { border: 'border-ink-200', icon: 'text-brand-600', name: 'check' },
  error: { border: 'border-clay-200', icon: 'text-clay-600', name: 'alert' },
  info: { border: 'border-ink-200', icon: 'text-ink-500', name: 'alert' },
};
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
          class="flex items-start gap-2.5 rounded-md border bg-white px-3.5 py-2.5 text-sm text-ink-800 shadow-lift pointer-events-auto"
          :class="(TONE[t.type] || TONE.info).border"
        >
          <span class="mt-0.5 shrink-0" :class="(TONE[t.type] || TONE.info).icon">
            <KbIcon :name="(TONE[t.type] || TONE.info).name" :size="15" :stroke="1.9" />
          </span>
          <span class="flex-1 leading-relaxed">{{ t.message }}</span>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>
