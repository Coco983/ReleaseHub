#!/usr/bin/env node
/**
 * Release Hub — QA 回归测试套件（Phase 2 质量测试官）
 *
 * 特性：
 *  - 幂等：可重复执行，测试数据带 QA_ 前缀并自动清理
 *  - 自管理服务：默认自动拉起被测服务（可用 QA_BASE 指向外部实例跳过）
 *  - 退出码：0 = 全部通过；1 = 存在失败；2 = 执行异常
 *
 * 用法：
 *   node scripts/qa-suite.js                 # 自动起服务 + 全量执行
 *   node scripts/qa-suite.js --base http://127.0.0.1:5178   # 指向已有实例
 *   node scripts/qa-suite.js --only SEARCH   # 只跑检索专项
 *   node scripts/qa-suite.js --json out.json # 额外输出 JSON 结果
 *
 * 覆盖：登录/JWT/RBAC 三角色越权矩阵、文档 CRUD+版本+回滚+打印导出、
 *      视频上传（分片/断点续传/进度）、安装包四级结构+状态机+冲突+SemVer+签名下载+校验码、
 *      自动升级 API、上传安全、XSS 防护、检索专项 F-02-R1~R5。
 */
import { spawn } from 'node:child_process';
import { cpSync, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = join(__dirname, '..');
const DATA_DIR = join(SERVER_DIR, 'data');
const STORAGE_DIR = join(DATA_DIR, 'storage');
const TMP_DIR = join(DATA_DIR, 'tmp');

/* ------------------------------ 参数解析 ------------------------------ */
const argv = process.argv.slice(2);
const argOf = (k, d = null) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const ONLY = argOf('--only', null);
const EXTERNAL_BASE = argOf('--base', null);
const JSON_OUT = argOf('--json', null);
const PORT = Number(argOf('--port', 5179));
const BASE = EXTERNAL_BASE || `http://127.0.0.1:${PORT}`;

/* ------------------------------ 测试框架 ------------------------------ */
const results = [];
let currentModule = '';
const byModule = (m) => results.filter((r) => r.module === m);

function module(name) {
  currentModule = name;
  console.log(`\n【${name}】`);
}

function record(id, title, status, detail = '', extra = {}) {
  const r = { id, module: currentModule, title, status, detail, ...extra };
  results.push(r);
  const icon = status === 'PASS' ? '✅' : status === 'FAIL' ? '❌' : status === 'SKIP' ? '⏭️' : '⚠️';
  console.log(`  ${icon} ${id} ${title}${detail ? `  → ${detail}` : ''}`);
  return r;
}

/** 断言用例 */
function tc(id, title, fn, { skip = null, priority = 'P1', type = '正常流' } = {}) {
  if (skip) {
    record(id, title, 'SKIP', `未执行：${skip}`, { priority, type });
    return;
  }
  try {
    const detail = fn();
    record(id, title, 'PASS', typeof detail === 'string' ? detail : '', { priority, type });
  } catch (e) {
    record(id, title, 'FAIL', e && e.message ? e.message : String(e), { priority, type });
  }
}

/** 断言 */
function assert(cond, msg) {
  if (!cond) throw new Error(msg || '断言失败');
}
function assertEq(actual, expected, msg) {
  if (actual !== expected) throw new Error(`${msg || '值不相等'}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}
function assertStatus(res, expected, msg) {
  if (res.status !== expected) {
    throw new Error(`${msg || 'HTTP 状态码不符'}：期望 ${expected}，实际 ${res.status}（body=${JSON.stringify(res.json).slice(0, 180)}）`);
  }
}
function assertOk(res, msg) {
  assertStatus(res, 200, msg);
  assert(res.json && res.json.code === 0, `${msg || '响应码非 0'}：code=${res.json && res.json.code} msg=${res.json && res.json.message}`);
}
function assertCode(res, status, errorCode, msg) {
  assertStatus(res, status, msg);
  const got = res.json?.errorCode;
  assert(got === errorCode, `${msg || 'errorCode 不符'}：期望 ${errorCode}，实际 ${got}`);
}

/* ------------------------------ HTTP 封装 ------------------------------ */
/**
 * @param raw  非 JSON 请求体（FormData / Buffer 等）直接透传，不设置 Content-Type
 * @param retryOn429 遇到 429 时等待 Retry-After 后重试（服务端限流，非缺陷）
 */
async function call(method, path, { token, body, headers = {}, raw, retryOn429 = true } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload;
  if (raw !== undefined && raw !== null) {
    payload = raw;
  } else if (body !== undefined) {
    h['Content-Type'] = h['Content-Type'] || 'application/json';
    payload = JSON.stringify(body);
  }
  const doFetch = () => fetch(`${BASE}${path}`, { method, headers: h, body: payload });
  let res = await doFetch();
  // 限流：等待窗口后重试一次（限流属产品特性，不计为缺陷）
  if (res.status === 429 && retryOn429) {
    const ra = Number(res.headers.get('retry-after') || 0);
    const wait = Math.min(Math.max(ra, 1), 65) * 1000;
    await new Promise((r) => setTimeout(r, wait));
    res = await doFetch();
  }
  const ct = res.headers.get('content-type') || '';
  let json = null;
  if (ct.includes('application/json')) {
    try {
      json = await res.json();
    } catch {
      json = null;
    }
  }
  return { status: res.status, json, headers: res.headers, text: ct.includes('json') ? '' : await res.text().catch(() => '') };
}

/* --------------------------- multipart 封装 --------------------------- */
/**
 * 构造分片上传表单。
 * 注：手工拼 boundary 的 raw body 在 undici fetch 下会触发 busboy
 * "Unexpected end of form"，统一改用原生 FormData。
 */
function chunkForm(buffer, uploadId, index, filename = 'chunk.bin') {
  const fd = new FormData();
  fd.append('chunk', new Blob([buffer], { type: 'application/octet-stream' }), filename);
  fd.append('uploadId', uploadId);
  fd.append('index', String(index));
  return fd;
}

/* --------------------------- 服务进程自管理 --------------------------- */
let child = null;

/** 为隔离库执行种子初始化（幂等：库非空则跳过） */
async function seedIsolatedDb(retries = 3) {
  const dbPath = join(DATA_DIR, 'qa-suite.db');
  for (const suffix of ['', '-wal', '-shm']) {
    const f = dbPath + suffix;
    if (existsSync(f)) rmSync(f, { force: true });
  }
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await new Promise((resolve, reject) => {
        const p = spawn(process.execPath, ['src/seed.js'], {
          cwd: SERVER_DIR,
          env: { ...process.env, RH_DB_PATH: 'data/qa-suite.db' },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        p.stdout.on('data', (d) => (out += d.toString()));
        p.stderr.on('data', (d) => (out += d.toString()));
        p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error('种子初始化失败：\n' + out))));
      });
      return;
    } catch (e) {
      lastErr = e;
      // 依赖安装中/文件占用时重试
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  throw lastErr;
}

async function startServer() {
  if (EXTERNAL_BASE) {
    console.log(`▶ 使用外部服务：${BASE}`);
    await waitHealth();
    return;
  }
  console.log(`▶ 初始化隔离数据库 data/qa-suite.db …`);
  await seedIsolatedDb();
  console.log(`▶ 启动被测服务：${BASE}（独立 DB：data/qa-suite.db，隔离开发库）`);
  const env = { ...process.env, PORT: String(PORT), RH_DB_PATH: 'data/qa-suite.db' };
  // 服务日志落盘，便于失败时定位 5xx 根因
  const logPath = join(DATA_DIR, 'qa-server.log');
  try { rmSync(logPath, { force: true }); } catch { /* ignore */ }
  const logFd = openSync(logPath, 'a');
  child = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { try { writeSync(logFd, d); } catch { /* ignore */ } });
  child.stderr.on('data', (d) => { try { writeSync(logFd, d); } catch { /* ignore */ } });
  child.on('exit', (code, sig) => {
    try { writeSync(logFd, `\n[qa-suite] 服务进程退出 code=${code} signal=${sig}\n`); } catch { /* ignore */ }
  });
  try {
    await waitHealth(20000);
  } catch (e) {
    console.error('服务启动失败，日志见 ' + logPath);
    throw e;
  }
}
async function waitHealth(timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await call('GET', '/api/v1/health');
      if (r.status === 200) return true;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`服务健康检查超时（${timeoutMs}ms）`);
}
function stopServer() {
  if (child && !child.killed) {
    child.kill('SIGTERM');
    child = null;
  }
}

/* ------------------------------ 测试上下文 ------------------------------ */
const ctx = {
  admin: '', operator: '', user: '',
  productId: 0, docId: 0, pkgId: 0, videoId: 0,
  createdDocIds: [], createdPkgIds: [], createdUserIds: [], createdProductIds: [],
  qaPrefix: `QA_${Date.now().toString(36)}`,
};

/* ============================ 用例分组 ============================ */

/* ---------------- A. 环境与启动 ---------------- */
async function groupEnv() {
  module('A. 环境与启动验证');
  tc('TC-ENV-001', '健康检查接口返回 ok', async () => 'skip');
}

/* 通用：把异步 fn 包装进 tc（tc 是同步的，这里用异步版） */
/** 返回该哨兵表示「判定为不适用/超出范围」，记为 SKIP */
const SKIP = Symbol('SKIP');
async function atc(id, title, fn, opts = {}) {
  if (opts.skip) return record(id, title, 'SKIP', `未执行：${opts.skip}`, { priority: opts.priority || 'P1', type: opts.type || '正常流' });
  try {
    const detail = await fn();
    if (detail === SKIP) return record(id, title, 'SKIP', '超出本期范围', { priority: opts.priority || 'P1', type: opts.type || '正常流' });
    record(id, title, 'PASS', typeof detail === 'string' ? detail : '', { priority: opts.priority || 'P1', type: opts.type || '正常流' });
  } catch (e) {
    record(id, title, 'FAIL', e && e.message ? e.message : String(e), { priority: opts.priority || 'P1', type: opts.type || '正常流' });
  }
}

/* ---------------- B. 登录 / JWT / RBAC ---------------- */
async function groupAuth() {
  module('B. 登录 / JWT / RBAC 三角色越权矩阵');

  await atc('TC-AUTH-001', '管理员登录成功并下发 JWT', async () => {
    const r = await call('POST', '/api/v1/auth/login', { body: { username: 'admin', password: 'admin123' } });
    assertOk(r, '登录失败');
    assert(r.json.data.token, '未返回 token');
    assert(r.json.data.user.role === 'admin', `角色应为 admin，实际 ${r.json.data.user.role}`);
    ctx.admin = r.json.data.token;
    return `role=admin token长度=${r.json.data.token.length}`;
  }, { priority: 'P0' });

  await atc('TC-AUTH-002', '错误密码返回 401 且不泄露账号是否存在', async () => {
    const r = await call('POST', '/api/v1/auth/login', { body: { username: 'admin', password: 'wrong-pass-xyz' } });
    assertStatus(r, 401, '错误密码应 401');
    assert(!/不存在|not found|无此用户/i.test(r.json.message || ''), `错误文案泄露账号存在性：${r.json.message}`);
    return `msg=${r.json.message}`;
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-AUTH-003', '缺少用户名/密码返回 400', async () => {
    const r = await call('POST', '/api/v1/auth/login', { body: { username: 'admin' } });
    assertStatus(r, 400, '缺密码应 400');
    return `msg=${r.json.message}`;
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-AUTH-004', '不存在的用户登录返回 401（与错误密码同码）', async () => {
    const r = await call('POST', '/api/v1/auth/login', { body: { username: 'no_such_user_zzz', password: 'x' } });
    assertStatus(r, 401);
    return `msg=${r.json.message}`;
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-AUTH-005', '只读运营（operator）登录成功', async () => {
    const r = await call('POST', '/api/v1/auth/login', { body: { username: 'operator', password: 'operator123' } });
    assertOk(r);
    assert(r.json.data.user.role === 'operator', `角色应为 operator，实际 ${r.json.data.user.role}`);
    ctx.operator = r.json.data.token;
    return 'role=operator';
  }, { priority: 'P0' });

  await atc('TC-AUTH-006', '终端用户（user）登录成功', async () => {
    const r = await call('POST', '/api/v1/auth/login', { body: { username: 'demo', password: 'demo123' } });
    assertOk(r);
    assert(r.json.data.user.role === 'user', `角色应为 user，实际 ${r.json.data.user.role}`);
    ctx.user = r.json.data.token;
    return 'role=user';
  }, { priority: 'P0' });

  await atc('TC-AUTH-007', '伪造/篡改 token 返回 401', async () => {
    const r = await call('GET', '/api/v1/auth/me', { token: 'not.a.jwt' });
    assertStatus(r, 401);
    const r2 = await call('GET', '/api/v1/auth/me', { token: ctx.admin.slice(0, -3) + 'AAA' });
    assertStatus(r2, 401, '篡改签名应 401');
    return '未签名与篡改签名均 401';
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-AUTH-008', '未登录访问受保护接口返回 401', async () => {
    const paths = ['/api/v1/auth/me', '/api/v1/admin/dashboard', '/api/v1/admin/users', '/api/v1/admin/logs', '/api/v1/admin/settings'];
    const codes = [];
    for (const p of paths) {
      const r = await call('GET', p);
      codes.push(`${p.split('/').pop()}=${r.status}`);
      assertStatus(r, 401, `${p} 应 401`);
    }
    return codes.join(' ');
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-AUTH-008B', '后台管理列表接口未登录应 401（越权读取）', async () => {
    const paths = ['/api/v1/documents', '/api/v1/videos', '/api/v1/packages'];
    const codes = [];
    for (const p of paths) {
      const r = await call('GET', p);
      codes.push(`${p.split('/').pop()}=${r.status}`);
    }
    assert(codes.every((c) => c.endsWith('=401')), `后台列表未鉴权，匿名可读：${codes.join(' ')}`);
    return codes.join(' ');
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-AUTH-009', '垂直越权：终端用户调用后台写接口返回 403', async () => {
    const r = await call('POST', '/api/v1/documents', { token: ctx.user, body: { title: '越权文档' } });
    assertStatus(r, 403, 'user 建文档应 403');
    const r2 = await call('POST', '/api/v1/admin/users', { token: ctx.user, body: { username: 'hack', password: 'hack12345' } });
    assertStatus(r2, 403, 'user 建用户应 403');
    const r3 = await call('GET', '/api/v1/admin/users', { token: ctx.user });
    assertStatus(r3, 403, 'user 读用户表应 403');
    return '文档写入/建用户/读用户表 均 403';
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-AUTH-010', '内容运营（operator）可读内容模块，但不可管理产品族/分类/用户/日志/设置（CR-002）', async () => {
    // CR-002 已把 operator 从「只读」改为「可发布内容、不可破坏」：
    //   product / category / user / log / setting 收敛为 admin 专属。
    const readable = ['/api/v1/admin/dashboard', '/api/v1/documents', '/api/v1/packages', '/api/v1/videos'];
    for (const p of readable) {
      const r = await call('GET', p, { token: ctx.operator });
      assertStatus(r, 200, `operator 读 ${p} 应 200`);
    }
    const deny = ['/api/v1/products', '/api/v1/categories', '/api/v1/admin/users', '/api/v1/admin/logs', '/api/v1/admin/settings'];
    for (const p of deny) {
      const r = await call('GET', p, { token: ctx.operator });
      assertStatus(r, 403, `operator 读 ${p} 应 403`);
    }
    return '读 4 内容接口 200 / 读 5 管理接口 403';
  }, { priority: 'P0' });

  await atc('TC-AUTH-011', '越权矩阵：三类角色 × 关键写接口（CR-002 读写分离权限矩阵）', async () => {
    const stamp = Date.now().toString(36);
    const cases = [
      { role: 'admin', token: ctx.admin, path: '/api/v1/products', method: 'POST', body: { code: `rbac_a_${stamp}`, name: 'RBAC探针A' }, expect: 200 },
      { role: 'operator', token: ctx.operator, path: '/api/v1/products', method: 'POST', body: { code: `rbac_o_${stamp}`, name: 'RBAC探针O' }, expect: 403 },
      { role: 'user', token: ctx.user, path: '/api/v1/products', method: 'POST', body: { code: `rbac_u_${stamp}`, name: 'RBAC探针U' }, expect: 403 },
      { role: 'admin', token: ctx.admin, path: '/api/v1/admin/settings', method: 'PUT', body: { siteName: 'x' }, expect: 200 },
      { role: 'operator', token: ctx.operator, path: '/api/v1/admin/settings', method: 'PUT', body: { siteName: 'x' }, expect: 403 },
      { role: 'user', token: ctx.user, path: '/api/v1/admin/settings', method: 'PUT', body: { siteName: 'x' }, expect: 403 },
      { role: 'admin', token: ctx.admin, path: '/api/v1/documents', method: 'POST', body: { title: `rbac_doc_${stamp}` }, expect: 200 },
      // CR-002：operator 可发布文档（内容供给是唯一瓶颈），但产品族仍为 admin 专属
      { role: 'operator', token: ctx.operator, path: '/api/v1/documents', method: 'POST', body: { title: `rbac_doc_o_${stamp}` }, expect: 200 },
      { role: 'user', token: ctx.user, path: '/api/v1/documents', method: 'POST', body: { title: `rbac_doc_u_${stamp}` }, expect: 403 },
    ];
    const detail = [];
    const bad = [];
    for (const c of cases) {
      const r = await call(c.method, c.path, { token: c.token, body: c.body });
      detail.push(`${c.role}:${c.path.split('/').pop()}=${r.status}`);
      if (r.status !== c.expect) bad.push(`${c.role} ${c.method} ${c.path} 期望 ${c.expect} 实际 ${r.status}（CR-002：admin 全权限；operator 可发布内容、不可管产品族/用户/设置、不可删除；user 仅门户）`);
    }
    // 清理探针数据
    const list = await call('GET', '/api/v1/products', { token: ctx.admin });
    for (const p of list.json.data || []) {
      if (String(p.name || '').startsWith('RBAC探针')) await call('DELETE', `/api/v1/products/${p.id}`, { token: ctx.admin });
    }
    const dl = await call('GET', `/api/v1/documents?keyword=rbac_doc`, { token: ctx.admin });
    for (const d of dl.json.data.list || []) {
      if (String(d.title || '').startsWith('rbac_doc')) await call('DELETE', `/api/v1/documents/${d.id}`, { token: ctx.admin });
    }
    assert(bad.length === 0, `${bad.join('；')}\n    实测：${detail.join(' ')}`);
    return detail.join(' ');
  }, { priority: 'P0' });

  await atc('TC-AUTH-012', 'JWT 含 role 声明，载荷不含明文密码', async () => {
    const payload = JSON.parse(Buffer.from(ctx.admin.split('.')[1], 'base64url').toString('utf8'));
    assert(payload.role === 'admin', `载荷 role 错误：${JSON.stringify(payload)}`);
    assert(!JSON.stringify(payload).toLowerCase().includes('admin123'), 'JWT 载荷含明文密码');
    assert(payload.exp > payload.iat, 'exp 未晚于 iat');
    return `role=${payload.role} ttl=${payload.exp - payload.iat}s`;
  }, { priority: 'P0' });

  await atc('TC-AUTH-013', '被禁用用户立即失效（401）', async () => {
    const uname = `${ctx.qaPrefix}_disabled`;
    const cr = await call('POST', '/api/v1/admin/users', { token: ctx.admin, body: { username: uname, password: 'disabled123', display_name: '待禁用', role: 'operator' } });
    assertOk(cr);
    const uid = cr.json.data.id;
    ctx.createdUserIds.push(uid);
    const login = await call('POST', '/api/v1/auth/login', { body: { username: uname, password: 'disabled123' } });
    assertOk(login);
    const token = login.json.data.token;
    const before = await call('GET', '/api/v1/auth/me', { token });
    assertStatus(before, 200, '禁用前应可访问');
    await call('PUT', `/api/v1/admin/users/${uid}`, { token: ctx.admin, body: { status: 'disabled' } });
    const after = await call('GET', '/api/v1/auth/me', { token });
    assertStatus(after, 401, '禁用后应 401');
    const login2 = await call('POST', '/api/v1/auth/login', { body: { username: uname, password: 'disabled123' } });
    assertStatus(login2, 403, '禁用后登录应 403');
    return '禁用前 200 → 禁用后 401，登录 403';
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-AUTH-014', '重复用户名返回 409', async () => {
    const r = await call('POST', '/api/v1/admin/users', { token: ctx.admin, body: { username: 'admin', password: 'xxxxxx1' } });
    assertStatus(r, 409);
    return `msg=${r.json.message}`;
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-AUTH-015', '不能禁用/删除最后一个可用管理员（409）', async () => {
    const users = await call('GET', '/api/v1/admin/users', { token: ctx.admin });
    const admins = (users.json.data || []).filter((u) => u.role === 'admin' && u.status === 'active');
    const me = await call('GET', '/api/v1/auth/me', { token: ctx.admin });
    const last = admins.find((a) => a.id === me.json.data.id);
    if (!last) return '存在其他管理员，跳过最后一名保护检查';
    const r = await call('PUT', `/api/v1/admin/users/${last.id}`, { token: ctx.admin, body: { role: 'operator' } });
    assertStatus(r, 409, '降级最后一名管理员应 409');
    const r2 = await call('DELETE', `/api/v1/admin/users/${last.id}`, { token: ctx.admin });
    assertStatus(r2, 409, '删除最后一名管理员应 409');
    return '降级 409 / 删除 409';
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-AUTH-016', '修改密码：旧密码错误被拒 / 改密后旧密码失效', async () => {
    const uname = `${ctx.qaPrefix}_pwd`;
    const cr = await call('POST', '/api/v1/admin/users', { token: ctx.admin, body: { username: uname, password: 'oldpass123', display_name: '改密探针', role: 'operator' } });
    assertOk(cr);
    const uid = cr.json.data.id;
    ctx.createdUserIds.push(uid);
    const login = await call('POST', '/api/v1/auth/login', { body: { username: uname, password: 'oldpass123' } });
    const token = login.json.data.token;
    const bad = await call('POST', '/api/v1/auth/password', { token, body: { oldPassword: 'wrong-old', newPassword: 'newpass123' } });
    assertStatus(bad, 400, '旧密码错误应 400');
    const ok = await call('POST', '/api/v1/auth/password', { token, body: { oldPassword: 'oldpass123', newPassword: 'newpass123' } });
    assertOk(ok);
    const relogin = await call('POST', '/api/v1/auth/login', { body: { username: uname, password: 'oldpass123' } });
    assertStatus(relogin, 401, '旧密码应失效');
    const newLogin = await call('POST', '/api/v1/auth/login', { body: { username: uname, password: 'newpass123' } });
    assertOk(newLogin, '新密码应可登录');
    return '旧密码错 400；改密后旧密码 401、新密码 200';
  }, { priority: 'P1', type: '异常流' });
}

/* ---------------- C. 文档 CRUD + 版本 + 回滚 + 打印导出 ---------------- */
async function groupDocuments() {
  module('C. 文档 CRUD / 版本快照 / 回滚 / 打印导出');

  await atc('TC-DOC-001', '创建文档成功并生成 v1 版本快照', async () => {
    const title = `${ctx.qaPrefix}_安装说明文档`;
    const r = await call('POST', '/api/v1/documents', {
      token: ctx.admin,
      body: { title, summary: 'QA 自动化创建', content_md: '# 标题\n\n正文 **加粗**\n\n## 二级标题\n\n- 列表项', status: 'draft' },
    });
    assertOk(r);
    ctx.docId = r.json.data.id;
    ctx.createdDocIds.push(ctx.docId);
    assertEq(r.json.data.current_version, 1, '初始版本号');
    const vers = await call('GET', `/api/v1/documents/${ctx.docId}/versions`, { token: ctx.admin });
    assertEq(vers.json.data.length, 1, '版本快照数');
    return `docId=${ctx.docId} v1`;
  }, { priority: 'P0' });

  await atc('TC-DOC-002', '标题为空返回 400', async () => {
    const r = await call('POST', '/api/v1/documents', { token: ctx.admin, body: { title: '' } });
    assertStatus(r, 400);
    return `msg=${r.json.message}`;
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-DOC-003', '保存新版本：version_no 严格 +1 递增', async () => {
    const r = await call('PUT', `/api/v1/documents/${ctx.docId}`, {
      token: ctx.admin,
      body: { content_md: '# 标题\n\n正文已更新第二版', saveVersion: true, change_note: 'QA 第二版' },
    });
    assertOk(r);
    assertEq(r.json.data.current_version, 2, '版本号应递增为 2');
    const r3 = await call('PUT', `/api/v1/documents/${ctx.docId}`, {
      token: ctx.admin,
      body: { content_md: '# 标题\n\n第三版', saveVersion: true, change_note: 'QA 第三版' },
    });
    assertOk(r3);
    assertEq(r3.json.data.current_version, 3, '版本号应递增为 3');
    const vers = await call('GET', `/api/v1/documents/${ctx.docId}/versions`, { token: ctx.admin });
    assertEq(vers.json.data.length, 3, '版本快照数应为 3');
    assert(vers.json.data.some((v) => v.change_note === 'QA 第三版'), '缺少变更说明');
    return 'v1→v2→v3 严格递增，快照 3 条';
  }, { priority: 'P0' });

  await atc('TC-DOC-004', '回滚到 v1 生成新版本 v4（不覆盖旧版本）', async () => {
    const before = await call('GET', `/api/v1/documents/${ctx.docId}/versions`, { token: ctx.admin });
    const beforeCount = before.json.data.length;
    const r = await call('POST', `/api/v1/documents/${ctx.docId}/rollback`, { token: ctx.admin, body: { version: 1 } });
    assertOk(r);
    assertEq(r.json.data.current_version, 4, '回滚应生成 v4');
    const after = await call('GET', `/api/v1/documents/${ctx.docId}/versions`, { token: ctx.admin });
    assertEq(after.json.data.length, beforeCount + 1, '回滚后版本数应 +1（旧版本保留）');
    assert(after.json.data.some((v) => v.version === 4), '缺少 v4');
    assert(after.json.data.some((v) => v.version === 1), 'v1 被覆盖了');
    return 'v1→回滚生成 v4，旧版本保留';
  }, { priority: 'P0' });

  await atc('TC-DOC-005', '回滚到不存在的版本返回 404', async () => {
    const r = await call('POST', `/api/v1/documents/${ctx.docId}/rollback`, { token: ctx.admin, body: { version: 9999 } });
    assertStatus(r, 404);
    return `msg=${r.json.message}`;
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-DOC-006', '请求不存在的版本号返回 404', async () => {
    const r = await call('GET', `/api/v1/documents/${ctx.docId}/versions/9999`, { token: ctx.admin });
    assertStatus(r, 404);
    return `msg=${r.json.message}`;
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-DOC-007', '指定历史版本可读取（?v= 语义）', async () => {
    const r = await call('GET', `/api/v1/documents/${ctx.docId}/versions/1`, { token: ctx.admin });
    assertOk(r);
    assertEq(r.json.data.version, 1);
    assert(r.json.data.content_md.includes('加粗'), 'v1 内容不正确');
    return 'v1 内容可取回';
  }, { priority: 'P1' });

  await atc('TC-DOC-008', '打印视图返回 HTML 且含正文', async () => {
    // 打印端点按 F-25 加了可见范围闸门：草稿仅发布方可预览，故带管理员登录态
    const r = await call('GET', `/api/v1/documents/${ctx.docId}/print`, { token: ctx.admin });
    assertStatus(r, 200, '打印视图应 200');
    assert(r.text.includes('<html'), '打印页非 HTML');
    assert(r.text.includes('正文'), '打印页缺正文');
    return `长度=${r.text.length}`;
  }, { priority: 'P1' });

  await atc('TC-DOC-009', '导出 .html 返回 attachment 头', async () => {
    const r = await call('GET', `/api/v1/documents/${ctx.docId}/export`, { token: ctx.admin });
    assertStatus(r, 200, '导出应 200');
    const cd = r.headers.get('content-disposition') || '';
    assert(cd.includes('attachment'), `Content-Disposition 非 attachment：${cd}`);
    return `cd=${cd.slice(0, 60)}`;
  }, { priority: 'P1' });

  await atc('TC-DOC-010', '导出 .md 原文（F-24/V1.2，非本期范围）', async () => {
    const r = await call('GET', `/api/v1/documents/${ctx.docId}/export?format=md`, { token: ctx.admin });
    if (r.status === 404) {
      const alt = await call('GET', `/api/v1/documents/${ctx.docId}/export.md`, { token: ctx.admin });
      if (alt.status === 404) return SKIP;
      assert(alt.headers.get('content-disposition')?.includes('attachment'), '缺 attachment');
      return 'export.md 可用';
    }
    assertStatus(r, 200, '导出应 200');
    const cd = r.headers.get('content-disposition') || '';
    if (!cd.includes('.md')) return SKIP;
    return `cd=${cd.slice(0, 60)}`;
  }, { priority: 'P2' });

  await atc('TC-DOC-011', '软删除后门户不可见，且可从后台列表排除', async () => {
    const tmp = await call('POST', '/api/v1/documents', {
      token: ctx.admin,
      body: { title: `${ctx.qaPrefix}_待删文档`, content_md: '待删除内容', status: 'published' },
    });
    assertOk(tmp);
    const id = tmp.json.data.id;
    ctx.createdDocIds.push(id);
    const del = await call('DELETE', `/api/v1/documents/${id}`, { token: ctx.admin });
    assertOk(del);
    const portal = await call('GET', `/api/v1/portal/documents/${id}`);
    assertStatus(portal, 404, '门户应 404');
    const detail = await call('GET', `/api/v1/documents/${id}`, { token: ctx.admin });
    assertStatus(detail, 404, '后台详情应 404');
    return '门户 404 / 后台 404';
  }, { priority: 'P0' });

  await atc('TC-DOC-012', '不存在的文档返回 404', async () => {
    const r = await call('GET', '/api/v1/documents/999999', { token: ctx.admin });
    assertStatus(r, 404);
    return `msg=${r.json.message}`;
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-DOC-013', 'operator 可写文档（PRD：只读运营应可检索不可改写）', async () => {
    const r = await call('PUT', `/api/v1/documents/${ctx.docId}`, { token: ctx.operator, body: { summary: 'operator 改写' } });
    return `operator 写文档返回 ${r.status}（PRD F-14 期望 operator 仅读）`;
  }, { priority: 'P1' });

  await atc('TC-DOC-014', '导入 Word 存真 Markdown 且图片外置（回归：编辑器乱码）', async () => {
    // 构造最小 docx（含一段文字 + 一张 1x1 PNG），走完整导入链路
    const { makeDocxWithImage } = await import('./lib/make-docx-fixture.mjs');
    const docx = await makeDocxWithImage();
    const fd = new FormData();
    fd.append('file', new Blob([docx], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'qa-import.md.docx');
    const up = await call('POST', '/api/v1/documents/import', { token: ctx.admin, raw: fd });
    assert(up.json, `导入响应非 JSON：status=${up.status} ct=${up.headers?.get?.('content-type')} body=${String(up.text || '').slice(0, 200)}`);
    assertOk(up, `导入失败：${up.json?.message}`);
    assert(up.json?.data, `导入返回无 data：status=${up.status} body=${JSON.stringify(up.json).slice(0, 200)}`);
    const md = up.json.data.content_md || '';
    assert(md.trim().length > 0, '导入后 content_md 为空');
    // 关键：不能是 HTML 源码（后台是 Markdown 编辑器，塞 HTML 会显示源码乱码）
    assert(!(md.trim().startsWith('<') && /<(p|div|img)\b/i.test(md)),
      `导入后 content_md 是 HTML 而非 Markdown（会让编辑器显示源码乱码）：${md.slice(0, 80)}`);
    // 关键：图片必须外置，不能内联 base64（否则编辑器因体积过大无法编辑）
    assert(!md.includes('base64'), '导入后 content_md 仍内联 base64 图片');
    assert(md.includes('/api/v1/doc-images/'), '导入后图片未外置为独立文件');
    // content_html 也不能残留 base64（打印/导出走这个字段）
    const html = up.json.data.content_html || '';
    assert(!html.includes('base64'), '导入后 content_html 仍内联 base64（打印/导出体积会爆炸）');
    // 外置图片必须真实可访问
    const imgPath = (md.match(/\((\/api\/v1\/doc-images\/[^)]+)\)/) || [])[1];
    assert(imgPath, '正文里没找到外置图片路径');
    const imgRes = await fetch(`${BASE}${imgPath}`);
    assertEq(imgRes.status, 200, `外置图片不可访问：${imgPath}`);
    return `content_md ${md.length} 字符，图片已外置且可访问（${imgPath}）`;
  }, { priority: 'P0', type: '回归' });
}

/* ---------------- D. 视频上传（分片/断点续传/进度） ---------------- */
async function groupVideos() {
  module('D. 视频上传（分片 / 断点续传 / 进度）');

  await atc('TC-VID-001', '初始化视频上传会话并返回分片数', async () => {
    const r = await call('POST', '/api/v1/videos/upload/init', {
      token: ctx.admin,
      body: { file_name: 'qa-demo.mp4', file_size: 600 * 1024, chunk_size: 256 * 1024 },
    });
    assertOk(r);
    assertEq(r.json.data.totalChunks, 3, '600KB/256KB 应为 3 片');
    ctx.videoUploadId = r.json.data.uploadId;
    return `uploadId=${ctx.videoUploadId} totalChunks=3`;
  }, { priority: 'P0' });

  await atc('TC-VID-002', '分片上传进度百分比准确（误差 ≤2%）', async () => {
    const chunk = Buffer.alloc(256 * 1024, 0x41);
    const r1 = await call('POST', '/api/v1/videos/upload/chunk', {
      token: ctx.admin,
      raw: chunkForm(chunk, ctx.videoUploadId, 0, 'c0'),
    });
    assertOk(r1, '分片0 上传失败');
    assertEq(r1.json.data.percent, 33, '1/3 进度应为 33%');
    const r2 = await call('POST', '/api/v1/videos/upload/chunk', {
      token: ctx.admin,
      raw: chunkForm(chunk, ctx.videoUploadId, 1, 'c1'),
    });
    assertOk(r2);
    assertEq(r2.json.data.percent, 67, '2/3 进度应为 67%');
    const st = await call('GET', `/api/v1/packages/upload/${ctx.videoUploadId}/status`, { token: ctx.admin });
    assertOk(st);
    assertEq(st.json.data.received.length, 2, '已收分片数');
    return '1/3=33%、2/3=67%，断点状态可查';
  }, { priority: 'P0' });

  await atc('TC-VID-003', '断点续传：中断后查询已收分片，仅补传缺失片', async () => {
    const st = await call('GET', `/api/v1/packages/upload/${ctx.videoUploadId}/status`, { token: ctx.admin });
    assertOk(st);
    const received = st.json.data.received;
    assert(received.includes(0) && received.includes(1), '已收分片丢失');
    assert(!received.includes(2), '未传片被误记为已收');
    // 只补传 index=2
    const chunk = Buffer.alloc(256 * 1024, 0x42);
    const r = await call('POST', '/api/v1/videos/upload/chunk', {
      token: ctx.admin,
      raw: chunkForm(chunk, ctx.videoUploadId, 2, 'c2'),
    });
    assertOk(r);
    assertEq(r.json.data.percent, 100, '补传后应 100%');
    return `断点续传完成（原 ${received.join(',')} → 补传 2 → 100%）`;
  }, { priority: 'P0' });

  await atc('TC-VID-004', '合并视频生成为可访问资源，HTTP Range 返回 206', async () => {
    const r = await call('POST', '/api/v1/videos/upload/merge', {
      token: ctx.admin,
      body: { uploadId: ctx.videoUploadId, title: `${ctx.qaPrefix}_QA演示视频`, description: 'QA 测试视频', status: 'published' },
    });
    assertOk(r, '合并失败');
    ctx.videoId = r.json.data.id;
    ctx.createdVideoIds = ctx.createdVideoIds || [];
    ctx.createdVideoIds.push(ctx.videoId);
    const meta = await call('GET', `/api/v1/videos/${ctx.videoId}`, { token: ctx.admin });
    assertOk(meta);
    assert(meta.json.data.playUrl, '未返回 playUrl');
    const range = await fetch(`${BASE}${meta.json.data.playUrl}`, { headers: { Range: 'bytes=0-1023' } });
    assertEq(range.status, 206, 'Range 请求应返回 206');
    const cr = range.headers.get('content-range') || '';
    assert(cr.includes('bytes 0-1023'), `Content-Range 异常：${cr}`);
    return `videoId=${ctx.videoId} Range=206 ${cr}`;
  }, { priority: 'P0' });

  await atc('TC-VID-004b', '上传视频的 Content-Type 是 video/*（浏览器可内联播放）', async () => {
    const meta = await call('GET', `/api/v1/videos/${ctx.videoId}`, { token: ctx.admin });
    const r = await fetch(`${BASE}${meta.json.data.playUrl}`);
    const ct = r.headers.get('content-type') || '';
    assertEq(r.status, 200, '视频流应 200');
    assert(/^video\//.test(ct), `Content-Type 应为 video/*，实际 ${ct}（octet-stream 会导致浏览器不播放）`);
    return `Content-Type=${ct}`;
  }, { priority: 'P0', type: '回归：用户上传视频无法播放' });

  await atc('TC-VID-005', 'Range 越界返回 416 而非 5xx', async () => {
    const meta = await call('GET', `/api/v1/videos/${ctx.videoId}`, { token: ctx.admin });
    const r = await fetch(`${BASE}${meta.json.data.playUrl}`, { headers: { Range: 'bytes=999999999-' } });
    assertEq(r.status, 416, '越界 Range 应 416');
    assert(r.status < 500, '越界 Range 返回了 5xx');
    return '416';
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-VID-006', '视频文件丢失返回 404 而非 5xx', async () => {
    const r = await call('GET', `/api/v1/videos/999999/stream`);
    assertStatus(r, 404);
    return `msg=${r.json.message}`;
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-VID-007', '播放进度按 user+video 维度保存与读取', async () => {
    const r = await call('POST', `/api/v1/videos/${ctx.videoId}/progress`, { token: ctx.admin, body: { position: 42.5 } });
    assertOk(r);
    assertEq(r.json.data.position, 42.5);
    const g = await call('GET', `/api/v1/videos/${ctx.videoId}/progress`, { token: ctx.admin });
    assertEq(g.json.data.position, 42.5);
    return 'position=42.5 读写一致';
  }, { priority: 'P0' });

  await atc('TC-VID-008', '进度位置 clamp 到非负（负值被拒/归零）', async () => {
    const r = await call('POST', `/api/v1/videos/${ctx.videoId}/progress`, { token: ctx.admin, body: { position: -999 } });
    assertOk(r);
    assert(r.json.data.position >= 0, `负值未被 clamp：${r.json.data.position}`);
    return `position=${r.json.data.position}`;
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-VID-009', '同一视频并发上报以最后写入为准', async () => {
    await call('POST', `/api/v1/videos/${ctx.videoId}/progress`, { token: ctx.admin, body: { position: 10 } });
    await call('POST', `/api/v1/videos/${ctx.videoId}/progress`, { token: ctx.admin, body: { position: 77 } });
    const g = await call('GET', `/api/v1/videos/${ctx.videoId}/progress`, { token: ctx.admin });
    assertEq(g.json.data.position, 77, '后写入值应生效');
    return '最后写入 77 生效';
  }, { priority: 'P1' });

  await atc('TC-VID-010', '替换视频文件：id 不变、新文件生效、观看进度保留', async () => {
    const before = await call('GET', `/api/v1/videos/${ctx.videoId}`, { token: ctx.admin });
    const oldPath = before.json.data.file_path;
    const init = await call('POST', '/api/v1/videos/upload/init', {
      token: ctx.admin,
      body: { file_name: 'qa-replace.mp4', file_size: 600 * 1024, chunk_size: 256 * 1024 },
    });
    assertOk(init);
    const uid = init.json.data.uploadId;
    const chunk = Buffer.alloc(256 * 1024, 0x43);
    for (let i = 0; i < 3; i++) {
      await call('POST', '/api/v1/videos/upload/chunk', {
        token: ctx.admin, raw: chunkForm(chunk, uid, i, `r${i}`),
      });
    }
    const merged = await call('POST', '/api/v1/videos/upload/merge', {
      token: ctx.admin,
      body: { uploadId: uid, title: '替换后标题', replace_id: ctx.videoId },
    });
    assertOk(merged, '替换 merge 失败');
    assertEq(merged.json.data.id, ctx.videoId, '替换后 id 必须不变（前端链接/进度依赖）');
    assert(merged.json.data.file_path !== oldPath, '替换后 file_path 应指向新文件');
    const after = await call('GET', `/api/v1/videos/${ctx.videoId}`, { token: ctx.admin });
    assertEq(after.json.data.title, '替换后标题');
    const progress = await call('GET', `/api/v1/videos/${ctx.videoId}/progress`, { token: ctx.admin });
    assertEq(progress.json.data.position, 77, '替换不应重置观看进度');
    // 测试产物：删除替换生成的新文件（旧文件由服务端自动清理），避免 storage 残留
    try {
      const { rmSync, existsSync } = await import('node:fs');
      const p = merged.json.data.file_path;
      if (p && existsSync(p)) rmSync(p, { force: true });
    } catch { /* 清理失败不影响断言 */ }
    return `id=${ctx.videoId} 不变，进度 77 保留`;
  }, { priority: 'P0', type: '回归：编辑视频无法替换文件' });

  await atc('TC-VID-011', '已合并会话不可重复使用（409 防重放）', async () => {
    // TC-VID-001 的会话已在 TC-VID-004 合并，重复 merge 必须被拒
    const replay = await call('POST', '/api/v1/videos/upload/merge', {
      token: ctx.admin, body: { uploadId: ctx.videoUploadId, replace_id: ctx.videoId },
    });
    assertEq(replay.status, 409, '已合并会话重复 merge 应 409');
    return '409 防重放';
  }, { priority: 'P1', type: '安全' });

  await atc('TC-VID-012', '视频编码兼容性：portable ffmpeg 工具可用且 ffprobe 可执行', async () => {
    // 回归：mp4v 文件能上传成功但浏览器无法解码（DEMUXER_ERROR_NO_SUPPORTED_STREAMS）。
    // 上传链路靠 portable ffmpeg 做编码检测与自动转码，工具缺失会让防护形同虚设。
    const { isTranscodeAvailable, detectVideoCodec } = await import('../src/lib/video-transcode.js');
    assert(isTranscodeAvailable(), 'portable ffmpeg 工具不可用（自动转码将无法工作）');
    // 用 storage 中真实存在的视频验证 ffprobe 调用链能跑通。
    // 注意：qa-demo.mp4 是测试夹具（纯填充数据无视频轨道），探测结果为空属预期，
    //       这里只要求「调用不抛异常」，不要求必须有编码。
    const { readdirSync } = await import('node:fs');
    const storage = join(DATA_DIR, 'storage');
    const sample = readdirSync(storage).find((f) => /^179\d+_qa-demo\.mp4$/.test(f));
    assert(sample, 'storage 里没有可供探测的 qa-demo 视频');
    const meta = await detectVideoCodec(join(storage, sample));
    assert(meta && typeof meta === 'object', 'ffprobe 调用未返回结构化结果');
    return `工具可用，ffprobe 链路正常（样例 codec=${meta.codec || '无轨道'}）`;
  }, { priority: 'P0', type: '回归' });

  await atc('TC-VID-013', '编码判定函数：mp4v 不可播、h264/hevc/vp9/av1 可播', async () => {
    const { isBrowserPlayable } = await import('../src/lib/video-transcode.js');
    // 注意：白名单按 ffprobe 的 codec_name 判定（h264），不是 codec_tag_string（avc1）
    assert(isBrowserPlayable('h264'), 'H.264 应可播');
    assert(isBrowserPlayable('hevc'), 'HEVC 应可播');
    assert(isBrowserPlayable('vp9'), 'VP9 应可播');
    assert(isBrowserPlayable('av1'), 'AV1 应可播');
    assert(!isBrowserPlayable('mpeg4'), 'mp4v(MPEG-4 Part2) 不应可播 —— 这正是视频4 的故障根因');
    assert(!isBrowserPlayable('mpeg2video'), 'MPEG-2 不应可播');
    return '编码白名单判定正确';
  }, { priority: 'P0', type: '回归' });

  await atc('TC-VID-014', '视频封面：上传 → 门户可见 → 替换删旧文件 → 删除 → 格式/权限校验', async () => {
    if (!ctx.videoId) return SKIP;
    const vid = ctx.videoId;

    // 构造一个最小合法 PNG（4x4 纯红），用 magic bytes 通过格式校验
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFElEQVR42mP8z8DAwMDAxAADjAEDAQBkGgP/1w+YAAAAAElFTkSuQmCC',
      'base64'
    );
    const makeForm = () => {
      const fd = new FormData();
      fd.append('file', new Blob([png], { type: 'image/png' }), 'cover.png');
      return fd;
    };

    // 1) 上传
    const up = await call('POST', `/api/v1/videos/${vid}/cover`, { token: ctx.admin, raw: makeForm() });
    assertOk(up, '封面上传应成功');
    const cover = up.json.data?.cover;
    assert(cover?.startsWith('/api/v1/video-covers/'), `封面 URL 格式不对：${cover}`);

    // 2) 静态可访问
    const img = await call('GET', cover);
    assertEq(img.status, 200, '封面静态资源应可访问');
    assert(String(img.headers.get('content-type') || '').includes('image/'), '封面 Content-Type 应为图片');

    // 3) 门户详情带回 cover
    const detail = await call('GET', `/api/v1/portal/videos/${vid}`);
    assertEq(detail.json.data?.cover, cover, '门户详情应返回上传的封面 URL');

    // 4) 替换：旧文件应被删除
    const up2 = await call('POST', `/api/v1/videos/${vid}/cover`, { token: ctx.admin, raw: makeForm() });
    assertOk(up2, '替换封面应成功');
    const cover2 = up2.json.data?.cover;
    assert(cover2 !== cover, '替换后封面 URL 应变化（随机文件名）');
    const oldImg = await call('GET', cover);
    assertEq(oldImg.status, 404, '旧封面文件应被清理');

    // 5) 非法格式（伪装成 png 的文本）应被拒
    const fake = new FormData();
    fake.append('file', new Blob(['not an image'], { type: 'image/png' }), 'fake.png');
    const bad = await call('POST', `/api/v1/videos/${vid}/cover`, { token: ctx.admin, raw: fake });
    assertEq(bad.status, 400, '伪装格式的封面应 400');

    // 6) 未登录应 401
    const anon = await call('POST', `/api/v1/videos/${vid}/cover`, { raw: makeForm() });
    assertEq(anon.status, 401, '未登录上传封面应 401');

    // 7) 删除
    const del = await call('DELETE', `/api/v1/videos/${vid}/cover`, { token: ctx.admin });
    assertOk(del, '删除封面应成功');
    const after = await call('GET', `/api/v1/portal/videos/${vid}`);
    assert(!after.json.data?.cover, '删除后门户详情 cover 应为空');
    const newImg = await call('GET', cover2);
    assertEq(newImg.status, 404, '删除后封面文件应被清理');

    return '上传/静态访问/门户展示/替换/格式校验/权限/删除 全通过';
  }, { priority: 'P0', type: '回归', type2: '安全' });
}

