<script setup>
/**
 * 线性图标（内联 SVG）
 * ---------------------------------------------------------------
 * 不引图标库、不引外部字体：本地部署环境经常没有 emoji / 符号字体，
 * 用字符当图标会出现「豆腐块」。这里统一 1.6 描边、16px 网格，
 * 颜色继承 currentColor，深浅色自动跟随。
 */
const props = defineProps({
  name: { type: String, required: true },
  size: { type: [Number, String], default: 16 },
  stroke: { type: [Number, String], default: 1.6 },
});

const PATHS = {
  search: 'M11 11l3.5 3.5M12.5 7.75a4.75 4.75 0 1 1-9.5 0 4.75 4.75 0 0 1 9.5 0z',
  link: 'M9.5 6.5 11 5a3 3 0 0 1 4.24 4.24l-1.5 1.5M6.5 9.5 5 11a3 3 0 0 0 4.24 4.24l1.5-1.5M9 11l2-2',
  print: 'M6 8V4h8v4M6 16H4.5A1.5 1.5 0 0 1 3 14.5v-4A1.5 1.5 0 0 1 4.5 9h11A1.5 1.5 0 0 1 17 10.5v4A1.5 1.5 0 0 1 15.5 16H14M6 12h8v5H6z',
  sun: 'M12 4V2.5M12 21.5V20M4 12H2.5M21.5 12H20M6.3 6.3 5.2 5.2M18.8 18.8l-1.1-1.1M17.7 6.3l1.1-1.1M5.2 18.8l1.1-1.1M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'M6 6l12 12M18 6 6 18',
  'arrow-up': 'M12 19V5M6 11l6-6 6 6',
  chevron: 'M9 6l6 6-6 6',
  doc: 'M7 3h6l4 4v14H7zM13 3v4h4',
  alert: 'M12 8v5M12 16.5v.5M10.3 4.2 3.4 16.4A2 2 0 0 0 5.1 19.4h13.8a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z',
  copy: 'M9 9h9v11H9zM6 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V6',
  refresh: 'M20 12a8 8 0 1 1-2.5-5.8M20 4v4h-4',
  box: 'M12 3 3.5 7.5v9L12 21l8.5-4.5v-9L12 3zM3.5 7.5 12 12l8.5-4.5M12 12v9',
  play: 'M9 6.5v11l9-5.5z',
  filter: 'M4 6h16M7 12h10M10 18h4',
  book: 'M5 4h9a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4zM17 20V7M5 17h12',
  lock: 'M6.5 11V8a5.5 5.5 0 0 1 11 0v3M5 11h14v9H5zM12 14.5v2.5',
  bolt: 'M13 3 5.5 13H11l-1 8 8-10.5h-5.5z',
};
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    :stroke-width="stroke"
    stroke="currentColor"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
    style="flex: 0 0 auto; display: inline-block; vertical-align: -0.15em"
  >
    <path :d="PATHS[props.name] || ''" />
  </svg>
</template>
