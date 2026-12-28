/**
 * 文档正文渲染管线
 * ---------------------------------------------------------------
 * markdown → HTML → 净化 → 结构化后处理（生成可直接放进正文的 DOM 串）
 *
 * 为什么不用 marked 的 renderer 覆盖：
 *   renderer 只能改「生成时」的标签，而提示块、代码块工具条、表格外框这些
 *   都需要读已成树的兄弟节点（比如判断引用块第一段是不是「💡 提示」），
 *   在 DOM 上处理比在字符串上做正则可靠得多。
 *
 * 安全边界：DOMPurify 先净化，之后的改动全部由本文件用 createElement 生成，
 *          不接受任何来自文档内容的 HTML 片段，因此不会引入新的注入面。
 */
import { marked } from 'marked';
import DOMPurify from 'dompurify';

marked.setOptions({ breaks: true, gfm: true });

const PURIFY_CONFIG = {
  ALLOWED_TAGS: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'del', 's',
    'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a', 'img', 'table', 'thead', 'tbody', 'tr',
    'th', 'td', 'span', 'div', 'sup', 'sub', 'input', 'mark', 'kbd', 'figure', 'figcaption',
  ],
  ALLOWED_ATTR: [
    'href', 'title', 'src', 'alt', 'width', 'height', 'align', 'colspan', 'rowspan',
    'class', 'type', 'checked', 'disabled', 'start',
  ],
  ALLOW_DATA_ATTR: false,
  FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'link', 'meta'],
  FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick', 'formaction', 'xlink:href'],
};

/** 提示块识别表：先匹配 GitHub 风格 alert，再匹配 emoji / 中文标签开头 */
const CALLOUT_RULES = [
  { re: /^\[!NOTE\]\s*/i, kind: 'tip', label: '提示', icon: '💡' },
  { re: /^\[!TIP\]\s*/i, kind: 'tip', label: '提示', icon: '💡' },
  { re: /^\[!IMPORTANT\]\s*/i, kind: 'warn', label: '注意', icon: '⚠' },
  { re: /^\[!WARNING\]\s*/i, kind: 'warn', label: '注意', icon: '⚠' },
  { re: /^\[!CAUTION\]\s*/i, kind: 'warn', label: '注意', icon: '⚠' },
  { re: /^\[!DANGER\]\s*/i, kind: 'danger', label: '警告', icon: '⛔' },
  { re: /^\s*(?:💡|ℹ️|ℹ)\s*(?:提示|说明|Note|Tip)?\s*[:：]?\s*/iu, kind: 'tip', label: '提示', icon: '💡' },
  { re: /^\s*(?:⚠️|⚠)\s*(?:注意|警告|Warning|Caution)?\s*[:：]?\s*/iu, kind: 'warn', label: '注意', icon: '⚠' },
  { re: /^\s*(?:⛔|❌)\s*(?:危险|禁止|Danger)?\s*[:：]?\s*/iu, kind: 'danger', label: '警告', icon: '⛔' },
  { re: /^\s*(?:✅|✓)\s*(?:成功|完成|Success)?\s*[:：]?\s*/iu, kind: 'ok', label: '完成', icon: '✓' },
  { re: /^\s*(?:提示|说明)\s*[:：]\s*/u, kind: 'tip', label: '提示', icon: '💡' },
  { re: /^\s*(?:注意|警告|重要)\s*[:：]\s*/u, kind: 'warn', label: '注意', icon: '⚠' },
  { re: /^\s*(?:危险|禁止)\s*[:：]\s*/u, kind: 'danger', label: '警告', icon: '⛔' },
];

const SELECTOR_TARGETS =
  'a[href], h1, h2, h3, h4, h5, h6, img, table, pre, blockquote, p, input[type="checkbox"]';

