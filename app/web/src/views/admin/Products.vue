<script setup>
/**
 * 产品与版本：产品 CRUD + 分类管理 + 自动升级 API 演示面板
 */
import { ref, reactive, computed, onMounted, watch } from 'vue';
import { productApi, packageApi } from '@/api';
import { rawRequest } from '@/composables/useRawApi';
import { toastSuccess, toastError } from '@/composables/useToast';
import { formatNumber, formatBytes } from '@/composables/useFormat';
import RhModal from '@/components/RhModal.vue';

const loading = ref(true);
const error = ref('');
const products = ref([]);
const categories = ref([]);
const busy = ref(false);

/* ---------------- 产品表单 ---------------- */
const productModal = ref(false);
const editingProduct = ref(null);
const productForm = reactive({ code: '', name: '', description: '', icon: '' });
const productError = ref('');

/* ---------------- 分类表单 ---------------- */
const categoryModal = ref(false);
const editingCategory = ref(null);
const categoryForm = reactive({ product_id: '', name: '', kind: 'doc' });

const removingProduct = ref(null);
const removingCategory = ref(null);

/* ---------------- 自动升级 API 演示 ---------------- */
const upgrade = reactive({
  product_id: '',
  platform: '',
  channel: 'stable',
  current: '',
  loading: false,
  result: null,
  errorCode: '',
  errorMessage: '',
});

const meta = ref({ platforms: [], channels: [] });

const ERROR_HINTS = {
  PRODUCT_NOT_FOUND: '产品不存在或已被删除',
  NO_RELEASE: '该产品在此平台 / 渠道下暂无正式版本',
  PLATFORM_UNSUPPORTED: '该产品未提供此平台的构建产物',
  INVALID_PLATFORM: '平台参数非法，请从下拉列表中选择',
  INVALID_VERSION: '当前版本号不是合法 SemVer',
};

const categoryCounts = computed(() => {
  const map = {};
  categories.value.forEach((c) => {
    if (c.product_id) map[c.product_id] = (map[c.product_id] || 0) + 1;
  });
  return map;
});

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const [ps, cs] = await Promise.all([
      productApi.list(),
      productApi.categories({}),
    ]);
    products.value = ps || [];
    categories.value = cs || [];
    if (!upgrade.product_id && products.value.length) {
      upgrade.product_id = products.value[0].id;
    }
  } catch (e) {
    error.value = e?.message || '加载产品列表失败';
    toastError(error.value);
  } finally {
    loading.value = false;
  }
}

async function loadMeta() {
  try {
    const m = await packageApi.meta();
    meta.value = { platforms: m?.platforms || [], channels: m?.channels || [] };
    if (!upgrade.platform && meta.value.platforms.length) upgrade.platform = meta.value.platforms[0].key;
  } catch {
    /* 忽略 */
  }
}

/* ---------------- 产品 CRUD ---------------- */

function openProduct(row) {
  editingProduct.value = row || null;
  Object.assign(productForm, {
    code: row?.code || '',
    name: row?.name || '',
    description: row?.description || '',
    icon: row?.icon || '',
  });
  productError.value = '';
  productModal.value = true;
}

async function submitProduct() {
  if (!productForm.name.trim()) {
    productError.value = '产品名称不能为空';
    return;
  }
  busy.value = true;
  try {
    const body = {
      name: productForm.name.trim(),
      description: productForm.description || '',
      icon: productForm.icon || '📦',
    };
    if (editingProduct.value) {
      await productApi.update(editingProduct.value.id, body);
      toastSuccess('产品已更新');
    } else {
      await productApi.create({ ...body, code: productForm.code.trim() || undefined });
      toastSuccess('产品已创建');
    }
    productModal.value = false;
    load();
  } catch (e) {
    toastError(e?.message || '保存产品失败');
  } finally {
    busy.value = false;
  }
}

