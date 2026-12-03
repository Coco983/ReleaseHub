/**
 * 管理后台路由：仪表盘统计、操作日志、用户权限、系统设置
 */
import { Router } from 'express';
import { db, logOperation, getSetting, setSetting } from '../db.js';
import { requireAdmin, requirePermission, hashPassword, ROLES, ROLE_LABELS } from '../auth.js';
import { ok, fail, asyncRoute, paginate, formatBytes } from '../utils.js';

const router = Router();

/* ------------------------- 仪表盘 --------------------------- */
router.get(
  '/admin/dashboard',
  requirePermission('dashboard'),
  asyncRoute(async (req, res) => {
    const counts = {
      products: db.prepare('SELECT COUNT(*) c FROM products WHERE deleted_at IS NULL').get().c,
      documents: db.prepare('SELECT COUNT(*) c FROM documents WHERE deleted_at IS NULL').get().c,
      videos: db.prepare('SELECT COUNT(*) c FROM videos WHERE deleted_at IS NULL').get().c,
      packages: db.prepare('SELECT COUNT(*) c FROM packages WHERE deleted_at IS NULL').get().c,
      users: db.prepare('SELECT COUNT(*) c FROM users WHERE deleted_at IS NULL').get().c,
      totalViews: db.prepare('SELECT COALESCE(SUM(view_count),0) c FROM documents').get().c,
      totalDownloads: db.prepare('SELECT COALESCE(SUM(download_count),0) c FROM packages').get().c,
      totalVideoViews: db.prepare('SELECT COALESCE(SUM(view_count),0) c FROM videos').get().c,
      storageBytes: db.prepare('SELECT COALESCE(SUM(file_size),0) c FROM packages').get().c,
    };

    // 近 14 天访问趋势
    const trend = db
      .prepare(
        `SELECT date(created_at) AS day,
                SUM(CASE WHEN action IN ('view','play') THEN 1 ELSE 0 END) AS views,
                SUM(CASE WHEN action = 'download' THEN 1 ELSE 0 END) AS downloads,
                COUNT(*) AS total
         FROM access_logs
         WHERE created_at >= datetime('now','localtime','-14 days')
         GROUP BY date(created_at) ORDER BY day`
      )
      .all();

    // 资源类型分布
    const byType = db
      .prepare('SELECT resource_type AS type, COUNT(*) AS count FROM access_logs GROUP BY resource_type')
      .all();

    // 热门文档 Top5
    const topDocuments = db
      .prepare('SELECT id, title, view_count, download_count FROM documents WHERE deleted_at IS NULL ORDER BY view_count DESC LIMIT 5')
      .all();

    // 热门安装包 Top5
    const topPackages = db
      .prepare(
        `SELECT k.id, k.name, k.version, k.platform, k.download_count, p.name AS product_name
         FROM packages k LEFT JOIN products p ON p.id = k.product_id
         WHERE k.deleted_at IS NULL ORDER BY k.download_count DESC LIMIT 5`
      )
      .all();

    // 最近操作日志
    const recentLogs = db
      .prepare('SELECT * FROM operation_logs ORDER BY id DESC LIMIT 8')
      .all();

    return ok(res, {
      counts,
      trend,
      byType,
      topDocuments,
      topPackages,
      recentLogs,
      storageText: formatBytes(counts.storageBytes),
    });
  })
);

/* ------------------------ 操作日志 -------------------------- */
router.get(
  '/admin/logs',
  requirePermission('log'),
  asyncRoute(async (req, res) => {
    const { action, target_type, keyword } = req.query;
    const { page, pageSize, offset } = paginate(req.query);
    const where = ['1=1'];
    const params = [];
    if (action) { where.push('action = ?'); params.push(String(action)); }
    if (target_type) { where.push('target_type = ?'); params.push(String(target_type)); }
    if (keyword) { where.push('(username LIKE ? OR detail LIKE ? OR action LIKE ?)'); params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`); }
    const clause = where.join(' AND ');

    const total = db.prepare(`SELECT COUNT(*) c FROM operation_logs WHERE ${clause}`).get(...params).c;
    const list = db
      .prepare(`SELECT * FROM operation_logs WHERE ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, pageSize, offset);
    return ok(res, { list, total, page, pageSize });
  })
);

/* ------------------------ 用户权限 -------------------------- */
router.get(
  '/admin/users',
  requirePermission('user'),
  asyncRoute(async (req, res) => {
    const list = db
      .prepare(
        `SELECT id, username, display_name, email, role, status, last_login_at, created_at
         FROM users WHERE deleted_at IS NULL ORDER BY id`
      )
      .all();
    return ok(res, list);
  })
);

