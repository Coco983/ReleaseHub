<script setup>
/**
 * 门户文档详情：Markdown 渲染 + 版本切换 + 打印 + 相关文档
 * 匿名可读；受限内容只做局部提示，不把整站变成登录墙。
 */
import { ref, computed, watch, onMounted } from 'vue';
import { useRoute } from 'vue-router';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { portalApi, documentApi } from '@/api';
import PortalAccessGate from '@/components/PortalAccessGate.vue';
import PortalCollectionAside from '@/components/PortalCollectionAside.vue';
import { toastError } from '@/composables/useToast';

marked.setOptions({ breaks: true, gfm: true });

const PURIFY_CONFIG = {
  ALLOWED_TAGS: [
    'h1','h2','h3','h4','h5','h6','p','br','hr','strong','em','del','code','pre','blockquote',
    'ul','ol','li','a','img','table','thead','tbody','tr','th','td','span','div','sup','sub','input',
  ],
  ALLOWED_ATTR: ['href','title','src','alt','width','height','align','colspan','rowspan','class','type','checked','disabled'],
  ALLOW_DATA_ATTR: false,
  FORBID_TAGS: ['script','style','iframe','object','embed','form','link','meta'],
  FORBID_ATTR: ['style','onerror','onload','onclick','formaction','xlink:href'],
};

const route = useRoute();
const doc = ref(null);
const loading = ref(true);
const error = ref('');
const access = ref(null);
const selectedVersion = ref(null);

/**
 * 是否存在所属合集 → 决定是否启用「左目录 + 右正文」两栏布局。
 *
 * ⚠️ 必须动态切换列数，不能写死 `lg:grid-cols-[280px_minmax(0,1fr)]`：
 *   侧栏组件在无合集时不渲染任何 DOM，正文容器就成了 grid 的第一个子元素，
 *   会被自动放进 280px 的第一列 —— 正文被压成 214px（原来 848px）。
 */
const hasCollection = computed(() => (doc.value?.collection_context?.length || 0) > 0);
const versionContent = ref(null);

const html = computed(() => {
  const src = versionContent.value?.content_md ?? doc.value?.content_md ?? '';
  return DOMPurify.sanitize(marked.parse(src || ''), PURIFY_CONFIG);
});

async function load() {
  loading.value = true;
  error.value = '';
  access.value = null;
  doc.value = null;
  try {
    doc.value = await portalApi.document(route.params.id);
    selectedVersion.value = null;
    versionContent.value = null;
  } catch (e) {
    const kind = e.errorCode || e.code;
    if (kind === 'LOGIN_REQUIRED' || kind === 'FORBIDDEN') {
      access.value = { code: kind, message: e.message };
    } else {
      error.value = e.message || '文档加载失败';
    }
  } finally {
    loading.value = false;
  }
}

/** 切换历史版本：走门户公开端点，匿名同样可用（旧实现调后台接口会 401） */
async function switchVersion(v) {
  if (v === null || v === '') {
    selectedVersion.value = null;
    versionContent.value = null;
    return;
  }
  try {
    const data = await portalApi.documentVersion(route.params.id, v);
    versionContent.value = data;
    selectedVersion.value = Number(v);
  } catch (e) {
    toastError(e.message || '历史版本读取失败');
  }
}

function print() {
  window.open(documentApi.printUrl(route.params.id), '_blank');
}

watch(() => route.params.id, load);
onMounted(load);
</script>

