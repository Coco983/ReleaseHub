<script setup>
/**
 * 状态标签：安装包状态机 / 文档状态 / 视频状态
 *
 * 视觉：描边小标签 + 一枚同色圆点。圆点让状态在密集表格里一眼可扫，
 * 比整块彩色底安静，也不会和品牌绿抢注意力。
 */
const props = defineProps({
  status: { type: String, required: true },
  kind: { type: String, default: 'package' },
});

const PACKAGE_MAP = {
  draft: { label: '草稿', cls: 'bg-white text-ink-600 ring-ink-200' },
  beta: { label: '公测', cls: 'bg-clay-50 text-clay-700 ring-clay-200' },
  release: { label: '正式', cls: 'bg-brand-50 text-brand-700 ring-brand-200' },
  deprecated: { label: '已弃用', cls: 'bg-clay-50 text-clay-600 ring-clay-200' },
  archived: { label: '已归档', cls: 'bg-paper-200 text-ink-400 ring-ink-200' },
};

const DOC_MAP = {
  draft: { label: '草稿', cls: 'bg-white text-ink-600 ring-ink-200' },
  published: { label: '已发布', cls: 'bg-brand-50 text-brand-700 ring-brand-200' },
  archived: { label: '已归档', cls: 'bg-paper-200 text-ink-400 ring-ink-200' },
};

const map = props.kind === 'package' ? PACKAGE_MAP : DOC_MAP;
const item = map[props.status] || { label: props.status, cls: 'bg-white text-ink-600 ring-ink-200' };
</script>

<template>
  <span class="rh-tag" :class="item.cls">
    <span class="w-1.5 h-1.5 rounded-full bg-current opacity-55 shrink-0" />
    {{ item.label }}
  </span>
</template>
