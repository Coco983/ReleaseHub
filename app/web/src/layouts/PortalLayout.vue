<script setup>
/**
 * 用户门户布局（消费端）：顶部导航 + 全局搜索 + 移动端折叠菜单
 *
 * 搜索框承担「找文档」的第一步，因此给了两条路径：
 *   · 键盘：Ctrl/⌘ + K 或 / 聚焦；↑↓ 选建议，Enter 进结果页；
 *   · 输入 2 字以上出建议词，下落面板直接用键盘可选，避免「打字→点按钮」两次操作。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { searchApi } from '@/api';
import KbIcon from '@/components/kb/KbIcon.vue';

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

const keyword = ref('');
const mobileNavOpen = ref(false);
const suggestions = ref([]);
const suggestVisible = ref(false);
const activeIndex = ref(-1);
const searchInput = ref(null);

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
  activeIndex.value = -1;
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
      suggestVisible.value = false;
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

function onSearchKeydown(e) {
  if (e.key === 'ArrowDown' && suggestions.value.length) {
    e.preventDefault();
    suggestVisible.value = true;
    activeIndex.value = (activeIndex.value + 1) % suggestions.value.length;
  } else if (e.key === 'ArrowUp' && suggestions.value.length) {
    e.preventDefault();
    activeIndex.value = activeIndex.value <= 0 ? suggestions.value.length - 1 : activeIndex.value - 1;
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (activeIndex.value > -1 && suggestions.value[activeIndex.value]) pick(suggestions.value[activeIndex.value]);
    else submit();
  } else if (e.key === 'Escape') {
    suggestVisible.value = false;
    searchInput.value?.blur();
  }
}

/** Ctrl/⌘+K、/ 聚焦搜索：查文档的人几乎都在键盘上 */
function onGlobalKey(e) {
  const tag = (e.target?.tagName || '').toLowerCase();
  const editing = tag === 'input' || tag === 'textarea' || e.target?.isContentEditable;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    searchInput.value?.focus();
    searchInput.value?.select();
    return;
  }
  if (e.key === '/' && !editing) {
    e.preventDefault();
    searchInput.value?.focus();
  }
}

async function logout() {
  await auth.logout();
  router.push('/portal');
}

onMounted(() => window.addEventListener('keydown', onGlobalKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKey));
</script>

<template>
  <div class="min-h-screen bg-ink-50 flex flex-col">
    <header class="rh-topbar sticky top-0 z-30 backdrop-blur">
      <div class="max-w-7xl mx-auto px-4 lg:px-6">
        <div class="h-[60px] flex items-center gap-3 lg:gap-6">
          <RouterLink to="/portal" class="flex items-center gap-2.5 shrink-0">
            <div class="w-8 h-8 rounded-lg bg-brand-600 text-white grid place-items-center font-bold text-sm">R</div>
            <div class="leading-tight">
              <p class="rh-brand-name text-sm font-semibold">资源发布台</p>
              <p class="rh-brand-sub hidden sm:block text-[11px]">Release Hub</p>
            </div>
          </RouterLink>

          <nav class="hidden md:flex items-center gap-0.5">
            <RouterLink
              v-for="n in NAV"
              :key="n.name"
              :to="{ name: n.name }"
              class="rh-navlink"
              :class="route.name === n.name ? 'is-active' : ''"
            >
              {{ n.label }}
            </RouterLink>
          </nav>

          <!-- 全局搜索：知识库全文检索入口 -->
          <div class="flex-1 max-w-xl relative hidden sm:block">
            <input
              ref="searchInput"
              v-model="keyword"
              type="search"
              placeholder="搜索文档、视频教程、安装包…"
              aria-label="全局搜索"
              class="rh-search-field"
              @focus="suggestVisible = suggestions.length > 0"
              @keydown="onSearchKeydown"
              @blur="setTimeout(() => (suggestVisible = false), 160)"
            />
            <span class="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none">
              <KbIcon name="search" :size="15" />
            </span>
            <span
              class="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1.5 pointer-events-none"
            >
              <span class="rh-kbd">Ctrl K</span>
            </span>

            <div
              v-if="suggestVisible"
              class="rh-suggest absolute top-full left-0 right-0 mt-1.5 rounded-lg border shadow-lift overflow-hidden z-40 py-1"
            >
              <button
                v-for="(s, i) in suggestions"
                :key="s"
                class="w-full text-left px-3.5 py-2 text-sm text-ink-700 hover:bg-ink-50"
                :class="i === activeIndex ? 'bg-brand-50 text-brand-700' : ''"
                @mousedown.prevent="pick(s)"
              >
                {{ s }}
              </button>
              <p class="px-3.5 pt-1.5 pb-1 text-[11px] text-ink-400 border-t border-ink-100 mt-1">
                Enter 查看全部结果
              </p>
            </div>
          </div>

          <div class="flex-1 sm:hidden" />

          <div class="flex items-center gap-2 shrink-0">
            <!-- 访客身份明示：浏览 / 观看 / 下载都不需要账号，登录只对发布方有意义 -->
            <span
              v-if="!auth.isLoggedIn"
              class="rh-guest-badge hidden xl:inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium"
              title="文档、视频教程、安装包的浏览与下载均无需登录"
            >
              <span class="w-1.5 h-1.5 rounded-full bg-emerald-500" />免登录浏览
            </span>
            <template v-if="auth.isLoggedIn">
              <span class="hidden sm:inline text-sm text-ink-600">{{ auth.user?.name }}</span>
              <button class="rh-btn-ghost rh-btn-sm" @click="logout">退出</button>
            </template>
            <RouterLink v-else to="/login" class="rh-btn-ghost rh-btn-sm rh-toplink-muted">
              管理后台登录
            </RouterLink>
            <button
              class="rh-btn-ghost rh-btn-sm md:hidden !px-2"
              aria-label="菜单"
              @click="mobileNavOpen = !mobileNavOpen"
            >
              <KbIcon name="menu" :size="18" />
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
              class="rh-search-field !pr-3"
              @keydown="onSearchKeydown"
            />
            <span class="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none">
              <KbIcon name="search" :size="15" />
            </span>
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
          <p v-if="!auth.isLoggedIn" class="rh-guest-note text-center text-xs pt-0.5">
            浏览、观看、下载均无需登录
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

    <footer class="rh-portal-footer border-t border-ink-200 bg-white mt-12">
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
