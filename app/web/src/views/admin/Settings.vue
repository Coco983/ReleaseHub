<script setup>
/**
 * 系统设置：站点信息 / 下载策略 / 维护模式 + 平台渠道枚举参考
 */
import { ref, reactive, onMounted } from 'vue';
import { adminApi, packageApi } from '@/api';
import { toastSuccess, toastError } from '@/composables/useToast';
import KbIcon from '@/components/kb/KbIcon.vue';

const loading = ref(true);
const error = ref('');
const saving = ref(false);
const loaded = ref(false);

const form = reactive({
  siteName: '',
  siteNotice: '',
  allowAnonymousDownload: true,
  defaultDownloadExpire: 900,
  maintenance: false,
});

const meta = ref({ platforms: [], channels: [], statuses: [], flow: {} });

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const [s, m] = await Promise.all([adminApi.settings(), packageApi.meta()]);
    form.siteName = s?.siteName || '';
    form.siteNotice = s?.siteNotice || '';
    form.allowAnonymousDownload = String(s?.allowAnonymousDownload ?? 'true') === 'true';
    form.defaultDownloadExpire = Number(s?.defaultDownloadExpire) || 900;
    form.maintenance = s?.maintenance === 'on';
    meta.value = {
      platforms: m?.platforms || [],
      channels: m?.channels || [],
      statuses: m?.statuses || [],
      flow: m?.flow || {},
    };
    loaded.value = true;
  } catch (e) {
    error.value = e?.message || '加载系统设置失败';
    toastError(error.value);
  } finally {
    loading.value = false;
  }
}

