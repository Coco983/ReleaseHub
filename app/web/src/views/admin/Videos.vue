<script setup>
/**
 * 视频管理：列表 + 分片上传视频 + 第三方嵌入视频 + 发布/下架/删除
 */
import { ref, reactive, computed, onMounted, watch } from 'vue';
import { videoApi, productApi, chunkedUpload } from '@/api';
import { toastSuccess, toastError, toastInfo } from '@/composables/useToast';
import { formatNumber, formatDuration, formatTime, formatBytes } from '@/composables/useFormat';
import RhModal from '@/components/RhModal.vue';
import RhStatusTag from '@/components/RhStatusTag.vue';
import RhPagination from '@/components/RhPagination.vue';
import KbIcon from '@/components/kb/KbIcon.vue';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();

const loading = ref(true);
const error = ref('');
const list = ref([]);
const total = ref(0);
const products = ref([]);
const categories = ref([]);
const busy = ref(false);

const query = reactive({
  product_id: '',
  source_type: '',
  status: '',
  keyword: '',
  page: 1,
  pageSize: 20,
});

const SOURCE_OPTIONS = [
  { key: 'upload', label: '本地上传' },
  { key: 'embed', label: '第三方嵌入' },
];
const STATUS_OPTIONS = [
  { key: 'draft', label: '草稿' },
  { key: 'published', label: '已发布' },
  { key: 'archived', label: '已归档' },
];

/* ---------------- 上传视频 ---------------- */
const uploadModal = ref(false);
const uploadStatus = ref('');
const uploadProgress = ref(0);
const uploading = ref(false);
const uploadFile = ref(null);
const uploadForm = reactive({ title: '', product_id: '', category_id: '', description: '' });

/* ---------------- 嵌入视频 ---------------- */
const embedModal = ref(false);
const embedForm = reactive({ title: '', embed_code: '', product_id: '', description: '' });

/* ---------------- 视频封面 ---------------- */
const coverUploading = ref(false);
const coverInput = ref(null);

async function uploadCover(file) {
  if (!file || !editTarget.value?.id) return;
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
    toastError('封面仅支持 JPG / PNG / WebP 图片');
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    toastError('封面图片不能超过 5 MB');
    return;
  }
  coverUploading.value = true;
  try {
    const r = await videoApi.uploadCover(editTarget.value.id, file);
    // 封面由专用接口管理，不进 saveEdit 的表单，避免保存时把新封面覆盖掉
    editForm.cover = r.cover;
    editTarget.value.cover = r.cover;
    toastSuccess('封面上传成功');
    load();
  } catch (e) {
    toastError(e?.message || '封面上传失败');
  } finally {
    coverUploading.value = false;
    if (coverInput.value) coverInput.value.value = '';
  }
}

async function deleteCover() {
  if (!editTarget.value?.id) return;
  coverUploading.value = true;
  try {
    await videoApi.deleteCover(editTarget.value.id);
    editForm.cover = '';
    editTarget.value.cover = '';
    toastSuccess('封面已删除');
    load();
  } catch (e) {
    toastError(e?.message || '封面删除失败');
  } finally {
    coverUploading.value = false;
  }
}

/* ---------------- 编辑视频 ---------------- */
const editModal = ref(false);
const editTarget = ref(null);
const editing = ref(false);
const editForm = reactive({ title: '', product_id: '', category_id: '', description: '', cover: '', embed_code: '' });
// 替换文件：选中后走分片上传，merge 带 replace_id 保持视频 id 不变
const replaceFile = ref(null);
const replaceProgress = ref(0);
const replaceStatus = ref('');
/** 编辑时分类只显示所属产品的（避免选到别家产品的分类） */
const editCategories = computed(() =>
  editForm.product_id ? categories.value.filter((c) => c.product_id === editForm.product_id) : categories.value
);

const removing = ref(null);

