import { createRouter, createWebHistory } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

const routes = [
  { path: '/', redirect: '/portal' },

  /* ------------------------- 门户（消费端） ------------------------- */
  {
    path: '/portal',
    component: () => import('@/layouts/PortalLayout.vue'),
    children: [
      { path: '', name: 'portal-home', component: () => import('@/views/portal/PortalHome.vue'), meta: { title: '首页' } },
      { path: 'docs', name: 'portal-docs', component: () => import('@/views/portal/PortalDocuments.vue'), meta: { title: '操作文档' } },
      { path: 'docs/:id', name: 'portal-doc', component: () => import('@/views/portal/PortalDocDetail.vue'), meta: { title: '文档详情' } },
      { path: 'videos', name: 'portal-videos', component: () => import('@/views/portal/PortalVideos.vue'), meta: { title: '视频教程' } },
      { path: 'videos/:id', name: 'portal-video', component: () => import('@/views/portal/PortalVideoDetail.vue'), meta: { title: '视频播放' } },
      { path: 'packages', name: 'portal-packages', component: () => import('@/views/portal/PortalPackages.vue'), meta: { title: '安装文件' } },
      { path: 'collections', name: 'portal-collections', component: () => import('@/views/portal/PortalCollections.vue'), meta: { title: '教程合集' } },
      { path: 'collections/:id', name: 'portal-collection', component: () => import('@/views/portal/PortalCollectionDetail.vue'), meta: { title: '合集详情' } },
      { path: 'search', name: 'portal-search', component: () => import('@/views/portal/PortalSearch.vue'), meta: { title: '搜索结果' } },
    ],
  },

  /* ------------------------- 认证 ------------------------- */
  { path: '/login', name: 'login', component: () => import('@/views/Login.vue'), meta: { title: '登录' } },

  /* ------------------------- 管理后台（发布端） ------------------------- */
  {
    path: '/admin',
    component: () => import('@/layouts/AdminLayout.vue'),
    meta: { requiresAuth: true },
    children: [
      { path: '', name: 'admin-dashboard', component: () => import('@/views/admin/Dashboard.vue'), meta: { title: '仪表盘', module: 'dashboard' } },
      { path: 'documents', name: 'admin-documents', component: () => import('@/views/admin/Documents.vue'), meta: { title: '文档管理', module: 'document' } },
      { path: 'documents/:id', name: 'admin-document-edit', component: () => import('@/views/admin/DocumentEditor.vue'), meta: { title: '编辑文档', module: 'document' } },
      { path: 'videos', name: 'admin-videos', component: () => import('@/views/admin/Videos.vue'), meta: { title: '视频管理', module: 'video' } },
      { path: 'packages', name: 'admin-packages', component: () => import('@/views/admin/Packages.vue'), meta: { title: '安装包管理', module: 'package' } },
      { path: 'collections', name: 'admin-collections', component: () => import('@/views/admin/Collections.vue'), meta: { title: '教程合集', module: 'collection' } },
      { path: 'products', name: 'admin-products', component: () => import('@/views/admin/Products.vue'), meta: { title: '产品与版本', module: 'product' } },
      { path: 'users', name: 'admin-users', component: () => import('@/views/admin/Users.vue'), meta: { title: '用户权限', module: 'user' } },
      { path: 'logs', name: 'admin-logs', component: () => import('@/views/admin/Logs.vue'), meta: { title: '操作日志', module: 'log' } },
      { path: 'settings', name: 'admin-settings', component: () => import('@/views/admin/Settings.vue'), meta: { title: '系统设置', module: 'setting' } },
    ],
  },

  { path: '/:pathMatch(.*)*', name: 'not-found', component: () => import('@/views/NotFound.vue') },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
  // 锚点跳转（如首页统计「4 个产品」→ #products、以及「看看能做什么 ↓」）：
  // 原先写死 { top: 0 } 会覆盖浏览器原生锚点滚动，hash 变了但页面不动。
  // 目标 section 带 scroll-mt-20，可直接交给 router 处理偏移。
  scrollBehavior: (to, from, saved) => {
    if (saved) return saved;
    if (to.hash) return { el: to.hash, behavior: 'smooth' };
    return { top: 0 };
  },
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.ready) await auth.bootstrap();

  if (to.meta.requiresAuth && !auth.isLoggedIn) {
    return { name: 'login', query: { redirect: to.fullPath } };
  }
  if (to.meta.module === 'user' && !auth.isAdmin) {
    return { name: 'admin-dashboard' };
  }
  if (to.meta.module === 'log' && !auth.isAdmin) {
    return { name: 'admin-dashboard' };
  }
  if (to.meta.module === 'setting' && !auth.isAdmin) {
    return { name: 'admin-dashboard' };
  }
  return true;
});

router.afterEach((to) => {
  document.title = to.meta.title ? `${to.meta.title} · Release Hub` : '资源发布台 Release Hub';
});

export default router;
