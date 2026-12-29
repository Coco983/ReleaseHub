<script setup>
/**
 * 分页组件
 *
 * 视觉：左侧「共 N 条 · 当前 a-b」，右侧翻页。
 * 上一页 / 下一页用箭头图标而非文字，页码是方角小按钮，
 * 当前页用品牌绿实心 —— 一眼能看出位置。
 */
import KbIcon from '@/components/kb/KbIcon.vue';

const props = defineProps({
  page: { type: Number, default: 1 },
  pageSize: { type: Number, default: 20 },
  total: { type: Number, default: 0 },
});
const emit = defineEmits(['update:page']);

const pages = Math.max(1, Math.ceil(props.total / props.pageSize));
const from = props.total === 0 ? 0 : (props.page - 1) * props.pageSize + 1;
const to = Math.min(props.total, props.page * props.pageSize);

function go(p) {
  if (p < 1 || p > pages || p === props.page) return;
  emit('update:page', p);
}

function pageList() {
  const out = [];
  const cur = props.page;
  const total = pages;
  if (total <= 7) {
    for (let i = 1; i <= total; i++) out.push(i);
    return out;
  }
  out.push(1);
  const start = Math.max(2, cur - 1);
  const end = Math.min(total - 1, cur + 1);
  if (start > 2) out.push('…');
  for (let i = start; i <= end; i++) out.push(i);
  if (end < total - 1) out.push('…');
  out.push(total);
  return out;
}
</script>

<template>
  <div
    v-if="total > 0"
    class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 py-2.5 border-t border-ink-200/80 text-xs"
  >
    <p class="text-ink-400">
      共 <b class="font-semibold text-ink-700 tabular-nums">{{ total }}</b> 条 · 当前
      <span class="tabular-nums text-ink-600">{{ from }}-{{ to }}</span>
    </p>
    <div class="flex items-center gap-1">
      <button class="rh-iconbtn" :disabled="page <= 1" aria-label="上一页" title="上一页" @click="go(page - 1)">
        <KbIcon name="chevron" :size="14" class="rotate-180" />
      </button>
      <template v-for="(p, i) in pageList()" :key="`${p}-${i}`">
        <span v-if="p === '…'" class="px-1 text-ink-300">…</span>
        <button
          v-else
          class="min-w-[26px] h-[26px] rounded px-1.5 text-xs tabular-nums border transition-colors"
          :class="
            p === page
              ? 'bg-brand-600 text-white border-brand-600 font-medium'
              : 'bg-white text-ink-600 border-ink-200 hover:border-ink-400 hover:text-ink-900'
          "
          @click="go(p)"
        >
          {{ p }}
        </button>
      </template>
      <button
        class="rh-iconbtn"
        :disabled="page >= pages"
        aria-label="下一页"
        title="下一页"
        @click="go(page + 1)"
      >
        <KbIcon name="chevron" :size="14" />
      </button>
    </div>
  </div>
</template>
