<script setup>
/**
 * 仪表盘：KPI + 访问趋势 + 资源类型分布 + 热门榜 + 最近日志 + 存储占用
 */
import { ref, reactive, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import * as echarts from 'echarts/core';
import { LineChart, PieChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { adminApi } from '@/api';
import { toastError } from '@/composables/useToast';
import { formatNumber, formatTime } from '@/composables/useFormat';

echarts.use([LineChart, PieChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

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
    { key: 'packages', label: '安装包数', value: c.packages ?? 0, unit: '个' },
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
      grid: { top: 24, right: 16, bottom: 28, left: 44 },
      tooltip: { trigger: 'axis' },
      legend: { data: ['访问', '下载'], right: 0, top: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 12, color: '#667590' } },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: trend.map((t) => t.day.slice(5)),
        axisLine: { lineStyle: { color: '#d5dae3' } },
        axisLabel: { color: '#8593ab', fontSize: 11, interval: 1 },
        axisTick: { show: false },
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        splitLine: { lineStyle: { color: '#eceef2' } },
        axisLabel: { color: '#8593ab', fontSize: 11 },
      },
      series: [
        {
          name: '访问',
          type: 'line',
          smooth: true,
          showSymbol: true,
          symbolSize: 5,
          data: trend.map((t) => t.views),
          lineStyle: { width: 2, color: '#3366f5' },
          itemStyle: { color: '#3366f5' },
          areaStyle: { color: 'rgba(51,102,245,0.10)' },
        },
        {
          name: '下载',
          type: 'line',
          smooth: true,
          showSymbol: true,
          symbolSize: 5,
          data: trend.map((t) => t.downloads),
          lineStyle: { width: 2, color: '#10b981' },
          itemStyle: { color: '#10b981' },
          areaStyle: { color: 'rgba(16,185,129,0.08)' },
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
      tooltip: { trigger: 'item', formatter: '{b}: {c} ({d}%)' },
      legend: { bottom: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 12, color: '#667590' } },
      color: ['#3366f5', '#8eb6ff', '#10b981', '#f59e0b'],
      series: [
        {
          type: 'pie',
          radius: ['48%', '72%'],
          center: ['50%', '44%'],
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
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="text-lg font-semibold text-ink-900">概览</h2>
        <p class="text-sm text-ink-500 mt-0.5">资源发布台的整体内容与访问情况</p>
      </div>
      <button class="rh-btn-secondary rh-btn-sm" :disabled="loading" @click="load">刷新数据</button>
    </div>

    <!-- 加载态 -->
    <div v-if="loading" class="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
      <div v-for="i in 6" :key="i" class="rh-card p-4">
        <div class="h-3 w-16 rounded bg-ink-100 animate-pulse" />
        <div class="mt-3 h-7 w-20 rounded bg-ink-100 animate-pulse" />
      </div>
    </div>

    <!-- 错误态 -->
    <div v-else-if="error" class="rh-card p-10 text-center">
      <p class="text-sm text-red-600">{{ error }}</p>
      <button class="rh-btn-secondary rh-btn-sm mt-4" @click="load">重新加载</button>
    </div>

    <template v-else>
      <!-- KPI -->
      <div class="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        <div v-for="k in KPI" :key="k.key" class="rh-card p-4 rh-card-hover">
          <p class="text-xs text-ink-500">{{ k.label }}</p>
          <p class="mt-2 text-2xl font-semibold text-ink-900 tabular-nums">{{ formatNumber(k.value) }}</p>
          <p class="mt-0.5 text-[11px] text-ink-400">{{ k.unit }}</p>
        </div>
      </div>
    </template>

    <!-- 图表区：容器始终挂载，避免 ECharts 实例与 DOM 失联 -->
    <div
      class="grid grid-cols-1 xl:grid-cols-3 gap-4"
      :class="loading || error ? 'hidden' : ''"
    >
      <div class="rh-card p-5 xl:col-span-2">
        <div class="flex items-center justify-between mb-1">
          <h3 class="text-sm font-semibold text-ink-900">近 14 天访问 / 下载趋势</h3>
        </div>
        <div ref="trendRef" class="h-64 w-full" />
      </div>
      <div class="rh-card p-5">
        <h3 class="text-sm font-semibold text-ink-900 mb-1">资源类型分布</h3>
        <div ref="typeRef" class="h-64 w-full" />
      </div>
    </div>

    <template v-if="!loading && !error">
      <!-- 榜单 + 日志 -->
      <div class="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div class="rh-card">
          <header class="px-5 py-3.5 border-b border-ink-200">
            <h3 class="text-sm font-semibold text-ink-900">热门文档 Top 5</h3>
          </header>
          <ul class="divide-y divide-ink-100">
            <li
              v-for="(d, i) in data.topDocuments || []"
              :key="d.id"
              class="flex items-center gap-3 px-5 py-3"
            >
              <span class="w-5 h-5 shrink-0 rounded bg-ink-100 text-ink-500 text-[11px] grid place-items-center font-medium">
                {{ i + 1 }}
              </span>
              <span class="flex-1 min-w-0 truncate text-sm text-ink-800">{{ d.title }}</span>
              <span class="text-xs text-ink-400 tabular-nums shrink-0">{{ formatNumber(d.view_count) }} 浏览</span>
            </li>
            <li v-if="!(data.topDocuments || []).length" class="px-5 py-8 text-center text-sm text-ink-400">
              暂无数据
            </li>
          </ul>
        </div>

        <div class="rh-card">
          <header class="px-5 py-3.5 border-b border-ink-200">
            <h3 class="text-sm font-semibold text-ink-900">热门安装包 Top 5</h3>
          </header>
          <ul class="divide-y divide-ink-100">
            <li
              v-for="(p, i) in data.topPackages || []"
              :key="p.id"
              class="flex items-center gap-3 px-5 py-3"
            >
              <span class="w-5 h-5 shrink-0 rounded bg-ink-100 text-ink-500 text-[11px] grid place-items-center font-medium">
                {{ i + 1 }}
              </span>
              <span class="flex-1 min-w-0">
                <span class="block truncate text-sm text-ink-800">{{ p.name }}</span>
                <span class="block text-[11px] text-ink-400">{{ p.product_name || '—' }} · v{{ p.version }}</span>
              </span>
              <span class="text-xs text-ink-400 tabular-nums shrink-0">{{ formatNumber(p.download_count) }} 下载</span>
            </li>
            <li v-if="!(data.topPackages || []).length" class="px-5 py-8 text-center text-sm text-ink-400">
              暂无数据
            </li>
          </ul>
        </div>

        <div class="rh-card">
          <header class="px-5 py-3.5 border-b border-ink-200 flex items-center justify-between">
            <h3 class="text-sm font-semibold text-ink-900">最近操作日志</h3>
            <RouterLink to="/admin/logs" class="text-xs text-brand-600 hover:text-brand-700">全部</RouterLink>
          </header>
          <ul class="divide-y divide-ink-100">
            <li v-for="l in data.recentLogs || []" :key="l.id" class="px-5 py-3">
              <div class="flex items-center gap-2">
                <span class="rh-tag bg-ink-100 text-ink-600 ring-ink-300">{{ ACTION_LABELS[l.action] || l.action }}</span>
                <span class="text-xs text-ink-500 truncate">{{ l.username || '—' }}</span>
                <span class="ml-auto text-[11px] text-ink-400 shrink-0">{{ formatTime(l.created_at) }}</span>
              </div>
              <p class="mt-1 text-xs text-ink-500 truncate">{{ l.detail || '—' }}</p>
            </li>
            <li v-if="!(data.recentLogs || []).length" class="px-5 py-8 text-center text-sm text-ink-400">
              暂无日志
            </li>
          </ul>
        </div>
      </div>

      <!-- 存储占用 -->
      <div class="rh-card p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p class="text-sm font-semibold text-ink-900">存储占用</p>
          <p class="text-xs text-ink-500 mt-0.5">
            已上传安装包合计 {{ data.storageText || '0 B' }}，共 {{ formatNumber(data.counts?.packages) }} 个安装包
          </p>
        </div>
        <div class="text-right">
          <p class="text-2xl font-semibold text-ink-900 tabular-nums">{{ data.storageText || '0 B' }}</p>
          <p class="text-[11px] text-ink-400 mt-0.5">视频播放 {{ formatNumber(data.counts?.totalVideoViews) }} 次</p>
        </div>
      </div>
    </template>
  </div>
</template>
