/**
 * 操作文档管理路由
 * 在线编辑器（Markdown）、多格式导入（Word/PDF → HTML）、文档版本、下载与打印
 */
import { Router } from 'express';
import multer from 'multer';
import { marked } from 'marked';
import DOMPurify from 'isomorphic-dompurify';
import { db, logOperation, logAccess, upsertSearchIndex, removeFromSearchIndex } from '../db.js';
import { requireAuth, requirePermission, requireSuperAdmin } from '../auth.js';
import { ok, fail, failWith, asyncRoute, slugify, paginate } from '../utils.js';
import { normalizeVisibility, VISIBILITY_LABELS, checkPublicRead } from '../visibility.js';
import { looksLikeHtmlBody } from '../lib/body-format.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024 } });

marked.setOptions({ breaks: true, gfm: true });

/**
 * XSS 净化：DOMPurify 白名单清洗
 * marked 的默认输出不做消毒，`<script>` / `onerror=` / `javascript:` 会原样透出（已实测）。
 * 这里用 DOMPurify 做工业级清洗，并额外剔除 iframe（第三方嵌入走 video.embed_code 独立字段，
 * 由专门的渲染器负责，不允许从文档正文的 markdown 注入）。
 */
const PURIFY_CONFIG = {
  ALLOWED_TAGS: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'strong', 'em', 'del', 'code', 'pre',
    'blockquote', 'ul', 'ol', 'li', 'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
    'span', 'div', 'sup', 'sub', 'input',
  ],
  ALLOWED_ATTR: ['href', 'title', 'src', 'alt', 'width', 'height', 'align', 'colspan', 'rowspan', 'class', 'type', 'checked', 'disabled'],
  ALLOW_DATA_ATTR: false,
  FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'link', 'meta'],
  FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick', 'formaction', 'xlink:href'],
};

export function sanitizeHtml(html) {
  try {
    // isomorphic-dompurify 默认导出即已绑定 jsdom window 的实例
    return DOMPurify.sanitize(String(html || ''), PURIFY_CONFIG);
  } catch {
    // DOMPurify 不可用时的保守降级：直接转义
    return escapeHtml(String(html || ''));
  }
}

/**
 * Markdown → 净化后的 HTML（门户与打印/导出共用同一口径）
 * 由文件末尾的 export 语句统一导出，供 scripts/fix-doc-markdown.js 复用，
 * 避免迁移时渲染口径与线上分裂。
 */
function renderMarkdown(md) {
  return sanitizeHtml(marked.parse(String(md || '')));
}