const hasFilter = computed(
  () => !!(query.product_id || query.source_type || query.status || query.keyword)
);

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const params = { page: query.page, pageSize: query.pageSize };
    if (query.product_id) params.product_id = query.product_id;
    if (query.source_type) params.source_type = query.source_type;
    if (query.status) params.status = query.status;
    if (query.keyword) params.keyword = query.keyword;
    const data = await videoApi.list(params);
    list.value = data.list || [];
    total.value = data.total || 0;
  } catch (e) {
    error.value = e?.message || '加载视频列表失败';
    toastError(error.value);
  } finally {
    loading.value = false;
  }
}

async function loadMeta() {
  try {
    const [ps, cs] = await Promise.all([
      productApi.list(),
      productApi.categories({ kind: 'video' }),
    ]);
    products.value = ps || [];
    categories.value = cs || [];
  } catch {
    /* 忽略 */
  }
}

function resetFilters() {
  query.product_id = '';
  query.source_type = '';
  query.status = '';
  query.keyword = '';
  applyFilters();
}

function applyFilters() {
  if (query.page === 1) load();
  else query.page = 1;
}

/* --------------------- 分片上传 --------------------- */

function openUpload() {
  uploadFile.value = null;
  uploadStatus.value = '';
  uploadProgress.value = 0;
  Object.assign(uploadForm, { title: '', product_id: '', category_id: '', description: '' });
  uploadModal.value = true;
}

async function onVideoFile(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  uploadFile.value = file;
  if (!uploadForm.title) uploadForm.title = file.name.replace(/\.[^.]+$/, '');
}

async function startUpload() {
  const file = uploadFile.value;
  if (!file) {
    toastError('请先选择视频文件');
    return;
  }
  if (!uploadForm.title.trim()) {
    toastError('请填写视频标题');
    return;
  }

  uploading.value = true;
  uploadProgress.value = 0;
  uploadStatus.value = '准备上传…';

  try {
    const extra = {
      title: uploadForm.title.trim(),
      product_id: uploadForm.product_id || null,
      category_id: uploadForm.category_id || null,
      description: uploadForm.description || '',
      status: 'draft',
    };

    const uploaded = await chunkedUpload({
      file,
      initFn: async (payload) => {
        const session = await videoApi.uploadInit(payload);
        return { ...session, extra };
      },
      chunkFn: videoApi.uploadChunk,
      mergeFn: (body) => videoApi.uploadMerge({ ...body, ...extra }),
      onProgress: (p) => {
        uploadProgress.value = p;
        uploadStatus.value = `上传中 ${p}%`;
      },
      onStatus: (s) => {
        uploadStatus.value = s;
      },
    });

    uploadProgress.value = 100;
    uploadStatus.value = '上传完成';
    toastSuccess('视频上传完成');
    if (uploaded?.transcode?.transcoded) {
      toastInfo(uploaded.transcode.warning || '视频编码已自动转为 H.264');
    } else if (uploaded?.transcode?.warning) {
      toastInfo(uploaded.transcode.warning);
    }
    uploadModal.value = false;
    load();
  } catch (e) {
    uploadStatus.value = '上传失败';
    toastError(e?.message || '视频上传失败');
  } finally {
    uploading.value = false;
  }
}

/* --------------------- 第三方嵌入 --------------------- */

function openEmbed() {
  Object.assign(embedForm, { title: '', embed_code: '', product_id: '', description: '' });
  embedModal.value = true;
}

async function submitEmbed() {
  if (!embedForm.title.trim()) {
    toastError('请填写视频标题');
    return;
  }
  if (!embedForm.embed_code.trim()) {
    toastError('请填写 iframe 嵌入代码');
    return;
  }
  busy.value = true;
  try {
    await videoApi.create({
      title: embedForm.title.trim(),
      embed_code: embedForm.embed_code.trim(),
      product_id: embedForm.product_id || null,
      description: embedForm.description || '',
      status: 'draft',
    });
    toastSuccess('嵌入视频已创建');
    embedModal.value = false;
    load();
  } catch (e) {
    toastError(e?.message || '创建失败');
  } finally {
    busy.value = false;
  }
}