async function confirmRemoveProduct() {
  const row = removingProduct.value;
  if (!row) return;
  busy.value = true;
  try {
    await productApi.remove(row.id);
    toastSuccess('产品已删除');
    removingProduct.value = null;
    load();
  } catch (e) {
    toastError(e?.message || '删除产品失败');
  } finally {
    busy.value = false;
  }
}

/* ---------------- 分类管理 ---------------- */

function categoriesOf(productId) {
  return categories.value.filter((c) => String(c.product_id) === String(productId));
}

function openCategory(product, row) {
  editingCategory.value = row || null;
  Object.assign(categoryForm, {
    product_id: product?.id || row?.product_id || '',
    name: row?.name || '',
    kind: row?.kind || 'doc',
  });
  categoryModal.value = true;
}

async function submitCategory() {
  if (!categoryForm.name.trim()) {
    toastError('分类名称不能为空');
    return;
  }
  busy.value = true;
  try {
    if (editingCategory.value) {
      await productApi.updateCategory(editingCategory.value.id, { name: categoryForm.name.trim() });
      toastSuccess('分类已重命名');
    } else {
      await productApi.createCategory({
        product_id: categoryForm.product_id || null,
        name: categoryForm.name.trim(),
        kind: categoryForm.kind,
      });
      toastSuccess('分类已创建');
    }
    categoryModal.value = false;
    load();
  } catch (e) {
    toastError(e?.message || '保存分类失败');
  } finally {
    busy.value = false;
  }
}

async function confirmRemoveCategory() {
  const row = removingCategory.value;
  if (!row) return;
  busy.value = true;
  try {
    await productApi.removeCategory(row.id);
    toastSuccess('分类已删除');
    removingCategory.value = null;
    load();
  } catch (e) {
    toastError(e?.message || '删除分类失败');
  } finally {
    busy.value = false;
  }
}

/* ---------------- 自动升级 API 演示 ---------------- */

async function checkUpgrade() {
  if (!upgrade.product_id) {
    toastError('请选择产品');
    return;
  }
  upgrade.loading = true;
  upgrade.result = null;
  upgrade.errorCode = '';
  upgrade.errorMessage = '';

  const params = { platform: upgrade.platform, channel: upgrade.channel };
  if (upgrade.current) params.current = upgrade.current;

  try {
    const data = await productApi.latest(upgrade.product_id, params);
    upgrade.result = data;
  } catch (e) {
    // 标准客户端会丢弃 errorCode，需再取一次完整错误信封以区分业务错误码
    const env = await rawRequest('GET', `/products/${upgrade.product_id}/latest`, { params });
    upgrade.errorCode = env?.errorCode || `HTTP_${env?.code ?? ''}`;
    upgrade.errorMessage = env?.message || e?.message || '请求失败';
  } finally {
    upgrade.loading = false;
  }
}