/* --------------------------- 列表 --------------------------- */
router.get(
  '/documents',
  requirePermission('document'),
  asyncRoute(async (req, res) => {
    const { product_id, category_id, status, keyword, published } = req.query;
    const { page, pageSize, offset } = paginate(req.query);
    const where = ['d.deleted_at IS NULL'];
    const params = [];

    if (published === '1') where.push("d.status = 'published'");
    if (product_id) {
      where.push('d.product_id = ?');
      params.push(Number(product_id));
    }
    if (category_id) {
      where.push('d.category_id = ?');
      params.push(Number(category_id));
    }
    if (status) {
      where.push('d.status = ?');
      params.push(String(status));
    }
    if (keyword) {
      where.push('(d.title LIKE ? OR d.summary LIKE ?)');
      params.push(`%${keyword}%`, `%${keyword}%`);
    }
    const clause = where.join(' AND ');

    const total = db.prepare(`SELECT COUNT(*) AS c FROM documents d WHERE ${clause}`).get(...params).c;
    const rows = db
      .prepare(
        // 显式列清单：排除 content_md / content_html 大字段。
        // 批量导入的操作手册含 base64 截图，单份可达 5 MB；SELECT d.* 会让列表
        // 接口返回数十 MB（实测 69.8 MB / 2s），后台列表页卡在加载中。
        `SELECT d.id, d.product_id, d.category_id, d.title, d.slug, d.summary, d.cover,
                d.status, d.visibility, d.visibility_roles, d.current_version, d.author_id,
                d.published_at, d.view_count, d.download_count, d.sort_order,
                d.created_at, d.updated_at, d.deleted_at,
                p.name AS product_name, p.icon AS product_icon, c.name AS category_name,
                u.display_name AS author_name
         FROM documents d
         LEFT JOIN products p ON p.id = d.product_id
         LEFT JOIN categories c ON c.id = d.category_id
         LEFT JOIN users u ON u.id = d.author_id
         WHERE ${clause}
         ORDER BY d.sort_order, d.updated_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset);

    return ok(res, { list: rows, total, page, pageSize });
  })
);

/* --------------------------- 详情 --------------------------- */
router.get(
  '/documents/:id',
  requirePermission('document'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const doc = db
      .prepare(
        `SELECT d.*, p.name AS product_name, p.icon AS product_icon, c.name AS category_name,
                u.display_name AS author_name
         FROM documents d
         LEFT JOIN products p ON p.id = d.product_id
         LEFT JOIN categories c ON c.id = d.category_id
         LEFT JOIN users u ON u.id = d.author_id
         WHERE d.id = ? AND d.deleted_at IS NULL`
      )
      .get(id);
    if (!doc) return fail(res, 404, 40420, '文档不存在');

    db.prepare('UPDATE documents SET view_count = view_count + 1 WHERE id = ?').run(id);
    if (req.query.count !== '0') logAccess(req, 'document', id, 'view');

    const versions = db
      .prepare(
        `SELECT v.id, v.version, v.title, v.change_note, v.created_at, u.display_name AS author_name
         FROM document_versions v LEFT JOIN users u ON u.id = v.author_id
         WHERE v.document_id = ? ORDER BY v.version DESC`
      )
      .all(id);

    return ok(res, { ...doc, view_count: doc.view_count + 1, versions });
  })
);

/* --------------------------- 创建 --------------------------- */
router.post(
  '/documents',
  requirePermission('document'),
  asyncRoute(async (req, res) => {
    const { title, product_id, category_id, summary, content_md, status = 'draft', cover, visibility, visibility_roles } = req.body || {};
    if (!title) return fail(res, 400, 40021, '文档标题不能为空');
    const vis = normalizeVisibility(visibility ?? 'public', visibility_roles);

    let slug = slugify(title, 'doc');
    if (db.prepare('SELECT id FROM documents WHERE slug = ?').get(slug)) {
      slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
    }
    const html = renderMarkdown(content_md);

    const info = db
      .prepare(
        `INSERT INTO documents (product_id, category_id, title, slug, summary, content_md, content_html,
                                cover, status, visibility, visibility_roles, author_id, published_at, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM documents))`
      )
      .run(
        product_id ?? null,
        category_id ?? null,
        String(title).trim(),
        slug,
        summary || null,
        content_md || '',
        html,
        cover || null,
        status,
        vis.visibility,
        vis.visibilityRoles,
        req.user.id,
        status === 'published' ? new Date().toLocaleString('sv-SE').replace('T', ' ') : null
      );
    const id = Number(info.lastInsertRowid);

    db.prepare(
      `INSERT INTO document_versions (document_id, version, title, content_md, content_html, change_note, author_id)
       VALUES (?, 1, ?, ?, ?, '初始版本', ?)`
    ).run(id, String(title).trim(), content_md || '', html, req.user.id);

    upsertSearchIndex({ type: 'document', id, title: String(title), body: `${summary || ''} ${stripHtml(html)}`, tags: '' });
    logOperation(req, 'create', 'document', id, `新建文档 ${title}`);
    return ok(res, db.prepare('SELECT * FROM documents WHERE id = ?').get(id), '文档已创建');
  })
);

/* --------------------------- 更新 --------------------------- */
router.put(
  '/documents/:id',
  requirePermission('document'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const doc = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!doc) return fail(res, 404, 40420, '文档不存在');

    const { title, product_id, category_id, summary, content_md, status, cover, saveVersion, change_note, visibility, visibility_roles } = req.body || {};
    const vis = normalizeVisibility(visibility ?? doc.visibility ?? 'public', visibility_roles ?? doc.visibility_roles);
    const newMd = content_md !== undefined ? String(content_md) : doc.content_md;
    const newTitle = title !== undefined ? String(title).trim() : doc.title;
    const newStatus = status ?? doc.status;
    const html = content_md !== undefined ? renderMarkdown(newMd) : doc.content_html;

    db.prepare(
      `UPDATE documents SET title = ?, product_id = ?, category_id = ?, summary = ?, content_md = ?,
              content_html = ?, status = ?, cover = ?, visibility = ?, visibility_roles = ?,
              published_at = CASE WHEN ? = 'published' AND published_at IS NULL
                                  THEN datetime('now','localtime') ELSE published_at END,
              updated_at = datetime('now','localtime')
       WHERE id = ?`
    ).run(
      newTitle,
      product_id === undefined ? doc.product_id : product_id,
      category_id === undefined ? doc.category_id : category_id,
      summary === undefined ? doc.summary : summary,
      newMd,
      html,
      newStatus,
      cover === undefined ? doc.cover : cover,
      vis.visibility,
      vis.visibilityRoles,
      newStatus,
      id
    );

    // 保存新版本快照
    if (saveVersion) {
      const nextVersion = doc.current_version + 1;
      db.prepare('UPDATE documents SET current_version = ? WHERE id = ?').run(nextVersion, id);
      db.prepare(
        `INSERT INTO document_versions (document_id, version, title, content_md, content_html, change_note, author_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(id, nextVersion, newTitle, newMd, html, change_note || `更新至 v${nextVersion}`, req.user.id);
    }

    upsertSearchIndex({ type: 'document', id, title: newTitle, body: `${summary || ''} ${stripHtml(html)}`, tags: '' });
    logOperation(req, 'update', 'document', id, `更新文档 ${newTitle}${saveVersion ? '（新版本）' : ''}`);
    return ok(res, db.prepare('SELECT * FROM documents WHERE id = ?').get(id), '文档已更新');
  })
);

