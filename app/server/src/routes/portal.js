/**
 * 用户门户路由（消费端，公开可读）
 *
 * 设计约定（用户反馈「普通用户访问无需验证登录」后确立）：
 *   1. 门户只依赖 /api/v1/portal/* 前缀的接口，**不得复用后台管理接口**。
 *      后台 /products、/categories、/videos/:id 等按 CR-002 权限矩阵需鉴权，
 *      门户若调用它们，匿名访客会拿到 401 → 筛选器空白 / 视频打不开。
 *   2. /portal/* 一律不挂 requireAuth / requirePermission；
 *      单条资源用 checkVisibility 做 F-25 服务端强校验。
 *   3. 门户响应只返回消费端所需字段，不暴露 file_path 等内部路径。
 */
import { Router } from 'express';
import { db, logAccess } from '../db.js';
import { ok, fail, failWith, asyncRoute, paginate, formatBytes } from '../utils.js';
import { visibilityFilter, checkVisibility } from '../visibility.js';
import { collectionContext as getCollectionContext } from '../lib/collection-context.js';

const router = Router();

/**
 * 可见范围过滤 + 按产品聚合计数。
 * 首页四个板块统一走 visibilityFilter：匿名只见 public，
 * 登录用户按 F-25 命中 login_required / role，避免首页与列表口径不一致。
 */
function scopedCounts(table, alias, vf, statusClause) {
  const rows = db
    .prepare(
      `SELECT ${alias}.product_id AS id, COUNT(*) AS c
       FROM ${table} ${alias}
       WHERE ${alias}.deleted_at IS NULL AND ${statusClause} AND ${vf.clause}
       GROUP BY ${alias}.product_id`
    )
    .all(...vf.params);
  const map = new Map(rows.map((r) => [Number(r.id), Number(r.c)]));
  return {
    map,
    total: rows.reduce((s, r) => s + Number(r.c), 0),
    byId: (id) => map.get(Number(id)) || 0,
  };
}

/** 门户首页聚合：产品导航 + 分类 + 最新内容 + 热门内容 + 规模统计 */
router.get(
  '/portal/home',
  asyncRoute(async (req, res) => {
    const vfD = visibilityFilter('d', req.user);
    const vfV = visibilityFilter('v', req.user);
    const vfK = visibilityFilter('k', req.user);

    const products = db
      .prepare(
        `SELECT p.id, p.code, p.name, p.description, p.icon
         FROM products p
         WHERE p.deleted_at IS NULL AND p.status = 'active'
         ORDER BY p.sort_order, p.id`
      )
      .all();

    const docs = scopedCounts('documents', 'd', vfD, "d.status = 'published'");
    const videos = scopedCounts('videos', 'v', vfV, "v.status = 'published'");
    const packages = scopedCounts('packages', 'k', vfK, "k.status IN ('release','beta')");

    const productsWithCounts = products.map((p) => ({
      ...p,
      doc_count: docs.byId(p.id),
      video_count: videos.byId(p.id),
      pkg_count: packages.byId(p.id),
    }));

    const categories = db
      .prepare(
        `SELECT c.id, c.product_id, c.parent_id, c.name, c.kind, c.sort_order,
                p.name AS product_name, p.icon AS product_icon
         FROM categories c LEFT JOIN products p ON p.id = c.product_id
         WHERE c.deleted_at IS NULL ORDER BY c.sort_order, c.id`
      )
      .all();

    const latestDocs = db
      .prepare(
        `SELECT d.id, d.title, d.summary, d.updated_at, d.view_count, d.current_version,
                d.product_id, p.name AS product_name, p.icon AS product_icon
         FROM documents d LEFT JOIN products p ON p.id = d.product_id
         WHERE d.deleted_at IS NULL AND d.status = 'published' AND ${vfD.clause}
         ORDER BY d.updated_at DESC LIMIT 8`
      )
      .all(...vfD.params);

    const latestVideos = db
      .prepare(
        `SELECT v.id, v.title, v.description, v.cover, v.duration, v.view_count, v.updated_at,
                v.product_id, p.name AS product_name, p.icon AS product_icon
         FROM videos v LEFT JOIN products p ON p.id = v.product_id
         WHERE v.deleted_at IS NULL AND v.status = 'published' AND ${vfV.clause}
         ORDER BY v.updated_at DESC, v.created_at DESC LIMIT 6`
      )
      .all(...vfV.params);

    const latestPackages = db
      .prepare(
        `SELECT k.id, k.name, k.version, k.platform, k.channel, k.file_size, k.download_count, k.published_at,
                k.product_id, p.name AS product_name, p.icon AS product_icon
         FROM packages k LEFT JOIN products p ON p.id = k.product_id
         WHERE k.deleted_at IS NULL AND k.status IN ('release','beta') AND ${vfK.clause}
         ORDER BY k.published_at DESC LIMIT 8`
      )
      .all(...vfK.params);

    const hotDocs = db
      .prepare(
        `SELECT d.id, d.title, d.view_count, p.name AS product_name FROM documents d
         LEFT JOIN products p ON p.id = d.product_id
         WHERE d.deleted_at IS NULL AND d.status = 'published' AND ${vfD.clause}
         ORDER BY d.view_count DESC LIMIT 5`
      )
      .all(...vfD.params);

    return ok(res, {
      products: productsWithCounts,
      categories,
      latestDocs,
      latestVideos,
      latestPackages: latestPackages.map((p) => ({ ...p, file_size_text: formatBytes(p.file_size) })),
      hotDocs,
      stats: {
        products: productsWithCounts.length,
        documents: docs.total,
        videos: videos.total,
        packages: packages.total,
      },
    });
  })
);

