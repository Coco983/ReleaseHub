<script setup>
/**
 * 门户文档列表：按产品/分类筛选 + 卡片布局
 */
import { ref, computed, watch, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { portalApi } from '@/api';
import RhPagination from '@/components/RhPagination.vue';
import KbIcon from '@/components/kb/KbIcon.vue';

const route = useRoute();
const router = useRouter();

const list = ref([]);
const products = ref([]);
const categories = ref([]);
const loading = ref(true);
const error = ref(null);
const total = ref(0);
const page = ref(1);
const pageSize = 12;
const keyword = ref(route.query.keyword || '');

const productId = computed(() => route.query.product_id || '');
const categoryId = computed(() => route.query.category_id || '');
// 关键词以路由为准：watch 里必须带它，否则「输入关键词回车」只改了地址栏、不会重新请求
const queryKeyword = computed(() => String(route.query.keyword || '').trim());

/* 调试开关：localStorage.rh_kb_debug=1 且带 ?__kb=error|empty 时伪造状态，便于验收空态/错误态 */
const DEBUG = (() => {
  try {
    return localStorage.getItem('rh_kb_debug') === '1';
  } catch {
    return false;
  }
})();
const forcedState = computed(() => (DEBUG ? String(route.query.__kb || '') : ''));

const currentProduct = computed(() => products.value.find((p) => String(p.id) === String(productId.value)));

const visibleCategories = computed(() => {
  if (!productId.value) return categories.value;
  return categories.value.filter((c) => String(c.product_id) === String(productId.value));
});

async function load() {
  loading.value = true;
  error.value = null;
  if (forcedState.value === 'error') {
    error.value = { title: '内容获取失败', desc: '没能取到文档列表，本地知识库服务可能暂时没有响应。' };
    list.value = [];
    total.value = 0;
    loading.value = false;
    return;
  }
  if (forcedState.value === 'empty') {
    list.value = [];
    total.value = 0;
    loading.value = false;
    return;
  }
  try {
    const res = await portalApi.documents({
      product_id: productId.value || undefined,
      category_id: categoryId.value || undefined,
      keyword: queryKeyword.value || undefined,
      page: page.value,
      pageSize,
    });
    list.value = res.list;
    total.value = res.total;
  } catch (e) {
    // 列表页也要区分「没数据」与「取不到数据」，否则用户以为文档被删了
    error.value = e?.status >= 500 || !e?.status
      ? { title: '内容获取失败', desc: '没能取到文档列表，本地知识库服务可能暂时没有响应。' }
      : { title: '列表加载失败', desc: e?.message || '请求没有正常返回，请稍后重试。' };
    list.value = [];
    total.value = 0;
  } finally {
    loading.value = false;
  }
}

const hasFilter = computed(() =>
  Boolean(productId.value || categoryId.value || queryKeyword.value)
);

function setQuery(patch) {
  const next = { ...route.query, ...patch };
  for (const k of Object.keys(next)) {
    if (next[k] === '' || next[k] == null) delete next[k];
  }
  delete next.__kb;
  page.value = 1;
  router.push({ name: 'portal-docs', query: next });
}

watch([productId, categoryId, queryKeyword, page], load);
watch(queryKeyword, (v) => {
  if (v !== keyword.value.trim()) keyword.value = v;
});
watch(productId, () => {
  if (categoryId.value) setQuery({ category_id: '' });
});

onMounted(async () => {
  try {
    const [ps, cs] = await Promise.all([portalApi.products(), portalApi.categories()]);
    products.value = ps;
    categories.value = cs;
  } catch {
    /* 忽略 */
  }
  load();
});
</script>

<template>
  <div class="max-w-[1320px] mx-auto px-4 lg:px-8 py-10">
    <!-- 页头：与首页同一套「栏目名 + 大标题 + 发丝线」节奏 -->
    <header class="border-b border-ink-300/70 pb-4 mb-6">
      <p class="rh-eyebrow">Library · 文档</p>
      <h1 class="mt-1 text-[24px] font-semibold text-ink-900 tracking-tight">操作文档</h1>
      <p class="text-[13px] text-ink-500 mt-1.5">
        <template v-if="loading">正在加载文档…</template>
        <template v-else-if="error">文档列表暂时不可用</template>
        <template v-else>共 {{ total }} 篇</template>
        <template v-if="currentProduct"> · {{ currentProduct.name }}</template>
        <template v-if="queryKeyword"> · 匹配「{{ queryKeyword }}」</template>
      </p>
    </header>

    <!-- 筛选 -->
    <div class="mb-5 flex flex-col lg:flex-row gap-3 lg:items-center">
      <div class="flex flex-wrap gap-1.5">
        <button
          class="rounded-md border px-2.5 py-1.5 text-xs transition-colors"
          :class="!productId ? 'bg-brand-600 text-white border-brand-600 shadow-[0_1px_2px_rgba(14,46,38,.2)]' : 'bg-white text-ink-600 border-ink-300 hover:border-ink-400 hover:bg-paper-50'"
          @click="setQuery({ product_id: '' })"
        >
          全部产品
        </button>
        <button
          v-for="p in products"
          :key="p.id"
          class="rounded-md border px-2.5 py-1.5 text-xs transition-colors"
          :class="String(productId) === String(p.id) ? 'bg-brand-600 text-white border-brand-600 shadow-[0_1px_2px_rgba(14,46,38,.2)]' : 'bg-white text-ink-600 border-ink-300 hover:border-ink-400 hover:bg-paper-50'"
          @click="setQuery({ product_id: p.id })"
        >
          <span
            v-if="p.icon"
            class="rh-picon mr-1.5"
            :class="{ 'rh-picon-on': String(productId) === String(p.id) }"
          >{{ p.icon }}</span>{{ p.name }}
        </button>
      </div>
      <div class="flex-1" />
      <input
        v-model="keyword"
        type="search"
        placeholder="在文档中搜索…"
        class="rh-input lg:max-w-xs"
        @keydown.enter="setQuery({ keyword: keyword })"
        @blur="keyword && setQuery({ keyword: keyword })"
      />
    </div>

    <!-- 分类标签 -->
    <div v-if="visibleCategories.length" class="flex flex-wrap gap-1.5 mb-6">
      <button
        class="rh-tag transition-colors"
        :class="!categoryId ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white text-ink-600 ring-ink-300 hover:bg-paper-50 hover:ring-ink-400'"
        @click="setQuery({ category_id: '' })"
      >
        全部分类
      </button>
      <button
        v-for="c in visibleCategories"
        :key="c.id"
        class="rh-tag transition-colors"
        :class="String(categoryId) === String(c.id) ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white text-ink-600 ring-ink-300 hover:bg-paper-50 hover:ring-ink-400'"
        @click="setQuery({ category_id: c.id })"
      >
        {{ c.name }}
      </button>
    </div>

    <!-- 加载中 -->
    <div v-if="loading" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <div v-for="i in 6" :key="i" class="rh-card p-5 animate-pulse">
        <div class="h-4 w-3/4 bg-ink-100 rounded mb-3" />
        <div class="h-3 w-full bg-ink-100 rounded mb-2" />
        <div class="h-3 w-2/3 bg-ink-100 rounded mb-4" />
        <div class="h-3 w-1/3 bg-ink-100 rounded" />
      </div>
    </div>

    <!-- 请求失败：与「搜索无结果」分开，避免把服务故障读成内容被删 -->
    <div v-else-if="error" class="rh-card p-12 text-center">
      <div class="w-12 h-12 mx-auto rounded-lg bg-clay-50 text-clay-600 grid place-items-center mb-4">
        <KbIcon name="alert" :size="22" :stroke="1.8" />
      </div>
      <h2 class="text-base font-semibold text-ink-900 mb-1.5">{{ error.title }}</h2>
      <p class="text-sm text-ink-500 max-w-md mx-auto leading-relaxed">{{ error.desc }}</p>
      <div class="mt-5 flex flex-wrap items-center justify-center gap-2">
        <button class="rh-btn-primary" @click="load">重试加载</button>
        <RouterLink :to="{ name: 'portal-home' }" class="rh-btn-secondary">返回知识库首页</RouterLink>
      </div>
      <p class="text-[11px] text-ink-400 mt-4">
        排查：确认本地服务在 127.0.0.1:5178 正常运行
      </p>
    </div>

    <!-- 空态：区分「知识库还没有文档」与「筛选没命中」 -->
    <div v-else-if="!list.length" class="rh-card p-12 text-center">
      <div class="w-12 h-12 mx-auto rounded-lg bg-paper-200 text-ink-500 grid place-items-center mb-4">
        <KbIcon :name="hasFilter ? 'search' : 'book'" :size="22" :stroke="1.8" />
      </div>
      <p class="text-ink-700 font-medium mb-1">
        {{ hasFilter ? '没有找到匹配的文档' : '知识库里还没有文档' }}
      </p>
      <p class="text-sm text-ink-500 mb-5">
        {{ hasFilter ? '换个关键词或产品筛选试试' : '发布方上传并发布文档后，这里会自动出现' }}
      </p>
      <div class="flex flex-wrap items-center justify-center gap-2">
        <button v-if="hasFilter" class="rh-btn-secondary" @click="setQuery({ product_id: '', category_id: '', keyword: '' })">
          清除筛选条件
        </button>
        <RouterLink v-else :to="{ name: 'portal-home' }" class="rh-btn-secondary">返回知识库首页</RouterLink>
      </div>
    </div>

    <!-- 列表 -->
    <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <RouterLink
        v-for="d in list"
        :key="d.id"
        :to="{ name: 'portal-doc', params: { id: d.id } }"
        class="rh-card rh-card-hover p-5 flex flex-col group"
      >
        <!-- 顶部元信息行：产品归属 + 分类，替代每张卡一个相同的文档图标 -->
        <div class="flex items-start justify-between gap-2 mb-2.5">
          <p class="text-2xs text-ink-400 truncate min-w-0">
            <span v-if="d.product_icon" class="rh-picon mr-1">{{ d.product_icon }}</span>{{ d.product_name }}
          </p>
          <span v-if="d.category_name" class="rh-tag bg-paper-200 text-ink-600 ring-ink-200 shrink-0">
            {{ d.category_name }}
          </span>
        </div>

        <h3
          class="font-semibold text-[14.5px] leading-[1.45] text-ink-900 group-hover:text-brand-700
                 transition-colors rh-line-clamp-2 min-h-[42px]"
        >
          {{ d.title }}
        </h3>
        <p class="mt-2 text-[13px] leading-relaxed text-ink-500 flex-1 rh-line-clamp-2">
          {{ d.summary || '暂无摘要' }}
        </p>

        <div class="mt-4 pt-3 border-t border-ink-100 flex items-center justify-between text-2xs text-ink-400">
          <span class="rh-figure">v{{ d.current_version || 1 }}</span>
          <span><span class="rh-figure">{{ d.view_count }}</span> 次浏览</span>
        </div>
      </RouterLink>
    </div>

    <!-- 分页 -->
    <RhPagination
      v-if="total > pageSize"
      v-model:page="page"
      :total="total"
      :page-size="pageSize"
      class="mt-6 rh-card overflow-hidden"
    />
  </div>
</template>
