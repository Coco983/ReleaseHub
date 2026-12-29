<script setup>
/**
 * 门户首页（面向普通访客）
 *
 * 信息架构（自上而下 5 段，比原来少 3 段，避免「模块清单」感）：
 *   ① 封面 Hero：我是谁 / 这里有什么 / 要不要登录 —— 一屏答完，搜索是主操作
 *   ② 三种取用方式：文档 / 视频 / 安装包，按「意图」而非内部 taxonomy 分
 *   ③ 按产品找：目录式索引行，一眼扫完所有产品线
 *   ④ 最近更新 + 侧栏榜单：内容活跃度证据
 *   ⑤ 视频教程
 * 兜底引导压成一行文字，不再单独占一块卡片。
 *
 * 视觉：Paper & Pine。Hero 用墨绿深色（全站唯一的大色块，充当「封面」），
 * 其余全部暖白纸面 —— 深浅交替形成阅读节奏，而不是一整页浅灰卡片墙。
 *
 * 所有数据来自公开的 /portal/home，匿名可读；不依赖任何需要登录的后台接口。
 */
import { ref, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { portalApi } from '@/api';
import KbIcon from '@/components/kb/KbIcon.vue';

const router = useRouter();
const data = ref(null);
const loading = ref(true);
const error = ref('');
const keyword = ref('');

const HOT_KEYWORDS = ['安装', '部署', '快速开始', '升级'];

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

const TASKS = computed(() => [
  {
    key: 'docs',
    icon: 'doc',
    title: '查操作文档',
    desc: '按步骤照着做，带版本更新记录',
    count: stats.value.documents,
    unit: '篇',
    to: { name: 'portal-docs' },
    cta: '浏览文档',
  },
  {
    key: 'videos',
    icon: 'video',
    title: '看视频教程',
    desc: '跟着画面操作，支持断点续播',
    count: stats.value.videos,
    unit: '个',
    to: { name: 'portal-videos' },
    cta: '观看教程',
  },
  {
    key: 'packages',
    icon: 'box',
    title: '下载安装包',
    desc: '按产品与平台挑版本，附 SHA256 校验',
    count: stats.value.packages,
    unit: '个',
    to: { name: 'portal-packages' },
    cta: '获取安装包',
  },
]);

/** 从 "2026-12-16 12:35:42" 取出 "12-16"，用于列表左侧的日期栏 */
function md(s) {
  const str = String(s || '');
  const m = str.match(/\d{4}-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}` : '—';
}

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
  <div>
    <!-- ============================================================
         ① 封面 Hero
         ============================================================ -->
    <section class="relative bg-brand-900 text-paper-50 overflow-hidden">
      <!-- 一层极淡的斜向光晕，给纯色块一点空气感（不做花哨渐变球） -->
      <div
        class="pointer-events-none absolute -top-40 -right-20 w-[560px] h-[560px] rounded-full
               bg-brand-700/30 blur-[120px]"
        aria-hidden="true"
      />
      <div class="relative max-w-[1320px] mx-auto px-4 lg:px-8 pt-14 pb-20 lg:pt-20 lg:pb-24">
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14 items-start">
          <!-- 左：标题 + 搜索 -->
          <div class="lg:col-span-7 min-w-0">
            <div class="flex items-center gap-2.5">
              <span class="w-6 h-px bg-brand-300/70" />
              <span class="text-2xs font-semibold uppercase tracking-label text-brand-300">
                统一发布出口 · 免登录
              </span>
            </div>

            <h1 class="mt-5 text-[32px] sm:text-[40px] lg:text-[46px] font-bold leading-[1.18] tracking-tightest">
              找文档、看教程、下安装包
              <br class="hidden sm:block" />
              <span class="text-brand-300">一个入口</span>就够了
            </h1>

            <p class="mt-5 text-[15px] leading-relaxed text-brand-100/75 max-w-xl">
              各产品的操作说明、演示视频与最新版本集中在这里，由发布方统一维护。
              你看到的就是最新版，不用再翻网盘、群聊或旧邮件。
            </p>

            <!-- 主操作：搜索 —— 白底大框，是全站最高优先级的输入 -->
            <form class="mt-8 flex flex-col sm:flex-row gap-2 max-w-xl" @submit.prevent="goSearch(keyword)">
              <div class="relative flex-1 min-w-0">
                <span class="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none">
                  <KbIcon name="search" :size="17" />
                </span>
                <input
                  v-model="keyword"
                  type="search"
                  class="w-full h-11 rounded-md bg-white text-ink-900 text-sm pl-10 pr-3
                         placeholder:text-ink-400 border border-transparent
                         focus:outline-none focus:ring-[3px] focus:ring-brand-300/40"
                  placeholder="搜文档、视频、安装包，例如「安装」「部署」"
                  aria-label="全站搜索关键词"
                />
              </div>
              <!-- 禁用态不用 opacity：半透明白字压在墨绿上会变成灰绿，像坏掉了。
                   改成「凹陷的浅色块 + 40% 白字」，一眼能看出是「还没输入」而不是「按钮坏了」。 -->
              <button
                type="submit"
                class="h-11 px-6 rounded-md text-sm font-medium shrink-0 transition-colors
                       bg-brand-500 text-white hover:bg-brand-400
                       disabled:bg-white/10 disabled:text-white/55 disabled:hover:bg-white/10"
                :disabled="keyword.trim().length < 2"
              >
                搜索
              </button>
            </form>

            <div class="mt-3.5 flex flex-wrap items-center gap-2">
              <span class="text-2xs text-brand-300/60">常搜</span>
              <button
                v-for="k in HOT_KEYWORDS"
                :key="k"
                class="rounded px-2 py-0.5 text-2xs text-brand-100/80 border border-white/15
                       hover:bg-white/10 hover:text-white transition-colors"
                @click="goSearch(k)"
              >
                {{ k }}
              </button>
            </div>
          </div>

          <!-- 右：内容索引（统计即入口） -->
          <div class="lg:col-span-5 lg:pl-10 lg:border-l lg:border-white/10 min-w-0">
            <p class="text-2xs font-semibold uppercase tracking-label text-brand-300/60">Index · 内容索引</p>

            <div class="mt-5 grid grid-cols-2 gap-x-6 gap-y-7">
              <RouterLink :to="{ name: 'portal-docs' }" class="group">
                <p class="rh-figure text-[34px] text-paper-50 group-hover:text-brand-300 transition-colors">
                  {{ stats.documents }}
                </p>
                <p class="mt-1.5 text-[12.5px] text-brand-100/70 flex items-center gap-1">
                  篇操作文档
                  <KbIcon name="chevron" :size="11" class="opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all" />
                </p>
              </RouterLink>

              <RouterLink :to="{ name: 'portal-videos' }" class="group">
                <p class="rh-figure text-[34px] text-paper-50 group-hover:text-brand-300 transition-colors">
                  {{ stats.videos }}
                </p>
                <p class="mt-1.5 text-[12.5px] text-brand-100/70 flex items-center gap-1">
                  个视频教程
                  <KbIcon name="chevron" :size="11" class="opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all" />
                </p>
              </RouterLink>

              <RouterLink :to="{ name: 'portal-packages' }" class="group">
                <p class="rh-figure text-[34px] text-paper-50 group-hover:text-brand-300 transition-colors">
                  {{ stats.packages }}
                </p>
                <p class="mt-1.5 text-[12.5px] text-brand-100/70 flex items-center gap-1">
                  个安装包
                  <KbIcon name="chevron" :size="11" class="opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all" />
                </p>
              </RouterLink>

              <a href="#products" class="group">
                <p class="rh-figure text-[34px] text-paper-50 group-hover:text-brand-300 transition-colors">
                  {{ stats.products }}
                </p>
                <p class="mt-1.5 text-[12.5px] text-brand-100/70 flex items-center gap-1">
                  条产品线
                  <KbIcon name="chevron" :size="11" class="opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all" />
                </p>
              </a>
            </div>

            <div class="mt-8 pt-5 border-t border-white/10">
              <p class="text-[12.5px] leading-relaxed text-brand-100/60">
                <span class="inline-flex items-center gap-1.5 font-medium text-brand-300">
                  <span class="w-1.5 h-1.5 rounded-full bg-brand-300" />无需登录
                </span>
                <br />
                文档、视频、安装包均可直接浏览与下载。只有发布方单独标记的内部资料才需登录。
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- ============================================================
         ② 三种取用方式（上浮压在 Hero 底边上）
         ============================================================ -->
    <section class="relative z-10 max-w-[1320px] mx-auto px-4 lg:px-8 -mt-11">
      <div v-if="loading" class="grid sm:grid-cols-3 gap-4">
        <div v-for="i in 3" :key="i" class="bg-white rounded-lg border border-ink-200/80 shadow-lift p-5 animate-pulse">
          <div class="h-8 w-10 rounded bg-ink-100 mb-4" />
          <div class="h-4 w-1/2 bg-ink-100 rounded mb-2" />
          <div class="h-3 w-4/5 bg-ink-100 rounded" />
        </div>
      </div>

      <div v-else-if="error" class="bg-white rounded-lg border border-ink-200 shadow-lift p-8 text-center">
        <p class="text-ink-500 mb-4">⚠ {{ error }}</p>
        <button class="rh-btn-secondary" @click="load">重试</button>
      </div>

      <div v-else class="grid sm:grid-cols-3 gap-4">
        <RouterLink
          v-for="(t, i) in TASKS"
          :key="t.key"
          :to="t.to"
          class="group bg-white rounded-lg border border-ink-200/80 shadow-lift p-5 flex flex-col
                 hover:border-brand-300 transition-colors"
        >
          <div class="flex items-start justify-between">
            <span class="w-9 h-9 rounded-md bg-brand-50 text-brand-700 grid place-items-center">
              <KbIcon :name="t.icon" :size="17" />
            </span>
            <span class="text-2xs text-ink-400 tracking-label uppercase pt-1">0{{ i + 1 }}</span>
          </div>

          <h3 class="mt-4 text-[15px] font-semibold text-ink-900 flex items-baseline gap-1.5">
            {{ t.title }}
            <span class="rh-figure text-[13px] text-ink-400">{{ t.count }}</span>
            <span class="text-2xs text-ink-400 font-normal">{{ t.unit }}</span>
          </h3>
          <p class="mt-1 text-[13px] leading-relaxed text-ink-500 flex-1">{{ t.desc }}</p>

          <div class="mt-4 pt-3 border-t border-ink-100 flex items-center justify-between">
            <span class="text-[13px] font-medium text-brand-700">{{ t.cta }}</span>
            <span class="text-brand-700 group-hover:translate-x-0.5 transition-transform">
              <KbIcon name="chevron" :size="14" />
            </span>
          </div>
        </RouterLink>
      </div>
    </section>

    <template v-if="!loading && !error && data">
      <!-- ============================================================
           ③ 按产品找（目录式索引行）
           ============================================================ -->
      <section id="products" class="max-w-[1320px] mx-auto px-4 lg:px-8 mt-16 scroll-mt-24">
        <header class="flex items-end justify-between gap-4 border-b border-ink-300/70 pb-3">
          <div>
            <p class="rh-eyebrow">Products · {{ String(data.products.length).padStart(2, '0') }}</p>
            <h2 class="mt-1 text-[21px] font-semibold text-ink-900 tracking-tight">按产品找</h2>
          </div>
          <p class="hidden sm:block text-[13px] text-ink-500 pb-0.5">知道用的是哪个产品，就从这里进去</p>
        </header>

        <div class="divide-y divide-ink-100">
          <div
            v-for="p in data.products"
            :key="p.id"
            class="grid grid-cols-1 md:grid-cols-12 items-center gap-3 md:gap-5 py-4 -mx-3 px-3
                   rounded-md group transition-colors hover:bg-paper-200/40"
          >
            <div class="md:col-span-7 flex items-center gap-3.5 min-w-0">
              <span class="w-9 h-9 rounded-md bg-paper-200 grid place-items-center text-[16px] shrink-0">
                {{ p.icon }}
              </span>
              <div class="min-w-0">
                <RouterLink
                  :to="{ name: 'portal-docs', query: { product_id: p.id } }"
                  class="text-[14.5px] font-semibold text-ink-900 hover:text-brand-700 transition-colors truncate block"
                >
                  {{ p.name }}
                </RouterLink>
                <p class="text-[13px] text-ink-500 mt-0.5 truncate">{{ p.description }}</p>
              </div>
            </div>

            <div class="md:col-span-5 flex items-center gap-2 md:justify-end flex-wrap pl-[50px] md:pl-0">
              <RouterLink
                :to="{ name: 'portal-docs', query: { product_id: p.id } }"
                class="inline-flex items-center gap-1.5 rounded border border-ink-200 px-2.5 py-1 text-xs
                       text-ink-600 hover:border-brand-300 hover:bg-brand-50 hover:text-brand-700 transition-colors"
              >
                <KbIcon name="doc" :size="12" />文档
                <span class="rh-figure text-[12px]">{{ p.doc_count }}</span>
              </RouterLink>
              <RouterLink
                :to="{ name: 'portal-videos', query: { product_id: p.id } }"
                class="inline-flex items-center gap-1.5 rounded border border-ink-200 px-2.5 py-1 text-xs
                       text-ink-600 hover:border-brand-300 hover:bg-brand-50 hover:text-brand-700 transition-colors"
              >
                <KbIcon name="video" :size="12" />视频
                <span class="rh-figure text-[12px]">{{ p.video_count }}</span>
              </RouterLink>
              <RouterLink
                :to="{ name: 'portal-packages', query: { product_id: p.id } }"
                class="inline-flex items-center gap-1.5 rounded border border-ink-200 px-2.5 py-1 text-xs
                       text-ink-600 hover:border-brand-300 hover:bg-brand-50 hover:text-brand-700 transition-colors"
              >
                <KbIcon name="box" :size="12" />安装包
                <span class="rh-figure text-[12px]">{{ p.pkg_count }}</span>
              </RouterLink>
            </div>
          </div>
        </div>
      </section>

      <!-- ============================================================
           ④ 最近更新 + 榜单
           ============================================================ -->
      <section class="max-w-[1320px] mx-auto px-4 lg:px-8 mt-16">
        <header class="flex items-end justify-between gap-4 border-b border-ink-300/70 pb-3">
          <div>
            <p class="rh-eyebrow">Changelog · 最近更新</p>
            <h2 class="mt-1 text-[21px] font-semibold text-ink-900 tracking-tight">最新发布的内容</h2>
          </div>
          <RouterLink :to="{ name: 'portal-docs' }" class="group inline-flex items-center gap-0.5 text-[13px] text-brand-700 hover:underline pb-0.5 shrink-0">
            全部文档<KbIcon name="chevron" :size="12" class="transition-transform group-hover:translate-x-0.5" />
          </RouterLink>
        </header>

        <div class="grid grid-cols-1 lg:grid-cols-3 gap-8 lg:gap-10 mt-2">
          <!-- 左：文档流（左侧日期栏） -->
          <div class="lg:col-span-2 min-w-0">
            <div class="divide-y divide-ink-100">
              <RouterLink
                v-for="d in data.latestDocs"
                :key="d.id"
                :to="{ name: 'portal-doc', params: { id: d.id } }"
                class="flex gap-4 py-4 group"
              >
                <div class="w-12 shrink-0 pt-0.5">
                  <p class="rh-figure text-[14px] text-ink-700">{{ md(d.updated_at) }}</p>
                  <p class="text-[10.5px] text-ink-400 mt-1 tracking-wide">更新</p>
                </div>
                <div class="min-w-0 flex-1 border-l border-ink-200 pl-4 group-hover:border-brand-300 transition-colors">
                  <h3 class="text-[14.5px] font-semibold text-ink-900 group-hover:text-brand-700 transition-colors leading-snug">
                    {{ d.title }}
                  </h3>
                  <p class="text-[13px] text-ink-500 mt-1 leading-relaxed rh-line-clamp-2">{{ d.summary }}</p>
                  <p class="text-2xs text-ink-400 mt-1.5 flex items-center gap-1.5">
                    <span>{{ d.product_icon }} {{ d.product_name }}</span>
                    <span class="text-ink-300">·</span>
                    <span class="rh-figure">{{ d.view_count }}</span> 次浏览
                    <span class="text-ink-300">·</span>
                    <span>v{{ d.current_version }}</span>
                  </p>
                </div>
              </RouterLink>
              <p v-if="!data.latestDocs.length" class="py-12 text-center text-sm text-ink-400">暂无已发布文档</p>
            </div>
          </div>

          <!-- 右：榜单 -->
          <div class="min-w-0 space-y-9">
            <div>
              <div class="flex items-baseline justify-between border-b border-ink-300/70 pb-2.5">
                <h3 class="text-[13px] font-semibold text-ink-900 tracking-wide">热门文档</h3>
                <span class="text-2xs text-ink-400 uppercase tracking-label">Top 5</span>
              </div>
              <ol class="mt-1">
                <li v-for="(d, i) in data.hotDocs" :key="d.id">
                  <RouterLink
                    :to="{ name: 'portal-doc', params: { id: d.id } }"
                    class="flex items-baseline gap-3 py-2.5 group"
                  >
                    <span
                      class="rh-figure text-[13px] w-4 shrink-0"
                      :class="i === 0 ? 'text-clay-600' : 'text-ink-400'"
                    >
                      {{ i + 1 }}
                    </span>
                    <span class="flex-1 min-w-0 text-[13px] text-ink-700 group-hover:text-brand-700 truncate transition-colors">
                      {{ d.title }}
                    </span>
                    <span class="rh-figure text-[11.5px] text-ink-400 shrink-0">{{ d.view_count }}</span>
                  </RouterLink>
                </li>
                <li v-if="!data.hotDocs.length" class="py-6 text-center text-sm text-ink-400">暂无数据</li>
              </ol>
            </div>

            <div>
              <div class="flex items-baseline justify-between border-b border-ink-300/70 pb-2.5">
                <h3 class="text-[13px] font-semibold text-ink-900 tracking-wide">最新安装包</h3>
                <RouterLink :to="{ name: 'portal-packages' }" class="group inline-flex items-center gap-0.5 text-2xs text-brand-700 hover:underline">
                  全部<KbIcon name="chevron" :size="10" class="transition-transform group-hover:translate-x-0.5" />
                </RouterLink>
              </div>
              <ul class="mt-1">
                <li v-for="k in data.latestPackages" :key="k.id">
                  <RouterLink
                    :to="{ name: 'portal-packages', query: { product_id: k.product_id } }"
                    class="block py-2.5 group"
                  >
                    <div class="flex items-center justify-between gap-2 min-w-0">
                      <p class="text-[13px] text-ink-700 group-hover:text-brand-700 truncate transition-colors">
                        {{ k.name }}
                      </p>
                      <span class="rh-figure text-[11.5px] text-ink-500 shrink-0">v{{ k.version }}</span>
                    </div>
                    <p class="text-2xs text-ink-400 mt-0.5 truncate">
                      {{ k.product_icon }} {{ k.product_name }} · {{ k.file_size_text }} ·
                      <span class="rh-figure">{{ k.download_count }}</span> 次下载
                    </p>
                  </RouterLink>
                </li>
                <li v-if="!data.latestPackages.length" class="py-6 text-center text-sm text-ink-400">暂无安装包</li>
              </ul>
            </div>
          </div>
        </div>
      </section>

      <!-- ============================================================
           ⑤ 视频教程
           ============================================================ -->
      <section v-if="data.latestVideos.length" class="max-w-[1320px] mx-auto px-4 lg:px-8 mt-16">
        <header class="flex items-end justify-between gap-4 border-b border-ink-300/70 pb-3">
          <div>
            <p class="rh-eyebrow">Screencast · 共 {{ data.latestVideos.length }} 个</p>
            <h2 class="mt-1 text-[21px] font-semibold text-ink-900 tracking-tight">跟着画面操作</h2>
          </div>
          <RouterLink :to="{ name: 'portal-videos' }" class="group inline-flex items-center gap-0.5 text-[13px] text-brand-700 hover:underline pb-0.5 shrink-0">
            全部视频<KbIcon name="chevron" :size="12" class="transition-transform group-hover:translate-x-0.5" />
          </RouterLink>
        </header>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 mt-6">
          <RouterLink
            v-for="v in data.latestVideos"
            :key="v.id"
            :to="{ name: 'portal-video', params: { id: v.id } }"
            class="group min-w-0"
          >
            <div
              class="aspect-video rounded-lg relative overflow-hidden ring-1 ring-inset ring-white/5
                     bg-gradient-to-br from-brand-800 via-brand-900 to-ink-950"
            >
              <img
                v-if="v.cover"
                :src="v.cover"
                :alt="v.title"
                class="absolute inset-0 w-full h-full object-cover opacity-90 group-hover:opacity-100
                       group-hover:scale-[1.02] transition-all duration-300"
                loading="lazy"
              />
              <!-- 无封面：用产品 emoji 做大号水印，避免一排纯黑空块 -->
              <span
                v-else
                class="absolute -right-2 -bottom-4 text-[76px] leading-none opacity-[0.13] select-none"
                aria-hidden="true"
              >{{ v.product_icon }}</span>

              <span class="absolute inset-0 grid place-items-center">
                <span
                  class="w-11 h-11 rounded-full bg-white/10 backdrop-blur grid place-items-center text-paper-50
                         ring-1 ring-white/25 group-hover:bg-brand-600 group-hover:ring-brand-400 transition-all"
                >
                  <KbIcon name="play" :size="17" />
                </span>
              </span>
            </div>
            <h3 class="mt-3 text-[14px] font-medium text-ink-900 group-hover:text-brand-700 transition-colors rh-line-clamp-2 leading-snug">
              {{ v.title }}
            </h3>
            <p class="text-2xs text-ink-400 mt-1.5 truncate">
              {{ v.product_icon }} {{ v.product_name }} ·
              <span class="rh-figure">{{ v.view_count }}</span> 次观看 · {{ md(v.updated_at) }}
            </p>
          </RouterLink>
        </div>
      </section>

      <!-- ============================================================
           兜底：一行文字 + 两个链接，不再占一整块卡片
           ============================================================ -->
      <section class="max-w-[1320px] mx-auto px-4 lg:px-8 mt-14">
        <div class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3
                    border-t border-ink-200 pt-6">
          <p class="text-[13px] text-ink-500">
            没找到想要的？试试全站搜索，或按分类把全部内容过一遍。
          </p>
          <div class="flex items-center gap-4 shrink-0">
            <RouterLink :to="{ name: 'portal-search' }" class="text-[13px] font-medium text-brand-700 hover:underline">
              全站搜索
            </RouterLink>
            <RouterLink :to="{ name: 'portal-docs' }" class="text-[13px] text-ink-600 hover:text-brand-700 hover:underline">
              全部文档
            </RouterLink>
            <RouterLink :to="{ name: 'portal-packages' }" class="text-[13px] text-ink-600 hover:text-brand-700 hover:underline">
              全部安装包
            </RouterLink>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>
