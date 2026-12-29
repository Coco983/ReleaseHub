<script setup>
/**
 * 知识库文档阅读页
 * ---------------------------------------------------------------
 * 布局：左目录树（264） / 中正文（≤720 行宽） / 右本页大纲（216）
 *   三栏宽度由正文行宽反推：中文 16px / 1.78 行高，行宽 688px 约 42 字，
 *   超过 45 字眼睛回扫就开始丢行；两侧只放导航，越窄越不抢注意力。
 *
 * 异常分两级，这是本地知识库最关键的一条：
 *   局部（目录还在）→ 正文区内嵌警告块 + 重试，侧边导航不清空；
 *   致命（目录+正文都没了 / 文档不存在 / 无权限）→ 整页状态页 + 返回知识库首页。
 *
 * 文案不暴露技术细节：错误码、请求地址统一折叠在「排查信息」里。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { portalApi, documentApi } from '@/api';
import {
  loadDocTree,
  flattenTree,
  findDoc,
  countDocs,
  invalidateDocTree,
} from '@/lib/kb/docTree';
import { renderMarkdown } from '@/lib/kb/renderDoc';
import { classifyDocError } from '@/lib/kb/docError';
import { useKbTheme } from '@/composables/useKbTheme';
import { toastError, toastSuccess } from '@/composables/useToast';
import KbDocTree from '@/components/kb/KbDocTree.vue';
import PortalCollectionAside from '@/components/PortalCollectionAside.vue';
import KbToc from '@/components/kb/KbToc.vue';
import KbState from '@/components/kb/KbState.vue';
import KbIcon from '@/components/kb/KbIcon.vue';

const route = useRoute();
const router = useRouter();
const { theme, toggle, mount, unmount } = useKbTheme();

const docId = computed(() => Number(route.params.id) || 0);

const tree = ref([]);
const treeLoading = ref(true);
const treeError = ref(null);

const doc = ref(null);
const loading = ref(true);
const docError = ref(null);
const needLogin = ref(false);

const rendered = reactive({ html: '', headings: [], chars: 0 });
const versionDoc = ref(null);
const selectedVersion = ref('');
const versionSwitching = ref(false);

const drawerOpen = ref(false);
const lightbox = ref('');
const showTop = ref(false);
const progress = ref(0);

const articleEl = ref(null);

/* --------------------------- 调试开关 ---------------------------
 * 只在显式打开（localStorage.rh_kb_debug = 1）且带 ?__kb= 参数时生效，
 * 用来人工验收三种异常态与慢加载，正常访问永不触发。 */
const DEBUG = (() => {
  try {
    return localStorage.getItem('rh_kb_debug') === '1';
  } catch {
    return false;
  }
})();
const forcedState = computed(() => (DEBUG ? String(route.query.__kb || '') : ''));

/* ----------------------------- 数据加载 ----------------------------- */
async function ensureTree(force = false) {
  treeLoading.value = !tree.value.length;
  treeError.value = null;
  try {
    tree.value = await loadDocTree({ force });
  } catch (e) {
    treeError.value = classifyDocError(e, { context: 'tree' });
  } finally {
    treeLoading.value = false;
  }
}

function applyContent(md, title) {
  const out = renderMarkdown(md || '', { title: title || '' });
  rendered.html = out.html;
  rendered.headings = out.headings;
  rendered.chars = out.chars;
}

async function fetchDoc() {
  docError.value = null;
  needLogin.value = false;
  versionDoc.value = null;
  selectedVersion.value = '';
  try {
    const data = await portalApi.document(docId.value);
    doc.value = data;
    applyContent(data.content_md, data.title);

    if (!rendered.chars) {
      // 接口成功但没有可读正文：归到「解析失败」，不是「获取失败」
      docError.value = classifyDocError(
        { message: '正文为空，未提取到可读内容', code: 'EMPTY_CONTENT' },
        { emptyContent: true }
      );
    }
  } catch (e) {
    needLogin.value = e?.errorCode === 'LOGIN_REQUIRED';
    docError.value = classifyDocError(e);
  }
}

