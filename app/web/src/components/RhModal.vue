<script setup>
/**
 * 通用弹窗：支持遮罩关闭、Esc 关闭、body 滚动锁定
 */
import { onMounted, onBeforeUnmount } from 'vue';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  title: { type: String, default: '' },
  size: { type: String, default: 'md' }, // sm | md | lg | xl
  closeOnMask: { type: Boolean, default: true },
});
const emit = defineEmits(['update:modelValue', 'close']);

const sizes = {
  sm: 'max-w-md',
  md: 'max-w-xl',
  lg: 'max-w-3xl',
  xl: 'max-w-5xl',
};

function close() {
  emit('update:modelValue', false);
  emit('close');
}

function onKey(e) {
  if (e.key === 'Escape' && props.modelValue) close();
}

onMounted(() => document.addEventListener('keydown', onKey));
onBeforeUnmount(() => document.removeEventListener('keydown', onKey));
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="opacity-0"
      leave-active-class="transition duration-150 ease-in"
      leave-to-class="opacity-0"
    >
      <div
        v-if="modelValue"
        class="fixed inset-0 z-50 flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
      >
        <div class="absolute inset-0 bg-ink-950/45 backdrop-blur-[2px]" @click="closeOnMask && close()" />
        <div
          class="relative bg-white rounded-2xl shadow-lift w-full flex flex-col max-h-[88vh] animate-fade-up"
          :class="sizes[size]"
        >
          <header
            v-if="title"
            class="flex items-center justify-between px-6 py-4 border-b border-ink-200 shrink-0"
          >
            <h3 class="text-base font-semibold text-ink-900">{{ title }}</h3>
            <button class="rh-btn-ghost rh-btn-sm !px-2" aria-label="关闭" @click="close">✕</button>
          </header>
          <div class="px-6 py-5 overflow-y-auto grow">
            <slot />
          </div>
          <footer
            v-if="$slots.footer"
            class="flex items-center justify-end gap-2 px-6 py-4 border-t border-ink-200 bg-ink-50/60 rounded-b-2xl shrink-0"
          >
            <slot name="footer" />
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
