/**
 * 教程合集路由
 * ---------------------------------------------------------------
 * 合集 = 文档与视频的编排目录（可排序）。前台按合集目录顺序呈现，
 * 后台可增删条目、调整先后顺序。
 *
 * 数据模型（多态关联）：
 *   collections       合集本身（标题/封面/状态/可见性/展示顺序）
 *   collection_items  合集条目（resource_type=document|video + resource_id + sort_order）
 *   —— 文档与视频的 id 各自独立会撞车，必须用 resource_type 区分。
 *
 * 权限：合集属于内容编排，operator 可配置（与 document/video 同口径）；
 *   删除走 requireSuperAdmin 硬守卫（与文档/视频/安装包一致）。
 */
import { Router } from 'express';
import { db, logOperation, upsertSearchIndex, removeFromSearchIndex } from '../db.js';
import { requirePermission, requireSuperAdmin } from '../auth.js';
import { ok, fail, asyncRoute, slugify, paginate } from '../utils.js';
import { normalizeVisibility, visibilityFilter, checkVisibility } from '../visibility.js';

const router = Router();

const ITEM_TYPES = ['document', 'video'];
const STATUSES = new Set(['draft', 'published', 'archived']);

/** 合集条目可引用的资源类型 → 表名与标题字段 */
const RESOURCE_TABLE = {
  document: { table: 'documents', title: 'title', status: 'status' },
  video: { table: 'videos', title: 'title', status: 'status' },
};

/* --------------------------- 辅助函数 --------------------------- */

/** 读取合集条目（含资源摘要），按 sort_order 升序 */
function listItems(collectionId) {
  const items = db
    .prepare(
      `SELECT ci.id, ci.resource_type, ci.resource_id, ci.note, ci.sort_order
       FROM collection_items ci WHERE ci.collection_id = ?
       ORDER BY ci.sort_order ASC, ci.id ASC`
    )
    .all(collectionId);

  // 按类型批量取资源，避免 N+1 查询
  const docIds = items.filter((i) => i.resource_type === 'document').map((i) => i.resource_id);
  const videoIds = items.filter((i) => i.resource_type === 'video').map((i) => i.resource_id);

  const docs = docIds.length
    ? db
        .prepare(
          `SELECT d.id, d.title, d.summary, d.cover, d.status, d.view_count, d.current_version,
                  p.name AS product_name, p.icon AS product_icon
           FROM documents d LEFT JOIN products p ON p.id = d.product_id
           WHERE d.id IN (${docIds.map(() => '?').join(',')}) AND d.deleted_at IS NULL`
        )
        .all(...docIds)
    : [];
  const videos = videoIds.length
    ? db
        .prepare(
          `SELECT v.id, v.title, v.description, v.cover, v.status, v.view_count, v.duration, v.source_type,
                  p.name AS product_name, p.icon AS product_icon
           FROM videos v LEFT JOIN products p ON p.id = v.product_id
           WHERE v.id IN (${videoIds.map(() => '?').join(',')}) AND v.deleted_at IS NULL`
        )
        .all(...videoIds)
    : [];

  const docMap = new Map(docs.map((d) => [d.id, d]));
  const videoMap = new Map(videos.map((v) => [v.id, v]));

  return items.map((it) => {
    const base = {
      item_id: it.id,
      resource_type: it.resource_type,
      resource_id: it.resource_id,
      note: it.note || '',
      sort_order: it.sort_order,
    };
    if (it.resource_type === 'document') {
      const d = docMap.get(it.resource_id);
      return d ? { ...base, title: d.title, summary: d.summary || '', cover: d.cover, resource_status: d.status, view_count: d.view_count, product_name: d.product_name, product_icon: d.product_icon } : { ...base, missing: true };
    }
    const v = videoMap.get(it.resource_id);
    return v
      ? { ...base, title: v.title, summary: v.description || '', cover: v.cover, resource_status: v.status, view_count: v.view_count, duration: v.duration, source_type: v.source_type, product_name: v.product_name, product_icon: v.product_icon }
      : { ...base, missing: true };
  });
}

/** 合集 + 条目数（列表页用） */
function withItemCount(row) {
  const count = db.prepare('SELECT COUNT(*) c FROM collection_items WHERE collection_id = ?').get(row.id).c;
  return { ...row, item_count: count };
}

