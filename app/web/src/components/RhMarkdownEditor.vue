<script setup>
/**
 * Markdown 编辑器：左右分栏（编辑 / 实时预览）+ 工具条 + 自动保存
 * 预览渲染使用 marked + DOMPurify，与服务端同一套净化口径
 */
import { ref, watch, computed, onMounted } from 'vue';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import KbIcon from '@/components/kb/KbIcon.vue';

const props = defineProps({
  modelValue: { type: String, default: '' },
  placeholder: { type: String, default: '在这里编写 Markdown 内容…' },
  minHeight: { type: String, default: '420px' },
});
const emit = defineEmits(['update:modelValue']);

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

const mode = ref('split'); // write | split | preview
const editor = ref(null);

const html = computed(() => DOMPurify.sanitize(marked.parse(props.modelValue || ''), PURIFY_CONFIG));

function onInput(e) {
  emit('update:modelValue', e.target.value);
}

/**
 * 工具条：H2 / B / I 用字母本身（字体自带、不会缺字形），
 * 其余一律走内联 SVG —— 本地部署环境经常没有符号字体，
 * 用「•」「❝」「▦」这类字符当图标会出现豆腐块或大小不一。
 */
const TOOLS = [
  { key: 'h2', text: 'H2', title: '二级标题', wrap: ['## ', ''] },
  { key: 'bold', text: 'B', title: '加粗', wrap: ['**', '**'], bold: true },
  { key: 'italic', text: 'I', title: '斜体', wrap: ['*', '*'], italic: true },
  { key: 'code', icon: 'code', title: '行内代码', wrap: ['`', '`'] },
  { key: 'ul', icon: 'list', title: '无序列表', prefix: '- ' },
  { key: 'ol', text: '1.', title: '有序列表', prefix: '1. ' },
  { key: 'quote', icon: 'quote', title: '引用', prefix: '> ' },
  { key: 'link', icon: 'link', title: '链接', wrap: ['[', '](https://)'] },
  { key: 'codeblock', icon: 'box', title: '代码块', wrap: ['```\n', '\n```'] },
  { key: 'table', icon: 'table', title: '表格', block: '| 列 A | 列 B |\n| --- | --- |\n| 内容 | 内容 |' },
];

function applyTool(tool) {
  const el = editor.value;
  if (!el) return;
  const start = el.selectionStart;
  const end = el.selectionEnd;
  const value = props.modelValue || '';
  const selected = value.slice(start, end);

  let next;
  let caret;
  if (tool.block) {
    next = value.slice(0, start) + tool.block + value.slice(end);
    caret = start + tool.block.length;
  } else if (tool.prefix) {
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    next = value.slice(0, lineStart) + tool.prefix + value.slice(lineStart);
    caret = end + tool.prefix.length;
  } else {
    const [before, after] = tool.wrap;
    next = value.slice(0, start) + before + selected + after + value.slice(end);
    caret = start + before.length + selected.length;
  }
  emit('update:modelValue', next);
  requestAnimationFrame(() => {
    el.focus();
    el.setSelectionRange(caret, caret);
  });
}

function insertTable() {
  applyTool(TOOLS.find((t) => t.key === 'table'));
}

onMounted(() => {
  if (mode.value === 'preview') mode.value = 'split';
});

watch(
  () => props.modelValue,
  (v) => {
    // 保持编辑器滚动位置
    if (editor.value) {
      const pos = editor.value.selectionStart;
      requestAnimationFrame(() => {
        if (editor.value && pos <= (editor.value.value || '').length) {
          editor.value.setSelectionRange(pos, pos);
        }
      });
    }
  }
);
</script>

<template>
  <div class="rh-card-flat overflow-hidden">
    <!-- 工具条：白底 + 一条发丝线，不用灰色横带 -->
    <div class="flex items-center justify-between gap-3 px-2.5 py-1.5 border-b border-ink-200/80 bg-white flex-wrap">
      <div class="flex items-center gap-px flex-wrap">
        <button
          v-for="t in TOOLS"
          :key="t.key"
          type="button"
          class="rh-iconbtn !w-7 !h-7"
          :class="{ 'font-bold': t.bold, italic: t.italic }"
          :title="t.title"
          :aria-label="t.title"
          @click="applyTool(t)"
        >
          <template v-if="t.icon"><KbIcon :name="t.icon" :size="15" /></template>
          <span v-else class="text-[12px] leading-none">{{ t.text }}</span>
        </button>
      </div>
      <div class="flex items-center gap-px rounded border border-ink-200 bg-paper-50 p-px">
        <button
          v-for="m in [
            { k: 'write', label: '编辑' },
            { k: 'split', label: '分栏' },
            { k: 'preview', label: '预览' },
          ]"
          :key="m.k"
          type="button"
          class="h-6 px-2.5 rounded text-[12px] transition-colors"
          :class="mode === m.k ? 'bg-white text-ink-900 font-medium shadow-[0_1px_2px_rgba(28,24,18,.08)]' : 'text-ink-500 hover:text-ink-900'"
          @click="mode = m.k"
        >
          {{ m.label }}
        </button>
      </div>
    </div>

    <!-- 编辑区 -->
    <div class="grid" :class="mode === 'split' ? 'md:grid-cols-2' : 'grid-cols-1'">
      <div
        v-show="mode !== 'preview'"
        class="relative border-ink-200/80 md:border-r"
        :style="{ minHeight }"
      >
        <textarea
          ref="editor"
          :value="modelValue"
          :placeholder="placeholder"
          class="w-full h-full bg-white px-5 py-4 font-mono text-[13.5px] leading-[1.8] text-ink-800 resize-none outline-none focus:ring-0"
          :style="{ minHeight }"
          spellcheck="false"
          @input="onInput"
        />
      </div>
      <div
        v-show="mode !== 'write'"
        class="overflow-y-auto px-5 py-4 bg-paper-50"
        :style="{ minHeight }"
      >
        <div v-if="modelValue" class="rh-prose" v-html="html" />
        <p v-else class="text-xs text-ink-400 py-12 text-center">
          左侧输入内容，这里实时预览渲染效果
        </p>
      </div>
    </div>
  </div>
</template>
