<script setup>
/**
 * 教程合集管理：合集列表 + 编辑合集 + 条目编排（选择文档/视频 + 上下移动排序）
 *
 * 排序交互说明：采用「上移 / 下移」按钮而非拖拽——
 *   零第三方依赖、键盘与触屏均可操作，且顺序保存走一次批量接口，
 *   不会出现拖拽中途状态与后端不一致的问题。
 */
import { ref, reactive, computed, onMounted, watch } from 'vue';
import { collectionApi } from '@/api';
import { toastSuccess, toastError, toastInfo } from '@/composables/useToast';
import { formatTime, formatNumber } from '@/composables/useFormat';
import RhModal from '@/components/RhModal.vue';
import KbIcon from '@/components/kb/KbIcon.vue';
import RhStatusTag from '@/components/RhStatusTag.vue';
import RhPagination from '@/components/RhPagination.vue';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();

const loading = ref(true);
const error = ref('');
const list = ref([]);
const total = ref(0);
const busy = ref(false);

const query = reactive({ status: '', keyword: '', page: 1, pageSize: 20 });

const STATUS_OPTIONS = [
  { key: 'draft', label: '草稿' },
  { key: 'published', label: '已发布' },
  { key: 'archived', label: '已归档' },
];

const hasFilter = computed(() => !!(query.status || query.keyword));

/* ---------------- 合集编辑弹窗 ---------------- */
// ⚠️ 弹窗可见性必须只有「一个」状态源。
// 之前写成 :model-value="!!editTarget || editModal"，关闭时只清 editModal，
// 而 editTarget 仍有值 → 表达式恒为 true → 关闭按钮点了没反应。
// 现在统一用 editOpen 控制，关闭时走 closeEdit() 把关联状态一并清干净。
const editOpen = ref(false);
const editTarget = ref(null);       // null = 新建
const editItems = ref([]);          // 条目列表（带顺序）
const saving = ref(false);
const editForm = reactive({ title: '', summary: '', cover: '', status: 'draft' });

/** 关闭编辑弹窗并清理全部关联状态 */
function closeEdit() {
  editOpen.value = false;
  editTarget.value = null;
  editItems.value = [];
  saving.value = false;
  Object.assign(editForm, { title: '', summary: '', cover: '', status: 'draft' });
}

/* ---------------- 资源选择弹窗 ---------------- */
const pickModal = ref(false);
const pickKeyword = ref('');
const pickType = ref('');           // '' = 全部
const pickList = ref([]);
const picking = ref(false);

const alreadyIn = computed(() => {
  const s = new Set(editItems.value.map((i) => `${i.resource_type}:${i.resource_id}`));
  return (t, id) => s.has(`${t}:${id}`);
});

/* ------------------------------ 列表 ------------------------------ */

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const params = { page: query.page, pageSize: query.pageSize };
    if (query.status) params.status = query.status;
    if (query.keyword) params.keyword = query.keyword;
    const data = await collectionApi.list(params);
    list.value = data.list || [];
    total.value = data.total || 0;
  } catch (e) {
    error.value = e?.message || '加载合集列表失败';
    toastError(error.value);
  } finally {
    loading.value = false;
  }
}

function applyFilters() {
  query.page = 1;
  load();
}

function resetFilters() {
  query.status = '';
  query.keyword = '';
  query.page = 1;
  load();
}

function togglePublish(row) {
  const next = row.status === 'published' ? 'draft' : 'published';
  busy.value = true;
  collectionApi
    .update(row.id, { status: next })
    .then(() => {
      toastSuccess(next === 'published' ? '合集已发布' : '合集已下架为草稿');
      load();
    })
    .catch((e) => toastError(e?.message || '操作失败'))
    .finally(() => { busy.value = false; });
}

/* ------------------------------ 编辑 ------------------------------ */

function openCreate() {
  closeEdit();
  editOpen.value = true;
}

async function openEdit(row) {
  editOpen.value = true;
  editTarget.value = row;
  saving.value = true;
  try {
    const data = await collectionApi.detail(row.id);
    Object.assign(editForm, {
      title: data.title || '',
      summary: data.summary || '',
      cover: data.cover || '',
      status: data.status || 'draft',
    });
    editItems.value = (data.items || []).map((it) => ({ ...it }));
  } catch (e) {
    toastError(e?.message || '加载合集详情失败');
    closeEdit();
  } finally {
    saving.value = false;
  }
}

