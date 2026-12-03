<script setup>
/**
 * 门户文档列表：按产品/分类筛选 + 卡片布局
 */
import { ref, computed, watch, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { portalApi } from '@/api';
import RhPagination from '@/components/RhPagination.vue';

const route = useRoute();
const router = useRouter();

const list = ref([]);
const products = ref([]);
const categories = ref([]);
const loading = ref(true);
const total = ref(0);
const page = ref(1);
const pageSize = 12;
const keyword = ref('');

const productId = computed(() => route.query.product_id || '');
const categoryId = computed(() => route.query.category_id || '');

const currentProduct = computed(() => products.value.find((p) => String(p.id) === String(productId.value)));

const visibleCategories = computed(() => {
  if (!productId.value) return categories.value;
  return categories.value.filter((c) => String(c.product_id) === String(productId.value));
});

async function load() {
  loading.value = true;
  try {
    const res = await portalApi.documents({
      product_id: productId.value || undefined,
      category_id: categoryId.value || undefined,
      keyword: keyword.value || undefined,
      page: page.value,
      pageSize,
    });
    list.value = res.list;
    total.value = res.total;
  } catch (e) {
    console.error(e);
    list.value = [];
  } finally {
    loading.value = false;
  }
}

function setQuery(patch) {
  const next = { ...route.query, ...patch };
  for (const k of Object.keys(next)) {
    if (next[k] === '' || next[k] == null) delete next[k];
  }
  page.value = 1;
  router.push({ name: 'portal-docs', query: next });
}

watch([productId, categoryId, page], load);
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
  <div class="max-w-7xl mx-auto px-4 lg:px-6 py-8">
    <!-- 页头 -->
    <div class="mb-6">
      <h1 class="text-2xl font-bold text-ink-900">操作文档</h1>
      <p class="text-sm text-ink-500 mt-1.5">
        共 {{ total }} 篇{{ currentProduct ? ` · ${currentProduct.name}` : '' }}
      </p>
    </div>

    <!-- 筛选 -->
    <div class="rh-card p-4 mb-6 flex flex-col lg:flex-row gap-3 lg:items-center">
      <div class="flex flex-wrap gap-2">
        <button
          class="rh-btn-sm rounded-lg border px-3 py-1.5 transition-colors"
          :class="!productId ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-ink-600 border-ink-300 hover:bg-ink-50'"
          @click="setQuery({ product_id: '' })"
        >
          全部产品
        </button>
        <button
          v-for="p in products"
          :key="p.id"
          class="rh-btn-sm rounded-lg border px-3 py-1.5 transition-colors"
          :class="String(productId) === String(p.id) ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-ink-600 border-ink-300 hover:bg-ink-50'"
          @click="setQuery({ product_id: p.id })"
        >
          {{ p.icon }} {{ p.name }}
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
    <div v-if="visibleCategories.length" class="flex flex-wrap gap-2 mb-5">
      <button
        class="rh-tag transition-colors"
        :class="!categoryId ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-ink-600 ring-ink-300 hover:bg-ink-50'"
        @click="setQuery({ category_id: '' })"
      >
        全部分类
      </button>
      <button
        v-for="c in visibleCategories"
        :key="c.id"
        class="rh-tag transition-colors"
        :class="String(categoryId) === String(c.id) ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-ink-600 ring-ink-300 hover:bg-ink-50'"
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

    <!-- 空态 -->
    <div v-else-if="!list.length" class="rh-card p-12 text-center">
      <div class="text-3xl mb-3">📭</div>
      <p class="text-ink-500 mb-4">没有找到匹配的文档</p>
      <button class="rh-btn-secondary" @click="setQuery({ product_id: '', category_id: '', keyword: '' })">
        清除筛选条件
      </button>
    </div>

    <!-- 列表 -->
    <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <RouterLink
        v-for="d in list"
        :key="d.id"
        :to="{ name: 'portal-doc', params: { id: d.id } }"
        class="rh-card rh-card-hover p-5 flex flex-col group"
      >
        <div class="flex items-start gap-3 mb-3">
          <div class="w-9 h-9 rounded-lg bg-brand-50 text-brand-600 grid place-items-center text-sm shrink-0">📄</div>
          <div class="min-w-0">
            <h3 class="font-semibold text-ink-900 group-hover:text-brand-700 transition-colors rh-line-clamp-2">
              {{ d.title }}
            </h3>
            <p v-if="d.category_name" class="text-xs text-ink-400 mt-0.5">{{ d.category_name }}</p>
          </div>
        </div>
        <p class="text-sm text-ink-500 flex-1 rh-line-clamp-3">{{ d.summary || '暂无摘要' }}</p>
        <div class="mt-4 pt-3 border-t border-ink-100 flex items-center justify-between text-xs text-ink-400">
          <span>{{ d.product_icon }} {{ d.product_name }}</span>
          <span>{{ d.view_count }} 次浏览 · v{{ d.current_version || 1 }}</span>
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
