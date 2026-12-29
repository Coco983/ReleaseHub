<script setup>
/**
 * 合集目录侧栏（详情页左侧）
 * ---------------------------------------------------------------
 * 用途：打开一篇文档或一个视频时，若它属于某个合集，左侧展示该合集内的
 *      其他内容，访客可按目录顺序继续学习。
 *
 * 设计要点：
 *   1. 当前条目高亮但**不隐藏**——目录的意义在于让人知道「我在第几站、
 *      后面还有什么」，把当前项去掉反而破坏位置感。
 *   2. 一个资源可能属于多个合集 → 顶部提供合集切换。
 *   3. 条目数据由后端按可见性过滤后下发（受限资源不会出现），前端不做过滤判断。
 *   4. 移动端侧栏折叠为顶部可展开块，避免挤压正文。
 */
import { ref, computed, watch } from 'vue';

const props = defineProps({
  /** 后端返回的合集上下文数组 [{ id, title, summary, items: [...] }] */
  contexts: { type: Array, default: () => [] },
  /** 当前资源类型：document | video */
  currentType: { type: String, default: 'document' },
  /** 当前资源 id */
  currentId: { type: Number, default: 0 },
  /** 嵌入知识库三栏左栏时：去掉自带 sticky，配色跟随 --kb-* 主题变量 */
  embedded: { type: Boolean, default: false },
  /** 移动端抽屉内使用：默认展开合集目录，不必再多点一次 */
  mobileDefaultOpen: { type: Boolean, default: false },
});

const emit = defineEmits(['navigate']);

/** 当前选中的合集下标（资源可能属于多个合集） */
const activeIndex = ref(0);

// 切换资源后重置到第一个合集
watch(
  () => [props.currentType, props.currentId],
  () => { activeIndex.value = 0; }
);

const active = computed(() => props.contexts[activeIndex.value] || null);
const items = computed(() => active.value?.items || []);

/** 条目跳转：文档 → 文档详情；视频 → 视频播放页 */
function itemLink(item) {
  if (item.resource_type === 'video') {
    return { name: 'portal-video', params: { id: item.resource_id } };
  }
  return { name: 'portal-doc', params: { id: item.resource_id } };
}

function isCurrent(item) {
  return item.resource_type === props.currentType && item.resource_id === props.currentId;
}

/** 移动端展开态 */
const mobileOpen = ref(props.mobileDefaultOpen);
</script>

<template>
  <!--
    根元素**始终渲染**（内容用 v-if 控制）。
    若根元素也用 v-if，无合集/空目录时它不渲染任何 DOM，父级 grid 的
    第一个子元素就会变成正文容器，被自动放进左侧 280px 窄列（正文被压扁）。
  -->
  <aside class="collection-aside" :class="embedded ? 'collection-aside-embedded' : ''">
    <template v-if="contexts.length && items.length">
      <!-- 移动端：折叠条 -->
      <button class="collection-mobile-toggle lg:hidden" @click="mobileOpen = !mobileOpen">
        <span class="text-sm font-medium text-ink-800 truncate">📚 {{ active?.title }}</span>
        <span class="text-xs text-ink-500 shrink-0">{{ items.length }} 项 {{ mobileOpen ? '▲' : '▼' }}</span>
      </button>

      <div
        class="collection-panel"
        :class="[
          mobileOpen ? 'collection-panel-open' : '',
          'lg:block',
        ]"
      >
      <!-- 多个合集时提供切换 -->
      <div v-if="contexts.length > 1" class="collection-switch">
        <button
          v-for="(c, i) in contexts"
          :key="c.id"
          class="collection-switch-item"
          :class="i === activeIndex ? 'collection-switch-item-active' : ''"
          @click="activeIndex = i"
        >
          {{ c.title }}
        </button>
      </div>

      <!-- 合集标题 -->
      <div class="collection-head">
        <p class="text-[11px] font-medium text-ink-400 uppercase tracking-wider">所在合集</p>
        <RouterLink
          :to="{ name: 'portal-collection', params: { id: active.id } }"
          class="block text-sm font-semibold text-ink-900 hover:text-brand-700 transition-colors"
          @click="emit('navigate')"
        >
          {{ active.title }}
        </RouterLink>
        <p v-if="active.summary" class="text-xs text-ink-500 mt-1 leading-relaxed">{{ active.summary }}</p>
        <p class="text-xs text-ink-400 mt-1.5">共 {{ items.length }} 项内容</p>
      </div>

      <!-- 目录 -->
      <ol class="collection-list">
        <li v-for="(item, idx) in items" :key="item.item_id">
          <RouterLink
            :to="itemLink(item)"
            class="collection-item"
            :class="isCurrent(item) ? 'collection-item-active' : ''"
            @click="emit('navigate')"
          >
            <span
              class="collection-index"
              :class="isCurrent(item) ? 'collection-index-active' : ''"
            >
              {{ idx + 1 }}
            </span>
            <span class="min-w-0 flex-1">
              <span class="collection-title">{{ item.title }}</span>
              <span class="collection-meta">
                <span
                  class="collection-type"
                  :class="item.resource_type === 'video' ? 'collection-type-video' : 'collection-type-doc'"
                >
                  {{ item.resource_type === 'video' ? '视频' : '文档' }}
                </span>
                <span v-if="item.product_name">{{ item.product_icon }} {{ item.product_name }}</span>
              </span>
            </span>
          </RouterLink>
        </li>
      </ol>
    </div>
    </template>
  </aside>