async function saveCollection() {
  if (!editForm.title.trim()) {
    toastError('请填写合集标题');
    return;
  }
  saving.value = true;
  try {
    const body = {
      title: editForm.title.trim(),
      summary: editForm.summary || '',
      cover: editForm.cover || '',
      status: editForm.status,
    };
    if (editTarget.value) {
      await collectionApi.update(editTarget.value.id, body);
      // 条目顺序有变化时一并保存
      const ids = editItems.value.map((i) => i.item_id).filter(Boolean);
      if (ids.length) await collectionApi.reorder(editTarget.value.id, ids);
      toastSuccess('合集已保存');
      closeEdit();
      load();
    } else {
      // 新建：创建后**保持弹窗打开**，让用户能接着往里加内容
      const created = await collectionApi.create(body);
      editTarget.value = created;
      editItems.value = [];
      toastSuccess('合集已创建，可继续添加内容');
      load();
    }
  } catch (e) {
    toastError(e?.message || '保存失败');
  } finally {
    saving.value = false;
  }
}

/* --------------------------- 条目编排 --------------------------- */

function moveItem(index, delta) {
  const target = index + delta;
  if (target < 0 || target >= editItems.value.length) return;
  const arr = editItems.value;
  [arr[index], arr[target]] = [arr[target], arr[index]];
  editItems.value = [...arr];
}

async function persistOrder() {
  if (!editTarget.value) return;
  const ids = editItems.value.map((i) => i.item_id).filter(Boolean);
  if (!ids.length) return;
  try {
    const data = await collectionApi.reorder(editTarget.value.id, ids);
    editItems.value = (data.items || []).map((it) => ({ ...it }));
    toastSuccess('顺序已保存');
  } catch (e) {
    toastError(e?.message || '排序保存失败');
  }
}

async function removeItem(item) {
  if (!editTarget.value) {
    editItems.value = editItems.value.filter((i) => i.item_id !== item.item_id);
    return;
  }
  try {
    const data = await collectionApi.removeItem(editTarget.value.id, item.item_id);
    editItems.value = (data.items || []).map((it) => ({ ...it }));
    toastSuccess('已从合集移除');
  } catch (e) {
    toastError(e?.message || '移除失败');
  }
}

/* --------------------------- 资源选择 --------------------------- */

async function openPicker() {
  pickModal.value = true;
  await loadResources();
}

async function loadResources() {
  picking.value = true;
  try {
    const params = { limit: 100 };
    if (pickKeyword.value) params.keyword = pickKeyword.value;
    if (pickType.value) params.resource_type = pickType.value;
    const data = await collectionApi.resources(params);
    pickList.value = data.list || [];
  } catch (e) {
    toastError(e?.message || '加载资源失败');
  } finally {
    picking.value = false;
  }
}

async function addResource(res) {
  if (!editTarget.value) {
    toastInfo('请先保存合集，再添加内容');
    return;
  }
  try {
    const data = await collectionApi.addItems(editTarget.value.id, [
      { resource_type: res.resource_type, resource_id: res.id },
    ]);
    editItems.value = (data.items || []).map((it) => ({ ...it }));
    toastSuccess('已加入合集');
  } catch (e) {
    toastError(e?.message || '添加失败');
  }
}

onMounted(load);
watch(() => [query.page, query.pageSize], load);
</script>