/* --------------------- 行操作 --------------------- */

async function togglePublish(row) {
  const next = row.status === 'published' ? 'draft' : 'published';
  busy.value = true;
  try {
    await videoApi.update(row.id, { status: next });
    toastSuccess(next === 'published' ? '视频已发布' : '视频已下架');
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
    await videoApi.update(row.id, { visibility: hide ? 'hidden' : 'public' });
    toastSuccess(hide ? '已隐藏，前端不再展示' : '已显示，前端恢复可见');
    load();
  } catch (e) {
    toastError(e?.message || '操作失败');
  } finally {
    busy.value = false;
  }
}

function openEdit(row) {
  editTarget.value = row;
  replaceFile.value = null;
  replaceProgress.value = 0;
  replaceStatus.value = '';
  Object.assign(editForm, {
    title: row.title || '',
    product_id: row.product_id || '',
    category_id: row.category_id || '',
    description: row.description || '',
    cover: row.cover || '',
    embed_code: row.embed_code || '',
  });
  editModal.value = true;
}

function onReplaceFile(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  if (ext !== '.mp4') {
    toastError('仅支持 .mp4 视频文件');
    return;
  }
  replaceFile.value = file;
  replaceProgress.value = 0;
  replaceStatus.value = '';
  // 用户没改标题时，自动采用新文件名（去掉扩展名）
  if (!editForm.title.trim()) editForm.title = file.name.replace(/\.[^.]+$/, '');
}

async function saveEdit() {
  if (!editForm.title.trim()) {
    toastError('请填写视频标题');
    return;
  }
  editing.value = true;
  try {
    const meta = {
      title: editForm.title.trim(),
      product_id: editForm.product_id || null,
      category_id: editForm.category_id || null,
      description: editForm.description || '',
      // ⚠️ 封面刻意不在这里：它由 uploadCover/deleteCover 专用接口即时生效。
      // 若跟着 meta 提交，保存旧表单值会把刚上传/删除的封面覆盖回去。
    };
    if (replaceFile.value) {
      // 替换文件：分片上传 + merge(replace_id)，保持视频 id / 状态 / 观看进度不变
      replaceStatus.value = '准备替换文件…';
      const replaced = await chunkedUpload({
        file: replaceFile.value,
        initFn: async (payload) => {
          const session = await videoApi.uploadInit(payload);
          return { ...session, extra: { ...meta, replace_id: editTarget.value.id } };
        },
        chunkFn: videoApi.uploadChunk,
        mergeFn: (body) => videoApi.uploadMerge({ ...body, ...meta, replace_id: editTarget.value.id }),
        onProgress: (p) => {
          replaceProgress.value = p;
          replaceStatus.value = `替换中 ${p}%`;
        },
        onStatus: (s) => { replaceStatus.value = s; },
      });
      toastSuccess('视频文件已替换，元信息已同步更新');
      if (replaced?.transcode?.warning) {
        toastInfo(replaced.transcode.warning);
      }
    } else {
      const body = { ...meta };
      // 第三方嵌入视频才允许改 embed_code（本地上传视频该字段无意义）
      if (editTarget.value?.source_type === 'embed') body.embed_code = editForm.embed_code || '';
      await videoApi.update(editTarget.value.id, body);
      toastSuccess('视频已更新');
    }
    editModal.value = false;
    load();
  } catch (e) {
    toastError(e?.message || '保存失败');
    replaceStatus.value = '替换失败';
  } finally {
    editing.value = false;
  }
}

