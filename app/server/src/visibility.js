/**
 * 可见范围（visibility）判定 —— PRD §5.8 / F-25
 *
 * 四档：
 *   public         → 所有人可见
 *   login_required → 已登录可见；未登录返回 401 + needLogin，前端跳登录页并回跳原 URL
 *   role           → 已登录且角色命中 roles 可见；否则 403
 *   hidden         → 隐藏：对**所有前端访客（含已登录用户）不可见**，仅后台管理可见
 *
 * 判定在服务端强制执行（列表过滤 + 单条强校验），不依赖前端隐藏。
 * hidden 与 status 是正交的两个维度：hidden 表示「内容本身要藏起来」，
 * status=draft 表示「还没发布」。后台编辑走 requirePermission 保护的接口，
 * 不经过本模块，因此后台仍可查看/编辑隐藏内容。
 */
import { ROLES } from './auth.js';

export const VISIBILITIES = ['public', 'login_required', 'role', 'hidden'];

export const VISIBILITY_LABELS = {
  public: '公开',
  login_required: '需登录',
  role: '指定角色',
  hidden: '隐藏',
};

/** 规范化可见范围参数 */
export function normalizeVisibility(input, rolesInput) {
  const v = VISIBILITIES.includes(String(input || '')) ? String(input) : 'public';
  const roles = Array.isArray(rolesInput)
    ? rolesInput.filter((r) => Object.values(ROLES).includes(r))
    : String(rolesInput || '')
        .split(',')
        .map((s) => s.trim())
        .filter((r) => Object.values(ROLES).includes(r));
  return { visibility: v, visibilityRoles: roles.length ? roles.join(',') : null };
}

/**
 * 生成 SQL 片段，用于列表过滤
 * @param {string} alias 表别名（d / v / k）
 * @param {object|null} user 当前登录用户（未登录为 null）
 * @returns {{clause:string, params:any[]}}
 */
export function visibilityFilter(alias, user) {
  // hidden 对所有前端访客一律不可见（含已登录/admin），且 SQL 必须显式排除，
  // 否则登录用户的宽泛条件会把隐藏内容带进列表。
  const notHidden = `${alias}.visibility != 'hidden'`;
  if (!user) {
    // 未登录：只可见 public
    return { clause: `${alias}.visibility = 'public'`, params: [] };
  }
  // 已登录：public 可见；login_required 可见；role 需角色命中；hidden 永不可见
  const clause = `(
    ${notHidden}
    AND (
      ${alias}.visibility = 'public'
      OR ${alias}.visibility = 'login_required'
      OR (
      ${alias}.visibility = 'role'
      AND (
        ${alias}.visibility_roles IS NULL
        OR ${alias}.visibility_roles = ''
        OR EXISTS (
          SELECT 1 FROM (
            SELECT ',' || REPLACE(${alias}.visibility_roles, ' ', '') || ',' AS roles_csv
          ) vc
          WHERE ',' || REPLACE(vc.roles_csv, ',', ',') || ',' LIKE '%,' || ? || ',%'
        )
      )
      )
    )
  )`;
  return { clause, params: [user.role] };
}

/**
 * 是否为发布方（可预览未发布内容）
 */
export function isStaff(user) {
  return !!user && (user.role === ROLES.ADMIN || user.role === ROLES.OPERATOR);
}

/**
 * 公开读取端点（打印 / 导出 / 历史版本 / 视频流 / HLS）的统一闸门。
 *
 * 背景：这些端点为了支持浏览器 window.open / <video src> 而不能带 Authorization 头，
 *      历史上被实现成「完全公开」，导致 F-25 可见范围与 status='published' 可被
 *      直接构造 URL 绕过（列表和详情挡住了，旁路却敞着）。
 *   · 已发布资源 → 走 F-25 checkVisibility（登录态由 httpOnly cookie 提供）
 *   · 未发布资源 → 仅发布方（admin / operator）可读，供后台编辑预览
 *   · 匿名访客访问未发布 / 受限资源 → 404 或 401，不泄露正文
 */
export function checkPublicRead(resource, user) {
  if (!resource) {
    return { allowed: false, status: 404, code: 'NOT_FOUND', message: '资源不存在' };
  }
  // hidden 优先级最高：即便发布方从打印/导出/视频流等旁路访问也必须挡住，
  // 且伪装成 404 不泄露内容是否存在。后台编辑走 requirePermission 端点，不经过这里。
  if (resource.visibility === 'hidden') {
    return { allowed: false, status: 404, code: 'NOT_FOUND', message: '资源不存在' };
  }
  if (resource.status !== 'published') {
    if (isStaff(user)) return { allowed: true };
    return { allowed: false, status: 404, code: 'NOT_FOUND', message: '资源不存在或未发布' };
  }
  return checkVisibility(resource, user);
}

/**
 * 单条资源的可见性判定
 * @returns {{allowed:boolean, status?:number, code?:string, message?:string, needLogin?:boolean}}
 */
export function checkVisibility(resource, user) {
  const v = resource?.visibility || 'public';
  // 隐藏内容对任何前端访客（含已登录管理员）都不可见，统一 404 不泄露存在性。
  if (v === 'hidden') {
    return { allowed: false, status: 404, code: 'NOT_FOUND', message: '资源不存在' };
  }
  if (v === 'public') return { allowed: true };
  if (!user) {
    return {
      allowed: false,
      status: 401,
      code: 'LOGIN_REQUIRED',
      message: '该资源需要登录后访问',
      needLogin: true,
    };
  }
  if (v === 'login_required') return { allowed: true };
  // role
  const roles = String(resource.visibility_roles || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!roles.length) return { allowed: true };
  if (roles.includes(user.role)) return { allowed: true };
  return {
    allowed: false,
    status: 403,
    code: 'FORBIDDEN',
    message: '当前账号无权访问该资源',
  };
}
