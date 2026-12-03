/**
 * 认证与 RBAC
 * - JWT 登录态（HS256）
 * - 密码 bcrypt 哈希
 * - 三级角色：admin（发布管理员）/ operator（内容运营）/ user（终端用户）
 */
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { db } from './db.js';

const JWT_SECRET = process.env.RH_JWT_SECRET || 'release-hub-dev-secret-change-me';
const JWT_EXPIRES = process.env.RH_JWT_EXPIRES || '12h';
export const TOKEN_COOKIE = 'rh_token';

export const ROLES = { ADMIN: 'admin', OPERATOR: 'operator', USER: 'user' };

/**
 * 权限矩阵：模块 → 允许的角色
 *
 * 角色语义（与 PRD §2.1 角色矩阵、需求基线「发布管理员 / 终端用户」两角色对应）：
 *   admin    发布管理员 —— 全部权限
 *   operator 内容运营   —— 可发布/编辑内容（文档/视频/安装包），属「委派发布者」
 *   user     终端用户   —— 仅门户消费
 *
 * 说明：需求基线只定义了「发布管理员」这一发布角色，并允许「自行优化内容与结构」。
 * PRD 把发布权拆给 operator 是为了匹配「内容供给是唯一一号瓶颈」的现实产能安排
 * （见 07-运营增长方案 §3.2：operator 每周产出 11 条内容）。
 * 因此 operator = 可发布内容、但**不可删除、不可管理用户/设置/产品族/分类/日志**。
 * 对应 PRD 变更单 CR-002（已登记）。
 */
export const PERMISSIONS = {
  dashboard: [ROLES.ADMIN, ROLES.OPERATOR],
  product: [ROLES.ADMIN],
  category: [ROLES.ADMIN],
  document: [ROLES.ADMIN, ROLES.OPERATOR],
  video: [ROLES.ADMIN, ROLES.OPERATOR],
  package: [ROLES.ADMIN, ROLES.OPERATOR],
  // 合集是内容编排（把文档与视频组织成教程目录），与文档/视频同口径由运营参与配置；
  // 删除仍走 requireSuperAdmin 硬守卫，不随本项开放。
  collection: [ROLES.ADMIN, ROLES.OPERATOR],
  user: [ROLES.ADMIN],
  log: [ROLES.ADMIN],
  setting: [ROLES.ADMIN],
};

/** 破坏性操作（删除类）仅限管理员 */
export const ADMIN_ONLY_MODULES = new Set(['user', 'log', 'setting', 'product', 'category']);

/**
 * 超级管理员专属守卫（删除类破坏性操作）。
 *
 * 与 requirePermission(module) 的关键区别：**不读 PERMISSIONS 矩阵**，
 * 因此无法通过角色权限配置把删除权分配给 operator / user —— 这是硬约束，
 * 不是「默认不分配」。文档/视频/安装包的删除统一用本守卫。
 */
export function requireSuperAdmin() {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ code: 40101, message: '未登录或登录态已过期', data: null });
    }
    if (req.user.role !== ROLES.ADMIN) {
      return res.status(403).json({ code: 40303, message: '删除操作仅超级管理员可执行，且该权限不可分配', data: null });
    }
    next();
  };
}

/** 角色中文标签（与 PRD §5.1 角色矩阵一致） */
export const ROLE_LABELS = {
  admin: '发布管理员',
  operator: '内容运营',
  user: '终端用户',
};

export function hashPassword(plain) {
  return bcrypt.hashSync(plain, 10);
}

export function verifyPassword(plain, hash) {
  try {
    return bcrypt.compareSync(plain, hash);
  } catch {
    return false;
  }
}

export function signToken(user) {
  return jwt.sign(
    { sub: user.id, username: user.username, role: user.role, name: user.display_name },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES }
  );
}

export function readToken(req) {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7);
  if (req.cookies?.[TOKEN_COOKIE]) return req.cookies[TOKEN_COOKIE];
  return null;
}

/** 解析登录态，挂载 req.user（不强制登录） */
export function attachUser(req, _res, next) {
  const token = readToken(req);
  if (token) {
    try {
      const payload = jwt.verify(token, JWT_SECRET);
      const row = db.prepare('SELECT id, username, display_name, role, status FROM users WHERE id = ?').get(payload.sub);
      if (row && row.status === 'active') {
        req.user = { id: row.id, username: row.username, name: row.display_name, role: row.role };
      }
    } catch {
      /* token 失效按未登录处理 */
    }
  }
  next();
}

/** 强制登录 */
export function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ code: 40101, message: '未登录或登录态已过期', data: null });
  }
  next();
}

/** 强制管理员 */
export function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ code: 40101, message: '未登录或登录态已过期', data: null });
  if (req.user.role !== ROLES.ADMIN) {
    return res.status(403).json({ code: 40301, message: '需要发布管理员权限', data: null });
  }
  next();
}

/** 按模块校验权限 */
/**
 * 权限校验
 * @param {string} module 权限模块
 * @param {object} [opts]
 * @param {boolean} [opts.adminOnly] 强制仅管理员（用于删除等破坏性操作）
 */
export function requirePermission(module, { adminOnly = false } = {}) {
  const allowed = adminOnly ? [ROLES.ADMIN] : PERMISSIONS[module] || [ROLES.ADMIN];
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ code: 40101, message: '未登录或登录态已过期', data: null });
    if (!allowed.includes(req.user.role)) {
      return res.status(403).json({ code: 40302, message: '当前角色无此操作权限', data: null });
    }
    next();
  };
}
