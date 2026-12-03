/**
 * 一次性数据修复：清除导入文档正文顶部的「> 由 xxx 导入」来源注释。
 *
 * 背景：历史导入端点把来源文件名拼进 content_md 首行，门户详情渲染 content_md
 * 时该行以引用块形式出现在正文顶部（用户明确要求删除）。文件名仍可在操作日志追溯。
 *
 * 安全性：只匹配「以 > 由 开头、以 导入 结尾、后跟换行」的首行，且仅处理能
 * 明确识别的记录；不清任何图片/正文。默认 dry-run，加 --apply 才写库。
 */
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const dbPath = resolve(__dirname, '..', 'data', 'release-hub.db');
if (!existsSync(dbPath)) { console.error('数据库不存在'); process.exit(1); }

const APPLY = process.argv.includes('--apply');
const db = new DatabaseSync(dbPath);

// 前缀正则：行首 > 由 <任意非换行> 导入 + 行尾换行（兼容 \r\n）
const PREFIX = /^> 由 [^\r\n]* 导入\r?\n\r?\n?/;
const PREFIX_SQL = '> 由%';

const docs = db.prepare(`SELECT id, title, content_md FROM documents WHERE content_md LIKE ?`).all(PREFIX_SQL);
const vers = db.prepare(`SELECT id, document_id, version, content_md FROM document_versions WHERE content_md LIKE ?`).all(PREFIX_SQL);

console.log(`待清理：文档 ${docs.length} 条，版本快照 ${vers.length} 条${APPLY ? '（APPLY 写库）' : '（DRY RUN）'}\n`);

function clean(md) {
  return PREFIX.test(md) ? md.replace(PREFIX, '') : null;
}

let docOk = 0, docSkip = 0, verOk = 0, verSkip = 0;
const updateDoc = db.prepare('UPDATE documents SET content_md = ? WHERE id = ? AND content_md = ?');
const updateVer = db.prepare('UPDATE document_versions SET content_md = ? WHERE id = ? AND content_md = ?');

for (const d of docs) {
  const next = clean(d.content_md);
  if (!next) { docSkip++; console.log(`  ⏭️ 文档 ${d.id} ${d.title}：前缀格式不符，跳过`); continue; }
  if (APPLY) {
    const r = updateDoc.run(next, d.id, d.content_md);
    if (r.changes !== 1) throw new Error(`文档 ${d.id} 更新冲突`);
    // content_html 本来就是 mammoth 的纯净输出，不含前缀；但保险起见同步核对
  }
  docOk++;
  console.log(`  ✅ 文档 ${d.id} ${d.title}：去掉 ${d.content_md.length - next.length} 字符`);
}
for (const v of vers) {
  const next = clean(v.content_md);
  if (!next) { verSkip++; continue; }
  if (APPLY) {
    const r = updateVer.run(next, v.id, v.content_md);
    if (r.changes !== 1) throw new Error(`版本 ${v.id} 更新冲突`);
  }
  verOk++;
}

console.log(`\n结果：文档清理 ${docOk} 跳过 ${docSkip}；版本清理 ${verOk} 跳过 ${verSkip}`);
if (!APPLY) console.log('这是 DRY RUN。确认无误后加 --apply 写库。');

// content_html 校验：不应含来源前缀（它来自 mammoth 纯净输出）
const htmlBad = db.prepare(`SELECT COUNT(*) n FROM documents WHERE content_html LIKE '%> 由%导入%'`).get().n;
console.log(`content_html 含前缀的记录：${htmlBad}（应为 0）`);
