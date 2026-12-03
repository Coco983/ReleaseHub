<script setup>
/**
 * 门户：教程合集详情
 * 按后台配置的顺序展示目录（文档 + 视频混合），点击条目跳转到对应详情页。
 */
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import { portalApi } from '@/api';
import { formatTime, formatDuration } from '@/composables/useFormat';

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
      <div class="rh-card overflow-hidden mb-6">
        <div class="h-36 bg-gradient-to-br from-brand-500 to-brand-700 relative grid place-items-center">
          <img
            v-if="collection.cover"
            :src="collection.cover"
            :alt="collection.title"
            class="absolute inset-0 w-full h-full object-cover"
          />
          <span class="relative text-white text-4xl">🗂️</span>
        </div>
        <div class="p-5">
          <h1 class="text-xl font-bold text-ink-900">{{ collection.title }}</h1>
          <p v-if="collection.summary" class="text-sm text-ink-600 mt-1.5">{{ collection.summary }}</p>
          <p class="text-xs text-ink-400 mt-2">
            共 {{ items.length }} 项内容 · {{ docCount }} 篇文档 · {{ videoCount }} 个视频 ·
            更新于 {{ formatTime(collection.updated_at) }}
          </p>
        </div>
      </div>

      <!-- 目录 -->
      <div v-if="!items.length" class="rh-card p-12 text-center">
        <p class="text-ink-500">该合集还没有内容</p>
      </div>

      <ol v-else class="space-y-2.5">
        <li v-for="(item, idx) in items" :key="item.item_id">
          <RouterLink
            :to="itemLink(item)"
            class="rh-card rh-card-hover p-4 flex items-start gap-4 group"
          >
            <!-- 序号 -->
            <span
              class="w-8 h-8 shrink-0 rounded-lg grid place-items-center text-sm font-semibold tabular-nums"
              :class="
                item.resource_type === 'video'
                  ? 'bg-violet-100 text-violet-700'
                  : 'bg-brand-100 text-brand-700'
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
                      ? 'bg-violet-50 text-violet-700 ring-violet-200'
                      : 'bg-sky-50 text-sky-700 ring-sky-200'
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

            <!-- 类型图标 -->
            <span class="shrink-0 text-ink-300 group-hover:text-brand-500 transition-colors">
              {{ item.resource_type === 'video' ? '▶' : '📄' }}
            </span>
          </RouterLink>
        </li>
      </ol>

      <div class="mt-8 text-center">
        <RouterLink :to="{ name: 'portal-collections' }" class="rh-btn-secondary">← 返回合集列表</RouterLink>
      </div>
    </template>
  </div>
</template>
