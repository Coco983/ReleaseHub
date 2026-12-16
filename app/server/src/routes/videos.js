/**
 * 视频教程管理路由
 * 分片上传（复用统一上传会话）、HTML5 播放、断点续播、第三方 iframe 嵌入
 *
 * 视频源策略（两档）：
 *  - MVP 本地：直接存 mp4/webm，浏览器原生 <video> 渐进式播放
 *  - 生产目标：FFmpeg 转码 HLS(m3u8) + 多清晰度，前端用 HLS.js 播放
 *    —— 本地无 FFmpeg 时 hls_path 为空，前端自动降级为原生播放，接口边界不变。
 */
import { Router } from 'express';
import multer from 'multer';
import { createWriteStream, existsSync, readFileSync, rmSync, mkdirSync, statSync, writeFileSync, createReadStream, unlinkSync } from 'node:fs';
import { join, extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { db, logOperation, logAccess, upsertSearchIndex, removeFromSearchIndex, STORAGE_DIR, TMP_DIR, COVER_DIR, now } from '../db.js';
import { requirePermission, requireSuperAdmin } from '../auth.js';
import { sanitizeFileName, assertInsideRoot } from '../security.js';
import { ok, fail, failWith, asyncRoute, paginate, formatBytes } from '../utils.js';
import { normalizeVisibility, checkPublicRead } from '../visibility.js';

const router = Router();
const chunkUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
// 封面：5 MB 上限即可（图片不该超过这个尺寸）
const coverUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

/**
 * 图片格式白名单：按**文件头 magic bytes** 判定，不能只看扩展名或 MIME。
 * 扩展名可以随便改；若照单全收，上传一个 .jpg 的 HTML 会被静态服务以
 * image/jpeg 提供，某些旧浏览器仍可能 sniff 出 HTML 造成 XSS。
 */
const IMAGE_SIGNATURES = [
  { ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'png', test: (b) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'webp', test: (b) => b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
];
function detectImageExt(buf) {
  return IMAGE_SIGNATURES.find((s) => s.test(buf))?.ext || null;
}

/** 删除封面文件（只删 COVER_DIR 内、以 /api/v1/video-covers/ 开头的引用） */
function removeCoverFile(coverUrl) {
  if (!coverUrl || typeof coverUrl !== 'string') return;
  const prefix = '/api/v1/video-covers/';
  if (!coverUrl.startsWith(prefix)) return; // 外部 URL / 历史手填 URL 不碰
  const name = coverUrl.slice(prefix.length).split('?')[0];
  if (!/^[A-Za-z0-9_-]+\.(jpg|png|webp)$/.test(name)) return;
  const abs = join(COVER_DIR, name);
  try { assertInsideRoot(abs, COVER_DIR); } catch { return; }
  try { if (existsSync(abs)) unlinkSync(abs); } catch { /* 文件删除失败不影响主流程 */ }
}

/* --------------------------- 列表 --------------------------- */
router.get(
  '/videos',
  requirePermission('video'),
  asyncRoute(async (req, res) => {
    const { product_id, category_id, status, keyword, source_type } = req.query;
    const { page, pageSize, offset } = paginate(req.query);
    const where = ['v.deleted_at IS NULL'];
    const params = [];
    if (product_id) { where.push('v.product_id = ?'); params.push(Number(product_id)); }
    if (category_id) { where.push('v.category_id = ?'); params.push(Number(category_id)); }
    if (status) { where.push('v.status = ?'); params.push(String(status)); }
    if (source_type) { where.push('v.source_type = ?'); params.push(String(source_type)); }
    if (keyword) { where.push('(v.title LIKE ? OR v.description LIKE ?)'); params.push(`%${keyword}%`, `%${keyword}%`); }
    const clause = where.join(' AND ');

    const total = db.prepare(`SELECT COUNT(*) AS c FROM videos v WHERE ${clause}`).get(...params).c;
    const rows = db
      .prepare(
        `SELECT v.*, p.name AS product_name, p.icon AS product_icon, c.name AS category_name,
                u.display_name AS author_name
         FROM videos v
         LEFT JOIN products p ON p.id = v.product_id
         LEFT JOIN categories c ON c.id = v.category_id
         LEFT JOIN users u ON u.id = v.author_id
         WHERE ${clause} ORDER BY v.updated_at DESC, v.created_at DESC LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset);

    return ok(res, { list: rows.map((r) => ({ ...r, file_size_text: formatBytes(r.file_size) })), total, page, pageSize });
  })
);

router.get(
  '/videos/:id',
  requirePermission('video'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db
      .prepare(
        `SELECT v.*, p.name AS product_name, p.icon AS product_icon, c.name AS category_name,
                u.display_name AS author_name
         FROM videos v LEFT JOIN products p ON p.id = v.product_id
         LEFT JOIN categories c ON c.id = v.category_id
         LEFT JOIN users u ON u.id = v.author_id
         WHERE v.id = ? AND v.deleted_at IS NULL`
      )
      .get(id);
    if (!row) return fail(res, 404, 40440, '视频不存在');

    db.prepare('UPDATE videos SET view_count = view_count + 1 WHERE id = ?').run(id);
    if (req.query.count !== '0') logAccess(req, 'video', id, 'view');

    const progress = req.user
      ? db.prepare('SELECT position FROM video_progress WHERE video_id = ? AND user_id = ?').get(id, req.user.id)
      : null;

    return ok(res, {
      ...row,
      file_size_text: formatBytes(row.file_size),
      playUrl: row.source_type === 'upload' && row.file_path ? `/api/v1/videos/${id}/stream` : null,
      hlsUrl: row.hls_path ? `/api/v1/videos/${id}/hls/index.m3u8` : null,
      progress: progress?.position || 0,
    });
  })
);

/* ---------------------- 分片上传（视频） --------------------- */
router.post(
  '/videos/upload/init',
  requirePermission('video'),
  asyncRoute(async (req, res) => {
    const { file_name, file_size, chunk_size = 5 * 1024 * 1024, md5: fileMd5 } = req.body || {};
    if (!file_name) return fail(res, 400, 40041, '文件名不能为空');
    const size = Number(file_size) || 0;
    const chunkSize = Math.max(256 * 1024, Number(chunk_size) || 5 * 1024 * 1024);
    const totalChunks = size ? Math.ceil(size / chunkSize) : 1;
    const uploadId = randomUUID();
    db.prepare(
      `INSERT INTO upload_sessions (upload_id, file_name, file_size, chunk_size, total_chunks, md5, target_type)
       VALUES (?, ?, ?, ?, ?, ?, 'video')`
    ).run(uploadId, file_name, size, chunkSize, totalChunks, fileMd5 || null);
    logOperation(req, 'upload_init', 'upload', uploadId, `初始化视频上传 ${file_name}（${formatBytes(size)}）`);
    return ok(res, { uploadId, chunkSize, totalChunks, received: [] }, '上传会话已创建');
  })
);

router.post(
  '/videos/upload/chunk',
  requirePermission('video'),
  chunkUpload.single('chunk'),
  asyncRoute(async (req, res) => {
    if (!req.file) return fail(res, 400, 40042, '缺少分片数据');
    const { uploadId, index } = req.body || {};
    if (!uploadId) return fail(res, 400, 40043, '缺少 uploadId');
    const chunkIndex = Number(index);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0) return fail(res, 400, 40044, '分片索引无效');
    const session = db.prepare('SELECT * FROM upload_sessions WHERE upload_id = ?').get(uploadId);
    if (!session) return fail(res, 404, 40441, '上传会话不存在');
    if (session.status === 'merged') return fail(res, 409, 40941, '该上传会话已合并完成');
    if (chunkIndex >= session.total_chunks) return fail(res, 400, 40045, `分片索引越界（共 ${session.total_chunks} 片）`);

    const dir = join(TMP_DIR, uploadId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `chunk-${chunkIndex}`), req.file.buffer);

    const received = new Set(JSON.parse(session.received || '[]'));
    received.add(chunkIndex);
    const list = [...received].sort((a, b) => a - b);
    db.prepare("UPDATE upload_sessions SET received = ?, updated_at = datetime('now','localtime') WHERE upload_id = ?").run(
      JSON.stringify(list), uploadId
    );
    return ok(res, { received: list, total: session.total_chunks, percent: Math.round((list.length / session.total_chunks) * 100) });
  })
);

router.post(
  '/videos/upload/merge',
  requirePermission('video'),
  asyncRoute(async (req, res) => {
    const { uploadId, title, product_id, category_id, description, cover, status = 'draft', replace_id } = req.body || {};
    if (!uploadId) return fail(res, 400, 40043, '缺少 uploadId');
    const session = db.prepare('SELECT * FROM upload_sessions WHERE upload_id = ?').get(uploadId);
    if (!session) return fail(res, 404, 40441, '上传会话不存在');
    if (session.status === 'merged') return fail(res, 409, 40941, '该上传会话已合并完成，不可重复使用');
    const received = JSON.parse(session.received || '[]');
    if (received.length < session.total_chunks) {
      return fail(res, 409, 40941, `分片未上传完整（${received.length}/${session.total_chunks}）`);
    }

    // 替换模式：校验目标视频（id 保持不变，观看进度/前端链接全部保留）
    let replaceTarget = null;
    if (replace_id !== undefined && replace_id !== null && String(replace_id) !== '') {
      const rid = Number(replace_id);
      if (!Number.isInteger(rid) || rid <= 0) return fail(res, 400, 40048, 'replace_id 无效');
      replaceTarget = db.prepare('SELECT * FROM videos WHERE id = ? AND deleted_at IS NULL').get(rid);
      if (!replaceTarget) return fail(res, 404, 40449, '要替换的视频不存在');
    }

    const dir = join(TMP_DIR, uploadId);
    // 净化文件名，杜绝路径穿越（../ 可逃出 storage 目录）
    const finalName = `${Date.now()}_${sanitizeFileName(session.file_name)}`;
    // 防御纵深：落盘前再校验一次解析后的绝对路径仍在 STORAGE_DIR 内
    let finalPath;
    try {
      finalPath = assertInsideRoot(join(STORAGE_DIR, finalName), STORAGE_DIR);
    } catch {
      logOperation(req, 'video.upload.merge', 'video', null, `路径逃逸被拦截: ${session.file_name}`);
      return fail(res, 400, 40046, '文件名非法，合并失败');
    }
    // 扩展名白名单：视频仅接受 mp4（PRD F-06 / R-05）
    const ext = extname(finalName).replace(/^\./, '').toLowerCase();
    if (ext !== 'mp4') {
      logOperation(req, 'video.upload.merge', 'video', null, `扩展名被拒: ${ext}`);
      return fail(res, 400, 40047, `不支持的视频类型 .${ext || '未知'}（仅支持 .mp4）`);
    }
    const out = createWriteStream(finalPath);
    let total = 0;
    for (let i = 0; i < session.total_chunks; i++) {
      const cp = join(dir, `chunk-${i}`);
      if (!existsSync(cp)) {
        out.close();
        return fail(res, 500, 50040, `分片 ${i} 缺失，合并失败`);
      }
      const data = readFileSync(cp);
      total += data.length;
      out.write(data);
      rmSync(cp, { force: true });
    }
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
    rmSync(dir, { recursive: true, force: true });

    // 编码兼容：mp4 扩展名不代表内部编码可被浏览器解码（mp4v 就是典型坑）。
    // 不兼容的自动转码为 H.264，失败不阻塞上传但返回 warning 供前端提示。
    let transcodeInfo = null;
    try {
      const { ensurePlayable } = await import('../lib/video-transcode.js');
      transcodeInfo = await ensurePlayable(finalPath);
      total = statSync(finalPath).size; // 转码后体积变化，以实际文件为准
      if (transcodeInfo.warning) {
        logOperation(req, 'video.transcode', 'video', null, transcodeInfo.warning);
      }
    } catch (e) {
      logOperation(req, 'video.transcode', 'video', null, `编码检测异常：${e.message}`);
    }

    const finalTitle = title || session.file_name.replace(/\.[^.]+$/, '');
    let id;
    if (replaceTarget) {
      // 替换：只更新文件与展示元数据，保留 id / status / visibility / view_count / 观看进度
      id = replaceTarget.id;
      const oldPath = replaceTarget.file_path;
      db.prepare(
        `UPDATE videos SET product_id = ?, category_id = ?, title = ?, description = ?, cover = ?,
                source_type = 'upload', file_path = ?, file_size = ?, hls_path = NULL,
                embed_code = NULL, updated_at = datetime('now','localtime')
         WHERE id = ?`
      ).run(
        product_id === undefined ? replaceTarget.product_id : product_id,
        category_id === undefined ? replaceTarget.category_id : category_id,
        finalTitle,
        description === undefined ? replaceTarget.description : description,
        cover === undefined ? replaceTarget.cover : cover,
        finalPath, total, id
      );
      // 旧文件在新记录落库后删除；路径必须不同（新文件名带时间戳），防止误删新文件
      if (oldPath && oldPath !== finalPath && existsSync(oldPath)) {
        try { rmSync(oldPath, { force: true }); } catch { /* 清理失败不影响替换结果 */ }
      }
    } else {
      const info = db
        .prepare(
          `INSERT INTO videos (product_id, category_id, title, description, cover, source_type, file_path,
                               file_size, status, author_id, published_at)
           VALUES (?, ?, ?, ?, ?, 'upload', ?, ?, ?, ?, ?)`
        )
        .run(
          product_id ?? null, category_id ?? null, finalTitle,
          description || null, cover || null, finalPath, total, status, req.user.id,
          status === 'published' ? now() : null
        );
      id = Number(info.lastInsertRowid);
    }
    db.prepare("UPDATE upload_sessions SET status = 'merged' WHERE upload_id = ?").run(uploadId);

    upsertSearchIndex({ type: 'video', id, title: finalTitle, body: description || '', tags: '' });
    logOperation(req, replaceTarget ? 'video.replace' : 'upload_merge', 'video', id,
      replaceTarget ? `替换视频文件 ${finalTitle}（${formatBytes(total)}）` : `视频上传完成 ${finalTitle}`);
    const result = db.prepare('SELECT * FROM videos WHERE id = ?').get(id);
    if (transcodeInfo) {
      result.transcode = {
        detected_codec: transcodeInfo.codec,
        transcoded: transcodeInfo.transcoded,
        final_codec: transcodeInfo.codecAfter,
        warning: transcodeInfo.warning || null,
      };
    }
    const baseMsg = replaceTarget ? '视频文件已替换' : '视频上传完成';
    return ok(res, result, transcodeInfo?.warning ? `${baseMsg}（${transcodeInfo.warning}）` : baseMsg);
  })
);

/* ------------------------ 创建 / 更新 ------------------------ */
router.post(
  '/videos',
  requirePermission('video'),
  asyncRoute(async (req, res) => {
    const { title, product_id, category_id, description, cover, embed_code, status = 'draft', visibility, visibility_roles } = req.body || {};
    if (!title) return fail(res, 400, 40044, '视频标题不能为空');
    const vis = normalizeVisibility(visibility ?? 'public', visibility_roles);
    if (!embed_code) return fail(res, 400, 40045, '第三方嵌入视频必须提供 iframe 代码');

    const info = db
      .prepare(
        `INSERT INTO videos (product_id, category_id, title, description, cover, source_type, embed_code, status, visibility, visibility_roles, author_id, published_at)
         VALUES (?, ?, ?, ?, ?, 'embed', ?, ?, ?, ?, ?, ?)`
      )
      .run(product_id ?? null, category_id ?? null, String(title).trim(), description || null, cover || null,
           String(embed_code).trim(), status, vis.visibility, vis.visibilityRoles, req.user.id, status === 'published' ? now() : null);
    const id = Number(info.lastInsertRowid);
    upsertSearchIndex({ type: 'video', id, title: String(title), body: description || '', tags: 'embed' });
    logOperation(req, 'create', 'video', id, `新建嵌入视频 ${title}`);
    return ok(res, db.prepare('SELECT * FROM videos WHERE id = ?').get(id), '视频已创建');
  })
);

router.put(
  '/videos/:id',
  // 与文档/安装包 PUT 对齐：operator 可编辑内容（CR-002 权限矩阵）。
  // 历史上此处是 adminOnly，导致后台「编辑」按钮对运营账号无效（403）。
  // 删除仍由 requireSuperAdmin 硬守卫，不受此处放宽影响。
  requirePermission('video'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM videos WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row) return fail(res, 404, 40440, '视频不存在');
    const { title, description, cover, embed_code, status, product_id, category_id, visibility, visibility_roles } = req.body || {};
    const newTitle = title ?? row.title;
    const vis = normalizeVisibility(visibility ?? row.visibility ?? 'public', visibility_roles ?? row.visibility_roles);
    db.prepare(
      `UPDATE videos SET title = ?, description = ?, cover = ?, embed_code = ?, status = ?,
              product_id = ?, category_id = ?, visibility = ?, visibility_roles = ?,
              published_at = CASE WHEN ? = 'published' AND published_at IS NULL THEN datetime('now','localtime') ELSE published_at END,
              updated_at = datetime('now','localtime') WHERE id = ?`
    ).run(
      newTitle,
      description === undefined ? row.description : description,
      cover === undefined ? row.cover : cover,
      embed_code === undefined ? row.embed_code : embed_code,
      status ?? row.status,
      product_id === undefined ? row.product_id : product_id,
      category_id === undefined ? row.category_id : category_id,
      vis.visibility,
      vis.visibilityRoles,
      status ?? row.status,
      id
    );
    upsertSearchIndex({ type: 'video', id, title: newTitle, body: description || row.description || '', tags: row.source_type });
    logOperation(req, 'update', 'video', id, `更新视频 ${newTitle}`);
    return ok(res, db.prepare('SELECT * FROM videos WHERE id = ?').get(id), '视频已更新');
  })
);

router.delete(
  '/videos/:id',
  requireSuperAdmin(),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM videos WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row) return fail(res, 404, 40440, '视频不存在');
    db.prepare("UPDATE videos SET deleted_at = datetime('now','localtime') WHERE id = ?").run(id);
    removeFromSearchIndex('video', id);
    // 软删视频时一并清理封面文件，避免 storage 里堆积孤儿图片
    removeCoverFile(row.cover);
    logOperation(req, 'delete', 'video', id, `删除视频 ${row.title}`);
    return ok(res, null, '视频已删除');
  })
);

/* ------------------------- 视频封面 --------------------------- */
/**
 * 上传/替换封面：POST /api/v1/videos/:id/cover
 * multipart 字段名 file。新封面落盘成功后才更新 DB 并删除旧文件，
 * 避免中途失败导致「数据库指向已删文件」。
 */
router.post(
  '/videos/:id/cover',
  requirePermission('video'),
  coverUpload.single('file'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT id, title, cover FROM videos WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row) return fail(res, 404, 40440, '视频不存在');
    if (!req.file || !req.file.buffer?.length) return fail(res, 400, 40050, '请选择封面图片');

    const ext = detectImageExt(req.file.buffer);
    if (!ext) {
      return fail(res, 400, 40051, '封面格式不支持（仅支持 JPG / PNG / WebP，且文件内容须与格式一致）');
    }
    // 随机文件名：不可猜测，也避免覆盖别人的封面
    const name = `${randomUUID()}.${ext}`;
    const abs = join(COVER_DIR, name);
    try {
      assertInsideRoot(abs, COVER_DIR);
    } catch {
      return fail(res, 400, 40052, '封面文件名非法');
    }

    writeFileSync(abs, req.file.buffer);
    const coverUrl = `/api/v1/video-covers/${name}`;
    const oldCover = row.cover;
    db.prepare('UPDATE videos SET cover = ?, updated_at = datetime(\'now\',\'localtime\') WHERE id = ?').run(coverUrl, id);
    // 旧封面仅在 DB 更新成功后删除
    if (oldCover !== coverUrl) removeCoverFile(oldCover);

    logOperation(req, 'video.cover.upload', 'video', id, `上传封面 ${name}（${formatBytes(req.file.buffer.length)}）`);
    return ok(res, { cover: coverUrl }, '封面上传成功');
  })
);

/** 删除封面：DELETE /api/v1/videos/:id/cover */
router.delete(
  '/videos/:id/cover',
  requirePermission('video'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT id, cover FROM videos WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row) return fail(res, 404, 40440, '视频不存在');
    if (!row.cover) return ok(res, null, '该视频没有封面');

    db.prepare('UPDATE videos SET cover = NULL, updated_at = datetime(\'now\',\'localtime\') WHERE id = ?').run(id);
    removeCoverFile(row.cover);
    logOperation(req, 'video.cover.delete', 'video', id, '删除视频封面');
    return ok(res, null, '封面已删除');
  })
);

/* ----------------------- 视频流 & HLS ------------------------ */
router.get(
  '/videos/:id/stream',
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM videos WHERE id = ? AND deleted_at IS NULL').get(id);
    // <video src> 请求无法带 Authorization 头，登录态由 httpOnly cookie 提供；
    // 但不能用「无登录态」当作放行理由，否则可猜 URL 直接拉取受限/未发布视频。
    const gate = checkPublicRead(row, req.user);
    if (!gate.allowed) return failWith(res, gate.status, gate.code, gate.message, { needLogin: gate.needLogin || false });
    if (!row || !row.file_path || !existsSync(row.file_path)) return fail(res, 404, 40442, '视频文件不存在');
    const stat = statSync(row.file_path);
    // ⚠️ videos 表**没有 file_name 字段**（历史代码写 row.file_name 恒为 undefined），
    //    导致所有上传视频的 Content-Type 都落到 application/octet-stream，
    //    浏览器不会内联播放（真实上传视频才暴露，embed 种子视频不走此路径）。
    //    改为从 file_path 取扩展名，覆盖常见格式。
    const source = String(row.file_path || '');
    const ext = source.slice(source.lastIndexOf('.')).toLowerCase();
    const MIME = {
      '.mp4': 'video/mp4', '.m4v': 'video/mp4',
      '.webm': 'video/webm', '.ogv': 'video/ogg', '.ogg': 'video/ogg',
      '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
    };
    const mime = MIME[ext] || 'application/octet-stream';
    res.setHeader('Content-Type', mime);
    res.setHeader('Accept-Ranges', 'bytes');

    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      const start = m && m[1] ? Number(m[1]) : 0;
      const end = m && m[2] ? Number(m[2]) : stat.size - 1;
      if (start >= stat.size) {
        res.status(416).setHeader('Content-Range', `bytes */${stat.size}`);
        return res.end();
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
      res.setHeader('Content-Length', end - start + 1);
      return createReadStream(row.file_path, { start, end }).pipe(res);
    }
    res.setHeader('Content-Length', stat.size);
    return createReadStream(row.file_path).pipe(res);
  })
);

/** HLS 播放列表（生产环境由 FFmpeg 转码产出，本地无转码时返回 404，前端自动降级） */
router.get(
  '/videos/:id/hls/:file',
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM videos WHERE id = ? AND deleted_at IS NULL').get(id);
    const gate = checkPublicRead(row, req.user);
    if (!gate.allowed) return failWith(res, gate.status, gate.code, gate.message, { needLogin: gate.needLogin || false });
    if (!row || !row.hls_path) return fail(res, 404, 40443, '该视频尚未转码为 HLS');
    const filePath = join(row.hls_path, req.params.file);
    if (!existsSync(filePath)) return fail(res, 404, 40444, '切片不存在');
    res.setHeader('Content-Type', req.params.file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t');
    res.setHeader('Content-Length', statSync(filePath).size);
    return createReadStream(filePath).pipe(res);
  })
);

/* ------------------------ 断点续播进度 ------------------------ */
/**
 * PRD F-07 语义：未登录用户仅用本机 localStorage，服务端不存进度。
 * 故本组接口对匿名访客「不报错、返回空进度」，而不是抛 500：
 *   · 匿名 GET  → { position: 0, local: true }（前端据此只用本地进度）
 *   · 匿名 POST → 200 但不落库（前端已写 localStorage，服务端无状态可存）
 * ⚠️ 早前实现直接读 req.user.id，匿名访问抛 TypeError → 500，会污染 5xx 率并触发告警。
 */
router.get(
  '/videos/:id/progress',
  asyncRoute(async (req, res) => {
    if (!req.user) return ok(res, { position: 0, local: true });
    const id = Number(req.params.id);
    const row = db.prepare('SELECT position FROM video_progress WHERE video_id = ? AND user_id = ?').get(id, req.user.id);
    return ok(res, { position: row?.position || 0, local: false });
  })
);

router.post(
  '/videos/:id/progress',
  asyncRoute(async (req, res) => {
    if (!req.user) return ok(res, { position: Number(req.body?.position) || 0, local: true }, '未登录，进度仅保存在本机');
    const id = Number(req.params.id);
    const position = Math.max(0, Number(req.body?.position) || 0);
    db.prepare(
      `INSERT INTO video_progress (video_id, user_id, position, updated_at)
       VALUES (?, ?, ?, datetime('now','localtime'))
       ON CONFLICT(video_id, user_id) DO UPDATE SET position = excluded.position, updated_at = excluded.updated_at`
    ).run(id, req.user.id, position);
    return ok(res, { position, local: false }, '进度已保存');
  })
);

export default router;