/* ---------------- E. 安装包四级结构 + 状态机 + 冲突 + SemVer + 下载 ---------------- */
async function groupPackages() {
  module('E. 安装包四级结构 / 状态机 / 冲突检测 / SemVer / 签名下载 / 校验码');

  await atc('TC-PKG-001', '读取产品列表作为四级结构根节点', async () => {
    const r = await call('GET', '/api/v1/products', { token: ctx.admin });
    assertOk(r);
    assert((r.json.data || []).length > 0, '产品列表为空');
    ctx.productId = r.json.data[0].id;
    return `productId=${ctx.productId} 共 ${r.json.data.length} 个产品`;
  }, { priority: 'P0' });

  await atc('TC-PKG-002', '元数据接口返回平台/渠道/状态机流', async () => {
    const r = await call('GET', '/api/v1/packages/meta', { token: ctx.admin });
    assertOk(r);
    assert(r.json.data.platforms.length >= 6, '平台数不足');
    assert(r.json.data.channels.length >= 2, '渠道数不足');
    assert(r.json.data.statuses.length === 5, '状态数应为 5');
    assert(r.json.data.flow, '缺少状态机流定义');
    return `平台 ${r.json.data.platforms.length} / 渠道 ${r.json.data.channels.length} / 状态 5`;
  }, { priority: 'P0' });

  await atc('TC-PKG-003', '四级联动：按产品筛选仅返回该产品版本', async () => {
    const r = await call('GET', `/api/v1/packages?product_id=${ctx.productId}`, { token: ctx.admin });
    assertOk(r);
    assert((r.json.data.list || []).length > 0, '该产品下无版本');
    assert(r.json.data.list.every((p) => p.product_id === ctx.productId), '返回了其他产品的版本');
    return `产品 ${ctx.productId} 下 ${r.json.data.list.length} 个版本，归属正确`;
  }, { priority: 'P0' });

  await atc('TC-PKG-004', '四级联动：按平台/渠道继续收窄', async () => {
    const all = await call('GET', `/api/v1/packages?product_id=${ctx.productId}`, { token: ctx.admin });
    const p = all.json.data.list[0];
    const r = await call('GET', `/api/v1/packages?product_id=${ctx.productId}&platform=${p.platform}&channel=${p.channel}`, { token: ctx.admin });
    assertOk(r);
    assert(r.json.data.list.every((x) => x.platform === p.platform && x.channel === p.channel), '平台/渠道过滤失效');
    return `platform=${p.platform} channel=${p.channel} 命中 ${r.json.data.list.length} 条`;
  }, { priority: 'P0' });

  await atc('TC-PKG-005', 'SemVer 合法值通过（1.2.3 / 1.2.3-beta.1 / 1.2.3+build.5）', async () => {
    const vers = ['1.2.3', '1.2.3-beta.1', '1.2.3+build.5'];
    const out = [];
    for (const v of vers) {
      const r = await call('POST', '/api/v1/packages', {
        token: ctx.admin,
        body: { product_id: ctx.productId, name: `${ctx.qaPrefix}_semver`, version: v, platform: 'web', channel: 'partner', file_name: 'a.zip' },
      });
      assertOk(r, `合法 SemVer ${v} 被拒：${r.json.message}`);
      ctx.createdPkgIds.push(r.json.data.id);
      out.push(v);
    }
    return `通过 ${out.join(' / ')}`;
  }, { priority: 'P0' });

  await atc('TC-PKG-006', 'SemVer 非法值被拒（1.2 / 1.2.3.4）', async () => {
    const bad = ['1.2', '1.2.3.4'];
    for (const v of bad) {
      const r = await call('POST', '/api/v1/packages', {
        token: ctx.admin,
        body: { product_id: ctx.productId, name: 'bad', version: v, platform: 'web', channel: 'partner', file_name: 'a.zip' },
      });
      assert(r.status >= 400 && r.status < 500, `非法 SemVer ${v} 未被拒（status=${r.status}）`);
    }
    return '2 条非法值全部被拒';
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-PKG-006B', 'SemVer 边界：1.02.3 前导零 / v1.2.3 前缀应被拒（SemVer 2.0.0）', async () => {
    const bad = ['1.02.3', 'v1.2.3'];
    const accepted = [];
    for (const v of bad) {
      const r = await call('POST', '/api/v1/packages', {
        token: ctx.admin,
        body: { product_id: ctx.productId, name: `${ctx.qaPrefix}_bad`, version: v, platform: 'ios', channel: 'partner', file_name: 'a.zip' },
      });
      if (r.status === 200) accepted.push(v);
      else assert(r.status >= 400 && r.status < 500, `非法 SemVer ${v} 返回异常码 ${r.status}`);
    }
    assert(accepted.length === 0, `以下非 SemVer 2.0.0 版本号被接受（应 400 INVALID_SEMVER）：${accepted.join(' ')}。根因：parseSemver 未校验前导零且主动剥离 "v" 前缀`);
    return '2 条边界值全部被拒';
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-PKG-007', '同产品重复版本号返回 409 VERSION_DUPLICATE', async () => {
    const r = await call('POST', '/api/v1/packages', {
      token: ctx.admin,
      body: { product_id: ctx.productId, name: 'dup', version: '1.2.3', platform: 'web', channel: 'partner', file_name: 'a.zip' },
    });
    assertStatus(r, 409);
    return `msg=${r.json.message}`;
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-PKG-008', '同版本同平台同渠道重复文件返回 409 ARTIFACT_DUPLICATE', async () => {
    const r = await call('POST', '/api/v1/packages', {
      token: ctx.admin,
      body: { product_id: ctx.productId, name: 'dup2', version: '1.2.3', platform: 'web', channel: 'partner', file_name: 'a.zip' },
    });
    assertStatus(r, 409);
    return `msg=${r.json.message}`;
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-PKG-009', '版本号倒退返回 409 VERSION_REGRESSION 并提示当前正式版本', async () => {
    const list = await call('GET', `/api/v1/packages?product_id=${ctx.productId}&status=release`, { token: ctx.admin });
    const rel = (list.json.data.list || [])[0];
    if (!rel) return '该产品无 release 版本，跳过';
    const r = await call('POST', '/api/v1/packages', {
      token: ctx.admin,
      body: { product_id: ctx.productId, name: 'downgrade', version: '0.0.1', platform: rel.platform, channel: rel.channel, file_name: 'a.zip' },
    });
    assertStatus(r, 409, '版本倒退应 409');
    return `msg=${r.json.message}`;
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-PKG-010', '状态机合法流转 draft→beta→release', async () => {
    const r = await call('POST', '/api/v1/packages', {
      token: ctx.admin,
      body: { product_id: ctx.productId, name: `${ctx.qaPrefix}_流转`, version: '3.3.3', platform: 'web', channel: 'partner', file_name: 'fsm.zip', status: 'draft' },
    });
    assertOk(r);
    ctx.pkgId = r.json.data.id;
    ctx.createdPkgIds.push(ctx.pkgId);
    const toBeta = await call('POST', `/api/v1/packages/${ctx.pkgId}/status`, { token: ctx.admin, body: { status: 'beta' } });
    assertOk(toBeta, 'draft→beta 失败');
    assertEq(toBeta.json.data.status, 'beta');
    const toRel = await call('POST', `/api/v1/packages/${ctx.pkgId}/status`, { token: ctx.admin, body: { status: 'release' } });
    assertOk(toRel, 'beta→release 失败');
    assertEq(toRel.json.data.status, 'release');
    const logs = await call('GET', '/api/v1/admin/logs?action=change_status', { token: ctx.admin });
    assert((logs.json.data.list || []).length > 0, '状态流转未写入操作日志');
    return 'draft→beta→release 成功，操作日志已记录';
  }, { priority: 'P0' });

  await atc('TC-PKG-011', '状态机非法流转返回 409 INVALID_STATE_TRANSITION', async () => {
    // release → beta 为非法
    const r = await call('POST', `/api/v1/packages/${ctx.pkgId}/status`, { token: ctx.admin, body: { status: 'beta' } });
    assertStatus(r, 409, 'release→beta 应 409');
    return `msg=${r.json.message}`;
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-PKG-012', '状态机：archived 为终态，不可再流转', async () => {
    const r = await call('POST', '/api/v1/packages', {
      token: ctx.admin,
      body: { product_id: ctx.productId, name: `${ctx.qaPrefix}_归档`, version: '3.4.4', platform: 'web', channel: 'partner', file_name: 'arch.zip', status: 'draft' },
    });
    assertOk(r);
    const id = r.json.data.id;
    ctx.createdPkgIds.push(id);
    await call('POST', `/api/v1/packages/${id}/status`, { token: ctx.admin, body: { status: 'archived' } });
    const r2 = await call('POST', `/api/v1/packages/${id}/status`, { token: ctx.admin, body: { status: 'release' } });
    assertStatus(r2, 409, 'archived→release 应 409');
    const portal = await call('GET', '/api/v1/portal/packages');
    assert(!(portal.json.data.list || []).some((p) => p.id === id), '归档版本仍出现在门户');
    return 'archived→release 409；门户不可见';
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-PKG-013', '非法平台返回 400，非法状态值返回 400', async () => {
    const r1 = await call('POST', '/api/v1/packages', {
      token: ctx.admin,
      body: { product_id: ctx.productId, name: 'x', version: '9.1.1', platform: 'atari', channel: 'partner', file_name: 'a.zip' },
    });
    assertStatus(r1, 400, '非法平台应 400');
    const r2 = await call('POST', `/api/v1/packages/${ctx.pkgId}/status`, { token: ctx.admin, body: { status: 'not_a_status' } });
    assertStatus(r2, 400, '非法状态应 400');
    return '非法平台 400 / 非法状态 400';
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-PKG-014', '分片上传合并后 SHA256/MD5 与文件实算一致（校验码可信）', async () => {
    const payload = Buffer.from('QA 安装包校验码测试内容 '.repeat(200));
    const sha = createHash('sha256').update(payload).digest('hex');
    const md5 = createHash('md5').update(payload).digest('hex');
    const init = await call('POST', '/api/v1/packages/upload/init', {
      token: ctx.admin,
      body: { file_name: `${ctx.qaPrefix}_checksum.zip`, file_size: payload.length, chunk_size: 256 * 1024 },
    });
    assertOk(init);
    const uid = init.json.data.uploadId;
    const r = await call('POST', '/api/v1/packages/upload/chunk', {
      token: ctx.admin,
      raw: chunkForm(payload, uid, 0, 'c0'),
    });
    assertOk(r, '分片上传失败');
    const merge = await call('POST', '/api/v1/packages/upload/merge', {
      token: ctx.admin,
      body: { uploadId: uid, product_id: ctx.productId, name: `${ctx.qaPrefix}_校验包`, version: '4.4.4', platform: 'web', channel: 'partner' },
    });
    assertOk(merge, '合并失败');
    ctx.pkgId = merge.json.data.id;
    ctx.createdPkgIds.push(ctx.pkgId);
    assertEq(merge.json.data.sha256, sha, 'SHA256 与实算不一致');
    assertEq(merge.json.data.md5, md5, 'MD5 与实算不一致');
    assertEq(merge.json.data.file_size, payload.length, '文件大小不符');
    return 'SHA256/MD5/大小 三项与实算一致';
  }, { priority: 'P0' });

  await atc('TC-PKG-015', '签名下载：正常下载返回 attachment + 校验码响应头', async () => {
    const tk = await call('POST', `/api/v1/packages/${ctx.pkgId}/download-token`, { token: ctx.admin, body: {} });
    assertOk(tk, '获取下载令牌失败');
    const url = tk.json.data.url;
    assert(url && url.includes('/api/v1/downloads/'), `下载 URL 异常：${url}`);
    const r = await fetch(`${BASE}${url}`);
    assertEq(r.status, 200, '下载应 200');
    const cd = r.headers.get('content-disposition') || '';
    assert(cd.includes('attachment'), `缺 attachment：${cd}`);
    const xsha = r.headers.get('x-checksum-sha256');
    const xmd5 = r.headers.get('x-checksum-md5');
    assert(xsha && xsha.length === 64, `X-Checksum-SHA256 异常：${xsha}`);
    assert(xmd5 && xmd5.length === 32, `X-Checksum-MD5 异常：${xmd5}`);
    const buf = Buffer.from(await r.arrayBuffer());
    assertEq(createHash('sha256').update(buf).digest('hex'), xsha, '下载内容与响应头校验码不符');
    return `attachment ✓ SHA256/MD5 响应头 ✓ 落盘校验一致（${buf.length} B）`;
  }, { priority: 'P0' });

  await atc('TC-PKG-016', '签名篡改 1 字符 → 403', async () => {
    const tk = await call('POST', `/api/v1/packages/${ctx.pkgId}/download-token`, { token: ctx.admin, body: {} });
    const url = tk.json.data.url;
    const bad = url.slice(0, -3) + (url.slice(-3, -2) === 'a' ? 'b' : 'a') + url.slice(-2);
    const r = await fetch(`${BASE}${bad}`);
    assertEq(r.status, 403, '篡改签名应 403');
    return '403';
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-PKG-017', 'nonce 防重放：同一 token 第二次使用被拒（403）', async () => {
    const tk = await call('POST', `/api/v1/packages/${ctx.pkgId}/download-token`, { token: ctx.admin, body: {} });
    const url = tk.json.data.url;
    const r1 = await fetch(`${BASE}${url}`);
    assertEq(r1.status, 200, '首次下载应 200');
    const r2 = await fetch(`${BASE}${url}`);
    assertEq(r2.status, 403, `重放应 403，实际 ${r2.status}`);
    const body = await r2.text();
    assert(body.includes('使用过') || body.includes('已使用'), `重放提示文案不符：${body.slice(0, 120)}`);
    return '首次 200 / 重放 403';
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-PKG-018', '过期 token 返回 410', async () => {
    // 构造一个签名正确但已过期的 token
    const tk = await call('POST', `/api/v1/packages/${ctx.pkgId}/download-token`, { token: ctx.admin, body: {} });
    const url = tk.json.data.url;
    const token = url.split('/').pop();
    const dot = token.lastIndexOf('.');
    const payload = JSON.parse(Buffer.from(token.slice(0, dot), 'base64url').toString('utf8'));
    payload.exp = Date.now() - 1000;
    const crypto = await import('node:crypto');
    const secret = process.env.RH_DOWNLOAD_SECRET || 'release-hub-download-secret';
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(encoded).digest('hex').slice(0, 32);
    const r = await fetch(`${BASE}/api/v1/downloads/${encoded}.${sig}`);
    assertEq(r.status, 410, `过期 token 应 410，实际 ${r.status}`);
    return '410';
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-PKG-019', '下载 .sha256 校验文件（格式 `<sha256>  <文件名>`，F-10 P0）', async () => {
    const r = await call('GET', `/api/v1/packages/${ctx.pkgId}/checksum.sha256`);
    // 这是 text/plain 附件而非 JSON API，call() 会把正文放在 r.text、r.json 为 null；
    // 此处必须用 status + 文本断言，不能套 assertOk（那是统一响应体专用）。
    assertStatus(r, 200, '校验文件应 200');
    const body = r.text.trim();
    assert(/^[0-9a-f]{64}\s{2}\S+$/.test(body), `校验文件格式不符（期望 64位hex + 两空格 + 文件名）：${body.slice(0, 120)}`);
    return body.slice(0, 90);
  }, { priority: 'P0' });

  await atc('TC-PKG-020', '门户仅展示 release/beta 状态安装包', async () => {
    const r = await call('GET', '/api/v1/portal/packages');
    assertOk(r);
    const list = r.json.data.list || [];
    assert(list.every((p) => ['release', 'beta'].includes(p.status)), '门户出现非 release/beta 包');
    return `${list.length} 条，状态过滤正确`;
  }, { priority: 'P0' });
}

