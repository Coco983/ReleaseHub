<script setup>
/**
 * 门户视频播放：HTML5 video / HLS.js（自动降级）+ 第三方 iframe 嵌入 + 断点续播
 */
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import { useRoute } from 'vue-router';
import { portalApi, videoApi } from '@/api';
import { useAuthStore } from '@/stores/auth';
import PortalAccessGate from '@/components/PortalAccessGate.vue';
import PortalCollectionAside from '@/components/PortalCollectionAside.vue';

const route = useRoute();
const auth = useAuthStore();

const video = ref(null);
const loading = ref(true);
const error = ref('');
const access = ref(null);
const player = ref(null);
const currentTime = ref(0);
const duration = ref(0);
const resumed = ref(false);

const isEmbed = computed(() => video.value?.source_type === 'embed');
/**
 * 是否存在所属合集 → 决定是否启用「左目录 + 右正文」两栏布局。
 *
 * ⚠️ 必须动态切换列数，不能写死 `lg:grid-cols-[280px_minmax(0,1fr)]`：
 *   侧栏组件在无合集时不渲染任何 DOM，正文容器就成了 grid 的第一个子元素，
 *   会被自动放进 280px 的第一列 —— 播放器被压成 278px（原来 976px）。
 */
const hasCollection = computed(() => (video.value?.collection_context?.length || 0) > 0);
function fmt(sec) {
  if (!sec || Number.isNaN(sec)) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

async function initPlayer(attempt = 0) {
  if (isEmbed.value || !video.value?.playUrl) return;
  const el = player.value;
  // 模板 ref 只有在 <video> 真正挂载后才可用；极端时序下（路由切换 + 数据到达同帧）
  // 可能仍为 null，最多重试 5 次（每次等一帧），避免 src 永远不被设置。
  if (!el) {
    if (attempt >= 5) return;
    await new Promise((r) => setTimeout(r, 60));
    return initPlayer(attempt + 1);
  }

  const url = video.value.playUrl;
  const isHls = url.includes('.m3u8');

  if (isHls) {
    // 生产环境：FFmpeg 转码产出 HLS 时走 HLS.js
    const { default: Hls } = await import('hls.js');
    if (Hls.isSupported()) {
      const instance = new Hls({ enableWorker: true });
      instance.loadSource(url);
      instance.attachMedia(el);
      hlsInstance = instance;
    } else if (el.canPlayType('application/vnd.apple.mpegurl')) {
      el.src = url;
    }
  } else {
    el.src = url;
  }

  // 断点续播：服务端进度（已登录）或 localStorage（游客）
  const key = `rh_progress_${video.value.id}`;
  let pos = video.value.progress || 0;
  if (!pos) {
    const raw = localStorage.getItem(key);
    if (raw) pos = Number(raw) || 0;
  }
  if (pos > 3) {
    resumed.value = true;
    el.addEventListener(
      'loadedmetadata',
      () => {
        try {
          el.currentTime = pos;
        } catch {
          /* ignore */
        }
      },
      { once: true }
    );
  }
}

let hlsInstance = null;
let saveTimer = null;

function onTimeUpdate() {
  const el = player.value;
  if (!el) return;
  currentTime.value = el.currentTime;
  duration.value = el.duration || 0;
  localStorage.setItem(`rh_progress_${video.value.id}`, String(Math.floor(el.currentTime)));

  // 服务端进度：降频到 15s 一次（PRD R-07）
  if (auth.isLoggedIn) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        await videoApi.saveProgress(video.value.id, el.currentTime);
      } catch {
        /* 忽略 */
      }
    }, 15000);
  }
}

async function load() {
  loading.value = true;
  error.value = '';
  access.value = null;
  video.value = null;
  try {
    // 门户公开端点：匿名访客也能直接播放（旧实现调后台 /videos/:id → 401）
    video.value = await portalApi.video(route.params.id);
    // ⚠️ 必须先结束 loading 再渲染播放器：模板的 v-if="loading" 分支会渲染骨架屏，
    // 此时 <video ref="player"> 尚未挂载，initPlayer() 取到 player.value === null
    // 会直接 return，导致 src 从未设置 → 页面表现为黑屏 0:00 且不发任何视频请求。
    loading.value = false;
    await nextTick();
    await initPlayer();
  } catch (e) {
    const kind = e.errorCode || e.code;
    if (kind === 'LOGIN_REQUIRED' || kind === 'FORBIDDEN') {
      access.value = { code: kind, message: e.message };
    } else {
      error.value = e.message || '视频加载失败';
    }
  } finally {
    loading.value = false;
  }
}

