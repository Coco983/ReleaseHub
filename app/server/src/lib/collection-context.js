/**
 * 资源 → 所属合集上下文（详情页左侧目录用）
 * ---------------------------------------------------------------
 * 用途：打开一篇文档或一个视频时，若它属于某个合集，详情页左侧展示
 *      该合集内的其他内容，供访客按目录顺序继续学习。
 *
 * 安全要点（对齐 F-25 口径）：
 *   合集条目里可能混入「登录可见 / 角色可见」的受限资源。目录一旦把它们
 *   的标题漏出来，就等于绕过了列表页的可见性过滤——所以这里必须对
 *   **每一条条目**单独做可见性判定，无权访问的一律不返回。
 *
 * 另���：只返回已发布（published）的合集，草稿合集对门户不可见。
 */
import { db } from '../db.js';
import { visibilityFilter } from '../visibility.js';

/** 资源类型 → 表名 / 标题字段 / 摘要字段 */
const RESOURCE = {
  document: { table: 'documents', title: 'title', summary: 'summary' },
  video: { table: 'videos', title: 'title', summary: 'description' },
};

/**
 * 取某个合集内「访客可见」的条目（按 sort_order 升序）。
 * @param {number} collectionId
 * @param {object} user 当前访客（可为匿名）
 */
function visibleItems(collectionId, user) {
  const items = db
    .prepare(
      `SELECT ci.id AS item_id, ci.resource_type, ci.resource_id, ci.note, ci.sort_order
       FROM collection_items ci WHERE ci.collection_id = ?
       ORDER BY ci.sort_order ASC, ci.id ASC`
    )
    .all(collectionId);

  const out = [];

  // 文档条目
  const docIds = items.filter((i) => i.resource_type === 'document').map((i) => i.resource_id);
  if (docIds.length) {
    const vf = visibilityFilter('d', user);
    const rows = db
      .prepare(
        `SELECT d.id, d.title, d.summary, d.view_count, d.status
         FROM documents d
         WHERE d.id IN (${docIds.map(() => '?').join(',')})
           AND d.deleted_at IS NULL AND d.status = 'published' AND ${vf.clause}`
      )
      .all(...docIds, ...vf.params);
    const map = new Map(rows.map((r) => [r.id, r]));
    for (const it of items.filter((i) => i.resource_type === 'document')) {
      const d = map.get(it.resource_id);
      if (!d) continue; // 无权访问或已下架 → 不在目录中暴露
      out.push({
        item_id: it.item_id,
        resource_type: 'document',
        resource_id: d.id,
        title: d.title,
        summary: d.summary || '',
        view_count: d.view_count || 0,
        note: it.note || '',
        sort_order: it.sort_order,
      });
    }
  }

  // 视频条目
  const videoIds = items.filter((i) => i.resource_type === 'video').map((i) => i.resource_id);
  if (videoIds.length) {
    const vf = visibilityFilter('v', user);
    const rows = db
      .prepare(
        `SELECT v.id, v.title, v.description, v.view_count, v.status, v.duration, v.source_type
         FROM videos v
         WHERE v.id IN (${videoIds.map(() => '?').join(',')})
           AND v.deleted_at IS NULL AND v.status = 'published' AND ${vf.clause}`
      )
      .all(...videoIds, ...vf.params);
    const map = new Map(rows.map((r) => [r.id, r]));
    for (const it of items.filter((i) => i.resource_type === 'video')) {
      const v = map.get(it.resource_id);
      if (!v) continue;
      out.push({
        item_id: it.item_id,
        resource_type: 'video',
        resource_id: v.id,
        title: v.title,
        summary: v.description || '',
        view_count: v.view_count || 0,
        duration: v.duration || 0,
        source_type: v.source_type,
        note: it.note || '',
        sort_order: it.sort_order,
      });
    }
  }

  return out.sort((a, b) => a.sort_order - b.sort_order);
}

/**
 * 取某资源所属的合集上下文。
 * @param {'document'|'video'} resourceType
 * @param {number} resourceId
 * @param {object} user 当前访客（可为匿名）
 * @returns {Array<{id,title,summary,items:Array}>} 所属合集列表（可能为空）
 */
export function collectionContext(resourceType, resourceId, user) {
  if (!RESOURCE[resourceType]) return [];
  const rows = db
    .prepare(
      `SELECT c.id, c.title, c.summary, c.sort_order
       FROM collections c
       JOIN collection_items ci ON ci.collection_id = c.id
       WHERE ci.resource_type = ? AND ci.resource_id = ?
         AND c.deleted_at IS NULL AND c.status = 'published'
       ORDER BY c.sort_order ASC, c.id ASC`
    )
    .all(resourceType, resourceId);
  if (!rows.length) return [];
  return rows.map((c) => ({
    id: c.id,
    title: c.title,
    summary: c.summary || '',
    items: visibleItems(c.id, user),
  }));
}
