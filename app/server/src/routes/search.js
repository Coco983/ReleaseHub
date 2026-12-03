/**
 * 全局搜索路由
 *
 * 检索实现口径遵循 PRD §7.5「检索实现口径（已实测校正）」R-S1~R-S5：
 *  - R-S1 双索引：FTS5 trigram（≥3 字符子串 + bm25 + 高亮）+ search_terms 辅助倒排（≤2 字中文 / 拉丁归一 / 单字）
 *  - R-S2 倒排表优先，LIKE 降为第三兜底通道
 *  - R-S3-1 CJK 段同时索引 bigram 与单字
 *  - R-S3-2 FTS5 查询参数双引号包裹 + 内部引号成对转义（特殊字符不得 5xx）
 *  - R-S3-5 FTS 通道异常降级到倒排表，不整体 500
 *
 * 生产目标：Elasticsearch —— 替换边界在 src/repo/searchRepo.js，API 契约不变。
 */
import { Router } from 'express';
import { db, logAccess } from '../db.js';
import { ok, asyncRoute, paginate } from '../utils.js';
import { searchResources, suggestTitles } from '../repo/searchRepo.js';
import { checkVisibility } from '../visibility.js';
import { buildHighlightTerms, highlightText, buildSnippet, hasHighlightTerm } from '../lib/highlight.js';

const router = Router();

/**
 * FTS5 特殊语法检测（PRD F-02-R4）
 *
 * 验收原文：「特殊字符输入（install( / "安装 / 安装 AND / - / a OR b 共 5 条）
 *   不返回 5xx，接口状态码 200 且**结果数为 0**，错误日志无 fts5: syntax error」
 *
 * ⚠️ 注意：不是「剥掉特殊字符再匹配」—— 剥掉后 `install(` 会命中含 install 的文档，
 *   违反「结果数为 0」。正确处置是：识别出特殊语法 → 明确返回 0 条（200），不报错。
 */