</template>

<style scoped>
.collection-aside {
  @apply lg:sticky lg:top-6 self-start;
}

.collection-mobile-toggle {
  @apply w-full flex items-center justify-between gap-3 px-3 py-2.5 mb-3
         rounded-md border border-ink-200 bg-white text-left;
}

.collection-panel {
  @apply hidden lg:block rounded-md border border-ink-200 bg-white overflow-hidden;
}

/* 移动端展开时显示面板 */
.collection-panel-open {
  @apply block;
}

.collection-switch {
  @apply flex flex-wrap gap-1.5 p-2.5 border-b border-ink-200/80 bg-paper-50;
}

.collection-switch-item {
  @apply text-xs px-2 py-1 rounded text-ink-600 hover:bg-white transition-colors;
}

.collection-switch-item-active {
  @apply bg-brand-600 text-white hover:bg-brand-600;
}

.collection-head {
  @apply p-3.5 border-b border-ink-200/70;
}

.collection-list {
  @apply p-2 space-y-0.5 max-h-[60vh] overflow-y-auto;
}

.collection-item {
  @apply flex items-start gap-2.5 p-2 rounded hover:bg-paper-100 transition-colors;
}

.collection-item-active {
  @apply bg-brand-50 hover:bg-brand-50;
}

.collection-index {
  @apply w-5 h-5 shrink-0 rounded grid place-items-center text-[11px]
         font-semibold tabular-nums bg-paper-200 text-ink-500 mt-0.5;
}

.collection-index-active {
  @apply bg-brand-600 text-white;
}

.collection-title {
  @apply block text-[13px] text-ink-800 leading-snug;
}

.collection-item-active .collection-title {
  @apply text-brand-700 font-medium;
}

.collection-meta {
  @apply flex items-center gap-1.5 mt-1 text-[11px] text-ink-400;
}

.collection-type {
  @apply px-1.5 py-0.5 rounded text-[10px] ring-1;
}

.collection-type-doc {
  @apply bg-brand-50 text-brand-700 ring-brand-200;
}

.collection-type-video {
  @apply bg-clay-50 text-clay-700 ring-clay-200;
}

/* 嵌入知识库左栏时：父级 .kb-rail 已 sticky，配色跟随 --kb-* 变量（深色模式不出现白块） */
@media (min-width: 1024px) {
  .collection-aside-embedded {
    position: static;
  }
}
.collection-aside-embedded .collection-panel,
.collection-aside-embedded .collection-mobile-toggle {
  background: transparent;
  border-color: var(--kb-hairline, #e8e3d9);
}
.collection-aside-embedded .collection-head,
.collection-aside-embedded .collection-switch {
  background: transparent;
  border-color: var(--kb-hairline, #e8e3d9);
}
.collection-aside-embedded .collection-head p,
.collection-aside-embedded .collection-meta,
.collection-aside-embedded .collection-title {
  color: var(--kb-muted, #8c8478);
}
.collection-aside-embedded .collection-head a,
.collection-aside-embedded .collection-item-active .collection-title {
  color: var(--kb-brand-ink, #164b3b);
}
.collection-aside-embedded .collection-item:hover,
.collection-aside-embedded .collection-switch-item:hover {
  background: var(--kb-surface, #f7f4ee);
}
.collection-aside-embedded .collection-item-active,
.collection-aside-embedded .collection-item-active:hover {
  background: var(--kb-brand-wash, #f1f7f4);
}
.collection-aside-embedded .collection-index {
  background: var(--kb-surface, #f7f4ee);
  color: var(--kb-muted, #8c8478);
}
.collection-aside-embedded .collection-index-active {
  background: var(--kb-brand, #1d5c47);
  color: var(--kb-canvas, #fffdfa);
}
.collection-aside-embedded .collection-type-doc {
  background: var(--kb-brand-wash, #f1f7f4);
  color: var(--kb-brand-ink, #164b3b);
  --tw-ring-color: var(--kb-brand-line, #bbd8c9);
}
.collection-aside-embedded .collection-type-video {
  background: var(--kb-warn-bg, #fdf6ec);
  color: var(--kb-warn-line, #a3661a);
  --tw-ring-color: var(--kb-warn-line, #a3661a);
}
</style>
