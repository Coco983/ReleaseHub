<script setup>
/**
 * 本页大纲（右栏）
 * ---------------------------------------------------------------
 * 同步高亮用「滚动位置比对标题上沿」而不是 IntersectionObserver：
 *   · 长文档里多个标题可能同时进入视口，IO 的 entries 顺序不保证等于阅读顺序；
 *   · 直接比对 getBoundingClientRect().top 能稳定得出「当前读到这里」，
 *     代价是每次滚动算一次，rAF 节流后 20 个标题的开销可以忽略。
 */
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps({
  items: { type: Array, default: () => [] },
  // 正文整体没加载出来时，别再说「本文没有分节标题」——那是文档本身的问题还是解析失败，两回事
  failed: { type: Boolean, default: false },
});

const HEADER_OFFSET = 96; // 吸顶导航 + 呼吸位
const activeId = ref('');
const listEl = ref(null);

let raf = 0;

function compute() {
  raf = 0;
  const items = props.items;
  if (!items.length) {
    activeId.value = '';
    return;
  }
  let current = items[0].id;
  for (const it of items) {
    const el = document.getElementById(it.id);
    if (!el) continue;
    if (el.getBoundingClientRect().top - HEADER_OFFSET <= 0) current = it.id;
    else break;
  }
  // 已经滚到底部：高亮最后一节，否则最后一节永远点不亮
  if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 8) {
    current = items[items.length - 1].id;
  }
  activeId.value = current;
}

function onScroll() {
  if (raf) return;
  raf = requestAnimationFrame(compute);
}

onMounted(() => {
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
  nextTick(compute);
});

onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScroll);
  window.removeEventListener('resize', onScroll);
  if (raf) cancelAnimationFrame(raf);
});

watch(
  () => props.items,
  () => nextTick(compute),
  { deep: false }
);

// 高亮项自动滚进大纲视口：大纲比正文短很多，不自动跟随会「高亮项飘在视口外」
watch(activeId, async (id) => {
  if (!id || !listEl.value) return;
  await nextTick();
  const link = listEl.value.querySelector(`[data-toc-id="${id}"]`);
  if (link && link.scrollIntoView) {
    link.scrollIntoView({ block: 'nearest' });
  }
});

function jump(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  activeId.value = id;
  // 让地址栏也能被分享/收藏
  if (history.replaceState) history.replaceState(null, '', `#${id}`);
}
</script>

<template>
  <nav class="kb-toc" aria-label="本页大纲">
    <p class="kb-toc-head">本页目录</p>

    <ul v-if="items.length" ref="listEl" class="kb-toc-list">
      <li v-for="it in items" :key="it.id">
        <a
          class="kb-toc-link"
          :class="{ 'is-active': activeId === it.id, 'is-sub': it.level > 2 }"
          :href="`#${it.id}`"
          :data-toc-id="it.id"
          :title="it.text"
          @click.prevent="jump(it.id)"
        >
          {{ it.text }}
        </a>
      </li>
    </ul>

    <p v-else-if="failed" class="kb-toc-empty">正文未能加载，暂无本页大纲。</p>
    <p v-else class="kb-toc-empty">本文没有分节标题。<br />可以靠正文内的加粗小标题浏览。</p>
  </nav>
</template>