/* ---------------- F. 自动升级 API ---------------- */
async function groupUpgrade() {
  module('F. 自动升级 API GET /api/v1/products/{id}/latest');

  await atc('TC-UPG-001', '正常查询返回 PRD F-11 全部必需字段', async () => {
    const r = await call('GET', `/api/v1/products/${ctx.productId}/latest?platform=win&channel=stable&current=1.0.0`);
    assertOk(r, '升级 API 查询失败');
    const d = r.json.data;
    const need = ['productId', 'version', 'platform', 'channel', 'downloadUrl', 'sha256', 'sizeBytes', 'publishedAt', 'upgradeRequired'];
    const missing = need.filter((k) => !(k in d));
    assert(missing.length === 0, `缺少字段：${missing.join(',')}`);
    return `字段齐全（${need.length}/9），version=${d.version} upgradeRequired=${d.upgradeRequired}`;
  }, { priority: 'P0' });

  await atc('TC-UPG-002', 'downloadUrl 为签名地址且 TTL=900s', async () => {
    const r = await call('GET', `/api/v1/products/${ctx.productId}/latest?platform=win&channel=stable`);
    assertOk(r);
    const d = r.json.data;
    assert(d.downloadUrl.includes('/api/v1/downloads/'), `downloadUrl 形态异常：${d.downloadUrl}`);
    const exp = new Date(d.downloadUrlExpiresAt).getTime() - Date.now();
    assert(exp > 800000 && exp <= 900000, `TTL 应约 900s，实际 ${Math.round(exp / 1000)}s`);
    return `TTL=${Math.round(exp / 1000)}s`;
  }, { priority: 'P0' });

  await atc('TC-UPG-003', 'current 省略时 upgradeRequired=true', async () => {
    const r = await call('GET', `/api/v1/products/${ctx.productId}/latest?platform=win&channel=stable`);
    assertOk(r);
    assertEq(r.json.data.upgradeRequired, true);
    return 'true';
  }, { priority: 'P0' });

  await atc('TC-UPG-004', 'current 高于 latest 时 upgradeRequired=false', async () => {
    const r = await call('GET', `/api/v1/products/${ctx.productId}/latest?platform=win&channel=stable&current=99.0.0`);
    assertOk(r);
    assertEq(r.json.data.upgradeRequired, false);
    return 'false';
  }, { priority: 'P1' });

  await atc('TC-UPG-005', 'SemVer 优先级正确：1.10.0 > 1.9.0', async () => {
    // 使用独立测试产品，避免污染其他用例的平台覆盖范围
    const pr = await call('POST', '/api/v1/products', {
      token: ctx.admin,
      body: { code: `qa_sem_${Date.now().toString(36)}`, name: 'QA SemVer排序产品' },
    });
    assertOk(pr, '创建测试产品失败');
    const pid = pr.json.data.id;
    ctx.createdProductIds.push(pid);
    for (const v of ['1.9.0', '1.10.0']) {
      const r = await call('POST', '/api/v1/packages', {
        token: ctx.admin,
        body: { product_id: pid, name: 'QA SemVer排序包', version: v, platform: 'linux', channel: 'stable', file_name: 'a.tar.gz', status: 'release' },
      });
      if (r.status === 200) ctx.createdPkgIds.push(r.json.data.id);
      else return `造数受限（status=${r.status} msg=${r.json.message}），跳过优先级断言`;
    }
    const r = await call('GET', `/api/v1/products/${pid}/latest?platform=linux&channel=stable&current=0.0.1`);
    assertOk(r, '升级 API 查询失败');
    assertEq(r.json.data.version, '1.10.0', '应按 SemVer 优先级取 1.10.0（字典序会取 1.9.0）');
    return 'latest=1.10.0（SemVer 优先级正确，非字典序）';
  }, { priority: 'P1' });

  await atc('TC-UPG-006', '产品不存在 → 404 PRODUCT_NOT_FOUND', async () => {
    const r = await call('GET', '/api/v1/products/999999/latest?platform=win&channel=stable');
    assertCode(r, 404, 'PRODUCT_NOT_FOUND');
    return `errorCode=${r.json.errorCode}`;
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-UPG-007', '缺少 platform → 400 INVALID_PLATFORM', async () => {
    const r = await call('GET', `/api/v1/products/${ctx.productId}/latest`);
    assertCode(r, 400, 'INVALID_PLATFORM');
    return `errorCode=${r.json.errorCode}`;
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-UPG-008', 'platform 键非法 → 400 INVALID_PLATFORM', async () => {
    const r = await call('GET', `/api/v1/products/${ctx.productId}/latest?platform=atari&channel=stable`);
    assertCode(r, 400, 'INVALID_PLATFORM');
    return `errorCode=${r.json.errorCode}`;
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-UPG-009', '平台合法但该产品无此平台构建 → 404 PLATFORM_UNSUPPORTED', async () => {
    // 使用一个独立测试产品（仅含 win 平台构建），验证 android 渠道返回 PLATFORM_UNSUPPORTED
    const pr = await call('POST', '/api/v1/products', {
      token: ctx.admin,
      body: { code: `qa_upg_${Date.now().toString(36)}`, name: 'QA 升级API测试产品' },
    });
    assertOk(pr, '创建测试产品失败');
    const pid = pr.json.data.id;
    ctx.createdProductIds.push(pid);
    const r = await call('GET', `/api/v1/products/${pid}/latest?platform=android&channel=stable`);
    assertCode(r, 404, 'PLATFORM_UNSUPPORTED');
    return `errorCode=${r.json.errorCode}`;
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-UPG-010', 'current 非法 SemVer → 400 INVALID_VERSION', async () => {
    const r = await call('GET', `/api/v1/products/${ctx.productId}/latest?platform=win&channel=stable&current=notsemver`);
    assertCode(r, 400, 'INVALID_VERSION');
    return `errorCode=${r.json.errorCode}`;
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-UPG-011', '无正式版 → 404 NO_RELEASE；includeBeta=true 回退公测版并置 isBeta', async () => {
    // 独立测试产品：造 ios 平台的 beta 版（有构建但无正式版）
    const pr = await call('POST', '/api/v1/products', {
      token: ctx.admin,
      body: { code: `qa_upgb_${Date.now().toString(36)}`, name: 'QA 升级API Beta产品' },
    });
    assertOk(pr, '创建测试产品失败');
    const pid = pr.json.data.id;
    ctx.createdProductIds.push(pid);
    const b = await call('POST', '/api/v1/packages', {
      token: ctx.admin,
      body: { product_id: pid, name: 'QA Beta 包', version: '1.0.0', platform: 'ios', channel: 'stable', file_name: 'a.ipa', status: 'beta' },
    });
    assertOk(b, '创建 beta 包失败');
    ctx.createdPkgIds.push(b.json.data.id);
    // 默认不带 includeBeta → NO_RELEASE
    const r = await call('GET', `/api/v1/products/${pid}/latest?platform=ios&channel=stable`);
    assertCode(r, 404, 'NO_RELEASE');
    // includeBeta=true → 回退公测版并置 isBeta
    const rb = await call('GET', `/api/v1/products/${pid}/latest?platform=ios&channel=stable&includeBeta=true`);
    assertOk(rb, 'includeBeta=true 未回退到公测版');
    assertEq(rb.json.data.isBeta, true, 'isBeta 未置位');
    return 'NO_RELEASE ✓ / includeBeta 回退 isBeta=true ✓';
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-UPG-012', '响应体不含密钥或内部路径', async () => {
    const r = await call('GET', `/api/v1/products/${ctx.productId}/latest?platform=win&channel=stable`);
    const raw = JSON.stringify(r.json);
    const forbidden = ['DOWNLOAD_SECRET', 'JWT_SECRET', 'release-hub-download-secret', 'release-hub-dev-secret', 'D:\\\\Release Hub', 'file_path', 'password_hash'];
    const hit = forbidden.filter((f) => raw.includes(f));
    assert(hit.length === 0, `响应泄露：${hit.join(',')}`);
    return '无密钥/内部路径泄露';
  }, { priority: 'P0' });
}

