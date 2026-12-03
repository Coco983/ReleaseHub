<script setup>
/**
 * 门户受限内容提示
 *
 * 用户反馈「普通用户访问无需验证登录」后的产品约定：
 *   · 门户绝大多数内容对游客开放，登录不是门槛；
 *   · 只有发布方显式标记 login_required / role 的单条资源才提示登录；
 *   · 提示必须是「局部、可回退、能一键回跳」，不能把整页/整站变成登录墙。
 */
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

const props = defineProps({
  code: { type: String, default: '' },
  message: { type: String, default: '该内容暂不可访问' },
  backTo: { type: Object, default: () => ({ name: 'portal-home' }) },
  backLabel: { type: String, default: '返回首页' },
});

const route = useRoute();
const auth = useAuthStore();

const needLogin = computed(() => props.code === 'LOGIN_REQUIRED' && !auth.isLoggedIn);
const loginTo = computed(() => ({ name: 'login', query: { redirect: route.fullPath } }));
</script>

<template>
  <div class="max-w-2xl mx-auto px-4 py-14">
    <div class="rh-card p-7 sm:p-9 text-center">
      <div class="w-14 h-14 mx-auto rounded-2xl bg-brand-50 text-brand-600 grid place-items-center text-2xl mb-5">
        {{ needLogin ? '🔒' : '⛔' }}
      </div>
      <h1 class="text-xl font-semibold text-ink-900">
        {{ needLogin ? '这份资料需要登录后查看' : '当前账号无法查看这份资料' }}
      </h1>
      <p class="text-sm text-ink-500 mt-2.5 leading-relaxed">
        {{ message }}
      </p>

      <div class="mt-5 rounded-lg bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm text-emerald-800 text-left leading-relaxed">
        ✅ <strong>门户无需登录</strong>：文档、视频教程、安装包的浏览与下载都直接开放，
        只有发布方单独标记的少量内部资料才需要账号。
      </div>

      <div class="mt-6 flex flex-wrap items-center justify-center gap-2.5">
        <RouterLink v-if="needLogin" :to="loginTo" class="rh-btn-primary">
          登录后返回本页
        </RouterLink>
        <RouterLink :to="backTo" class="rh-btn-secondary">
          {{ backLabel }}
        </RouterLink>
        <RouterLink :to="{ name: 'portal-search' }" class="rh-btn-ghost">
          去全站搜索
        </RouterLink>
      </div>
    </div>
  </div>
</template>
