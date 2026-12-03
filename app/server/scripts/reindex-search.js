/**
 * 检索索引重建：按当前分词规则重建 search_index 与 search_terms
 *
 * 使用场景：
 *  1. 分词规则变更后（如新增单字索引）需重建；
 *  2. 检索结果异常、索引与源数据漂移时的修复手段；
 *  3. 运维保障方案中的「检索索引一致性」故障处置动作。
 *
 * 用法：node scripts/reindex-search.js [--dry-run]
 */
import { db } from '../src/db.js';
import { upsertSearchIndex, removeFromSearchIndex } from '../src/repo/searchRepo.js';

const dryRun = process.argv.includes('--dry-run');

console.log('[reindex] 开始重建检索索引…');

const documents = db.prepare('SELECT id, title, summary, content_md, content_html FROM documents WHERE deleted_at IS NULL').all();
const videos = db.prepare('SELECT id, title, description FROM videos WHERE deleted_at IS NULL').all();
const packages = db.prepare('SELECT id, name, version, description, platform, channel FROM packages WHERE deleted_at IS NULL').all();

console.log(`[reindex] 待处理：文档 ${documents.length} · 视频 ${videos.length} · 安装包 ${packages.length}`);

if (dryRun) {
  console.log('[reindex] --dry-run 模式，未写入');
  process.exit(0);
}

// 清空索引
db.exec('DELETE FROM search_index;');
db.exec('DELETE FROM search_terms;');
console.log('[reindex] 旧索引已清空');

let n = 0;
for (const d of documents) {
  upsertSearchIndex({
    type: 'document',
    id: d.id,
    title: d.title,
    body: `${d.summary || ''} ${d.content_md || ''}`.slice(0, 4000),
    tags: '',
  });
  n++;
}
for (const v of videos) {
  upsertSearchIndex({ type: 'video', id: v.id, title: v.title, body: v.description || '', tags: 'embed' });
  n++;
}
for (const p of packages) {
  upsertSearchIndex({
    type: 'package',
    id: p.id,
    title: `${p.name} ${p.version}`,
    body: p.description || '',
    tags: `${p.platform} ${p.channel}`,
  });
  n++;
}

// 清理已删除资源的残留索引
for (const t of ['document', 'video', 'package']) {
  const table = t === 'document' ? 'documents' : t === 'video' ? 'videos' : 'packages';
  const ids = db.prepare(`SELECT id FROM ${table} WHERE deleted_at IS NOT NULL`).all();
  for (const row of ids) removeFromSearchIndex(t, row.id);
  if (ids.length) console.log(`[reindex] 清理已删除${t}残留索引 ${ids.length} 条`);
}

const idxCount = db.prepare('SELECT COUNT(*) c FROM search_index').get().c;
const termCount = db.prepare('SELECT COUNT(*) c FROM search_terms').get().c;
console.log(`[reindex] 完成 ✅ 写入 ${n} 条资源 · search_index ${idxCount} 行 · search_terms ${termCount} 行`);
process.exit(0);
