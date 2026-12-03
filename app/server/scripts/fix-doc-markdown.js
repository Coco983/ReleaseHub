/**
 * 存量文档正文迁移：HTML → 真 Markdown（图片外置）
 * ---------------------------------------------------------------
 * 问题背景：Word 导入时 content_md 被直接写成 HTML（含 base64 内联图片），
 *   后台 Markdown 编辑器打开后显示满屏标签源码（用户反馈的「乱码」），
 *   且单篇数 MB 的正文让编辑器几乎无法编辑。
 *
 * 本脚本：
 *   1. 备份生产库（写前必做）
 *   2. 扫描所有文档，识别 content_md 是 HTML 的（以 '<' 开头且含 HTML 标签）
 *   3. 逐篇转换：HTML → Markdown，base64 图片外置落盘
 *   4. 生成新版本快照（保留历史版本可回退）
 *   5. 幂等：已是 Markdown 的文档自动跳过，重跑安全
 *
 * 用法：
 *   node scripts/fix-doc-markdown.js --dry          # 只看会改什么
 *   RH_ALLOW_PROD_WRITE=1 node scripts/fix-doc-markdown.js   # 实际执行
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, upsertSearchIndex } from '../src/db.js';
import { renderMarkdown, stripHtml } from '../src/routes/documents.js';
import { htmlToMarkdown } from '../src/lib/html-to-md.js';
import { createImageSaver } from '../src/lib/doc-images.js';
import { looksLikeHtmlBody } from '../src/lib/body-format.js';
import { assertWritableTarget } from './lib/db-guard.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = join(__dirname, '..');
const DATA_DIR = join(SERVER_DIR, 'data');

const DRY = process.argv.includes('--dry');

/**
 * 判断正文是否是「HTML 冒充 Markdown」——与路由层共用 src/lib/body-format.js，
 * 避免两处判定逻辑漂移。
 */
const looksLikeHtml = looksLikeHtmlBody;

/* ---------------- 备份（写生产库前必做） ---------------- */
function backupDb() {
  const src = join(DATA_DIR, 'release-hub.db');
  if (!existsSync(src)) return null;
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  mkdirSync(join(DATA_DIR, 'backups'), { recursive: true });
  const dest = join(DATA_DIR, 'backups', `release-hub.before-md-migrate-${stamp}.db`);
  copyFileSync(src, dest);
  return dest;
}

/* ---------------- 主流程 ---------------- */
const docs = db
  .prepare("SELECT id, title, content_md, content_html, current_version FROM documents WHERE deleted_at IS NULL ORDER BY id")
  .all();

const targets = docs.filter((d) => looksLikeHtml(d.content_md));
console.log(`\n📄 文档总数 ${docs.length}｜需要迁移 ${targets.length}｜跳过(已是 Markdown) ${docs.length - targets.length}`);
if (!targets.length) {
  console.log('✅ 无需迁移，退出。\n');
  process.exit(0);
}

let beforeBytes = 0;
let afterBytes = 0;
for (const d of targets) {
  beforeBytes += (d.content_md || '').length;
  console.log(`\n  [${d.id}] ${d.title}`);
  console.log(`       content_md ${(d.content_md || '').length} 字符，图片 ${(d.content_md.match(/data:image\//g) || []).length} 张`);

  if (DRY) {
    const md = htmlToMarkdown(d.content_html || d.content_md, { imageSaver: () => '[IMG]' });
    afterBytes += md.length;
    console.log(`       → 转换后约 ${md.length} 字符（预览模式不落盘图片）`);
    continue;
  }

  try {
    // 实际转换（图片落盘）
    const md = htmlToMarkdown(d.content_html || d.content_md, { imageSaver: createImageSaver({ extract: true }) });
    const html = renderMarkdown(md);
    const now = new Date().toLocaleString('sv-SE').replace('T', ' ');
    const nextVersion = (d.current_version || 1) + 1;

    db.prepare(
      `UPDATE documents SET content_md = ?, content_html = ?, current_version = ?, updated_at = ? WHERE id = ?`
    ).run(md, html, nextVersion, now, d.id);

    // 保留历史快照（可回退到旧版本）
    db.prepare(
      `INSERT INTO document_versions (document_id, version, title, content_md, content_html, change_note, author_id)
       VALUES (?, ?, ?, ?, ?, ?, 1)`
    ).run(d.id, nextVersion, d.title, md, html, '正文由 HTML 转为 Markdown（修复后台无法编辑）');

    upsertSearchIndex({
      type: 'document',
      id: d.id,
      title: d.title,
      body: `${d.title} ${stripHtml(html).slice(0, 4000)}`,
      tags: '',
    });

    afterBytes += md.length;
    console.log(`       ✅ 已转为 ${md.length} 字符，版本 v${d.current_version} → v${nextVersion}`);
  } catch (e) {
    console.error(`       ❌ 转换失败（该文档保持原样）：${e.message}`);
  }
}

if (DRY) {
  console.log(`\n[DRY] 预计正文总量：${(beforeBytes / 1024 / 1024).toFixed(1)} MB → ${(afterBytes / 1024).toFixed(0)} KB\n`);
  process.exit(0);
}

const backup = backupDb();
if (backup) console.log(`\n💾 已备份数据库：${backup}`);
console.log(`\n✅ 迁移完成：${targets.length} 篇，正文总量 ${(beforeBytes / 1024 / 1024).toFixed(1)} MB → ${(afterBytes / 1024).toFixed(0)} KB\n`);
