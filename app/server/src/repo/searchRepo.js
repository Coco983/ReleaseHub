/**
 * 搜索数据访问层（Search Repository）
 *
 * 解决 SQLite FTS5 的中文检索缺陷（见 03-技术研发方案 §X1）：
 *  - trigram 分词器支持中文子串，但 LIKE/MATCH 对 **2 字查询**（如「安装」「数据」）无法召回；
 *  - unicode61 分词器不切分中文，4 字词（如「数据中台」）无法召回；
 *  - 拉丁文大小写敏感（搜「markdown」搜不到「Markdown」）。
 *
 * 方案：**双索引 + 统一召回**
 *   ① search_index  —— FTS5 trigram，负责 ≥3 字符的子串检索与高亮片段（snippet）；
 *   ② search_terms  —— 辅助倒排表（二元组 + 归一化词元），负责 2 字中文与拉丁文大小写归一。
 *   查询时两路召回取并集，按相关度排序。
 *
 * 生产目标：Elasticsearch —— 本模块即为替换边界（search_provider），上层 API 契约不变。
 */
import { db } from '../db-instance.js';

/* ------------------------------------------------------------------ */
/* 分词工具                                                            */
/* ------------------------------------------------------------------ */

/** CJK 统一表意文字区间 */
const CJK = /[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/;

/**
 * 生成检索词元：
 *  - CJK 连续串 → 全部二元组（bigram），单字串 → 该单字
 *  - 拉丁/数字连续串 → 小写整词 + 其前缀（长度 ≥2 的前缀最多 4 个）
 */
export function tokenize(text) {
  const tokens = new Set();
  const s = String(text || '').toLowerCase();
  if (!s) return tokens;

  // 切分出 CJK 段与拉丁段
  const segments = s.match(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]+|[a-z0-9][a-z0-9._+-]*/g) || [];

  for (const seg of segments) {
    if (CJK.test(seg)) {
      // R-S3-1：CJK 段同时产出「二元组」与「单字」
      //  · 二元组：保证「数据中台」这类多字词可被精确召回
      //  · 单字：保证「视」「配」「升」这类单字查询可召回（否则单字只能靠 LIKE 全表扫描兜底，
      //           既慢又违反「不得以 LIKE 作主兜底」的口径）
      for (let i = 0; i < seg.length; i++) {
        tokens.add(seg[i]);
        if (i < seg.length - 1) tokens.add(seg.slice(i, i + 2));
      }
    } else {
      tokens.add(seg);
      // 拉丁词元：整词 + 前缀 + 2 字滑动窗口
      //  · 前缀：支持「mark」召回「markdown」
      //  · 2 字滑动窗口：支持「md」召回「markdown」（非前缀的缩写场景）
      for (let i = 2; i <= Math.min(seg.length, 6); i++) tokens.add(seg.slice(0, i));
      if (seg.length >= 2) {
        for (let i = 0; i < seg.length - 1; i++) tokens.add(seg.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

/**
 * 生成**查询侧**词元。
 *
 * 与索引侧 tokenize 的区别（关键，QA-N09）：
 *   索引侧对拉丁词产出「整词 + 前缀 + 全部相邻 2 字滑窗」，
 *   以支持「查 ns 命中 installation」这类缩写召回；
 *   但若查询侧也用同样规则，一段无意义的拉丁串（如 zzqxmw1osiwxvv）
 *   会被拆成 14 个 2 字滑窗 → 几乎必然命中任意文档 → 精确性失守。
 *
 * 因此查询侧按「查询长度」分级：
 *   · 拉丁段长度 == 2  → 用该 2 字片段（索引侧存了窗口，缩写场景成立）
 *   · 拉丁段长度 >= 3  → 只用整词 + 前缀（不产生 2 字滑窗）
 *   · CJK 段            → 单字 + 二元组（跨词组 OR 合并是有意设计，见 F-02-R6）
 */
export function tokenizeQuery(text) {
  const tokens = new Set();
  const s = String(text || '').toLowerCase();
  if (!s) return tokens;

  const segments = s.match(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]+|[a-z0-9][a-z0-9._+-]*/g) || [];

  for (const seg of segments) {
    if (CJK.test(seg)) {
      for (let i = 0; i < seg.length; i++) {
        tokens.add(seg[i]);
        if (i < seg.length - 1) tokens.add(seg.slice(i, i + 2));
      }
    } else if (seg.length === 2) {
      // 2 字拉丁：直接用该片段（索引侧有对应滑窗）
      tokens.add(seg);
    } else {
      // ≥3 字拉丁：整词 + 前缀（不产生 2 字滑窗，避免精确性失守）
      tokens.add(seg);
      for (let i = 2; i <= Math.min(seg.length, 6); i++) tokens.add(seg.slice(0, i));
    }
  }
  return tokens;
}

/* ------------------------------------------------------------------ */
/* 索引写入                                                            */
/* ------------------------------------------------------------------ */

/**
 * 写入/更新检索索引
 * @param {{type:string,id:number|string,title:string,body?:string,tags?:string}} doc
 */
export function upsertSearchIndex({ type, id, title, body = '', tags = '' }) {
  const rid = String(id);
  const content = `${title ?? ''} ${body ?? ''} ${tags ?? ''}`;

  db.prepare('DELETE FROM search_index WHERE resource_type = ? AND resource_id = ?').run(type, rid);
  db.prepare(
    'INSERT INTO search_index (resource_type, resource_id, title, body, tags) VALUES (?, ?, ?, ?, ?)'
  ).run(type, rid, title ?? '', body ?? '', tags ?? '');

  db.prepare('DELETE FROM search_terms WHERE resource_type = ? AND resource_id = ?').run(type, rid);
  const ins = db.prepare('INSERT OR IGNORE INTO search_terms (term, resource_type, resource_id) VALUES (?, ?, ?)');
  for (const t of tokenize(content)) ins.run(t, type, rid);
}

export function removeFromSearchIndex(type, id) {
  const rid = String(id);
  // ⚠️ resource_id 在 FTS5 UNINDEXED 列中无类型亲和性：写入的是 TEXT(rid)，
  //    若此处传数字 id，TEXT '1' != INTEGER 1 → DELETE 匹配不到行，导致
  //    已删除资源仍可被搜索到（实测：删除文档后搜索命中数不变）。
  //    故两处均必须传 rid（字符串），与 upsertSearchIndex 保持一致。
  db.prepare('DELETE FROM search_index WHERE resource_type = ? AND resource_id = ?').run(type, rid);
  db.prepare('DELETE FROM search_terms WHERE resource_type = ? AND resource_id = ?').run(type, rid);
}

/* ------------------------------------------------------------------ */
/* 检索                                                                */
/* ------------------------------------------------------------------ */

/** trigram FTS 通道：≥3 字符，带高亮片段 */
function searchByFts(keyword, limit) {
  if (keyword.length < 3) return [];
  try {
    return db
      .prepare(
        `SELECT resource_type, resource_id, title,
                snippet(search_index, 3, '<em>', '</em>', '…', 24) AS snippet,
                bm25(search_index) AS score
         FROM search_index
         WHERE search_index MATCH ?
         ORDER BY score
         LIMIT ?`
      )
      .all(`"${String(keyword).replace(/["]/g, '""')}"`, limit);
  } catch {
    return [];
  }
}

/** 辅助倒排通道：2 字中文 / 拉丁大小写归一 / 前缀 */
function searchByTerms(keyword, limit) {
  const tokens = [...tokenizeQuery(keyword)];
  if (!tokens.length) return [];
  const placeholders = tokens.map(() => '?').join(',');
  try {
    return db
      .prepare(
        `SELECT s.resource_type, s.resource_id, s.title, '' AS snippet, 0 AS score
         FROM search_terms t
         JOIN search_index s ON s.resource_type = t.resource_type AND s.resource_id = t.resource_id
         WHERE t.term IN (${placeholders})
         GROUP BY s.resource_type, s.resource_id
         LIMIT ?`
      )
      .all(...tokens, limit);
  } catch {
    return [];
  }
}

/** LIKE 兜底通道：任意长度（保证「安装包下载」这类跨词组查询有召回） */
function searchByLike(keyword, limit) {
  const like = `%${keyword}%`;
  try {
    return db
      .prepare(
        `SELECT resource_type, resource_id, title, '' AS snippet, 0 AS score
         FROM search_index
         WHERE title LIKE ? OR body LIKE ? OR tags LIKE ?
         LIMIT ?`
      )
      .all(like, like, like, limit);
  } catch {
    return [];
  }
}

/**
 * 统一检索：返回按类型分组的资源
 *
 * 通道路由（R-S8 短路原则）：
 *  · 有效长度 ≤ 2 → **只走倒排通道**（trigram 的 MATCH 通道对 <3 字符无意义，直接跳过）
 *  · 有效长度 ≥ 3 → 先走 FTS（带 bm25 排序与高亮）+ 倒排；
 *                   仅当倒排未命中长尾时，才启用列级 LIKE（O(语料量) 全表扫描）作补充
 *
 * @param {string} keyword
 * @param {{type?:string|null, limit?:number}} opts
 */
export function searchResources(keyword, { type = null, limit = 30 } = {}) {
  const kw = String(keyword || '').trim();
  if (!kw) return [];

  const merged = new Map();
  const key = (r) => `${r.resource_type}:${r.resource_id}`;
  const effectiveLen = [...kw].length; // 按码点计长（兼容 emoji / 多字节）

  // ① FTS 通道：仅在有效长度 ≥3 时启用（trigram 的下限）
  if (effectiveLen >= 3) {
    for (const r of searchByFts(kw, limit)) merged.set(key(r), r);
  }

  // ② 倒排通道：始终启用（承担 ≤2 字中文、单字、拉丁归一与前缀）
  for (const r of searchByTerms(kw, limit)) {
    if (!merged.has(key(r))) merged.set(key(r), r);
  }

  // ③ 列级 LIKE 通道：仅在倒排长尾不足时启用作补充
  if (merged.size < limit) {
    for (const r of searchByLike(kw, limit)) {
      if (!merged.has(key(r))) merged.set(key(r), r);
    }
  }

  let rows = [...merged.values()];
  if (type) rows = rows.filter((r) => r.resource_type === type);
  return rows;
}

/** 检索建议（标题热词） */
export function suggestTitles(keyword, limit = 8) {
  const kw = String(keyword || '').trim();
  if (!kw) return [];
  const rows = db
    .prepare('SELECT DISTINCT resource_type, resource_id, title FROM search_index WHERE title LIKE ? LIMIT ?')
    .all(`%${kw}%`, limit * 3);
  const out = [];
  const cache = new Map();
  const tables = { document: 'documents', video: 'videos', package: 'packages' };
  for (const r of rows) {
    // 热词建议不得泄露隐藏内容标题：反查资源可见性，hidden 直接跳过。
    const key = `${r.resource_type}:${r.resource_id}`;
    let vis = cache.get(key);
    if (vis === undefined) {
      const table = tables[r.resource_type];
      vis = table
        ? db.prepare(`SELECT visibility FROM ${table} WHERE id = ? AND deleted_at IS NULL`).get(Number(r.resource_id))?.visibility ?? null
        : null;
      cache.set(key, vis);
    }
    if (vis === 'hidden') continue;
    out.push(r.title);
    if (out.length >= limit) break;
  }
  return out;
}
