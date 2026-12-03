/**
 * HTML → Markdown 转换（面向 mammoth / Word 导入场景）
 * ---------------------------------------------------------------
 * 背景：系统原本把 Word 转换出的 HTML 直接写进 content_md。门户渲染时
 * marked 会把 HTML 当原始块输出，看起来正常；但后台是 Markdown 编辑器，
 * 打开后 textarea 里是满屏 `<p>…</p><img src="data:image/png;base64,…">` 源码，
 * 用户称之为「乱码」，且数 MB 文本让编辑器无法编辑。
 *
 * 本模块把 Word 产出的 HTML 转成真正的 Markdown：
 *   - 结构标签 → Markdown 语法（标题/列表/表格/强调/链接/图片/引用/代码）
 *   - 行内 HTML 标签（<strong>/<em>/<span> 等）→ 等价 Markdown 或纯文本
 *   - data URI 图片交给调用方的回调处理（通常是落盘外置）
 *
 * 设计取舍：
 *   1. 不引入 turndown 等新依赖 —— mammoth 输出的标签集有限且固定，
 *      自研转换器更可控，也不给生产依赖树增加负担。
 *   2. 表格转 Markdown 表格；单元格内换行用 <br> 占位，避免破坏表格结构。
 *   3. 无法识别的标签剥掉标签保留文本，不丢内容。
 */

/** 需要整体丢弃的标签及其内容 */
const DROP_TAGS = ['script', 'style', 'noscript', 'iframe', 'object', 'embed'];

/** 实体解码 */
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…',
  mdash: '—', ndash: '–', middot: '·', times: '×', divide: '÷',
  copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±',
};

/** 常见 Word 智能符号（mammoth 会原样吐出的私用区字符） */
const WORD_SYMBOLS = {
  '\uF0B7': '•', '\uF0A7': '▪', '\uF0FC': '✔', '\uF0FE': '☑',
  '\uF0E0': '→', '\uF0E1': '←', '\uF0E2': '↑', '\uF0E3': '↓',
  '\uF0D8': '•', '\uF071': 'Ø', '\uF0B0': 'o', '\uF0A8': '☐',
};

/**
 * 解码 HTML 实体与 Word 私用区符号
 */
export function decodeEntities(text) {
  if (!text) return '';
  let s = String(text);
  s = s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
  s = s.replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
  s = s.replace(/&([a-z]+);/gi, (m, name) => {
    const key = name.toLowerCase();
    return Object.prototype.hasOwnProperty.call(ENTITIES, key) ? ENTITIES[key] : m;
  });
  for (const [code, rep] of Object.entries(WORD_SYMBOLS)) {
    if (s.includes(code)) s = s.split(code).join(rep);
  }
  return s;
}

/** 转义 Markdown 特殊字符（仅在纯文本节点里做） */
function escapeMd(text) {
  return String(text).replace(/([\\`*_[\]])/g, '\\$1');
}

/**
 * 解析 HTML 为轻量节点树。
 * 不引入 DOM 依赖（服务端无 DOM），用栈式扫描实现，够用且无额外依赖。
 */
function parseNodes(html) {
  const root = { type: 'root', children: [] };
  const stack = [root];
  const VOID = new Set(['img', 'br', 'hr', 'input', 'meta', 'link', 'source', 'area', 'col']);
  const re = /<\/?([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^<>]*?)?)\/?>|([^<]+)/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const [full, tagRaw, attrRaw, textRaw] = m;
    if (textRaw !== undefined) {
      const text = decodeEntities(textRaw);
      if (text) stack[stack.length - 1].children.push({ type: 'text', value: text });
      continue;
    }
    const tag = String(tagRaw || '').toLowerCase();
    const isClose = full.startsWith('</');
    const isSelfClose = full.endsWith('/>') || VOID.has(tag);
    if (DROP_TAGS.includes(tag)) {
      // 丢弃标签及其内容
      if (!isClose && !isSelfClose) {
        const closeIdx = html.toLowerCase().indexOf(`</${tag}`, re.lastIndex);
        if (closeIdx >= 0) re.lastIndex = closeIdx;
      }
      continue;
    }
    if (isClose) {
      // 回溯到匹配的开标签
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const attrs = parseAttrs(attrRaw || '');
    const node = { type: 'el', tag, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!isSelfClose) stack.push(node);
  }
  return root.children;
}

/** 解析属性字符串 */
function parseAttrs(raw) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[m[1].toLowerCase()] = decodeEntities(val);
  }
  return attrs;
}

/** 取节点纯文本 */
function textOf(node) {
  if (node.type === 'text') return node.value;
  if (!node.children) return '';
  return node.children.map(textOf).join('');
}

/** 收集节点内所有 img 节点 */
function collectImages(node, out = []) {
  if (node.type === 'el' && node.tag === 'img') out.push(node);
  if (node.children) node.children.forEach((c) => collectImages(c, out));
  return out;
}

/**
 * 行内节点转 Markdown（strong/em/a/img/code/span 等）
 */
function inline(nodes, ctx) {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text') {
      out += escapeMd(node.value);
      continue;
    }
    if (node.type !== 'el') continue;
    const tag = node.tag;
    switch (tag) {
      case 'strong':
      case 'b': {
        const inner = inline(node.children, ctx).trim();
        if (inner) out += `**${inner}**`;
        break;
      }
      case 'em':
      case 'i': {
        const inner = inline(node.children, ctx).trim();
        if (inner) out += `*${inner}*`;
        break;
      }
      case 'del':
      case 's': {
        const inner = inline(node.children, ctx).trim();
        if (inner) out += `~~${inner}~~`;
        break;
      }
      case 'code': {
        const inner = textOf(node).replace(/`/g, "'");
        out += `\`${inner}\``;
        break;
      }
      case 'a': {
        const href = node.attrs.href || '';
        const inner = inline(node.children, ctx).trim() || href;
        out += href ? `[${inner}](${href})` : inner;
        break;
      }
      case 'img': {
        const src = node.attrs.src || '';
        const alt = (node.attrs.alt || '').replace(/[[\]]/g, '');
        const finalSrc = ctx.imageSaver ? ctx.imageSaver(src) : src;
        if (finalSrc) out += `![${alt}](${finalSrc})`;
        break;
      }
      case 'br':
        out += '<br>';
        break;
      case 'span':
      case 'small':
      case 'u':
      case 'sub':
      case 'sup':
      case 'font':
      case 'mark':
      default: {
        // 其他标签剥壳保内容
        out += inline(node.children, ctx);
      }
    }
  }
  return out;
}