function destroyPlayer() {
  clearTimeout(saveTimer);
  if (hlsInstance) {
    hlsInstance.destroy();
    hlsInstance = null;
  }
  if (player.value) {
    player.value.pause();
    player.value.removeAttribute('src');
    player.value.load();
  }
}

watch(() => route.params.id, () => {
  destroyPlayer();
  load();
});

onMounted(load);
onBeforeUnmount(destroyPlayer);
</script>

<template>
  <PortalAccessGate
    v-if="access"
    :code="access.code"
    :message="access.message"
    :back-to="{ name: 'portal-videos' }"
    back-label="返回视频列表"
  />

  <div v-else class="max-w-7xl mx-auto px-4 lg:px-6 py-8">
    <div v-if="loading" class="animate-pulse">
      <div class="aspect-video bg-ink-100 rounded-xl mb-4" />
      <div class="h-6 w-1/2 bg-ink-100 rounded" />
    </div>

    <div v-else-if="error" class="rh-card p-12 text-center">
      <div class="text-3xl mb-3">⚠</div>
      <p class="text-ink-500 mb-4">{{ error }}</p>
      <RouterLink :to="{ name: 'portal-videos' }" class="rh-btn-secondary">返回视频列表</RouterLink>
    </div>

    <template v-else-if="video">
      <nav class="flex items-center gap-1.5 text-sm text-ink-500 mb-4">
        <RouterLink :to="{ name: 'portal-home' }" class="hover:text-brand-600">首页</RouterLink>
        <span class="text-ink-300">/</span>
        <RouterLink :to="{ name: 'portal-videos' }" class="hover:text-brand-600">视频教程</RouterLink>
      </nav>

      <!-- 两栏：左侧合集目录（若该视频属于某个合集）+ 右侧播放器与信息 -->
      <div
        class="lg:grid lg:items-start"
        :class="hasCollection ? 'lg:grid-cols-[280px_minmax(0,1fr)] lg:gap-8' : 'lg:grid-cols-1 lg:gap-0'"
      >
        <PortalCollectionAside
          :contexts="video.collection_context"
          current-type="video"
          :current-id="video.id"
        />

        <div class="min-w-0">
      <h1 class="text-2xl font-bold text-ink-900 mb-4">{{ video.title }}</h1>

      <!-- 播放器 -->
      <div class="rh-card overflow-hidden bg-ink-950">
        <div v-if="isEmbed" class="aspect-video">
          <!-- eslint-disable-next-line vue/no-v-html -->
          <div class="w-full h-full" v-html="video.embed_code" />
        </div>
        <div v-else class="aspect-video">
          <video
            ref="player"
            class="w-full h-full"
            controls
            playsinline
            preload="metadata"
            :poster="video.cover || undefined"
            @timeupdate="onTimeUpdate"
          />
        </div>
      </div>

      <!-- 元信息 -->
      <div class="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-ink-500">
        <span>{{ video.product_icon }} {{ video.product_name }}</span>
        <span>{{ video.view_count }} 次观看</span>
        <span v-if="video.updated_at">更新于 {{ video.updated_at }}</span>
        <span v-if="!isEmbed && duration">进度 {{ fmt(currentTime) }} / {{ fmt(duration) }}</span>
        <span v-if="resumed" class="rh-tag bg-amber-50 text-amber-700 ring-amber-300">已从上次位置继续</span>
      </div>

      <div v-if="video.description" class="rh-card p-5 mt-5">
        <h2 class="text-sm font-semibold text-ink-900 mb-2">视频简介</h2>
        <p class="text-sm text-ink-600 leading-relaxed whitespace-pre-line">{{ video.description }}</p>
      </div>
        </div>
      </div>
    </template>
  </div>
</template>
