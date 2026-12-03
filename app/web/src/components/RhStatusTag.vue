<script setup>
/**
 * 状态标签：安装包状态机 / 文档状态 / 视频状态
 */
const props = defineProps({
  status: { type: String, required: true },
  kind: { type: String, default: 'package' },
});

const PACKAGE_MAP = {
  draft: { label: '草稿', cls: 'bg-ink-100 text-ink-600 ring-ink-300' },
  beta: { label: '公测', cls: 'bg-amber-50 text-amber-700 ring-amber-300' },
  release: { label: '正式', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-300' },
  deprecated: { label: '已弃用', cls: 'bg-orange-50 text-orange-700 ring-orange-300' },
  archived: { label: '已归档', cls: 'bg-ink-100 text-ink-400 ring-ink-200' },
};

const DOC_MAP = {
  draft: { label: '草稿', cls: 'bg-ink-100 text-ink-600 ring-ink-300' },
  published: { label: '已发布', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-300' },
  archived: { label: '已归档', cls: 'bg-ink-100 text-ink-400 ring-ink-200' },
};

const map = props.kind === 'package' ? PACKAGE_MAP : DOC_MAP;
const item = map[props.status] || { label: props.status, cls: 'bg-ink-100 text-ink-600 ring-ink-300' };
</script>

<template>
  <span class="rh-tag" :class="item.cls">{{ item.label }}</span>
</template>
