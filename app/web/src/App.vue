<script setup>
/**
 * 应用根组件：挂载全局 Toast + 路由出口
 */
import RhToast from '@/components/RhToast.vue';
</script>

<template>
  <RouterView />
  <RhToast />
</template>