const FTS_SPECIAL_CHARS = /["()*:\^]/;
const FTS_OPERATOR_WORDS = /\b(AND|OR|NOT|NEAR)\b/i;

export function hasFtsSpecialSyntax(keyword) {
  const kw = String(keyword || '');
  if (!kw.trim()) return false;
  if (FTS_SPECIAL_CHARS.test(kw)) return true;
  if (FTS_OPERATOR_WORDS.test(kw)) return true;
  // 独立的前后缀连字符（如 "-" / "安装-" / "-安装"）
  if (/^\s*-+\s*$/.test(kw)) return true;
  if (/^\s*-+/.test(kw) || /-+\s*$/.test(kw)) return true;
  return false;
}

/** 取索引里的正文（用于截取命中片段） */
function indexedBody(type, id) {
  const row = db
    .prepare('SELECT body FROM search_index WHERE resource_type = ? AND resource_id = ?')
    .get(type, String(id));
  return row?.body || '';
}

/**
 * 选取搜索结果片段：
 *   1. FTS 片段（若将来 FTS 通道可用，已含标记 → 剥标签后作纯文本用）
 *   2. 索引正文中命中词所在上下文
 *   3. 正文无命中词 → 回退摘要（避免展示与关键词无关的正文开头）
 */
function pickSnippet(ftsSnippet, body, summary, terms) {
  const plain = (t) => String(t || '').replace(/<[^>]+>/g, '');
  if (ftsSnippet) {
    const s = plain(ftsSnippet);
    if (hasHighlightTerm(s, terms) || !body) return buildSnippet(s, terms, { maxLen: 140, context: 40 });
  }
  if (body) {
    const s = buildSnippet(body, terms, { maxLen: 140, context: 40 });
    if (hasHighlightTerm(s, terms)) return s;
  }
  return buildSnippet(summary || '', terms, { maxLen: 140, context: 40 });
}

/** 回填可读信息 */
function enrich(r, terms) {
  const id = Number(r.resource_id);
  const hl = (text) => highlightText(text, terms);
  if (r.resource_type === 'document') {
    const d = db
      .prepare(
        `SELECT d.id, d.title, d.summary, d.product_id, d.category_id, d.status, d.updated_at,
                pr.name AS product_name
           FROM documents d
           LEFT JOIN products pr ON pr.id = d.product_id
          WHERE d.id = ?`
      )
      .get(id);
    if (!d) return null;
    // 片段：优先取索引正文中命中词所在的上下文；正文无命中词则回退摘要
    // （中文单字召回会带进正文不含关键词的结果，硬塞正文开头会让人困惑）
    const snippet = pickSnippet(r.snippet, indexedBody('document', id), d.summary, terms);
    return {
      ...d,
      type: 'document',
      typeLabel: '文档',
      snippet,
      title_html: hl(d.title),
      snippet_html: hl(snippet),
    };
  }
  if (r.resource_type === 'video') {
    const v = db
      .prepare(
        `SELECT v.id, v.title, v.description, v.product_id, v.category_id, v.status, v.duration,
                v.view_count, v.updated_at, pr.name AS product_name
           FROM videos v
           LEFT JOIN products pr ON pr.id = v.product_id
          WHERE v.id = ?`
      )
      .get(id);
    if (!v) return null;
    const snippet = pickSnippet(r.snippet, indexedBody('video', id), v.description, terms);
    return {
      ...v,
      type: 'video',
      typeLabel: '视频',
      snippet,
      title_html: hl(v.title),
      snippet_html: hl(snippet),
    };
  }
  const p = db
    .prepare(
      `SELECT k.id, k.name, k.version, k.platform, k.channel, k.product_id, k.status, k.file_size,
              k.download_count, k.updated_at, pr.name AS product_name
         FROM packages k
         LEFT JOIN products pr ON pr.id = k.product_id
        WHERE k.id = ?`
    )
    .get(id);
  if (!p) return null;
  const title = `${p.name} ${p.version}`;
  const snippet = pickSnippet(r.snippet, indexedBody('package', id), p.name, terms);
  return {
    ...p,
    title,
    type: 'package',
    typeLabel: '安装包',
    snippet,
    title_html: hl(title),
    snippet_html: hl(snippet),
  };
}

router.get(
  '/search',
  asyncRoute(async (req, res) => {
    const keyword = String(req.query.q || '').trim();
    const type = req.query.type ? String(req.query.type) : null;
    const { page, pageSize, offset } = paginate({ ...req.query, pageSize: req.query.pageSize || 10 });

    if (!keyword) {
      return ok(res, { keyword: '', total: 0, groups: { document: [], video: [], package: [] }, page, pageSize });
    }

    // F-02-R4：含 FTS5 特殊语法 → 明确返回 0 条（200），不得报错也不得匹配
    if (hasFtsSpecialSyntax(keyword)) {
      return ok(res, {
        keyword,
        total: 0,
        groups: { document: [], video: [], package: [] },
        page,
        pageSize,
        specialSyntax: true,
      });
    }

    const rows = searchResources(keyword, { type, limit: pageSize * 3 + offset + 20 });

    // 高亮词组：按用户输入构造（长词优先），供 enrich 生成 title_html / snippet_html
    const terms = buildHighlightTerms(keyword);

    // 可见范围过滤（PRD §5.8：搜索结果与列表同步过滤）
    // 统一走 checkVisibility：此前这里手写 public/login_required/role 三分支，
    // 新增 hidden 档时漏判导致隐藏内容仍能被搜索命中（已实测复现并修复）。
    const groups = { document: [], video: [], package: [] };
    for (const r of rows) {
      const item = enrich(r, terms);
      if (!item) continue;
      const alias = { document: 'd', video: 'v', package: 'k' }[item.type];
      const tbl = { document: 'documents', video: 'videos', package: 'packages' }[item.type];
      const row = db
        .prepare(`SELECT ${alias}.visibility, ${alias}.visibility_roles FROM ${tbl} ${alias} WHERE ${alias}.id = ?`)
        .get(item.id);
      if (row && !checkVisibility(row, req.user).allowed) continue;
      const bucket = groups[item.type];
      if (bucket && bucket.length < pageSize) bucket.push(item);
    }

    const total = groups.document.length + groups.video.length + groups.package.length;
    logAccess(req, 'search', null, 'search', keyword);
    return ok(res, { keyword, total, groups, page, pageSize });
  })
);

/** 搜索建议（标题热词） */
router.get(
  '/search/suggest',
  asyncRoute(async (req, res) => {
    const keyword = String(req.query.q || '').trim();
    if (!keyword) return ok(res, []);
    return ok(res, suggestTitles(keyword, 8));
  })
);

export default router;
