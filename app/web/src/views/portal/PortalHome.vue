<script setup>
/**
 * 门户首页（面向普通访客）
 *
 * 设计目标（用户反馈「让用户更直观」）：
 *   1. 第一屏就说清「我是谁 / 这里有什么 / 要不要登录」——免登录声明前置；
 *   2. 提供两条直觉路径：知道关键词 → 全站搜索；不知道点哪 → 「我要…」三个任务入口；
 *   3. 产品卡片不再只跳文档，而是把文档 / 视频 / 安装包三个入口都显式铺出来；
 *   4. 每个板块都有「这个板块是什么 + 查看全部」的说明，避免无名列表。
 *
 * 所有数据来自公开的 /portal/home，匿名可读；不依赖任何需要登录的后台接口。
 */
import { ref, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { portalApi } from '@/api';

const router = useRouter();
const data = ref(null);
const loading = ref(true);
const error = ref('');
const keyword = ref('');

const HOT_KEYWORDS = ['安装', '部署', '快速开始', '升级'];

const TASKS = computed(() => [
  {
    key: 'docs',
    icon: '📄',
    title: '查操作文档',
    desc: '按步骤照着做，带版本更新记录，可在线打印',
    count: stats.value.documents,
    unit: '篇文档',
    to: { name: 'portal-docs' },
    color: 'bg-brand-50 text-brand-600 ring-brand-100',
    cta: '浏览文档',
  },
  {
    key: 'videos',
    icon: '🎬',
    title: '看视频教程',
    desc: '跟着画面一步步操作，支持断点续播',
    count: stats.value.videos,
    unit: '个视频',
    to: { name: 'portal-videos' },
    color: 'bg-violet-50 text-violet-600 ring-violet-100',
    cta: '观看教程',
  },
  {
    key: 'packages',
    icon: '⬓',
    title: '下载安装包',
    desc: '按产品和平台挑版本，附带 SHA256 校验码',
    count: stats.value.packages,
    unit: '个安装包',
    to: { name: 'portal-packages' },
    color: 'bg-emerald-50 text-emerald-600 ring-emerald-100',
    cta: '获取安装包',
  },
]);

const stats = computed(() => {
  const s = data.value?.stats;
  if (s) return s;
  const ps = data.value?.products || [];
  return {
    products: ps.length,
    documents: ps.reduce((n, p) => n + (p.doc_count || 0), 0),
    videos: ps.reduce((n, p) => n + (p.video_count || 0), 0),
    packages: ps.reduce((n, p) => n + (p.pkg_count || 0), 0),
  };
});

async function load() {
  loading.value = true;
  error.value = '';
  try {
    data.value = await portalApi.home();
  } catch (e) {
    error.value = e.message || '加载失败';
  } finally {
    loading.value = false;
  }
}

function goSearch(q) {
  const text = String(q || '').trim();
  if (text.length < 2) return;
  keyword.value = text;
  router.push({ name: 'portal-search', query: { q: text } });
}

onMounted(load);
</script>

<template>
  <div class="max-w-7xl mx-auto px-4 lg:px-6">
    <!-- ① 免登录声明：把「要不要登录」这个疑问在第一屏就消掉 -->
    <div class="mt-5 rounded-lg bg-emerald-50 border border-emerald-200 px-4 py-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span class="font-medium text-emerald-800">👋 无需登录</span>
      <span class="text-emerald-700">文档、视频教程、安装包都可以直接浏览和下载，不必注册或申请权限。</span>
      <span class="text-emerald-600/80 text-xs">仅发布方单独标记的少量内部资料需登录。</span>
    </div>

    <!-- ② Hero + 全站搜索 -->
    <section class="py-9 lg:py-12">
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-7 lg:gap-10 items-center">
        <div class="lg:col-span-7 min-w-0">
          <span class="rh-tag bg-brand-50 text-brand-700 ring-brand-200 mb-4">统一发布出口</span>
          <h1 class="text-3xl lg:text-[40px] font-bold text-ink-900 leading-tight tracking-tight">
            找文档、看教程、下安装包，<br class="hidden sm:block" />一个入口就够了
          </h1>
          <p class="mt-4 text-[15px] leading-relaxed text-ink-500 max-w-2xl">
            各产品的操作说明、演示视频和最新版本都集中在这里，由发布方统一维护。
            你看到的永远是最新的，不用再翻网盘、群聊或旧邮件。
          </p>

          <!-- 统计数字即入口：点击直达对应列表（产品跳本页「按产品找」区域） -->
          <div class="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-ink-600">
            <a href="#products" class="rh-stat-link group">
              <strong class="text-ink-900 text-base group-hover:text-brand-700 transition-colors">{{ stats.products }}</strong> 个产品
            </a>
            <span class="text-ink-200">|</span>
            <RouterLink :to="{ name: 'portal-docs' }" class="rh-stat-link group">
              <strong class="text-ink-900 text-base group-hover:text-brand-700 transition-colors">{{ stats.documents }}</strong> 篇文档
            </RouterLink>
            <span class="text-ink-200">|</span>
            <RouterLink :to="{ name: 'portal-videos' }" class="rh-stat-link group">
              <strong class="text-ink-900 text-base group-hover:text-brand-700 transition-colors">{{ stats.videos }}</strong> 个视频
            </RouterLink>
            <span class="text-ink-200">|</span>
            <RouterLink :to="{ name: 'portal-packages' }" class="rh-stat-link group">
              <strong class="text-ink-900 text-base group-hover:text-brand-700 transition-colors">{{ stats.packages }}</strong> 个安装包
            </RouterLink>
          </div>

          <div class="mt-6 flex flex-wrap gap-2.5">
            <a href="#what-to-do" class="rh-btn-primary">看看能做什么 ↓</a>
            <a href="#products" class="rh-btn-secondary">按产品找</a>
          </div>
        </div>

        <!-- 搜索卡：不记得分类时的最短路径 -->
        <div class="lg:col-span-5 min-w-0">
          <div class="rh-card p-5 sm:p-6">
            <div class="flex items-center gap-2.5 mb-1">
              <span class="w-8 h-8 rounded-lg bg-brand-50 text-brand-600 grid place-items-center text-base shrink-0">🔍</span>
              <h2 class="text-base font-semibold text-ink-900">全站搜索</h2>
            </div>
            <p class="text-sm text-ink-500 mb-4">不记得内容放在哪个分类？直接搜关键词最快。</p>

            <form class="flex gap-2" @submit.prevent="goSearch(keyword)">
              <input
                v-model="keyword"
                type="search"
                class="rh-input min-w-0 flex-1"
                placeholder="例如：安装、部署、版本号…"
                aria-label="全站搜索关键词"
              />
              <button type="submit" class="rh-btn-primary shrink-0" :disabled="keyword.trim().length < 2">搜索</button>
            </form>

            <div class="mt-4">
              <p class="text-xs text-ink-400 mb-2">大家常搜：</p>
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="k in HOT_KEYWORDS"
                  :key="k"
                  class="rh-tag bg-ink-50 text-ink-600 ring-ink-200 hover:bg-brand-50 hover:text-brand-700 hover:ring-brand-200 transition-colors"
                  @click="goSearch(k)"
                >
                  {{ k }}
                </button>
              </div>
            </div>

            <p class="mt-4 pt-3 border-t border-ink-100 text-xs text-ink-400">
              一次覆盖 文档 / 视频教程 / 安装包 三类内容
            </p>
          </div>
        </div>
      </div>
    </section>

    <!-- 加载中 -->
    <div v-if="loading" class="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 pb-10">
      <div v-for="i in 3" :key="i" class="rh-card p-5 animate-pulse min-w-0">
        <div class="h-9 w-9 rounded-xl bg-ink-100 mb-4" />
        <div class="h-4 w-2/3 bg-ink-100 rounded mb-2.5" />
        <div class="h-3 w-full bg-ink-100 rounded mb-1.5" />
        <div class="h-3 w-4/5 bg-ink-100 rounded" />
      </div>
    </div>

    <!-- 错误 -->
    <div v-else-if="error" class="rh-card p-8 text-center mb-10">
      <p class="text-ink-500 mb-4">⚠ {{ error }}</p>
      <button class="rh-btn-secondary" @click="load">重试</button>
    </div>

    <template v-else-if="data">
      <!-- ③ 「我要…」任务入口：按用户意图而不是内部 taxonomy 组织 -->
      <section id="what-to-do" class="pb-12 scroll-mt-20">
        <div class="mb-4">
          <h2 class="text-lg font-semibold text-ink-900">你要做什么？</h2>
          <p class="text-sm text-ink-500 mt-1">点一下就到对应内容，全部无需登录。</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <RouterLink
            v-for="t in TASKS"
            :key="t.key"
            :to="t.to"
            class="rh-card rh-card-hover p-5 group flex flex-col min-w-0"
          >
            <div class="flex items-start justify-between gap-3">
              <span class="w-11 h-11 rounded-xl grid place-items-center text-xl shrink-0 ring-1 ring-inset" :class="t.color">
                {{ t.icon }}
              </span>
              <span class="text-xs text-ink-400 pt-1 shrink-0">{{ t.count }} {{ t.unit }}</span>
            </div>
            <h3 class="mt-4 font-semibold text-ink-900 group-hover:text-brand-700 transition-colors">{{ t.title }}</h3>
            <p class="text-sm text-ink-500 mt-1.5 leading-relaxed flex-1">{{ t.desc }}</p>
            <div class="mt-4 pt-3 border-t border-ink-100 flex items-center justify-between text-sm font-medium text-brand-600">
              <span>{{ t.cta }}</span>
              <span class="group-hover:translate-x-0.5 transition-transform">→</span>
            </div>
          </RouterLink>
        </div>
      </section>

      <!-- ④ 按产品找：一个产品卡片同时给出三类内容的入口 -->
      <section id="products" class="pb-12 scroll-mt-20">
        <div class="flex items-baseline justify-between mb-4 gap-3 flex-wrap">
          <div>
            <h2 class="text-lg font-semibold text-ink-900">按产品找</h2>
            <p class="text-sm text-ink-500 mt-1">知道用的是哪个产品，就从这里进去。</p>
          </div>
          <span class="text-sm text-ink-400">共 {{ data.products.length }} 个产品</span>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div v-for="p in data.products" :key="p.id" class="rh-card p-5 flex flex-col min-w-0">
            <div class="flex items-start gap-3.5 min-w-0">
              <div class="w-10 h-10 rounded-xl bg-brand-50 text-brand-600 grid place-items-center text-lg shrink-0">
                {{ p.icon }}
              </div>
              <div class="min-w-0 flex-1">
                <RouterLink
                  :to="{ name: 'portal-docs', query: { product_id: p.id } }"
                  class="font-semibold text-ink-900 hover:text-brand-700 transition-colors truncate block"
                >
                  {{ p.name }}
                </RouterLink>
                <p class="text-sm text-ink-500 mt-0.5 rh-line-clamp-2">{{ p.description }}</p>
              </div>
            </div>
            <div class="mt-4 pt-3.5 border-t border-ink-100 grid grid-cols-3 gap-1.5">
              <RouterLink
                :to="{ name: 'portal-docs', query: { product_id: p.id } }"
                class="rounded-md bg-ink-50 hover:bg-brand-50 hover:text-brand-700 px-1 py-1.5 text-center text-xs text-ink-600 transition-colors truncate"
              >
                📄 文档 {{ p.doc_count }}
              </RouterLink>
              <RouterLink
                :to="{ name: 'portal-videos', query: { product_id: p.id } }"
                class="rounded-md bg-ink-50 hover:bg-brand-50 hover:text-brand-700 px-1 py-1.5 text-center text-xs text-ink-600 transition-colors truncate"
              >
                ▶ 视频 {{ p.video_count }}
              </RouterLink>
              <RouterLink
                :to="{ name: 'portal-packages', query: { product_id: p.id } }"
                class="rounded-md bg-ink-50 hover:bg-brand-50 hover:text-brand-700 px-1 py-1.5 text-center text-xs text-ink-600 transition-colors truncate"
              >
                ⬓ 安装包 {{ p.pkg_count }}
              </RouterLink>
            </div>
          </div>
        </div>
      </section>

      <!-- ⑤ 最近更新 / 大家在看 -->
      <section class="pb-12">
        <div class="mb-4">
          <h2 class="text-lg font-semibold text-ink-900">最近更新 &amp; 大家在看</h2>
          <p class="text-sm text-ink-500 mt-1">内容由发布方统一维护，点击即可直接阅读，无需登录。</p>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <!-- 最新文档 -->
          <div class="lg:col-span-2 min-w-0">
            <div class="flex items-baseline justify-between mb-3 gap-2">
              <h3 class="text-base font-medium text-ink-800">📄 最新文档</h3>
              <RouterLink :to="{ name: 'portal-docs' }" class="text-sm text-brand-600 hover:text-brand-700 shrink-0">
                全部文档 →
              </RouterLink>
            </div>
            <div class="rh-card divide-y divide-ink-100">
              <RouterLink
                v-for="d in data.latestDocs"
                :key="d.id"
                :to="{ name: 'portal-doc', params: { id: d.id } }"
                class="flex items-start gap-3.5 px-4 sm:px-5 py-4 hover:bg-ink-50/70 transition-colors group min-w-0"
              >
                <div class="w-8 h-8 rounded-lg bg-ink-100 text-ink-500 grid place-items-center text-sm shrink-0">📄</div>
                <div class="min-w-0 flex-1">
                  <h3 class="font-medium text-ink-900 group-hover:text-brand-700 transition-colors truncate">
                    {{ d.title }}
                  </h3>
                  <p class="text-sm text-ink-500 mt-0.5 rh-line-clamp-2">{{ d.summary }}</p>
                  <p class="text-xs text-ink-400 mt-1.5 truncate">
                    {{ d.product_icon }} {{ d.product_name }} · {{ d.view_count }} 次浏览 · {{ d.updated_at }}
                  </p>
                </div>
              </RouterLink>
              <p v-if="!data.latestDocs.length" class="px-5 py-10 text-center text-sm text-ink-400">
                暂无已发布文档
              </p>
            </div>
          </div>

          <!-- 侧栏 -->
          <div class="space-y-6 min-w-0">
            <div>
              <h3 class="text-base font-medium text-ink-800 mb-3">🔥 热门文档</h3>
              <div class="rh-card divide-y divide-ink-100">
                <RouterLink
                  v-for="(d, i) in data.hotDocs"
                  :key="d.id"
                  :to="{ name: 'portal-doc', params: { id: d.id } }"
                  class="flex items-center gap-3 px-4 py-3 hover:bg-ink-50/70 transition-colors group min-w-0"
                >
                  <span
                    class="w-5 h-5 rounded grid place-items-center text-[11px] font-semibold shrink-0"
                    :class="i < 3 ? 'bg-brand-600 text-white' : 'bg-ink-100 text-ink-500'"
                  >
                    {{ i + 1 }}
                  </span>
                  <span class="text-sm text-ink-700 group-hover:text-brand-700 truncate flex-1 min-w-0">{{ d.title }}</span>
                  <span class="text-xs text-ink-400 shrink-0">{{ d.view_count }}</span>
                </RouterLink>
                <p v-if="!data.hotDocs.length" class="px-4 py-8 text-center text-sm text-ink-400">暂无数据</p>
              </div>
            </div>

            <div>
              <div class="flex items-baseline justify-between mb-3 gap-2">
                <h3 class="text-base font-medium text-ink-800">⬓ 最新安装包</h3>
                <RouterLink :to="{ name: 'portal-packages' }" class="text-sm text-brand-600 hover:text-brand-700 shrink-0">
                  全部 →
                </RouterLink>
              </div>
              <div class="rh-card divide-y divide-ink-100">
                <RouterLink
                  v-for="k in data.latestPackages"
                  :key="k.id"
                  :to="{ name: 'portal-packages', query: { product_id: k.product_id } }"
                  class="block px-4 py-3.5 hover:bg-ink-50/70 transition-colors group min-w-0"
                >
                  <div class="flex items-center justify-between gap-2 min-w-0">
                    <p class="text-sm font-medium text-ink-800 group-hover:text-brand-700 truncate min-w-0">
                      {{ k.name }}
                    </p>
                    <span class="rh-tag bg-ink-100 text-ink-600 ring-ink-200 shrink-0">v{{ k.version }}</span>
                  </div>
                  <p class="text-xs text-ink-400 mt-1 truncate">
                    {{ k.product_icon }} {{ k.product_name }} · {{ k.file_size_text }} · 下载 {{ k.download_count }} 次
                  </p>
                </RouterLink>
                <p v-if="!data.latestPackages.length" class="px-4 py-8 text-center text-sm text-ink-400">
                  暂无安装包
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- ⑥ 视频教程 -->
      <section v-if="data.latestVideos.length" class="pb-12">
        <div class="flex items-baseline justify-between mb-4 gap-2">
          <div>
            <h2 class="text-lg font-semibold text-ink-900">🎬 视频教程</h2>
            <p class="text-sm text-ink-500 mt-1">跟着画面操作，适合第一次上手。</p>
          </div>
          <RouterLink :to="{ name: 'portal-videos' }" class="text-sm text-brand-600 hover:text-brand-700 shrink-0">
            全部视频 →
          </RouterLink>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <RouterLink
            v-for="v in data.latestVideos"
            :key="v.id"
            :to="{ name: 'portal-video', params: { id: v.id } }"
            class="rh-card rh-card-hover overflow-hidden group min-w-0"
          >
            <div class="aspect-video bg-ink-900 grid place-items-center relative">
              <span class="w-12 h-12 rounded-full bg-white/20 backdrop-blur grid place-items-center text-white text-lg group-hover:bg-brand-600 transition-colors">
                ▶
              </span>
            </div>
            <div class="p-4 min-w-0">
              <h3 class="font-medium text-ink-900 group-hover:text-brand-700 transition-colors rh-line-clamp-2">
                {{ v.title }}
              </h3>
              <p class="text-xs text-ink-400 mt-1.5 truncate">
                {{ v.product_icon }} {{ v.product_name }} · {{ v.view_count }} 次观看 · {{ v.updated_at }}
              </p>
            </div>
          </RouterLink>
        </div>
      </section>

      <!-- ⑦ 兜底引导 -->
      <section class="pb-12">
        <div class="rh-card p-5 sm:p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div class="min-w-0">
            <h2 class="text-base font-semibold text-ink-900">没找到想要的？</h2>
            <p class="text-sm text-ink-500 mt-1">试试全站搜索，或直接按分类浏览全部内容。</p>
          </div>
          <div class="flex flex-wrap gap-2 shrink-0">
            <RouterLink :to="{ name: 'portal-search' }" class="rh-btn-primary rh-btn-sm">全站搜索</RouterLink>
            <RouterLink :to="{ name: 'portal-docs' }" class="rh-btn-secondary rh-btn-sm">全部文档</RouterLink>
            <RouterLink :to="{ name: 'portal-packages' }" class="rh-btn-secondary rh-btn-sm">全部安装包</RouterLink>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>
