<script setup>
/**
 * 门户：教程合集详情
 * 按后台配置的顺序展示目录（文档 + 视频混合），点击条目跳转到对应详情页。
 */
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import { portalApi } from '@/api';
import { formatTime, formatDuration } from '@/composables/useFormat';
import KbIcon from '@/components/kb/KbIcon.vue';

const route = useRoute();

const loading = ref(true);
const error = ref('');
const collection = ref(null);

const items = computed(() => collection.value?.items || []);
const docCount = computed(() => items.value.filter((i) => i.resource_type === 'document').length);
const videoCount = computed(() => items.value.filter((i) => i.resource_type === 'video').length);

/** 条目跳转地址：文档 → 文档详情；视频 → 视频播放页 */
function itemLink(item) {
  if (item.resource_type === 'video') {
    return { name: 'portal-video', params: { id: item.resource_id } };
  }
  return { name: 'portal-doc', params: { id: item.resource_id } };
}

async function load() {
  loading.value = true;
  error.value = '';
  collection.value = null;
  try {
    collection.value = await portalApi.collection(route.params.id);
  } catch (e) {
    error.value = e?.message || '加载合集失败';
  } finally {
    loading.value = false;
  }
}

onMounted(load);
watch(() => route.params.id, load);
</script>

<template>
  <div class="max-w-4xl mx-auto px-4 lg:px-6 py-8">
    <div v-if="loading" class="animate-pulse space-y-4">
      <div class="h-8 w-1/2 bg-ink-100 rounded" />
      <div class="h-4 w-1/3 bg-ink-100 rounded" />
      <div class="rh-card h-40 bg-ink-100" />
    </div>

    <div v-else-if="error" class="rh-card p-12 text-center">
      <div class="text-3xl mb-3">⚠</div>
      <p class="text-ink-500 mb-4">{{ error }}</p>
      <RouterLink :to="{ name: 'portal-collections' }" class="rh-btn-secondary">返回合集列表</RouterLink>
    </div>

    <template v-else-if="collection">
      <nav class="flex items-center gap-1.5 text-sm text-ink-500 mb-4">
        <RouterLink :to="{ name: 'portal-home' }" class="hover:text-brand-600">首页</RouterLink>
        <span class="text-ink-300">/</span>
        <RouterLink :to="{ name: 'portal-collections' }" class="hover:text-brand-600">教程合集</RouterLink>
        <span class="text-ink-300">/</span>
        <span class="text-ink-700 truncate">{{ collection.title }}</span>
      </nav>

      <!-- 合集头图 -->
      <div class="rh-card-flat overflow-hidden mb-6">
        <div v-if="collection.cover" class="relative h-40 bg-brand-900">
          <img
            :src="collection.cover"
            :alt="collection.title"
            class="absolute inset-0 w-full h-full object-cover"
          />
        </div>
        <!-- 无封面：不做「深色块 + 一枚 emoji」。改成一页书封：
             点阵底、左上角栏目名、右下角条目数，靠排版立住版面。 -->
        <div
          v-else
          class="relative h-28 bg-brand-900 overflow-hidden flex items-end justify-between px-5 py-3.5"
        >
          <div class="absolute inset-0 rh-dots opacity-[0.13]" />
          <div class="relative">
            <p class="text-2xs font-semibold uppercase text-brand-200/70" style="letter-spacing: 0.16em">
              Collection
            </p>
            <p class="mt-1 text-[13px] text-paper-100/90">{{ collection.title }}</p>
          </div>
          <p class="relative rh-figure text-[34px] leading-none text-white/15">{{ items.length }}</p>
        </div>

        <div class="p-5">
          <h1 class="text-[22px] font-semibold tracking-tight text-ink-900">{{ collection.title }}</h1>
          <p v-if="collection.summary" class="text-[13.5px] leading-relaxed text-ink-600 mt-2">{{ collection.summary }}</p>
          <p class="text-xs text-ink-400 mt-3 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>共 <b class="text-ink-700 tabular-nums">{{ items.length }}</b> 项</span>
            <span class="text-ink-200">·</span>
            <span>{{ docCount }} 篇文档</span>
            <span class="text-ink-200">·</span>
            <span>{{ videoCount }} 个视频</span>
            <span class="text-ink-200">·</span>
            <span>更新于 {{ formatTime(collection.updated_at) }}</span>
          </p>
        </div>
      </div>

      <!-- 目录 -->
      <div v-if="!items.length" class="rh-card-flat rh-empty">
        <div class="rh-empty-mark"><KbIcon name="book" :size="20" /></div>
        <p class="rh-empty-title">该合集还没有内容</p>
        <p class="rh-empty-desc">发布方正在编排目录，稍后再来看看</p>
      </div>

      <ol v-else class="space-y-2.5">
        <li v-for="(item, idx) in items" :key="item.item_id">
          <RouterLink
            :to="itemLink(item)"
            class="rh-card-flat rh-card-hover p-4 flex items-start gap-4 group"
          >
            <!-- 序号 -->
            <span
              class="w-8 h-8 shrink-0 rounded grid place-items-center text-[13px] font-semibold tabular-nums border"
              :class="
                item.resource_type === 'video'
                  ? 'bg-clay-50 text-clay-700 border-clay-200'
                  : 'bg-brand-50 text-brand-700 border-brand-200'
              "
            >
              {{ idx + 1 }}
            </span>

            <!-- 内容 -->
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 flex-wrap">
                <span
                  class="rh-tag"
                  :class="
                    item.resource_type === 'video'
                      ? 'bg-clay-50 text-clay-700 ring-clay-200'
                      : 'bg-brand-50 text-brand-700 ring-brand-200'
                  "
                >
                  {{ item.resource_type === 'video' ? '视频' : '文档' }}
                </span>
                <h3 class="font-medium text-ink-900 group-hover:text-brand-700 transition-colors">
                  {{ item.title || '（内容已下架）' }}
                </h3>
              </div>
              <p v-if="item.note" class="text-sm text-ink-600 mt-1">{{ item.note }}</p>
              <p v-else-if="item.summary" class="text-sm text-ink-500 mt-1 rh-line-clamp-2">{{ item.summary }}</p>
              <p class="text-xs text-ink-400 mt-1.5 flex items-center gap-2 flex-wrap">
                <span v-if="item.product_name">{{ item.product_icon }} {{ item.product_name }}</span>
                <span v-if="item.resource_type === 'video' && item.duration" class="tabular-nums">
                  时长 {{ formatDuration(item.duration) }}
                </span>
                <span class="tabular-nums">{{ item.view_count || 0 }} 次浏览</span>
              </p>
            </div>

            <!-- 右侧：类型已由左侧标签说明，这里只留一个 hover 才亮起的进入箭头 -->
            <span
              class="shrink-0 mt-1 text-ink-200 group-hover:text-brand-600 transition-transform group-hover:translate-x-0.5"
            >
              <KbIcon name="chevron" :size="15" />
            </span>
          </RouterLink>
        </li>
      </ol>

      <div class="mt-8 text-center">
        <RouterLink :to="{ name: 'portal-collections' }" class="rh-btn-secondary">
          <KbIcon name="chevron" :size="14" class="rotate-180" />返回合集列表
        </RouterLink>
      </div>
    </template>
  </div>
</template>
