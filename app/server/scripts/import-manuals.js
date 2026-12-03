/**
 * 门店 ERP 操作手册批量导入脚本
 * ---------------------------------------------------------------
 * 用途：把桌面「门店ERP系统操作手册」目录中的 Word 文件批量导入为系统文档。
 *
 * 设计要点：
 *   1. 幂等：按 (product_id, 清洗后的 title) 查重，重跑不会产生重复文档；
 *      已存在时可选 --update 覆盖正文（用于修订后重新导入）。
 *   2. 复用系统原生逻辑：sanitizeHtml / slugify / upsertSearchIndex / doc-converter，
 *      产出与后台「导入 Word」按钮完全一致（图片 base64 内联、表格保留）。
 *   3. 显式放行生产库：本脚本是业务内容正式发布，不是测试数据，
 *      必须显式 RH_ALLOW_PROD_WRITE=1 才允许写生产库（db-guard 约定）。
 *
 * 用法：
 *   RH_ALLOW_PROD_WRITE=1 node scripts/import-manuals.js --dir "C:/..." [--update] [--dry]
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, basename, extname } from 'node:path';
import { db, upsertSearchIndex } from '../src/db.js';
import { sanitizeHtml, renderMarkdown } from '../src/routes/documents.js';
import { slugify } from '../src/utils.js';
import { convertDocToDocx } from '../src/lib/doc-converter.js';
import { htmlToMarkdown } from '../src/lib/html-to-md.js';
import { createImageSaver } from '../src/lib/doc-images.js';
import { assertWritableTarget } from './lib/db-guard.mjs';

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  if (hit) return hit.slice(n.length + 3);
  const i = argv.indexOf(`--${n}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  return d;
};
const has = (n) => argv.includes(n);

const SRC_DIR = arg('dir', '');
const DRY = has('dry');
const UPDATE = has('update');

if (!SRC_DIR || !existsSync(SRC_DIR)) {
  console.error('请用 --dir 指定存在的手册目录');
  process.exit(1);
}

assertWritableTarget({
  scriptName: 'import-manuals.js',
  writes: !DRY,
  alsoTouches: ['门户文档列表', '全站搜索索引'],
});

/* ---------------- 产品与分类：幂等创建 ---------------- */
const PRODUCT = { code: 'ipos-pos', name: 'IPOS收银系统', description: 'iPOS 门店 ERP 操作手册与收银系统使用指南', icon: '🧾' };

// 目录中的编号/后缀清洗规则 → 干净的展示标题 + 分类
const CATEGORY_DEFS = [
  { name: '入门与设置', kind: 'doc', sort: 10 },
  { name: '收银与销售', kind: 'doc', sort: 20 },
  { name: '库存与盘点', kind: 'doc', sort: 30 },
  { name: '查询与报表', kind: 'doc', sort: 40 },
  { name: '常见问题', kind: 'doc', sort: 50 },
];

