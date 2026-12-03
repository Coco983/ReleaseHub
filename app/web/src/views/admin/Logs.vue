<script setup>
/**
 * 操作日志：按动作 / 对象类型 / 关键词筛选 + 分页
 */
import { ref, reactive, computed, onMounted, watch } from 'vue';
import { adminApi } from '@/api';
import { toastError } from '@/composables/useToast';
import { formatNumber, formatTime } from '@/composables/useFormat';
import RhPagination from '@/components/RhPagination.vue';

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
  delete: 'bg-red-50 text-red-700 ring-red-200',
  rollback: 'bg-amber-50 text-amber-700 ring-amber-300',
  change_status: 'bg-amber-50 text-amber-700 ring-amber-300',
  release: 'bg-emerald-50 text-emerald-700 ring-emerald-300',
  upload_merge: 'bg-brand-50 text-brand-700 ring-brand-200',
  create: 'bg-emerald-50 text-emerald-700 ring-emerald-300',
  login: 'bg-ink-100 text-ink-600 ring-ink-300',
  logout: 'bg-ink-100 text-ink-600 ring-ink-300',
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
    <div>
      <h2 class="text-lg font-semibold text-ink-900">操作日志</h2>
      <p class="text-sm text-ink-500 mt-0.5">共 {{ formatNumber(total) }} 条记录，追踪后台所有写操作</p>
    </div>

    <!-- 筛选 -->
    <div class="rh-card p-4">
      <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <div>
          <label class="rh-label">动作</label>
          <select v-model="query.action" class="rh-select" @change="applyFilters">
            <option value="">全部动作</option>
            <option v-for="(label, key) in ACTION_LABELS" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
        <div>
          <label class="rh-label">对象类型</label>
          <select v-model="query.target_type" class="rh-select" @change="applyFilters">
            <option value="">全部类型</option>
            <option v-for="(label, key) in TARGET_LABELS" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
        <div>
          <label class="rh-label">关键词</label>
          <div class="flex gap-2">
            <input
              v-model.trim="query.keyword"
              type="search"
              class="rh-input"
              placeholder="用户名 / 详情 / 动作"
              @keyup.enter="applyFilters"
            />
            <button class="rh-btn-secondary shrink-0" @click="applyFilters">搜索</button>
          </div>
        </div>
        <div class="flex items-end">
          <button v-if="hasFilter" class="rh-btn-ghost w-full" @click="resetFilters">清除筛选条件</button>
        </div>
      </div>
    </div>

    <!-- 列表 -->
    <div class="rh-card overflow-hidden">
      <div v-if="loading" class="p-5 space-y-3">
        <div v-for="i in 6" :key="i" class="h-10 rounded bg-ink-50 animate-pulse" />
      </div>

      <div v-else-if="error" class="p-12 text-center">
        <p class="text-sm text-red-600">{{ error }}</p>
        <button class="rh-btn-secondary rh-btn-sm mt-4" @click="load">重新加载</button>
      </div>

      <div v-else-if="!list.length" class="p-14 text-center">
        <div class="w-12 h-12 mx-auto rounded-xl bg-ink-100 grid place-items-center text-ink-400 text-lg">≡</div>
        <p class="mt-3 text-sm font-medium text-ink-700">
          {{ hasFilter ? '没有匹配的日志' : '暂无操作日志' }}
        </p>
        <p class="mt-1 text-xs text-ink-400">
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
              <td class="whitespace-nowrap text-ink-500 text-xs">{{ formatTime(row.created_at) }}</td>
              <td class="whitespace-nowrap font-medium text-ink-800">{{ row.username || '—' }}</td>
              <td class="whitespace-nowrap">
                <span class="rh-tag" :class="ACTION_TONE[row.action] || 'bg-ink-100 text-ink-600 ring-ink-300'">
                  {{ ACTION_LABELS[row.action] || row.action }}
                </span>
              </td>
              <td class="whitespace-nowrap text-ink-600">
                {{ TARGET_LABELS[row.target_type] || row.target_type || '—' }}
              </td>
              <td class="whitespace-nowrap text-ink-500 font-mono text-xs">{{ row.target_id || '—' }}</td>
              <td class="max-w-[320px] text-ink-700">
                <p class="truncate" :title="row.detail">{{ row.detail || '—' }}</p>
              </td>
              <td class="whitespace-nowrap text-ink-500 font-mono text-xs">{{ row.ip || '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <RhPagination v-if="!loading && !error" v-model:page="query.page" :page-size="query.pageSize" :total="total" />
    </div>
  </div>
</template>