async function load({ keepTree = false } = {}) {
  loading.value = true;
  doc.value = null;
  docError.value = null;
  rendered.html = '';
  rendered.headings = [];
  rendered.chars = 0;

  if (!keepTree) {
    const treeTask = ensureTree();
    const docTask = fetchDoc();
    await Promise.allSettled([treeTask, docTask]);
  } else {
    await fetchDoc();
  }

  if (forcedState.value) {
    // 人工验收用：伪造异常态，不影响真实数据
    const map = {
      parse: () => {
        rendered.html = '';
        rendered.headings = [];
        rendered.chars = 0;
        return classifyDocError({ message: '模拟：正文提取失败' }, { emptyContent: true });
      },
      fetch: () => {
        // 服务整体不可达：正文与目录同时拿不到，应走整页状态页
        doc.value = null;
        tree.value = [];
        return classifyDocError({ status: 502, message: '模拟：上游服务无响应' });
      },
      notfound: () => {
        doc.value = null;
        return classifyDocError({ status: 404, code: '40420', message: '文档不存在或未发布' });
      },
      forbidden: () => {
        doc.value = null;
        return classifyDocError({ status: 403, errorCode: 'FORBIDDEN', message: '当前账号无权访问该资源' });
      },
    };
    if (map[forcedState.value]) docError.value = map[forcedState.value]();
    if (forcedState.value === 'slow') {
      await new Promise((r) => setTimeout(r, 4000));
    }
  }

  loading.value = false;
  await nextTick();
  if (!route.hash) window.scrollTo({ top: 0 });
}

/* ----------------------------- 派生数据 ----------------------------- */
const flatDocs = computed(() => flattenTree(tree.value));
const treeTotal = computed(() => countDocs(tree.value));

/** 文档所属合集；有合集时左侧优先展示合集目录，避免混入不在合集内的文档 */
const hasCollection = computed(() => (doc.value?.collection_context?.length || 0) > 0);
/** 允许用户临时切回完整知识库目录，切换文档后自动回到合集目录 */
const showFullKbTree = ref(false);

const inlineTitle = computed(
  () => doc.value?.title || findDoc(tree.value, docId.value)?.title || `文档 #${docId.value}`
);

/** 致命：整页状态页；否则正文区局部提示 */
const fatal = computed(() => {
  const err = docError.value;
  if (!err) return null;
  if (err.kind === 'notfound' || err.kind === 'forbidden') return err;
  // 正文没拿到，且目录也没拿到 → 本地服务整体不可用，整页提示
  if (!doc.value && (treeError.value || !tree.value.length)) return err;
  return null;
});

const inlineError = computed(() => (fatal.value ? null : docError.value));

const breadcrumb = computed(() => {
  const d = doc.value;
  const items = [{ label: '首页', to: { name: 'portal-home' } }];
  items.push({ label: '操作文档', to: { name: 'portal-docs' } });
  if (d?.product_name) {
    items.push({
      label: d.product_name,
      to: { name: 'portal-docs', query: { product_id: d.product_id } },
    });
  }
  if (d?.category_name) items.push({ label: d.category_name });
  items.push({ label: inlineTitle.value, current: true });
  return items;
});

const meta = computed(() => {
  const d = doc.value;
  if (!d) return [];
  return [
    d.updated_at ? { label: '更新时间', value: d.updated_at } : null,
    { label: '文档来源', value: [d.product_name, d.category_name].filter(Boolean).join(' / ') || '知识库' },
    { label: '文档名称', value: inlineTitle.value },
    d.current_version ? { label: '当前版本', value: `v${d.current_version}` } : null,
    { label: '访问地址', value: typeof location !== 'undefined' ? location.href : '', mono: true },
  ].filter(Boolean);
});

const errorMeta = computed(() => [
  { label: '文档名称', value: inlineTitle.value },
  { label: '访问地址', value: typeof location !== 'undefined' ? location.href : '', mono: true },
]);

const readingMinutes = computed(() => Math.max(1, Math.ceil(rendered.chars / 400)));

const pager = computed(() => {
  const list = flatDocs.value;
  const i = list.findIndex((d) => d.id === docId.value);
  if (i < 0) return { prev: null, next: null };
  return { prev: list[i - 1] || null, next: list[i + 1] || null };
});

const loginTo = computed(() => ({ name: 'login', query: { redirect: route.fullPath } }));

/* ----------------------------- 交互动作 ----------------------------- */
async function retryDoc() {
  loading.value = true;
  await fetchDoc();
  loading.value = false;
  await nextTick();
}

async function retryAll() {
  invalidateDocTree();
  await load();
}

