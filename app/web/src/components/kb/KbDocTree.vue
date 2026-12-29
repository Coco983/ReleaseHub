<script setup>
/**
 * 知识库目录树（左栏 / 移动端抽屉共用）
 * ---------------------------------------------------------------
 * 结构固定两层：产品 → 分类 → 文档。不引入第三层，因为本地知识库的分类
 * 本来就是扁平运维口径（库存与盘点 / 收银与销售 / 常见问题），再拆一层
 * 只会让 20 篇文档的目录变成长列表。
 *
 * 折叠状态存 localStorage：查文档是连续性动作，今天展开的分组明天还要用。
 */
import { computed, ref, watch } from 'vue';
import KbIcon from '@/components/kb/KbIcon.vue';

const props = defineProps({
  nodes: { type: Array, default: () => [] },
  currentId: { type: [Number, String], default: 0 },
  loading: { type: Boolean, default: false },
  error: { type: Object, default: null },
  total: { type: Number, default: 0 },
});

const emit = defineEmits(['retry', 'navigate']);

const OPEN_KEY = 'wb_kb_tree_open';
const keyword = ref('');

/** 折叠状态：{ [key]: boolean }，缺省视为展开 */
const openMap = ref(readOpen());

function readOpen() {
  try {
    const raw = localStorage.getItem(OPEN_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}
watch(
  openMap,
  (v) => {
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify(v));
    } catch {
      /* 记不住折叠状态不影响使用 */
    }
  },
  { deep: true }
);

function isOpen(key) {
  return openMap.value[key] !== false;
}
function toggle(key) {
  openMap.value = { ...openMap.value, [key]: !isOpen(key) };
}

const q = computed(() => keyword.value.trim().toLowerCase());

/** 过滤时：命中则保留该文档，并强制展开所在分组 */
const view = computed(() => {
  if (!q.value) return props.nodes;
  const needle = q.value;
  return props.nodes
    .map((p) => {
      const categories = p.categories
        .map((c) => ({ ...c, docs: c.docs.filter((d) => d.title.toLowerCase().includes(needle)) }))
        .filter((c) => c.docs.length);
      const docs = p.docs.filter((d) => d.title.toLowerCase().includes(needle));
      const count = categories.reduce((n, c) => n + c.docs.length, 0) + docs.length;
      return { ...p, categories, docs, count, matched: count };
    })
    .filter((p) => p.matched > 0);
});

const visibleCount = computed(() =>
  q.value ? view.value.reduce((n, p) => n + p.count, 0) : props.total
);

/** 把标题按关键词切成三段，命中段用 <mark>，避免 v-html 拼接 */
function parts(title) {
  if (!q.value) return [[title, false]];
  const lower = title.toLowerCase();
  const out = [];
  let i = 0;
  let hit = lower.indexOf(q.value);
  if (hit < 0) return [[title, false]];
  while (hit > -1) {
    if (hit > i) out.push([title.slice(i, hit), false]);
    out.push([title.slice(hit, hit + q.value.length), true]);
    i = hit + q.value.length;
    hit = lower.indexOf(q.value, i);
  }
  if (i < title.length) out.push([title.slice(i), false]);
  return out;
}

function onNavigate() {
  emit('navigate');
}
</script>

<template>
  <div class="kb-tree">
    <div class="kb-tree-head">
      <h2>知识库目录</h2>
      <span>{{ visibleCount }} 篇</span>
    </div>

    <div class="kb-tree-filter">
      <span class="kb-tree-filter-icon" aria-hidden="true"><KbIcon name="search" :size="13" /></span>
      <input
        v-model="keyword"
        type="search"
        placeholder="筛选文档标题"
        aria-label="筛选文档标题"
      />
      <button
        v-if="keyword"
        class="kb-tree-filter-clear"
        type="button"
        aria-label="清空筛选"
        @click="keyword = ''"
      >
        ×
      </button>
    </div>

    <!-- 加载：树用骨架条，不整块转圈，避免和正文骨架抢注意力 -->
    <div v-if="loading" class="kb-skel-tree" aria-hidden="true">
      <div v-for="i in 10" :key="i" class="kb-skel" :style="{ width: `${58 + ((i * 13) % 38)}%` }" />
    </div>

    <div v-else-if="error" class="kb-tree-empty">
      <p style="margin: 0 0 8px">目录加载失败</p>
      <button class="kb-btn" type="button" @click="emit('retry')">重新加载</button>
    </div>

    <p v-else-if="!view.length" class="kb-tree-empty">
      {{ q ? `没有匹配「${keyword}」的文档` : '知识库暂无文档' }}
    </p>

    <nav v-else aria-label="知识库目录">
      <section v-for="p in view" :key="p.key" class="kb-tree-group">
        <button
          class="kb-tree-gh"
          type="button"
          :aria-expanded="q ? true : isOpen(p.key)"
          @click="toggle(p.key)"
        >
          <span class="kb-tree-chev" :class="{ 'is-open': q || isOpen(p.key) }"><KbIcon name="chevron" :size="12" /></span>
          <span aria-hidden="true" class="rh-picon">{{ p.icon }}</span>
          <span class="kb-tree-name">{{ p.name }}</span>
          <span class="kb-tree-count">{{ p.count }}</span>
        </button>

        <div v-show="q || isOpen(p.key)">
          <!-- 分类分组 -->
          <div v-for="c in p.categories" :key="c.key" class="kb-tree-group">
            <button
              class="kb-tree-ch"
              type="button"
              :aria-expanded="q ? true : isOpen(c.key)"
              @click="toggle(c.key)"
            >
              <span class="kb-tree-chev" :class="{ 'is-open': q || isOpen(c.key) }"><KbIcon name="chevron" :size="12" /></span>
              <span class="kb-tree-name">{{ c.name }}</span>
              <span class="kb-tree-count">{{ c.docs.length }}</span>
            </button>
            <ul v-show="q || isOpen(c.key)" class="kb-tree-list">
              <li v-for="d in c.docs" :key="d.id">
                <RouterLink
                  :to="{ name: 'portal-doc', params: { id: d.id } }"
                  class="kb-tree-doc"
                  :class="{ 'is-active': String(d.id) === String(currentId) }"
                  :aria-current="String(d.id) === String(currentId) ? 'page' : undefined"
                  @click="onNavigate"
                >
                  <template v-for="([text, hit], i) in parts(d.title)" :key="i">
                    <mark v-if="hit">{{ text }}</mark>
                    <template v-else>{{ text }}</template>
                  </template>
                </RouterLink>
              </li>
            </ul>
          </div>

          <!-- 未归类 -->
          <ul v-if="p.docs.length" class="kb-tree-list">
            <li v-for="d in p.docs" :key="d.id">
              <RouterLink
                :to="{ name: 'portal-doc', params: { id: d.id } }"
                class="kb-tree-doc"
                :class="{ 'is-active': String(d.id) === String(currentId) }"
                :aria-current="String(d.id) === String(currentId) ? 'page' : undefined"
                @click="onNavigate"
              >
                <template v-for="([text, hit], i) in parts(d.title)" :key="i">
                  <mark v-if="hit">{{ text }}</mark>
                  <template v-else>{{ text }}</template>
                </template>
              </RouterLink>
            </li>
          </ul>
        </div>
      </section>
    </nav>
  </div>
</template>