/* ============================ 后台：合集管理 ============================ */

/** 合集列表（含草稿） */
router.get(
  '/collections',
  requirePermission('collection'),
  asyncRoute(async (req, res) => {
    const { page, pageSize, offset } = paginate(req.query);
    const keyword = String(req.query.keyword || '').trim();
    const status = String(req.query.status || '');
    const where = ['c.deleted_at IS NULL'];
    const params = [];
    if (keyword) { where.push('c.title LIKE ?'); params.push(`%${keyword}%`); }
    if (status && STATUSES.has(status)) { where.push('c.status = ?'); params.push(status); }
    const clause = where.join(' AND ');

    const total = db.prepare(`SELECT COUNT(*) c FROM collections c WHERE ${clause}`).get(...params).c;
    const rows = db
      .prepare(
        `SELECT c.*, u.display_name AS author_name
         FROM collections c LEFT JOIN users u ON u.id = c.author_id
         WHERE ${clause} ORDER BY c.sort_order ASC, c.id DESC LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset);
    return ok(res, { list: rows.map(withItemCount), total, page, pageSize });
  })
);

/** 合集详情（含条目） */
router.get(
  '/collections/:id',
  requirePermission('collection'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM collections WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row) return fail(res, 404, 40450, '合集不存在');
    return ok(res, { ...withItemCount(row), items: listItems(id) });
  })
);

/** 创建合集 */
router.post(
  '/collections',
  requirePermission('collection'),
  asyncRoute(async (req, res) => {
    const { title, summary, cover, status = 'draft', visibility = 'public', visibility_roles } = req.body || {};
    if (!title || !String(title).trim()) return fail(res, 400, 40050, '合集标题不能为空');
    const st = STATUSES.has(status) ? status : 'draft';
    let slug = slugify(String(title).trim(), 'collection');
    if (db.prepare('SELECT id FROM collections WHERE slug = ? AND deleted_at IS NULL').get(slug)) {
      slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
    }
    const vis = normalizeVisibility(visibility, visibility_roles);
    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) n FROM collections').get().n;
    const now = new Date().toLocaleString('sv-SE').replace('T', ' ');
    const info = db
      .prepare(
        `INSERT INTO collections (title, slug, summary, cover, status, visibility, visibility_roles,
                                  sort_order, author_id, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        String(title).trim(), slug, summary || null, cover || null, st,
        vis.visibility, vis.visibilityRoles, maxOrder + 1, req.user.id,
        st === 'published' ? now : null
      );
    const id = Number(info.lastInsertRowid);
    logOperation(req, 'create', 'collection', id, `创建合集 ${title}`);
    return ok(res, db.prepare('SELECT * FROM collections WHERE id = ?').get(id), '合集已创建');
  })
);

/** 更新合集基本信息 */
router.put(
  '/collections/:id',
  requirePermission('collection'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM collections WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row) return fail(res, 404, 40450, '合集不存在');
    const { title, summary, cover, status, visibility, visibility_roles, sort_order } = req.body || {};
    const newTitle = title !== undefined ? String(title).trim() : row.title;
    if (!newTitle) return fail(res, 400, 40050, '合集标题不能为空');
    const st = status !== undefined ? (STATUSES.has(status) ? status : row.status) : row.status;
    const vis = normalizeVisibility(visibility ?? row.visibility, visibility_roles ?? row.visibility_roles);
    const now = new Date().toLocaleString('sv-SE').replace('T', ' ');
    db.prepare(
      `UPDATE collections SET title = ?, summary = ?, cover = ?, status = ?, visibility = ?,
              visibility_roles = ?, sort_order = ?,
              published_at = CASE WHEN ? = 'published' AND published_at IS NULL THEN ? ELSE published_at END,
              updated_at = ? WHERE id = ?`
    ).run(
      newTitle,
      summary === undefined ? row.summary : summary,
      cover === undefined ? row.cover : cover,
      st, vis.visibility, vis.visibilityRoles,
      sort_order === undefined ? row.sort_order : Number(sort_order) || 0,
      st, now, now, id
    );
    logOperation(req, 'update', 'collection', id, `更新合集 ${newTitle}`);
    return ok(res, db.prepare('SELECT * FROM collections WHERE id = ?').get(id), '合集已更新');
  })
);

