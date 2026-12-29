<script setup>
/**
 * 登录页：管理员 / 内容运营 / 终端用户统一入口
 *
 * 视觉：Paper & Pine。左栏是墨绿「封面」（点阵 + 编号特性），右栏是暖白表单。
 * 分栏比 1.05 : 1 —— 封面稍宽，视线先落在品牌叙事上，再落到表单。
 */
import { ref, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { toastError } from '@/composables/useToast';
import KbIcon from '@/components/kb/KbIcon.vue';

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

const username = ref('');
const password = ref('');
const error = ref('');

const DEMO_ACCOUNTS = [
  { role: '发布管理员', username: 'admin', password: 'admin123', desc: '全部权限 + 用户 / 日志 / 设置' },
  { role: '内容运营', username: 'operator', password: 'operator123', desc: '内容管理与版本发布' },
  { role: '终端用户', username: 'demo', password: 'demo123', desc: '查看需登录的内部资料（门户本身免登录）' },
];

const FEATURES = [
  ['在线编辑与多版本回溯', '每篇文档保留完整版本链，可随时回看与回滚'],
  ['视频教程断点续播', '按播放进度续看，无需从头再来'],
  ['安装包分片上传与校验码', '大文件断点续传，附 SHA256 供下载方核对'],
  ['四级版本结构与升级 API', '产品 / 渠道 / 平台 / 版本，前端自动取最新'],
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
  <div class="min-h-screen grid lg:grid-cols-[1.05fr_1fr] bg-paper-100">
    <!-- ============ 左侧封面 ============ -->
    <div class="hidden lg:flex flex-col justify-between relative overflow-hidden bg-brand-900 p-12 text-paper-50">
      <!-- 点阵底纹：低到几乎看不见，只负责去掉纯色块的「平」 -->
      <div
        class="absolute inset-0 opacity-[0.55] pointer-events-none"
        style="background-image: radial-gradient(circle, rgba(255,255,255,0.09) 1px, transparent 1px); background-size: 22px 22px"
        aria-hidden="true"
      />
      <div
        class="absolute -bottom-32 -left-24 w-[520px] h-[520px] rounded-full bg-brand-700/25 blur-[110px] pointer-events-none"
        aria-hidden="true"
      />

      <div class="relative flex items-center gap-3">
        <div
          class="w-[34px] h-[34px] rounded-[8px] bg-paper-50 text-brand-900 grid place-items-center
                 font-bold text-[12px] tracking-wide shadow-[inset_0_1px_0_rgba(255,255,255,.7)]"
        >
          RH
        </div>
        <div class="leading-none">
          <p class="text-[14px] font-semibold tracking-tight">资源发布台</p>
          <p class="text-[9.5px] text-brand-300/70 tracking-label uppercase mt-[6px]">Release Hub</p>
        </div>
      </div>

      <div class="relative max-w-lg">
        <div class="flex items-center gap-2.5 mb-6">
          <span class="w-6 h-px bg-brand-300/70" />
          <span class="text-2xs font-semibold uppercase tracking-label text-brand-300">发布方控制台</span>
        </div>

        <h1 class="text-[34px] font-bold leading-[1.24] tracking-tightest">
          统一发布出口
          <br />
          文档 · 教程 · 安装包
        </h1>
        <p class="mt-5 text-[14.5px] leading-relaxed text-brand-100/70">
          把分散在网盘与群聊里的交付物集中到一个入口。版本更新只需后台操作，前端自动同步，客户永远拿到最新版。
        </p>

        <ul class="mt-9 divide-y divide-white/10 border-y border-white/10">
          <li v-for="(f, i) in FEATURES" :key="f[0]" class="flex gap-4 py-3">
            <span class="rh-figure text-[11px] text-brand-300/60 pt-0.5 w-4 shrink-0">0{{ i + 1 }}</span>
            <div class="min-w-0">
              <p class="text-[13px] font-medium text-paper-50">{{ f[0] }}</p>
              <p class="text-[11.5px] text-brand-100/50 mt-0.5">{{ f[1] }}</p>
            </div>
          </li>
        </ul>
      </div>

      <p class="relative text-2xs text-brand-300/50 tracking-wide">© 2026 Release Hub · 资源发布台</p>
    </div>

    <!-- ============ 右侧表单 ============ -->
    <div class="flex items-center justify-center px-6 py-12 sm:px-10 bg-paper-50">
      <div class="w-full max-w-[368px]">
        <!-- 小屏品牌 -->
        <div class="lg:hidden flex items-center gap-2.5 mb-9">
          <div class="rh-brandmark">RH</div>
          <div class="leading-none">
            <p class="text-[14px] font-semibold text-ink-900">资源发布台</p>
            <p class="text-2xs text-ink-400 mt-1 tracking-label uppercase">Release Hub</p>
          </div>
        </div>

        <!-- 免登录说明：把「登录」定位成发布方入口，而不是普通用户的门槛 -->
        <div class="mb-8 rounded-md border border-brand-200 bg-brand-50/70 px-4 py-3">
          <p class="text-[12.5px] font-semibold text-brand-800">只是查文档、看教程、下安装包？</p>
          <p class="text-[11.5px] text-brand-700/85 mt-1 leading-relaxed">
            门户完全开放，<strong class="font-semibold">无需登录</strong>即可浏览与下载。此页仅用于发布方管理内容。
          </p>
          <RouterLink
            to="/portal"
            class="inline-flex items-center gap-1 mt-2 text-[12.5px] font-medium text-brand-800 hover:underline underline-offset-2"
          >
            直接返回门户浏览
            <KbIcon name="chevron" :size="13" />
          </RouterLink>
        </div>

        <h2 class="text-[24px] font-bold text-ink-900 tracking-tight">登录</h2>
        <p class="text-[13px] text-ink-500 mt-1.5 mb-7">发布方入口 · 管理文档、教程与安装包版本</p>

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

          <p v-if="error" class="rounded-md bg-clay-50 border border-clay-200 px-3 py-2 text-[12.5px] text-clay-700">
            {{ error }}
          </p>

          <button type="submit" class="rh-btn-primary w-full !py-2.5 text-[14px]" :disabled="auth.loading">
            {{ auth.loading ? '登录中…' : '登录' }}
          </button>
        </form>

        <div class="mt-9">
          <div class="flex items-center gap-3 mb-3">
            <p class="text-2xs font-semibold text-ink-400 uppercase tracking-label shrink-0">演示账号</p>
            <span class="flex-1 h-px bg-ink-200" />
            <p class="text-[10.5px] text-ink-400 shrink-0">点击直接登录</p>
          </div>

          <div class="rounded-md border border-ink-200 divide-y divide-ink-100 overflow-hidden bg-white">
            <button
              v-for="acc in DEMO_ACCOUNTS"
              :key="acc.username"
              class="w-full text-left px-3.5 py-2.5 hover:bg-brand-50/60 transition-colors group flex items-start gap-3"
              @click="useDemo(acc)"
            >
              <span class="text-[12.5px] font-medium text-ink-800 group-hover:text-brand-700 w-[68px] shrink-0 pt-px">
                {{ acc.role }}
              </span>
              <span class="flex-1 min-w-0">
                <code class="text-[11px] text-ink-400 font-mono">{{ acc.username }} / {{ acc.password }}</code>
                <span class="block text-[10.5px] text-ink-400 mt-0.5 truncate">{{ acc.desc }}</span>
              </span>
              <span class="text-ink-300 group-hover:text-brand-600 transition-colors pt-0.5 shrink-0">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
                     stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6" /></svg>
              </span>
            </button>
          </div>
        </div>

        <p class="mt-8 text-center">
          <RouterLink
            to="/portal"
            class="inline-flex items-center gap-1 text-[12.5px] text-ink-500 hover:text-brand-700 transition-colors"
          >
            <KbIcon name="chevron" :size="12" class="rotate-180" />
            返回用户门户
          </RouterLink>
        </p>
      </div>
    </div>
  </div>
</template>
