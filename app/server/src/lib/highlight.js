/**
 * 搜索结果关键字高亮
 * ---------------------------------------------------------------
 * 背景：检索层的三个通道里，只有 FTS5 通道会产出高亮片段，而
 *   `snippet()` 依赖 FTS5 的短语匹配，与本项目 search_index 使用的
 *   **trigram 分词器不兼容**（trigram 只支持 LIKE 式匹配，不支持短语查询），
 *   实测 MATCH 命中 0 条 → 实际走倒排/LIKE 通道，而那两条通道都是
 *   `'' AS snippet`，于是搜索结果完全没有高亮。
 *
 * 因此高亮改为自己实现，不依赖 FTS5 snippet()。
 *
 * ⚠️ 安全：搜索结果片段会被前端 v-html 渲染，而正文来自用户上传的文档，
 *   所以必须**先整体转义、再插入我们自己的 <em> 标记**，
 *   绝不能把未转义的用户内容直接拼进 HTML。
 */

/** HTML 转义（与门户正文渲染同一口径） */
export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const CJK = /[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/;

/**
 * 从用户输入的关键词构造高亮词组。
 *
 * 刻意**不复用检索层的 tokenizeQuery** —— 那个函数为召回率生成了
 * 单字与大量 2-gram 滑窗（索引侧需要），若直接用于高亮会把
 * 「盘点流程」拆成「盘点」「点流」「流程」，正文里到处是色块，可读性极差。
 *
 * 策略：
 *   · 拉丁/数字：整词匹配（大小写不敏感）
 *   · 中文连续段：**只用整段**，不做 2-gram 滑窗。
 *     滑窗是为召回率服务的；高亮侧应严格对应「用户输入的关键字」，
 *     否则搜「安装包」会把正文里的「安装」也染成高亮色，用户会困惑。
 *     召回仍由索引侧的 2-gram 承担，两侧职责分离。
 *
 * @param {string} keyword
 * @returns {string[]} 按长度降序的词组
 */
export function buildHighlightTerms(keyword) {
  const s = String(keyword || '').trim().toLowerCase();
  if (!s) return [];
  const terms = new Set();

  // 拉丁 / 数字整词
  for (const w of s.match(/[a-z0-9][a-z0-9._+-]*/g) || []) {
    terms.add(w);
  }

  // 中文连续段：只用整段
  for (const seg of s.match(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]+/g) || []) {
    terms.add(seg);
  }

  // 长词优先匹配
  return [...terms].sort((a, b) => b.length - a.length || a.localeCompare(b));
}

/**
 * 转义并高亮文本。
 * @param {string} text 原始文本（可能含 HTML）
 * @param {string[]} terms 高亮词组
 * @param {object} opts
 * @returns {string} 安全 HTML（仅含我们插入的 <em>）
 */
export function highlightText(text, terms, opts = {}) {
  const openTag = opts.openTag ?? '<em>';
  const closeTag = opts.closeTag ?? '</em>';
  const raw = String(text ?? '');
  if (!raw) return '';
  if (!terms || !terms.length) return escapeHtml(raw);

  const lower = raw.toLowerCase();
  const marks = [];
  const occupied = (s, e) => marks.some((m) => s < m[1] && e > m[0]);

  for (const term of terms) {
    if (!term) continue;
    let from = 0;
    let guard = 0;
    while (guard++ < 500) {
      const idx = lower.indexOf(term, from);
      if (idx < 0) break;
      const end = idx + term.length;
      if (!occupied(idx, end)) marks.push([idx, end]);
      from = end;
    }
  }

  if (!marks.length) return escapeHtml(raw);
  marks.sort((a, b) => a[0] - b[0]);

  let out = '';
  let cur = 0;
  for (const [s, e] of marks) {
    out += escapeHtml(raw.slice(cur, s));
    out += openTag + escapeHtml(raw.slice(s, e)) + closeTag;
    cur = e;
  }
  out += escapeHtml(raw.slice(cur));
  return out;
}

/**
 * 判断文本是否包含任一高亮词组（用于「片段无命中则回退摘要」）。
 * @param {string} text
 * @param {string[]} terms
 */
export function hasHighlightTerm(text, terms) {
  const lower = String(text || '').toLowerCase();
  if (!lower || !terms || !terms.length) return false;
  return terms.some((t) => t && lower.includes(t));
}

/**
 * 截取包含命中词的片段（供搜索结果展示）。
 * 命中词靠前则从开头截取；靠后则带一段上文定位。
 *
 * @param {string} text 原始文本
 * @param {string[]} terms 高亮词组
 * @param {object} opts maxLen 片段最大长度 / context 命中词前的上文长度
 * @returns {string} 纯文本片段（未转义、未高亮）
 */
export function buildSnippet(text, terms, opts = {}) {
  const maxLen = opts.maxLen ?? 140;
  const context = opts.context ?? 40;
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  if (raw.length <= maxLen) return raw;

  const lower = raw.toLowerCase();
  let idx = -1;
  for (const t of terms || []) {
    if (!t) continue;
    const i = lower.indexOf(t);
    if (i >= 0 && (idx < 0 || i < idx)) idx = i;
  }

  if (idx < 0) return `${raw.slice(0, maxLen)}…`;

  let start = Math.max(0, idx - context);
  let end = Math.min(raw.length, start + maxLen);
  if (end - start < maxLen) start = Math.max(0, end - maxLen);
  return `${start > 0 ? '…' : ''}${raw.slice(start, end)}${end < raw.length ? '…' : ''}`;
}
