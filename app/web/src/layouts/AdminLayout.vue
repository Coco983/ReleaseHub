<script setup>
/**
 * 管理后台布局：左侧菜单 + 顶部导航 + 主内容区（PRD §6.2）
 */
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const collapsed = ref(false);
const mobileOpen = ref(false);

const MENU = [
  { group: '概览', items: [{ name: 'admin-dashboard', label: '仪表盘', icon: '◈', module: 'dashboard' }] },
  {
    group: '内容管理',
    items: [
      { name: 'admin-documents', label: '文档管理', icon: '▤', module: 'document' },
      { name: 'admin-videos', label: '视频教程', icon: '▶', module: 'video' },
      { name: 'admin-collections', label: '教程合集', icon: '🗂️', module: 'collection' },
      { name: 'admin-packages', label: '安装包', icon: '⬓', module: 'package' },
      { name: 'admin-products', label: '产品与版本', icon: '◫', module: 'product' },
    ],
  },
  {
    group: '系统',
    items: [
      { name: 'admin-users', label: '用户权限', icon: '☺', module: 'user' },
      { name: 'admin-logs', label: '操作日志', icon: '≡', module: 'log' },
      { name: 'admin-settings', label: '系统设置', icon: '⚙', module: 'setting' },
    ],
  },
];

const visibleMenu = computed(() =>
  MENU.map((g) => ({
    ...g,
    items: g.items.filter((i) => {
      if (i.module === 'user' || i.module === 'log' || i.module === 'setting') return auth.isAdmin;
      return auth.canManage;
    }),
  })).filter((g) => g.items.length)
);

const currentTitle = computed(() => route.meta.title || '管理后台');

async function logout() {
  await auth.logout();
  router.push('/login');
}
</script>

<template>
  <div class="min-h-screen bg-ink-50 flex">
    <!-- 侧边栏 -->
    <aside
      class="fixed inset-y-0 left-0 z-40 bg-white border-r border-ink-200 flex flex-col transition-all duration-200"
      :class="[
        collapsed ? 'w-[68px]' : 'w-[236px]',
        mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0',
      ]"
    >
      <div class="h-[60px] flex items-center gap-2.5 px-4 border-b border-ink-200 shrink-0">
        <div class="w-8 h-8 rounded-lg bg-brand-600 text-white grid place-items-center font-bold text-sm shrink-0">R</div>
        <div v-if="!collapsed" class="min-w-0">
          <p class="text-sm font-semibold text-ink-900 leading-tight truncate">资源发布台</p>
          <p class="text-[11px] text-ink-400 leading-tight">Release Hub</p>
        </div>
      </div>

      <nav class="flex-1 overflow-y-auto py-3 px-2.5">
        <div v-for="g in visibleMenu" :key="g.group" class="mb-4">
          <p v-if="!collapsed" class="px-2.5 mb-1.5 text-[11px] font-medium text-ink-400 uppercase tracking-wider">
            {{ g.group }}
          </p>
          <RouterLink
            v-for="item in g.items"
            :key="item.name"
            :to="{ name: item.name }"
            class="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-ink-600 hover:bg-ink-100 hover:text-ink-900 transition-colors mb-0.5"
            :class="route.name === item.name ? 'bg-brand-50 text-brand-700 font-medium' : ''"
            :title="collapsed ? item.label : undefined"
            @click="mobileOpen = false"
          >
            <span class="w-5 text-center text-[15px] shrink-0">{{ item.icon }}</span>
            <span v-if="!collapsed" class="truncate">{{ item.label }}</span>
          </RouterLink>
        </div>
      </nav>

      <div class="p-2.5 border-t border-ink-200 shrink-0">
        <RouterLink
          to="/portal"
          class="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-ink-500 hover:bg-ink-100 hover:text-ink-900 transition-colors"
          :title="collapsed ? '返回门户' : undefined"
        >
          <span class="w-5 text-center">↗</span>
          <span v-if="!collapsed">返回用户门户</span>
        </RouterLink>
      </div>
    </aside>

    <!-- 遮罩（移动端） -->
    <div
      v-if="mobileOpen"
      class="fixed inset-0 z-30 bg-ink-950/40 lg:hidden"
      @click="mobileOpen = false"
    />

    <!-- 主区域 -->
    <div class="flex-1 flex flex-col min-w-0 transition-all duration-200" :class="collapsed ? 'lg:ml-[68px]' : 'lg:ml-[236px]'">
      <header class="h-[60px] bg-white/85 backdrop-blur border-b border-ink-200 flex items-center gap-3 px-4 lg:px-6 sticky top-0 z-20">
        <button class="rh-btn-ghost rh-btn-sm !px-2" aria-label="切换菜单" @click="collapsed = !collapsed">
          <span class="text-base">☰</span>
        </button>
        <button class="rh-btn-ghost rh-btn-sm !px-2 lg:hidden" aria-label="打开菜单" @click="mobileOpen = true">
          <span class="text-base">≡</span>
        </button>

        <h1 class="text-[15px] font-semibold text-ink-900 truncate">{{ currentTitle }}</h1>

        <div class="flex-1" />

        <span class="rh-tag bg-brand-50 text-brand-700 ring-brand-200 hidden sm:inline-flex">
          {{ auth.roleLabel }}
        </span>
        <div class="flex items-center gap-2 pl-2 border-l border-ink-200">
          <div class="w-8 h-8 rounded-full bg-ink-200 text-ink-700 grid place-items-center text-xs font-semibold">
            {{ auth.user?.name?.slice(0, 2) || 'U' }}
          </div>
          <span class="text-sm text-ink-700 hidden sm:inline">{{ auth.user?.name }}</span>
          <button class="rh-btn-ghost rh-btn-sm" title="退出登录" @click="logout">退出</button>
        </div>
      </header>

      <main class="flex-1 p-4 lg:p-6 min-w-0">
        <RouterView v-slot="{ Component }">
          <Transition name="fade" mode="out-in">
            <component :is="Component" />
          </Transition>
        </RouterView>
      </main>
    </div>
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
