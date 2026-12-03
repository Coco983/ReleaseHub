<script setup>
/**
 * 登录页：管理员 / 内容运营 / 终端用户统一入口
 */
import { ref, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { toastError } from '@/composables/useToast';

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

const username = ref('');
const password = ref('');
const error = ref('');

const DEMO_ACCOUNTS = [
  { role: '发布管理员', username: 'admin', password: 'admin123', desc: '全部权限 + 用户/日志/设置' },
  { role: '内容运营', username: 'operator', password: 'operator123', desc: '内容管理与版本发布' },
  { role: '终端用户', username: 'demo', password: 'demo123', desc: '查看需登录的内部资料（门户本身免登录）' },
];

function fill(acc) {
  username.value = acc.username;
  password.value = acc.password;
  error.value = '';
}

async function submit() {
  error.value = '';
  if (!username.value.trim() || !password.value) {
    error.value = '请输入用户名与密码';
    return;
  }
  try {
    await auth.login(username.value.trim(), password.value);
    // 普通用户访问门户不需要登录：从门户主动点进来的终端用户，登录后应回到原页面，
    // 而不是被丢进 /admin 再被路由守卫弹回来形成死循环。
    const redirect = route.query.redirect ? String(route.query.redirect) : '';
    if (redirect.startsWith('/portal')) return router.replace(redirect);
    return router.replace(auth.canManage ? redirect || '/admin' : '/portal');
  } catch (e) {
    error.value = e.message || '登录失败';
  }
}

function useDemo(acc) {
  fill(acc);
  submit();
}

onMounted(() => {
  if (auth.isLoggedIn) router.replace(auth.canManage ? '/admin' : '/portal');
});
</script>

<template>
  <div class="min-h-screen grid lg:grid-cols-2 bg-white">
    <!-- 左侧品牌区 -->
    <div class="hidden lg:flex flex-col justify-between bg-gradient-to-br from-brand-700 via-brand-600 to-brand-800 p-12 text-white">
      <div class="flex items-center gap-3">
        <div class="w-10 h-10 rounded-xl bg-white/15 backdrop-blur grid place-items-center font-bold">R</div>
        <div class="leading-tight">
          <p class="font-semibold">资源发布台</p>
          <p class="text-xs text-white/70">Release Hub</p>
        </div>
      </div>

      <div class="max-w-md">
        <h1 class="text-3xl font-bold leading-tight tracking-tight">
          统一发布出口<br />文档 · 教程 · 安装包
        </h1>
        <p class="mt-4 text-white/75 leading-relaxed">
          把分散在网盘与群聊里的交付物集中到一个入口。版本更新只需后台操作，前端自动同步，客户永远拿到最新版。
        </p>
        <div class="mt-8 space-y-2.5">
          <p v-for="f in ['在线编辑与多版本回溯', '视频教程断点续播', '安装包分片上传与校验码', '四级版本结构与自动升级 API']" :key="f" class="flex items-center gap-2.5 text-sm text-white/85">
            <span class="w-5 h-5 rounded-full bg-white/15 grid place-items-center text-[11px]">✓</span>
            {{ f }}
          </p>
        </div>
      </div>

      <p class="text-xs text-white/50">© 2026 Release Hub · 资源发布台</p>
    </div>

    <!-- 右侧表单 -->
    <div class="flex items-center justify-center p-6 sm:p-10">
      <div class="w-full max-w-sm">
        <div class="lg:hidden flex items-center gap-2.5 mb-8">
          <div class="w-9 h-9 rounded-lg bg-brand-600 text-white grid place-items-center font-bold">R</div>
          <div class="leading-tight">
            <p class="font-semibold text-ink-900">资源发布台</p>
            <p class="text-xs text-ink-400">Release Hub</p>
          </div>
        </div>

        <!-- 免登录说明：把「登录」定位成发布方入口，而不是普通用户的门槛 -->
        <div class="mb-6 rounded-lg bg-emerald-50 border border-emerald-200 px-4 py-3">
          <p class="text-sm font-medium text-emerald-800">只是查文档、看教程、下安装包？</p>
          <p class="text-xs text-emerald-700 mt-1 leading-relaxed">
            门户完全开放，<strong>无需登录</strong>即可浏览与下载。登录仅用于发布方管理内容，
            或查看被单独标记的少量内部资料。
          </p>
          <RouterLink to="/portal" class="inline-block mt-2 text-sm font-medium text-emerald-800 underline underline-offset-2 hover:text-emerald-900">
            直接返回门户浏览 →
          </RouterLink>
        </div>

        <h2 class="text-2xl font-bold text-ink-900">登录</h2>
        <p class="text-sm text-ink-500 mt-1.5 mb-7">发布方入口 · 管理文档、教程与安装包版本</p>

        <form class="space-y-4" @submit.prevent="submit">
          <div>
            <label class="rh-label" for="username">用户名</label>
            <input
              id="username"
              v-model="username"
              type="text"
              autocomplete="username"
              class="rh-input"
              placeholder="请输入用户名"
            />
          </div>
          <div>
            <label class="rh-label" for="password">密码</label>
            <input
              id="password"
              v-model="password"
              type="password"
              autocomplete="current-password"
              class="rh-input"
              placeholder="请输入密码"
            />
          </div>

          <p v-if="error" class="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
            {{ error }}
          </p>

          <button type="submit" class="rh-btn-primary w-full !py-2.5" :disabled="auth.loading">
            {{ auth.loading ? '登录中…' : '登录' }}
          </button>
        </form>

        <div class="mt-8">
          <p class="text-xs font-medium text-ink-400 mb-2.5 uppercase tracking-wider">演示账号（点击直接登录）</p>
          <div class="space-y-2">
            <button
              v-for="acc in DEMO_ACCOUNTS"
              :key="acc.username"
              class="w-full text-left rounded-lg border border-ink-200 px-3.5 py-2.5 hover:border-brand-300 hover:bg-brand-50/40 transition-colors group"
              @click="useDemo(acc)"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="text-sm font-medium text-ink-800 group-hover:text-brand-700">{{ acc.role }}</span>
                <code class="text-[11px] text-ink-400">{{ acc.username }} / {{ acc.password }}</code>
              </div>
              <p class="text-xs text-ink-400 mt-0.5">{{ acc.desc }}</p>
            </button>
          </div>
        </div>

        <p class="mt-8 text-center text-sm text-ink-400">
          <RouterLink to="/portal" class="text-brand-600 hover:text-brand-700">← 返回用户门户</RouterLink>
        </p>
      </div>
    </div>
  </div>
</template>
