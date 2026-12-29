<script setup>
/**
 * 文档编辑器：新建 / 编辑 / 自动保存草稿 / 保存新版本 / 发布 / 版本回滚
 * 工具条支持导入 Word/PDF/Markdown、打印预览、导出 HTML
 */
import { ref, reactive, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { documentApi, productApi } from '@/api';
import { toastSuccess, toastError, toastInfo } from '@/composables/useToast';
import { formatTime, formatClock } from '@/composables/useFormat';
import RhMarkdownEditor from '@/components/RhMarkdownEditor.vue';
import KbIcon from '@/components/kb/KbIcon.vue';
import RhModal from '@/components/RhModal.vue';
import RhStatusTag from '@/components/RhStatusTag.vue';

const route = useRoute();
const router = useRouter();

const docId = ref(String(route.params.id || 'new'));
const isNew = computed(() => docId.value === 'new');

const loading = ref(false);
const saving = ref(false);
const publishing = ref(false);
const importing = ref(false);
const error = ref('');

const form = reactive({
  title: '',
  product_id: '',
  category_id: '',
  summary: '',
  cover: '',
  content_md: '',
});

const meta = reactive({
  status: 'draft',
  current_version: 1,
  updated_at: '',
  product_name: '',
  category_name: '',
});

const products = ref([]);
const categories = ref([]);
const versions = ref([]);
const versionsLoading = ref(false);

const savedAt = ref('');
const saveState = ref('idle'); // idle | dirty | saving | saved | error
const lastSavedContent = ref(null);

const versionModal = ref(false);
const changeNote = ref('');
const rollbackTarget = ref(null);
const viewingVersion = ref(null);   // 当前查看的历史版本详情
const versionLoading = ref(false);
const fileInput = ref(null);

let autosaveTimer = null;

const canSave = computed(() => !!form.title.trim());
const canAutoSave = computed(() => !isNew.value || canSave.value);

/* ------------------------------ 加载 ------------------------------ */

async function load() {
  if (isNew.value) {
    Object.assign(form, { title: '', product_id: '', category_id: '', summary: '', cover: '', content_md: '' });
    Object.assign(meta, { status: 'draft', current_version: 1 });
    lastSavedContent.value = null;
    savedMeta = currentMeta();
    saveState.value = 'idle';
    return;
  }

  loading.value = true;
  error.value = '';
  try {
    const doc = await documentApi.detail(docId.value);
    Object.assign(form, {
      title: doc.title || '',
      product_id: doc.product_id || '',
      category_id: doc.category_id || '',
      summary: doc.summary || '',
      cover: doc.cover || '',
      content_md: doc.content_md || '',
    });
    Object.assign(meta, {
      status: doc.status,
      current_version: doc.current_version,
      updated_at: doc.updated_at,
      product_name: doc.product_name || '',
      category_name: doc.category_name || '',
    });
    lastSavedContent.value = form.content_md;
    savedMeta = currentMeta();
    saveState.value = 'saved';
    savedAt.value = formatClock();
    loadVersions();
  } catch (e) {
    error.value = e?.message || '加载文档失败';
    toastError(error.value);
  } finally {
    loading.value = false;
  }
}

async function loadVersions() {
  if (isNew.value) {
    versions.value = [];
    return;
  }
  versionsLoading.value = true;
  try {
    versions.value = (await documentApi.versions(docId.value)) || [];
  } catch (e) {
    toastError(e?.message || '加载版本历史失败');
  } finally {
    versionsLoading.value = false;
  }
}

async function loadMetaOptions() {
  try {
    const ps = await productApi.list();
    products.value = ps || [];
    await loadCategories();
  } catch {
    /* 忽略 */
  }
}

async function loadCategories() {
  try {
    const params = { kind: 'doc' };
    if (form.product_id) params.product_id = form.product_id;
    categories.value = (await productApi.categories(params)) || [];
  } catch {
    categories.value = [];
  }
}

/* ------------------------------ 保存 ------------------------------ */

/** 构造提交负载 */
function payload(extra = {}) {
  const body = {
    title: form.title.trim(),
    product_id: form.product_id || null,
    category_id: form.category_id || null,
    summary: form.summary || '',
    cover: form.cover || '',
    content_md: form.content_md || '',
  };
  return { ...body, ...extra };
}

/**
 * 保存草稿
 * @param {boolean} full   是否提交完整表单（标题 / 产品 / 分类 / 摘要 / 封面）
 * @param {boolean} silent 静默模式（自动保存不弹 toast）
 * @param {object|null} meta 仅提交变动的元数据字段
 */
async function saveDraft({ full = false, silent = false, meta = null } = {}) {
  if (!canSave.value) {
    if (!silent) toastError('请先填写文档标题');
    return false;
  }
  saving.value = true;
  saveState.value = 'saving';
  try {
    if (isNew.value) {
      const doc = await documentApi.create(payload({ status: 'draft' }));
      docId.value = String(doc.id);
      lastSavedContent.value = form.content_md;
      savedMeta = currentMeta();
      saveState.value = 'saved';
      savedAt.value = formatClock();
      router.replace({ name: 'admin-document-edit', params: { id: String(doc.id) } });
      toastSuccess('文档已创建');
      loadVersions();
      loadMetaOptions();
      return true;
    }
    // 手动「保存」(full) 自动生成新版本快照并保留历史；
    // 2 秒防抖的自动保存 (autosave) 不生成版本，避免刷出大量噪声版本。
    let body;
    if (full) body = payload({ saveVersion: true, change_note: '编辑保存（自动生成）' });
    else body = { content_md: form.content_md, saveVersion: false, ...(meta || {}) };
    await documentApi.update(docId.value, body);
    lastSavedContent.value = form.content_md;
    savedMeta = currentMeta();
    saveState.value = 'saved';
    savedAt.value = formatClock();
    if (!silent) toastSuccess('已保存，并自动生成新版本');
    if (full) loadVersions();
    return true;
  } catch (e) {
    saveState.value = 'error';
    toastError(e?.message || '保存失败');
    return false;
  } finally {
    saving.value = false;
  }
}

/** 查看历史版本内容：服务端版本详情端点已返回净化后的 content_html */
async function viewVersion(v) {
  viewingVersion.value = { ...v, content_html: '', content_md: '' };
  versionLoading.value = true;
  try {
    const detail = await documentApi.versionDetail(docId.value, v.version);
    viewingVersion.value = { ...v, ...detail };
  } catch (e) {
    toastError(e?.message || '加载版本内容失败');
    viewingVersion.value = null;
  } finally {
    versionLoading.value = false;
  }
}

async function saveNewVersion() {
  if (!canSave.value) {
    toastError('请先填写文档标题');
    return;
  }
  saving.value = true;
  try {
    if (isNew.value) {
      // 新建时直接创建，服务端会自动生成 v1
      const doc = await documentApi.create(payload({ status: 'draft' }));
      docId.value = String(doc.id);
      lastSavedContent.value = form.content_md;
      savedMeta = currentMeta();
      router.replace({ name: 'admin-document-edit', params: { id: String(doc.id) } });
      versionModal.value = false;
      changeNote.value = '';
      toastSuccess('文档已创建');
      loadVersions();
      loadMetaOptions();
      return;
    }
    await documentApi.update(
      docId.value,
      payload({ saveVersion: true, change_note: changeNote.value.trim() || undefined })
    );
    lastSavedContent.value = form.content_md;
    savedMeta = currentMeta();
    saveState.value = 'saved';
    savedAt.value = formatClock();
    versionModal.value = false;
    changeNote.value = '';
    toastSuccess('已保存为新版本');
    loadVersions();
    load();
  } catch (e) {
    toastError(e?.message || '保存新版本失败');
  } finally {
    saving.value = false;
  }
}

async function publish() {
  if (!canSave.value) {
    toastError('请先填写文档标题');
    return;
  }
  publishing.value = true;
  try {
    if (isNew.value) {
      const doc = await documentApi.create(payload({ status: 'published' }));
      docId.value = String(doc.id);
      router.replace({ name: 'admin-document-edit', params: { id: String(doc.id) } });
    } else {
      await documentApi.update(docId.value, payload({ status: 'published' }));
    }
    lastSavedContent.value = form.content_md;
    savedMeta = currentMeta();
    meta.status = 'published';
    saveState.value = 'saved';
    savedAt.value = formatClock();
    toastSuccess('文档已发布');
  } catch (e) {
    toastError(e?.message || '发布失败');
  } finally {
    publishing.value = false;
  }
}

async function unpublish() {
  publishing.value = true;
  try {
    await documentApi.update(docId.value, { status: 'draft' });
    meta.status = 'draft';
    toastSuccess('已撤回为草稿');
  } catch (e) {
    toastError(e?.message || '撤回失败');
  } finally {
    publishing.value = false;
  }
}

async function confirmRollback() {
  const v = rollbackTarget.value;
  if (!v) return;
  saving.value = true;
  try {
    await documentApi.rollback(docId.value, v.version);
    toastSuccess(`已回滚至 v${v.version}`);
    rollbackTarget.value = null;
    await load();
  } catch (e) {
    toastError(e?.message || '回滚失败');
  } finally {
    saving.value = false;
  }
}

/* ------------------------------ 工具条 ------------------------------ */

function pickFile() {
  fileInput.value?.click();
}

async function onFileChange(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  importing.value = true;
  try {
    const res = await documentApi.importFile(file);
    if (res?.content_md !== undefined) form.content_md = res.content_md;
    if (!form.title && res?.title) form.title = res.title;
    toastSuccess('文件已导入，请检查内容后保存');
    saveState.value = 'dirty';
  } catch (err) {
    toastError(err?.message || '导入失败');
  } finally {
    importing.value = false;
  }
}

function printPreview() {
  if (isNew.value) {
    toastInfo('请先保存文档后再打印预览');
    return;
  }
  window.open(documentApi.printUrl(docId.value), '_blank');
}

function exportHtml() {
  if (isNew.value) {
    toastInfo('请先保存文档后再导出');
    return;
  }
  window.open(documentApi.exportUrl(docId.value), '_blank');
}

/* ------------------------------ 自动保存 ------------------------------ */

/** 记录已加载的元数据快照，用于判断哪些字段被改动 */
let savedMeta = { title: '', product_id: '', category_id: '', summary: '', cover: '' };

function currentMeta() {
  return {
    title: form.title.trim(),
    product_id: form.product_id || null,
    category_id: form.category_id || null,
    summary: form.summary || '',
    cover: form.cover || '',
  };
}

/** 仅返回与快照不同的元数据字段（未改动则不提交，避免覆盖并发修改） */
function changedMeta() {
  const now = currentMeta();
  const diff = {};
  let has = false;
  Object.keys(now).forEach((k) => {
    if (String(now[k] ?? '') !== String(savedMeta[k] ?? '')) {
      diff[k] = now[k];
      has = true;
    }
  });
  return has ? diff : null;
}

function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  saveState.value = 'dirty';
  autosaveTimer = setTimeout(() => {
    const metaDiff = changedMeta();
    const contentChanged = form.content_md !== lastSavedContent.value;
    if (!metaDiff && !contentChanged) return;
    if (!canAutoSave.value) return;
    // 自动保存只提交正文 + 改动过的元数据，不生成新版本
    saveDraft({ silent: true, meta: metaDiff });
  }, 2000);
}

