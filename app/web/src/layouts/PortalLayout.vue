<script setup>
/**
 * 用户门户布局（消费端）：顶部导航 + 全局搜索 + 移动端折叠菜单
 *
 * 视觉：Paper & Pine —— 暖白纸底 + 墨绿品牌 + 底边指示线导航。
 * 导航不用色块高亮，改用压在顶栏发丝线上的 2px 指示线，
 * 因为顶栏本身已有一条线，把「当前章节」压在上面比加一块底色更安静。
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
  <div class="min-h-screen bg-paper-100 flex flex-col">
    <header class="rh-topbar sticky top-0 z-30">
      <div class="max-w-[1320px] mx-auto px-4 lg:px-8">
        <div class="h-16 flex items-center gap-3 lg:gap-6">
          <!-- 品牌：墨绿实心标 + 双行字标（英文那行做小号大写字距） -->
          <RouterLink to="/portal" class="flex items-center gap-2.5 shrink-0 group">
            <div class="rh-brandmark">RH</div>
            <div class="leading-none">
              <p class="rh-brand-name text-[14.5px] font-semibold tracking-tight">资源发布台</p>
              <p class="rh-brand-sub mt-[5px] hidden sm:block">Release Hub</p>
            </div>
          </RouterLink>

          <!-- 导航：项高 = 顶栏高，指示线即底边框，与顶栏发丝线同一条 -->
          <nav class="hidden md:flex items-stretch self-stretch">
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

          <div class="hidden md:block w-px h-5 bg-ink-200 shrink-0" />

          <!-- 全局搜索：知识库全文检索入口 -->
          <div class="flex-1 max-w-[440px] relative hidden md:block">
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
            <span class="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none">
              <KbIcon name="search" :size="15" />
            </span>
            <span class="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5 pointer-events-none">
              <span class="rh-kbd">Ctrl K</span>
            </span>

            <div
              v-if="suggestVisible"
              class="rh-suggest absolute top-full left-0 right-0 mt-2 rounded-lg border shadow-lift overflow-hidden z-40 py-1"
            >
              <button
                v-for="(s, i) in suggestions"
                :key="s"
                class="w-full text-left px-3.5 py-2 text-sm text-ink-700 hover:bg-paper-100 transition-colors"
                :class="i === activeIndex ? 'bg-brand-50 text-brand-700' : ''"
                @mousedown.prevent="pick(s)"
              >
                {{ s }}
              </button>
              <p class="px-3.5 pt-1.5 pb-1 text-2xs text-ink-400 border-t border-ink-100 mt-1">
                Enter 查看全部结果
              </p>
            </div>
          </div>

          <div class="flex-1 md:hidden" />

          <div class="flex items-center gap-2 shrink-0">
            <!-- 访客身份明示：浏览 / 观看 / 下载都不需要账号，登录只对发布方有意义 -->
            <span
              v-if="!auth.isLoggedIn"
              class="rh-guest-badge hidden xl:inline-flex items-center gap-1.5 rounded px-2 py-1 text-2xs font-medium"
              title="文档、视频教程、安装包的浏览与下载均无需登录"
            >
              <span class="w-1.5 h-1.5 rounded-full bg-brand-500" />免登录浏览
            </span>
            <template v-if="auth.isLoggedIn">
              <span class="hidden sm:inline text-[13px] text-ink-600">{{ auth.user?.name }}</span>
              <button class="rh-btn-ghost rh-btn-sm" @click="logout">退出</button>
            </template>
            <RouterLink v-else to="/login" class="rh-btn-secondary rh-btn-sm rh-toplink-muted">
              管理后台
            </RouterLink>
            <button
              class="rh-btn-ghost rh-btn-sm md:hidden !px-2"
              aria-label="菜单"
              @click="mobileNavOpen = !mobileNavOpen"
            >
              <KbIcon :name="mobileNavOpen ? 'close' : 'menu'" :size="18" />
            </button>
          </div>
        </div>

        <!-- 移动端搜索 + 导航 -->
        <div v-if="mobileNavOpen" class="md:hidden pb-4 pt-1 space-y-3 border-t border-ink-200/70 mt-1">
          <div class="relative mt-3">
            <input
              v-model="keyword"
              type="search"
              placeholder="搜索文档、视频、安装包…"
              class="rh-search-field !pr-3"
              @keydown="onSearchKeydown"
            />
            <span class="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none">
              <KbIcon name="search" :size="15" />
            </span>
          </div>
          <div class="flex flex-col">
            <RouterLink
              v-for="n in NAV"
              :key="n.name"
              :to="{ name: n.name }"
              class="flex items-center justify-between py-2.5 px-1 text-sm border-b border-ink-100 last:border-0"
              :class="route.name === n.name ? 'text-brand-700 font-semibold' : 'text-ink-700'"
              @click="mobileNavOpen = false"
            >
              {{ n.label }}
              <KbIcon name="chevron" :size="14" class="text-ink-300" />
            </RouterLink>
          </div>
          <p v-if="!auth.isLoggedIn" class="rh-guest-note text-xs">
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

    <!-- 页脚：左品牌右导航，中间一条发丝线；英文小字做刊物封底的分量 -->
    <footer class="rh-portal-footer border-t border-ink-200/80 bg-paper-50 mt-16">
      <div class="max-w-[1320px] mx-auto px-4 lg:px-8 py-10">
        <div class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
          <div class="flex items-center gap-3">
            <div class="w-7 h-7 rounded-md bg-brand-900 text-paper-50 grid place-items-center text-[10px] font-bold">
              RH
            </div>
            <div>
              <p class="text-[13px] font-semibold text-ink-800">资源发布台 · Release Hub</p>
              <p class="text-2xs text-ink-400 mt-0.5 tracking-wide">统一发布出口 · 文档 / 视频 / 安装包</p>
            </div>
          </div>
          <p class="text-2xs text-ink-400">
            © 2026 Release Hub —— 内容由发布方维护，看到的永远是最新版
          </p>
        </div>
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