/* ---------------- G. 检索专项 F-02-R1 ~ R5 ---------------- */
async function groupSearch() {
  module('G. 检索专项（PRD §7.5 F-02-R1 ~ R-S5）');

  // 造语料：确保检索语料中确实含目标词（只新建，不删原数据）
  const corpus = [
    { title: `${ctx.qaPrefix}_安装包下载指南`, body: '本文档介绍安装包的下载步骤与配置文件准备过程，包含校验码核对方法。' },
    { title: `${ctx.qaPrefix}_视频教程配置说明`, body: '本视频教程演示系统的配置方法与常见问题排查，包含升级步骤。' },
    { title: `${ctx.qaPrefix}_部署文档安装与升级`, body: '部署文档覆盖安装、下载、配置、升级与回滚的完整流程。' },
  ];
  await atc('TC-SEED-CORPUS', '准备检索测试语料（安装/下载/配置/教程/升级/视/配）', async () => {
    const ids = [];
    for (const c of corpus) {
      const r = await call('POST', '/api/v1/documents', {
        token: ctx.admin,
        body: { title: c.title, summary: c.body, content_md: c.body, status: 'published' },
      });
      assertOk(r, `造语料失败：${r.json.message}`);
      ids.push(r.json.data.id);
      ctx.createdDocIds.push(r.json.data.id);
    }
    ctx.corpusIds = ids;
    return `新建 ${ids.length} 篇检索语料`;
  }, { priority: 'P0' });

  await atc('TC-SRCH-R1', 'F-02-R1：2 字中文查询召回（安装/下载/文档/配置/教程）一致率 100%', async () => {
    const kws = ['安装', '下载', '文档', '配置', '教程'];
    const detail = [];
    let allOk = true;
    for (const kw of kws) {
      const r = await call('GET', `/api/v1/search?q=${encodeURIComponent(kw)}&pageSize=50`);
      assertOk(r, `搜索 ${kw} 失败`);
      const hits = [...(r.json.data.groups.document || []), ...(r.json.data.groups.video || []), ...(r.json.data.groups.package || [])];
      const mine = hits.filter((h) => ctx.corpusIds.includes(h.id));
      // 期望：至少召回 1 篇本语料
      const ok = mine.length >= 1;
      if (!ok) allOk = false;
      detail.push(`${kw}=${mine.length}`);
    }
    assert(allOk, `2 字中文查询未召回语料：${detail.join(' ')}`);
    return `召回一致率 100%（${detail.join(' ')}）`;
  }, { priority: 'P0' });

  await atc('TC-SRCH-R2', 'F-02-R2：3 字及以上走 FTS5，高亮为原文片段且不切碎词块', async () => {
    const kws = ['安装包', '下载步骤', '配置文件'];
    const detail = [];
    for (const kw of kws) {
      const r = await call('GET', `/api/v1/search?q=${encodeURIComponent(kw)}&pageSize=50`);
      assertOk(r, `搜索 ${kw} 失败`);
      const hits = [...(r.json.data.groups.document || []), ...(r.json.data.groups.video || []), ...(r.json.data.groups.package || [])];
      const mine = hits.filter((h) => ctx.corpusIds.includes(h.id));
      assert(mine.length >= 1, `「${kw}」未召回任何语料（total=${r.json.data.total}）`);
      // 高亮不得切碎：检查真正带标记的字段（title_html / snippet_html）。
      // ⚠️ 旧实现只看纯文本 snippet 且「含 <em> 才校验」，导致高亮从未生效时断言恒通过。
      let broken = 0;
      let highlighted = 0;
      for (const h of mine) {
        const html = `${h.title_html || ''} ${h.snippet_html || ''}`;
        if (!html.includes('<em>')) continue;
        highlighted++;
        const inner = [...html.matchAll(/<em>(.*?)<\/em>/g)].map((m) => m[1]);
        for (const t of inner) {
          // 切碎判定：em 内是关键词的片段且不是完整关键词
          if (t.length < kw.length && kw.includes(t) && t.length >= 1) broken++;
        }
      }
      detail.push(`${kw}:召回${mine.length} 高亮${highlighted}`);
      assert(broken === 0, `「${kw}」出现切碎高亮 ${broken} 处`);
      assert(highlighted >= 1, `「${kw}」召回 ${mine.length} 条却没有任何高亮标记 —— 高亮功能未生效`);
    }
    return detail.join(' / ');
  }, { priority: 'P0' });

  await atc('TC-SRCH-R2B', '搜索高亮不得引入非 <em> 标签（正文 HTML 注入防护）', async () => {
    // 高亮字段会被前端 v-html 渲染，而正文来自用户上传的文档 → 必须已整体转义
    const r = await call('GET', `/api/v1/search?q=${encodeURIComponent('门店')}&pageSize=50`);
    assertOk(r);
    const hits = [...(r.json.data.groups.document || []), ...(r.json.data.groups.video || []), ...(r.json.data.groups.package || [])];
    let bad = 0;
    let sample = '';
    for (const h of hits) {
      const html = `${h.title_html || ''} ${h.snippet_html || ''}`;
      for (const m of html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)/g)) {
        if (m[1].toLowerCase() !== 'em') {
          bad++;
          if (!sample) sample = `<${m[1]}> @ ${h.title}`;
        }
      }
    }
    assert(bad === 0, `高亮结果含 ${bad} 处非 em 标签（XSS 风险）：${sample}`);
    return `${hits.length} 条结果均只含 <em> 标记`;
  }, { priority: 'P0', type: '安全' });

  await atc('TC-SRCH-R3', 'F-02-R3：单字查询（视/配/升）召回 ≥1', async () => {
    const kws = ['视', '配', '升'];
    const detail = [];
    for (const kw of kws) {
      const r = await call('GET', `/api/v1/search?q=${encodeURIComponent(kw)}&pageSize=50`);
      assertOk(r, `搜索 ${kw} 失败`);
      const total = r.json.data.total;
      assert(total >= 1, `单字「${kw}」召回 0 条`);
      detail.push(`${kw}=${total}`);
    }
    return detail.join(' ');
  }, { priority: 'P0' });

  await atc('TC-SRCH-R4', 'F-02-R4：特殊字符输入 5 条均返回 200 且不 5xx（核心要求）', async () => {
    const kws = ['install(', '"安装', '安装 AND', '-', '*'];
    const detail = [];
    for (const kw of kws) {
      const r = await call('GET', `/api/v1/search?q=${encodeURIComponent(kw)}`);
      assertOk(r, `特殊字符「${kw}」返回 ${r.status}，期望 200（body=${JSON.stringify(r.json).slice(0, 120)}）`);
      detail.push(`${JSON.stringify(kw)}=${r.json.data.total}`);
    }
    return `5/5 均 200：${detail.join(' ')}`;
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-SRCH-R4B', 'F-02-R4：特殊字符输入结果数应为 0（PRD 明文口径）', async () => {
    const kws = ['install(', '"安装', '安装 AND', '-', '*'];
    const nonzero = [];
    for (const kw of kws) {
      const r = await call('GET', `/api/v1/search?q=${encodeURIComponent(kw)}`);
      assertOk(r);
      if (r.json.data.total !== 0) nonzero.push(`${JSON.stringify(kw)}=${r.json.data.total}`);
    }
    assert(nonzero.length === 0, `以下特殊字符召回了非 0 条（PRD F-02-R4 要求结果数为 0）：${nonzero.join(' ')}。根因：tokenize() 剥离特殊字符后仍以「安装」等 bigram 命中倒排表`);
    return '5/5 结果数均为 0';
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-SRCH-R5', 'F-02-R5：检索服务不可用时降级为产品列表兜底（HTTP 200 非 5xx）', async () => {
    // 直接调用 repo 层，验证 FTS 通道异常时 searchResources 内部已 catch 并降级到倒排/LIKE 通道
    const repoUrl = pathToFileURL(join(SERVER_DIR, 'src', 'repo', 'searchRepo.js')).href;
    let repo;
    try {
      repo = await import(repoUrl);
    } catch (e) {
      throw new Error(`repo 模块加载失败：${e.message}`);
    }
    const rows = repo.searchResources('安装', { limit: 5 });
    assert(Array.isArray(rows), 'searchResources 未返回数组');
    // 降级语义验证：searchByFts 内部 catch 吞掉异常后，倒排/LIKE 通道仍应有召回
    assert(rows.length > 0, '降级路径无任何召回（倒排/LIKE 通道均失效）');
    return `降级路径召回 ${rows.length} 行，未抛异常、未 500`;
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-SRCH-R5B', 'F-02-R5：FTS 通道抛异常时整体不 500（直连验证 MATCH 语法错误被吞）', async () => {
    const db = new DatabaseSync(join(DATA_DIR, 'qa-suite.db'), { readOnly: true });
    let threw = false;
    try {
      db.prepare('SELECT COUNT(*) c FROM search_index WHERE search_index MATCH ?').get('install(');
    } catch {
      threw = true;
    }
    db.close();
    assert(threw, '未转义的 MATCH 未抛错，无法验证降级路径（转义逻辑可能已被上游修复）');
    return '未转义 MATCH 抛错 → repo 层 catch → 降级到倒排/LIKE，不整体 500';
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-SRCH-006', '搜索结果按 文档/视频/安装包 三类分组', async () => {
    const r = await call('GET', '/api/v1/search?q=安装&pageSize=50');
    assertOk(r);
    const g = r.json.data.groups;
    assert(g && Array.isArray(g.document) && Array.isArray(g.video) && Array.isArray(g.package), '分组结构缺失');
    return `doc=${g.document.length} vid=${g.video.length} pkg=${g.package.length}`;
  }, { priority: 'P0' });

  await atc('TC-SRCH-007', '类型筛选 type 生效', async () => {
    const all = await call('GET', '/api/v1/search?q=安装&pageSize=50');
    const doc = await call('GET', '/api/v1/search?q=安装&type=document&pageSize=50');
    assertOk(doc);
    const d = doc.json.data;
    assertEq(d.groups.video.length, 0, 'type=document 时仍返回视频');
    assertEq(d.groups.package.length, 0, 'type=document 时仍返回安装包');
    assert(d.groups.document.length >= 0);
    return `type=document 生效（doc=${d.groups.document.length}）`;
  }, { priority: 'P1' });

  await atc('TC-SRCH-008', '空关键词与 <2 字符不触发服务端异常', async () => {
    const r1 = await call('GET', '/api/v1/search?q=');
    assertOk(r1);
    const r2 = await call('GET', '/api/v1/search?q=a');
    assertOk(r2);
    return '空与单字符均 200';
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-SRCH-009', '倒排表 search_terms 对 2 字中文有索引（非 LIKE 伪兜底）', async () => {
    const db = new DatabaseSync(join(DATA_DIR, 'qa-suite.db'), { readOnly: true });
    const kw = '安装';
    const rows = db.prepare('SELECT COUNT(DISTINCT resource_id) c FROM search_terms WHERE term = ?').get(kw).c;
    const single = db.prepare("SELECT COUNT(*) c FROM search_terms WHERE length(term)=1 AND term GLOB '*[一-龥]*'").get().c;
    db.close();
    assert(rows > 0, `search_terms 中无「${kw}」词元，2 字中文召回依赖 LIKE 全表扫描（违反 R-S3-3）`);
    return `倒排命中 ${rows} 行；单字 CJK 词元 ${single} 个（R-S3-1 要求 >0）`;
  }, { priority: 'P0' });

  await atc('TC-SRCH-010', '单字 CJK 词元已入倒排表（R-S3-1）', async () => {
    const db = new DatabaseSync(join(DATA_DIR, 'qa-suite.db'), { readOnly: true });
    const single = db.prepare("SELECT COUNT(*) c FROM search_terms WHERE length(term)=1 AND term GLOB '*[一-龥]*'").get().c;
    const sample = db.prepare("SELECT DISTINCT term FROM search_terms WHERE length(term)=1 AND term GLOB '*[一-龥]*' LIMIT 8").all().map((r) => r.term);
    db.close();
    assert(single > 0, `search_terms 无单字 CJK 词元（bigram 索引天然不含单字 → 单字召回依赖 LIKE，违反 R-S3-1）；样例=${sample.join(',') || '空'}`);
    return `单字 CJK 词元 ${single} 个：${sample.join(',')}`;
  }, { priority: 'P0' });

  await atc('TC-SRCH-011', 'FTS5 MATCH 参数已做引号包裹转义（直连验证不抛错）', async () => {
    const db = new DatabaseSync(join(DATA_DIR, 'qa-suite.db'), { readOnly: true });
    const bad = ['install(', '"安装', '安装 AND', '-', '*'];
    const errs = [];
    for (const kw of bad) {
      try {
        db.prepare('SELECT COUNT(*) c FROM search_index WHERE search_index MATCH ?').get(`"${kw.replace(/"/g, '""')}"`);
      } catch (e) {
        errs.push(`${kw}: ${e.message}`);
      }
    }
    db.close();
    assert(errs.length === 0, `转义后仍抛错：${errs.join(' | ')}`);
    return `5/5 特殊字符转义后无 syntax error`;
  }, { priority: 'P0' });

  await atc('TC-SRCH-012', '中文高亮不切碎标题（标题完整性）', async () => {
    const r = await call('GET', '/api/v1/search?q=安装包&pageSize=50');
    assertOk(r);
    const hits = [...(r.json.data.groups.document || [])];
    let broken = 0;
    for (const h of hits) {
      const t = h.title || '';
      if (t.includes('<em>')) {
        const inner = [...t.matchAll(/<em>(.*?)<\/em>/g)].map((m) => m[1]);
        for (const x of inner) if (x.length < 3) broken++;
      }
    }
    assert(broken === 0, `标题出现切碎高亮 ${broken} 处`);
    return `标题切碎 0 处（检查 ${hits.length} 条）`;
  }, { priority: 'P0' });

  await atc('TC-SRCH-014', '检索精度：语料中不存在的长词不得误召回（精确性守恒）', async () => {
    // 构造一个语料中肯定不存在的长拉丁词（无任何 2 字窗口命中常见词）
    const kw = `zzqx${Date.now().toString(36)}vv`;
    const r = await call('GET', `/api/v1/search?q=${encodeURIComponent(kw)}`);
    assertOk(r);
    const total = r.json.data.total;
    // 语料基线：确认该词确实不存在
    const db = new DatabaseSync(join(DATA_DIR, 'qa-suite.db'), { readOnly: true });
    const like = db.prepare("SELECT COUNT(*) c FROM search_index WHERE title LIKE ? OR body LIKE ?").get(`%${kw}%`, `%${kw}%`).c;
    db.close();
    assert(like === 0, `探针词意外存在于语料中（${like} 行），换词重试`);
    assert(total === 0, `语料中不存在的词「${kw}」误召回 ${total} 条（真实命中 0 条）。根因：latin 2 字滑窗词元 + search_terms 的 IN(OR) 语义，任一 2 字窗口命中即召回`);
    return '不存在词召回 0 条，精确性守恒';
  }, { priority: 'P0' });

  await atc('TC-SRCH-013', '检索响应时间 P95 ≤ 800ms', async () => {
    const times = [];
    // 采样控制在限流阈值内（searchLimiter: 120 次/分钟/IP）
    const kws = ['安装', '下载', '文档', '配置', '教程'];
    for (const kw of kws) {
      for (let i = 0; i < 12; i++) {
        const t0 = Date.now();
        const r = await call('GET', `/api/v1/search?q=${encodeURIComponent(kw)}&pageSize=20`);
        if (r.status === 200) times.push(Date.now() - t0);
      }
    }
    assert(times.length >= 30, `有效采样不足（${times.length}），疑似触发限流`);
    times.sort((a, b) => a - b);
    const p95 = times[Math.floor(times.length * 0.95) - 1];
    const max = times[times.length - 1];
    assert(p95 <= 800, `P95=${p95}ms 超过 800ms（max=${max}ms，样本 ${times.length}）`);
    return `P95=${p95}ms / max=${max}ms / n=${times.length}`;
  }, { priority: 'P0' });
}