/** 表格单元格转 Markdown（内部换行用 <br> 占位） */
function cellText(nodes, ctx) {
  return inline(nodes, ctx)
    .replace(/\r?\n+/g, '<br>')
    .replace(/\|/g, '\\|')
    .trim();
}

/** 块级节点转 Markdown */
function block(nodes, ctx, depth = 0) {
  const lines = [];

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.type === 'text') {
      const t = node.value.replace(/\s+/g, ' ');
      if (t.trim()) lines.push(escapeMd(t.trim()));
      continue;
    }
    if (node.type !== 'el') continue;
    const tag = node.tag;

    switch (tag) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
        const level = Number(tag[1]);
        const text = inline(node.children, ctx).trim();
        if (text) lines.push(`${'#'.repeat(level)} ${text}`);
        break;
      }
      case 'p': {
        // 段落里只有图片时单独成行，避免和文字挤在一起
        const imgs = collectImages(node);
        const hasText = textOf(node).trim().length > 0;
        if (!hasText && imgs.length) {
          for (const img of imgs) lines.push(inline([img], ctx));
        } else {
          const text = inline(node.children, ctx).trim();
          if (text) lines.push(text);
        }
        break;
      }
      case 'ul':
      case 'ol': {
        const ordered = tag === 'ol';
        let n = 1;
        for (const li of node.children.filter((c) => c.type === 'el' && c.tag === 'li')) {
          const marker = ordered ? `${n}.` : '-';
          const imgs = collectImages(li);
          const text = inline(li.children.filter((c) => !(c.type === 'el' && c.tag === 'ul' && false)), ctx).trim();
          if (text) lines.push(`${marker} ${text}`);
          else if (imgs.length) for (const img of imgs) lines.push(`${marker} ${inline([img], ctx)}`);
          n++;
        }
        break;
      }
      case 'blockquote': {
        const inner = block(node.children, ctx, depth + 1).split('\n').filter(Boolean);
        for (const l of inner) lines.push(`> ${l}`);
        break;
      }
      case 'pre': {
        const text = textOf(node).replace(/\n$/, '');
        lines.push('```', text, '```');
        break;
      }
      case 'hr':
        lines.push('---');
        break;
      case 'table': {
        const tableMd = tableToMarkdown(node, ctx);
        if (tableMd) lines.push(tableMd);
        break;
      }
      case 'img': {
        lines.push(inline([node], ctx));
        break;
      }
      default: {
        // 未知块级标签：递归处理其子节点
        const inner = block(node.children, ctx, depth);
        if (inner) lines.push(inner);
      }
    }
  }
  return lines.filter((l) => l !== '').join('\n\n');
}

/** 表格 → Markdown 表格 */
function tableToMarkdown(table, ctx) {
  const rows = [];
  const trs = [];
  const collect = (node) => {
    if (node.type !== 'el') return;
    if (node.tag === 'tr') trs.push(node);
    if (node.children) node.children.forEach(collect);
  };
  collect(table);
  if (!trs.length) return '';

  for (const tr of trs) {
    const cells = tr.children.filter((c) => c.type === 'el' && (c.tag === 'td' || c.tag === 'th'));
    if (!cells.length) continue;
    rows.push(cells.map((c) => cellText(c.children, ctx)));
  }
  if (!rows.length) return '';

  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r) => {
    const c = [...r];
    while (c.length < width) c.push('');
    return c;
  };
  const head = pad(rows[0]);
  const body = rows.slice(1).map(pad);
  const sep = new Array(width).fill('---');
  return [head, sep, ...body].map((r) => `| ${r.join(' | ')} |`).join('\n');
}

/**
 * 主入口：HTML → Markdown
 * @param {string} html
 * @param {object} opts
 * @param {function} opts.imageSaver  图片回调：(src) => 新 src；不传则原样保留
 * @returns {string}
 */
export function htmlToMarkdown(html, opts = {}) {
  if (!html) return '';
  const ctx = { imageSaver: opts.imageSaver };
  const nodes = parseNodes(String(html));
  const md = block(nodes, ctx);
  // 收敛 3 个以上空行
  return md.replace(/\n{3,}/g, '\n\n').trim();
}