/** 文件名 → { title, category, summary } */
function normalizeMeta(filename) {
  let s = basename(filename, extname(filename));
  // 去掉 Word 临时锁文件
  if (s.startsWith('~$')) return null;
  let category = '常见问题';

  // 分类判定（按原始文件名关键词，先判定再清洗）
  if (/设置和注册|导购员设置|实用手册/.test(s)) category = '入门与设置';
  else if (/收银|销售退货|员工购买|客情赠送/.test(s)) category = '收银与销售';
  else if (/盘点|进仓收货|横调|退总仓|库存查询|库存调整|库存差异/.test(s)) category = '库存与盘点';
  else if (/数据查询|业绩查询/.test(s)) category = '查询与报表';

  // 清洗：去掉前导编号（含"改9."）、（门店）前缀、版本/日期尾巴、重复括号数字
  s = s
    .replace(/^改?\d+[.、]\s*/, '')
    .replace(/^[（(]门店[）)]\s*/, '')
    .replace(/_V?\d+(\.\d+)*.*$/, '')
    .replace(/[（(]\d+[）)]$/, '')
    .replace(/^\s*IPOS[-—-]*/i, 'IPOS ')
    .replace(/\s+/g, ' ')
    .trim();

  // 统一前缀：手册标题以「门店」开头更易检索（已有则不重复）
  // 注意「终端门店」已含门店语义，不再叠加前缀产生「门店终端门店」
  if (!s.startsWith('门店') && !s.startsWith('IPOS') && !s.startsWith('终端门店')) s = `门店${s}`;

  const SUMMARY_MAP = {
    'iPOS门店设置和注册': '门店端 iPOS 的初始设置与注册流程，含基础参数配置与账号开通。',
    '导购员设置': '导购员账号的新建、权限分配与日常维护操作。',
    '收银': '门店收银标准操作流程，含开单、收款、挂单与交接班。',
    '销售退货': '销售退货业务的申请、审核与库存回冲操作步骤。',
    '内部员工购买客情赠送': '内部员工购买与客情赠送场景的操作规范。',
    '进仓收货': '门店向总仓要货后的进仓收货验收流程。',
    '横调': '门店之间横向调拨单据的创建与收货操作。',
    '退总仓': '门店退货至总仓的申请、出库与审核流程。',
    '库存查询': '门店实时库存、批次与库位的查询方法。',
    '销售业绩查询': '门店/导购销售业绩报表的查询与导出。',
    '进销存数据查询': '进销存综合报表的查询口径与使用场景。',
    '终端门店盘点流程': '终端门店盘点的完整流程，含盘点前准备、差异处理与复盘。',
    '门店盘点（门店库存直接清0）': '门店盘点后将库存直接清零的操作方法与适用场景。',
    '门店盘点（门店扫描枪）': '使用扫描枪辅助门店盘点的操作步骤。',
    '门店库存调整': '通过终端调整单修正门店库存差异的操作。',
    '库存差异排查方法': '账面与实际库存不一致时的系统化排查步骤。',
    '常见问题解决方法': '门店 ERP 高频故障与常见问题的排查和解决方法汇总。',
    'IPOS 门店实用手册（分销版）': 'iPOS 门店实用手册（分销版），覆盖日常经营全场景。',
  };
  const key = Object.keys(SUMMARY_MAP).find((k) => s.includes(k) || k.includes(s));
  const summary = key ? SUMMARY_MAP[key] : `iPOS 门店操作手册：${s}。`;
  return { title: s, category, summary };
}

/* ---------------- 解析 Word 为 HTML ---------------- */
async function parseToHtml(buffer, filename) {
  const ext = extname(filename).toLowerCase();
  let buf = buffer;
  if (ext === '.doc') {
    buf = await convertDocToDocx(buffer, filename);
  } else if (ext !== '.docx') {
    throw new Error(`不支持的格式 ${ext}`);
  }
  const mammoth = (await import('mammoth')).default;
  const result = await mammoth.convertToHtml({ buffer: buf });
  return sanitizeHtml(result.value);
}

/* ---------------- 主流程 ---------------- */
const files = readdirSync(SRC_DIR)
  .filter((f) => /\.(docx?)$/i.test(f) && !f.startsWith('~$'))
  .sort();

if (!files.length) {
  console.error('目录中没有可导入的 .doc/.docx 文件');
  process.exit(1);
}

console.log(`\n📂 待导入手册 ${files.length} 份${DRY ? '（DRY RUN，不写库）' : ''}\n`);

let productId;
if (!DRY) {
  const existing = db.prepare('SELECT id FROM products WHERE code = ? AND deleted_at IS NULL').get(PRODUCT.code);
  if (existing) {
    productId = existing.id;
    console.log(`产品「${PRODUCT.name}」已存在 (id=${productId})，复用`);
  } else {
    const info = db
      .prepare('INSERT INTO products (code, name, description, icon, status, sort_order) VALUES (?, ?, ?, ?, ?, ?)')
      .run(PRODUCT.code, PRODUCT.name, PRODUCT.description, PRODUCT.icon, 'active', 99);
    productId = Number(info.lastInsertRowid);
    console.log(`✅ 新建产品「${PRODUCT.name}」(id=${productId})`);
  }

  for (const c of CATEGORY_DEFS) {
    const hit = db
      .prepare('SELECT id FROM categories WHERE product_id = ? AND name = ? AND deleted_at IS NULL')
      .get(productId, c.name);
    if (!hit) {
      db.prepare('INSERT INTO categories (product_id, name, kind, sort_order) VALUES (?, ?, ?, ?)').run(
        productId, c.name, c.kind, c.sort
      );
    }
  }
  console.log(`✅ 分类就绪：${CATEGORY_DEFS.map((c) => c.name).join(' / ')}\n`);
}