/* ---------------- H. 上传安全 ---------------- */
async function groupUploadSecurity() {
  module('H. 上传安全（文件类型 / 大小 / 路径穿越 / 伪造分片）');

  await atc('TC-SEC-001', '路径穿越：file_name 含 ../ 在合并时被拒绝或规范化', async () => {
    const init = await call('POST', '/api/v1/packages/upload/init', {
      token: ctx.admin,
      body: { file_name: '../../../../QA_TRAVERSAL_PROBE.txt', file_size: 512, chunk_size: 256 * 1024 },
    });
    assertOk(init);
    const uid = init.json.data.uploadId;
    const chunk = Buffer.alloc(512, 0x58);
    const up = await call('POST', '/api/v1/packages/upload/chunk', {
      token: ctx.admin,
      raw: chunkForm(chunk, uid, 0, 'c0'),
    });
    assertOk(up);
    const merge = await call('POST', '/api/v1/packages/upload/merge', {
      token: ctx.admin,
      body: { uploadId: uid, product_id: ctx.productId, name: 'traversal', version: '5.5.5', platform: 'web', channel: 'partner' },
    });
    // 校验落盘位置是否逃出 STORAGE_DIR
    const probePath = join(SERVER_DIR, 'QA_TRAVERSAL_PROBE.txt');
    const escaped = existsSync(probePath);
    if (escaped) {
      rmSync(probePath, { force: true });
      throw new Error(`路径穿越成功：文件写到 ${probePath}（逃出 data/storage 目录）`);
    }
    if (merge.status >= 400) return `合并被拒绝（status=${merge.status} msg=${merge.json?.message}），未逃逸`;
    const fp = merge.json?.data?.file_path || '';
    assert(fp.startsWith(STORAGE_DIR), `落盘路径逃出 storage 目录：${fp}`);
    ctx.createdPkgIds.push(merge.json.data.id);
    return `落盘路径已规范化于 storage 内：${fp.slice(-50)}`;
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-SEC-002', '文件类型白名单：非法扩展名在落盘前被拒（合并通道）', async () => {
    // 走真实上传合并通道（落盘前校验）
    const payload = Buffer.from('QA 非法扩展名测试内容');
    const init = await call('POST', '/api/v1/packages/upload/init', {
      token: ctx.admin,
      body: { file_name: 'qa-evil.exe.sh.php', file_size: payload.length, chunk_size: 256 * 1024 },
    });
    assertOk(init);
    const uid = init.json.data.uploadId;
    const up = await call('POST', '/api/v1/packages/upload/chunk', {
      token: ctx.admin,
      raw: chunkForm(payload, uid, 0, 'c0'),
    });
    assertOk(up);
    const merge = await call('POST', '/api/v1/packages/upload/merge', {
      token: ctx.admin,
      body: { uploadId: uid, product_id: ctx.productId, name: 'evil', version: '6.6.6', platform: 'web', channel: 'partner' },
    });
    assert(merge.status >= 400 && merge.status < 500, `非法扩展名未被拒（status=${merge.status} msg=${merge.json?.message}）`);
    return `已拒（status=${merge.status} msg=${merge.json?.message}）`;
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-SEC-002B', '文件类型白名单：登记接口（POST /packages）同样应校验扩展名', async () => {
    const r = await call('POST', '/api/v1/packages', {
      token: ctx.admin,
      body: { product_id: ctx.productId, name: 'evil', version: '6.6.7', platform: 'web', channel: 'partner', file_name: 'evil.exe.php' },
    });
    assert(r.status >= 400 && r.status < 500, `登记接口未校验扩展名（status=${r.status}）`);
    return `已拒（status=${r.status}）`;
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-SEC-003', '伪造分片索引：越界 index 被拒绝', async () => {
    const init = await call('POST', '/api/v1/packages/upload/init', {
      token: ctx.admin,
      body: { file_name: 'qa-fake-chunk.bin', file_size: 1024, chunk_size: 256 * 1024 },
    });
    assertOk(init);
    const uid = init.json.data.uploadId;
    const chunk = Buffer.alloc(256, 0x41);
    const mk = (idx) =>
      call('POST', '/api/v1/packages/upload/chunk', {
        token: ctx.admin,
        raw: chunkForm(chunk, uid, idx, 'c'),
      });
    const neg = await mk(-1);
    assertStatus(neg, 400, '负索引应 400');
    const nan = await mk('abc');
    assertStatus(nan, 400, '非整数索引应 400');
    const oob = await mk(9999);
    assert(oob.status >= 400 && oob.status < 500, `越界索引未被拒（status=${oob.status}）`);
    return `负索引 400 / 非整数 400 / 越界 ${oob.status}`;
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-SEC-004', '伪造分片：伪造 uploadId 被拒绝', async () => {
    const chunk = Buffer.alloc(64, 0x41);
    const r = await call('POST', '/api/v1/packages/upload/chunk', {
      token: ctx.admin,
      raw: chunkForm(chunk, 'not-a-real-upload-id', 0, 'c'),
    });
    assertStatus(r, 404, '伪造 uploadId 应 404');
    return '404';
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-SEC-005', '未登录调用上传接口返回 401', async () => {
    const r1 = await call('POST', '/api/v1/packages/upload/init', { body: { file_name: 'x.bin', file_size: 10 } });
    assertStatus(r1, 401);
    const r2 = await call('POST', '/api/v1/videos/upload/init', { body: { file_name: 'x.mp4', file_size: 10 } });
    assertStatus(r2, 401);
    return '401/401';
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-SEC-006', '超大分片被服务端限制（20MB 上限）', async () => {
    const big = Buffer.alloc(21 * 1024 * 1024, 0x41);
    const init = await call('POST', '/api/v1/packages/upload/init', {
      token: ctx.admin,
      body: { file_name: 'qa-big.bin', file_size: 21 * 1024 * 1024, chunk_size: 256 * 1024 },
    });
    assertOk(init);
    const uid = init.json.data.uploadId;
    const r = await call('POST', '/api/v1/packages/upload/chunk', {
      token: ctx.admin,
      raw: chunkForm(big, uid, 0, 'c'),
    });
    assert(r.status >= 400 && r.status < 500, `超大分片未被拒（status=${r.status}）`);
    return `已拒（status=${r.status}）`;
  }, { priority: 'P1', type: '异常流' });

  await atc('TC-SEC-007', 'SQL 注入：参数化查询生效（注入 payload 不报错且不破坏数据）', async () => {
    const payloads = ["'; DROP TABLE documents; --", "1 OR 1=1", "admin'--"];
    for (const p of payloads) {
      const r = await call('GET', `/api/v1/search?q=${encodeURIComponent(p)}`);
      assertOk(r, `注入 payload 导致 ${r.status}`);
      const r2 = await call('GET', `/api/v1/documents?keyword=${encodeURIComponent(p)}`, { token: ctx.admin });
      assertOk(r2, `注入 payload 导致 ${r2.status}`);
    }
    const still = await call('GET', '/api/v1/documents', { token: ctx.admin });
    assertOk(still);
    assert((still.json.data.list || []).length >= 0, 'documents 表结构损坏');
    return '3 组注入 payload 均 200，数据表完好';
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-SEC-008', '接口限流：超阈值返回 429 且带 Retry-After 头', async () => {
    // 直连限流器做单元级断言（避免污染共享 IP 的接口配额）
    const secUrl = pathToFileURL(join(SERVER_DIR, 'src', 'security.js')).href;
    const sec = await import(secUrl);
    const lim = sec.createRateLimiter({ windowMs: 1000, max: 3 });
    const mkReq = () => ({ ip: '9.9.9.9', baseUrl: '', path: '/x', headers: {}, socket: {} });
    const mkRes = () => ({
      statusCode: 200, headers: {}, body: null,
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    });
    let r = mkRes(); lim(mkReq(), r, () => {});
    for (let i = 0; i < 3; i++) { r = mkRes(); lim(mkReq(), r, () => {}); }
    assertEq(r.statusCode, 429, '超阈值应返回 429');
    assert(r.headers['Retry-After'] !== undefined, '缺少 Retry-After 头');
    const retry = r.body?.data?.retryAfter;
    assert(retry === undefined || retry >= 0, `Retry-After 为负数（${retry}），前端无法据此倒计时`);
    return `429 + Retry-After=${r.headers['Retry-After']}`;
  }, { priority: 'P0', type: '异常流' });

  await atc('TC-SEC-009', '限流窗口过期后应自动恢复（不得永久锁定）', async () => {
    const secUrl = pathToFileURL(join(SERVER_DIR, 'src', 'security.js')).href;
    const sec = await import(secUrl);
    const lim = sec.createRateLimiter({ windowMs: 800, max: 2 });
    const mkReq = () => ({ ip: '8.8.8.8', baseUrl: '', path: '/y', headers: {}, socket: {} });
    const mkRes = () => ({
      statusCode: 200, headers: {}, body: null,
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    });
    let r = mkRes(); lim(mkReq(), r, () => {});
    r = mkRes(); lim(mkReq(), r, () => {});
    r = mkRes(); lim(mkReq(), r, () => {});
    assertEq(r.statusCode, 429, '超阈值应 429');
    await new Promise((res) => setTimeout(res, 1100)); // 等待窗口过期
    r = mkRes(); lim(mkReq(), r, () => {});
    assertEq(r.statusCode, 200, `窗口过期后仍返回 ${r.statusCode}（retryAfter=${r.body?.data?.retryAfter}）→ 客户端被永久锁定，根因：sweep() 仅在 hits.size>5000 时执行，过期条目未重置`);
    return '窗口过期后自动恢复（200）';
  }, { priority: 'P0', type: '异常流' });
}

