<script setup>
/**
 * 门户受限内容提示
 *
 * 用户反馈「普通用户访问无需验证登录」后的产品约定：
 *   · 门户绝大多数内容对游客开放，登录不是门槛；
 *   · 只有发布方显式标记 login_required / role 的单条资源才提示登录；
 *   · 提示必须是「局部、可回退、能一键回跳」，不能把整页/整站变成登录墙。
 *
 * 视觉：描边方块图标 + 标题 + 说明 + 一条安静的提示条，
 * 不用 emoji、不用红色警告底（这不是错误，只是权限边界）。
 */
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import KbIcon from '@/components/kb/KbIcon.vue';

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
  <div class="max-w-[560px] mx-auto px-4 py-16">
    <div class="text-center">
      <div class="w-14 h-14 mx-auto rounded-xl border border-ink-200 bg-paper-50 grid place-items-center text-ink-500 mb-6">
        <KbIcon :name="needLogin ? 'lock' : 'alert'" :size="22" />
      </div>

      <p class="rh-eyebrow">Restricted</p>
      <h1 class="mt-2 text-[22px] font-semibold tracking-tight text-ink-900">
        {{ needLogin ? '这份资料需要登录后查看' : '当前账号无法查看这份资料' }}
      </h1>
      <p class="mt-3 text-[13.5px] leading-relaxed text-ink-500">
        {{ message }}
      </p>
    </div>

    <!-- 免登录说明：一条安静的左侧竖线提示，不做彩色大盒子 -->
    <div class="mt-8 pl-3.5 border-l-2 border-brand-600/70">
      <p class="text-[13px] leading-relaxed text-ink-700">
        <strong class="font-semibold text-ink-900">门户无需登录</strong>：文档、视频教程、安装包的浏览与下载都直接开放，
        只有发布方单独标记的少量内部资料才需要账号。
      </p>
    </div>

    <div class="mt-8 flex flex-wrap items-center justify-center gap-2.5">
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
</template>
