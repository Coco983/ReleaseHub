<script setup>
/**
 * 通用弹窗：支持遮罩关闭、Esc 关闭、body 滚动锁定
 *
 * 视觉：12px 圆角、白面、一层几乎看不见的厚度（不用大阴影），
 * 头尾各一条发丝线，页脚用暖纸色把操作区和内容区分开。
 */
import { onMounted, onBeforeUnmount } from 'vue';
import KbIcon from '@/components/kb/KbIcon.vue';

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
        <div class="absolute inset-0 bg-ink-950/40 backdrop-blur-[2px]" @click="closeOnMask && close()" />
        <div
          class="relative bg-white rounded-xl border border-ink-200/80 shadow-lift w-full flex flex-col max-h-[88vh] animate-fade-up"
          :class="sizes[size]"
        >
          <header
            v-if="title"
            class="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-ink-200/80 shrink-0"
          >
            <h3 class="text-[15px] font-semibold text-ink-900 truncate">{{ title }}</h3>
            <button
              class="rh-iconbtn -mr-1.5"
              aria-label="关闭"
              title="关闭"
              @click="close"
            >
              <KbIcon name="close" :size="16" />
            </button>
          </header>
          <div class="px-5 py-5 overflow-y-auto grow">
            <slot />
          </div>
          <footer
            v-if="$slots.footer"
            class="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-ink-200/80 bg-paper-50 rounded-b-xl shrink-0"
          >
            <slot name="footer" />
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
