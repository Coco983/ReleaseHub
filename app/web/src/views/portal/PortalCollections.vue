<script setup>
/**
 * 门户：教程合集列表
 * 展示已发布的合集，点击进入按目录顺序学习。
 */
import { ref, onMounted } from 'vue';
import { portalApi } from '@/api';
import { formatTime } from '@/composables/useFormat';

const loading = ref(true);
const error = ref('');
const list = ref([]);
const total = ref(0);

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const data = await portalApi.collections({ pageSize: 60 });
    list.value = data.list || [];
    total.value = data.total || 0;
  } catch (e) {
    console.error(e);
    error.value = e?.message || '加载合集列表失败';
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="max-w-7xl mx-auto px-4 lg:px-6 py-8">
    <div class="mb-6">
      <h1 class="text-2xl font-bold text-ink-900">教程合集</h1>
      <p class="text-sm text-ink-500 mt-1.5">
        共 {{ total }} 个合集 · 按目录顺序学习文档与视频
      </p>
    </div>

    <div v-if="loading" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <div v-for="i in 6" :key="i" class="rh-card overflow-hidden animate-pulse">
        <div class="h-28 bg-ink-100" />
        <div class="p-4 space-y-2">
          <div class="h-4 w-3/4 bg-ink-100 rounded" />
          <div class="h-3 w-1/2 bg-ink-100 rounded" />
        </div>
      </div>
    </div>

    <div v-else-if="error" class="rh-card p-12 text-center">
      <div class="text-3xl mb-3">⚠</div>
      <p class="text-ink-500">{{ error }}</p>
    </div>

    <div v-else-if="!list.length" class="rh-card p-12 text-center">
      <div class="text-3xl mb-3">🗂️</div>
      <p class="text-ink-500">暂无教程合集</p>
    </div>

    <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <RouterLink
        v-for="c in list"
        :key="c.id"
        :to="{ name: 'portal-collection', params: { id: c.id } }"
        class="rh-card rh-card-hover overflow-hidden group"
      >
        <div class="h-28 bg-gradient-to-br from-brand-500 to-brand-700 grid place-items-center relative overflow-hidden">
          <img
            v-if="c.cover"
            :src="c.cover"
            :alt="c.title"
            class="absolute inset-0 w-full h-full object-cover opacity-80 group-hover:scale-[1.03] transition-transform duration-300"
          />
          <span class="relative text-white text-3xl">🗂️</span>
        </div>
        <div class="p-4">
          <h3 class="font-medium text-ink-900 group-hover:text-brand-700 transition-colors rh-line-clamp-2">
            {{ c.title }}
          </h3>
          <p class="text-sm text-ink-500 mt-1 rh-line-clamp-2">{{ c.summary || '暂无简介' }}</p>
          <p class="text-xs text-ink-400 mt-2">
            {{ c.item_count }} 项内容 · 更新于 {{ formatTime(c.updated_at) }}
          </p>
        </div>
      </RouterLink>
    </div>
  </div>
</template>
