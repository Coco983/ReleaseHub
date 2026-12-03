/**
 * 产品 / 分类 / 版本管理路由
 * 包含 PRD 要求的自动升级 API：GET /api/v1/products/:id/latest
 */
import { Router } from 'express';
import { db, logOperation, upsertSearchIndex, removeFromSearchIndex } from '../db.js';
import { requireAuth, requirePermission } from '../auth.js';
import {
  ok, fail, failWith, asyncRoute, slugify, parseSemver, compareSemver, isDowngrade,
  normalizePlatform, normalizeChannel, signDownload, ERR,
} from '../utils.js';

const router = Router();

/* ----------------------------- 产品 ----------------------------- */
router.get(
  '/products',
  requirePermission('product'),
  asyncRoute(async (req, res) => {
    const rows = db
      .prepare(
        `SELECT p.*,
                (SELECT COUNT(*) FROM documents d WHERE d.product_id = p.id AND d.deleted_at IS NULL) AS doc_count,
                (SELECT COUNT(*) FROM videos v WHERE v.product_id = p.id AND v.deleted_at IS NULL) AS video_count,
                (SELECT COUNT(*) FROM packages k WHERE k.product_id = p.id AND k.deleted_at IS NULL) AS pkg_count
         FROM products p
         WHERE p.deleted_at IS NULL
         ORDER BY p.sort_order, p.id`
      )
      .all();
    return ok(res, rows);
  })
);

router.post(
  '/products',
  requirePermission('product'),
  asyncRoute(async (req, res) => {
    const { code, name, description, icon } = req.body || {};
    if (!name) return fail(res, 400, 40010, '产品名称不能为空');
    const productCode = String(code || slugify(name, 'product'));
    const exists = db.prepare('SELECT id FROM products WHERE code = ? AND deleted_at IS NULL').get(productCode);
    if (exists) return fail(res, 409, 40910, `产品编码 ${productCode} 已存在`);

    const info = db
      .prepare(
        `INSERT INTO products (code, name, description, icon, sort_order)
         VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM products))`
      )
      .run(productCode, String(name).trim(), description || null, icon || '📦');
    const id = Number(info.lastInsertRowid);
    logOperation(req, 'create', 'product', id, `新建产品 ${name}`);
    return ok(res, db.prepare('SELECT * FROM products WHERE id = ?').get(id), '产品已创建');
  })
);

router.put(
  '/products/:id',
  requirePermission('product'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const product = db.prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!product) return fail(res, 404, 40410, '产品不存在');
    const { name, description, icon, status } = req.body || {};
    db.prepare(
      `UPDATE products SET name = COALESCE(?, name), description = COALESCE(?, description),
              icon = COALESCE(?, icon), status = COALESCE(?, status),
              updated_at = datetime('now','localtime') WHERE id = ?`
    ).run(name ?? null, description ?? null, icon ?? null, status ?? null, id);
    logOperation(req, 'update', 'product', id, `更新产品 ${name ?? product.name}`);
    return ok(res, db.prepare('SELECT * FROM products WHERE id = ?').get(id), '产品已更新');
  })
);

router.delete(
  '/products/:id',
  requirePermission('product'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const product = db.prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!product) return fail(res, 404, 40410, '产品不存在');
    db.prepare("UPDATE products SET deleted_at = datetime('now','localtime') WHERE id = ?").run(id);
    removeFromSearchIndex('product', id);
    logOperation(req, 'delete', 'product', id, `删除产品 ${product.name}`);
    return ok(res, null, '产品已删除');
  })
);

/* ------------------------ 自动升级 API ------------------------ */
/**
 * GET /api/v1/products/:id/latest?platform=&channel=&current=&includeBeta=
 * 供桌面客户端检测更新（PRD §5.7 / F-11）
 *
 * 错误语义（PRD §4.3 F-11）：
 *   400 INVALID_PLATFORM   缺 platform / 平台键非法
 *   404 PLATFORM_UNSUPPORTED  平台键合法但该产品下无此平台构建
 *   404 PRODUCT_NOT_FOUND  产品不存在
 *   404 NO_RELEASE         产品存在但无正式版（includeBeta=true 时回退公测版并置 isBeta）
 *   400 INVALID_VERSION    current 不是合法 SemVer
 */