/** 删除合集（软删除，同时移除条目）——仅超级管理员 */
router.delete(
  '/collections/:id',
  requireSuperAdmin(),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM collections WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row) return fail(res, 404, 40450, '合集不存在');
    db.prepare("UPDATE collections SET deleted_at = datetime('now','localtime') WHERE id = ?").run(id);
    db.prepare('DELETE FROM collection_items WHERE collection_id = ?').run(id);
    removeFromSearchIndex('collection', id);
    logOperation(req, 'delete', 'collection', id, `删除合集 ${row.title}`);
    return ok(res, null, '合集已删除');
  })
);

/* --------------------------- 条目管理 --------------------------- */

/** 添加条目（支持批量；同一资源不重复添加） */
router.post(
  '/collections/:id/items',
  requirePermission('collection'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM collections WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row) return fail(res, 404, 40450, '合集不存在');

    const raw = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!raw.length) return fail(res, 400, 40051, '请选择要加入的内容');

    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) n FROM collection_items WHERE collection_id = ?').get(id).n;
    let order = maxOrder;
    let added = 0;
    let skipped = 0;
    const now = new Date().toLocaleString('sv-SE').replace('T', ' ');

    for (const it of raw) {
      const type = String(it?.resource_type || '');
      const rid = Number(it?.resource_id);
      if (!ITEM_TYPES.includes(type) || !Number.isInteger(rid) || rid <= 0) { skipped++; continue; }
      const t = RESOURCE_TABLE[type];
      const exists = db.prepare(`SELECT id FROM ${t.table} WHERE id = ? AND deleted_at IS NULL`).get(rid);
      if (!exists) { skipped++; continue; }
      const dup = db
        .prepare('SELECT id FROM collection_items WHERE collection_id = ? AND resource_type = ? AND resource_id = ?')
        .get(id, type, rid);
      if (dup) { skipped++; continue; }
      order += 1;
      db.prepare(
        `INSERT INTO collection_items (collection_id, resource_type, resource_id, note, sort_order)
         VALUES (?, ?, ?, ?, ?)`
      ).run(id, type, rid, it?.note || null, order);
      added++;
    }
    db.prepare("UPDATE collections SET updated_at = ? WHERE id = ?").run(now, id);
    logOperation(req, 'add_items', 'collection', id, `合集「${row.title}」添加 ${added} 个条目`);
    return ok(res, { added, skipped, items: listItems(id) }, `已添加 ${added} 个条目${skipped ? `，跳过 ${skipped} 个` : ''}`);
  })
);

/** 批量重排条目（传有序的 item_id 数组） */
router.put(
  '/collections/:id/items/order',
  requirePermission('collection'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM collections WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row) return fail(res, 404, 40450, '合集不存在');
    const order = Array.isArray(req.body?.item_ids) ? req.body.item_ids.map(Number) : [];
    if (!order.length) return fail(res, 400, 40052, '缺少排序数据');

    const owned = new Set(
      db.prepare('SELECT id FROM collection_items WHERE collection_id = ?').all(id).map((r) => r.id)
    );
    const now = new Date().toLocaleString('sv-SE').replace('T', ' ');
    let seq = 0;
    for (const itemId of order) {
      if (!owned.has(itemId)) continue;
      seq += 1;
      db.prepare("UPDATE collection_items SET sort_order = ?, updated_at = ? WHERE id = ?").run(seq, now, itemId);
    }
    // 未在提交列表中的条目排到末尾，保持相对次序
    const rest = db
      .prepare('SELECT id FROM collection_items WHERE collection_id = ? ORDER BY sort_order ASC, id ASC')
      .all(id)
      .filter((r) => !order.includes(r.id));
    seq += 1;
    for (const r of rest) {
      db.prepare("UPDATE collection_items SET sort_order = ?, updated_at = ? WHERE id = ?").run(seq, now, r.id);
      seq += 1;
    }
    db.prepare("UPDATE collections SET updated_at = ? WHERE id = ?").run(now, id);
    logOperation(req, 'reorder', 'collection', id, `重排合集「${row.title}」条目顺序`);
    return ok(res, { items: listItems(id) }, '顺序已保存');
  })
);

