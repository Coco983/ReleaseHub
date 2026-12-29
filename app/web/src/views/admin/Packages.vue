<script setup>
/**
 * 安装包管理：列表 + 状态机流转（含跳档二次确认）+ 分片上传 + 下载测试
 */
import { ref, reactive, computed, onMounted, watch } from 'vue';
import { packageApi, productApi, chunkedUpload } from '@/api';
import { rawRequest } from '@/composables/useRawApi';
import { toastSuccess, toastError } from '@/composables/useToast';
import { formatNumber, formatTime } from '@/composables/useFormat';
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
const busy = ref(false);

const meta = ref({ platforms: [], channels: [], statuses: [], flow: {} });

const query = reactive({
  product_id: '',
  platform: '',
  channel: '',
  status: '',
  keyword: '',
  page: 1,
  pageSize: 20,
});

const platformMap = computed(() => Object.fromEntries(meta.value.platforms.map((p) => [p.key, p.label])));
const channelMap = computed(() => Object.fromEntries(meta.value.channels.map((c) => [c.key, c.label])));
const statusMap = computed(() => Object.fromEntries(meta.value.statuses.map((s) => [s.key, s.label])));

const hasFilter = computed(
  () => !!(query.product_id || query.platform || query.channel || query.status || query.keyword)
);

/* ---------------- 状态流转 ---------------- */
const confirmTarget = ref(null); // { row, target }
const confirmReason = ref('');

/* ---------------- 上传 ---------------- */
const uploadModal = ref(false);
const uploading = ref(false);
const uploadStatus = ref('');
const uploadProgress = ref(0);
const uploadFile = ref(null);
const uploadForm = reactive({
  product_id: '',
  name: '',
  platform: '',
  channel: 'stable',
  description: '',
});
// CR-009：版本号由服务端自动递增，表单只做只读预览
const nextVersion = ref('');
const nextVersionHint = ref('选择产品与平台后自动显示');

/* ---------------- 下载测试 ---------------- */
const downloadTarget = ref(null);
const downloading = ref(false);

/* ---------------- 编辑安装包 ---------------- */
const editModal = ref(false);
const editTarget = ref(null);
const editing = ref(false);
const editForm = reactive({ name: '', description: '', download_limit: 0 });

const removing = ref(null);

/* ------------------------------ 加载 ------------------------------ */

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const params = { page: query.page, pageSize: query.pageSize };
    if (query.product_id) params.product_id = query.product_id;
    if (query.platform) params.platform = query.platform;
    if (query.channel) params.channel = query.channel;
    if (query.status) params.status = query.status;
    if (query.keyword) params.keyword = query.keyword;
    const data = await packageApi.list(params);
    list.value = data.list || [];
    total.value = data.total || 0;
  } catch (e) {
    error.value = e?.message || '加载安装包列表失败';
    toastError(error.value);
  } finally {
    loading.value = false;
  }
}

async function loadMeta() {
  try {
    const [m, ps] = await Promise.all([packageApi.meta(), productApi.list()]);
    meta.value = {
      platforms: m?.platforms || [],
      channels: m?.channels || [],
      statuses: m?.statuses || [],
      flow: m?.flow || {},
    };
    products.value = ps || [];
  } catch (e) {
    toastError(e?.message || '加载枚举信息失败');
  }
}

function resetFilters() {
  query.product_id = '';
  query.platform = '';
  query.channel = '';
  query.status = '';
  query.keyword = '';
  applyFilters();
}

function applyFilters() {
  if (query.page === 1) load();
  else query.page = 1;
}

/* ------------------------------ 状态机 ------------------------------ */

/** 当前状态允许切换到的目标集合 */
function targetsOf(row) {
  return meta.value.flow?.[row.status] || [];
}

async function changeStatus(row, target) {
  busy.value = true;
  try {
    await packageApi.changeStatus(row.id, target);
    toastSuccess(`已切换为「${statusMap.value[target] || target}」`);
    load();
  } catch (e) {
    // 标准客户端会丢弃 errorCode / data，需再取一次完整错误信封判断是否需要二次确认
    const env = await rawRequest('POST', `/packages/${row.id}/status`, { body: { status: target } });
    if (env?.code === 0) {
      toastSuccess(`已切换为「${statusMap.value[target] || target}」`);
      load();
      return;
    }
    if (env?.errorCode === 'INVALID_STATE_TRANSITION' && env?.data?.needsConfirm) {
      confirmTarget.value = { row, target };
      confirmReason.value = env.message || '该状态跳档需要二次确认';
    } else {
      toastError(env?.message || e?.message || '状态流转失败');
    }
  } finally {
    busy.value = false;
  }
}