async function confirmRemove() {
  const row = removing.value;
  if (!row) return;
  busy.value = true;
  try {
    await videoApi.remove(row.id);
    toastSuccess('视频已删除');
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
    <div class="rh-page-head">
      <div>
        <h2 class="rh-page-title">视频教程</h2>
        <p class="rh-page-sub">
          共 <b>{{ formatNumber(total) }}</b> 个视频 · 支持本地上传与第三方嵌入
        </p>
      </div>
      <div class="rh-page-actions">
        <button class="rh-btn-secondary" :disabled="loading" @click="load">
          <KbIcon name="refresh" :size="14" />刷新
        </button>
        <button class="rh-btn-secondary" @click="openEmbed">
          <KbIcon name="link" :size="14" />添加嵌入
        </button>
        <button class="rh-btn-primary" @click="openUpload">
          <KbIcon name="upload" :size="15" />上传视频
        </button>
      </div>
    </div>

    <!-- 筛选 -->
    <div class="rh-filterbar">
      <div class="rh-field">
        <label class="rh-label">所属产品</label>
        <select v-model="query.product_id" class="rh-select" @change="applyFilters">
          <option value="">全部产品</option>
          <option v-for="p in products" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
      </div>
      <div class="rh-field">
        <label class="rh-label">来源类型</label>
        <select v-model="query.source_type" class="rh-select" @change="applyFilters">
          <option value="">全部类型</option>
          <option v-for="s in SOURCE_OPTIONS" :key="s.key" :value="s.key">{{ s.label }}</option>
        </select>
      </div>
      <div class="rh-field">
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
            v-model.trim="query.keyword"
            type="search"
            class="rh-input"
            placeholder="搜索标题或描述"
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
        <p class="rh-empty-title">视频列表加载失败</p>
        <p class="rh-empty-desc">{{ error }}</p>
        <button class="rh-btn-secondary rh-btn-sm mt-4" @click="load">重新加载</button>
      </div>

      <div v-else-if="!list.length" class="rh-empty">
        <div class="rh-empty-mark"><KbIcon name="video" :size="20" /></div>
        <p class="rh-empty-title">{{ hasFilter ? '没有匹配的视频' : '还没有视频' }}</p>
        <p class="rh-empty-desc">
          {{ hasFilter ? '试试调整筛选条件' : '上传教学视频或添加第三方嵌入内容' }}
        </p>
        <button v-if="!hasFilter" class="rh-btn-primary rh-btn-sm mt-4" @click="openUpload">
          <KbIcon name="upload" :size="14" />上传视频
        </button>
      </div>

      <div v-else class="rh-scroll-x">
        <table class="rh-table min-w-[940px]">
          <thead>
            <tr>
              <th>标题</th>
              <th>产品</th>
              <th>类型</th>
              <th>状态</th>
              <th class="text-right">时长</th>
              <th class="text-right">浏览</th>
              <th>更新时间</th>
              <th class="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in list" :key="row.id">
              <td class="max-w-[300px]">
                <div class="flex items-center gap-2.5">
                  <span class="w-7 h-7 rounded bg-paper-200 text-ink-500 grid place-items-center shrink-0">
                    <KbIcon name="play" :size="12" />
                  </span>
                  <div class="min-w-0">
                    <button
                      class="block max-w-full text-left font-medium text-ink-900 truncate hover:text-brand-700"
                      @click="openEdit(row)"
                    >{{ row.title }}</button>
                    <p v-if="row.description" class="text-xs text-ink-400 truncate mt-0.5">{{ row.description }}</p>
                  </div>
                </div>
              </td>
              <td class="whitespace-nowrap text-ink-700">{{ row.product_name || '—' }}</td>
              <td class="whitespace-nowrap">
                <span
                  class="rh-tag"
                  :class="row.source_type === 'embed' ? 'bg-clay-50 text-clay-700 ring-clay-200' : 'bg-white text-ink-600 ring-ink-200'"
                >
                  {{ row.source_type === 'embed' ? '第三方嵌入' : '本地上传' }}
                </span>
              </td>
              <td><RhStatusTag kind="doc" :status="row.status" /></td>
              <td class="whitespace-nowrap text-right text-ink-600 tabular-nums">{{ formatDuration(row.duration) }}</td>
              <td class="text-right tabular-nums text-ink-600">{{ formatNumber(row.view_count) }}</td>
              <td class="whitespace-nowrap text-ink-500 text-xs">{{ formatTime(row.updated_at) }}</td>
              <td class="text-right whitespace-nowrap">
                <div class="inline-flex items-center gap-0.5">
                  <button
                    class="rh-btn-ghost rh-btn-sm !px-2 !text-[12px]"
                    :class="row.status === 'published' ? 'text-ink-500' : 'text-brand-700'"
                    :disabled="busy"
                    @click="togglePublish(row)"
                  >{{ row.status === 'published' ? '下架' : '发布' }}</button>
                  <button class="rh-iconbtn" title="编辑" @click="openEdit(row)">
                    <KbIcon name="edit" :size="15" />
                  </button>
                  <button
                    class="rh-iconbtn"
                    :class="row.visibility === 'hidden' ? 'is-on' : ''"
                    :title="row.visibility === 'hidden' ? '当前已隐藏，点击恢复显示' : '隐藏，前端不再展示'"
                    :disabled="busy"
                    @click="toggleHide(row)"
                  >
                    <KbIcon name="eye" :size="15" :stroke="row.visibility === 'hidden' ? 2 : 1.6" />
                  </button>
                  <button
                    v-if="auth.isAdmin"
                    class="rh-iconbtn is-danger"
                    title="删除"
                    @click="removing = row"
                  >
                    <KbIcon name="trash" :size="15" />
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <RhPagination v-if="!loading && !error" v-model:page="query.page" :page-size="query.pageSize" :total="total" />
    </div>

    <!-- 上传视频 -->
    <RhModal v-model="uploadModal" title="上传视频" size="lg">
      <div class="space-y-4">
        <div>
          <label class="rh-label">视频文件</label>
          <input type="file" accept="video/*" class="rh-input" @change="onVideoFile" />
          <p v-if="uploadFile" class="mt-1.5 text-xs text-ink-500">
            {{ uploadFile.name }} · {{ (uploadFile.size / 1024 / 1024).toFixed(2) }} MB
          </p>
        </div>
        <div>
          <label class="rh-label">标题 <span class="text-clay-600">*</span></label>
          <input v-model="uploadForm.title" type="text" class="rh-input" placeholder="例如：Nova 客户端快速上手" />
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label class="rh-label">所属产品</label>
            <select v-model="uploadForm.product_id" class="rh-select">
              <option value="">未关联产品</option>
              <option v-for="p in products" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </div>
          <div>
            <label class="rh-label">分类</label>
            <select v-model="uploadForm.category_id" class="rh-select">
              <option value="">未分类</option>
              <option v-for="c in categories" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </div>
        </div>
        <div>
          <label class="rh-label">描述</label>
          <textarea
            v-model="uploadForm.description"
            rows="2"
            class="rh-input font-sans text-[13px] leading-relaxed min-h-[64px]"
            placeholder="视频内容简介（可选）"
          />
        </div>

        <!-- 进度 -->
        <div v-if="uploading || uploadStatus" class="rounded-md border border-ink-200 bg-paper-100 p-3">
          <div class="flex items-center justify-between text-xs text-ink-600 mb-2">
            <span>{{ uploadStatus || '等待开始' }}</span>
            <span class="tabular-nums">{{ uploadProgress }}%</span>
          </div>
          <div class="h-2 rounded-full bg-ink-200 overflow-hidden">
            <div
              class="h-full rounded-full transition-all duration-300"
              :class="uploadStatus === '上传失败' ? 'bg-clay-600' : 'bg-brand-600'"
              :style="{ width: `${uploadProgress}%` }"
            />
          </div>
        </div>
      </div>

      <template #footer>
        <button class="rh-btn-secondary" :disabled="uploading" @click="uploadModal = false">取消</button>
        <button class="rh-btn-primary" :disabled="uploading" @click="startUpload">
          {{ uploading ? '上传中…' : '开始上传' }}
        </button>
      </template>
    </RhModal>

    <!-- 嵌入视频 -->
    <RhModal v-model="embedModal" title="添加第三方嵌入视频" size="lg">
      <div class="space-y-4">
        <div>
          <label class="rh-label">标题 <span class="text-clay-600">*</span></label>
          <input v-model="embedForm.title" type="text" class="rh-input" placeholder="例如：Atlas 部署实战演练" />
        </div>
        <div>
          <label class="rh-label">所属产品</label>
          <select v-model="embedForm.product_id" class="rh-select">
            <option value="">未关联产品</option>
            <option v-for="p in products" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </div>
        <div>
          <label class="rh-label">iframe 嵌入代码 <span class="text-clay-600">*</span></label>
          <textarea
            v-model="embedForm.embed_code"
            rows="5"
            class="rh-input font-mono text-[12px] leading-relaxed min-h-[110px]"
            placeholder='&lt;iframe src="https://www.youtube-nocookie.com/embed/xxx" ...&gt;&lt;/iframe&gt;'
          />
          <p class="mt-1.5 text-xs text-ink-400">请粘贴第三方视频平台提供的 iframe 代码。</p>
        </div>
        <div>
          <label class="rh-label">描述</label>
          <textarea
            v-model="embedForm.description"
            rows="2"
            class="rh-input font-sans text-[13px] leading-relaxed min-h-[64px]"
            placeholder="视频内容简介（可选）"
          />
        </div>
      </div>
      <template #footer>
        <button class="rh-btn-secondary" @click="embedModal = false">取消</button>
        <button class="rh-btn-primary" :disabled="busy" @click="submitEmbed">创建</button>
      </template>
    </RhModal>

    <!-- 编辑视频 -->
    <RhModal
      :model-value="!!editTarget"
      title="编辑视频"
      size="lg"
      @update:model-value="editTarget = null"
    >
      <div class="space-y-4">
        <div>
          <label class="rh-label">标题 <span class="text-clay-600">*</span></label>
          <input v-model="editForm.title" type="text" class="rh-input" placeholder="视频标题" />
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label class="rh-label">所属产品</label>
            <select v-model="editForm.product_id" class="rh-select">
              <option value="">未关联产品</option>
              <option v-for="p in products" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </div>
          <div>
            <label class="rh-label">分类</label>
            <select v-model="editForm.category_id" class="rh-select">
              <option value="">未分类</option>
              <option v-for="c in editCategories" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </div>
        </div>
        <div>
          <label class="rh-label">封面图 <span class="text-ink-400 font-normal">（JPG / PNG / WebP，≤5 MB）</span></label>
          <div class="flex items-start gap-3 mt-1.5">
            <!-- 预览：有封面显示图片，无封面显示占位 -->
            <div class="w-40 h-24 shrink-0 rounded-md border border-ink-200 bg-paper-100 overflow-hidden grid place-items-center">
              <img v-if="editForm.cover" :src="editForm.cover" alt="封面预览" class="w-full h-full object-cover" />
              <span v-else class="text-xs text-ink-400">暂无封面</span>
            </div>
            <div class="flex flex-col gap-2 min-w-0">
              <input
                ref="coverInput"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                class="hidden"
                @change="uploadCover($event.target.files?.[0])"
              />
              <button
                type="button"
                class="rh-btn-secondary rh-btn-sm w-fit"
                :disabled="coverUploading || !editTarget?.id"
                @click="coverInput?.click()"
              >
                {{ coverUploading ? '上传中…' : (editForm.cover ? '更换封面' : '上传封面') }}
              </button>
              <button
                v-if="editForm.cover"
                type="button"
                class="rh-btn-ghost rh-btn-sm w-fit text-clay-700"
                :disabled="coverUploading"
                @click="deleteCover"
              >
                删除封面
              </button>
              <p class="text-[11px] text-ink-400 leading-relaxed">
                上传后立即生效，无需点底部保存。<br />不设封面时视频详情页显示播放器首帧。
              </p>
            </div>
          </div>
        </div>
        <div>
          <label class="rh-label">描述</label>
          <textarea
            v-model="editForm.description"
            rows="3"
            class="rh-input font-sans text-[13px] leading-relaxed min-h-[72px]"
            placeholder="视频内容简介（可选）"
          />
        </div>
        <div v-if="editTarget?.source_type === 'embed'">
          <label class="rh-label">第三方嵌入代码</label>
          <textarea
            v-model="editForm.embed_code"
            rows="3"
            class="rh-input font-mono text-[12px] leading-relaxed min-h-[72px]"
            placeholder="<iframe …></iframe>"
          />
          <p class="mt-1 text-[11px] text-ink-400">仅第三方嵌入视频可编辑；代码会经过服务端安全过滤。</p>
        </div>

        <!-- 替换视频文件：保持视频 id 不变，观看进度与前端链接不丢 -->
        <div class="rounded-md border border-ink-200 bg-paper-50 p-3">
          <div class="flex items-center justify-between gap-2">
            <div>
              <p class="text-sm font-medium text-ink-800">视频文件</p>
              <p v-if="editTarget?.source_type === 'upload'" class="mt-0.5 text-[11px] text-ink-500">
                当前：{{ formatBytes(editTarget?.file_size || 0) }} · MP4
              </p>
              <p v-else class="mt-0.5 text-[11px] text-ink-500">当前：第三方嵌入（无本地文件）</p>
            </div>
            <label class="rh-btn-secondary rh-btn-sm cursor-pointer">
              选择新文件
              <input type="file" accept=".mp4" class="hidden" @change="onReplaceFile" />
            </label>
          </div>
          <div v-if="replaceFile" class="mt-2 text-xs text-brand-700">
            待替换：{{ replaceFile.name }} · {{ formatBytes(replaceFile.size) }}
            <button class="ml-2 text-ink-400 hover:text-clay-700" @click="replaceFile = null">移除</button>
          </div>
          <div v-if="replaceStatus" class="mt-2">
            <div class="h-1.5 rounded-full bg-ink-200 overflow-hidden">
              <div class="h-full bg-brand-600 transition-all" :style="{ width: `${replaceProgress}%` }" />
            </div>
            <p class="mt-1 text-[11px] text-ink-500">{{ replaceStatus }}</p>
          </div>
          <p class="mt-2 text-[11px] text-ink-400">
            替换后视频地址不变，已产生的观看进度会保留；旧文件在替换成功后自动清理。仅支持 .mp4。
          </p>
        </div>
      </div>
      <template #footer>
        <button class="rh-btn-secondary" @click="editTarget = null">取消</button>
        <button class="rh-btn-primary" :disabled="editing" @click="saveEdit">
          {{ editing ? '保存中…' : '保存' }}
        </button>
      </template>
    </RhModal>

    <!-- 删除确认 -->
    <RhModal
      :model-value="!!removing"
      title="删除视频"
      size="sm"
      @update:model-value="removing = null"
    >
      <p class="text-sm text-ink-700">
        确定要删除视频
        <span class="font-medium text-ink-900">「{{ removing?.title }}」</span> 吗？
      </p>
      <p class="mt-2 text-xs text-ink-500">删除后不可恢复。</p>
      <template #footer>
        <button class="rh-btn-secondary" @click="removing = null">取消</button>
        <button class="rh-btn-danger" :disabled="busy" @click="confirmRemove">确认删除</button>
      </template>
    </RhModal>
  </div>
</template>