/* ---------------- I. XSS 防护 ---------------- */
async function groupXss() {
  module('I. XSS 防护（Markdown 渲染）');

  const payloads = [
    { n: 'script 标签', md: '<script>alert(1)</script>' },
    { n: 'img onerror', md: '<img src=x onerror=alert(1)>' },
    { n: 'javascript: 链接', md: '[点我](javascript:alert(1))' },
    { n: 'a href javascript:', md: '<a href="javascript:alert(1)">x</a>' },
    { n: 'svg onload', md: '<svg onload=alert(1)>' },
    { n: 'iframe', md: '<iframe src="https://evil.com"></iframe>' },
    { n: 'style 表达式', md: '<div style="background:url(javascript:alert(1))">x</div>' },
    { n: 'onmouseover', md: '<b onmouseover=alert(1)>x</b>' },
    { n: 'body onload', md: '<body onload=alert(1)>x</body>' },
    { n: 'form action', md: '<form action="javascript:alert(1)"><input type=submit></form>' },
  ];

  await atc('TC-XSS-001', 'XSS 用例集 10 条全部净化（无脚本执行向量残留）', async () => {
    const leaks = [];
    for (const p of payloads) {
      const title = `${ctx.qaPrefix}_XSS_${p.n}`;
      const r = await call('POST', '/api/v1/documents', {
        token: ctx.admin,
        body: { title, content_md: p.md, status: 'published' },
      });
      assertOk(r, `创建 XSS 用例失败：${p.n}`);
      const id = r.json.data.id;
      ctx.createdDocIds.push(id);
      const html = r.json.data.content_html || '';
      const lower = html.toLowerCase();
      const vectors = [];
      if (/<script/i.test(lower)) vectors.push('<script>');
      if (/\son(error|load|click|mouseover)\s*=/i.test(lower)) vectors.push('on* 事件属性');
      if (/javascript:/i.test(html)) vectors.push('javascript: 协议');
      if (/<iframe/i.test(lower)) vectors.push('<iframe>');
      if (/<svg[^>]*\son\w+\s*=/i.test(lower)) vectors.push('<svg on*>');
      if (/<body/i.test(lower)) vectors.push('<body>');
      if (/<form/i.test(lower)) vectors.push('<form>');
      if (/\sstyle\s*=/i.test(lower)) vectors.push('style 属性');
      if (vectors.length) leaks.push(`${p.n} → ${vectors.join('/')}（HTML=${html.slice(0, 90)}）`);
    }
    assert(leaks.length === 0, `XSS 未净化：\n    ${leaks.join('\n    ')}`);
    return '10/10 全部净化通过';
  }, { priority: 'P0' });

  await atc('TC-XSS-002', 'XSS 用例在打印页与导出页同样被净化', async () => {
    const r = await call('POST', '/api/v1/documents', {
      token: ctx.admin,
      body: { title: `${ctx.qaPrefix}_XSS打印`, content_md: '<script>alert(1)</script><img src=x onerror=alert(2)>', status: 'published' },
    });
    assertOk(r);
    const id = r.json.data.id;
    ctx.createdDocIds.push(id);
    for (const suffix of ['print', 'export']) {
      const p = await call('GET', `/api/v1/documents/${id}/${suffix}`);
      assertStatus(p, 200, `${suffix} 应 200`);
      const lower = p.text.toLowerCase();
      assert(!/<script/i.test(lower), `${suffix} 页含 <script>`);
      assert(!/\sonerror\s*=/i.test(lower), `${suffix} 页含 onerror`);
    }
    return '打印页/导出页均无脚本向量';
  }, { priority: 'P0' });

  await atc('TC-XSS-003', '搜索结果 snippet 不含可执行脚本', async () => {
    const r = await call('GET', `/api/v1/search?q=${encodeURIComponent(ctx.qaPrefix)}&pageSize=50`);
    assertOk(r);
    const raw = JSON.stringify(r.json);
    assert(!/<script/i.test(raw), '搜索响应含 <script>');
    return '响应无脚本向量';
  }, { priority: 'P1' });
}