<template>
  <div>
    <div class="rh-page-head mb-4">
      <div>
        <h2 class="rh-page-title">教程合集</h2>
        <p class="rh-page-sub">
          共 <b>{{ formatNumber(total) }}</b> 个合集 · 把文档与视频组织成有序目录，供访客按序学习
        </p>
      </div>
      <div class="rh-page-actions">
        <button class="rh-btn-secondary" :disabled="loading" @click="load">
          <KbIcon name="refresh" :size="14" />刷新
        </button>
        <button class="rh-btn-primary" @click="openCreate">
          <KbIcon name="plus" :size="15" />新建合集
        </button>
      </div>
    </div>

    <!-- 筛选 -->
    <div class="rh-filterbar mb-4">
      <div class="rh-field" style="max-width: 180px">
        <label class="rh-label">状态</label>
        <select v-model="query.status" class="rh-select" @change="applyFilters">
          <option value="">全部状态</option>
          <option v-for="s in STATUS_OPTIONS" :key="s.key" :value="s.key">{{ s.label }}</option>
        </select>
      </div>
      <div class="rh-field is-wide">
        <label class="rh-label">关键词</label>
        <div class="flex gap-2">
          <input
            v-model="query.keyword"
            type="search"
            class="rh-input"
            placeholder="搜索合集标题"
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
        <div v-for="i in 4" :key="i" class="h-10 rounded bg-paper-200 animate-pulse" />
      </div>
      <div v-else-if="error" class="rh-empty">
        <div class="rh-empty-mark"><KbIcon name="alert" :size="20" /></div>
        <p class="rh-empty-title">合集列表加载失败</p>
        <p class="rh-empty-desc">{{ error }}</p>
        <button class="rh-btn-secondary rh-btn-sm mt-4" @click="load">重新加载</button>
      </div>
      <div v-else-if="!list.length" class="rh-empty">
        <div class="rh-empty-mark"><KbIcon name="book" :size="20" /></div>
        <p class="rh-empty-title">还没有教程合集</p>
        <p class="rh-empty-desc">把相关文档与视频串成一条学习路径</p>
        <button class="rh-btn-primary rh-btn-sm mt-4" @click="openCreate">
          <KbIcon name="plus" :size="14" />新建第一个合集
        </button>
      </div>
      <div v-else class="rh-scroll-x">
        <table class="rh-table min-w-[880px]">
          <thead>
            <tr>
              <th>合集标题</th>
              <th class="text-right">内容数</th>
              <th>状态</th>
              <th class="text-right">浏览</th>
              <th>更新时间</th>
              <th class="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in list" :key="row.id">
              <td class="max-w-[360px]">
                <button
                  class="block max-w-full text-left font-medium text-ink-900 truncate hover:text-brand-700"
                  @click="openEdit(row)"
                >{{ row.title }}</button>
                <p v-if="row.summary" class="text-xs text-ink-400 truncate mt-0.5">{{ row.summary }}</p>
              </td>
              <td class="text-right tabular-nums text-ink-600">{{ row.item_count }} 项</td>
              <td><RhStatusTag kind="doc" :status="row.status" /></td>
              <td class="text-right tabular-nums text-ink-600">{{ formatNumber(row.view_count || 0) }}</td>
              <td class="whitespace-nowrap text-ink-500 text-xs">{{ formatTime(row.updated_at) }}</td>
              <td class="text-right whitespace-nowrap">
                <div class="inline-flex items-center gap-0.5">
                  <button
                    class="rh-btn-ghost rh-btn-sm !px-2 !text-[12px]"
                    :class="row.status === 'published' ? 'text-ink-500' : 'text-brand-700'"
                    :disabled="busy"
                    @click="togglePublish(row)"
                  >{{ row.status === 'published' ? '下架' : '发布' }}</button>
                  <button class="rh-iconbtn" title="编排内容" :disabled="busy" @click="openEdit(row)">
                    <KbIcon name="list" :size="15" />
                  </button>
                  <RouterLink
                    v-if="row.status === 'published'"
                    class="rh-iconbtn"
                    title="在门户预览"
                    :to="{ name: 'portal-collection', params: { id: row.id } }"
                    target="_blank"
                  >
                    <KbIcon name="external" :size="15" />
                  </RouterLink>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <RhPagination
      v-if="total > query.pageSize"
      v-model:page="query.page"
      v-model:page-size="query.pageSize"
      :total="total"
      class="mt-4"
    />

    <!-- 编辑合集 -->
    <RhModal
      :model-value="editOpen"
      :title="editTarget ? '编排合集内容' : '新建合集'"
      size="lg"
      @update:model-value="closeEdit"
    >
      <div v-if="saving && !editItems.length" class="py-12 text-center text-sm text-ink-400">加载中…</div>
      <div v-else class="space-y-4">
        <div>
          <label class="rh-label">合集标题 <span class="text-clay-600">*</span></label>
          <input v-model="editForm.title" type="text" class="rh-input" placeholder="例如：iPOS 新人上手教程" />
        </div>
        <div>
          <label class="rh-label">简介</label>
          <textarea
            v-model="editForm.summary"
            rows="2"
            class="rh-input font-sans text-[13px] leading-relaxed min-h-[64px]"
            placeholder="一句话说明这个合集覆盖什么（可选）"
          />
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label class="rh-label">状态</label>
            <select v-model="editForm.status" class="rh-select">
              <option v-for="s in STATUS_OPTIONS" :key="s.key" :value="s.key">{{ s.label }}</option>
            </select>
          </div>
          <div>
            <label class="rh-label">封面图 URL</label>
            <input v-model="editForm.cover" type="text" class="rh-input" placeholder="可选" />
          </div>
        </div>

        <!-- 条目编排 -->
        <div class="rounded-md border border-ink-200">
          <div class="flex items-center justify-between px-3 py-2 border-b border-ink-200 bg-paper-100">
            <span class="text-sm font-medium text-ink-800">合集目录（{{ editItems.length }} 项）</span>
            <div class="flex gap-2">
              <button class="rh-btn-secondary rh-btn-sm" @click="openPicker">添加内容</button>
              <button
                v-if="editTarget"
                class="rh-btn-ghost rh-btn-sm"
                :disabled="!editItems.length"
                @click="persistOrder"
              >
                保存顺序
              </button>
            </div>
          </div>
          <div v-if="!editItems.length" class="px-4 py-8 text-center text-sm text-ink-400">
            还没有内容，点「添加内容」把文档或视频放进这个合集
          </div>
          <ul v-else class="divide-y divide-ink-200/60">
            <li v-for="(item, idx) in editItems" :key="item.item_id" class="flex items-center gap-3 px-3 py-2.5">
              <span class="w-6 text-center text-xs tabular-nums text-ink-400 shrink-0">{{ idx + 1 }}</span>
              <span
                class="rh-tag shrink-0"
                :class="item.resource_type === 'video' ? 'bg-clay-50 text-clay-700 ring-clay-200' : 'bg-brand-50 text-brand-700 ring-brand-200'"
              >
                {{ item.resource_type === 'video' ? '视频' : '文档' }}
              </span>
              <div class="min-w-0 flex-1">
                <div class="text-sm text-ink-800 truncate">{{ item.title || '（资源已删除）' }}</div>
                <div v-if="item.product_name" class="text-[11px] text-ink-400 truncate">
                  {{ item.product_icon }} {{ item.product_name }}
                </div>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <button class="rh-iconbtn" :disabled="idx === 0" title="上移" @click="moveItem(idx, -1)">
                  <KbIcon name="arrow-up" :size="14" />
                </button>
                <button
                  class="rh-iconbtn"
                  :disabled="idx === editItems.length - 1"
                  title="下移"
                  @click="moveItem(idx, 1)"
                >
                  <KbIcon name="arrow-down" :size="14" />
                </button>
                <button class="rh-iconbtn is-danger" title="移除" @click="removeItem(item)">
                  <KbIcon name="close" :size="14" />
                </button>
              </div>
            </li>
          </ul>
        </div>
      </div>

      <template #footer>
        <button class="rh-btn-secondary" @click="closeEdit">关闭</button>
        <button class="rh-btn-primary" :disabled="saving" @click="saveCollection">
          {{ saving ? '保存中…' : '保存合集' }}
        </button>
      </template>
    </RhModal>

    <!-- 资源选择 -->
    <RhModal v-model="pickModal" title="选择要加入合集的内容" size="lg">
      <div class="space-y-3">
        <div class="flex gap-2 flex-wrap">
          <select v-model="pickType" class="rh-select !w-auto" @change="loadResources">
            <option value="">全部类型</option>
            <option value="document">仅文档</option>
            <option value="video">仅视频</option>
          </select>
          <input
            v-model="pickKeyword"
            type="text"
            class="rh-input !w-56"
            placeholder="搜索标题"
            @keyup.enter="loadResources"
          />
          <button class="rh-btn-secondary shrink-0" @click="loadResources">搜索</button>
        </div>
        <div v-if="picking" class="py-8 text-center text-sm text-ink-400">加载中…</div>
        <div v-else-if="!pickList.length" class="py-8 text-center text-sm text-ink-400">没有匹配的内容</div>
        <ul v-else class="divide-y divide-ink-200/60 border border-ink-200 rounded-md max-h-[46vh] overflow-y-auto">
          <li v-for="res in pickList" :key="`${res.resource_type}-${res.id}`" class="flex items-center gap-3 px-3 py-2.5">
            <span
              class="rh-tag shrink-0"
              :class="res.resource_type === 'video' ? 'bg-clay-50 text-clay-700 ring-clay-200' : 'bg-brand-50 text-brand-700 ring-brand-200'"
            >
              {{ res.resource_type === 'video' ? '视频' : '文档' }}
            </span>
            <div class="min-w-0 flex-1">
              <div class="text-sm text-ink-800 truncate">{{ res.title }}</div>
              <div class="text-[11px] text-ink-400 truncate">{{ res.product_name }}</div>
            </div>
            <button
              class="rh-btn-secondary rh-btn-sm shrink-0"
              :disabled="alreadyIn(res.resource_type, res.id)"
              @click="addResource(res)"
            >
              {{ alreadyIn(res.resource_type, res.id) ? '已在合集' : '加入' }}
            </button>
          </li>
        </ul>
      </div>
      <template #footer>
        <button class="rh-btn-secondary" @click="pickModal = false">完成</button>
      </template>
    </RhModal>
  </div>
</template>