router.delete(
  '/documents/:id',
  requireSuperAdmin(),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const doc = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!doc) return fail(res, 404, 40420, '文档不存在');
    db.prepare("UPDATE documents SET deleted_at = datetime('now','localtime') WHERE id = ?").run(id);
    removeFromSearchIndex('document', id);
    logOperation(req, 'delete', 'document', id, `删除文档 ${doc.title}`);
    return ok(res, null, '文档已删除');
  })
);

/* --------------------------- 版本 --------------------------- */
/** 版本历史属后台管理视图，需登录；门户侧改用 /portal/documents/:id/versions/:v */
router.get(
  '/documents/:id/versions',
  requirePermission('document'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const rows = db
      .prepare(
        `SELECT v.*, u.display_name AS author_name FROM document_versions v
         LEFT JOIN users u ON u.id = v.author_id
         WHERE v.document_id = ? ORDER BY v.version DESC`
      )
      .all(id);
    return ok(res, rows);
  })
);

router.get(
  '/documents/:id/versions/:version',
  requirePermission('document'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const version = Number(req.params.version);
    const row = db.prepare('SELECT * FROM document_versions WHERE document_id = ? AND version = ?').get(id, version);
    if (!row) return fail(res, 404, 40421, '版本不存在');
    return ok(res, row);
  })
);