async function switchVersion(value) {
  if (!value) {
    versionDoc.value = null;
    selectedVersion.value = '';
    applyContent(doc.value?.content_md, doc.value?.title);
    return;
  }
  versionSwitching.value = true;
  try {
    const data = await portalApi.documentVersion(docId.value, value);
    versionDoc.value = data;
    selectedVersion.value = String(value);
    applyContent(data.content_md, data.title || doc.value?.title);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (e) {
    const info = classifyDocError(e, { context: 'version' });
    toastError(`${info.title}：历史版本暂时读取不到，已保留当前版本`);
  } finally {
    versionSwitching.value = false;
  }
}

async function copyLink() {
  const url = new URL(location.href);
  url.hash = '';
  try {
    await navigator.clipboard.writeText(url.toString());
    toastSuccess('文档链接已复制');
  } catch {
    toastError('复制失败，请从地址栏复制');
  }
}

function print() {
  window.open(documentApi.printUrl(docId.value), '_blank');
}

function backToTop() {
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function copyCode(btn) {
  const text = btn.closest('.kb-code')?.querySelector('code')?.textContent || '';
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = '已复制';
    btn.classList.add('is-done');
    setTimeout(() => {
      btn.textContent = '复制';
      btn.classList.remove('is-done');
    }, 1600);
  } catch {
    toastError('复制失败，请手动选择代码');
  }
}

function onArticleClick(e) {
  const copyBtn = e.target.closest('[data-copy-code]');
  if (copyBtn) {
    e.preventDefault();
    copyCode(copyBtn);
    return;
  }

  const img = e.target.closest('img[data-zoom]');
  if (img) {
    lightbox.value = img.currentSrc || img.src;
    return;
  }

  const link = e.target.closest('a[href]');
  if (link) {
    const href = link.getAttribute('href') || '';
    // 站内链接走前端路由，避免整页刷新丢掉阅读位置
    if (href.startsWith('/') && !href.startsWith('/api/')) {
      e.preventDefault();
      router.push(href);
    }
  }
}

/* ----------------------------- 滚动相关 ----------------------------- */
let rafScroll = 0;
function onScroll() {
  if (rafScroll) return;
  rafScroll = requestAnimationFrame(() => {
    rafScroll = 0;
    const y = window.scrollY;
    showTop.value = y > 360;

    const el = articleEl.value;
    if (!el) {
      progress.value = 0;
      return;
    }
    // 用元素相对位置算，短文档（不足一屏）不显示进度条，避免「刚打开就 100%」
    const top = el.getBoundingClientRect().top + y;
    const height = el.offsetHeight;
    const denom = height - window.innerHeight + 200;
    progress.value = denom > 200 ? Math.min(100, Math.max(0, ((y - top + 100) / denom) * 100)) : 0;
  });
}

function onKey(e) {
  if (e.key !== 'Escape') return;
  if (lightbox.value) lightbox.value = '';
  else if (drawerOpen.value) drawerOpen.value = false;
}

/* ------------------------------- 生命周期 ------------------------------- */
watch(
  () => route.params.id,
  () => {
    drawerOpen.value = false;
    showFullKbTree.value = false;
    load({ keepTree: true });
  }
);

watch(drawerOpen, (v) => {
  document.body.style.overflow = v ? 'hidden' : '';
});

onMounted(() => {
  mount();
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('keydown', onKey);
  load();
  if (route.hash) {
    setTimeout(() => {
      const el = document.querySelector(route.hash);
      el?.scrollIntoView({ block: 'start' });
    }, 320);
  }
});

onBeforeUnmount(() => {
  unmount();
  window.removeEventListener('scroll', onScroll);
  window.removeEventListener('keydown', onKey);
  document.body.style.overflow = '';
});
</script>

<template>
  <div class="rh-kb kb-shell">
    <div class="kb-progress" :style="{ width: `${progress}%`, opacity: progress > 2 ? 1 : 0 }" />

    <!-- ① 致命失败：整页空状态，但保留返回知识库的出口 -->
    <KbState
      v-if="fatal"
      mode="page"
      :tone="fatal.kind === 'notfound' ? 'warn' : 'danger'"
      :icon="fatal.kind === 'notfound' ? 'search' : fatal.kind === 'forbidden' ? 'lock' : 'alert'"
      :title="fatal.title"
      :desc="fatal.desc"
      :hints="fatal.hints"
      :meta="errorMeta"
      :technical="fatal.technical"
      :retry-text="fatal.retryable ? '重新加载' : ''"
      @retry="retryAll"
    >
      <template #actions>
        <RouterLink :to="{ name: 'portal-docs' }" class="kb-btn">返回知识库首页</RouterLink>
        <RouterLink v-if="needLogin" :to="loginTo" class="kb-btn">登录后查看</RouterLink>
      </template>
    </KbState>

    <!-- ② 加载中：三栏骨架，避免整页空白等待 -->
    <div v-else-if="loading" class="kb-wrap kb-grid" aria-busy="true" aria-label="文档加载中">
      <aside class="kb-rail">
        <div class="kb-skel-tree" style="padding: 18px 8px">
          <div class="kb-skel" style="height: 12px; width: 46%" />
          <div v-for="i in 9" :key="i" class="kb-skel" :style="{ width: `${56 + ((i * 17) % 40)}%` }" />
        </div>
      </aside>
      <main class="kb-main">
        <div class="kb-article">
          <div class="kb-skel kb-skel-meta" style="width: 28%" />
          <div class="kb-skel kb-skel-title" />
          <div class="kb-skel kb-skel-meta" />
          <div class="kb-skel" style="height: 44px; margin-bottom: 24px" />
          <div v-for="i in 5" :key="i" class="kb-skel kb-skel-line" :style="{ width: i === 5 ? '64%' : '100%' }" />
          <div class="kb-skel kb-skel-block" />
          <div v-for="i in 3" :key="`b${i}`" class="kb-skel kb-skel-line" :style="{ width: i === 3 ? '72%' : '100%' }" />
        </div>
      </main>
      <aside class="kb-toc">
        <div class="kb-skel" style="height: 10px; width: 52%; margin-bottom: 14px" />
        <div v-for="i in 6" :key="i" class="kb-skel kb-skel-line" :style="{ width: `${60 + ((i * 11) % 34)}%`, height: '10px' }" />
      </aside>
    </div>

    <!-- ③ 正常 / 局部失败 -->
    <template v-else>
      <!-- 移动端：目录抽屉入口 -->
      <div class="kb-mobilebar">
        <button class="kb-btn" type="button" @click="drawerOpen = true">
          <KbIcon name="menu" :size="15" /> 目录
        </button>
        <span class="kb-mobilebar__title">{{ inlineTitle }}</span>
        <button
          class="kb-btn"
          type="button"
          :aria-label="theme === 'dark' ? '切换到浅色' : '切换到深色'"
          @click="toggle"
        >
          <KbIcon :name="theme === 'dark' ? 'sun' : 'moon'" :size="16" />
        </button>
      </div>

      <div class="kb-wrap kb-grid">
        <!-- 左：有合集时展示合集目录，否则展示完整知识库目录树 -->
        <aside class="kb-rail">
          <template v-if="hasCollection && !showFullKbTree">
            <PortalCollectionAside
              :contexts="doc.collection_context"
              current-type="document"
              :current-id="docId"
              embedded
            />
            <button class="kb-rail-switch" type="button" @click="showFullKbTree = true">
              查看完整知识库目录 →
            </button>
          </template>
          <template v-else>
            <KbDocTree
              :nodes="tree"
              :current-id="docId"
              :loading="treeLoading"
              :error="treeError"
              :total="treeTotal"
              @retry="ensureTree(true)"
            />
            <button v-if="hasCollection" class="kb-rail-switch" type="button" @click="showFullKbTree = false">
              ← 返回合集目录
            </button>
          </template>
        </aside>

        <!-- 中：正文 -->
        <main class="kb-main">
          <div class="kb-article">
            <!-- 面包屑 -->
            <nav class="kb-crumbs" aria-label="文档位置">
              <template v-for="(c, i) in breadcrumb" :key="i">
                <span v-if="i > 0" class="kb-crumb-sep" aria-hidden="true">/</span>
                <RouterLink v-if="c.to && !c.current" :to="c.to">{{ c.label }}</RouterLink>
                <span v-else :class="c.current ? 'kb-crumb-current' : ''">{{ c.label }}</span>
              </template>
            </nav>

            <!-- 文档头：标题 + 元信息。元信息压在标题下、只占一行，不抢视线 -->
            <header>
              <h1 class="kb-doc-title">{{ inlineTitle }}</h1>
              <div v-if="doc" class="kb-doc-meta">
                <span v-if="doc.updated_at" class="kb-meta-item">
                  更新于 <strong>{{ doc.updated_at }}</strong>
                </span>
                <span v-if="doc.product_name" class="kb-meta-dot" />
                <span v-if="doc.product_name" class="kb-meta-item">
                  来源 <strong>{{ doc.product_name }}{{ doc.category_name ? ` / ${doc.category_name}` : '' }}</strong>
                </span>
                <span v-if="doc.author_name" class="kb-meta-dot" />
                <span v-if="doc.author_name" class="kb-meta-item">{{ doc.author_name }}</span>
                <span class="kb-meta-dot" />
                <span class="kb-meta-item">v{{ doc.current_version || 1 }}</span>
                <span class="kb-meta-dot" />
                <span class="kb-meta-item">{{ doc.view_count || 0 }} 次浏览</span>
              </div>
              <p v-if="doc?.summary" class="kb-doc-summary">{{ doc.summary }}</p>
            </header>

            <!-- 工具条：阅读时长 + 链接/打印/主题，紧贴标题下方，滚动后不再占视线 -->
            <div class="kb-toolbar">
              <select
                v-if="doc?.versions?.length > 1"
                class="kb-select"
                :value="selectedVersion"
                :disabled="versionSwitching"
                aria-label="切换历史版本"
                @change="switchVersion($event.target.value)"
              >
                <option value="">当前版本 v{{ doc.current_version }}</option>
                <option v-for="v in doc.versions" :key="v.version" :value="v.version">
                  v{{ v.version }} · {{ v.change_note || '历史版本' }}
                </option>
              </select>

              <span v-if="doc && rendered.chars" class="kb-readtime">约 {{ readingMinutes }} 分钟读完</span>

              <div class="kb-spacer" />

              <button class="kb-btn" type="button" @click="copyLink">
                <KbIcon name="link" :size="14" /> 复制链接
              </button>
              <button class="kb-btn" type="button" @click="print">
                <KbIcon name="print" :size="14" /> 打印
              </button>
              <button
                class="kb-btn"
                type="button"
                :aria-label="theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'"
                :title="theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'"
                @click="toggle"
              >
                <KbIcon :name="theme === 'dark' ? 'sun' : 'moon'" :size="14" />
                {{ theme === 'dark' ? '浅色' : '深色' }}
              </button>
            </div>

            <!-- 历史版本提示：别让人以为读到的是最新版 -->
            <div v-if="selectedVersion" class="kb-callout kb-callout--warn" style="margin-top: 4px">
              <span class="kb-callout__icon" aria-hidden="true"><KbIcon name="alert" :size="16" /></span>
              <div class="kb-callout__body">
                <div class="kb-callout__title">正在查看历史版本 v{{ selectedVersion }}</div>
                <p style="margin: 0">
                  这不是最新内容。
                  <a href="#" @click.prevent="switchVersion('')">回到最新版本 v{{ doc?.current_version }}</a>
                </p>
              </div>
            </div>

            <!-- 局部失败：只替换正文，目录与大纲保留 -->
            <KbState
              v-if="inlineError"
              mode="inline"
              :tone="inlineError.kind === 'parse' ? 'warn' : 'danger'"
              :icon="inlineError.kind === 'parse' ? 'alert' : 'bolt'"
              :title="inlineError.title"
              :desc="inlineError.desc"
              :hints="inlineError.hints"
              :meta="errorMeta"
              :technical="inlineError.technical"
              :retry-text="inlineError.retryable ? '重试加载' : ''"
              @retry="retryDoc"
            >
              <template #actions>
                <RouterLink :to="{ name: 'portal-docs' }" class="kb-btn">返回知识库首页</RouterLink>
              </template>
            </KbState>

            <!-- 正文 -->
            <article
              v-else
              ref="articleEl"
              class="kb-prose"
              style="margin-top: 24px"
              @click="onArticleClick"
              v-html="rendered.html"
            />

            <!-- 相关文档 -->
            <section v-if="doc?.related?.length" style="margin-top: 40px">
              <h2 class="kb-doc-meta" style="font-weight: 600; color: var(--kb-ink); font-size: 14px; margin: 0 0 8px">
                相关文档
              </h2>
              <ul style="list-style: none; margin: 0; padding: 0">
                <li v-for="r in doc.related" :key="r.id" style="border-bottom: 1px solid var(--kb-hairline)">
                  <RouterLink
                    :to="{ name: 'portal-doc', params: { id: r.id } }"
                    class="kb-tree-doc"
                    style="display: flex; justify-content: space-between; gap: 12px; padding: 10px 8px"
                  >
                    <span style="min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                      {{ r.title }}
                    </span>
                    <span style="color: var(--kb-muted); font-size: 12px; flex: 0 0 auto">
                      {{ r.view_count }} 次浏览
                    </span>
                  </RouterLink>
                </li>
              </ul>
            </section>

            <!-- 上下篇：按目录顺序走，比回列表再找快一步 -->
            <nav v-if="pager.prev || pager.next" class="kb-pager" aria-label="上一篇与下一篇">
              <RouterLink
                v-if="pager.prev"
                :to="{ name: 'portal-doc', params: { id: pager.prev.id } }"
                class="is-prev"
              >
                <span class="kb-pager-label">← 上一篇</span>
                <span class="kb-pager-title">{{ pager.prev.title }}</span>
              </RouterLink>
              <span v-else />
              <RouterLink
                v-if="pager.next"
                :to="{ name: 'portal-doc', params: { id: pager.next.id } }"
                class="is-next"
              >
                <span class="kb-pager-label">下一篇</span>
                <span class="kb-pager-title">{{ pager.next.title }}</span>
              </RouterLink>
            </nav>
          </div>
        </main>

        <!-- 右：本页大纲 -->
        <KbToc :items="rendered.headings" :failed="Boolean(inlineError)" />
      </div>
    </template>

    <!-- 返回顶部 -->
    <Transition name="kb-fade">
      <button
        v-if="showTop"
        class="kb-top"
        type="button"
        aria-label="返回顶部"
        title="返回顶部"
        @click="backToTop"
      >
        <KbIcon name="arrow-up" :size="17" />
      </button>
    </Transition>

    <!-- 移动端目录抽屉 -->
    <Teleport to="body">
      <div v-if="drawerOpen" class="kb-drawer">
        <div class="kb-drawer__scrim" @click="drawerOpen = false" />
        <div class="kb-drawer__panel rh-kb" role="dialog" aria-label="知识库目录">
          <div class="kb-drawer__head">
            <strong style="font-size: 13px">知识库目录</strong>
            <span style="display: flex; align-items: center; gap: 8px">
              <span style="font-size: 11px; color: var(--kb-muted)">{{ treeTotal }} 篇</span>
              <button class="kb-btn" type="button" aria-label="关闭目录" @click="drawerOpen = false">
                <KbIcon name="close" :size="14" />
              </button>
            </span>
          </div>
          <div class="kb-drawer__body">
            <PortalCollectionAside
              v-if="hasCollection && !showFullKbTree"
              :contexts="doc.collection_context"
              current-type="document"
              :current-id="docId"
              embedded
              mobile-default-open
              @navigate="drawerOpen = false"
            />
            <KbDocTree
              v-else
              :nodes="tree"
              :current-id="docId"
              :loading="treeLoading"
              :error="treeError"
              :total="treeTotal"
              @navigate="drawerOpen = false"
              @retry="ensureTree(true)"
            />
            <button
              v-if="hasCollection"
              class="kb-rail-switch"
              type="button"
              @click="showFullKbTree = !showFullKbTree"
            >
              {{ showFullKbTree ? '← 返回合集目录' : '查看完整知识库目录 →' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 图片放大 -->
    <Teleport to="body">
      <div v-if="lightbox" class="kb-lightbox" @click="lightbox = ''">
        <img :src="lightbox" alt="文档配图（放大）" />
        <span class="kb-lightbox__hint">点击任意位置或按 Esc 关闭</span>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.kb-rail-switch {
  display: block;
  width: 100%;
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px solid var(--kb-hairline);
  border-radius: 6px;
  background: transparent;
  color: var(--kb-muted);
  font-size: 11px;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.kb-rail-switch:hover {
  background: var(--kb-surface);
  color: var(--kb-brand-ink);
}

.kb-fade-enter-active,
.kb-fade-leave-active {
  transition: opacity 0.16s ease;
}
.kb-fade-enter-from,
.kb-fade-leave-to {
  opacity: 0;
}
</style>