/** 门户产品导航（公开）：只返回消费端需要的字段 */
router.get(
  '/portal/products',
  asyncRoute(async (_req, res) => {
    const rows = db
      .prepare(
        `SELECT p.id, p.code, p.name, p.description, p.icon
         FROM products p
         WHERE p.deleted_at IS NULL AND p.status = 'active'
         ORDER BY p.sort_order, p.id`
      )
      .all();
    return ok(res, rows);
  })
);

/** 门户分类（公开） */
router.get(
  '/portal/categories',
  asyncRoute(async (req, res) => {
    const { product_id, kind } = req.query;
    const where = ['c.deleted_at IS NULL'];
    const params = [];
    if (product_id) { where.push('c.product_id = ?'); params.push(Number(product_id)); }
    if (kind) { where.push('c.kind = ?'); params.push(String(kind)); }
    const rows = db
      .prepare(
        `SELECT c.id, c.product_id, c.parent_id, c.name, c.kind, c.sort_order,
                p.name AS product_name, p.icon AS product_icon
         FROM categories c LEFT JOIN products p ON p.id = c.product_id
         WHERE ${where.join(' AND ')} ORDER BY c.sort_order, c.id`
      )
      .all(...params);
    return ok(res, rows);
  })
);

/** 门户文档列表（仅已发布） */
router.get(
  '/portal/documents',
  asyncRoute(async (req, res) => {
    const { product_id, category_id, keyword } = req.query;
    const { page, pageSize, offset } = paginate(req.query);
    const where = ["d.deleted_at IS NULL", "d.status = 'published'"];
    const params = [];
    const vf = visibilityFilter('d', req.user);
    where.push(vf.clause);
    params.push(...vf.params);
    if (product_id) { where.push('d.product_id = ?'); params.push(Number(product_id)); }
    if (category_id) { where.push('d.category_id = ?'); params.push(Number(category_id)); }
    if (keyword) { where.push('(d.title LIKE ? OR d.summary LIKE ?)'); params.push(`%${keyword}%`, `%${keyword}%`); }
    const clause = where.join(' AND ');

    const total = db.prepare(`SELECT COUNT(*) c FROM documents d WHERE ${clause}`).get(...params).c;
    const list = db
      .prepare(
        `SELECT d.id, d.title, d.summary, d.cover, d.status, d.updated_at, d.view_count,
                p.name AS product_name, p.icon AS product_icon, c.name AS category_name
         FROM documents d LEFT JOIN products p ON p.id = d.product_id LEFT JOIN categories c ON c.id = d.category_id
         WHERE ${clause} ORDER BY d.sort_order, d.updated_at DESC LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset);
    return ok(res, { list, total, page, pageSize });
  })
);

/** 门户视频列表 */
router.get(
  '/portal/videos',
  asyncRoute(async (req, res) => {
    const { product_id, keyword } = req.query;
    const { page, pageSize, offset } = paginate(req.query);
    const where = ["v.deleted_at IS NULL", "v.status = 'published'"];
    const params = [];
    const vf = visibilityFilter('v', req.user);
    where.push(vf.clause);
    params.push(...vf.params);
    if (product_id) { where.push('v.product_id = ?'); params.push(Number(product_id)); }
    if (keyword) { where.push('(v.title LIKE ? OR v.description LIKE ?)'); params.push(`%${keyword}%`, `%${keyword}%`); }
    const clause = where.join(' AND ');

    const total = db.prepare(`SELECT COUNT(*) c FROM videos v WHERE ${clause}`).get(...params).c;
    const list = db
      .prepare(
        `SELECT v.id, v.title, v.description, v.cover, v.duration, v.view_count, v.source_type,
                v.created_at, v.updated_at,
                p.name AS product_name, p.icon AS product_icon
         FROM videos v LEFT JOIN products p ON p.id = v.product_id
         WHERE ${clause} ORDER BY v.updated_at DESC, v.created_at DESC LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset);
    return ok(res, { list, total, page, pageSize });
  })
);