<template>
  <PortalAccessGate
    v-if="access"
    :code="access.code"
    :message="access.message"
    :back-to="{ name: 'portal-docs' }"
    back-label="返回文档列表"
  />

  <div v-else class="max-w-6xl mx-auto px-4 lg:px-6 py-8">
    <div v-if="loading" class="animate-pulse space-y-4">
      <div class="h-8 w-2/3 bg-ink-100 rounded" />
      <div class="h-4 w-1/3 bg-ink-100 rounded" />
      <div class="h-40 bg-ink-100 rounded" />
    </div>

    <div v-else-if="error" class="rh-card p-12 text-center">
      <div class="text-3xl mb-3">⚠</div>
      <p class="text-ink-500 mb-4">{{ error }}</p>
      <RouterLink :to="{ name: 'portal-docs' }" class="rh-btn-secondary">返回文档列表</RouterLink>
    </div>

    <template v-else-if="doc">
      <!-- 面包屑 -->
      <nav class="flex items-center gap-1.5 text-sm text-ink-500 mb-4 flex-wrap">
        <RouterLink :to="{ name: 'portal-home' }" class="hover:text-brand-600">首页</RouterLink>
        <span class="text-ink-300">/</span>
        <RouterLink
          :to="{ name: 'portal-docs', query: { product_id: doc.product_id } }"
          class="hover:text-brand-600"
        >
          {{ doc.product_name }}
        </RouterLink>
        <span v-if="doc.category_name" class="text-ink-300">/</span>
        <span v-if="doc.category_name" class="text-ink-500">{{ doc.category_name }}</span>
      </nav>

      <!-- 两栏：左侧合集目录（若该文档属于某个合集）+ 右侧正文 -->
      <div
        class="lg:grid lg:items-start"
        :class="hasCollection ? 'lg:grid-cols-[280px_minmax(0,1fr)] lg:gap-8' : 'lg:grid-cols-1 lg:gap-0'"
      >
        <PortalCollectionAside
          :contexts="doc.collection_context"
          current-type="document"
          :current-id="doc.id"
        />

        <div class="min-w-0">
      <!-- 标题 -->
      <header class="mb-6">
        <div class="flex items-start justify-between gap-4 flex-wrap">
          <div class="min-w-0">
            <h1 class="text-2xl lg:text-3xl font-bold text-ink-900 leading-tight">{{ doc.title }}</h1>
            <p class="text-sm text-ink-500 mt-2">
              {{ doc.author_name || '发布方' }} · 更新于 {{ doc.updated_at }} · {{ doc.view_count }} 次浏览
            </p>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <select
              v-if="doc.versions?.length > 1"
              class="rh-input !w-auto !py-1.5 !text-sm"
              :value="selectedVersion ?? ''"
              @change="switchVersion($event.target.value)"
            >
              <option value="">最新版本 v{{ doc.current_version }}</option>
              <option v-for="v in doc.versions" :key="v.version" :value="v.version">
                v{{ v.version }} · {{ v.change_note || '历史版本' }}
              </option>
            </select>
            <button class="rh-btn-secondary rh-btn-sm" @click="print">🖨 打印</button>
          </div>
        </div>
        <p v-if="doc.summary" class="mt-4 text-[15px] text-ink-600 leading-relaxed bg-brand-50/50 border-l-4 border-brand-300 rounded-r-lg py-2.5 pl-4 pr-3">
          {{ doc.summary }}
        </p>
      </header>

      <!-- 正文 -->
      <article class="rh-card p-6 lg:p-8">
        <div class="rh-prose" v-html="html" />
      </article>

      <!-- 相关文档 -->
      <section v-if="doc.related?.length" class="mt-8">
        <h2 class="text-base font-semibold text-ink-900 mb-3">相关文档</h2>
        <div class="rh-card divide-y divide-ink-100">
          <RouterLink
            v-for="r in doc.related"
            :key="r.id"
            :to="{ name: 'portal-doc', params: { id: r.id } }"
            class="flex items-center justify-between gap-3 px-4 py-3 hover:bg-ink-50/70 transition-colors group"
          >
            <span class="text-sm text-ink-700 group-hover:text-brand-700 truncate">{{ r.title }}</span>
            <span class="text-xs text-ink-400 shrink-0">{{ r.view_count }} 次浏览</span>
          </RouterLink>
        </div>
      </section>
        </div>
      </div>
    </template>
  </div>
</template>
