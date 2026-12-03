<script setup>
/**
 * 用户门户布局（消费端）：顶部导航 + 全局搜索 + 移动端折叠菜单
 */
import { ref, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { searchApi } from '@/api';

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

const keyword = ref('');
const mobileNavOpen = ref(false);
const suggestions = ref([]);
const suggestVisible = ref(false);

const NAV = [
  { name: 'portal-home', label: '首页' },
  { name: 'portal-collections', label: '教程合集' },
  { name: 'portal-docs', label: '操作文档' },
  { name: 'portal-videos', label: '视频教程' },
  { name: 'portal-packages', label: '安装文件' },
];

let timer = null;
watch(keyword, (v) => {
  clearTimeout(timer);
  if (!v || v.trim().length < 2) {
    suggestions.value = [];
    suggestVisible.value = false;
    return;
  }
  timer = setTimeout(async () => {
    try {
      suggestions.value = await searchApi.suggest(v.trim());
      suggestVisible.value = suggestions.value.length > 0;
    } catch {
      suggestions.value = [];
    }
  }, 250);
});

const canSearch = computed(() => keyword.value.trim().length >= 2);

function submit() {
  if (!canSearch.value) return;
  suggestVisible.value = false;
  router.push({ name: 'portal-search', query: { q: keyword.value.trim() } });
}

function pick(text) {
  keyword.value = text;
  suggestVisible.value = false;
  submit();
}

async function logout() {
  await auth.logout();
  router.push('/portal');
}
</script>

<template>
  <div class="min-h-screen bg-ink-50 flex flex-col">
    <header class="sticky top-0 z-30 bg-white/90 backdrop-blur border-b border-ink-200">
      <div class="max-w-7xl mx-auto px-4 lg:px-6">
        <div class="h-[60px] flex items-center gap-3 lg:gap-6">
          <RouterLink to="/portal" class="flex items-center gap-2.5 shrink-0">
            <div class="w-8 h-8 rounded-lg bg-brand-600 text-white grid place-items-center font-bold text-sm">R</div>
            <div class="leading-tight">
              <p class="text-sm font-semibold text-ink-900">资源发布台</p>
              <p class="hidden sm:block text-[11px] text-ink-400">Release Hub</p>
            </div>
          </RouterLink>

          <nav class="hidden md:flex items-center gap-1">
            <RouterLink
              v-for="n in NAV"
              :key="n.name"
              :to="{ name: n.name }"
              class="px-3 py-1.5 rounded-lg text-sm text-ink-600 hover:bg-ink-100 hover:text-ink-900 transition-colors"
              :class="route.name === n.name ? 'bg-brand-50 text-brand-700 font-medium' : ''"
            >
              {{ n.label }}
            </RouterLink>
          </nav>

          <!-- 全局搜索 -->
          <div class="flex-1 max-w-xl relative hidden sm:block">
            <div class="relative">
              <input
                v-model="keyword"
                type="search"
                placeholder="搜索文档、视频教程、安装包…"
                class="w-full rounded-lg border border-ink-300 bg-ink-50 pl-9 pr-16 py-2 text-sm text-ink-900 placeholder:text-ink-400 transition-colors focus:bg-white focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 focus:outline-none"
                @focus="suggestVisible = suggestions.length > 0"
                @keydown.enter="submit"
                @blur="setTimeout(() => (suggestVisible = false), 160)"
              />
              <span class="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400 text-sm">🔍</span>
              <button
                class="absolute right-1.5 top-1/2 -translate-y-1/2 rh-btn-primary rh-btn-sm !px-3"
                :disabled="!canSearch"
                @click="submit"
              >
                搜索
              </button>
            </div>
            <div
              v-if="suggestVisible"
              class="absolute top-full left-0 right-0 mt-1.5 bg-white rounded-xl border border-ink-200 shadow-lift overflow-hidden z-40"
            >
              <button
                v-for="s in suggestions"
                :key="s"
                class="w-full text-left px-4 py-2.5 text-sm text-ink-700 hover:bg-ink-50 border-b border-ink-100 last:border-0"
                @mousedown.prevent="pick(s)"
              >
                {{ s }}
              </button>
            </div>
          </div>

          <div class="flex-1 sm:hidden" />

          <div class="flex items-center gap-2 shrink-0">
            <!-- 访客身份明示：浏览 / 观看 / 下载都不需要账号，登录只对发布方有意义 -->
            <span
              v-if="!auth.isLoggedIn"
              class="hidden xl:inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 ring-1 ring-inset ring-emerald-200"
              title="文档、视频教程、安装包的浏览与下载均无需登录"
            >
              <span class="w-1.5 h-1.5 rounded-full bg-emerald-500" />免登录浏览
            </span>
            <template v-if="auth.isLoggedIn">
              <span class="hidden sm:inline text-sm text-ink-600">{{ auth.user?.name }}</span>
              <button class="rh-btn-ghost rh-btn-sm" @click="logout">退出</button>
            </template>
            <RouterLink v-else to="/login" class="rh-btn-ghost rh-btn-sm !text-ink-500">
              管理后台登录
            </RouterLink>
            <button
              class="rh-btn-ghost rh-btn-sm md:hidden !px-2"
              aria-label="菜单"
              @click="mobileNavOpen = !mobileNavOpen"
            >
              ☰
            </button>
          </div>
        </div>

        <!-- 移动端搜索 + 导航 -->
        <div v-if="mobileNavOpen" class="md:hidden pb-3 space-y-2">
          <div class="relative sm:hidden">
            <input
              v-model="keyword"
              type="search"
              placeholder="搜索文档、视频、安装包…"
              class="w-full rounded-lg border border-ink-300 bg-ink-50 pl-9 pr-3 py-2 text-sm focus:bg-white focus:border-brand-500 focus:outline-none"
              @keydown.enter="submit"
            />
            <span class="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400 text-sm">🔍</span>
          </div>
          <div class="grid grid-cols-2 gap-1.5">
            <RouterLink
              v-for="n in NAV"
              :key="n.name"
              :to="{ name: n.name }"
              class="rounded-lg px-3 py-2 text-sm text-ink-600 bg-ink-100/60 text-center"
              @click="mobileNavOpen = false"
            >
              {{ n.label }}
            </RouterLink>
          </div>
          <p v-if="!auth.isLoggedIn" class="text-center text-xs text-emerald-700 pt-0.5">
            ✅ 浏览、观看、下载均无需登录
          </p>
        </div>
      </div>
    </header>

    <main class="flex-1">
      <RouterView v-slot="{ Component }">
        <Transition name="fade" mode="out-in">
          <component :is="Component" />
        </Transition>
      </RouterView>
    </main>

    <footer class="border-t border-ink-200 bg-white mt-12">
      <div class="max-w-7xl mx-auto px-4 lg:px-6 py-8 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-ink-500">
        <p>资源发布台 Release Hub · 统一发布出口</p>
        <p class="text-ink-400">集中管理操作文档 · 视频教程 · 安装文件</p>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.15s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
