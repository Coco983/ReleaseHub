/**
 * 认证路由：登录 / 登出 / 当前用户 / 修改密码
 */
import { Router } from 'express';
import { db, logOperation } from '../db.js';
import { hashPassword, verifyPassword, signToken, requireAuth, TOKEN_COOKIE } from '../auth.js';
import { ok, fail, asyncRoute } from '../utils.js';

const router = Router();

router.post(
  '/login',
  asyncRoute(async (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) return fail(res, 400, 40001, '用户名与密码不能为空');

    const user = db.prepare('SELECT * FROM users WHERE username = ? AND deleted_at IS NULL').get(String(username).trim());
    if (!user || !verifyPassword(password, user.password_hash)) {
      return fail(res, 401, 40102, '用户名或密码错误');
    }
    if (user.status !== 'active') return fail(res, 403, 40303, '账号已被禁用，请联系管理员');

    const token = signToken(user);
    db.prepare("UPDATE users SET last_login_at = datetime('now','localtime'), updated_at = datetime('now','localtime') WHERE id = ?").run(user.id);

    req.user = { id: user.id, username: user.username };
    logOperation(req, 'login', 'user', user.id, `用户 ${user.username} 登录`);

    res.cookie(TOKEN_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 12 * 3600 * 1000,
    });
    return ok(res, {
      token,
      user: { id: user.id, username: user.username, name: user.display_name, role: user.role, email: user.email },
    }, '登录成功');
  })
);

router.post('/logout', requireAuth, (req, res) => {
  logOperation(req, 'logout', 'user', req.user.id, `用户 ${req.user.username} 登出`);
  res.clearCookie(TOKEN_COOKIE);
  return ok(res, null, '已退出登录');
});

router.get('/me', requireAuth, (req, res) => {
  const row = db.prepare('SELECT id, username, display_name, email, role, status, last_login_at, created_at FROM users WHERE id = ?').get(req.user.id);
  if (!row) return fail(res, 404, 40401, '用户不存在');
  return ok(res, {
    id: row.id,
    username: row.username,
    name: row.display_name,
    email: row.email,
    role: row.role,
    status: row.status,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
  });
});

router.post(
  '/password',
  requireAuth,
  asyncRoute(async (req, res) => {
    const { oldPassword, newPassword } = req.body || {};
    if (!oldPassword || !newPassword) return fail(res, 400, 40002, '旧密码与新密码不能为空');
    if (String(newPassword).length < 6) return fail(res, 400, 40003, '新密码长度至少 6 位');

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!verifyPassword(oldPassword, user.password_hash)) return fail(res, 400, 40004, '旧密码不正确');

    db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(
      hashPassword(String(newPassword)),
      user.id
    );
    logOperation(req, 'update_password', 'user', user.id, '修改本人密码');
    return ok(res, null, '密码已更新');
  })
);

export default router;
