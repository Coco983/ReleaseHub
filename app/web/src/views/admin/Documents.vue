<script setup>
/**
 * 文档管理：列表 + 筛选 + 分页 + 发布/撤回/删除
 */
import { ref, reactive, computed, onMounted, watch } from 'vue';
import { useRouter } from 'vue-router';
import { documentApi, productApi } from '@/api';
import { toastSuccess, toastError } from '@/composables/useToast';
import { formatNumber, formatTime } from '@/composables/useFormat';
import RhModal from '@/components/RhModal.vue';
import RhStatusTag from '@/components/RhStatusTag.vue';
import RhPagination from '@/components/RhPagination.vue';
import { useAuthStore } from '@/stores/auth';

const router = useRouter();
const auth = useAuthStore();

const loading = ref(true);
const error = ref('');
const list = ref([]);
const total = ref(0);
const products = ref([]);
const categories = ref([]);

const query = reactive({
  product_id: '',
  category_id: '',
  status: '',
  keyword: '',
  page: 1,
  pageSize: 20,
});

const STATUS_OPTIONS = [
  { key: 'draft', label: '草稿' },
  { key: 'published', label: '已发布' },
  { key: 'archived', label: '已归档' },
];

const removing = ref(null);
const busy = ref(false);

const hasFilter = computed(
  () => !!(query.product_id || query.category_id || query.status || query.keyword)
);

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const params = { page: query.page, pageSize: query.pageSize };
    if (query.product_id) params.product_id = query.product_id;
    if (query.category_id) params.category_id = query.category_id;
    if (query.status) params.status = query.status;
    if (query.keyword) params.keyword = query.keyword;
    const data = await documentApi.list(params);
    list.value = data.list || [];
    total.value = data.total || 0;
  } catch (e) {
    error.value = e?.message || '加载文档列表失败';
    toastError(error.value);
  } finally {
    loading.value = false;
  }
}

async function loadMeta() {
  try {
    const [ps, cs] = await Promise.all([
      productApi.list(),
      productApi.categories({ kind: 'doc' }),
    ]);
    products.value = ps || [];
    categories.value = cs || [];
  } catch {
    /* 筛选项加载失败不阻断主流程 */
  }
}

function resetFilters() {
  query.product_id = '';
  query.category_id = '';
  query.status = '';
  query.keyword = '';
  applyFilters();
}

function applyFilters() {
  // 页码重置会触发 watch 重新加载；当前已在第一页时手动加载一次
  if (query.page === 1) load();
  else query.page = 1;
}

function goEdit(row) {
  router.push({ name: 'admin-document-edit', params: { id: row.id } });
}

function createNew() {
  router.push('/admin/documents/new');
}

async function togglePublish(row) {
  const next = row.status === 'published' ? 'draft' : 'published';
  busy.value = true;
  try {
    await documentApi.update(row.id, { status: next });
    toastSuccess(next === 'published' ? '文档已发布' : '文档已撤回为草稿');
    load();
  } catch (e) {
    toastError(e?.message || '操作失败');
  } finally {
    busy.value = false;
  }
}

/** 隐藏 / 显示：hidden 对所有前端访客不可见，后台仍可管理 */
async function toggleHide(row) {
  const hide = row.visibility !== 'hidden';
  busy.value = true;
  try {
    await documentApi.update(row.id, { visibility: hide ? 'hidden' : 'public' });
    toastSuccess(hide ? '已隐藏，前端不再展示' : '已显示，前端恢复可见');
    load();
  } catch (e) {
    toastError(e?.message || '操作失败');
  } finally {
    busy.value = false;
  }
}

async function confirmRemove() {
  const row = removing.value;
  if (!row) return;
  busy.value = true;
  try {
    await documentApi.remove(row.id);
    toastSuccess('文档已删除');
    removing.value = null;
    load();
  } catch (e) {
    toastError(e?.message || '删除失败');
  } finally {
    busy.value = false;
  }
}

watch(() => query.page, load);

onMounted(() => {
  load();
  loadMeta();
});
</script>