/** 移除单个条目 */
router.delete(
  '/collections/:id/items/:itemId',
  requirePermission('collection'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const itemId = Number(req.params.itemId);
    const row = db.prepare('SELECT * FROM collections WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row) return fail(res, 404, 40450, '合集不存在');
    const item = db.prepare('SELECT * FROM collection_items WHERE id = ? AND collection_id = ?').get(itemId, id);
    if (!item) return fail(res, 404, 40451, '条目不存在');
    db.prepare('DELETE FROM collection_items WHERE id = ?').run(itemId);
    // 重排剩余条目，保持连续序号
    const rest = db
      .prepare('SELECT id FROM collection_items WHERE collection_id = ? ORDER BY sort_order ASC, id ASC')
      .all(id);
    const now = new Date().toLocaleString('sv-SE').replace('T', ' ');
    rest.forEach((r, i) => {
      db.prepare('UPDATE collection_items SET sort_order = ? WHERE id = ?').run(i + 1, r.id);
    });
    db.prepare('UPDATE collections SET updated_at = ? WHERE id = ?').run(now, id);
    logOperation(req, 'remove_item', 'collection', id, `合集「${row.title}」移除条目 #${itemId}`);
    return ok(res, { items: listItems(id) }, '条目已移除');
  })
);

/** 可加入合集的资源清单（后台选择器用） */
router.get(
  '/collections-resources/list',
  requirePermission('collection'),
  asyncRoute(async (req, res) => {
    const keyword = String(req.query.keyword || '').trim();
    const type = String(req.query.resource_type || '');
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const out = [];
    if (!type || type === 'document') {
      const rows = db
        .prepare(
          `SELECT d.id, d.title, d.summary, d.status, d.product_id, p.name AS product_name
           FROM documents d LEFT JOIN products p ON p.id = d.product_id
           WHERE d.deleted_at IS NULL ${keyword ? 'AND d.title LIKE ?' : ''}
           ORDER BY d.updated_at DESC LIMIT ?`
        )
        .all(...(keyword ? [`%${keyword}%`] : []), limit);
      rows.forEach((r) => out.push({ resource_type: 'document', ...r }));
    }
    if (!type || type === 'video') {
      const rows = db
        .prepare(
          `SELECT v.id, v.title, v.description AS summary, v.status, v.product_id, v.source_type, p.name AS product_name
           FROM videos v LEFT JOIN products p ON p.id = v.product_id
           WHERE v.deleted_at IS NULL ${keyword ? 'AND v.title LIKE ?' : ''}
           ORDER BY v.updated_at DESC LIMIT ?`
        )
        .all(...(keyword ? [`%${keyword}%`] : []), limit);
      rows.forEach((r) => out.push({ resource_type: 'video', ...r }));
    }
    return ok(res, { list: out });
  })
);

/* ============================ 门户：合集读取 ============================ */

/** 合集列表（仅已发布，按展示顺序） */
router.get(
  '/portal/collections',
  asyncRoute(async (req, res) => {
    const { page, pageSize, offset } = paginate(req.query);
    const where = ["c.deleted_at IS NULL", "c.status = 'published'"];
    const params = [];
    // 可见范围过滤：匿名只见 public，登录用户按 F-25 命中 login_required / role
    const vf = visibilityFilter('c', req.user);
    where.push(vf.clause);
    params.push(...vf.params);
    const clause = where.join(' AND ');

    const total = db.prepare(`SELECT COUNT(*) c FROM collections c WHERE ${clause}`).get(...params).c;
    const rows = db
      .prepare(
        `SELECT c.id, c.title, c.slug, c.summary, c.cover, c.updated_at, c.sort_order
         FROM collections c WHERE ${clause}
         ORDER BY c.sort_order ASC, c.id DESC LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset);
    const list = rows.map((r) => withItemCount(r));
    return ok(res, { list, total, page, pageSize });
  })
);

/** 合集详情（按配置顺序返回条目） */
router.get(
  '/portal/collections/:id',
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db
      .prepare("SELECT * FROM collections WHERE id = ? AND deleted_at IS NULL AND status = 'published'")
      .get(id);
    if (!row) return fail(res, 404, 40450, '合集不存在或未发布');
    const vis = checkVisibility(row, req.user);
    if (!vis.allowed) {
      return fail(res, vis.status, vis.code, vis.message, { needLogin: vis.needLogin || false });
    }
    return ok(res, { ...withItemCount(row), items: listItems(id) });
  })
);

export default router;
