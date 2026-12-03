<script setup>
/**
 * 门户视频列表
 */
import { ref, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import { portalApi } from '@/api';

const route = useRoute();
const list = ref([]);
const products = ref([]);
const loading = ref(true);
const productId = ref(route.query.product_id || '');

async function load() {
  loading.value = true;
  try {
    const res = await portalApi.videos({
      product_id: productId.value || undefined,
      page: 1,
      pageSize: 60,
    });
    list.value = res.list;
  } catch (e) {
    console.error(e);
    list.value = [];
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  try {
    products.value = await portalApi.products();
  } catch {
    /* 忽略 */
  }
  load();
});

watch(productId, load);
</script>

<template>
  <div class="max-w-7xl mx-auto px-4 lg:px-6 py-8">
    <div class="mb-6">
      <h1 class="text-2xl font-bold text-ink-900">视频教程</h1>
      <p class="text-sm text-ink-500 mt-1.5">共 {{ list.length }} 个视频</p>
    </div>

    <div class="rh-card p-4 mb-6 flex flex-wrap gap-2">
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

    <div v-if="loading" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <div v-for="i in 6" :key="i" class="rh-card overflow-hidden animate-pulse">
        <div class="aspect-video bg-ink-100" />
        <div class="p-4 space-y-2">
          <div class="h-4 w-3/4 bg-ink-100 rounded" />
          <div class="h-3 w-1/2 bg-ink-100 rounded" />
        </div>
      </div>
    </div>

    <div v-else-if="!list.length" class="rh-card p-12 text-center">
      <div class="text-3xl mb-3">🎬</div>
      <p class="text-ink-500">暂无视频教程</p>
    </div>

    <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <RouterLink
        v-for="v in list"
        :key="v.id"
        :to="{ name: 'portal-video', params: { id: v.id } }"
        class="rh-card rh-card-hover overflow-hidden group"
      >
        <div class="aspect-video bg-ink-900 grid place-items-center relative overflow-hidden">
          <img
            v-if="v.cover"
            :src="v.cover"
            :alt="v.title"
            class="absolute inset-0 w-full h-full object-cover opacity-80 group-hover:scale-[1.03] transition-transform duration-300"
          />
          <span class="relative w-12 h-12 rounded-full bg-white/20 backdrop-blur grid place-items-center text-white text-lg group-hover:bg-brand-600 transition-colors">
            ▶
          </span>
        </div>
        <div class="p-4">
          <h3 class="font-medium text-ink-900 group-hover:text-brand-700 transition-colors rh-line-clamp-2">
            {{ v.title }}
          </h3>
          <p class="text-sm text-ink-500 mt-1 rh-line-clamp-2">{{ v.description }}</p>
          <p class="text-xs text-ink-400 mt-2">
            {{ v.product_icon }} {{ v.product_name }} · {{ v.view_count }} 次观看 · 更新于 {{ v.updated_at }}
          </p>
        </div>
      </RouterLink>
    </div>
  </div>
</template>