watch(
  () => [form.content_md, form.title, form.product_id, form.category_id, form.summary, form.cover],
  scheduleAutosave
);
watch(
  () => form.product_id,
  () => {
    form.category_id = '';
    loadCategories();
  }
);
// 路由参数变化（从新建切换到已有文档，或在文档间跳转）时重新载入
watch(
  () => route.params.id,
  (id) => {
    const next = String(id || 'new');
    if (next === docId.value) return;
    clearTimeout(autosaveTimer);
    docId.value = next;
    load();
  }
);

onMounted(() => {
  load();
  loadMetaOptions();
});

onBeforeUnmount(() => {
  clearTimeout(autosaveTimer);
});
</script>

<template>
  <div class="space-y-4">
    <!-- 页头 -->
    <div class="rh-page-head">
      <div class="min-w-0">
        <RouterLink
          to="/admin/documents"
          class="group inline-flex items-center gap-0.5 text-2xs text-ink-400 hover:text-brand-700 mb-1.5"
        >
          <KbIcon name="chevron" :size="10" class="rotate-180 transition-transform group-hover:-translate-x-0.5" />
          文档管理
        </RouterLink>
        <h2 class="rh-page-title truncate">
          {{ isNew ? '新建文档' : form.title || '编辑文档' }}
        </h2>
        <p class="rh-page-sub flex items-center gap-2 flex-wrap">
          <RhStatusTag v-if="!isNew" kind="doc" :status="meta.status" />
          <span v-if="!isNew" class="tabular-nums">当前 v{{ meta.current_version }}</span>
          <span v-if="!isNew" class="text-ink-200">·</span>
          <span class="inline-flex items-center gap-1.5">
            <span
              class="w-1.5 h-1.5 rounded-full"
              :class="{
                'bg-clay-500': saveState === 'error' || saveState === 'dirty',
                'bg-brand-600': saveState === 'saved',
                'bg-ink-300': saveState === 'saving' || saveState === 'idle',
              }"
            />
            <template v-if="saveState === 'saving'">保存中…</template>
            <template v-else-if="saveState === 'saved'">已保存 {{ savedAt }}</template>
            <template v-else-if="saveState === 'error'">保存失败</template>
            <template v-else-if="saveState === 'dirty'">有未保存的更改</template>
            <template v-else>草稿未保存</template>
          </span>
        </p>
      </div>
      <div class="rh-page-actions">
        <button class="rh-btn-ghost rh-btn-sm" @click="pickFile" :disabled="importing">
          <KbIcon name="upload" :size="14" />
          {{ importing ? '导入中…' : '导入 Word/PDF' }}
        </button>
        <button class="rh-btn-ghost rh-btn-sm" @click="printPreview">
          <KbIcon name="print" :size="14" />打印预览
        </button>
        <button class="rh-btn-ghost rh-btn-sm" @click="exportHtml">
          <KbIcon name="external" :size="14" />导出 HTML
        </button>
        <span class="w-px h-5 bg-ink-200 mx-0.5" />
        <button class="rh-btn-secondary" :disabled="saving" @click="saveDraft({ full: true })">
          <KbIcon name="layers" :size="14" />保存并新建版本
        </button>
        <button
          v-if="meta.status !== 'published'"
          class="rh-btn-primary"
          :disabled="publishing"
          @click="publish"
        >
          <KbIcon name="check" :size="15" />发布
        </button>
        <button v-else class="rh-btn-secondary" :disabled="publishing" @click="unpublish">
          撤回
        </button>
      </div>
    </div>

    <input
      ref="fileInput"
      type="file"
      accept=".doc,.docx,.pdf,.md,.markdown,.txt"
      class="hidden"
      @change="onFileChange"
    />

    <!-- 错误态 -->
    <div v-if="error" class="rh-card-flat rh-empty">
      <div class="rh-empty-mark"><KbIcon name="alert" :size="20" /></div>
      <p class="rh-empty-title">文档加载失败</p>
      <p class="rh-empty-desc">{{ error }}</p>
      <button class="rh-btn-secondary rh-btn-sm mt-4" @click="load">重新加载</button>
    </div>

    <!-- 加载态 -->
    <div v-else-if="loading" class="space-y-4">
      <div class="rh-card-flat p-5 space-y-3">
        <div class="h-4 w-1/3 rounded bg-paper-200 animate-pulse" />
        <div class="h-9 w-full rounded bg-paper-200 animate-pulse" />
        <div class="h-9 w-2/3 rounded bg-paper-200 animate-pulse" />
      </div>
      <div class="rh-card-flat h-96 animate-pulse bg-paper-200" />
    </div>

    <div v-else class="grid grid-cols-1 xl:grid-cols-4 gap-4">
      <!-- 主编辑区 -->
      <div class="xl:col-span-3 space-y-4">
        <div class="rh-card-flat p-5 space-y-4">
          <div>
            <label class="rh-label">文档标题 <span class="text-clay-600">*</span></label>
            <input v-model="form.title" type="text" class="rh-input text-base font-medium" placeholder="请输入文档标题" />
            <p v-if="!canSave" class="rh-field-error">标题为必填项</p>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label class="rh-label">所属产品</label>
              <select v-model="form.product_id" class="rh-select">
                <option value="">未关联产品</option>
                <option v-for="p in products" :key="p.id" :value="p.id">{{ p.name }}</option>
              </select>
            </div>
            <div>
              <label class="rh-label">分类</label>
              <select v-model="form.category_id" class="rh-select">
                <option value="">未分类</option>
                <option v-for="c in categories" :key="c.id" :value="c.id">{{ c.name }}</option>
              </select>
            </div>
          </div>

          <div>
            <label class="rh-label">摘要</label>
            <textarea
              v-model="form.summary"
              rows="2"
              class="rh-input font-sans text-[13px] leading-relaxed min-h-[64px]"
              placeholder="一句话说明这篇文档讲什么"
            />
          </div>

          <div>
            <label class="rh-label">封面图 URL</label>
            <input v-model="form.cover" type="url" class="rh-input" placeholder="https://…（可选）" />
          </div>
        </div>

        <div>
          <div class="flex items-baseline justify-between mb-1.5">
            <p class="rh-label !mb-0">正文内容</p>
            <p class="text-2xs text-ink-400">Markdown · 停止输入 2 秒后自动存草稿，不生成新版本</p>
          </div>
          <RhMarkdownEditor v-model="form.content_md" min-height="460px" />
        </div>
      </div>

      <!-- 版本历史侧栏 -->
      <aside class="xl:col-span-1">
        <div class="rh-card-flat overflow-hidden">
          <header class="px-4 py-3 border-b border-ink-200/70 flex items-center justify-between">
            <h3 class="text-[13px] font-semibold text-ink-900 flex items-center gap-1.5">
              <span class="text-ink-400"><KbIcon name="clock" :size="13" /></span>
              版本历史
            </h3>
            <button class="rh-iconbtn" :disabled="versionsLoading" title="刷新" @click="loadVersions">
              <KbIcon name="refresh" :size="14" />
            </button>
          </header>
          <div v-if="versionsLoading" class="p-4 space-y-2">
            <div v-for="i in 3" :key="i" class="h-12 rounded bg-paper-200 animate-pulse" />
          </div>
          <ul v-else class="divide-y divide-ink-200/60 max-h-[560px] overflow-y-auto">
            <li v-for="v in versions" :key="v.id" class="px-4 py-3">
              <div class="flex items-baseline justify-between gap-2">
                <span class="rh-figure text-[15px] text-ink-900">v{{ v.version }}</span>
                <span class="text-2xs text-ink-400 tabular-nums">{{ formatTime(v.created_at) }}</span>
              </div>
              <p class="mt-1 text-xs text-ink-600 truncate">{{ v.title }}</p>
              <p v-if="v.change_note" class="mt-0.5 text-2xs text-ink-400 truncate">{{ v.change_note }}</p>
              <p v-if="v.author_name" class="mt-0.5 text-2xs text-ink-400">by {{ v.author_name }}</p>
              <div class="flex items-center gap-3 mt-1.5">
                <button class="text-2xs text-ink-500 hover:text-brand-700" @click="viewVersion(v)">查看</button>
                <button
                  v-if="v.version !== meta.current_version"
                  class="text-2xs text-brand-700 hover:underline underline-offset-2"
                  @click="rollbackTarget = v"
                >回滚到此版本</button>
              </div>
            </li>
            <li v-if="!versions.length" class="px-4 py-10 text-center text-xs text-ink-400">
              {{ isNew ? '保存后生成首个版本' : '暂无版本记录' }}
            </li>
          </ul>
        </div>
      </aside>
    </div>

    <!-- 保存新版本 -->
    <!-- 历史版本内容查看（只读） -->
    <RhModal
      :model-value="!!viewingVersion"
      :title="`历史版本 v${viewingVersion?.version || ''}`"
      size="lg"
      @update:model-value="viewingVersion = null"
    >
      <div v-if="versionLoading" class="py-8 text-center text-sm text-ink-400">加载中…</div>
      <template v-else>
        <div class="mb-3 text-xs text-ink-500">
          {{ viewingVersion?.title }} · {{ formatTime(viewingVersion?.created_at) }}
          <span v-if="viewingVersion?.change_note"> · {{ viewingVersion.change_note }}</span>
        </div>
        <!-- 版本内容已由服务端 DOMPurify 净化，直接渲染 -->
        <div
          class="rh-prose max-h-[60vh] overflow-y-auto border border-ink-200 rounded-md p-4 bg-paper-50"
          v-html="viewingVersion?.content_html || '<p class=\'text-ink-400\'>（该版本无正文）</p>'"
        />
      </template>
      <template #footer>
        <button class="rh-btn-secondary" @click="viewingVersion = null">关闭</button>
        <button
          v-if="viewingVersion && viewingVersion.version !== meta.current_version"
          class="rh-btn-primary"
          @click="rollbackTarget = viewingVersion; viewingVersion = null"
        >回滚到此版本</button>
      </template>
    </RhModal>

    <RhModal v-model="versionModal" title="保存为新版本" size="sm">
      <label class="rh-label">变更说明</label>
      <textarea
        v-model="changeNote"
        rows="3"
        class="rh-input font-sans text-[13px] leading-relaxed min-h-[80px]"
        placeholder="简要描述本次修改内容（可选）"
      />
      <template #footer>
        <button class="rh-btn-secondary" @click="versionModal = false">取消</button>
        <button class="rh-btn-primary" :disabled="saving" @click="saveNewVersion">保存新版本</button>
      </template>
    </RhModal>

    <!-- 回滚确认 -->
    <RhModal
      :model-value="!!rollbackTarget"
      title="回滚文档"
      size="sm"
      @update:model-value="rollbackTarget = null"
    >
      <p class="text-sm text-ink-700">
        确定回滚到版本
        <span class="font-medium text-ink-900">v{{ rollbackTarget?.version }}</span> 吗？
      </p>
      <p class="mt-2 text-xs text-ink-500">回滚会基于该版本生成一个新版本，当前内容不会丢失。</p>
      <template #footer>
        <button class="rh-btn-secondary" @click="rollbackTarget = null">取消</button>
        <button class="rh-btn-primary" :disabled="saving" @click="confirmRollback">确认回滚</button>
      </template>
    </RhModal>
  </div>
</template>