router.post(
  '/documents/:id/rollback',
  requirePermission('document'),
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const version = Number(req.body?.version);
    const src = db.prepare('SELECT * FROM document_versions WHERE document_id = ? AND version = ?').get(id, version);
    if (!src) return fail(res, 404, 40421, '版本不存在');

    const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
    const nextVersion = doc.current_version + 1;

    // 兜底：Word 导入时代的历史版本快照里 content_md 仍是 HTML（含 base64 图片）。
    // 直接回滚会把「编辑器显示源码乱码」的旧问题带回来，这里按需转成 Markdown。
    let md = src.content_md;
    let html = src.content_html;
    let converted = false;
    if (looksLikeHtmlBody(md)) {
      const { htmlToMarkdown } = await import('../lib/html-to-md.js');
      const { createImageSaver } = await import('../lib/doc-images.js');
      md = htmlToMarkdown(src.content_html || src.content_md, { imageSaver: createImageSaver({ extract: true }) });
      html = renderMarkdown(md);
      converted = true;
    }

    db.prepare(
      `UPDATE documents SET title = ?, content_md = ?, content_html = ?, current_version = ?,
              updated_at = datetime('now','localtime') WHERE id = ?`
    ).run(src.title, md, html, nextVersion, id);
    db.prepare(
      `INSERT INTO document_versions (document_id, version, title, content_md, content_html, change_note, author_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, nextVersion, src.title, md, html, `回滚自 v${version}${converted ? '（旧版本 HTML 已转为 Markdown）' : ''}`, req.user.id);

    upsertSearchIndex({ type: 'document', id, title: src.title, body: stripHtml(html), tags: '' });
    logOperation(req, 'rollback', 'document', id, `文档回滚至 v${version}${converted ? '（旧版本 HTML 已转为 Markdown）' : ''}`);
    return ok(res, db.prepare('SELECT * FROM documents WHERE id = ?').get(id), `已回滚至 v${version}（生成 v${nextVersion}）`);
  })
);

/* ---------------------- 导入 Word / PDF ---------------------- */
router.post(
  '/documents/import',
  requirePermission('document'),
  upload.single('file'),
  asyncRoute(async (req, res) => {
    if (!req.file) return fail(res, 400, 40022, '请选择要上传的文件');
    const name = req.file.originalname || 'import';
    const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
    let html = '';
    let md = '';

    try {
      if (ext === 'docx' || ext === 'doc') {
        let buffer = req.file.buffer;
        if (ext === 'doc') {
          // 旧版 .doc 是 OLE2 二进制，mammoth 无法直接解析；
          // 借 Word COM 转成 docx（保留图片/表格），失败时明确报错而非产出空正文。
          const { convertDocToDocx } = await import('../lib/doc-converter.js');
          buffer = await convertDocToDocx(buffer, name);
        }
        const mammoth = (await import('mammoth')).default;
        const result = await mammoth.convertToHtml({ buffer });
        // ⚠️ content_md 必须是**真正的 Markdown**，不能直接塞 HTML：
        //   后台是 Markdown 编辑器，塞 HTML 会让编辑器里显示满屏标签源码 + base64
        //   （用户反馈的「乱码」），且数 MB 文本让编辑器无法编辑。
        //   这里把 Word 产出的 HTML 转成 Markdown，并把内嵌 base64 图片外置为独立文件。
        const { htmlToMarkdown } = await import('../lib/html-to-md.js');
        const { createImageSaver } = await import('../lib/doc-images.js');
        md = htmlToMarkdown(sanitizeHtml(result.value), { imageSaver: createImageSaver({ extract: true }) });
        // content_html 由外置后的 Markdown 重新渲染，保证打印/导出不再携带 base64
        html = renderMarkdown(md);
      } else if (ext === 'pdf') {
        // pdf-parse v2 API：PDFParse 类 + getText()
        const { PDFParse } = await import('pdf-parse');
        const parser = new PDFParse({ data: new Uint8Array(req.file.buffer) });
        let result;
        try {
          result = await parser.getText();
        } finally {
          await parser.destroy().catch(() => {});
        }
        const text = String(result?.text || '').trim();
        if (!text) return fail(res, 422, 42220, 'PDF 未提取到文本（可能是扫描件，需要 OCR）');
        html = sanitizeHtml(`<pre class="pdf-text">${escapeHtml(text)}</pre>`);
        md = text;
      } else if (ext === 'md' || ext === 'markdown' || ext === 'txt') {
        md = req.file.buffer.toString('utf8');
        html = renderMarkdown(md);
      } else {
        return fail(res, 415, 41520, `不支持的文件格式 .${ext}，请上传 Word(.doc/.docx) / PDF / Markdown`);
      }
    } catch (e) {
      return fail(res, 422, 42221, `解析失败：${e.message}`);
    }

    logOperation(req, 'import', 'document', null, `导入文档 ${name}`);
    return ok(res, { title: name.replace(/\.[^.]+$/, ''), content_md: md, content_html: html }, '解析成功');
  })
);

/* ------------------------ 打印 / 导出 ----------------------- */
/** 生成打印视图（浏览器 window.print() 直接可用） */
router.get(
  '/documents/:id/print',
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const doc = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(id);
    // F-25 旁路封堵：打印/导出走 window.open 无 Authorization 头，登录态由 httpOnly cookie 提供
    const gate = checkPublicRead(doc, req.user);
    if (!gate.allowed) return failWith(res, gate.status, gate.code, gate.message, { needLogin: gate.needLogin || false });

    db.prepare('UPDATE documents SET download_count = download_count + 1 WHERE id = ?').run(id);
    logAccess(req, 'document', id, 'download');

    const page = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(doc.title)}</title>
<style>
  body{font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;max-width:820px;margin:0 auto;padding:40px;line-height:1.75;color:#1f2937}
  h1{font-size:26px;border-bottom:2px solid #e5e7eb;padding-bottom:12px;margin-bottom:6px}
  .meta{color:#6b7280;font-size:13px;margin-bottom:28px}
  img{max-width:100%} pre{white-space:pre-wrap;word-break:break-word;background:#f9fafb;padding:14px;border-radius:8px}
  table{border-collapse:collapse;width:100%} td,th{border:1px solid #d1d5db;padding:8px}
  @media print{body{padding:0}.no-print{display:none}}
  .no-print{margin-bottom:20px}
</style></head><body>
<div class="no-print"><button onclick="window.print()">🖨 打印 / 导出 PDF</button></div>
<h1>${escapeHtml(doc.title)}</h1>
<div class="meta">来源：资源发布台 Release Hub ｜ 版本 v${doc.current_version} ｜ 导出时间：${new Date().toLocaleString('zh-CN')}</div>
${doc.content_html || ''}
</body></html>`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(page);
  })
);

/** 导出为独立 HTML 文件（下载） */
router.get(
  '/documents/:id/export',
  asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const doc = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(id);
    const gate = checkPublicRead(doc, req.user);
    if (!gate.allowed) return failWith(res, gate.status, gate.code, gate.message, { needLogin: gate.needLogin || false });
    db.prepare('UPDATE documents SET download_count = download_count + 1 WHERE id = ?').run(id);
    logAccess(req, 'document', id, 'download');

    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(doc.title)}</title>
<style>body{font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;max-width:820px;margin:0 auto;padding:40px;line-height:1.75;color:#1f2937}h1{font-size:26px;border-bottom:2px solid #e5e7eb;padding-bottom:12px}img{max-width:100%}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d1d5db;padding:8px}</style>
</head><body><h1>${escapeHtml(doc.title)}</h1><p style="color:#6b7280;font-size:13px">版本 v${doc.current_version} ｜ 导出于 ${new Date().toLocaleString('zh-CN')}</p>${doc.content_html || ''}</body></html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.title)}.html"`);
    return res.send(html);
  })
);

/* --------------------------- 工具 --------------------------- */
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 4000);
}

export { renderMarkdown, stripHtml };
export default router;
