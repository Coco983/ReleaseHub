<script setup>
/**
 * 404：不套门户顶栏（用户可能根本没连上服务），
 * 但保持与全站同一套纸墨语言 —— 大号衬线数字 + 发丝线 + 几个常用入口。
 */
import { useRouter } from 'vue-router';
const router = useRouter();

const LINKS = [
  { to: '/portal', label: '门户首页' },
  { to: '/portal/docs', label: '操作文档' },
  { to: '/portal/packages', label: '安装文件' },
  { to: '/portal/collections', label: '教程合集' },
];
</script>

<template>
  <div class="min-h-screen grid place-items-center bg-paper-100 px-4">
    <div class="w-full max-w-[470px] text-center">
      <p class="rh-eyebrow">Error 404 · Not Found</p>

      <p class="rh-figure mt-3 text-[88px] leading-none text-brand-700/90">404</p>
      <div class="mx-auto mt-5 h-px w-16 bg-ink-300" />

      <h1 class="mt-5 text-[16px] font-semibold text-ink-900">页面不存在</h1>
      <p class="mt-1.5 text-[13px] leading-relaxed text-ink-500">
        你访问的地址可能已被移动或删除。可以回首页，或从下面的入口重新查找。
      </p>

      <div class="mt-6 flex items-center justify-center gap-2">
        <RouterLink to="/portal" class="rh-btn-primary">返回首页</RouterLink>
        <button class="rh-btn-secondary" @click="router.back()">返回上一页</button>
      </div>

      <div class="mt-8 pt-5 border-t border-ink-200/80">
        <p class="rh-eyebrow mb-3">常用入口</p>
        <div class="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5">
          <RouterLink
            v-for="l in LINKS"
            :key="l.to"
            :to="l.to"
            class="text-[12.5px] text-ink-600 hover:text-brand-700 hover:underline underline-offset-2"
          >
            {{ l.label }}
          </RouterLink>
        </div>
      </div>
    </div>
  </div>
</template>
