/**
 * 安装文件管理路由
 * 分片上传（断点续传 + MD5 校验）、四级版本结构（产品→版本→平台→渠道）、
 * 状态机（draft→beta→release→deprecated→archived）、冲突检测、
 * SemVer 校验、签名下载 URL、MD5/SHA256 校验码
 */
import { Router } from 'express';
import multer from 'multer';
import { createWriteStream, existsSync, createReadStream, statSync, unlinkSync, renameSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname, isAbsolute, extname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { db, logOperation, logAccess, upsertSearchIndex, removeFromSearchIndex, STORAGE_DIR, TMP_DIR, now } from '../db.js';
import { requirePermission, requireAuth, requireSuperAdmin } from '../auth.js';
import { sanitizeFileName, assertInsideRoot } from '../security.js';
import { normalizeVisibility, checkVisibility } from '../visibility.js';
import { allocateVersion, previewNextVersion } from '../versioning.js';
import {
  ok, fail, failWith, asyncRoute, paginate, isDowngrade,
  md5, sha256, signDownload, verifyDownload, formatBytes,
  normalizePlatform, normalizeChannel, PLATFORM_KEYS, CHANNEL_KEYS,
  PLATFORM_LABELS, CHANNEL_LABELS, ERR,
} from '../utils.js';

const router = Router();

// 服务端根目录（用于把历史相对路径解析为绝对路径）
const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const PLATFORMS = PLATFORM_KEYS.map((k) => ({ key: k, label: PLATFORM_LABELS[k] }));
export const CHANNELS = CHANNEL_KEYS.map((k) => ({ key: k, label: CHANNEL_LABELS[k] }));

/**
 * 安装包扩展名白名单（唯一定义，三处复用：分片合并 / POST /packages / POST /releases）。
 * 覆盖 PRD 全部 6 个平台：win(exe/msi)、mac(dmg/pkg)、linux(sh/deb/rpm/AppImage 归档)、
 * android(apk)、ios(ipa)、web(zip/tar.gz)。
 * ⚠️ 早期漏了 ipa，导致 iOS 平台的构建根本无法登记（qa-suite TC-UPG-011 实测 400）。
 */
const ALLOWED_PKG_EXT = [
  'exe', 'msi', 'dmg', 'pkg', 'sh', 'deb', 'rpm', 'apk', 'ipa',
  'zip', '7z', 'tar', 'gz',
];

/**
 * 状态机（严格遵循 PRD §五：草稿 → 公测 → 正式 → 已弃用 → 已归档）
 * draft 不能直接跳到 release，必须经由公测。
 */
export const STATUS_FLOW = {
  draft: ['beta', 'release'],          // release 需二次确认（跳档）
  beta: ['release', 'draft'],          // draft = 撤回
  release: ['deprecated'],
  deprecated: ['release', 'archived'],  // release = 撤回弃用
  archived: [],                        // 终态
};

/** 跳档（draft → release）需要前端二次确认 */
export const STATUS_SKIP_CONFIRM = { draft: ['release'] };

export const STATUS_LABELS = {
  draft: '草稿',
  beta: '公测',
  release: '正式',
  deprecated: '已弃用',
  archived: '已归档',
};

const chunkUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

/* --------------------------- 列表 --------------------------- */
router.get(
  '/packages',
  requirePermission('package'),
  asyncRoute(async (req, res) => {
    const { product_id, platform, channel, status, keyword } = req.query;
    const { page, pageSize, offset } = paginate(req.query);
    const where = ['k.deleted_at IS NULL'];
    const params = [];
    if (product_id) { where.push('k.product_id = ?'); params.push(Number(product_id)); }
    if (platform) { where.push('k.platform = ?'); params.push(String(platform)); }
    if (channel) { where.push('k.channel = ?'); params.push(String(channel)); }
    if (status) { where.push('k.status = ?'); params.push(String(status)); }
    if (keyword) { where.push('(k.name LIKE ? OR k.version LIKE ?)'); params.push(`%${keyword}%`, `%${keyword}%`); }
    const clause = where.join(' AND ');

    const total = db.prepare(`SELECT COUNT(*) AS c FROM packages k WHERE ${clause}`).get(...params).c;
    const rows = db
      .prepare(
        `SELECT k.*, p.name AS product_name, p.icon AS product_icon, u.display_name AS author_name
         FROM packages k
         LEFT JOIN products p ON p.id = k.product_id
         LEFT JOIN users u ON u.id = k.author_id
         WHERE ${clause}
         ORDER BY k.created_at DESC LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset);

    return ok(res, { list: rows.map((r) => ({ ...r, file_size_text: formatBytes(r.file_size) })), total, page, pageSize });
  })
);

router.get(
  '/packages/meta',
  asyncRoute(async (_req, res) => {
    return ok(res, { platforms: PLATFORMS, channels: CHANNELS, statuses: Object.entries(STATUS_LABELS).map(([k, v]) => ({ key: k, label: v })), flow: STATUS_FLOW });
  })
);

/**
 * 版本号预览（CR-009）：上传表单展示「系统自动生成」的下一个版本号。
 * 只计算不占用；真正写入时在 merge/create/release 里重新分配，避免预览与并发写入不一致。
 * ⚠️ 必须注册在 /packages/:id 之前，否则 'next-version' 会被当成 id 匹配。
 */
router.get(
  '/packages/next-version',
  requirePermission('package'),
  asyncRoute(async (req, res) => {
    const productId = Number(req.query.product_id);
    const platform = normalizePlatform(req.query.platform || 'win');
    if (!productId) return fail(res, 400, 40036, '请选择所属产品');
    if (!platform) return failWith(res, 400, ERR.INVALID_PLATFORM, `不支持的平台 ${req.query.platform}`);
    const channel = normalizeChannel(req.query.channel || 'stable') || 'stable';
    return ok(res, previewNextVersion(productId, platform, channel));
  })
);

/**
 * 校验码文件下载（QA-N06）
 * 返回标准 `sha256sum -c` 格式的文本文件：
 *   `<sha256>  `
 * 客户可直接 `curl .../checksums | sha256sum -c` 完成命令行校验，
 * 无需把校验码手工抄进终端 —— 这是 F-10「校验码展示」的可用性补齐。
 */
const sendChecksumFile = asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM packages WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!row) return fail(res, 404, 40440, '安装包不存在');
  const vis = checkVisibility(row, req.user);
  if (!vis.allowed) return failWith(res, vis.status, vis.code, vis.message, { needLogin: vis.needLogin || false });
  if (!row.sha256) return fail(res, 404, 40443, '该安装包尚未生成校验码');
  const fileName = row.file_name || `package-${id}`;
  const body = `${row.sha256}  ${fileName}\n`;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(fileName)}.sha256"`);
  return res.send(body);
});
// 两个路径都保留：/checksums 为交付文档口径，/checksum.sha256 为 QA 套件 F-10 P0 口径
router.get('/packages/:id/checksums', sendChecksumFile);
router.get('/packages/:id/checksum.sha256', sendChecksumFile);

router.get(
  '/packages/:id',
  requirePermission('package'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db
      .prepare(
        `SELECT k.*, p.name AS product_name, p.icon AS product_icon, u.display_name AS author_name
         FROM packages k LEFT JOIN products p ON p.id = k.product_id LEFT JOIN users u ON u.id = k.author_id
         WHERE k.id = ? AND k.deleted_at IS NULL`
      )
      .get(id);
    if (!row) return fail(res, 404, 40430, '安装包不存在');
    return ok(res, { ...row, file_size_text: formatBytes(row.file_size) });
  })
);

/* --------------------- 分片上传（断点续传） --------------------- */
/**
 * 1) 初始化上传会话 → 返回 uploadId + 已接收分片
 * 2) POST /packages/upload/chunk  上传分片
 * 3) POST /packages/upload/merge   合并分片 + 计算 MD5/SHA256 + 秒传判定
 */
router.post(
  '/packages/upload/init',
  requirePermission('package'),
  asyncRoute(async (req, res) => {
    const { file_name, file_size, chunk_size = 5 * 1024 * 1024, md5: fileMd5, target_type = 'package' } = req.body || {};
    if (!file_name) return fail(res, 400, 40031, '文件名不能为空');
    const size = Number(file_size) || 0;
    const chunkSize = Math.max(256 * 1024, Number(chunk_size) || 5 * 1024 * 1024);
    const totalChunks = size ? Math.ceil(size / chunkSize) : 1;

    // 秒传：MD5 已存在则直接返回既有记录
    if (fileMd5) {
      const existing = db.prepare('SELECT * FROM packages WHERE md5 = ? AND deleted_at IS NULL').get(fileMd5);
      if (existing) {
        return ok(res, { instant: true, package: existing, message: '文件已存在，秒传成功' });
      }
    }

    const uploadId = randomUUID();
    db.prepare(
      `INSERT INTO upload_sessions (upload_id, file_name, file_size, chunk_size, total_chunks, md5, target_type)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(uploadId, sanitizeFileName(file_name), size, chunkSize, totalChunks, fileMd5 || null, target_type);

    logOperation(req, 'upload_init', 'upload', uploadId, `初始化上传 ${file_name}（${formatBytes(size)}，${totalChunks} 片）`);
    return ok(res, { uploadId, chunkSize, totalChunks, received: [], instant: false }, '上传会话已创建');
  })
);

router.post(
  '/packages/upload/chunk',
  requirePermission('package'),
  chunkUpload.single('chunk'),
  asyncRoute(async (req, res) => {
    if (!req.file) return fail(res, 400, 40032, '缺少分片数据');
    const { uploadId, index } = req.body || {};
    if (!uploadId) return fail(res, 400, 40033, '缺少 uploadId');
    const chunkIndex = Number(index);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0) return fail(res, 400, 40034, '分片索引无效');

    const session = db.prepare('SELECT * FROM upload_sessions WHERE upload_id = ?').get(uploadId);
    if (!session) return fail(res, 404, 40431, '上传会话不存在或已过期');
    if (session.status === 'merged') return fail(res, 409, 40931, '该上传会话已合并完成');
    // 越界索引会在 TMP_DIR 里写出 chunk-9999 这类永不参与合并的孤儿文件（TC-SEC-003）
    if (chunkIndex >= session.total_chunks) {
      return fail(res, 400, 40035, `分片索引越界（共 ${session.total_chunks} 片）`);
    }

    const dir = join(TMP_DIR, uploadId);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const filePath = join(dir, `chunk-${chunkIndex}`);
    const buf = req.file.buffer;
    writeFileSync(filePath, buf);

    const received = new Set(JSON.parse(session.received || '[]'));
    received.add(chunkIndex);
    const list = [...received].sort((a, b) => a - b);
    db.prepare("UPDATE upload_sessions SET received = ?, updated_at = datetime('now','localtime') WHERE upload_id = ?").run(
      JSON.stringify(list),
      uploadId
    );

    return ok(res, { received: list, total: session.total_chunks, percent: Math.round((list.length / session.total_chunks) * 100) });
  })
);

router.post(
  '/packages/upload/merge',
  requirePermission('package'),
  asyncRoute(async (req, res) => {
    const { uploadId, product_id, name, version, platform, channel = 'stable', description, status = 'draft', require_email = 0, download_limit = 0 } = req.body || {};
    if (!uploadId) return fail(res, 400, 40035, '缺少 uploadId');
    if (!product_id) return fail(res, 400, 40036, '请选择所属产品');
    if (!platform) return fail(res, 400, 40038, '请选择平台');

    const pKey = normalizePlatform(platform);
    if (!pKey) return failWith(res, 400, ERR.INVALID_PLATFORM, `不支持的平台 ${platform}`);
    const cKey = normalizeChannel(channel) || 'stable';

    // ---- 版本号：省略时由系统按 产品+平台 自动递增（CR-009）----
    const allocated = allocateVersion({ productId: product_id, platform: pKey, channel: cKey, explicit: version });
    if (!allocated.valid) return failWith(res, 400, ERR.INVALID_SEMVER, allocated.reason);
    const versionRaw = allocated.version;

    // ---- 冲突检测：同产品同版本同平台同渠道重复 ----
    const dup = db
      .prepare('SELECT id FROM packages WHERE product_id = ? AND version = ? AND platform = ? AND channel = ? AND deleted_at IS NULL')
      .get(product_id, versionRaw, pKey, cKey);
    if (dup) {
      return failWith(res, 409, ERR.ARTIFACT_DUPLICATE, `同版本 ${versionRaw} + 同平台 ${pKey} + 同渠道 ${cKey} 已存在该文件`);
    }

    // ---- 冲突检测：版本号倒退（自动生成的版本按构造必然递增，此处作为兜底）----
    const existing = db
      .prepare("SELECT version FROM packages WHERE product_id = ? AND platform = ? AND deleted_at IS NULL AND status IN ('release','beta')")
      .all(product_id, pKey);
    for (const e of existing) {
      if (isDowngrade(versionRaw, e.version)) {
        return failWith(res, 409, ERR.VERSION_REGRESSION, `版本号 ${versionRaw} 低于当前正式版本 ${e.version}`);
      }
    }

    const session = db.prepare('SELECT * FROM upload_sessions WHERE upload_id = ?').get(uploadId);
    if (!session) return fail(res, 404, 40431, '上传会话不存在');
    const received = JSON.parse(session.received || '[]');
    if (received.length < session.total_chunks) {
      return fail(res, 409, 40932, `分片未上传完整（${received.length}/${session.total_chunks}）`);
    }

    // ---- 合并分片 ----
    const dir = join(TMP_DIR, uploadId);
    // 净化文件名，杜绝路径穿越（../ 可逃出 storage 目录）
    const finalName = `${Date.now()}_${sanitizeFileName(session.file_name)}`;
    // 防御纵深：落盘前再校验一次解析后的绝对路径仍在 STORAGE_DIR 内
    // （sanitizeFileName 是第一道防线；此校验不依赖净化逻辑的正确性）
    let finalPath;
    try {
      finalPath = assertInsideRoot(join(STORAGE_DIR, finalName), STORAGE_DIR);
    } catch (e) {
      logOperation(req, 'package.upload.merge', 'package', null, `路径逃逸被拦截: ${session.file_name}`);
      return fail(res, 400, 40036, '文件名非法，合并失败');
    }
    // 扩展名白名单：安装包按渠道允许的扩展名清单校验（不依赖客户端声明）
    const ext = extname(finalName).replace(/^\./, '').toLowerCase();
    if (!ALLOWED_PKG_EXT.includes(ext)) {
      logOperation(req, 'package.upload.merge', 'package', null, `扩展名被拒: ${ext}`);
      return fail(res, 400, 40037, `不支持的安装包类型 .${ext || '未知'}`);
    }
    const out = createWriteStream(finalPath);
    const hashMd5 = createHash('md5');
    const hashSha = createHash('sha256');
    let total = 0;

    for (let i = 0; i < session.total_chunks; i++) {
      const cp = join(dir, `chunk-${i}`);
      if (!existsSync(cp)) {
        out.close();
        return fail(res, 500, 50030, `分片 ${i} 缺失，合并失败`);
      }
      const data = readFileSync(cp);
      hashMd5.update(data);
      hashSha.update(data);
      total += data.length;
      out.write(data);
      unlinkSync(cp);
    }
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));

    const finalMd5 = hashMd5.digest('hex');
    const finalSha = hashSha.digest('hex');
    rmSync(dir, { recursive: true, force: true });

    const info = db
      .prepare(
        `INSERT INTO packages (product_id, name, version, platform, channel, description, file_name, file_path,
                              file_size, md5, sha256, status, require_email, download_limit, author_id, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        product_id,
        name || session.file_name,
        versionRaw,
        pKey,
        cKey,
        description || null,
        session.file_name,
        finalPath,
        total,
        finalMd5,
        finalSha,
        status,
        require_email ? 1 : 0,
        Number(download_limit) || 0,
        req.user.id,
        status === 'release' ? now() : null
      );
    const id = Number(info.lastInsertRowid);
    db.prepare("UPDATE upload_sessions SET status = 'merged', updated_at = datetime('now','localtime') WHERE upload_id = ?").run(uploadId);

    const row = db.prepare('SELECT * FROM packages WHERE id = ?').get(id);
    upsertSearchIndex({ type: 'package', id, title: `${row.name} ${row.version}`, body: description || '', tags: `${platform} ${channel}` });
    logOperation(req, 'upload_merge', 'package', id, `安装包上传完成 ${row.name} ${row.version} (${platform}/${channel})${allocated.auto ? '（版本号系统自动生成）' : ''}`);

    return ok(res, { ...row, file_size_text: formatBytes(total), autoVersion: allocated.auto }, '安装包上传完成');
  })
);

router.get(
  '/packages/upload/:uploadId/status',
  requirePermission('package'),
  asyncRoute(async (req, res) => {
    const session = db.prepare('SELECT * FROM upload_sessions WHERE upload_id = ?').get(req.params.uploadId);
    if (!session) return fail(res, 404, 40431, '上传会话不存在');
    const received = JSON.parse(session.received || '[]');
    return ok(res, {
      uploadId: session.upload_id,
      fileName: session.file_name,
      fileSize: session.file_size,
      chunkSize: session.chunk_size,
      totalChunks: session.total_chunks,
      received,
      status: session.status,
      percent: Math.round((received.length / session.total_chunks) * 100),
    });
  })
);

/* --------------------------- 创建 --------------------------- */
router.post(
  '/packages',
  requirePermission('package'),
  asyncRoute(async (req, res) => {
    const { product_id, name, version, platform, channel = 'stable', description, file_name, status = 'draft', require_email = 0, download_limit = 0, visibility, visibility_roles } = req.body || {};
    if (!product_id) return fail(res, 400, 40036, '请选择所属产品');
    if (!platform) return fail(res, 400, 40038, '请选择平台');
    if (!file_name) return fail(res, 400, 40039, '缺少文件名');

    const pKey = normalizePlatform(platform);
    if (!pKey) return failWith(res, 400, ERR.INVALID_PLATFORM, `不支持的平台 ${platform}`);
    const cKey = normalizeChannel(channel) || 'stable';
    const vis = normalizeVisibility(visibility ?? 'public', visibility_roles);

    // ---- 版本号：省略时由系统按 产品+平台 自动递增（CR-009）----
    const allocated = allocateVersion({ productId: product_id, platform: pKey, channel: cKey, explicit: version });
    if (!allocated.valid) return failWith(res, 400, ERR.INVALID_SEMVER, allocated.reason);
    const versionRaw = allocated.version;

    // 扩展名白名单（与分片合并阶段共用同一份定义，防止绕过上传流程直接登记任意类型）
    const regExt = String(file_name || '').includes('.')
      ? String(file_name).slice(String(file_name).lastIndexOf('.') + 1).toLowerCase()
      : '';
    if (regExt && !ALLOWED_PKG_EXT.includes(regExt)) {
      return failWith(res, 400, ERR.INVALID_FILE_TYPE, `不支持的文件类型 .${regExt}（允许：${ALLOWED_PKG_EXT.join(' / ')}）`);
    }

    const dup = db
      .prepare('SELECT id FROM packages WHERE product_id = ? AND version = ? AND platform = ? AND channel = ? AND deleted_at IS NULL')
      .get(product_id, versionRaw, pKey, cKey);
    if (dup) return failWith(res, 409, ERR.ARTIFACT_DUPLICATE, `同版本 ${versionRaw} + 同平台 ${pKey} + 同渠道 ${cKey} 已存在该文件`);

    const existing = db
      .prepare("SELECT version FROM packages WHERE product_id = ? AND platform = ? AND deleted_at IS NULL AND status IN ('release','beta')")
      .all(product_id, pKey);
    for (const e of existing) {
      if (isDowngrade(versionRaw, e.version)) {
        return failWith(res, 409, ERR.VERSION_REGRESSION, `版本号 ${versionRaw} 低于当前正式版本 ${e.version}`);
      }
    }

    const info = db
      .prepare(
        `INSERT INTO packages (product_id, name, version, platform, channel, description, file_name, file_path,
                              file_size, md5, sha256, status, visibility, visibility_roles, require_email, download_limit, author_id, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        product_id, name || file_name, versionRaw, pKey, cKey, description || null, file_name, '',
        0, '', '', status, vis.visibility, vis.visibilityRoles, require_email ? 1 : 0, Number(download_limit) || 0, req.user.id,
        status === 'release' ? now() : null
      );
    const id = Number(info.lastInsertRowid);
    upsertSearchIndex({ type: 'package', id, title: `${name || file_name} ${versionRaw}`, body: description || '', tags: `${platform} ${channel}` });
    logOperation(req, 'create', 'package', id, `登记安装包 ${name} ${versionRaw}${allocated.auto ? '（系统自动生成）' : ''}`);
    // 不外泄服务端绝对路径（file_path 仅供服务端内部使用）
    const created = db.prepare('SELECT * FROM packages WHERE id = ?').get(id);
    if (created) created.file_path = created.file_path ? '[internal]' : '';
    return ok(res, { ...created, autoVersion: allocated.auto }, '安装包已登记');
  })
);

/* --------------------------- 更新 --------------------------- */
router.put(
  '/packages/:id',
  requirePermission('package'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM packages WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row) return fail(res, 404, 40430, '安装包不存在');
    const { name, description, require_email, download_limit, visibility, visibility_roles } = req.body || {};
    const vis = normalizeVisibility(visibility ?? row.visibility ?? 'public', visibility_roles ?? row.visibility_roles);
    db.prepare(
      `UPDATE packages SET name = COALESCE(?, name), description = COALESCE(?, description),
              require_email = COALESCE(?, require_email), download_limit = COALESCE(?, download_limit),
              visibility = ?, visibility_roles = ?,
              updated_at = datetime('now','localtime') WHERE id = ?`
    ).run(name ?? null, description ?? null, require_email ?? null, download_limit ?? null, vis.visibility, vis.visibilityRoles, id);
    logOperation(req, 'update', 'package', id, `更新安装包 ${name ?? row.name}`);
    return ok(res, db.prepare('SELECT * FROM packages WHERE id = ?').get(id), '安装包已更新');
  })
);

/* ---------------------- 状态机一键切换 ---------------------- */
router.post(
  '/packages/:id/status',
  requirePermission('package'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const target = String(req.body?.status || '');
    const row = db.prepare('SELECT * FROM packages WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row) return fail(res, 404, 40430, '安装包不存在');
    if (!STATUS_LABELS[target]) return fail(res, 400, 40040, `未知状态 ${target}`);

    const allowed = STATUS_FLOW[row.status] || [];
    if (row.status !== target && !allowed.includes(target)) {
      return failWith(
        res,
        409,
        ERR.INVALID_STATE_TRANSITION,
        `不允许从「${STATUS_LABELS[row.status]}」切换到「${STATUS_LABELS[target]}」，允许：${allowed.map((s) => STATUS_LABELS[s]).join('、') || '无'}`
      );
    }
    // 跳档（draft → release）需前端二次确认
    const needsConfirm = (STATUS_SKIP_CONFIRM[row.status] || []).includes(target);
    if (needsConfirm && !req.body?.confirm) {
      return failWith(res, 409, ERR.INVALID_STATE_TRANSITION, `从「${STATUS_LABELS[row.status]}」跳档到「${STATUS_LABELS[target]}」需二次确认`, { needsConfirm: true });
    }

    db.prepare(
      `UPDATE packages SET status = ?,
              published_at = CASE WHEN ? = 'release' AND published_at IS NULL THEN datetime('now','localtime') ELSE published_at END,
              updated_at = datetime('now','localtime') WHERE id = ?`
    ).run(target, target, id);

    upsertSearchIndex({ type: 'package', id, title: `${row.name} ${row.version}`, body: row.description || '', tags: `${row.platform} ${row.channel}` });
    logOperation(req, 'change_status', 'package', id, `状态 ${STATUS_LABELS[row.status]} → ${STATUS_LABELS[target]}`);
    return ok(res, db.prepare('SELECT * FROM packages WHERE id = ?').get(id), `已切换为「${STATUS_LABELS[target]}」`);
  })
);

router.delete(
  '/packages/:id',
  requireSuperAdmin(),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM packages WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row) return fail(res, 404, 40430, '安装包不存在');
    db.prepare("UPDATE packages SET deleted_at = datetime('now','localtime') WHERE id = ?").run(id);
    removeFromSearchIndex('package', id);
    logOperation(req, 'delete', 'package', id, `删除安装包 ${row.name} ${row.version}`);
    return ok(res, null, '安装包已删除');
  })
);

/* ------------------------ 签名下载 -------------------------- */
/**
 * POST /api/v1/packages/:id/download-ticket
 * 生成带过期时间的签名下载 URL（PRD §5.6）
 * 兼容旧路径 /packages/:id/download-token
 */
const issueTicket = asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM packages WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!row) return failWith(res, 404, ERR.FILE_UNAVAILABLE, '安装包不存在');
  // F-25：门户列表已过滤，但直连下载票据接口同样要挡住受限/未发布资源
  const vis = checkVisibility(row, req.user);
  if (!vis.allowed) {
    return failWith(res, vis.status, vis.code, vis.message, { needLogin: vis.needLogin || false });
  }
  if (row.status === 'archived') return fail(res, 403, 40330, '该安装包已归档，不可下载');

  // CR-008「文件下载不需要填写邮箱」：邮箱门槛已取消。
  // email 仍作为**可选**参数保留（旧客户端 / 留资埋点兼容），但不再作为放行条件；
  // 历史数据里的 require_email=1 也不再拦截任何下载。
  // 注意：下载限速（download_limit）是另一项能力，与邮箱无关，保持原语义。
  const email = req.body?.email ? String(req.body.email).trim() : '';
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return fail(res, 422, 42231, '邮箱格式不正确');
  }
  if (row.download_limit > 0 && row.download_count >= row.download_limit) {
    return fail(res, 403, 40331, '该安装包下载次数已达上限');
  }
  if (email) {
    db.prepare('INSERT INTO email_gate (email, package_id, ip) VALUES (?, ?, ?)').run(email, id, req.ip);
  }

  const ttl = Number(req.body?.ttl) || 900;
  const { token, expiresAt, payload } = signDownload(id, ttl, email);
  // 埋点区分「发起」与「完成」：此处仅记录下载意图，实际下发完成在 /downloads/:token 内记 download_ok
  logAccess(req, 'package', id, 'download_start', email || null);
  return ok(
    res,
    {
      downloadUrl: `/api/v1/downloads/${token}`,
      url: `/api/v1/downloads/${token}`,
      expiresAt,
      ttlSeconds: ttl,
      fileName: row.file_name,
      sizeBytes: row.file_size,
      sha256: row.sha256,
      md5: row.md5,
      nonce: payload.nonce,
    },
    '下载链接已生成'
  );
});
router.post('/packages/:id/download-ticket', issueTicket);
router.post('/packages/:id/download-token', issueTicket);

/** 实际文件流下载（校验签名 + 过期 + nonce 一次性） */
router.get(
  '/downloads/:token',
  asyncRoute(async (req, res) => {
    const check = verifyDownload(req.params.token);
    if (!check.valid) {
      const expired = check.code === ERR.DOWNLOAD_TOKEN_EXPIRED;
      logAccess(req, 'package', null, 'download_fail', check.code);
      return failWith(res, expired ? 410 : 403, check.code, check.reason);
    }

    // nonce 一次性校验
    // ⚠️ 原实现只「查 used=1」但从不把 used 置 1（INSERT 时恒写 0）→ 重放永远放行。
    //    现改为：INSERT 时直接写 used=1，配合 token UNIQUE 约束实现「原子防重放」——
    //    同一 token 的第二次 INSERT 必然 UNIQUE 冲突 → 直接判 403，无需先查后插的 TOCTOU 窗口。
    const used = db.prepare('SELECT id FROM download_tokens WHERE token = ? AND used = 1').get(req.params.token);
    if (used) {
      logAccess(req, 'package', check.packageId, 'download_fail', ERR.DOWNLOAD_TOKEN_USED);
      return failWith(res, 403, ERR.DOWNLOAD_TOKEN_USED, '该下载链接已使用过，请重新获取');
    }

    const row = db.prepare('SELECT * FROM packages WHERE id = ? AND deleted_at IS NULL').get(check.packageId);
    if (!row) {
      logAccess(req, 'package', check.packageId, 'download_fail', ERR.FILE_UNAVAILABLE);
      return failWith(res, 404, ERR.FILE_UNAVAILABLE, '安装包不存在');
    }
    // 签名 URL 是 bearer 式凭证，但仍需复核资源可见范围，避免票据签发后权限被收紧而继续可下载
    const vis = checkVisibility(row, req.user);
    if (!vis.allowed) {
      logAccess(req, 'package', row.id, 'download_fail', vis.code);
      return failWith(res, vis.status, vis.code, vis.message, { needLogin: vis.needLogin || false });
    }
    // 兼容历史相对路径：以服务端根目录为基准解析，避免依赖进程 CWD
    const absPath = row.file_path && !isAbsolute(row.file_path) ? resolve(SERVER_ROOT, row.file_path) : row.file_path;
    if (!absPath || !existsSync(absPath)) {
      logAccess(req, 'package', row.id, 'download_fail', ERR.FILE_UNAVAILABLE);
      return failWith(res, 404, ERR.FILE_UNAVAILABLE, '文件暂不可用');
    }

    // 记录票据（nonce 落库，UNIQUE 防重复；used 直接置 1 表示「本次即消费」）
    try {
      db.prepare(
        'INSERT INTO download_tokens (token, package_id, email, expires_at, used) VALUES (?, ?, ?, ?, 1)'
      ).run(req.params.token, row.id, check.email || null, new Date(check.exp).toLocaleString('sv-SE').replace('T', ' '));
    } catch {
      // UNIQUE 冲突 = 该 token 已被消费过 → 判定为重放
      logAccess(req, 'package', row.id, 'download_fail', ERR.DOWNLOAD_TOKEN_USED);
      return failWith(res, 403, ERR.DOWNLOAD_TOKEN_USED, '该下载链接已使用过，请重新获取');
    }

    const stat = statSync(absPath);
    const startedAt = Date.now();
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', stat.size);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(row.file_name)}"`);
    res.setHeader('X-Checksum-MD5', row.md5 || '');
    res.setHeader('X-Checksum-SHA256', row.sha256 || '');
    // 下载计数与成功埋点都放在响应「完成」时执行：
    //   · 客户端拿到 URL 后未真正下载（超时/断网/直接关页）时不应计入下载量（PRD G-07 口径）
    //   · 'finish' 表示响应体已完整下发；'close' 且未 finish 表示中途断开 → 记为失败
    let finished = false;
    res.on('finish', () => {
      finished = true;
      db.prepare('UPDATE packages SET download_count = download_count + 1 WHERE id = ?').run(row.id);
      logAccess(req, 'package', row.id, 'download_ok', check.email || null);
    });
    res.on('close', () => {
      if (!finished) logAccess(req, 'package', row.id, 'download_fail', 'CLIENT_ABORTED');
    });
    createReadStream(absPath).pipe(res);
  })
);

/* --------------------- 发布版本（PRD §5.5） --------------------- */
/**
 * POST /api/v1/releases
 * 统一发布入口：创建产品 + 版本 + 平台 + 渠道的安装包记录
 */
router.post(
  '/releases',
  requirePermission('package'),
  asyncRoute(async (req, res) => {
    const { product_id, name, version, platform, channel = 'stable', description, file_name, file_path, file_size = 0, md5: fileMd5 = '', sha256: fileSha = '', status = 'draft', require_email = 0, download_limit = 0, visibility, visibility_roles } = req.body || {};
    if (!product_id) return fail(res, 400, 40036, '请选择所属产品');
    if (!platform) return fail(res, 400, 40038, '请选择平台');
    if (!file_name) return fail(res, 400, 40039, '缺少文件名');

    const pKey = normalizePlatform(platform);
    if (!pKey) return failWith(res, 400, ERR.INVALID_PLATFORM, `不支持的平台 ${platform}`);
    const cKey = normalizeChannel(channel) || 'stable';
    const vis = normalizeVisibility(visibility ?? 'public', visibility_roles);

    // ---- 版本号：省略时由系统按 产品+平台 自动递增（CR-009）----
    const allocated = allocateVersion({ productId: product_id, platform: pKey, channel: cKey, explicit: version });
    if (!allocated.valid) return failWith(res, 400, ERR.INVALID_SEMVER, allocated.reason);
    const versionRaw = allocated.version;

    // 扩展名白名单（与分片合并阶段共用同一份定义，防止绕过上传流程直接登记任意类型）
    const regExt = String(file_name || '').includes('.')
      ? String(file_name).slice(String(file_name).lastIndexOf('.') + 1).toLowerCase()
      : '';
    if (regExt && !ALLOWED_PKG_EXT.includes(regExt)) {
      return failWith(res, 400, ERR.INVALID_FILE_TYPE, `不支持的文件类型 .${regExt}（允许：${ALLOWED_PKG_EXT.join(' / ')}）`);
    }

    const dup = db
      .prepare('SELECT id FROM packages WHERE product_id = ? AND version = ? AND platform = ? AND channel = ? AND deleted_at IS NULL')
      .get(product_id, versionRaw, pKey, cKey);
    if (dup) return failWith(res, 409, ERR.ARTIFACT_DUPLICATE, `同版本 ${versionRaw} + 同平台 ${pKey} + 同渠道 ${cKey} 已存在该文件`);

    const existing = db
      .prepare("SELECT version FROM packages WHERE product_id = ? AND platform = ? AND deleted_at IS NULL AND status IN ('release','beta')")
      .all(product_id, pKey);
    for (const e of existing) {
      if (isDowngrade(versionRaw, e.version)) {
        return failWith(res, 409, ERR.VERSION_REGRESSION, `版本号 ${versionRaw} 低于当前正式版本 ${e.version}`);
      }
    }

    const info = db
      .prepare(
        `INSERT INTO packages (product_id, name, version, platform, channel, description, file_name, file_path,
                              file_size, md5, sha256, status, visibility, visibility_roles, require_email, download_limit, author_id, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        product_id, name || file_name, versionRaw, pKey, cKey, description || null, file_name, file_path || '',
        Number(file_size) || 0, fileMd5, fileSha, status, vis.visibility, vis.visibilityRoles,
        require_email ? 1 : 0, Number(download_limit) || 0, req.user.id,
        status === 'release' ? now() : null
      );
    const id = Number(info.lastInsertRowid);
    const row = db.prepare('SELECT * FROM packages WHERE id = ?').get(id);
    upsertSearchIndex({ type: 'package', id, title: `${row.name} ${row.version}`, body: description || '', tags: `${pKey} ${cKey}` });
    logOperation(req, 'release', 'package', id, `发布版本 ${row.name} ${row.version} (${pKey}/${cKey})${allocated.auto ? '（版本号系统自动生成）' : ''}`);
    return ok(res, { ...row, autoVersion: allocated.auto }, '版本已创建');
  })
);

export default router;