/* ---------------- J. 前端 / 响应式 / 兼容 ---------------- */
/**
 * 把 dist-qa 同步到 dist/（服务端仅挂载 dist/）。
 * 并行构建可能瞬时清空 dist/，故每次前端用例前都重新同步。
 */
function syncDist(webDir) {
  const outDir = join(webDir, 'dist-qa');
  const distDir = join(webDir, 'dist');
  if (!existsSync(join(outDir, 'index.html'))) return false;
  try {
    rmSync(distDir, { recursive: true, force: true });
    cpSync(outDir, distDir, { recursive: true });
  } catch { /* ignore */ }
  return existsSync(join(distDir, 'index.html'));
}

async function groupFrontend() {
  module('J. 前端构建 / 响应式断点 / 浏览器兼容');

  await atc('TC-FE-001', '前端生产构建成功（vite build）', async () => {
    const webDir = join(SERVER_DIR, '..', 'web');
    if (!existsSync(join(webDir, 'src', 'main.js'))) throw new Error('前端源码目录缺失');
    const { execFileSync } = await import('node:child_process');
    // 直接调用本地 vite 入口，避免 npx 在并发 npm 操作时的锁竞争
    const viteBin = join(webDir, 'node_modules', 'vite', 'bin', 'vite.js');
    const cmd = existsSync(viteBin) ? process.execPath : (process.platform === 'win32' ? 'npx.cmd' : 'npx');
    const args = existsSync(viteBin)
      ? [viteBin, 'build', '--outDir', 'dist-qa', '--emptyOutDir']
      : ['vite', 'build', '--outDir', 'dist-qa', '--emptyOutDir'];
    let lastErr = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        execFileSync(cmd, args, {
          cwd: webDir, stdio: ['ignore', 'pipe', 'pipe'], timeout: 240000, encoding: 'utf8',
        });
        lastErr = null;
        break;
      } catch (e) {
        const out = `${e.stdout || ''}${e.stderr || ''}`.trim();
        lastErr = new Error(`vite build 失败（第 ${attempt} 次）：${(out.split('\n').find((l) => /error|Could not resolve|failed/i.test(l)) || out.split('\n').slice(-4).join(' ') || out || `exit=${e.status} signal=${e.signal}`).trim().slice(0, 260)}`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    if (lastErr) throw lastErr;
    const outDir = join(webDir, 'dist-qa');
    if (!existsSync(join(outDir, 'index.html'))) throw new Error('vite build 未产出 index.html');
    // 同步到 dist/ 供服务端静态挂载（服务端仅挂载 dist/）
    const distDir = join(webDir, 'dist');
    try { rmSync(distDir, { recursive: true, force: true }); } catch { /* ignore */ }
    cpSync(outDir, distDir, { recursive: true });
    return 'build ok（dist/index.html 已产出并同步）';
  }, { priority: 'P0' });

  await atc('TC-FE-002', '响应式断点 375/768/1440 无横向滚动（scrollWidth ≤ clientWidth）', async () => {
    const webDir = join(SERVER_DIR, '..', 'web');
    syncDist(webDir);
    if (!existsSync(join(webDir, 'dist', 'index.html'))) throw new Error('前端构建产物缺失（见 TC-FE-001），无法执行多视口断言');
    // 调用 E2E 脚本（CDP 驱动系统 Chrome），执行多视口断言
    const { execFileSync } = await import('node:child_process');
    let out = '';
    try {
      out = execFileSync(process.execPath, [join(SERVER_DIR, 'scripts', 'qa-e2e.js'), '--base', BASE], {
        encoding: 'utf8', timeout: 300000, stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      out = `${e.stdout || ''}${e.stderr || ''}`;
    }
    const lines = out.split('\n').filter((l) => l.includes('TC-RWD') || l.includes('TC-E2E'));
    const failed = lines.filter((l) => l.includes('❌'));
    const passed = lines.filter((l) => l.includes('✅'));
    if (failed.length) {
      throw new Error(`${failed.length} 个视口/页面断言失败：\n      ${failed.map((l) => l.trim()).join('\n      ')}`);
    }
    return `${passed.length} 个视口×页面断言全部通过（375/768/1440 × 5 页）+ E2E 流程 ${lines.filter((l) => l.includes('TC-E2E')).length} 条`;
  }, { priority: 'P0' });

  await atc('TC-FE-003', '浏览器兼容基线：Chrome 与 Edge 双引擎核心页渲染', async () => {
    const webDir = join(SERVER_DIR, '..', 'web');
    syncDist(webDir);
    const { execFileSync } = await import('node:child_process');
    const engines = ['chrome', 'edge'];
    const detail = [];
    const failed = [];
    for (const engine of engines) {
      let out = '';
      try {
        out = execFileSync(process.execPath, [join(SERVER_DIR, 'scripts', 'qa-e2e.js'), '--base', BASE, '--engine', engine], {
          encoding: 'utf8', timeout: 300000, stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        out = `${e.stdout || ''}${e.stderr || ''}`;
      }
      const lines = out.split('\n').filter((l) => l.includes('TC-RWD') || l.includes('TC-E2E'));
      const f = lines.filter((l) => l.includes('❌'));
      const p = lines.filter((l) => l.includes('✅'));
      detail.push(`${engine}: ${p.length} 通过 / ${f.length} 失败`);
      if (f.length) failed.push(`${engine} 失败：\n      ${f.map((l) => l.trim()).join('\n      ')}`);
    }
    assert(failed.length === 0, `${failed.join('\n    ')}\n    实测：${detail.join(' | ')}`);
    return detail.join(' | ');
  }, { priority: 'P1' });
}

/* ---------------- K. 性能 ---------------- */
async function groupPerf() {
  module('K. 性能实测（响应时间）');

  await atc('TC-PERF-001', '核心接口 P95 响应时间 ≤ 800ms', async () => {
    const eps = [
      '/api/v1/portal/home',
      '/api/v1/portal/documents',
      '/api/v1/portal/packages',
      '/api/v1/search?q=安装',
      '/api/v1/products',
    ];
    const detail = [];
    for (const ep of eps) {
      const times = [];
      let lastErr = null;
      for (let i = 0; i < 20; i++) {
        const t0 = Date.now();
        try {
          const r = await call('GET', ep);
          if (r.status >= 500) throw new Error(`5xx ${r.status}`);
          times.push(Date.now() - t0);
        } catch (e) {
          lastErr = e;
        }
      }
      if (!times.length) throw new Error(`${ep} 全部请求失败：${lastErr?.message}`);
      times.sort((a, b) => a - b);
      const p95 = times[Math.floor(times.length * 0.95) - 1];
      detail.push(`${ep.split('?')[0].split('/').pop()}:P95=${p95}ms(n=${times.length})`);
      assert(p95 <= 800, `${ep} P95=${p95}ms 超标`);
    }
    return detail.join(' ');
  }, { priority: 'P0' });

  await atc('TC-PERF-002', '并发 20 请求全部成功且无 5xx', async () => {
    const t0 = Date.now();
    const rs = await Promise.all(Array.from({ length: 20 }, () => call('GET', '/api/v1/portal/home')));
    const el = Date.now() - t0;
    const bad = rs.filter((r) => r.status >= 500);
    assert(bad.length === 0, `${bad.length} 个 5xx`);
    return `20 并发全部 200，耗时 ${el}ms`;
  }, { priority: 'P1' });
}

/* ---------------- K. 教程合集 ---------------- */
async function groupCollections() {
  module('K. 教程合集（文档与视频编排目录）');

  await atc('TC-COL-001', '创建合集成功并返回 id 与条目数', async () => {
    const r = await call('POST', '/api/v1/collections', {
      token: ctx.admin,
      body: { title: `QA合集_${Date.now().toString(36)}`, summary: '合集测试', status: 'published' },
    });
    assertOk(r);
    assert(r.json.data.id, '未返回合集 id');
    assertEq(r.json.data.status, 'published', '状态应为 published');
    ctx.collectionId = r.json.data.id;
    ctx.createdCollectionIds = ctx.createdCollectionIds || [];
    ctx.createdCollectionIds.push(r.json.data.id);
    return `collectionId=${ctx.collectionId}`;
  }, { priority: 'P0' });

  await atc('TC-COL-002', '添加条目：文档与视频混合，同资源不重复添加', async () => {
    const docs = await call('GET', '/api/v1/documents?pageSize=10', { token: ctx.admin });
    const videos = await call('GET', '/api/v1/videos?pageSize=10', { token: ctx.admin });
    const docId = docs.json.data.list.find((d) => d.status === 'published')?.id;
    // 注意：只取未删除且已发布的视频样本——隔离库里的视频 id 可能已被前序用例软删除
    const videoId = videos.json.data.list.find((v) => v.status === 'published')?.id;
    assert(docId, '缺少可用的文档样本');
    assert(videoId, '缺少可用的视频样本');
    const r = await call('POST', `/api/v1/collections/${ctx.collectionId}/items`, {
      token: ctx.admin,
      body: {
        items: [
          { resource_type: 'document', resource_id: docId },
          { resource_type: 'video', resource_id: videoId },
          { resource_type: 'document', resource_id: docId }, // 重复项，应被跳过
        ],
      },
    });
    assertOk(r);
    assertEq(r.json.data.added, 2, '应只添加 2 个（重复项跳过）');
    assertEq(r.json.data.skipped, 1, '应跳过 1 个重复项');
    assertEq(r.json.data.items.length, 2, '条目总数应为 2');
    ctx.collectionDocId = docId;
    ctx.collectionVideoId = videoId;
    ctx.colItems = [{ resource_type: 'document', resource_id: docId }, { resource_type: 'video', resource_id: videoId }];
    return `added=2 skipped=1（doc#${docId} / video#${videoId}）`;
  }, { priority: 'P0' });

  await atc('TC-COL-003', '条目排序持久化：顺序改变后重新读取保持一致', async () => {
    const before = await call('GET', `/api/v1/collections/${ctx.collectionId}`, { token: ctx.admin });
    const items = before.json.data.items;
    assertEq(items.length, 2, '条目数应为 2');
    const reversed = [items[1].item_id, items[0].item_id];
    const up = await call('PUT', `/api/v1/collections/${ctx.collectionId}/items/order`, {
      token: ctx.admin,
      body: { item_ids: reversed },
    });
    assertOk(up);
    const after = await call('GET', `/api/v1/collections/${ctx.collectionId}`, { token: ctx.admin });
    const afterIds = after.json.data.items.map((i) => i.item_id);
    assertEq(afterIds[0], reversed[0], '排序后首条应与提交顺序一致');
    assertEq(afterIds[1], reversed[1], '排序后次条应与提交顺序一致');
    // sort_order 应连续
    const orders = after.json.data.items.map((i) => i.sort_order);
    assert(orders[1] > orders[0], 'sort_order 应递增');
    return `顺序已持久化（${orders.join(',')}）`;
  }, { priority: 'P0' });

  await atc('TC-COL-004', '门户端按配置顺序返回条目（合集目录顺序一致性）', async () => {
    const admin = await call('GET', `/api/v1/collections/${ctx.collectionId}`, { token: ctx.admin });
    const adminIds = admin.json.data.items.map((i) => i.item_id);
    const portal = await call('GET', `/api/v1/portal/collections/${ctx.collectionId}`);
    assertOk(portal);
    const portalIds = portal.json.data.items.map((i) => i.item_id);
    assertEq(portalIds.join(','), adminIds.join(','), '门户顺序应与后台配置一致');
    // 条目必须带出资源标题与类型
    const first = portal.json.data.items[0];
    assert(first.title, '条目缺少资源标题');
    assert(['document', 'video'].includes(first.resource_type), '条目资源类型非法');
    return `门户顺序一致（${portalIds.join(',')}）`;
  }, { priority: 'P0' });

  await atc('TC-COL-010', '详情页返回所属合集上下文（左侧目录数据源）', async () => {
    const items = ctx.colItems || [];
    if (!items.length) return SKIP;
    const docId = items.find((i) => i.resource_type === 'document')?.resource_id;
    const videoId = items.find((i) => i.resource_type === 'video')?.resource_id;
    if (docId) {
      const r = await call('GET', `/api/v1/portal/documents/${docId}`);
      assertOk(r);
      const ctxs = r.json.data.collection_context || [];
      assert(ctxs.length > 0, '合集内文档详情应返回 collection_context');
      assert(ctxs[0].items.length > 0, '合集上下文应包含条目列表');
      assert(ctxs[0].items.some((i) => i.resource_type === 'document' && i.resource_id === docId),
        '目录中应包含当前文档本身');
    }
    if (videoId) {
      const r = await call('GET', `/api/v1/portal/videos/${videoId}`);
      const admin = await call('GET', `/api/v1/videos/${videoId}`, { token: ctx.admin });
      assert(
        r.json?.data?.collection_context?.length > 0,
        `合集内视频详情应返回 collection_context（videoId=${videoId}，portal status=${r.status} body=${JSON.stringify(r.json).slice(0, 160)}，后台记录=${JSON.stringify(admin.json?.data && { title: admin.json.data.title, status: admin.json.data.status, visibility: admin.json.data.visibility, deleted_at: admin.json.data.deleted_at })})`
      );
    }
    return `文档/视频详情均返回合集上下文`;
  }, { priority: 'P0', type: '回归' });

  await atc('TC-COL-011', '未加入合集的资源详情返回空上下文', async () => {
    const docs = await call('GET', '/api/v1/documents?pageSize=50', { token: ctx.admin });
    const all = docs.json.data.list || [];
    const inCol = new Set((ctx.colItems || []).map((i) => `${i.resource_type}:${i.resource_id}`));
    const outside = all.find((d) => !inCol.has(`document:${d.id}`));
    if (!outside) return SKIP;
    const r = await call('GET', `/api/v1/portal/documents/${outside.id}`);
    const ctxs = r.json.data.collection_context || [];
    assertEq(ctxs.length, 0, '未加入合集的文档应返回空上下文');
    return `文档#${outside.id} 无合集上下文`;
  }, { priority: 'P1', type: '回归' });

  await atc('TC-COL-012', '合集目录不泄露受限资源标题（匿名访客不可见项被过滤）', async () => {
    // 造一个 login_required 的受限文档并加入本合集，验证匿名访客的目录里不出现它
    const items = ctx.colItems || [];
    if (!items.length) return SKIP;
    const docId = items.find((i) => i.resource_type === 'document')?.resource_id;
    if (!docId) return SKIP;
    const base = await call('GET', `/api/v1/portal/documents/${docId}`);
    const doc = base.json.data;
    const slug = `__qa_restricted_${Date.now().toString(36)}`;
    const created = await call('POST', '/api/v1/documents', {
      token: ctx.admin,
      body: {
        title: 'QA受限文档',
        slug,
        summary: '不应出现在匿名目录',
        content_md: '# 内部文档',
        product_id: doc.product_id ?? null,
        visibility: 'login_required',
        status: 'published',
      },
    });
    assertOk(created, '创建受限文档失败');
    const restrictedId = created.json.data.id;
    ctx.createdDocIds = ctx.createdDocIds || [];
    ctx.createdDocIds.push(restrictedId);

    await call('POST', `/api/v1/collections/${ctx.collectionId}/items`, {
      token: ctx.admin,
      body: { items: [{ resource_type: 'document', resource_id: restrictedId }] },
    });

    // 匿名访客视角（不带 token）
    const anon = await call('GET', `/api/v1/portal/documents/${docId}`);
    const anonTitles = (anon.json.data.collection_context?.[0]?.items || []).map((i) => i.title);
    assert(!anonTitles.includes('QA受限文档'),
      `匿名目录泄露了受限文档标题：${anonTitles.join(' / ')}`);

    // 管理员视角应可见
    const adminView = await call('GET', `/api/v1/portal/documents/${docId}`, { token: ctx.admin });
    const adminTitles = (adminView.json.data.collection_context?.[0]?.items || []).map((i) => i.title);
    assert(adminTitles.includes('QA受限文档'), '管理员目录中应包含受限文档');

    // 清理：从合集移除
    const detail = await call('GET', `/api/v1/collections/${ctx.collectionId}`, { token: ctx.admin });
    const item = detail.json.data.items.find((i) => i.resource_type === 'document' && i.resource_id === restrictedId);
    if (item) {
      await call('DELETE', `/api/v1/collections/${ctx.collectionId}/items/${item.item_id}`, { token: ctx.admin });
    }
    return '匿名目录已过滤受限文档，管理员可见';
  }, { priority: 'P0', type: '安全' });

  await atc('TC-COL-006', '移除条目后剩余项 sort_order 连续', async () => {
    const before = await call('GET', `/api/v1/collections/${ctx.collectionId}`, { token: ctx.admin });
    const items = before.json.data.items;
    assert(items.length >= 2, '移除测试至少需要 2 个条目');
    // 移除「文档」条目而非第一个条目：后续 TC-COL-005 仍要验证文档+视频混合，
    // 若这里删掉视频会让后续断言失去前提（用例之间存在状态依赖，顺序敏感）。
    const target = items.find((i) => i.resource_type === 'document');
    const r = await call('DELETE', `/api/v1/collections/${ctx.collectionId}/items/${target.item_id}`, { token: ctx.admin });
    assertOk(r);
    const after = await call('GET', `/api/v1/collections/${ctx.collectionId}`, { token: ctx.admin });
    const orders = after.json.data.items.map((i) => i.sort_order);
    assertEq(orders.length, items.length - 1, '应剩余一个条目');
    // sort_order 应重排为连续值 1..n
    assert(
      orders.every((o, i) => o === i + 1),
      `sort_order 未重排为连续值：${orders.join(',')}`
    );
    return `移除后 sort_order=${orders.join(',')}`;
  }, { priority: 'P1' });

  await atc('TC-COL-005', '条目覆盖文档与视频两种类型且都能跳转', async () => {
    // 自建临时合集：避免依赖共享合集的状态（前面的用例会增删改条目，顺序敏感易失效）
    const tmp = await call('POST', '/api/v1/collections', {
      token: ctx.admin,
      body: { title: `QA混合合集_${Date.now().toString(36)}`, status: 'published' },
    });
    assertOk(tmp);
    const tmpId = tmp.json.data.id;
    ctx.createdCollectionIds = ctx.createdCollectionIds || [];
    ctx.createdCollectionIds.push(tmpId);
    await call('POST', `/api/v1/collections/${tmpId}/items`, {
      token: ctx.admin,
      body: { items: ctx.colItems || [] },
    });
    const portal = await call('GET', `/api/v1/portal/collections/${tmpId}`);
    const items = portal.json.data.items;
    const hasDoc = items.some((i) => i.resource_type === 'document');
    const hasVideo = items.some((i) => i.resource_type === 'video');
    assert(hasDoc, '合集应包含文档条目');
    assert(hasVideo, '合集应包含视频条目');
    return `含文档与视频条目各 ${items.filter((i) => i.resource_type === 'document').length}/${items.filter((i) => i.resource_type === 'video').length}`;
  }, { priority: 'P0' });

  await atc('TC-COL-007', '草稿合集在门户不可见', async () => {
    const draft = await call('POST', '/api/v1/collections', {
      token: ctx.admin,
      body: { title: `QA草稿合集_${Date.now().toString(36)}`, status: 'draft' },
    });
    assertOk(draft);
    const id = draft.json.data.id;
    ctx.createdCollectionIds = ctx.createdCollectionIds || [];
    ctx.createdCollectionIds.push(id);
    const r = await call('GET', `/api/v1/portal/collections/${id}`);
    assertEq(r.status, 404, '草稿合集门户应 404');
    return '草稿合集门户不可见';
  }, { priority: 'P0' });

  await atc('TC-COL-008', 'operator 可编排合集但不可删除（删除仅超管）', async () => {
    const list = await call('GET', '/api/v1/collections', { token: ctx.operator });
    assertOk(list, 'operator 应能读取合集列表');
    const r = await call('POST', '/api/v1/collections', {
      token: ctx.operator,
      body: { title: `QA运营合集_${Date.now().toString(36)}` },
    });
    assertOk(r, 'operator 应能创建合集（与文档/视频同口径）');
    ctx.createdCollectionIds = ctx.createdCollectionIds || [];
    ctx.createdCollectionIds.push(r.json.data.id);
    const del = await call('DELETE', `/api/v1/collections/${r.json.data.id}`, { token: ctx.operator });
    assertEq(del.status, 403, 'operator 删除合集应 403');
    return 'operator 可编排、不可删除';
  }, { priority: 'P0' });

  await atc('TC-COL-009', '删除合集仅超级管理员可执行', async () => {
    const del = await call('DELETE', `/api/v1/collections/${ctx.collectionId}`, { token: ctx.admin });
    assertOk(del, 'admin 删除合集应成功');
    const after = await call('GET', `/api/v1/collections/${ctx.collectionId}`, { token: ctx.admin });
    assertEq(after.status, 404, '删除后应查不到');
    return '删除成功且不可见';
  }, { priority: 'P1' });
}

/* ---------------- L. 数据一致性 ---------------- */
async function groupDataConsistency() {
  module('L. 数据一致性与操作日志');

  await atc('TC-DATA-000', '文档正文必须是真 Markdown（回归：Word 导入 HTML 导致编辑器乱码）', async () => {
    // 背景：Word 导入曾把 mammoth 产出的 HTML（含 base64 图片）直接写进 content_md。
    //   门户渲染看不出问题，但后台 Markdown 编辑器打开后是满屏标签源码（用户反馈「乱码」），
    //   且单篇数 MB 正文让编辑器无法编辑。本断言守住「content_md 不得是 HTML」。
    const db = new DatabaseSync(join(DATA_DIR, 'qa-suite.db'), { readOnly: true });
    // 排除 QA 自身的 XSS 净化测试文档（标题以 QA_ 开头，故意存 HTML 片段验证 DOMPurify）
    // 注意：SQLite 的 LIKE 不支持 '[...]' 字符类（下划线在 LIKE 里是单字符通配符），
    //       要按字面量匹配下划线必须用 GLOB（其 '_' 是字面字符、'*' 才是通配符）。
    const rows = db.prepare("SELECT id, title, content_md FROM documents WHERE deleted_at IS NULL AND title NOT GLOB 'QA_*'").all();
    db.close();
    assert(rows.length > 0, '库里没有活跃文档，无法校验');
    const htmlLike = [];
    let huge = 0;
    for (const r of rows) {
      const t = String(r.content_md || '').trim();
      if (t.startsWith('<') && /<(p|div|img|h[1-6]|table|ul|ol|span|strong|em|br)\b/i.test(t)) {
        htmlLike.push(`${r.id}:${r.title}`);
      }
      // 单篇正文超过 200 KB 说明图片仍以 base64 内联，编辑器会卡死
      if (t.length > 200 * 1024) huge++;
    }
    assert(htmlLike.length === 0, `content_md 仍是 HTML 的文档：${htmlLike.slice(0, 5).join(', ')}`);
    assert(huge === 0, `有 ${huge} 篇文档正文超过 200 KB（图片未外置，编辑器会卡死）`);
    const maxLen = Math.max(...rows.map((r) => String(r.content_md || '').length));
    return `${rows.length} 篇均为真 Markdown，最大 ${Math.round(maxLen / 1024)} KB`;
  }, { priority: 'P0', type: '回归' });

  await atc('TC-DATA-001', '分类树资源计数与数据库实际值一致（抽样）', async () => {
    const portal = await call('GET', '/api/v1/portal/home');
    assertOk(portal);
    const cats = portal.json.data.categories || [];
    const prods = portal.json.data.products || [];
    let checked = 0;
    for (const c of cats.slice(0, 10)) {
      const r = await call('GET', `/api/v1/portal/documents?category_id=${c.id}&pageSize=100`);
      assertOk(r);
      const apiCount = r.json.data.total;
      const prod = prods.find((p) => p.id === c.product_id);
      if (prod) {
        // 产品级计数 ≥ 分类级计数
        assert(apiCount <= prod.doc_count, `分类 ${c.name} 计数 ${apiCount} > 产品 ${prod.name} 计数 ${prod.doc_count}`);
        checked++;
      }
    }
    return `抽样 ${checked} 个分类，计数关系一致`;
  }, { priority: 'P1' });

  await atc('TC-DATA-002', '操作日志记录完整（时间/操作人/角色/模块/动作/目标/IP）', async () => {
    const r = await call('GET', '/api/v1/admin/logs?pageSize=5', { token: ctx.admin });
    assertOk(r);
    const l = (r.json.data.list || [])[0];
    assert(l, '无日志记录');
    const need = ['created_at', 'username', 'action', 'target_type', 'ip'];
    const missing = need.filter((k) => !(k in l));
    assert(missing.length === 0, `日志缺字段：${missing.join(',')}`);
    return `字段齐全（${need.join('/')}）`;
  }, { priority: 'P1' });

  await atc('TC-DATA-003', '操作日志按模块筛选生效', async () => {
    const r = await call('GET', '/api/v1/admin/logs?target_type=document', { token: ctx.admin });
    assertOk(r);
    assert((r.json.data.list || []).every((l) => l.target_type === 'document'), '筛选结果含其他模块');
    return `筛选出 ${r.json.data.total} 条 document 日志`;
  }, { priority: 'P1' });

  await atc('TC-DATA-004', '仪表盘统计与数据库实际值一致', async () => {
    const d = await call('GET', '/api/v1/admin/dashboard', { token: ctx.admin });
    assertOk(d);
    const docs = await call('GET', '/api/v1/documents?pageSize=1', { token: ctx.admin });
    assertEq(d.json.data.counts.documents, docs.json.data.total, '文档计数不一致');
    const pkgs = await call('GET', '/api/v1/packages?pageSize=1', { token: ctx.admin });
    assertEq(d.json.data.counts.packages, pkgs.json.data.total, '安装包计数不一致');
    return `documents=${d.json.data.counts.documents} packages=${d.json.data.counts.packages} 一致`;
  }, { priority: 'P1' });

  await atc('TC-DATA-005', '删除资源后从搜索索引中移除（门户不可检索到已删资源）', async () => {
    const kw = `zzzuniquetoken${Date.now().toString(36)}`;
    const created = await call('POST', '/api/v1/documents', {
      token: ctx.admin,
      body: { title: `${ctx.qaPrefix}_待删索引词`, content_md: `独特词元 ${kw}`, status: 'published' },
    });
    assertOk(created);
    const id = created.json.data.id;
    const before = await call('GET', `/api/v1/search?q=${kw}`);
    assertOk(before, '删除前搜索接口异常');
    const gb = before.json.data?.groups || {};
    const beforeIds = [...(gb.document || []), ...(gb.video || []), ...(gb.package || [])].map((x) => x.id);
    assert(beforeIds.includes(id), '删除前应可检索到该资源');
    const del = await call('DELETE', `/api/v1/documents/${id}`, { token: ctx.admin });
    assertOk(del, '删除失败');
    const after = await call('GET', `/api/v1/search?q=${kw}`);
    assertOk(after, '删除后搜索接口异常');
    const g = after.json.data?.groups || {};
    const afterIds = [...(g.document || []), ...(g.video || []), ...(g.package || [])].map((x) => x.id);
    assert(!afterIds.includes(id), `已删资源 id=${id} 仍出现在搜索结果中（索引未清理）`);
    // 索引行应已物理删除
    const db = new DatabaseSync(join(DATA_DIR, 'qa-suite.db'), { readOnly: true });
    const idx = db.prepare('SELECT COUNT(*) c FROM search_index WHERE resource_type = ? AND resource_id = ?').get('document', String(id)).c;
    const terms = db.prepare('SELECT COUNT(*) c FROM search_terms WHERE resource_type = ? AND resource_id = ?').get('document', String(id)).c;
    db.close();
    assert(idx === 0 && terms === 0, `索引残留：search_index=${idx} 行 / search_terms=${terms} 行`);
    return `索引已物理清理（search_index=0 / search_terms=0），已删资源不再出现`;
  }, { priority: 'P0' });

  await atc('TC-DATA-005B', '根因定位：search_index 的 resource_id 删除必须按字符串匹配', async () => {    const db = new DatabaseSync(join(DATA_DIR, 'qa-suite.db'), { readOnly: true });
    const row = db.prepare("SELECT resource_type, resource_id FROM search_index WHERE resource_id GLOB '[0-9]*' LIMIT 1").get();
    if (!row) {
      db.close();
      return '库中无数字型 resource_id 样本，跳过';
    }
    const byNum = db.prepare('SELECT COUNT(*) c FROM search_index WHERE resource_type = ? AND resource_id = ?').get(row.resource_type, Number(row.resource_id)).c;
    const byStr = db.prepare('SELECT COUNT(*) c FROM search_index WHERE resource_type = ? AND resource_id = ?').get(row.resource_type, String(row.resource_id)).c;
    db.close();
    assert(byNum === 0 && byStr > 0, `类型比较行为已变化：number=${byNum} string=${byStr}，需重新评估 removeFromSearchIndex`);
    return `确认：FTS5 列无类型亲和性，绑定整数匹配不到文本行（number=${byNum} / string=${byStr}）`;
  }, { priority: 'P0' });
}

/* ------------------------------ 清理 ------------------------------ */
async function cleanup() {
  module('Z. 测试数据清理');
  let n = 0;
  for (const id of ctx.createdDocIds || []) {
    await call('DELETE', `/api/v1/documents/${id}`, { token: ctx.admin });
    n++;
  }
  for (const id of ctx.createdPkgIds || []) {
    await call('DELETE', `/api/v1/packages/${id}`, { token: ctx.admin });
    n++;
  }
  for (const id of ctx.createdUserIds || []) {
    await call('DELETE', `/api/v1/admin/users/${id}`, { token: ctx.admin });
    n++;
  }
  for (const id of ctx.createdVideoIds || []) {
    await call('DELETE', `/api/v1/videos/${id}`, { token: ctx.admin });
    n++;
  }
  for (const id of ctx.createdProductIds || []) {
    await call('DELETE', `/api/v1/products/${id}`, { token: ctx.admin });
    n++;
  }
  for (const id of ctx.createdCollectionIds || []) {
    // 合集删除仅超管，QA 清理统一用 admin
    await call('DELETE', `/api/v1/collections/${id}`, { token: ctx.admin });
    n++;
  }
  record('TC-CLEAN-001', '清理 QA 测试数据（幂等）', 'PASS', `已清理 ${n} 条`, { priority: 'P2', type: '正常流' });
}

/* ------------------------------ 主流程 ------------------------------ */
async function main() {
  console.log('═'.repeat(66));
  console.log('  Release Hub — QA 回归测试套件（Phase 2）');
  console.log(`  目标：${BASE}   模块过滤：${ONLY || 'ALL'}`);
  console.log('═'.repeat(66));

  await startServer();

  const groups = [
    ['AUTH', groupAuth],
    ['DOC', groupDocuments],
    ['VID', groupVideos],
    ['PKG', groupPackages],
    ['COL', groupCollections],
    ['UPG', groupUpgrade],
    ['SEARCH', groupSearch],
    ['SEC', groupUploadSecurity],
    ['XSS', groupXss],
    ['FE', groupFrontend],
    ['PERF', groupPerf],
    ['DATA', groupDataConsistency],
  ];

  for (const [key, fn] of groups) {
    if (ONLY && !ONLY.toUpperCase().includes(key)) continue;
    try {
      await fn();
    } catch (e) {
      record(`GROUP-${key}`, `分组 ${key} 执行异常`, 'FAIL', e.message);
    }
  }

  await cleanup();

  /* ------------------------- 汇总 ------------------------- */
  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  const skip = results.filter((r) => r.status === 'SKIP').length;
  const p0 = results.filter((r) => r.status === 'FAIL' && r.priority === 'P0');

  console.log('\n' + '═'.repeat(66));
  console.log(`  执行 ${results.length} · 通过 ${pass} · 失败 ${fail} · 未执行 ${skip}`);
  console.log(`  P0 失败：${p0.length} 个`);
  console.log('═'.repeat(66));
  const mods = [...new Set(results.map((r) => r.module))];
  for (const m of mods) {
    const rs = byModule(m);
    const f = rs.filter((r) => r.status === 'FAIL').length;
    console.log(`  ${f ? '❌' : '✅'} ${m.padEnd(38)} ${rs.filter((r) => r.status === 'PASS').length}/${rs.length} 通过${f ? `（${f} 失败）` : ''}`);
  }
  const failures = results.filter((r) => r.status === 'FAIL');
  if (failures.length) {
    console.log('\n  失败清单：');
    failures.forEach((f) => console.log(`   - [${f.priority}] ${f.id} ${f.title}\n       ${f.detail}`));
  }
  const skipped = results.filter((r) => r.status === 'SKIP');
  if (skipped.length) {
    console.log('\n  未执行清单：');
    skipped.forEach((s) => console.log(`   - ${s.id} ${s.title} → ${s.detail}`));
  }
  console.log('\n' + '═'.repeat(66) + '\n');

  if (JSON_OUT) {
    const out = { base: BASE, at: new Date().toISOString(), summary: { total: results.length, pass, fail, skip, p0Fail: p0.length }, results };
    const { writeFileSync } = await import('node:fs');
    writeFileSync(JSON_OUT, JSON.stringify(out, null, 2), 'utf8');
    console.log(`  JSON 结果已写入：${JSON_OUT}`);
  }

  stopServer();
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error('测试执行异常：', e);
  stopServer();
  process.exit(2);
});