async function confirmChangeStatus() {
  const t = confirmTarget.value;
  if (!t) return;
  busy.value = true;
  try {
    await packageApi.changeStatusConfirm(t.row.id, t.target, true);
    toastSuccess(`已切换为「${statusMap.value[t.target] || t.target}」`);
    confirmTarget.value = null;
    load();
  } catch (e) {
    toastError(e?.message || '状态流转失败');
  } finally {
    busy.value = false;
  }
}

/* ------------------------------ 上传 ------------------------------ */

function openUpload() {
  Object.assign(uploadForm, {
    product_id: '',
    name: '',
    platform: meta.value.platforms?.[0]?.key || 'win',
    channel: 'stable',
    description: '',
  });
  uploadFile.value = null;
  uploadProgress.value = 0;
  uploadStatus.value = '';
  nextVersion.value = '';
  nextVersionHint.value = '选择产品与平台后自动显示';
  uploadModal.value = true;
}

/** 预览下一个自动版本号：只展示，不占用；真正写入时服务端会重新分配 */
async function refreshNextVersion() {
  if (!uploadForm.product_id || !uploadForm.platform) {
    nextVersion.value = '';
    nextVersionHint.value = '选择产品与平台后自动显示';
    return;
  }
  nextVersionHint.value = '计算中…';
  try {
    const r = await packageApi.nextVersion({
      product_id: uploadForm.product_id,
      platform: uploadForm.platform,
      channel: uploadForm.channel || 'stable',
    });
    nextVersion.value = r?.version || '';
    nextVersionHint.value = r?.basedOn
      ? `基于当前最高版本 ${r.basedOn} 自动递增`
      : '首次发布，从 1.0.0 起';
  } catch {
    nextVersion.value = '';
    nextVersionHint.value = '版本号将在上传时由系统自动生成';
  }
}

watch(
  () => [uploadForm.product_id, uploadForm.platform, uploadForm.channel],
  () => { if (uploadModal.value) refreshNextVersion(); }
);

function onFileChange(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  uploadFile.value = file;
  if (file && !uploadForm.name) uploadForm.name = file.name;
}