router.post(
  '/admin/users',
  requirePermission('user'),
  asyncRoute(async (req, res) => {
    const { username, password, display_name, email, role = ROLES.USER } = req.body || {};
    if (!username || !password) return fail(res, 400, 40050, '用户名与密码不能为空');
    if (String(password).length < 6) return fail(res, 400, 40051, '密码长度至少 6 位');
    if (!Object.values(ROLES).includes(role)) return fail(res, 400, 40052, '角色无效');
    const exists = db.prepare('SELECT id FROM users WHERE username = ? AND deleted_at IS NULL').get(String(username).trim());
    if (exists) return fail(res, 409, 40950, '用户名已存在');

    const info = db
      .prepare('INSERT INTO users (username, password_hash, display_name, email, role) VALUES (?, ?, ?, ?, ?)')
      .run(String(username).trim(), hashPassword(String(password)), display_name || String(username).trim(), email || null, role);
    const id = Number(info.lastInsertRowid);
    logOperation(req, 'create', 'user', id, `新建用户 ${username}（${role}）`);
    return ok(res, db.prepare('SELECT id, username, display_name, email, role, status FROM users WHERE id = ?').get(id), '用户已创建');
  })
);

router.put(
  '/admin/users/:id',
  requirePermission('user'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const user = db.prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!user) return fail(res, 404, 40450, '用户不存在');
    const { display_name, email, role, status, password } = req.body || {};

    if (role && !Object.values(ROLES).includes(role)) return fail(res, 400, 40052, '角色无效');
    if (user.role === ROLES.ADMIN && role && role !== ROLES.ADMIN) {
      const admins = db.prepare("SELECT COUNT(*) c FROM users WHERE role = 'admin' AND deleted_at IS NULL AND status = 'active'").get().c;
      if (admins <= 1) return fail(res, 409, 40951, '系统至少需要保留一名启用状态的管理员');
    }

    db.prepare(
      `UPDATE users SET display_name = COALESCE(?, display_name), email = COALESCE(?, email),
              role = COALESCE(?, role), status = COALESCE(?, status),
              password_hash = COALESCE(?, password_hash), updated_at = datetime('now','localtime')
       WHERE id = ?`
    ).run(
      display_name ?? null, email ?? null, role ?? null, status ?? null,
      password ? hashPassword(String(password)) : null, id
    );
    logOperation(req, 'update', 'user', id, `更新用户 ${user.username}`);
    return ok(res, db.prepare('SELECT id, username, display_name, email, role, status FROM users WHERE id = ?').get(id), '用户已更新');
  })
);

router.delete(
  '/admin/users/:id',
  requirePermission('user'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (id === req.user.id) return fail(res, 409, 40952, '不能删除当前登录账号');
    const user = db.prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!user) return fail(res, 404, 40450, '用户不存在');
    if (user.role === ROLES.ADMIN) {
      const admins = db.prepare("SELECT COUNT(*) c FROM users WHERE role = 'admin' AND deleted_at IS NULL AND status = 'active'").get().c;
      if (admins <= 1) return fail(res, 409, 40951, '系统至少需要保留一名启用状态的管理员');
    }
    db.prepare("UPDATE users SET deleted_at = datetime('now','localtime') WHERE id = ?").run(id);
    logOperation(req, 'delete', 'user', id, `删除用户 ${user.username}`);
    return ok(res, null, '用户已删除');
  })
);

/* ------------------------ 系统设置 -------------------------- */
router.get(
  '/admin/settings',
  requirePermission('setting'),
  asyncRoute(async (_req, res) => {
    const rows = db.prepare('SELECT key, value FROM settings').all();
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return ok(res, {
      siteName: map.siteName || '资源发布台 Release Hub',
      siteNotice: map.siteNotice || '',
      allowAnonymousDownload: map.allowAnonymousDownload ?? 'true',
      defaultDownloadExpire: map.defaultDownloadExpire || '900',
      maintenance: map.maintenance || 'off',
    });
  })
);

router.put(
  '/admin/settings',
  requirePermission('setting'),
  asyncRoute(async (req, res) => {
    const allowed = ['siteName', 'siteNotice', 'allowAnonymousDownload', 'defaultDownloadExpire', 'maintenance'];
    for (const [k, v] of Object.entries(req.body || {})) {
      if (allowed.includes(k)) setSetting(k, v);
    }
    logOperation(req, 'update', 'setting', null, '更新系统设置');
    return ok(res, null, '设置已保存');
  })
);

export default router;