router.get(
  // 升级 API 必须保持公开：客户端软件匿名调用以检测更新（PRD US-08）
  '/products/:id/latest',
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const product = db.prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!product) {
      return failWith(res, 404, ERR.PRODUCT_NOT_FOUND, '产品不存在');
    }

    // ---- platform 校验 ----
    const rawPlatform = req.query.platform;
    if (!rawPlatform) {
      return failWith(res, 400, ERR.INVALID_PLATFORM, '缺少 platform 参数');
    }
    const platform = normalizePlatform(rawPlatform);
    if (!platform) {
      return failWith(res, 400, ERR.INVALID_PLATFORM, `不支持的平台 ${rawPlatform}`);
    }

    // ---- channel 解析（缺省 stable）----
    const rawChannel = req.query.channel || 'stable';
    const channel = normalizeChannel(rawChannel);
    if (!channel) {
      return failWith(res, 400, ERR.INVALID_PLATFORM, `不支持的渠道 ${rawChannel}`);
    }

    // ---- current 校验 ----
    const rawCurrent = req.query.current;
    let current = null;
    if (rawCurrent) {
      const sv = parseSemver(rawCurrent);
      if (!sv.valid) {
        return failWith(res, 400, ERR.INVALID_VERSION, `current 参数不是合法 SemVer：${rawCurrent}`);
      }
      current = sv.raw;
    }

    const includeBeta = String(req.query.includeBeta || '').toLowerCase() === 'true';

    // ---- 查询该产品该平台的候选版本 ----
    const allPlatforms = db
      .prepare("SELECT DISTINCT platform FROM packages WHERE product_id = ? AND deleted_at IS NULL AND status IN ('release','beta')")
      .all(id)
      .map((r) => normalizePlatform(r.platform))
      .filter(Boolean);

    if (!allPlatforms.includes(platform)) {
      return failWith(res, 404, ERR.PLATFORM_UNSUPPORTED, `产品「${product.name}」未提供 ${platform} 平台构建`);
    }

    const rows = db
      .prepare(
        `SELECT * FROM packages
         WHERE product_id = ? AND deleted_at IS NULL AND status IN ('release','beta')
           AND platform = ? AND channel = ?
         ORDER BY created_at DESC`
      )
      .all(id, platform, channel)
      .filter((r) => parseSemver(r.version).valid)
      .sort((a, b) => compareSemver(b.version, a.version));

    let latest = rows.find((r) => r.status === 'release') || null;
    let isBeta = false;

    if (!latest && includeBeta) {
      latest = rows.find((r) => r.status === 'beta') || null;
      isBeta = Boolean(latest);
    }

    if (!latest) {
      return failWith(res, 404, ERR.NO_RELEASE, `产品「${product.name}」暂无 ${platform} / ${channel} 的正式版本`);
    }

    // ---- 生成签名下载地址（TTL 900s）----
    const { token, expiresAt } = signDownload(latest.id, 900, '');

    // ---- 比较 current 与 latest ----
    const upgradeRequired = current ? compareSemver(latest.version, current) > 0 : true;

    return ok(res, {
      productId: product.id,
      productCode: product.code,
      productName: product.name,
      version: latest.version,
      platform,
      channel,
      downloadUrl: `/api/v1/downloads/${token}`,
      downloadUrlExpiresAt: expiresAt,
      sha256: latest.sha256 || '',
      md5: latest.md5 || '',
      sizeBytes: latest.file_size || 0,
      publishedAt: latest.published_at,
      upgradeRequired,
      isBeta,
      current: current || null,
    });
  })
);

/* --------------------------- 分类 ----------------------------- */
router.get(
  '/categories',
  requirePermission('product'),
  asyncRoute(async (req, res) => {
    const { product_id, kind } = req.query;
    let sql = "SELECT * FROM categories WHERE deleted_at IS NULL";
    const params = [];
    if (product_id) {
      sql += ' AND product_id = ?';
      params.push(Number(product_id));
    }
    if (kind) {
      sql += ' AND kind = ?';
      params.push(String(kind));
    }
    sql += ' ORDER BY sort_order, id';
    return ok(res, db.prepare(sql).all(...params));
  })
);

router.post(
  '/categories',
  requirePermission('product'),
  asyncRoute(async (req, res) => {
    const { product_id, parent_id, name, kind = 'doc' } = req.body || {};
    if (!name) return fail(res, 400, 40011, '分类名称不能为空');
    const info = db
      .prepare(
        `INSERT INTO categories (product_id, parent_id, name, kind, sort_order)
         VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM categories))`
      )
      .run(product_id ?? null, parent_id ?? null, String(name).trim(), kind);
    const id = Number(info.lastInsertRowid);
    logOperation(req, 'create', 'category', id, `新建分类 ${name}`);
    return ok(res, db.prepare('SELECT * FROM categories WHERE id = ?').get(id), '分类已创建');
  })
);

router.put(
  '/categories/:id',
  requirePermission('product'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const { name, kind, parent_id } = req.body || {};
    db.prepare(
      `UPDATE categories SET name = COALESCE(?, name), kind = COALESCE(?, kind),
              parent_id = COALESCE(?, parent_id), updated_at = datetime('now','localtime') WHERE id = ?`
    ).run(name ?? null, kind ?? null, parent_id ?? null, id);
    logOperation(req, 'update', 'category', id, `更新分类 ${name ?? id}`);
    return ok(res, db.prepare('SELECT * FROM categories WHERE id = ?').get(id), '分类已更新');
  })
);

router.delete(
  '/categories/:id',
  requirePermission('product'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    db.prepare("UPDATE categories SET deleted_at = datetime('now','localtime') WHERE id = ?").run(id);
    logOperation(req, 'delete', 'category', id, `删除分类 ${id}`);
    return ok(res, null, '分类已删除');
  })
);

export default router;
