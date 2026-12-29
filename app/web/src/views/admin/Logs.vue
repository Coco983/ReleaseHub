<script setup>
/**
 * 操作日志：按动作 / 对象类型 / 关键词筛选 + 分页
 */
import { ref, reactive, computed, onMounted, watch } from 'vue';
import { adminApi } from '@/api';
import { toastError } from '@/composables/useToast';
import { formatNumber, formatTime } from '@/composables/useFormat';
import RhPagination from '@/components/RhPagination.vue';
import KbIcon from '@/components/kb/KbIcon.vue';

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
};

const TARGET_LABELS = {
  document: '文档',
  video: '视频',
  package: '安装包',
  product: '产品',
  category: '分类',
  user: '用户',
  upload: '上传',
  setting: '设置',
  system: '系统',
};

const ACTION_TONE = {
  delete: 'bg-clay-50 text-clay-700 ring-clay-200',
  rollback: 'bg-paper-200 text-ink-600 ring-ink-300',
  change_status: 'bg-paper-200 text-ink-600 ring-ink-300',
  release: 'bg-brand-50 text-brand-700 ring-brand-200',
  upload_merge: 'bg-brand-50 text-brand-700 ring-brand-200',
  create: 'bg-brand-50 text-brand-700 ring-brand-200',
  login: 'bg-white text-ink-500 ring-ink-200',
  logout: 'bg-white text-ink-500 ring-ink-200',
};

const loading = ref(true);
const error = ref('');
const list = ref([]);
const total = ref(0);

const query = reactive({
  action: '',
  target_type: '',
  keyword: '',
  page: 1,
  pageSize: 20,
});

const hasFilter = computed(() => !!(query.action || query.target_type || query.keyword));

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const params = { page: query.page, pageSize: query.pageSize };
    if (query.action) params.action = query.action;
    if (query.target_type) params.target_type = query.target_type;
    if (query.keyword) params.keyword = query.keyword;
    const data = await adminApi.logs(params);
    list.value = data.list || [];
    total.value = data.total || 0;
  } catch (e) {
    error.value = e?.message || '加载操作日志失败';
    toastError(error.value);
  } finally {
    loading.value = false;
  }
}

function applyFilters() {
  if (query.page === 1) load();
  else query.page = 1;
}

function resetFilters() {
  query.action = '';
  query.target_type = '';
  query.keyword = '';
  applyFilters();
}

watch(() => query.page, load);

onMounted(load);
</script>

<template>
  <div class="space-y-4">
    <!-- 页头 -->
    <div class="rh-page-head">
      <div>
        <h2 class="rh-page-title">操作日志</h2>
        <p class="rh-page-sub">共 <b>{{ formatNumber(total) }}</b> 条记录 · 追踪后台所有写操作</p>
      </div>
      <div class="rh-page-actions">
        <button class="rh-btn-secondary" :disabled="loading" @click="load">
          <KbIcon name="refresh" :size="14" />刷新
        </button>
      </div>
    </div>

    <!-- 筛选 -->
    <div class="rh-filterbar">
      <div class="rh-field">
        <label class="rh-label">动作</label>
        <select v-model="query.action" class="rh-select" @change="applyFilters">
          <option value="">全部动作</option>
          <option v-for="(label, key) in ACTION_LABELS" :key="key" :value="key">{{ label }}</option>
        </select>
      </div>
      <div class="rh-field">
        <label class="rh-label">对象类型</label>
        <select v-model="query.target_type" class="rh-select" @change="applyFilters">
          <option value="">全部类型</option>
          <option v-for="(label, key) in TARGET_LABELS" :key="key" :value="key">{{ label }}</option>
        </select>
      </div>
      <div class="rh-field is-wide">
        <label class="rh-label">关键词</label>
        <div class="flex gap-2">
          <input
            v-model.trim="query.keyword"
            type="search"
            class="rh-input"
            placeholder="用户名 / 详情 / 动作"
            @keyup.enter="applyFilters"
          />
          <button class="rh-btn-secondary shrink-0" @click="applyFilters">
            <KbIcon name="search" :size="14" />搜索
          </button>
        </div>
      </div>
      <button v-if="hasFilter" class="rh-btn-ghost rh-btn-sm mb-0.5 shrink-0" @click="resetFilters">
        清除筛选
      </button>
    </div>

    <!-- 列表 -->
    <div class="rh-card-flat overflow-hidden">
      <div v-if="loading" class="p-5 space-y-3">
        <div v-for="i in 6" :key="i" class="h-10 rounded bg-paper-200 animate-pulse" />
      </div>

      <div v-else-if="error" class="rh-empty">
        <div class="rh-empty-mark"><KbIcon name="alert" :size="20" /></div>
        <p class="rh-empty-title">日志加载失败</p>
        <p class="rh-empty-desc">{{ error }}</p>
        <button class="rh-btn-secondary rh-btn-sm mt-4" @click="load">重新加载</button>
      </div>

      <div v-else-if="!list.length" class="rh-empty">
        <div class="rh-empty-mark"><KbIcon name="list" :size="20" /></div>
        <p class="rh-empty-title">{{ hasFilter ? '没有匹配的日志' : '暂无操作日志' }}</p>
        <p class="rh-empty-desc">
          {{ hasFilter ? '试试调整筛选条件' : '后台的写操作会自动记录在这里' }}
        </p>
      </div>

      <div v-else class="rh-scroll-x">
        <table class="rh-table min-w-[1000px]">
          <thead>
            <tr>
              <th>时间</th>
              <th>用户</th>
              <th>动作</th>
              <th>对象类型</th>
              <th>对象 ID</th>
              <th>详情</th>
              <th>IP</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in list" :key="row.id">
              <td class="whitespace-nowrap text-ink-500 text-xs tabular-nums">{{ formatTime(row.created_at) }}</td>
              <td class="whitespace-nowrap font-medium text-ink-800">{{ row.username || '—' }}</td>
              <td class="whitespace-nowrap">
                <span class="rh-tag" :class="ACTION_TONE[row.action] || 'bg-white text-ink-600 ring-ink-200'">
                  {{ ACTION_LABELS[row.action] || row.action }}
                </span>
              </td>
              <td class="whitespace-nowrap text-ink-600">
                {{ TARGET_LABELS[row.target_type] || row.target_type || '—' }}
              </td>
              <td class="text-ink-400 font-mono text-xs">
                <span class="block max-w-[120px] truncate" :title="row.target_id">{{ row.target_id || '—' }}</span>
              </td>
              <td class="max-w-[340px] text-ink-700">
                <p class="truncate" :title="row.detail">{{ row.detail || '—' }}</p>
              </td>
              <td class="text-ink-400 font-mono text-xs">
                <span class="block max-w-[104px] truncate" :title="row.ip">{{ row.ip || '—' }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <RhPagination v-if="!loading && !error" v-model:page="query.page" :page-size="query.pageSize" :total="total" />
    </div>
  </div>
</template>