<template>
  <div class="space-y-4">
    <!-- 页头 -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="text-lg font-semibold text-ink-900">文档管理</h2>
        <p class="text-sm text-ink-500 mt-0.5">共 {{ formatNumber(total) }} 篇文档，支持 Markdown 编写与版本管理</p>
      </div>
      <button class="rh-btn-primary" @click="createNew">新建文档</button>
    </div>

    <!-- 筛选 -->
    <div class="rh-card p-4">
      <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <div>
          <label class="rh-label">所属产品</label>
          <select v-model="query.product_id" class="rh-select" @change="applyFilters">
            <option value="">全部产品</option>
            <option v-for="p in products" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </div>
        <div>
          <label class="rh-label">分类</label>
          <select v-model="query.category_id" class="rh-select" @change="applyFilters">
            <option value="">全部分类</option>
            <option v-for="c in categories" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
        </div>
        <div>
          <label class="rh-label">状态</label>
          <select v-model="query.status" class="rh-select" @change="applyFilters">
            <option value="">全部状态</option>
            <option v-for="s in STATUS_OPTIONS" :key="s.key" :value="s.key">{{ s.label }}</option>
          </select>
        </div>
        <div>
          <label class="rh-label">关键词</label>
          <div class="flex gap-2">
            <input
              v-model.trim="query.keyword"
              type="search"
              class="rh-input"
              placeholder="搜索标题或摘要"
              @keyup.enter="applyFilters"
            />
            <button class="rh-btn-secondary shrink-0" @click="applyFilters">搜索</button>
          </div>
        </div>
      </div>
      <div v-if="hasFilter" class="mt-3 flex items-center gap-2">
        <span class="text-xs text-ink-500">已应用筛选</span>
        <button class="rh-btn-ghost rh-btn-sm" @click="resetFilters">清除筛选条件</button>
      </div>
    </div>

    <!-- 列表 -->
    <div class="rh-card overflow-hidden">
      <!-- 加载态 -->
      <div v-if="loading" class="p-5 space-y-3">
        <div v-for="i in 5" :key="i" class="h-10 rounded bg-ink-50 animate-pulse" />
      </div>

      <!-- 错误态 -->
      <div v-else-if="error" class="p-12 text-center">
        <p class="text-sm text-red-600">{{ error }}</p>
        <button class="rh-btn-secondary rh-btn-sm mt-4" @click="load">重新加载</button>
      </div>

      <!-- 空态 -->
      <div v-else-if="!list.length" class="p-14 text-center">
        <div class="w-12 h-12 mx-auto rounded-xl bg-ink-100 grid place-items-center text-ink-400 text-lg">▤</div>
        <p class="mt-3 text-sm font-medium text-ink-700">
          {{ hasFilter ? '没有匹配的文档' : '还没有文档' }}
        </p>
        <p class="mt-1 text-xs text-ink-400">
          {{ hasFilter ? '试试调整筛选条件' : '创建第一篇文档，向用户发布操作指引' }}
        </p>
        <button v-if="!hasFilter" class="rh-btn-primary rh-btn-sm mt-4" @click="createNew">新建文档</button>
      </div>

      <!-- 表格 -->
      <div v-else class="rh-scroll-x">
        <table class="rh-table min-w-[880px]">
          <thead>
            <tr>
              <th>标题</th>
              <th>所属产品</th>
              <th>分类</th>
              <th>状态</th>
              <th>版本</th>
              <th class="text-right">浏览</th>
              <th>更新时间</th>
              <th class="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in list" :key="row.id">
              <td class="max-w-[280px]">
                <p class="font-medium text-ink-900 truncate">{{ row.title }}</p>
                <p v-if="row.summary" class="text-xs text-ink-400 truncate mt-0.5">{{ row.summary }}</p>
              </td>
              <td class="whitespace-nowrap">
                <span class="text-ink-700">{{ row.product_name || '—' }}</span>
              </td>
              <td class="whitespace-nowrap text-ink-600">{{ row.category_name || '—' }}</td>
              <td><RhStatusTag kind="doc" :status="row.status" /></td>
              <td class="whitespace-nowrap text-ink-600 tabular-nums">v{{ row.current_version }}</td>
              <td class="text-right tabular-nums text-ink-600">{{ formatNumber(row.view_count) }}</td>
              <td class="whitespace-nowrap text-ink-500 text-xs">{{ formatTime(row.updated_at) }}</td>
              <td class="text-right whitespace-nowrap">
                <button class="rh-btn-ghost rh-btn-sm" @click="goEdit(row)">编辑</button>
                <button
                  class="rh-btn-ghost rh-btn-sm"
                  :disabled="busy"
                  @click="togglePublish(row)"
                >
                  {{ row.status === 'published' ? '撤回' : '发布' }}
                </button>
                <button
                  class="rh-btn-ghost rh-btn-sm"
                  :class="row.visibility === 'hidden' ? 'text-amber-600' : ''"
                  :disabled="busy"
                  @click="toggleHide(row)"
                >
                  {{ row.visibility === 'hidden' ? '显示' : '隐藏' }}
                </button>
                <button
                  v-if="auth.isAdmin"
                  class="rh-btn-ghost rh-btn-sm text-red-600 hover:bg-red-50"
                  @click="removing = row"
                >删除</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <RhPagination v-if="!loading && !error" v-model:page="query.page" :page-size="query.pageSize" :total="total" />
    </div>

    <!-- 删除确认 -->
    <RhModal
      :model-value="!!removing"
      title="删除文档"
      size="sm"
      @update:model-value="removing = null"
    >
      <p class="text-sm text-ink-700">
        确定要删除文档
        <span class="font-medium text-ink-900">「{{ removing?.title }}」</span> 吗？
      </p>
      <p class="mt-2 text-xs text-ink-500">删除后不可恢复，门户将不再展示该文档。</p>
      <template #footer>
        <button class="rh-btn-secondary" @click="removing = null">取消</button>
        <button class="rh-btn-danger" :disabled="busy" @click="confirmRemove">确认删除</button>
      </template>
    </RhModal>
  </div>
</template>
