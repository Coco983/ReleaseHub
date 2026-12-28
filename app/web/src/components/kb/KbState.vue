<script setup>
/**
 * 知识库统一状态块（错误 / 空态 / 无权限）
 * ---------------------------------------------------------------
 * 两种形态共用一套内容模型：
 *   · mode="page"   → 全屏居中卡片，用于「整页没救了」（服务不可达、文档不存在、无权限）
 *   · mode="inline" → 正文区内的警告块，用于「只有这一篇取不到、目录还在」
 *
 * 硬约束：技术细节默认折叠。用户先看到的是「发生了什么 + 我该怎么办」，
 * 需要贴给运维排查时才展开错误码与请求地址。
 */
import { computed } from 'vue';
import { toastSuccess } from '@/composables/useToast';
import KbIcon from '@/components/kb/KbIcon.vue';

const props = defineProps({
  mode: { type: String, default: 'page' },
  tone: { type: String, default: 'danger' }, // danger | warn | neutral
  /** KbIcon 名称：alert / search / lock / bolt */
  icon: { type: String, default: 'alert' },
  iconSize: { type: [Number, String], default: 20 },
  title: { type: String, required: true },
  desc: { type: String, default: '' },
  hints: { type: Array, default: () => [] },
  /** [{ label, value, mono }] */
  meta: { type: Array, default: () => [] },
  technical: { type: String, default: '' },
  retryText: { type: String, default: '' },
  secondaryText: { type: String, default: '' },
});

const emit = defineEmits(['retry', 'secondary']);

const iconClass = computed(() => ({
  'kb-state-icon': props.mode === 'page',
  'is-danger': props.tone === 'danger',
  'is-warn': props.tone === 'warn',
}));

async function copyTech() {
  try {
    await navigator.clipboard.writeText(props.technical || '');
    toastSuccess('排查信息已复制，可直接贴给运维');
  } catch {
    toastSuccess('复制失败，请手动选择文本复制');
  }
}
</script>

<template>
  <!-- 全屏异常 -->
  <div v-if="mode === 'page'" class="kb-state-page">
    <div class="kb-state-card">
      <div :class="iconClass" aria-hidden="true">
        <KbIcon :name="icon" :size="iconSize" :stroke="1.8" />
      </div>
      <h1 class="kb-state-title">{{ title }}</h1>
      <p v-if="desc" class="kb-state-desc">{{ desc }}</p>

      <dl v-if="meta.length" class="kb-state-meta">
        <div v-for="m in meta" :key="m.label" class="kb-state-meta-row">
          <dt>{{ m.label }}</dt>
          <dd :title="m.value">
            <code v-if="m.mono">{{ m.value }}</code>
            <template v-else>{{ m.value }}</template>
          </dd>
        </div>
      </dl>

      <ul v-if="hints.length" class="kb-state-hints">
        <li v-for="(h, i) in hints" :key="i">{{ h }}</li>
      </ul>

      <div class="kb-state-actions">
        <button v-if="retryText" class="kb-btn is-primary" type="button" @click="emit('retry')">
          {{ retryText }}
        </button>
        <slot name="actions" />
        <button v-if="secondaryText" class="kb-btn" type="button" @click="emit('secondary')">
          {{ secondaryText }}
        </button>
      </div>

      <details v-if="technical" class="kb-tech">
        <summary>排查信息（技术细节）</summary>
        <pre>{{ technical }}</pre>
        <button class="kb-btn" type="button" style="margin-top: 8px; height: 26px" @click="copyTech">
          复制排查信息
        </button>
      </details>
    </div>
  </div>

  <!-- 局部警告：撑满正文宽度，不接管整页 -->
  <div v-else class="kb-inline-alert" :class="{ 'is-danger': tone === 'danger' }" role="alert">
    <div
      class="kb-state-icon kb-inline-alert__icon"
      :class="{ 'is-danger': tone === 'danger', 'is-warn': tone === 'warn' }"
      aria-hidden="true"
    >
      <KbIcon :name="icon" :size="16" :stroke="1.8" />
    </div>
    <div class="kb-inline-alert__body">
      <p class="kb-inline-alert__title">{{ title }}</p>
      <p class="kb-inline-alert__desc">{{ desc }}</p>

      <dl v-if="meta.length" class="kb-state-meta">
        <div v-for="m in meta" :key="m.label" class="kb-state-meta-row">
          <dt>{{ m.label }}</dt>
          <dd :title="m.value">
            <code v-if="m.mono">{{ m.value }}</code>
            <template v-else>{{ m.value }}</template>
          </dd>
        </div>
      </dl>

      <ul v-if="hints.length" class="kb-state-hints">
        <li v-for="(h, i) in hints" :key="i">{{ h }}</li>
      </ul>

      <div class="kb-state-actions">
        <button v-if="retryText" class="kb-btn is-primary" type="button" @click="emit('retry')">
          {{ retryText }}
        </button>
        <slot name="actions" />
      </div>

      <details v-if="technical" class="kb-tech">
        <summary>排查信息（技术细节）</summary>
        <pre>{{ technical }}</pre>
        <button class="kb-btn" type="button" style="margin-top: 8px; height: 26px" @click="copyTech">
          复制排查信息
        </button>
      </details>
    </div>
  </div>
</template>