async function startUpload() {
  if (!uploadFile.value) {
    toastError('请先选择安装包文件');
    return;
  }
  if (!uploadForm.product_id) {
    toastError('请选择所属产品');
    return;
  }
  if (!uploadForm.name.trim()) {
    toastError('请填写安装包名称');
    return;
  }

  uploading.value = true;
  uploadProgress.value = 0;
  uploadStatus.value = '准备上传…';

  const extra = {
    product_id: Number(uploadForm.product_id),
    name: uploadForm.name.trim(),
    // version 省略 → 服务端按 产品+平台 自动递增（CR-009）
    platform: uploadForm.platform,
    channel: uploadForm.channel || 'stable',
    description: uploadForm.description || '',
    status: 'draft',
  };

  let instant = false;

  try {
    const result = await chunkedUpload({
      file: uploadFile.value,
      initFn: async (payload) => {
        const session = await packageApi.uploadInit(payload);
        // 服务端 MD5 命中时会直接返回既有记录（秒传），此时不会执行合并
        instant = !!session.instant;
        return { ...session, extra };
      },
      chunkFn: packageApi.uploadChunk,
      mergeFn: (body) => packageApi.uploadMerge({ ...body, ...extra }),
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
    toastSuccess(
      instant
        ? '该文件已存在于资源库，秒传完成（沿用已有记录，版本信息以现有为准）'
        : `安装包上传完成，版本号 ${result?.version || '已'}由系统自动生成`
    );
    uploadModal.value = false;
    load();
    refreshNextVersion();
  } catch (e) {
    uploadStatus.value = '上传失败';
    toastError(e?.message || '安装包上传失败');
  } finally {
    uploading.value = false;
  }
}

/* ------------------------------ 下载测试 ------------------------------ */

function openDownload(row) {
  downloadTarget.value = row;
}

async function doDownload() {
  const row = downloadTarget.value;
  if (!row) return;
  downloading.value = true;
  try {
    // CR-008：下载不再要求填写邮箱
    const ticket = await packageApi.downloadTicket(row.id);
    const url = ticket?.downloadUrl || ticket?.url;
    if (!url) {
      toastError('未获取到下载地址');
      return;
    }
    const abs = url.startsWith('/') ? `${window.location.origin}${url}` : url;
    window.open(abs, '_blank');
    toastSuccess('下载链接已生成并在新窗口打开');
    downloadTarget.value = null;
  } catch (e) {
    toastError(e?.message || '生成下载链接失败');
  } finally {
    downloading.value = false;
  }
}

/* ------------------------------ 隐藏 ------------------------------ */

/** 隐藏 / 显示：hidden 对所有前端访客不可见，后台仍可管理 */
async function toggleHide(row) {
  const hide = row.visibility !== 'hidden';
  busy.value = true;
  try {
    await packageApi.update(row.id, { visibility: hide ? 'hidden' : 'public' });
    toastSuccess(hide ? '已隐藏，前端不再展示' : '已显示，前端恢复可见');
    load();
  } catch (e) {
    toastError(e?.message || '操作失败');
  } finally {
    busy.value = false;
  }
}

/* ------------------------------ 编辑 ------------------------------ */

function openEdit(row) {
  editTarget.value = row;
  Object.assign(editForm, {
    name: row.name || '',
    description: row.description || '',
    download_limit: row.download_limit || 0,
  });
  editModal.value = true;
}

async function saveEdit() {
  if (!editForm.name.trim()) {
    toastError('请填写安装包名称');
    return;
  }
  editing.value = true;
  try {
    // 只改可安全变更的展示字段；版本/平台/渠道/文件名是四级唯一键，不在此编辑。
    // require_email 已按 CR-008 废弃，不再暴露给表单。
    await packageApi.update(editTarget.value.id, {
      name: editForm.name.trim(),
      description: editForm.description || '',
      download_limit: Number(editForm.download_limit) || 0,
    });
    toastSuccess('安装包已更新');
    editModal.value = false;
    load();
  } catch (e) {
    toastError(e?.message || '保存失败');
  } finally {
    editing.value = false;
  }
}

/* ------------------------------ 删除 ------------------------------ */

async function confirmRemove() {
  const row = removing.value;
  if (!row) return;
  busy.value = true;
  try {
    await packageApi.remove(row.id);
    toastSuccess('安装包已删除');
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
        <h2 class="rh-page-title">安装包管理</h2>
        <p class="rh-page-sub">
          共 <b>{{ formatNumber(total) }}</b> 个安装包 · 按「产品 → 版本 → 平台 → 渠道」分发
        </p>
      </div>
      <div class="rh-page-actions">
        <button class="rh-btn-secondary" :disabled="loading" @click="load">
          <KbIcon name="refresh" :size="14" />刷新
        </button>
        <button class="rh-btn-primary" @click="openUpload">
          <KbIcon name="upload" :size="15" />上传安装包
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
        <label class="rh-label">平台</label>
        <select v-model="query.platform" class="rh-select" @change="applyFilters">
          <option value="">全部平台</option>
          <option v-for="p in meta.platforms" :key="p.key" :value="p.key">{{ p.label }}</option>
        </select>
      </div>
      <div class="rh-field">
        <label class="rh-label">渠道</label>
        <select v-model="query.channel" class="rh-select" @change="applyFilters">
          <option value="">全部渠道</option>
          <option v-for="c in meta.channels" :key="c.key" :value="c.key">{{ c.label }}</option>
        </select>
      </div>
      <div class="rh-field">
        <label class="rh-label">状态</label>
        <select v-model="query.status" class="rh-select" @change="applyFilters">
          <option value="">全部状态</option>
          <option v-for="s in meta.statuses" :key="s.key" :value="s.key">{{ s.label }}</option>
        </select>
      </div>
      <div class="rh-field is-wide">
        <label class="rh-label">关键词</label>
        <div class="flex gap-2">
          <input
            v-model.trim="query.keyword"
            type="search"
            class="rh-input"
            placeholder="名称或版本号"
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
        <div v-for="i in 5" :key="i" class="h-10 rounded bg-paper-200 animate-pulse" />
      </div>

      <div v-else-if="error" class="rh-empty">
        <div class="rh-empty-mark"><KbIcon name="alert" :size="20" /></div>
        <p class="rh-empty-title">列表加载失败</p>
        <p class="rh-empty-desc">{{ error }}</p>
        <button class="rh-btn-secondary rh-btn-sm mt-4" @click="load">重新加载</button>
      </div>

      <div v-else-if="!list.length" class="rh-empty">
        <div class="rh-empty-mark"><KbIcon name="box" :size="20" /></div>
        <p class="rh-empty-title">{{ hasFilter ? '没有匹配的安装包' : '还没有安装包' }}</p>
        <p class="rh-empty-desc">
          {{ hasFilter ? '试试调整筛选条件' : '上传第一个安装包并设置版本、平台与渠道' }}
        </p>
        <button v-if="!hasFilter" class="rh-btn-primary rh-btn-sm mt-4" @click="openUpload">
          <KbIcon name="upload" :size="14" />上传安装包
        </button>
      </div>

      <div v-else class="rh-scroll-x">
        <table class="rh-table min-w-[1020px]">
          <thead>
            <tr>
              <th>名称</th>
              <th>版本</th>
              <th>平台</th>
              <th>渠道</th>
              <th>状态</th>
              <th class="text-right">大小</th>
              <th class="text-right">下载</th>
              <th>更新时间</th>
              <th class="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in list" :key="row.id">
              <td class="max-w-[240px]">
                <p class="font-medium text-ink-900 truncate">{{ row.name }}</p>
                <p class="text-xs text-ink-400 truncate mt-0.5">{{ row.product_name || '—' }}</p>
              </td>
              <td class="whitespace-nowrap font-mono text-xs text-ink-700">{{ row.version }}</td>
              <td class="whitespace-nowrap text-ink-600">{{ platformMap[row.platform] || row.platform }}</td>
              <td class="whitespace-nowrap text-ink-600">{{ channelMap[row.channel] || row.channel }}</td>
              <td><RhStatusTag kind="package" :status="row.status" /></td>
              <td class="whitespace-nowrap text-right text-ink-600 tabular-nums">{{ row.file_size_text || '—' }}</td>
              <td class="text-right tabular-nums text-ink-600">{{ formatNumber(row.download_count) }}</td>
              <td class="whitespace-nowrap text-ink-500 text-xs">{{ formatTime(row.updated_at) }}</td>
              <td class="text-right whitespace-nowrap">
                <div class="inline-flex items-center gap-0.5">
                  <!-- 状态机流转：每个可达状态一个小按钮，箭头用图标而非字符 -->
                  <button
                    v-for="t in targetsOf(row)"
                    :key="t"
                    class="rh-btn-ghost rh-btn-sm !px-1.5 !text-[11.5px] text-brand-700"
                    :disabled="busy"
                    :title="`切换为「${statusMap[t] || t}」`"
                    @click="changeStatus(row, t)"
                  >
                    <KbIcon name="chevron" :size="11" />{{ statusMap[t] || t }}
                  </button>
                  <span v-if="!targetsOf(row).length" class="text-2xs text-ink-400 mr-2">终态</span>
                  <span class="w-px h-4 bg-ink-200 mx-1" />
                  <button class="rh-iconbtn" title="下载测试" @click="openDownload(row)">
                    <KbIcon name="download" :size="15" />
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
                  <button class="rh-iconbtn" title="编辑" @click="openEdit(row)">
                    <KbIcon name="edit" :size="15" />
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

    <!-- 跳档二次确认 -->
    <RhModal
      :model-value="!!confirmTarget"
      title="确认状态跳档"
      size="sm"
      @update:model-value="confirmTarget = null"
    >
      <p class="text-sm text-ink-700">{{ confirmReason }}</p>
      <p class="mt-2 text-xs text-ink-500">
        即将把「{{ confirmTarget?.row?.name }}」从
        <span class="font-medium">{{ statusMap[confirmTarget?.row?.status] }}</span>
        切换为
        <span class="font-medium">{{ statusMap[confirmTarget?.target] }}</span>，
        跳档将跳过中间状态。
      </p>
      <template #footer>
        <button class="rh-btn-secondary" @click="confirmTarget = null">取消</button>
        <button class="rh-btn-primary" :disabled="busy" @click="confirmChangeStatus">确认切换</button>
      </template>
    </RhModal>

    <!-- 上传安装包 -->
    <RhModal v-model="uploadModal" title="上传安装包" size="lg">
      <div class="space-y-4">
        <div>
          <label class="rh-label">安装包文件</label>
          <input type="file" class="rh-input" @change="onFileChange" />
          <p v-if="uploadFile" class="mt-1.5 text-xs text-ink-500">{{ uploadFile.name }}</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label class="rh-label">所属产品 <span class="text-clay-600">*</span></label>
            <select v-model="uploadForm.product_id" class="rh-select">
              <option value="">请选择产品</option>
              <option v-for="p in products" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </div>
          <div>
            <label class="rh-label">名称 <span class="text-clay-600">*</span></label>
            <input v-model="uploadForm.name" type="text" class="rh-input" placeholder="例如：Nova 办公套件客户端" />
          </div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label class="rh-label">版本号</label>
            <div class="rh-input bg-paper-100 font-mono flex items-center justify-between gap-2 !text-ink-700">
              <span>{{ nextVersion || '自动生成' }}</span>
              <span class="rh-tag bg-brand-50 text-brand-700 ring-brand-200 shrink-0">自动</span>
            </div>
            <p class="mt-1 text-[11px] text-ink-400">
              {{ nextVersionHint }}；上传时由系统按 SemVer 自动递增，无需填写
            </p>
          </div>
          <div>
            <label class="rh-label">平台 <span class="text-clay-600">*</span></label>
            <select v-model="uploadForm.platform" class="rh-select">
              <option v-for="p in meta.platforms" :key="p.key" :value="p.key">{{ p.label }}</option>
            </select>
          </div>
          <div>
            <label class="rh-label">渠道</label>
            <select v-model="uploadForm.channel" class="rh-select">
              <option v-for="c in meta.channels" :key="c.key" :value="c.key">{{ c.label }}</option>
            </select>
          </div>
        </div>
        <div>
          <label class="rh-label">描述</label>
          <textarea
            v-model="uploadForm.description"
            rows="2"
            class="rh-input font-sans text-[13px] leading-relaxed min-h-[64px]"
            placeholder="安装包说明（可选）"
          />
        </div>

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

    <!-- 下载测试 -->
    <RhModal
      :model-value="!!downloadTarget"
      title="下载链接测试"
      size="sm"
      @update:model-value="downloadTarget = null"
    >
      <p class="text-sm text-ink-700">
        将为「{{ downloadTarget?.name }} {{ downloadTarget?.version }}」生成签名下载链接。
      </p>
      <p class="mt-2 text-xs text-ink-500">下载无需登录、无需填写邮箱。</p>
      <p class="mt-2 text-xs text-ink-400">链接有效期 900 秒，且只能使用一次。</p>
      <template #footer>
        <button class="rh-btn-secondary" @click="downloadTarget = null">取消</button>
        <button class="rh-btn-primary" :disabled="downloading" @click="doDownload">生成并打开</button>
      </template>
    </RhModal>

    <!-- 编辑安装包 -->
    <RhModal
      :model-value="!!editTarget"
      title="编辑安装包"
      size="lg"
      @update:model-value="editTarget = null"
    >
      <div class="space-y-4">
        <!-- 只读标识：四级唯一键不可改，改了会破坏已发布记录与校验码链路 -->
        <div class="rounded-md border border-ink-200 bg-paper-100 p-3">
          <p class="text-xs text-ink-500 mb-2">以下为版本唯一标识，不可修改：</p>
          <div class="grid grid-cols-3 gap-3 text-sm">
            <div>
              <span class="block text-[11px] text-ink-400">版本</span>
              <span class="font-mono text-ink-800">{{ editTarget?.version }}</span>
            </div>
            <div>
              <span class="block text-[11px] text-ink-400">平台</span>
              <span class="text-ink-800">{{ platformMap[editTarget?.platform] || editTarget?.platform }}</span>
            </div>
            <div>
              <span class="block text-[11px] text-ink-400">渠道</span>
              <span class="text-ink-800">{{ channelMap[editTarget?.channel] || editTarget?.channel }}</span>
            </div>
          </div>
        </div>
        <div>
          <label class="rh-label">名称 <span class="text-clay-600">*</span></label>
          <input v-model="editForm.name" type="text" class="rh-input" placeholder="安装包名称" />
        </div>
        <div>
          <label class="rh-label">描述</label>
          <textarea
            v-model="editForm.description"
            rows="3"
            class="rh-input font-sans text-[13px] leading-relaxed min-h-[72px]"
            placeholder="安装包简介（可选）"
          />
        </div>
        <div>
          <label class="rh-label">下载次数上限</label>
          <input
            v-model.number="editForm.download_limit"
            type="number"
            min="0"
            class="rh-input"
          />
          <p class="mt-1 text-[11px] text-ink-400">0 表示不限制。达到上限后下载将被拒绝。</p>
        </div>
        <p class="text-[11px] text-ink-400">
          文件名、校验码与文件本身不可在此修改；如需替换文件请重新上传新版本。
        </p>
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
      title="删除安装包"
      size="sm"
      @update:model-value="removing = null"
    >
      <p class="text-sm text-ink-700">
        确定要删除安装包
        <span class="font-medium text-ink-900">「{{ removing?.name }} {{ removing?.version }}」</span> 吗？
      </p>
      <p class="mt-2 text-xs text-ink-500">删除后不可恢复。</p>
      <template #footer>
        <button class="rh-btn-secondary" @click="removing = null">取消</button>
        <button class="rh-btn-danger" :disabled="busy" @click="confirmRemove">确认删除</button>
      </template>
    </RhModal>
  </div>
</template>
