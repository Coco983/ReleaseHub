<script setup>
/**
 * 分页组件
 */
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
    class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 py-3 border-t border-ink-200 text-sm"
  >
    <p class="text-ink-500">
      共 <span class="font-medium text-ink-700">{{ total }}</span> 条 · 当前 {{ from }}-{{ to }}
    </p>
    <div class="flex items-center gap-1">
      <button class="rh-btn-secondary rh-btn-sm" :disabled="page <= 1" @click="go(page - 1)">上一页</button>
      <template v-for="(p, i) in pageList()" :key="`${p}-${i}`">
        <span v-if="p === '…'" class="px-1.5 text-ink-400">…</span>
        <button
          v-else
          class="rh-btn-sm rounded-md px-2.5 py-1.5 border transition-colors"
          :class="p === page ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-ink-600 border-ink-300 hover:bg-ink-50'"
          @click="go(p)"
        >
          {{ p }}
        </button>
      </template>
      <button class="rh-btn-secondary rh-btn-sm" :disabled="page >= pages" @click="go(page + 1)">下一页</button>
    </div>
  </div>
</template>
