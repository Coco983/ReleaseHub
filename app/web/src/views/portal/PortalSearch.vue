<script setup>
/**
 * 门户搜索结果：按 文档 / 视频 / 安装包 分组展示 + 高亮
 */
import { ref, watch, onMounted, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { searchApi, portalApi } from '@/api';
import KbIcon from '@/components/kb/KbIcon.vue';

const route = useRoute();
const router = useRouter();

const keyword = ref(route.query.q || '');
const input = ref(route.query.q || '');
const type = ref('');
const result = ref(null);
const loading = ref(false);
const error = ref(null);
const hotDocs = ref([]);

const hasResults = computed(() => (result.value?.total || 0) > 0);

/* 调试开关：localStorage.rh_kb_debug=1 且带 ?__kb=error|empty 时伪造状态 */
const DEBUG = (() => {
  try {
    return localStorage.getItem('rh_kb_debug') === '1';
  } catch {
    return false;
  }
})();
const forcedState = computed(() => (DEBUG ? String(route.query.__kb || '') : ''));

async function search() {
  const q = keyword.value.trim();
  if (q.length < 2) return;
  loading.value = true;
  error.value = null;
  if (forcedState.value === 'error') {
    error.value = {
      title: '搜索服务暂不可用',
      desc: '本地检索服务没有正常响应，已保留你的关键词，可稍后重试。',
    };
    result.value = null;
    loading.value = false;
    return;
  }
  if (forcedState.value === 'empty') {
    result.value = { total: 0, groups: { document: [], video: [], package: [] } };
    loading.value = false;
    return;
  }
  try {
    result.value = await searchApi.search({ q, type: type.value || undefined, pageSize: 20 });
  } catch (e) {
    // 搜索失败与「没有结果」必须分开：一个让人重试，一个让人换词
    error.value = {
      title: e?.status >= 500 || !e?.status ? '搜索服务暂不可用' : '搜索请求失败',
      desc: e?.status >= 500 || !e?.status
        ? '本地检索服务没有正常响应，已保留你的关键词，可稍后重试。'
        : e?.message || '请求没有正常返回。',
    };
    result.value = null;
  } finally {
    loading.value = false;
  }
}

function submit() {
  const q = input.value.trim();
  if (q.length < 2) return;
  keyword.value = q;
  router.replace({ name: 'portal-search', query: { q } });
}

function clear() {
  input.value = '';
  keyword.value = '';
  result.value = null;
  router.replace({ name: 'portal-search' });
}

watch(
  () => route.query.q,
  (q) => {
    keyword.value = q || '';
    input.value = q || '';
    if (q) search();
    else result.value = null;
  }
);

onMounted(async () => {
  if (keyword.value) search();
  try {
    const home = await portalApi.home();
    hotDocs.value = home.hotDocs || [];
  } catch {
    /* 忽略 */
  }
});
</script>

<template>
  <div class="max-w-5xl mx-auto px-4 lg:px-8 py-10">
    <header class="border-b border-ink-300/70 pb-4 mb-6">
      <p class="rh-eyebrow">Search · 全站检索</p>
      <h1 class="mt-1 text-[24px] font-semibold text-ink-900 tracking-tight">搜索</h1>
      <p class="text-[13px] text-ink-500 mt-1.5">一次覆盖操作文档、视频教程与安装包</p>
    </header>

    <!-- 搜索框 -->
    <div class="flex flex-col sm:flex-row gap-2 mb-5">
      <div class="relative flex-1">
        <input
          v-model="input"
          type="search"
          placeholder="搜索文档、视频教程、安装包…（至少 2 个字符）"
          class="rh-input !py-2.5 !pl-10"
          @keydown.enter="submit"
        />
        <span class="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none">
          <KbIcon name="search" :size="16" />
        </span>
      </div>
      <select v-model="type" class="rh-select sm:w-36" @change="search">
        <option value="">全部类型</option>
        <option value="document">文档</option>
        <option value="video">视频</option>
        <option value="package">安装包</option>
      </select>
      <button class="rh-btn-primary !px-5" @click="submit">搜索</button>
    </div>

    <!-- 结果统计：出错/加载中都不要报「0 条」，否则会被读成「没有这个文档」 -->
    <div v-if="keyword && !error && !loading" class="mb-6 pb-3 border-b border-ink-200/80">
      <p class="text-[13px] text-ink-500">
        关键词「<span class="font-medium text-ink-900">{{ keyword }}</span>」共找到
        <span class="rh-figure text-[15px] text-brand-700 mx-0.5">{{ result?.total ?? 0 }}</span> 条结果
      </p>
    </div>

    <!-- 加载中 -->
    <div v-if="loading" class="space-y-3">
      <div v-for="i in 4" :key="i" class="rh-card p-4 animate-pulse">
        <div class="h-4 w-1/3 bg-ink-100 rounded mb-2" />
        <div class="h-3 w-full bg-ink-100 rounded" />
      </div>
    </div>

    <!-- 错误（服务降级）：与「无结果」分开 -->
    <div v-else-if="error" class="rh-card p-10 text-center">
      <div class="w-12 h-12 mx-auto rounded-lg bg-clay-50 text-clay-600 grid place-items-center mb-4">
        <KbIcon name="alert" :size="22" :stroke="1.8" />
      </div>
      <h2 class="text-base font-semibold text-ink-900 mb-1.5">{{ error.title }}</h2>
      <p class="text-sm text-ink-500 max-w-md mx-auto leading-relaxed">{{ error.desc }}</p>
      <div class="mt-5 flex flex-wrap items-center justify-center gap-2">
        <button class="rh-btn-primary" @click="search">重试搜索</button>
        <RouterLink :to="{ name: 'portal-docs' }" class="rh-btn-secondary">浏览全部文档</RouterLink>
      </div>
    </div>

    <!-- 无结果 -->
    <div v-else-if="keyword && !hasResults" class="rh-card p-10 text-center">
      <div class="w-12 h-12 mx-auto rounded-lg bg-paper-200 text-ink-500 grid place-items-center mb-4">
        <KbIcon name="search" :size="22" :stroke="1.8" />
      </div>
      <p class="text-ink-700 font-medium mb-1">未找到与「{{ keyword }}」相关的结果</p>
      <p class="text-sm text-ink-400 mb-6">试试更换关键词，或从下面的热门文档开始</p>
      <div v-if="hotDocs.length" class="text-left max-w-md mx-auto">
        <p class="text-xs font-medium text-ink-400 mb-2 uppercase tracking-wider">热门文档</p>
        <div class="rh-card divide-y divide-ink-100">
          <RouterLink
            v-for="d in hotDocs"
            :key="d.id"
            :to="{ name: 'portal-doc', params: { id: d.id } }"
            class="block px-4 py-2.5 text-sm text-ink-700 hover:bg-paper-100 transition-colors"
          >
            {{ d.title }}
          </RouterLink>
        </div>
      </div>
    </div>

    <!-- 结果分组 -->
    <template v-else-if="result">
      <!-- 文档 -->
      <section v-if="result.groups.document.length" class="mb-8">
        <div class="flex items-baseline justify-between mb-3">
          <h2 class="text-[15px] font-semibold text-ink-900 flex items-baseline gap-2">文档 <span class="rh-figure text-[12px] text-ink-400">{{ result.groups.document.length }}</span></h2>
        </div>
        <div class="rh-card divide-y divide-ink-100">
          <RouterLink
            v-for="d in result.groups.document"
            :key="d.id"
            :to="{ name: 'portal-doc', params: { id: d.id } }"
            class="block px-5 py-4 hover:bg-paper-100/70 transition-colors group"
          >
            <div class="flex items-start gap-3">
              <span class="w-7 h-7 rounded-lg bg-brand-50 text-brand-600 grid place-items-center shrink-0">
                <KbIcon name="doc" :size="14" />
              </span>
              <div class="min-w-0 flex-1">
                <h3 class="font-medium text-ink-900 group-hover:text-brand-700 transition-colors">
                  <span class="rh-hl" v-html="d.title_html || d.title" />
                </h3>
                <p v-if="d.snippet_html" class="text-sm text-ink-500 mt-1 rh-line-clamp-2">
                  <span class="rh-hl" v-html="d.snippet_html" />
                </p>
                <p class="text-xs text-ink-400 mt-1">
                  {{ d.product_name }} · {{ d.status === 'published' ? '已发布' : '草稿' }} · 更新于 {{ d.updated_at }}
                </p>
              </div>
            </div>
          </RouterLink>
        </div>
      </section>

      <!-- 视频 -->
      <section v-if="result.groups.video.length" class="mb-8">
        <h2 class="text-[15px] font-semibold text-ink-900 mb-3 flex items-baseline gap-2">视频 <span class="rh-figure text-[12px] text-ink-400">{{ result.groups.video.length }}</span></h2>
        <div class="rh-card divide-y divide-ink-100">
          <RouterLink
            v-for="v in result.groups.video"
            :key="v.id"
            :to="{ name: 'portal-video', params: { id: v.id } }"
            class="block px-5 py-4 hover:bg-paper-100/70 transition-colors group"
          >
            <div class="flex items-start gap-3">
              <span class="w-7 h-7 rounded-lg bg-ink-100 text-ink-600 grid place-items-center shrink-0">
                <KbIcon name="play" :size="14" />
              </span>
              <div class="min-w-0 flex-1">
                <h3 class="font-medium text-ink-900 group-hover:text-brand-700 transition-colors">
                  <span class="rh-hl" v-html="v.title_html || v.title" />
                </h3>
                <p v-if="v.snippet_html" class="text-sm text-ink-500 mt-1 rh-line-clamp-2">
                  <span class="rh-hl" v-html="v.snippet_html" />
                </p>
                <p class="text-xs text-ink-400 mt-1">
                  {{ v.product_name }} · {{ v.view_count }} 次观看<template v-if="v.updated_at"> · 更新于 {{ v.updated_at }}</template>
                </p>
              </div>
            </div>
          </RouterLink>
        </div>
      </section>

      <!-- 安装包 -->
      <section v-if="result.groups.package.length" class="mb-8">
        <h2 class="text-[15px] font-semibold text-ink-900 mb-3 flex items-baseline gap-2">安装包 <span class="rh-figure text-[12px] text-ink-400">{{ result.groups.package.length }}</span></h2>
        <div class="rh-card divide-y divide-ink-100">
          <RouterLink
            v-for="k in result.groups.package"
            :key="k.id"
            :to="{ name: 'portal-packages', query: { product_id: k.product_id } }"
            class="block px-5 py-4 hover:bg-paper-100/70 transition-colors group"
          >
            <div class="flex items-start gap-3">
              <span class="w-7 h-7 rounded-lg bg-ink-100 text-ink-600 grid place-items-center shrink-0">
                <KbIcon name="box" :size="14" />
              </span>
              <div class="min-w-0 flex-1">
                <h3 class="font-medium text-ink-900 group-hover:text-brand-700 transition-colors">
                  <span class="rh-hl" v-html="k.title_html || k.title" />
                </h3>
                <p v-if="k.snippet_html" class="text-sm text-ink-500 mt-1 rh-line-clamp-2">
                  <span class="rh-hl" v-html="k.snippet_html" />
                </p>
                <p class="text-xs text-ink-400 mt-1">
                  {{ k.product_name }} · v{{ k.version }} · {{ k.platform }} · {{ k.download_count }} 次下载
                </p>
              </div>
            </div>
          </RouterLink>
        </div>
      </section>
    </template>

    <!-- 初始态 -->
    <div v-else class="rh-card p-12 text-center">
      <div class="w-12 h-12 mx-auto rounded-lg bg-paper-200 text-ink-500 grid place-items-center mb-4">
        <KbIcon name="search" :size="22" :stroke="1.8" />
      </div>
      <p class="text-ink-500">输入关键词开始搜索</p>
      <p class="text-sm text-ink-400 mt-1">支持中文关键词，至少 2 个字符</p>
    </div>
  </div>
</template>
