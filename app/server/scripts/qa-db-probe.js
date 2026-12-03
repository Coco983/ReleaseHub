/**
 * 只读数据库探针（QA 专用，不修改业务数据）
 * 用法：node scripts/qa-db-probe.js [dbPath]
 */
import { DatabaseSync } from 'node:sqlite';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertWritableTarget, resolveDbPath } from './lib/db-guard.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB = process.argv[2] || join(__dirname, '..', 'data', 'release-hub.db');
const db = new DatabaseSync(DB, { readOnly: true });

const q = (sql, ...p) => db.prepare(sql).all(...p);
const one = (sql, ...p) => db.prepare(sql).get(...p);

console.log('=== DB:', DB);
console.log('--- 表行数 ---');
for (const t of ['users', 'products', 'categories', 'documents', 'document_versions', 'videos', 'packages', 'search_index', 'search_terms', 'operation_logs', 'access_logs', 'upload_sessions', 'download_tokens', 'settings']) {
  try {
    console.log(`  ${t.padEnd(20)} ${one(`SELECT COUNT(*) c FROM ${t}`).c}`);
  } catch (e) {
    console.log(`  ${t.padEnd(20)} ERR ${e.message}`);
  }
}

console.log('\n--- search_terms 词元形态 ---');
console.log('  单字词元 length=1 :', one('SELECT COUNT(*) c FROM search_terms WHERE length(term)=1').c);
console.log('  双字词元 length=2 :', one('SELECT COUNT(*) c FROM search_terms WHERE length(term)=2').c);
console.log('  其他             :', one('SELECT COUNT(*) c FROM search_terms WHERE length(term)>2').c);
console.log('  样例:', q('SELECT DISTINCT term FROM search_terms LIMIT 12').map((r) => r.term).join(' '));

console.log('\n--- 单字召回验证（R-S3-1）---');
for (const ch of ['视', '配', '升', '安', '装']) {
  const t = one('SELECT COUNT(*) c FROM search_terms WHERE term = ?', ch).c;
  const like = one("SELECT COUNT(*) c FROM search_index WHERE title LIKE ? OR body LIKE ?", `%${ch}%`, `%${ch}%`).c;
  console.log(`  「${ch}」 倒排表命中=${t}  LIKE命中=${like}`);
}

console.log('\n--- 2 字中文召回验证（R-S1/F-02-R1）---');
for (const kw of ['安装', '下载', '文档', '配置', '教程']) {
  const t = one('SELECT COUNT(DISTINCT resource_id) c FROM search_terms WHERE term = ?', kw).c;
  const like = one("SELECT COUNT(*) c FROM search_index WHERE title LIKE ? OR body LIKE ?", `%${kw}%`, `%${kw}%`).c;
  console.log(`  「${kw}」 倒排表命中=${t}  LIKE命中=${like}`);
}

console.log('\n--- FTS5 trigram 原生行为（直连验证）---');
for (const kw of ['安装', '安装包', '下载步骤', '配置文件', 'install', 'install(']) {
  let m = 'ERR';
  try {
    m = db.prepare('SELECT COUNT(*) c FROM search_index WHERE search_index MATCH ?').get(`"${kw.replace(/"/g, '""')}"`).c;
  } catch (e) {
    m = `THROW: ${e.message}`;
  }
  let raw = 'ERR';
  try {
    raw = db.prepare('SELECT COUNT(*) c FROM search_index WHERE search_index MATCH ?').get(kw).c;
  } catch (e) {
    raw = `THROW: ${e.message}`;
  }
  const like = one("SELECT COUNT(*) c FROM search_index WHERE title LIKE ? OR body LIKE ?", `%${kw}%`, `%${kw}%`).c;
  console.log(`  「${kw}」 转义MATCH=${m}  原始MATCH=${raw}  LIKE=${like}`);
}

console.log('\n--- FTS5 未转义特殊字符抛错验证（R-S3-2）---');
for (const kw of ['install(', '"安装', '安装 AND', '-', '*', 'a OR b']) {
  let r;
  try {
    r = `MATCH OK, count=${db.prepare('SELECT COUNT(*) c FROM search_index WHERE search_index MATCH ?').get(kw).c}`;
  } catch (e) {
    r = `THROW: ${e.message}`;
  }
  console.log(`  「${kw}」 -> ${r}`);
}

console.log('\n--- 中文高亮是否切碎（F-02-R2）---');
for (const kw of ['安装包', '下载步骤']) {
  try {
    const rows = db
      .prepare(
        `SELECT title, snippet(search_index, 3, '<em>', '</em>', '…', 24) s FROM search_index WHERE search_index MATCH ? LIMIT 3`
      )
      .all(`"${kw}"`);
    console.log(`  「${kw}」`);
    rows.forEach((r) => console.log(`     title="${r.title}"\n     snippet="${r.s}"`));
    if (!rows.length) console.log('     (无命中)');
  } catch (e) {
    console.log(`  「${kw}」 THROW ${e.message}`);
  }
}

console.log('\n--- packages 状态分布 ---');
console.log(q('SELECT status, COUNT(*) c FROM packages GROUP BY status'));
console.log('--- users 角色 ---');
console.log(q('SELECT id,username,role,status FROM users'));
console.log('--- 越权数据检查：能否读到他人资源 ---');
console.log('  documents.author_id 分布:', q('SELECT author_id, COUNT(*) c FROM documents GROUP BY author_id'));

db.close();