watch(
  () => upgrade.product_id,
  () => {
    upgrade.result = null;
    upgrade.errorCode = '';
    upgrade.errorMessage = '';
  }
);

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
        <h2 class="text-lg font-semibold text-ink-900">产品与版本</h2>
        <p class="text-sm text-ink-500 mt-0.5">维护产品信息、分类结构，并验证自动升级 API</p>
      </div>
      <button class="rh-btn-primary" @click="openProduct(null)">新建产品</button>
    </div>

    <!-- 加载 / 错误 -->
    <div v-if="loading" class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
      <div v-for="i in 3" :key="i" class="rh-card p-5 space-y-3">
        <div class="h-5 w-24 rounded bg-ink-100 animate-pulse" />
        <div class="h-3 w-full rounded bg-ink-100 animate-pulse" />
      </div>
    </div>
    <div v-else-if="error" class="rh-card p-12 text-center">
      <p class="text-sm text-red-600">{{ error }}</p>
      <button class="rh-btn-secondary rh-btn-sm mt-4" @click="load">重新加载</button>
    </div>

    <template v-else>
      <!-- 产品列表 -->
      <div v-if="!products.length" class="rh-card p-14 text-center">
        <div class="w-12 h-12 mx-auto rounded-xl bg-ink-100 grid place-items-center text-ink-400 text-lg">◫</div>
        <p class="mt-3 text-sm font-medium text-ink-700">还没有产品</p>
        <p class="mt-1 text-xs text-ink-400">创建产品后即可为其分配文档、视频与安装包</p>
        <button class="rh-btn-primary rh-btn-sm mt-4" @click="openProduct(null)">新建产品</button>
      </div>

      <div v-else class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        <div v-for="p in products" :key="p.id" class="rh-card p-5 rh-card-hover flex flex-col">
          <div class="flex items-start gap-3">
            <div
              class="w-10 h-10 rounded-lg bg-brand-50 text-brand-700 grid place-items-center text-lg shrink-0 border border-brand-100"
            >
              {{ p.icon || '📦' }}
            </div>
            <div class="min-w-0 flex-1">
              <p class="font-semibold text-ink-900 truncate">{{ p.name }}</p>
              <p class="text-xs text-ink-400 font-mono truncate mt-0.5">{{ p.code }}</p>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <button class="rh-btn-ghost rh-btn-sm !px-2" title="编辑" @click="openProduct(p)">✎</button>
              <button
                class="rh-btn-ghost rh-btn-sm !px-2 text-red-600 hover:bg-red-50"
                title="删除"
                @click="removingProduct = p"
              >
                ✕
              </button>
            </div>
          </div>

          <p class="mt-3 text-sm text-ink-600 leading-relaxed rh-line-clamp-2 min-h-[40px]">
            {{ p.description || '暂无描述' }}
          </p>

          <div class="mt-3 flex items-center gap-3 text-xs text-ink-500">
            <span>文档 {{ formatNumber(p.doc_count) }}</span>
            <span>视频 {{ formatNumber(p.video_count) }}</span>
            <span>安装包 {{ formatNumber(p.pkg_count) }}</span>
          </div>

          <!-- 分类 -->
          <div class="mt-4 pt-3 border-t border-ink-100">
            <div class="flex items-center justify-between mb-2">
              <span class="text-xs font-medium text-ink-500">
                分类
                <span class="text-ink-400">（{{ categoryCounts[p.id] || 0 }}）</span>
              </span>
              <button class="rh-btn-ghost rh-btn-sm !px-2" @click="openCategory(p, null)">+ 新建</button>
            </div>
            <div v-if="categoriesOf(p.id).length" class="flex flex-wrap gap-1.5">
              <span
                v-for="c in categoriesOf(p.id)"
                :key="c.id"
                class="inline-flex items-center gap-1 rounded-md bg-ink-100 px-2 py-0.5 text-xs text-ink-600"
              >
                {{ c.name }}
                <button class="text-ink-400 hover:text-brand-600" title="重命名" @click="openCategory(p, c)">✎</button>
                <button class="text-ink-400 hover:text-red-600" title="删除" @click="removingCategory = c">✕</button>
              </span>
            </div>
            <p v-else class="text-xs text-ink-400">暂无分类</p>
          </div>
        </div>
      </div>

      <!-- 自动升级 API 演示 -->
      <div class="rh-card p-5">
        <header class="mb-4">
          <h3 class="text-sm font-semibold text-ink-900">自动升级 API 演示</h3>
          <p class="text-xs text-ink-500 mt-0.5">
            模拟桌面客户端调用 <code class="font-mono text-ink-600">GET /products/:id/latest</code> 检测新版本
          </p>
        </header>

        <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
          <div>
            <label class="rh-label">产品</label>
            <select v-model="upgrade.product_id" class="rh-select">
              <option value="">请选择产品</option>
              <option v-for="p in products" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </div>
          <div>
            <label class="rh-label">平台</label>
            <select v-model="upgrade.platform" class="rh-select">
              <option v-for="p in meta.platforms" :key="p.key" :value="p.key">{{ p.label }}</option>
            </select>
          </div>
          <div>
            <label class="rh-label">渠道</label>
            <select v-model="upgrade.channel" class="rh-select">
              <option v-for="c in meta.channels" :key="c.key" :value="c.key">{{ c.label }}</option>
            </select>
          </div>
          <div>
            <label class="rh-label">当前版本</label>
            <input
              v-model.trim="upgrade.current"
              type="text"
              class="rh-input font-mono"
              placeholder="留空表示首次安装"
            />
          </div>
          <div class="flex items-end">
            <button class="rh-btn-primary w-full" :disabled="upgrade.loading" @click="checkUpgrade">
              {{ upgrade.loading ? '检测中…' : '检测最新版本' }}
            </button>
          </div>
        </div>

        <!-- 成功结果 -->
        <div v-if="upgrade.result" class="mt-4 rounded-lg border border-emerald-200 bg-emerald-50/60 p-4">
          <div class="flex flex-wrap items-center gap-2 mb-3">
            <span class="rh-tag bg-emerald-100 text-emerald-800 ring-emerald-300">最新版本</span>
            <span class="font-mono text-lg font-semibold text-emerald-900">v{{ upgrade.result.version }}</span>
            <span
              class="rh-tag"
              :class="
                upgrade.result.upgradeRequired
                  ? 'bg-amber-100 text-amber-800 ring-amber-300'
                  : 'bg-ink-100 text-ink-600 ring-ink-300'
              "
            >
              {{ upgrade.result.upgradeRequired ? '需要升级' : '已是最新' }}
            </span>
            <span v-if="upgrade.result.isBeta" class="rh-tag bg-purple-50 text-purple-700 ring-purple-200">公测版本</span>
          </div>
          <dl class="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-xs">
            <div class="flex gap-2">
              <dt class="text-ink-500 w-20 shrink-0">平台 / 渠道</dt>
              <dd class="text-ink-800 font-mono">{{ upgrade.result.platform }} / {{ upgrade.result.channel }}</dd>
            </div>
            <div class="flex gap-2">
              <dt class="text-ink-500 w-20 shrink-0">文件大小</dt>
              <dd class="text-ink-800 tabular-nums">{{ formatBytes(upgrade.result.sizeBytes) }}</dd>
            </div>
            <div class="flex gap-2 min-w-0">
              <dt class="text-ink-500 w-20 shrink-0">SHA256</dt>
              <dd class="text-ink-800 font-mono truncate" :title="upgrade.result.sha256">{{ upgrade.result.sha256 || '—' }}</dd>
            </div>
            <div class="flex gap-2 min-w-0">
              <dt class="text-ink-500 w-20 shrink-0">下载地址</dt>
              <dd class="text-ink-800 font-mono truncate" :title="upgrade.result.downloadUrl">{{ upgrade.result.downloadUrl }}</dd>
            </div>
          </dl>
        </div>

        <!-- 错误结果 -->
        <div v-else-if="upgrade.errorCode" class="mt-4 rounded-lg border border-amber-200 bg-amber-50/60 p-4">
          <div class="flex flex-wrap items-center gap-2">
            <span class="rh-tag bg-amber-100 text-amber-800 ring-amber-300">错误码</span>
            <span class="font-mono text-sm font-semibold text-amber-900">{{ upgrade.errorCode }}</span>
          </div>
          <p class="mt-2 text-sm text-amber-900">
            {{ ERROR_HINTS[upgrade.errorCode] || upgrade.errorMessage }}
          </p>
          <p v-if="upgrade.errorMessage && ERROR_HINTS[upgrade.errorCode]" class="mt-1 text-xs text-amber-700/80">
            服务端提示：{{ upgrade.errorMessage }}
          </p>
        </div>

        <p v-else class="mt-4 text-xs text-ink-400">
          选择产品、平台与渠道后点击「检测最新版本」，即可查看客户端检测更新的返回结构与错误语义。
        </p>
      </div>
    </template>

    <!-- 产品表单 -->
    <RhModal
      v-model="productModal"
      :title="editingProduct ? '编辑产品' : '新建产品'"
      size="md"
    >
      <div class="space-y-4">
        <div>
          <label class="rh-label">产品名称 <span class="text-red-500">*</span></label>
          <input v-model="productForm.name" type="text" class="rh-input" placeholder="例如：Nova 办公套件" />
          <p v-if="productError" class="rh-field-error">{{ productError }}</p>
        </div>
        <div v-if="!editingProduct">
          <label class="rh-label">产品编码</label>
          <input
            v-model.trim="productForm.code"
            type="text"
            class="rh-input font-mono"
            placeholder="留空则自动根据名称生成"
          />
        </div>
        <div>
          <label class="rh-label">图标</label>
          <input v-model="productForm.icon" type="text" class="rh-input" placeholder="📦" />
        </div>
        <div>
          <label class="rh-label">描述</label>
          <textarea
            v-model="productForm.description"
            rows="3"
            class="rh-input font-sans text-[13px] leading-relaxed min-h-[80px]"
            placeholder="一句话介绍这个产品"
          />
        </div>
      </div>
      <template #footer>
        <button class="rh-btn-secondary" @click="productModal = false">取消</button>
        <button class="rh-btn-primary" :disabled="busy" @click="submitProduct">保存</button>
      </template>
    </RhModal>

    <!-- 分类表单 -->
    <RhModal
      v-model="categoryModal"
      :title="editingCategory ? '重命名分类' : '新建分类'"
      size="sm"
    >
      <div class="space-y-4">
        <div v-if="!editingCategory">
          <label class="rh-label">所属产品</label>
          <select v-model="categoryForm.product_id" class="rh-select">
            <option value="">未关联产品</option>
            <option v-for="p in products" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </div>
        <div>
          <label class="rh-label">分类名称 <span class="text-red-500">*</span></label>
          <input v-model="categoryForm.name" type="text" class="rh-input" placeholder="例如：快速入门" />
        </div>
        <div v-if="!editingCategory">
          <label class="rh-label">类型</label>
          <select v-model="categoryForm.kind" class="rh-select">
            <option value="doc">文档</option>
            <option value="video">视频</option>
            <option value="package">安装包</option>
            <option value="mixed">混合</option>
          </select>
        </div>
      </div>
      <template #footer>
        <button class="rh-btn-secondary" @click="categoryModal = false">取消</button>
        <button class="rh-btn-primary" :disabled="busy" @click="submitCategory">保存</button>
      </template>
    </RhModal>

    <!-- 删除产品 -->
    <RhModal
      :model-value="!!removingProduct"
      title="删除产品"
      size="sm"
      @update:model-value="removingProduct = null"
    >
      <p class="text-sm text-ink-700">
        确定要删除产品
        <span class="font-medium text-ink-900">「{{ removingProduct?.name }}」</span> 吗？
      </p>
      <p class="mt-2 text-xs text-ink-500">其下的文档、视频与安装包将解除关联，操作不可恢复。</p>
      <template #footer>
        <button class="rh-btn-secondary" @click="removingProduct = null">取消</button>
        <button class="rh-btn-danger" :disabled="busy" @click="confirmRemoveProduct">确认删除</button>
      </template>
    </RhModal>

    <!-- 删除分类 -->
    <RhModal
      :model-value="!!removingCategory"
      title="删除分类"
      size="sm"
      @update:model-value="removingCategory = null"
    >
      <p class="text-sm text-ink-700">
        确定要删除分类
        <span class="font-medium text-ink-900">「{{ removingCategory?.name }}」</span> 吗？
      </p>
      <template #footer>
        <button class="rh-btn-secondary" @click="removingCategory = null">取消</button>
        <button class="rh-btn-danger" :disabled="busy" @click="confirmRemoveCategory">确认删除</button>
      </template>
    </RhModal>
  </div>
</template>
