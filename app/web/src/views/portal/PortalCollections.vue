<script setup>
/**
 * 门户：教程合集列表
 * 展示已发布的合集，点击进入按目录顺序学习。
 */
import { ref, onMounted } from 'vue';
import { portalApi } from '@/api';
import { formatTime } from '@/composables/useFormat';
import KbIcon from '@/components/kb/KbIcon.vue';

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
  <div class="max-w-[1320px] mx-auto px-4 lg:px-8 py-10">
    <header class="border-b border-ink-300/70 pb-4 mb-6">
      <p class="rh-eyebrow">Tracks · 合集</p>
      <h1 class="mt-1 text-[24px] font-semibold text-ink-900 tracking-tight">教程合集</h1>
      <p class="text-[13px] text-ink-500 mt-1.5">
        共 {{ total }} 个合集 · 按目录顺序学习文档与视频
      </p>
    </header>

    <div v-if="loading" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <div v-for="i in 6" :key="i" class="rh-card overflow-hidden animate-pulse">
        <div class="h-24 bg-paper-200" />
        <div class="p-4 space-y-2">
          <div class="h-4 w-3/4 bg-paper-200 rounded" />
          <div class="h-3 w-1/2 bg-paper-200 rounded" />
        </div>
      </div>
    </div>

    <div v-else-if="error" class="rh-card p-14 text-center">
      <div class="w-12 h-12 mx-auto rounded-lg bg-clay-50 text-clay-600 grid place-items-center mb-4">
        <KbIcon name="alert" :size="22" :stroke="1.8" />
      </div>
      <p class="text-ink-700 font-medium mb-1">合集列表加载失败</p>
      <p class="text-sm text-ink-500 mb-5">{{ error }}</p>
      <button class="rh-btn-secondary" @click="load">重试加载</button>
    </div>

    <div v-else-if="!list.length" class="rh-card p-14 text-center">
      <div class="w-12 h-12 mx-auto rounded-lg bg-paper-200 text-ink-500 grid place-items-center mb-4">
        <KbIcon name="book" :size="22" :stroke="1.8" />
      </div>
      <p class="text-ink-700 font-medium mb-1">暂无教程合集</p>
      <p class="text-sm text-ink-500">发布方创建合集后，这里会自动出现</p>
    </div>

    <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <RouterLink
        v-for="c in list"
        :key="c.id"
        :to="{ name: 'portal-collection', params: { id: c.id } }"
        class="rh-card rh-card-hover overflow-hidden group flex flex-col"
      >
        <!-- 封面：深墨绿底 + 大号书脊线条，无封面时也不空 -->
        <div
          class="h-24 relative overflow-hidden bg-gradient-to-br from-brand-800 via-brand-900 to-ink-950"
        >
          <img
            v-if="c.cover"
            :src="c.cover"
            :alt="c.title"
            class="absolute inset-0 w-full h-full object-cover opacity-85 group-hover:scale-[1.03] transition-transform duration-300"
          />
          <template v-else>
            <!-- 书封式：点阵纹理 + 左侧书脊色条 + 栏目名 / 条数，避免一整块空绿底 -->
            <div class="absolute inset-0 rh-dots opacity-[0.10]" aria-hidden="true" />
            <span class="absolute inset-y-0 left-0 w-[3px] bg-paper-50/25" aria-hidden="true" />
            <div class="absolute inset-0 px-4 py-3 flex flex-col">
              <p
                class="text-[10px] font-semibold uppercase text-brand-200/55"
                style="letter-spacing: 0.16em"
              >
                Collection
              </p>
              <p class="mt-auto self-end rh-figure text-[26px] leading-none text-paper-50/20">
                {{ c.item_count }}
              </p>
            </div>
          </template>
        </div>

        <div class="p-4 flex flex-col flex-1">
          <h3
            class="font-semibold text-[14.5px] leading-snug text-ink-900 group-hover:text-brand-700
                   transition-colors rh-line-clamp-2 min-h-[42px]"
          >
            {{ c.title }}
          </h3>
          <p class="mt-1.5 text-[13px] leading-relaxed text-ink-500 rh-line-clamp-2 flex-1">
            {{ c.summary || '暂无简介' }}
          </p>
          <p class="mt-3 pt-2.5 border-t border-ink-100 text-2xs text-ink-400">
            <span class="rh-figure">{{ c.item_count }}</span> 项内容 · 更新于 {{ formatTime(c.updated_at) }}
          </p>
        </div>
      </RouterLink>
    </div>
  </div>
</template>
