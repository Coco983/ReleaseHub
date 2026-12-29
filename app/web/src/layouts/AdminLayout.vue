<script setup>
/**
 * 管理后台布局：左侧深色菜单 + 顶部导航 + 主内容区（PRD §6.2）
 *
 * 视觉：Paper & Pine —— 侧栏用墨绿深色（brand-900），主区用暖纸色。
 * 为什么侧栏要深：后台是「长时间盯数据」的场景，深色侧栏把导航压到
 * 视觉后景，表格与图表才有前排；同时也让后台与门户一眼可区分。
 * 图标全部走内联 SVG（KbIcon），不用字符/emoji —— 本地部署环境经常缺字体。
 */
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import KbIcon from '@/components/kb/KbIcon.vue';

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const collapsed = ref(false);
const mobileOpen = ref(false);

const MENU = [
  { group: '概览', items: [{ name: 'admin-dashboard', label: '仪表盘', icon: 'grid', module: 'dashboard' }] },
  {
    group: '内容管理',
    items: [
      { name: 'admin-documents', label: '文档管理', icon: 'doc', module: 'document' },
      { name: 'admin-videos', label: '视频教程', icon: 'video', module: 'video' },
      { name: 'admin-collections', label: '教程合集', icon: 'book', module: 'collection' },
      { name: 'admin-packages', label: '安装包', icon: 'box', module: 'package' },
      { name: 'admin-products', label: '产品与版本', icon: 'layers', module: 'product' },
    ],
  },
  {
    group: '系统',
    items: [
      { name: 'admin-users', label: '用户权限', icon: 'users', module: 'user' },
      { name: 'admin-logs', label: '操作日志', icon: 'list', module: 'log' },
      { name: 'admin-settings', label: '系统设置', icon: 'sliders', module: 'setting' },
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
  <div class="min-h-screen bg-paper-100 flex">
    <!-- ============ 侧边栏（墨绿深色） ============ -->
    <aside
      class="fixed inset-y-0 left-0 z-40 bg-brand-900 flex flex-col transition-all duration-200
             border-r border-brand-950/60"
      :class="[
        collapsed ? 'w-[68px]' : 'w-[244px]',
        mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0',
      ]"
    >
      <!-- 品牌区 -->
      <div class="h-16 flex items-center gap-2.5 px-4 shrink-0 border-b border-white/[0.07]">
        <div
          class="w-[30px] h-[30px] rounded-[7px] bg-paper-50 text-brand-900 grid place-items-center
                 font-bold text-[11px] tracking-wide shrink-0 shadow-[inset_0_1px_0_rgba(255,255,255,.6)]"
        >
          RH
        </div>
        <div v-if="!collapsed" class="min-w-0">
          <p class="text-[13.5px] font-semibold text-paper-50 leading-none tracking-tight truncate">资源发布台</p>
          <p class="text-[9.5px] text-brand-300/70 leading-none mt-[6px] tracking-label uppercase">Console</p>
        </div>
      </div>

      <!-- 菜单 -->
      <nav class="flex-1 overflow-y-auto py-4 px-2.5">
        <div v-for="g in visibleMenu" :key="g.group" class="mb-5">
          <p
            v-if="!collapsed"
            class="px-2.5 mb-2 text-[9.5px] font-semibold text-brand-300/45 uppercase tracking-label"
          >
            {{ g.group }}
          </p>
          <div v-else class="mx-2.5 mb-2 h-px bg-white/[0.07]" />

          <RouterLink
            v-for="item in g.items"
            :key="item.name"
            :to="{ name: item.name }"
            class="relative flex items-center gap-2.5 rounded-md px-2.5 h-9 mb-0.5 text-[13px]
                   transition-colors duration-150"
            :class="
              route.name === item.name
                ? 'bg-white/[0.10] text-paper-50 font-medium'
                : 'text-brand-100/65 hover:bg-white/[0.06] hover:text-paper-50'
            "
            :title="collapsed ? item.label : undefined"
            @click="mobileOpen = false"
          >
            <!-- 激活态：左侧一道亮绿竖条，比整块变色更克制 -->
            <span
              v-if="route.name === item.name"
              class="absolute left-0 top-1/2 -translate-y-1/2 w-[2.5px] h-4 rounded-r-full bg-brand-300"
            />
            <KbIcon
              :name="item.icon"
              :size="16"
              class="shrink-0"
              :class="route.name === item.name ? 'text-brand-300' : 'text-brand-300/55'"
            />
            <span v-if="!collapsed" class="truncate">{{ item.label }}</span>
          </RouterLink>
        </div>
      </nav>

      <!-- 底部：返回门户 -->
      <div class="p-2.5 border-t border-white/[0.07] shrink-0">
        <RouterLink
          to="/portal"
          class="flex items-center gap-2.5 rounded-md px-2.5 h-9 text-[13px] text-brand-100/60
                 hover:bg-white/[0.06] hover:text-paper-50 transition-colors"
          :title="collapsed ? '返回用户门户' : undefined"
        >
          <KbIcon name="external" :size="16" class="shrink-0 text-brand-300/55" />
          <span v-if="!collapsed">返回用户门户</span>
        </RouterLink>
      </div>
    </aside>

    <!-- 遮罩（移动端） -->
    <div
      v-if="mobileOpen"
      class="fixed inset-0 z-30 bg-ink-950/50 backdrop-blur-[1px] lg:hidden"
      @click="mobileOpen = false"
    />

    <!-- ============ 主区域 ============ -->
    <div
      class="flex-1 flex flex-col min-w-0 transition-all duration-200"
      :class="collapsed ? 'lg:ml-[68px]' : 'lg:ml-[244px]'"
    >
      <header
        class="h-16 bg-paper-50/88 backdrop-blur border-b border-ink-200/80 flex items-center gap-3
               px-4 lg:px-7 sticky top-0 z-20"
      >
        <button class="rh-btn-ghost rh-btn-sm !px-2 !py-1.5" aria-label="切换菜单" @click="collapsed = !collapsed">
          <KbIcon name="menu" :size="17" />
        </button>
        <button class="rh-btn-ghost rh-btn-sm !px-2 !py-1.5 lg:hidden" aria-label="打开菜单" @click="mobileOpen = true">
          <KbIcon name="menu" :size="17" />
        </button>

        <!-- 面包屑：上位是「管理后台」，当前页是标题本体 -->
        <div class="flex items-baseline gap-2 min-w-0">
          <span class="text-2xs text-ink-400 uppercase tracking-label hidden sm:inline">Console</span>
          <span class="text-ink-300 hidden sm:inline">/</span>
          <h1 class="text-[15px] font-semibold text-ink-900 truncate">{{ currentTitle }}</h1>
        </div>

        <div class="flex-1" />

        <span class="rh-tag bg-brand-50 text-brand-700 ring-brand-200 hidden sm:inline-flex">
          {{ auth.roleLabel }}
        </span>
        <div class="flex items-center gap-2.5 pl-3 border-l border-ink-200">
          <div
            class="w-7 h-7 rounded-md bg-brand-700 text-paper-50 grid place-items-center text-[11px]
                   font-semibold shrink-0"
          >
            {{ auth.user?.name?.slice(0, 2) || 'U' }}
          </div>
          <span class="text-[13px] text-ink-700 hidden sm:inline">{{ auth.user?.name }}</span>
          <button class="rh-btn-ghost rh-btn-sm !px-2" title="退出登录" @click="logout">
            <KbIcon name="logout" :size="15" />
          </button>
        </div>
      </header>

      <main class="flex-1 p-4 lg:p-7 min-w-0">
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
