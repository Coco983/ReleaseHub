<script setup>
/**
 * 仪表盘：KPI + 访问趋势 + 资源类型分布 + 热门榜 + 最近日志 + 存储占用
 *
 * 视觉：Paper & Pine
 *   · KPI 不做六张碎卡，改成一条「数据条」：6 格用 1px 发丝线分隔，
 *     数字用衬线（.rh-figure）+ 等宽位，读起来像一份档案而不是六个气泡。
 *   · 图表配色跟随品牌：访问 = 墨绿，下载 = 赤陶，与全站色板同源。
 */
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import * as echarts from 'echarts/core';
import { LineChart, PieChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { adminApi } from '@/api';
import { toastError } from '@/composables/useToast';
import { formatNumber, formatTime } from '@/composables/useFormat';

echarts.use([LineChart, PieChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

/* ---- 图表色板（与 tailwind.config.js 同源，改色只改这里一处） ---- */
const C = {
  brand: '#1D5C47',
  brandSoft: 'rgba(29, 92, 71, 0.10)',
  clay: '#BE6740',
  claySoft: 'rgba(190, 103, 64, 0.10)',
  pie: ['#1D5C47', '#5B9781', '#BBD8C9', '#BE6740'],
  axis: '#9A9186',
  axisLine: '#CFC9BC',
  split: '#F1EEE6',
  ink: '#57514A',
};

const loading = ref(true);
const error = ref('');
const data = ref(null);

const trendRef = ref(null);
const typeRef = ref(null);
let trendChart = null;
let typeChart = null;

const ACTION_LABELS = {
  login: '登录',
  logout: '登出',
  create: '新建',
  update: '更新',
  delete: '删除',
  upload_init: '上传初始化',
  upload_merge: '上传合并',
  release: '发布版本',
  change_status: '状态变更',
  rollback: '回滚',
  import: '导入',
  update_password: '修改密码',
  init: '初始化',
};

const KPI = computed(() => {
  const c = data.value?.counts || {};
  return [
    { key: 'products', label: '产品数', value: c.products ?? 0, unit: '个' },
    { key: 'documents', label: '文档数', value: c.documents ?? 0, unit: '篇' },
    { key: 'videos', label: '视频数', value: c.videos ?? 0, unit: '个' },
    { key: 'packages', label: '安装包', value: c.packages ?? 0, unit: '个' },
    { key: 'totalViews', label: '总浏览量', value: c.totalViews ?? 0, unit: '次' },
    { key: 'totalDownloads', label: '总下载量', value: c.totalDownloads ?? 0, unit: '次' },
  ];
});

const TYPE_LABELS = {
  document: '文档',
  video: '视频',
  package: '安装包',
  search: '搜索',
};

async function load() {
  loading.value = true;
  error.value = '';
  try {
    data.value = await adminApi.dashboard();
    // 先退出加载态让图表容器进入 DOM，再初始化 ECharts
    loading.value = false;
    await nextTick();
    renderCharts();
  } catch (e) {
    error.value = e?.message || '加载仪表盘数据失败';
    toastError(error.value);
  } finally {
    loading.value = false;
  }
}

/**
 * 补齐近 14 天中缺失的日期（服务端只返回有访问记录的日期），
 * 保证折线图的 X 轴连续，且单日数据点也能显示 symbol。
 */
function fillTrend(trend) {
  const map = new Map((trend || []).map((t) => [t.day, t]));
  const out = [];
  const today = new Date();
  for (let i = 13; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const row = map.get(key);
    out.push({
      day: key,
      views: Number(row?.views) || 0,
      downloads: Number(row?.downloads) || 0,
    });
  }
  return out;
}

function renderCharts() {
  const d = data.value;
  if (!d) return;

  // 趋势折线图
  const trendEl = trendRef.value;
  if (trendEl) {
    // 容器被重新渲染时（v-if 切换）旧的实例会失效，这里按 DOM 重新绑定
    const bound = echarts.getInstanceByDom(trendEl);
    if (bound) trendChart = bound;
    else trendChart = echarts.init(trendEl);
    const trend = fillTrend(d.trend);
    trendChart.setOption({
      grid: { top: 30, right: 16, bottom: 26, left: 40 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#fff',
        borderColor: '#E4E0D7',
        borderWidth: 1,
        textStyle: { color: C.ink, fontSize: 12 },
        axisPointer: { lineStyle: { color: '#CFC9BC', type: 'dashed' } },
      },
      legend: {
        data: ['访问', '下载'],
        right: 0,
        top: 0,
        itemWidth: 9,
        itemHeight: 9,
        itemGap: 16,
        icon: 'roundRect',
        textStyle: { fontSize: 12, color: C.ink },
      },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: trend.map((t) => t.day.slice(5)),
        axisLine: { lineStyle: { color: C.axisLine } },
        axisLabel: { color: C.axis, fontSize: 11, interval: 1 },
        axisTick: { show: false },
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        splitLine: { lineStyle: { color: C.split } },
        axisLabel: { color: C.axis, fontSize: 11 },
      },
      series: [
        {
          name: '访问',
          type: 'line',
          smooth: true,
          showSymbol: true,
          symbolSize: 5,
          data: trend.map((t) => t.views),
          lineStyle: { width: 2, color: C.brand },
          itemStyle: { color: C.brand },
          areaStyle: { color: C.brandSoft },
        },
        {
          name: '下载',
          type: 'line',
          smooth: true,
          showSymbol: true,
          symbolSize: 5,
          data: trend.map((t) => t.downloads),
          lineStyle: { width: 2, color: C.clay },
          itemStyle: { color: C.clay },
          areaStyle: { color: C.claySoft },
        },
      ],
    });
  }

  // 资源类型分布饼图
  const typeEl = typeRef.value;
  if (typeEl) {
    const bound = echarts.getInstanceByDom(typeEl);
    if (bound) typeChart = bound;
    else typeChart = echarts.init(typeEl);
    const byType = d.byType || [];
    typeChart.setOption({
      tooltip: {
        trigger: 'item',
        formatter: '{b}: {c} ({d}%)',
        backgroundColor: '#fff',
        borderColor: '#E4E0D7',
        textStyle: { color: C.ink, fontSize: 12 },
      },
      legend: {
        bottom: 0,
        itemWidth: 9,
        itemHeight: 9,
        itemGap: 14,
        icon: 'roundRect',
        textStyle: { fontSize: 12, color: C.ink },
      },
      color: C.pie,
      series: [
        {
          type: 'pie',
          radius: ['50%', '72%'],
          center: ['50%', '43%'],
          avoidLabelOverlap: true,
          itemStyle: { borderColor: '#fff', borderWidth: 2 },
          label: { show: false },
          data: byType.map((t) => ({ name: TYPE_LABELS[t.type] || t.type, value: Number(t.count) || 0 })),
        },
      ],
    });
  }
}

function onResize() {
  echarts.getInstanceByDom(trendRef.value)?.resize();
  echarts.getInstanceByDom(typeRef.value)?.resize();
}

watch(
  () => data.value,
  async () => {
    await nextTick();
    renderCharts();
  }
);

onMounted(() => {
  load();
  window.addEventListener('resize', onResize);
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize);
  trendChart?.dispose();
  typeChart?.dispose();
  trendChart = null;
  typeChart = null;
});
</script>

<template>
  <div class="space-y-5">
    <!-- 页头 -->
    <div class="flex flex-wrap items-end justify-between gap-3 pb-1">
      <div>
        <p class="rh-eyebrow">Overview · 今日</p>
        <h2 class="mt-1 text-[21px] font-semibold text-ink-900 tracking-tight">概览</h2>
        <p class="text-[13px] text-ink-500 mt-1">资源发布台的整体内容与访问情况</p>
      </div>
      <button class="rh-btn-secondary rh-btn-sm" :disabled="loading" @click="load">
        <span :class="loading ? 'animate-spin inline-block' : ''">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
               stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.5-5.8M20 4v4h-4" /></svg>
        </span>
        刷新数据
      </button>
    </div>

    <!-- 加载态 -->
    <div
      v-if="loading"
      class="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-px bg-ink-200/70 rounded-lg
             overflow-hidden border border-ink-200/80"
    >
      <div v-for="i in 6" :key="i" class="bg-white p-4">
        <div class="h-2.5 w-14 rounded bg-ink-100 animate-pulse" />
        <div class="mt-3 h-7 w-16 rounded bg-ink-100 animate-pulse" />
      </div>
    </div>

    <!-- 错误态 -->
    <div v-else-if="error" class="rh-card p-10 text-center">
      <p class="text-sm text-clay-700">{{ error }}</p>
      <button class="rh-btn-secondary rh-btn-sm mt-4" @click="load">重新加载</button>
    </div>

    <template v-else>
      <!-- ============ KPI 数据条：一格一线，不做六张碎卡 ============ -->
      <div
        class="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-px bg-ink-200/70 rounded-lg
               overflow-hidden border border-ink-200/80"
      >
        <div v-for="(k, i) in KPI" :key="k.key" class="bg-white px-4 py-3.5 group hover:bg-paper-50 transition-colors">
          <p class="text-2xs text-ink-500 flex items-center gap-1.5">
            <span
              class="w-1 h-1 rounded-full"
              :class="i < 4 ? 'bg-brand-400' : 'bg-clay-400'"
            />
            {{ k.label }}
          </p>
          <p class="mt-2 flex items-baseline gap-1">
            <span class="rh-figure text-[26px]">{{ formatNumber(k.value) }}</span>
            <span class="text-2xs text-ink-400">{{ k.unit }}</span>
          </p>
        </div>
      </div>
    </template>

    <!-- 图表区：容器始终挂载，避免 ECharts 实例与 DOM 失联 -->
    <div class="grid grid-cols-1 xl:grid-cols-3 gap-4" :class="loading || error ? 'hidden' : ''">
      <div class="rh-card p-5 xl:col-span-2">
        <div class="flex items-baseline justify-between mb-2">
          <h3 class="text-[13.5px] font-semibold text-ink-900 tracking-wide">近 14 天访问 / 下载趋势</h3>
          <span class="text-2xs text-ink-400 uppercase tracking-label">14d</span>
        </div>
        <div ref="trendRef" class="h-64 w-full" />
      </div>
      <div class="rh-card p-5">
        <div class="flex items-baseline justify-between mb-2">
          <h3 class="text-[13.5px] font-semibold text-ink-900 tracking-wide">资源类型分布</h3>
          <span class="text-2xs text-ink-400 uppercase tracking-label">Mix</span>
        </div>
        <div ref="typeRef" class="h-64 w-full" />
      </div>
    </div>

    <template v-if="!loading && !error">
      <!-- 榜单 + 日志 -->
      <div class="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div class="rh-card">
          <header class="px-5 py-3 border-b border-ink-200/80 flex items-baseline justify-between">
            <h3 class="text-[13.5px] font-semibold text-ink-900 tracking-wide">热门文档</h3>
            <span class="text-2xs text-ink-400 uppercase tracking-label">Top 5</span>
          </header>
          <ul class="px-5 divide-y divide-ink-100">
            <li v-for="(d, i) in data.topDocuments || []" :key="d.id" class="flex items-baseline gap-3 py-2.5">
              <span class="rh-figure text-[12px] w-3 shrink-0" :class="i === 0 ? 'text-clay-600' : 'text-ink-400'">
                {{ i + 1 }}
              </span>
              <span class="flex-1 min-w-0 truncate text-[13px] text-ink-700">{{ d.title }}</span>
              <span class="text-2xs text-ink-400 tabular-nums shrink-0">{{ formatNumber(d.view_count) }} 浏览</span>
            </li>
            <li v-if="!(data.topDocuments || []).length" class="py-8 text-center text-sm text-ink-400">暂无数据</li>
          </ul>
        </div>

        <div class="rh-card">
          <header class="px-5 py-3 border-b border-ink-200/80 flex items-baseline justify-between">
            <h3 class="text-[13.5px] font-semibold text-ink-900 tracking-wide">热门安装包</h3>
            <span class="text-2xs text-ink-400 uppercase tracking-label">Top 5</span>
          </header>
          <ul class="px-5 divide-y divide-ink-100">
            <li v-for="(p, i) in data.topPackages || []" :key="p.id" class="flex items-baseline gap-3 py-2.5">
              <span class="rh-figure text-[12px] w-3 shrink-0" :class="i === 0 ? 'text-clay-600' : 'text-ink-400'">
                {{ i + 1 }}
              </span>
              <span class="flex-1 min-w-0">
                <span class="block truncate text-[13px] text-ink-700">{{ p.name }}</span>
                <span class="block text-2xs text-ink-400 mt-0.5">
                  {{ p.product_name || '—' }} · <span class="rh-figure">v{{ p.version }}</span>
                </span>
              </span>
              <span class="text-2xs text-ink-400 tabular-nums shrink-0">{{ formatNumber(p.download_count) }} 下载</span>
            </li>
            <li v-if="!(data.topPackages || []).length" class="py-8 text-center text-sm text-ink-400">暂无数据</li>
          </ul>
        </div>

        <div class="rh-card">
          <header class="px-5 py-3 border-b border-ink-200/80 flex items-baseline justify-between">
            <h3 class="text-[13.5px] font-semibold text-ink-900 tracking-wide">最近操作日志</h3>
            <RouterLink to="/admin/logs" class="text-2xs text-brand-700 hover:underline">全部</RouterLink>
          </header>
          <ul class="px-5 divide-y divide-ink-100">
            <li v-for="l in data.recentLogs || []" :key="l.id" class="py-2.5">
              <div class="flex items-center gap-2">
                <span class="rh-tag bg-brand-50 text-brand-700 ring-brand-200">
                  {{ ACTION_LABELS[l.action] || l.action }}
                </span>
                <span class="text-2xs text-ink-500 truncate">{{ l.username || '—' }}</span>
                <span class="ml-auto text-[10.5px] text-ink-400 shrink-0 tabular-nums">{{ formatTime(l.created_at) }}</span>
              </div>
              <p class="mt-1 text-2xs text-ink-500 truncate">{{ l.detail || '—' }}</p>
            </li>
            <li v-if="!(data.recentLogs || []).length" class="py-8 text-center text-sm text-ink-400">暂无日志</li>
          </ul>
        </div>
      </div>

      <!-- 存储占用：做成一条横向数据条 -->
      <div class="rh-card px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div class="flex items-center gap-3">
          <span class="w-8 h-8 rounded-md bg-paper-200 text-ink-600 grid place-items-center">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"
                 stroke-linecap="round" stroke-linejoin="round">
              <ellipse cx="12" cy="6" rx="8" ry="3" /><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
            </svg>
          </span>
          <div>
            <p class="text-[13px] font-semibold text-ink-900">存储占用</p>
            <p class="text-2xs text-ink-500 mt-0.5">
              共 {{ formatNumber(data.counts?.packages) }} 个安装包 · 视频播放 {{ formatNumber(data.counts?.totalVideoViews) }} 次
            </p>
          </div>
        </div>
        <div class="text-right">
          <p class="rh-figure text-[22px]">{{ data.storageText || '0 B' }}</p>
          <p class="text-2xs text-ink-400 mt-0.5">已上传安装包合计</p>
        </div>
      </div>
    </template>
  </div>
</template>