/** 门户安装包列表 */
router.get(
  '/portal/packages',
  asyncRoute(async (req, res) => {
    const { product_id, platform, keyword } = req.query;
    const { page, pageSize, offset } = paginate(req.query);
    const where = ["k.deleted_at IS NULL", "k.status IN ('release','beta')"];
    const params = [];
    const vf = visibilityFilter('k', req.user);
    where.push(vf.clause);
    params.push(...vf.params);
    if (product_id) { where.push('k.product_id = ?'); params.push(Number(product_id)); }
    if (platform) { where.push('k.platform = ?'); params.push(String(platform)); }
    if (keyword) { where.push('(k.name LIKE ? OR k.version LIKE ?)'); params.push(`%${keyword}%`, `%${keyword}%`); }
    const clause = where.join(' AND ');

    const total = db.prepare(`SELECT COUNT(*) c FROM packages k WHERE ${clause}`).get(...params).c;
    const list = db
      .prepare(
        `SELECT k.id, k.name, k.version, k.platform, k.channel, k.status, k.file_size, k.download_count, k.published_at,
                k.require_email, k.md5, k.sha256, p.name AS product_name, p.icon AS product_icon
         FROM packages k LEFT JOIN products p ON p.id = k.product_id
         WHERE ${clause} ORDER BY k.published_at DESC LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset);
    return ok(res, { list: list.map((p) => ({ ...p, file_size_text: formatBytes(p.file_size) })), total, page, pageSize });
  })
);

/** 门户文档详情 */
router.get(
  '/portal/documents/:id',
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const doc = db
      .prepare(
        `SELECT d.*, p.name AS product_name, p.icon AS product_icon, c.name AS category_name, u.display_name AS author_name
         FROM documents d LEFT JOIN products p ON p.id = d.product_id
         LEFT JOIN categories c ON c.id = d.category_id LEFT JOIN users u ON u.id = d.author_id
         WHERE d.id = ? AND d.deleted_at IS NULL AND d.status = 'published'`
      )
      .get(id);
    if (!doc) return fail(res, 404, 40420, '文档不存在或未发布');
    const vis = checkVisibility(doc, req.user);
    if (!vis.allowed) {
      return failWith(res, vis.status, vis.code, vis.message, { needLogin: vis.needLogin || false });
    }
    db.prepare('UPDATE documents SET view_count = view_count + 1 WHERE id = ?').run(id);
    logAccess(req, 'document', id, 'view');

    const versions = db
      .prepare('SELECT version, title, change_note, created_at FROM document_versions WHERE document_id = ? ORDER BY version DESC')
      .all(id);
    // 相关文档同样受 F-25 约束，否则「列表挡住了、相关推荐却把受限文档标题漏出来」
    const vf = visibilityFilter('d2', req.user);
    const related = db
      .prepare(
        `SELECT d2.id, d2.title, d2.summary, d2.view_count FROM documents d2
         WHERE d2.product_id = ? AND d2.category_id IS ? AND d2.id != ?
           AND d2.deleted_at IS NULL AND d2.status = 'published' AND ${vf.clause}
         LIMIT 5`
      )
      .all(...[doc.product_id, doc.category_id, id], ...vf.params);

    // 所属合集上下文：详情页左侧目录（含可见性过滤，无权访问的条目不暴露）
    const collectionContext = getCollectionContext('document', id, req.user);

    return ok(res, { ...doc, versions, related, collection_context: collectionContext });
  })
);

/**
 * 门户文档历史版本（公开 + F-25 强校验）
 * 前端版本切换过去调用后台 /documents/:id/versions/:v（现已鉴权），匿名会 401。
 */
router.get(
  '/portal/documents/:id/versions/:version',
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const version = Number(req.params.version);
    const doc = db
      .prepare('SELECT id, status, visibility, visibility_roles FROM documents WHERE id = ? AND deleted_at IS NULL')
      .get(id);
    if (!doc || doc.status !== 'published') return fail(res, 404, 40420, '文档不存在或未发布');
    const vis = checkVisibility(doc, req.user);
    if (!vis.allowed) {
      return failWith(res, vis.status, vis.code, vis.message, { needLogin: vis.needLogin || false });
    }
    const row = db
      .prepare('SELECT version, title, content_md, content_html, change_note, created_at FROM document_versions WHERE document_id = ? AND version = ?')
      .get(id, version);
    if (!row) return fail(res, 404, 40421, '版本不存在');
    return ok(res, row);
  })
);

/** 门户视频详情（公开 + F-25 强校验）：匿名点开视频过去 401，现由本端点承载 */
router.get(
  '/portal/videos/:id',
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db
      .prepare(
        `SELECT v.*, p.name AS product_name, p.icon AS product_icon, c.name AS category_name,
                u.display_name AS author_name
         FROM videos v LEFT JOIN products p ON p.id = v.product_id
         LEFT JOIN categories c ON c.id = v.category_id LEFT JOIN users u ON u.id = v.author_id
         WHERE v.id = ? AND v.deleted_at IS NULL AND v.status = 'published'`
      )
      .get(id);
    if (!row) return fail(res, 404, 40440, '视频不存在或未发布');
    const vis = checkVisibility(row, req.user);
    if (!vis.allowed) {
      return failWith(res, vis.status, vis.code, vis.message, { needLogin: vis.needLogin || false });
    }

    db.prepare('UPDATE videos SET view_count = view_count + 1 WHERE id = ?').run(id);
    logAccess(req, 'video', id, 'view');
    const progress = req.user
      ? db.prepare('SELECT position FROM video_progress WHERE video_id = ? AND user_id = ?').get(id, req.user.id)
      : null;

    // 显式白名单字段：不把 file_path / hls_path / visibility_roles 等内部字段下发到门户
    return ok(res, {
      id: row.id,
      title: row.title,
      description: row.description,
      cover: row.cover,
      duration: row.duration,
      view_count: row.view_count,
      source_type: row.source_type,
      product_id: row.product_id,
      product_name: row.product_name,
      product_icon: row.product_icon,
      category_name: row.category_name,
      author_name: row.author_name,
      created_at: row.created_at,
      updated_at: row.updated_at,
      file_size_text: formatBytes(row.file_size),
      embed_code: row.embed_code || null,
      playUrl: row.source_type === 'upload' && row.file_path ? `/api/v1/videos/${id}/stream` : null,
      hlsUrl: row.hls_path ? `/api/v1/videos/${id}/hls/index.m3u8` : null,
      progress: progress?.position || 0,
      // 所属合集上下文：详情页左侧目录（含可见性过滤）
      collection_context: getCollectionContext('video', id, req.user),
    });
  })
);

export default router;
