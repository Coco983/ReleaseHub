<script setup>
/**
 * 门户视频列表
 */
import { ref, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import { portalApi } from '@/api';
import KbIcon from '@/components/kb/KbIcon.vue';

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
  <div class="max-w-[1320px] mx-auto px-4 lg:px-8 py-10">
    <header class="border-b border-ink-300/70 pb-4 mb-6">
      <p class="rh-eyebrow">Screencast · 视频</p>
      <h1 class="mt-1 text-[24px] font-semibold text-ink-900 tracking-tight">视频教程</h1>
      <p class="text-[13px] text-ink-500 mt-1.5">共 {{ list.length }} 个视频 · 跟着画面一步步操作</p>
    </header>

    <div class="flex flex-wrap gap-1.5 mb-6">
      <button
        class="rounded-md border px-2.5 py-1.5 text-xs transition-colors"
        :class="!productId ? 'bg-brand-600 text-white border-brand-600 shadow-[0_1px_2px_rgba(14,46,38,.2)]' : 'bg-white text-ink-600 border-ink-300 hover:border-ink-400 hover:bg-paper-50'"
        @click="productId = ''"
      >
        全部产品
      </button>
      <button
        v-for="p in products"
        :key="p.id"
        class="rounded-md border px-2.5 py-1.5 text-xs transition-colors"
        :class="String(productId) === String(p.id) ? 'bg-brand-600 text-white border-brand-600 shadow-[0_1px_2px_rgba(14,46,38,.2)]' : 'bg-white text-ink-600 border-ink-300 hover:border-ink-400 hover:bg-paper-50'"
        @click="productId = p.id"
      >
        <span
          v-if="p.icon"
          class="rh-picon mr-1.5"
          :class="{ 'rh-picon-on': String(productId) === String(p.id) }"
        >{{ p.icon }}</span>{{ p.name }}
      </button>
    </div>

    <div v-if="loading" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
      <div v-for="i in 6" :key="i">
        <div class="aspect-video rounded-lg bg-paper-200 animate-pulse" />
        <div class="mt-3 h-4 w-3/4 bg-paper-200 rounded animate-pulse" />
        <div class="mt-2 h-3 w-1/2 bg-paper-200 rounded animate-pulse" />
      </div>
    </div>

    <div v-else-if="!list.length" class="rh-card p-14 text-center">
      <div class="w-12 h-12 mx-auto rounded-lg bg-paper-200 text-ink-500 grid place-items-center mb-4">
        <KbIcon name="video" :size="22" :stroke="1.8" />
      </div>
      <p class="text-ink-700 font-medium mb-1">暂无视频教程</p>
      <p class="text-sm text-ink-500">发布方上传并发布视频后，这里会自动出现</p>
    </div>

    <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-8">
      <RouterLink
        v-for="v in list"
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
          <!-- 无封面：点阵纹理 + 场记板式小标签，替代过去的大号 emoji 水印 -->
          <template v-else>
            <div class="absolute inset-0 rh-dots opacity-[0.11]" aria-hidden="true" />
            <p
              class="absolute left-3 top-2.5 text-[9.5px] font-semibold uppercase text-paper-100/35"
              style="letter-spacing: 0.18em"
            >
              Screencast
            </p>
          </template>

          <span class="absolute inset-0 grid place-items-center">
            <span
              class="w-11 h-11 rounded-full bg-white/10 backdrop-blur grid place-items-center text-paper-50
                     ring-1 ring-white/25 group-hover:bg-brand-600 group-hover:ring-brand-400 transition-all"
            >
              <KbIcon name="play" :size="17" />
            </span>
          </span>
        </div>

        <h3
          class="mt-3 text-[14px] font-medium text-ink-900 group-hover:text-brand-700 transition-colors
                 rh-line-clamp-2 leading-snug"
        >
          {{ v.title }}
        </h3>
        <p class="mt-1 text-[13px] text-ink-500 rh-line-clamp-1">{{ v.description }}</p>
        <p class="text-2xs text-ink-400 mt-1.5 truncate">
          <span v-if="v.product_icon" class="rh-picon mr-1">{{ v.product_icon }}</span>{{ v.product_name }} ·
          <span class="rh-figure">{{ v.view_count }}</span> 次观看 · {{ String(v.updated_at || '').slice(0, 10) }}
        </p>
      </RouterLink>
    </div>
  </div>
</template>
