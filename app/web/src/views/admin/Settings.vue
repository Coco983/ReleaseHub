<script setup>
/**
 * 系统设置：站点信息 / 下载策略 / 维护模式 + 平台渠道枚举参考
 */
import { ref, reactive, onMounted } from 'vue';
import { adminApi, packageApi } from '@/api';
import { toastSuccess, toastError } from '@/composables/useToast';
import RhModal from '@/components/RhModal.vue';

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

const settingModal = ref(false);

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
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="text-lg font-semibold text-ink-900">系统设置</h2>
        <p class="text-sm text-ink-500 mt-0.5">站点信息、下载策略与维护模式</p>
      </div>
      <button class="rh-btn-primary" :disabled="saving || loading" @click="save">
        {{ saving ? '保存中…' : '保存设置' }}
      </button>
    </div>

    <!-- 加载态 -->
    <div v-if="loading" class="rh-card p-5 space-y-3">
      <div class="h-4 w-32 rounded bg-ink-100 animate-pulse" />
      <div class="h-10 w-full rounded bg-ink-100 animate-pulse" />
      <div class="h-10 w-full rounded bg-ink-100 animate-pulse" />
      <div class="h-24 w-full rounded bg-ink-100 animate-pulse" />
    </div>

    <!-- 错误态 -->
    <div v-else-if="error" class="rh-card p-12 text-center">
      <p class="text-sm text-red-600">{{ error }}</p>
      <button class="rh-btn-secondary rh-btn-sm mt-4" @click="load">重新加载</button>
    </div>

    <template v-else>
      <div class="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <!-- 表单 -->
        <div class="xl:col-span-2 space-y-4">
          <div class="rh-card p-5">
            <h3 class="text-sm font-semibold text-ink-900 mb-4">站点信息</h3>
            <div class="space-y-4">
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
                <p class="mt-1 text-xs text-ink-400">公告会显示在用户门户顶部，建议简明扼要。</p>
              </div>
            </div>
          </div>

          <div class="rh-card p-5">
            <h3 class="text-sm font-semibold text-ink-900 mb-4">下载策略</h3>
            <div class="space-y-4">
              <div class="flex items-start justify-between gap-4 py-1">
                <div class="min-w-0">
                  <p class="text-sm text-ink-900">允许匿名下载</p>
                  <p class="text-xs text-ink-500 mt-0.5">关闭后，终端用户下载安装包需先登录账号</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  :aria-checked="form.allowAnonymousDownload"
                  class="relative w-11 h-6 rounded-full transition-colors shrink-0"
                  :class="form.allowAnonymousDownload ? 'bg-brand-600' : 'bg-ink-300'"
                  @click="form.allowAnonymousDownload = !form.allowAnonymousDownload"
                >
                  <span
                    class="absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform"
                    :class="form.allowAnonymousDownload ? 'translate-x-5' : 'translate-x-0'"
                  />
                </button>
              </div>

              <div class="border-t border-ink-100 pt-4">
                <label class="rh-label">默认下载有效期（秒）</label>
                <input
                  v-model.number="form.defaultDownloadExpire"
                  type="number"
                  min="1"
                  step="1"
                  class="rh-input"
                />
                <p class="mt-1 text-xs text-ink-400">
                  签名下载链接的默认存活时间，当前为 {{ form.defaultDownloadExpire }} 秒
                  （约 {{ Math.round((form.defaultDownloadExpire || 0) / 60) }} 分钟）。
                </p>
              </div>
            </div>
          </div>

          <div class="rh-card p-5">
            <h3 class="text-sm font-semibold text-ink-900 mb-4">维护模式</h3>
            <div class="flex items-start justify-between gap-4">
              <div class="min-w-0">
                <p class="text-sm text-ink-900">启用维护模式</p>
                <p class="text-xs text-ink-500 mt-0.5">维护期间门户仅提示维护信息，后台功能不受影响</p>
              </div>
              <button
                type="button"
                role="switch"
                :aria-checked="form.maintenance"
                class="relative w-11 h-6 rounded-full transition-colors shrink-0"
                :class="form.maintenance ? 'bg-amber-500' : 'bg-ink-300'"
                @click="form.maintenance = !form.maintenance"
              >
                <span
                  class="absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform"
                  :class="form.maintenance ? 'translate-x-5' : 'translate-x-0'"
                />
              </button>
            </div>
            <div
              v-if="form.maintenance"
              class="mt-4 rounded-lg border border-amber-200 bg-amber-50/70 px-4 py-3 text-sm text-amber-800"
            >
              维护模式已开启，门户用户将看到维护公告。
            </div>
          </div>
        </div>

        <!-- 枚举参考 -->
        <aside class="space-y-4">
          <div class="rh-card p-5">
            <h3 class="text-sm font-semibold text-ink-900 mb-1">平台 / 渠道 / 状态枚举</h3>
            <p class="text-xs text-ink-500 mb-4">来自服务端 <code class="font-mono">GET /packages/meta</code>，前后端口径一致</p>

            <div class="space-y-4">
              <div>
                <p class="text-xs font-medium text-ink-500 mb-2">平台 platform</p>
                <div class="flex flex-wrap gap-1.5">
                  <span
                    v-for="p in meta.platforms"
                    :key="p.key"
                    class="inline-flex items-center gap-1.5 rounded-md bg-ink-100 px-2 py-1 text-xs text-ink-700"
                  >
                    <code class="font-mono text-ink-500">{{ p.key }}</code>
                    {{ p.label }}
                  </span>
                </div>
              </div>

              <div class="border-t border-ink-100 pt-4">
                <p class="text-xs font-medium text-ink-500 mb-2">渠道 channel</p>
                <div class="flex flex-wrap gap-1.5">
                  <span
                    v-for="c in meta.channels"
                    :key="c.key"
                    class="inline-flex items-center gap-1.5 rounded-md bg-ink-100 px-2 py-1 text-xs text-ink-700"
                  >
                    <code class="font-mono text-ink-500">{{ c.key }}</code>
                    {{ c.label }}
                  </span>
                </div>
              </div>

              <div class="border-t border-ink-100 pt-4">
                <p class="text-xs font-medium text-ink-500 mb-2">状态 status</p>
                <div class="flex flex-wrap gap-1.5">
                  <span
                    v-for="s in meta.statuses"
                    :key="s.key"
                    class="inline-flex items-center gap-1.5 rounded-md bg-ink-100 px-2 py-1 text-xs text-ink-700"
                  >
                    <code class="font-mono text-ink-500">{{ s.key }}</code>
                    {{ s.label }}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div class="rh-card p-5">
            <h3 class="text-sm font-semibold text-ink-900 mb-3">状态机流转规则</h3>
            <ul class="space-y-2">
              <li
                v-for="(targets, from) in meta.flow"
                :key="from"
                class="flex items-center gap-2 text-xs"
              >
                <code class="font-mono text-ink-600 bg-ink-100 rounded px-1.5 py-0.5">{{ from }}</code>
                <span class="text-ink-400">→</span>
                <span v-if="targets.length" class="flex flex-wrap gap-1">
                  <code
                    v-for="t in targets"
                    :key="t"
                    class="font-mono text-ink-600 bg-ink-100 rounded px-1.5 py-0.5"
                  >
                    {{ t }}
                  </code>
                </span>
                <span v-else class="text-ink-400">终态</span>
              </li>
            </ul>
            <p class="mt-3 text-[11px] text-ink-400">
              草稿直接跳到正式版需要二次确认，非法流转会被服务端拒绝。
            </p>
          </div>
        </aside>
      </div>
    </template>
  </div>
</template>