const results = [];
for (let i = 0; i < files.length; i++) {
  const f = files[i];
  const meta = normalizeMeta(f);
  if (!meta) continue;
  const tag = `[${String(i + 1).padStart(2, '0')}/${files.length}]`;

  // 查重（用清洗后 title 精确匹配）
  const dup = DRY
    ? null
    : db
        .prepare('SELECT id FROM documents WHERE product_id = ? AND title = ? AND deleted_at IS NULL')
        .get(productId, meta.title);
  if (dup && !UPDATE) {
    console.log(`${tag} ⏭️  跳过（已存在 id=${dup.id}）：${meta.title}`);
    results.push({ file: f, status: 'skipped', id: dup.id, title: meta.title });
    continue;
  }

  try {
    const t0 = Date.now();
    const html = await parseToHtml(readFileSync(join(SRC_DIR, f)), f);
    if (!html || html.length < 50) throw new Error('正文为空或过短，疑似解析失败');

    if (!DRY) {
      const now = new Date().toLocaleString('sv-SE').replace('T', ' ');
      // ⚠️ content_md 必须是真 Markdown（后台是 Markdown 编辑器，塞 HTML 会显示源码乱码
      //    且数 MB 文本让编辑器无法编辑）。base64 图片外置为独立文件，正文只留 URL。
      const md = htmlToMarkdown(html, { imageSaver: createImageSaver({ extract: true }) });
      // content_html 由外置后的 Markdown 重新渲染，保证打印/导出不再携带 base64
      const cleanHtml = renderMarkdown(md);
      let slug = slugify(meta.title, 'doc');
      // slug 全局唯一（活跃文档），冲突加短后缀
      if (db.prepare('SELECT id FROM documents WHERE slug = ? AND deleted_at IS NULL').get(slug)) {
        slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
      }
      const cat = db
        .prepare('SELECT id FROM categories WHERE product_id = ? AND name = ? AND deleted_at IS NULL')
        .get(productId, meta.category);

      let docId;
      if (dup) {
        docId = dup.id;
        const prev = db.prepare('SELECT current_version FROM documents WHERE id = ?').get(docId);
        db.prepare(
          `UPDATE documents SET title = ?, product_id = ?, category_id = ?, summary = ?, content_md = ?,
             content_html = ?, status = 'published', visibility = 'public', published_at = COALESCE(published_at, ?),
             current_version = ?, updated_at = ? WHERE id = ?`
        ).run(
          meta.title, productId, cat?.id ?? null, meta.summary, md, cleanHtml, now,
          prev.current_version + 1, now, docId
        );
        db.prepare(
          `INSERT INTO document_versions (document_id, version, title, content_md, content_html, change_note, author_id)
           VALUES (?, ?, ?, ?, ?, ?, 1)`
        ).run(docId, prev.current_version + 1, meta.title, md, cleanHtml, '重新导入 Word 手册');
      } else {
        const info = db
          .prepare(
            `INSERT INTO documents (product_id, category_id, title, slug, summary, content_md, content_html,
                                    status, visibility, author_id, published_at, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'published', 'public', 1, ?, ?)`
          )
          .run(
            productId, cat?.id ?? null, meta.title, slug, meta.summary, md, html, now,
            (db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 n FROM documents').get()).n
          );
        docId = Number(info.lastInsertRowid);
        db.prepare(
          `INSERT INTO document_versions (document_id, version, title, content_md, content_html, change_note, author_id)
           VALUES (?, 1, ?, ?, ?, '初始版本', 1)`
        ).run(docId, meta.title, md, cleanHtml);
      }

      upsertSearchIndex({
        type: 'document',
        id: docId,
        title: meta.title,
        body: `${meta.summary} ${html.replace(/<[^>]+>/g, ' ').slice(0, 4000)}`,
        tags: '',
      });
    }

    const imgs = (html.match(/<img/g) || []).length;
    console.log(`${tag} ✅ ${DRY ? '[dry] ' : ''}${meta.title}  [${meta.category}]  ${html.length}字 ${imgs}图  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    results.push({ file: f, status: DRY ? 'dry' : dup ? 'updated' : 'created', title: meta.title, category: meta.category, htmlLen: html.length, imgs });
  } catch (e) {
    console.error(`${tag} ❌ ${f} → ${e.message}`);
    results.push({ file: f, status: 'failed', error: e.message });
  }
}

console.log('\n=== 汇总 ===');
for (const s of ['created', 'updated', 'skipped', 'dry', 'failed']) {
  const n = results.filter((r) => r.status === s).length;
  if (n) console.log(`  ${s}: ${n}`);
}
if (!DRY) {
  const total = db.prepare("SELECT COUNT(*) n FROM documents WHERE product_id = ? AND deleted_at IS NULL").get(productId).n;
  console.log(`  「${PRODUCT.name}」文档总数: ${total}`);
}