/** 在已净化 DOM 上改写，返回可安全 v-html 的字符串 + 该文档的大纲 */
export function renderMarkdown(md, options = {}) {
  const { title = '', stripTitle = true } = options;
  let src = String(md || '').replace(/\r\n?/g, '\n');

  // 导入的 Word/PDF 常在正文第一行再写一遍标题 → 首屏被重复标题占掉一整行，
  // 只在「完全一致」时删掉，不做模糊匹配（避免误删真正的首个章节）
  if (stripTitle && title) {
    const m = src.match(/^\s*#\s+([^\n]+)\n?/);
    if (m && normalize(m[1]) === normalize(title)) {
      src = src.slice(m[0].length);
    }
  }

  const rawHtml = marked.parse(src, { gfm: true, breaks: true });
  const safeHtml = DOMPurify.sanitize(rawHtml, PURIFY_CONFIG);
  const dom = new DOMParser().parseFromString(`<body><div id="kb-root">${safeHtml}</div></body>`, 'text/html');
  const root = dom.getElementById('kb-root');

  const headings = decorateHeadings(root);
  decorateCodeBlocks(root);
  decorateTables(root);
  decorateImages(root);
  decorateBlockquotes(root);
  decorateLinks(root);
  cleanEmpty(root);

  const text = (root.textContent || '').replace(/\s+/g, '');
  return { html: root.innerHTML, headings, chars: text.length };
}

function normalize(s) {
  return String(s || '')
    .replace(/[\s*_`~#]/g, '')
    .trim();
}

/* ----------------------------- 标题 + 锚点 ----------------------------- */
function decorateHeadings(root) {
  const list = [];
  const doc = root.ownerDocument;
  const nodes = [...root.querySelectorAll('h1, h2, h3, h4, h5, h6')];
  let index = 0;

  for (let el of nodes) {
    const text = (el.textContent || '').trim();
    if (!text) {
      el.remove();
      continue;
    }
    // 正文里再出现 h1 就降为 h2：页面顶部已经有唯一的文档标题
    if (el.tagName === 'H1') {
      const h2 = doc.createElement('h2');
      h2.innerHTML = el.innerHTML;
      el.replaceWith(h2);
      el = h2;
    }

    index += 1;
    const id = `sec-${index}`;
    el.id = id;

    const anchor = doc.createElement('a');
    anchor.className = 'kb-anchor';
    anchor.setAttribute('href', `#${id}`);
    anchor.setAttribute('aria-label', `定位到「${text}」`);
    anchor.setAttribute('tabindex', '-1');
    anchor.setAttribute('aria-hidden', 'true');
    anchor.textContent = '#';
    el.prepend(anchor);

    const level = Number(el.tagName.slice(1));
    if (level <= 3) list.push({ id, text, level });
  }

  return list;
}

/* ------------------------------ 代码块 ------------------------------ */
function decorateCodeBlocks(root) {
  root.querySelectorAll('pre').forEach((pre) => {
    if (pre.parentElement?.classList.contains('kb-code')) return;
    const code = pre.querySelector('code');
    const cls = code?.className || '';
    const langMatch = cls.match(/language-([\w+#-]+)/i);
    const lang = (langMatch?.[1] || '').replace(/^text$/, 'text');

    const doc = root.ownerDocument;
    const box = doc.createElement('div');
    box.className = 'kb-code';

    const bar = doc.createElement('div');
    bar.className = 'kb-code__bar';

    const label = doc.createElement('span');
    label.className = 'kb-code__lang';
    label.textContent = lang || 'code';

    const copy = doc.createElement('button');
    copy.type = 'button';
    copy.className = 'kb-code__copy';
    copy.setAttribute('data-copy-code', '1');
    copy.textContent = '复制';

    bar.append(label, copy);
    pre.replaceWith(box);
    box.append(bar, pre);
  });
}

/* ------------------------------- 表格 ------------------------------- */
function decorateTables(root) {
  root.querySelectorAll('table').forEach((table) => {
    if (table.parentElement?.classList.contains('kb-table-wrap')) return;
    const wrap = root.ownerDocument.createElement('div');
    wrap.className = 'kb-table-wrap';
    table.replaceWith(wrap);
    wrap.appendChild(table);
  });
}

/* ------------------------------- 图片 ------------------------------- */
function decorateImages(root) {
  root.querySelectorAll('img').forEach((img) => {
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
    img.setAttribute('data-zoom', '1');
    if (!img.getAttribute('alt')) img.setAttribute('alt', '文档配图');
  });
}

/* ------------------------------ 提示块 ------------------------------ */
function decorateBlockquotes(root) {
  root.querySelectorAll('blockquote').forEach((bq) => {
    if (bq.closest('.kb-callout')) return;

    const first = bq.firstElementChild;
    const probe = first || bq;
    const text = (probe.textContent || '').trim();
    if (!text) return;

    const rule = CALLOUT_RULES.find((r) => r.re.test(text));
    if (!rule) return;

    // 从第一个非空文本节点上摘掉标记，保留内部的加粗/链接等结构
    if (!stripLeading(probe, rule.re)) return;

    const doc = root.ownerDocument;
    const box = doc.createElement('div');
    box.className = `kb-callout kb-callout--${rule.kind}`;

    const icon = doc.createElement('span');
    icon.className = 'kb-callout__icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = rule.icon;

    const body = doc.createElement('div');
    body.className = 'kb-callout__body';

    const label = doc.createElement('div');
    label.className = 'kb-callout__title';
    label.textContent = rule.label;
    body.appendChild(label);

    while (bq.firstChild) body.appendChild(bq.firstChild);

    // 只剩标签、没有正文的提示块（如 `> 💡 提示`）不必留空壳
    const bodyText = (body.textContent || '').replace(rule.label, '').trim();
    if (!bodyText) return;

    box.append(icon, body);
    bq.replaceWith(box);
  });
}

function stripLeading(scope, re) {
  const doc = scope.ownerDocument;
  const walker = doc.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.nodeValue && node.nodeValue.trim()) {
      const next = node.nodeValue.replace(re, '');
      if (next === node.nodeValue) return false;
      node.nodeValue = next;
      return true;
    }
    node = walker.nextNode();
  }
  return false;
}

/* ------------------------------- 链接 ------------------------------- */
function decorateLinks(root) {
  root.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href') || '';
    if (/^(https?:)?\/\//i.test(href)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
      a.setAttribute('data-external', '1');
    }
    if (href.startsWith('#')) a.setAttribute('data-anchor', '1');
  });
}

/* ----------------------------- 收尾清理 ----------------------------- */
function cleanEmpty(root) {
  root.querySelectorAll('p').forEach((p) => {
    if (!p.children.length && !(p.textContent || '').trim()) p.remove();
  });
}

/** 由 HTML 串生成大纲（供不重新渲染时复用） */
export function collectHeadings(html) {
  if (typeof DOMParser === 'undefined') return [];
  const dom = new DOMParser().parseFromString(`<body><div id="kb-root">${html}</div></body>`, 'text/html');
  const root = dom.getElementById('kb-root');
  const out = [];
  root.querySelectorAll('h2[id], h3[id]').forEach((el) => {
    const clone = el.cloneNode(true);
    clone.querySelectorAll('.kb-anchor').forEach((a) => a.remove());
    out.push({
      id: el.id,
      text: (clone.textContent || '').trim(),
      level: Number(el.tagName.slice(1)),
    });
  });
  return out;
}

export { SELECTOR_TARGETS };
