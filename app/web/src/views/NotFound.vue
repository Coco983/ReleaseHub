<script setup>
import { useRouter } from 'vue-router';
const router = useRouter();
</script>

<template>
  <div class="min-h-screen grid place-items-center bg-ink-50 px-4">
    <div class="text-center">
      <p class="text-6xl font-bold text-brand-600">404</p>
      <h1 class="mt-4 text-lg font-semibold text-ink-900">页面不存在</h1>
      <p class="mt-2 text-sm text-ink-500">你访问的地址可能已被移动或删除。</p>
      <div class="mt-6 flex items-center justify-center gap-2.5">
        <RouterLink to="/portal" class="rh-btn-primary">返回首页</RouterLink>
        <button class="rh-btn-secondary" @click="router.back()">返回上一页</button>
      </div>
    </div>
  </div>
</template>
