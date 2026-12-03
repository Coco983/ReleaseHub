<script setup>
/**
 * 门户安装包列表：版本卡片 + 签名下载 + 校验码展示
 */
import { ref, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import { portalApi, packageApi } from '@/api';
import { toastSuccess, toastError } from '@/composables/useToast';

const route = useRoute();

const list = ref([]);
const products = ref([]);
const loading = ref(true);
const productId = ref(route.query.product_id || '');
const platform = ref('');
const downloading = ref(null);

const PLATFORM_LABELS = {
  win: 'Windows', mac: 'macOS', linux: 'Linux',
  android: 'Android', ios: 'iOS', web: 'Web',
};
const CHANNEL_LABELS = { stable: '正式', beta: '灰度', partner: '合作方' };

async function load() {
  loading.value = true;
  try {
    const res = await portalApi.packages({
      product_id: productId.value || undefined,
      platform: platform.value || undefined,
      page: 1,
      pageSize: 100,
    });
    list.value = res.list;
  } catch (e) {
    console.error(e);
    list.value = [];
  } finally {
    loading.value = false;
  }
}

async function download(pkg) {
  downloading.value = pkg.id;
  try {
    // CR-008：下载不再要求填写邮箱，直接换取一次性签名链接
    const ticket = await packageApi.downloadTicket(pkg.id);
    const url = `${window.location.origin}${ticket.downloadUrl}`;
    window.open(url, '_blank');
    toastSuccess('下载已开始，链接 15 分钟内有效');
  } catch (e) {
    toastError(e.message || '生成下载链接失败');
  } finally {
    downloading.value = null;
  }
}

function copy(text) {
  navigator.clipboard?.writeText(text);
  toastSuccess('已复制到剪贴板');
}

onMounted(async () => {
  try {
    products.value = await portalApi.products();
  } catch {
    /* 忽略 */
  }
  load();
});

watch([productId, platform], load);
</script>

<template>
  <div class="max-w-7xl mx-auto px-4 lg:px-6 py-8">
    <div class="mb-6">
      <h1 class="text-2xl font-bold text-ink-900">安装文件</h1>
      <p class="text-sm text-ink-500 mt-1.5">共 {{ list.length }} 个版本 · 下载无需登录或填写信息，下载前可核对校验码</p>
    </div>

    <!-- 筛选 -->
    <div class="rh-card p-4 mb-6 flex flex-col lg:flex-row gap-3">
      <div class="flex flex-wrap gap-2">
        <button
          class="rh-btn-sm rounded-lg border px-3 py-1.5 transition-colors"
          :class="!productId ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-ink-600 border-ink-300 hover:bg-ink-50'"
          @click="productId = ''"
        >
          全部产品
        </button>
        <button
          v-for="p in products"
          :key="p.id"
          class="rh-btn-sm rounded-lg border px-3 py-1.5 transition-colors"
          :class="String(productId) === String(p.id) ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-ink-600 border-ink-300 hover:bg-ink-50'"
          @click="productId = p.id"
        >
          {{ p.icon }} {{ p.name }}
        </button>
      </div>
      <div class="flex-1" />
      <select v-model="platform" class="rh-select lg:max-w-40">
        <option value="">全部平台</option>
        <option v-for="(label, key) in PLATFORM_LABELS" :key="key" :value="key">{{ label }}</option>
      </select>
    </div>

    <!-- 加载中 -->
    <div v-if="loading" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <div v-for="i in 6" :key="i" class="rh-card p-5 animate-pulse space-y-3 min-w-0">
        <div class="h-4 w-2/3 bg-ink-100 rounded" />
        <div class="h-3 w-1/2 bg-ink-100 rounded" />
        <div class="h-9 w-full bg-ink-100 rounded" />
      </div>
    </div>

    <!-- 空态 -->
    <div v-else-if="!list.length" class="rh-card p-12 text-center">
      <div class="text-3xl mb-3">⬓</div>
      <p class="text-ink-500 mb-4">当前筛选条件下暂无可下载的安装包</p>
      <button class="rh-btn-secondary" @click="productId = ''; platform = ''">清除筛选</button>
    </div>

    <!-- 卡片列表 -->
    <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <div v-for="p in list" :key="p.id" class="rh-card rh-card-hover p-5 flex flex-col min-w-0">
        <div class="flex items-start justify-between gap-3 mb-3">
          <div class="min-w-0">
            <h3 class="font-semibold text-ink-900 rh-line-clamp-2">{{ p.name }}</h3>
            <p class="text-xs text-ink-400 mt-1">{{ p.product_icon }} {{ p.product_name }}</p>
          </div>
          <span class="rh-tag bg-brand-50 text-brand-700 ring-brand-200 shrink-0">v{{ p.version }}</span>
        </div>

        <p v-if="p.description" class="text-sm text-ink-500 mb-3 rh-line-clamp-2">{{ p.description }}</p>

        <div class="flex flex-wrap gap-1.5 mb-3">
          <span class="rh-tag bg-ink-100 text-ink-600 ring-ink-200">
            {{ PLATFORM_LABELS[p.platform] || p.platform }}
          </span>
          <span
            class="rh-tag"
            :class="p.channel === 'stable' ? 'bg-emerald-50 text-emerald-700 ring-emerald-300' : 'bg-amber-50 text-amber-700 ring-amber-300'"
          >
            {{ CHANNEL_LABELS[p.channel] || p.channel }}
          </span>
        </div>

        <!-- 校验码 -->
        <div v-if="p.sha256" class="mb-3 space-y-1">
          <div class="flex items-center gap-2">
            <span class="text-[11px] text-ink-400 shrink-0 w-10">SHA256</span>
            <code class="text-[11px] text-ink-500 truncate flex-1 bg-ink-50 px-2 py-1 rounded">{{ p.sha256 }}</code>
            <button class="text-ink-400 hover:text-brand-600 shrink-0" title="复制" @click="copy(p.sha256)">⧉</button>
          </div>
          <div v-if="p.md5" class="flex items-center gap-2">
            <span class="text-[11px] text-ink-400 shrink-0 w-10">MD5</span>
            <code class="text-[11px] text-ink-500 truncate flex-1 bg-ink-50 px-2 py-1 rounded">{{ p.md5 }}</code>
            <button class="text-ink-400 hover:text-brand-600 shrink-0" title="复制" @click="copy(p.md5)">⧉</button>
          </div>
        </div>

        <div class="mt-auto pt-3 border-t border-ink-100 flex items-center justify-between gap-3">
          <span class="text-xs text-ink-400">{{ p.file_size_text }} · 下载 {{ p.download_count }} 次</span>
          <button
            class="rh-btn-primary rh-btn-sm"
            :disabled="downloading === p.id"
            @click="download(p)"
          >
            {{ downloading === p.id ? '生成中…' : '下载' }}
          </button>
        </div>
      </div>
    </div>

  </div>
</template>