async function save() {
  if (!form.siteName.trim()) {
    toastError('站点名称不能为空');
    return;
  }
  const expire = Number(form.defaultDownloadExpire);
  if (!Number.isFinite(expire) || expire <= 0) {
    toastError('默认下载有效期必须是正整数秒数');
    return;
  }
  saving.value = true;
  try {
    await adminApi.saveSettings({
      siteName: form.siteName.trim(),
      siteNotice: form.siteNotice,
      allowAnonymousDownload: form.allowAnonymousDownload ? 'true' : 'false',
      defaultDownloadExpire: String(Math.floor(expire)),
      maintenance: form.maintenance ? 'on' : 'off',
    });
    toastSuccess('系统设置已保存');
  } catch (e) {
    toastError(e?.message || '保存失败');
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="space-y-4">
    <!-- 页头 -->
    <div class="rh-page-head">
      <div>
        <h2 class="rh-page-title">系统设置</h2>
        <p class="rh-page-sub">站点信息、下载策略与维护模式 · 修改后需点击保存生效</p>
      </div>
      <div class="rh-page-actions">
        <button class="rh-btn-secondary" :disabled="loading" @click="load">
          <KbIcon name="refresh" :size="14" />重新读取
        </button>
        <button class="rh-btn-primary" :disabled="saving || loading" @click="save">
          <KbIcon name="check" :size="15" />{{ saving ? '保存中…' : '保存设置' }}
        </button>
      </div>
    </div>

    <!-- 加载态 -->
    <div v-if="loading" class="rh-card-flat p-5 space-y-3">
      <div class="h-4 w-32 rounded bg-paper-200 animate-pulse" />
      <div class="h-10 w-full rounded bg-paper-200 animate-pulse" />
      <div class="h-10 w-full rounded bg-paper-200 animate-pulse" />
      <div class="h-24 w-full rounded bg-paper-200 animate-pulse" />
    </div>

    <!-- 错误态 -->
    <div v-else-if="error" class="rh-card-flat rh-empty">
      <div class="rh-empty-mark"><KbIcon name="alert" :size="20" /></div>
      <p class="rh-empty-title">设置加载失败</p>
      <p class="rh-empty-desc">{{ error }}</p>
      <button class="rh-btn-secondary rh-btn-sm mt-4" @click="load">重新加载</button>
    </div>

    <template v-else>
      <div class="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <!-- 表单 -->
        <div class="xl:col-span-2 space-y-4">
          <section class="rh-card-flat">
            <header class="px-5 py-3 border-b border-ink-200/70 flex items-center gap-2">
              <span class="text-ink-400"><KbIcon name="tag" :size="14" /></span>
              <h3 class="text-[13px] font-semibold text-ink-900">站点信息</h3>
            </header>
            <div class="p-5 space-y-4">
              <div>
                <label class="rh-label">站点名称</label>
                <input v-model="form.siteName" type="text" class="rh-input" placeholder="资源发布台 Release Hub" />
              </div>
              <div>
                <label class="rh-label">站点公告</label>
                <textarea
                  v-model="form.siteNotice"
                  rows="4"
                  class="rh-input font-sans text-[13px] leading-relaxed min-h-[100px]"
                  placeholder="展示在门户首页的公告内容"
                />
                <p class="mt-1.5 text-xs text-ink-400">公告会显示在用户门户顶部，建议简明扼要。</p>
              </div>
            </div>
          </section>

          <section class="rh-card-flat">
            <header class="px-5 py-3 border-b border-ink-200/70 flex items-center gap-2">
              <span class="text-ink-400"><KbIcon name="download" :size="14" /></span>
              <h3 class="text-[13px] font-semibold text-ink-900">下载策略</h3>
            </header>
            <div class="p-5 space-y-4">
              <div class="flex items-start justify-between gap-4">
                <div class="min-w-0">
                  <p class="text-[13px] font-medium text-ink-900">允许匿名下载</p>
                  <p class="text-xs text-ink-500 mt-0.5">关闭后，终端用户下载安装包需先登录账号</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  :aria-checked="form.allowAnonymousDownload"
                  class="relative w-9 h-5 rounded-full transition-colors shrink-0 mt-0.5"
                  :class="form.allowAnonymousDownload ? 'bg-brand-600' : 'bg-ink-300'"
                  @click="form.allowAnonymousDownload = !form.allowAnonymousDownload"
                >
                  <span
                    class="absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform"
                    :class="form.allowAnonymousDownload ? 'translate-x-4' : 'translate-x-0'"
                  />
                </button>
              </div>

              <div class="border-t border-ink-200/70 pt-4">
                <label class="rh-label">默认下载有效期（秒）</label>
                <input
                  v-model.number="form.defaultDownloadExpire"
                  type="number"
                  min="1"
                  step="1"
                  class="rh-input !w-48 tabular-nums"
                />
                <p class="mt-1.5 text-xs text-ink-400">
                  签名下载链接的默认存活时间，当前为 <b class="text-ink-700 tabular-nums">{{ form.defaultDownloadExpire }}</b> 秒
                  （约 {{ Math.round((form.defaultDownloadExpire || 0) / 60) }} 分钟）。
                </p>
              </div>
            </div>
          </section>

          <section class="rh-card-flat">
            <header class="px-5 py-3 border-b border-ink-200/70 flex items-center gap-2">
              <span class="text-ink-400"><KbIcon name="bolt" :size="14" /></span>
              <h3 class="text-[13px] font-semibold text-ink-900">维护模式</h3>
            </header>
            <div class="p-5">
              <div class="flex items-start justify-between gap-4">
                <div class="min-w-0">
                  <p class="text-[13px] font-medium text-ink-900">启用维护模式</p>
                  <p class="text-xs text-ink-500 mt-0.5">维护期间门户仅提示维护信息，后台功能不受影响</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  :aria-checked="form.maintenance"
                  class="relative w-9 h-5 rounded-full transition-colors shrink-0 mt-0.5"
                  :class="form.maintenance ? 'bg-clay-600' : 'bg-ink-300'"
                  @click="form.maintenance = !form.maintenance"
                >
                  <span
                    class="absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform"
                    :class="form.maintenance ? 'translate-x-4' : 'translate-x-0'"
                  />
                </button>
              </div>
              <div
                v-if="form.maintenance"
                class="mt-4 rounded-md border border-clay-200 bg-clay-50/70 px-3.5 py-2.5 text-xs text-clay-700 flex items-start gap-2"
              >
                <KbIcon name="alert" :size="14" class="mt-px" />
                <span>维护模式已开启，门户用户将看到维护公告。</span>
              </div>
            </div>
          </section>
        </div>

        <!-- 枚举参考 -->
        <aside class="space-y-4">
          <section class="rh-card-flat">
            <header class="px-4 py-3 border-b border-ink-200/70">
              <h3 class="text-[13px] font-semibold text-ink-900">枚举参考</h3>
              <p class="text-xs text-ink-400 mt-1">
                来自 <code class="font-mono">GET /packages/meta</code>，前后端口径一致
              </p>
            </header>
            <div class="p-4 space-y-4">
              <div>
                <p class="rh-eyebrow mb-2">平台 platform</p>
                <div class="flex flex-wrap gap-1.5">
                  <span
                    v-for="p in meta.platforms"
                    :key="p.key"
                    class="inline-flex items-center gap-1.5 rounded border border-ink-200 bg-paper-50 px-2 py-1 text-xs text-ink-700"
                  >
                    <code class="font-mono text-ink-400">{{ p.key }}</code>
                    {{ p.label }}
                  </span>
                </div>
              </div>

              <div class="border-t border-ink-200/70 pt-3.5">
                <p class="rh-eyebrow mb-2">渠道 channel</p>
                <div class="flex flex-wrap gap-1.5">
                  <span
                    v-for="c in meta.channels"
                    :key="c.key"
                    class="inline-flex items-center gap-1.5 rounded border border-ink-200 bg-paper-50 px-2 py-1 text-xs text-ink-700"
                  >
                    <code class="font-mono text-ink-400">{{ c.key }}</code>
                    {{ c.label }}
                  </span>
                </div>
              </div>

              <div class="border-t border-ink-200/70 pt-3.5">
                <p class="rh-eyebrow mb-2">状态 status</p>
                <div class="flex flex-wrap gap-1.5">
                  <span
                    v-for="s in meta.statuses"
                    :key="s.key"
                    class="inline-flex items-center gap-1.5 rounded border border-ink-200 bg-paper-50 px-2 py-1 text-xs text-ink-700"
                  >
                    <code class="font-mono text-ink-400">{{ s.key }}</code>
                    {{ s.label }}
                  </span>
                </div>
              </div>
            </div>
          </section>

          <section class="rh-card-flat">
            <header class="px-4 py-3 border-b border-ink-200/70">
              <h3 class="text-[13px] font-semibold text-ink-900">状态机流转</h3>
            </header>
            <div class="p-4">
              <ul class="space-y-2.5">
                <li
                  v-for="(targets, from) in meta.flow"
                  :key="from"
                  class="flex items-start gap-1.5 text-xs"
                >
                  <code class="font-mono text-ink-700 bg-paper-200 rounded px-1.5 py-0.5 shrink-0">{{ from }}</code>
                  <span class="text-ink-300 mt-1 shrink-0"><KbIcon name="chevron" :size="11" /></span>
                  <span v-if="targets.length" class="flex flex-wrap gap-1">
                    <code
                      v-for="t in targets"
                      :key="t"
                      class="font-mono text-ink-700 bg-paper-200 rounded px-1.5 py-0.5"
                    >
                      {{ t }}
                    </code>
                  </span>
                  <span v-else class="text-ink-400 mt-0.5">终态</span>
                </li>
              </ul>
              <p class="mt-3 text-[11px] leading-relaxed text-ink-400">
                草稿直接跳到正式版需要二次确认，非法流转会被服务端拒绝。
              </p>
            </div>
          </section>
        </aside>
      </div>
    </template>
  </div>
</template>
