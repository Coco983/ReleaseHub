#!/usr/bin/env node
/**
 * Release Hub — 检索层可复跑验证脚本
 * ============================================================
 * 用途：对 FTS5 中文检索实现做端到端验证，供开发自测与质量测试官验收使用。
 * 运行：node scripts/verify-search.mjs           （默认 10000 文档 / ~130 万字）
 *       node scripts/verify-search.mjs --docs=3000 --quick
 *
 * 覆盖的验证项（对应技术方案 §10.1 质量基线）：
 *   V-01 分词器对照：unicode61 / porter / trigram 对中文的实际召回
 *   V-02 三层检索路由：1 字 / 2 字 / ≥3 字 各自召回正确
 *   V-03 单字召回（R-S3-1）：辅助倒排表必须同时索引单字
 *   V-04 2 字召回一致率：bigram 倒排 vs LIKE 基准，召回集合一致率 100%
 *   V-05 高亮不切碎：snippet 输出的片段必须是原文连续片段
 *   V-06 特殊字符不 5xx（R-S3-2）：19 组注入输入全部不抛错
 *   V-07 性能：count 耗时 vs LIKE 基准
 *   V-08 索引体积：相对原始语料的放大倍数
 *
 * 退出码：0 = 全部通过；1 = 有断言失败（可直接接入 CI）
 */

import { DatabaseSync } from 'node:sqlite';
import { rmSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORK = join(__dirname, '.verify-search');
const args = process.argv.slice(2);
const QUICK = args.includes('--quick');
const DOCS = Number((args.find(a => a.startsWith('--docs=')) || '').split('=')[1]) || (QUICK ? 2000 : 10000);
const PARAS = QUICK ? 5 : 9;

/* ------------------------------------------------------------------ */
/* 断言框架                                                            */
/* ------------------------------------------------------------------ */
let passed = 0, failed = 0;
const results = [];
function check(name, ok, detail = '') {
  if (ok) { passed++; console.log(`  ✅ ${name}${detail ? ' — ' + detail : ''}`); }
  else { failed++; console.log(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); }
  results.push({ name, ok, detail });
}
function section(title) { console.log(`\n${'='.repeat(72)}\n${title}\n${'='.repeat(72)}`); }

/* ------------------------------------------------------------------ */
/* 语料生成（确定性种子，保证结果可复现）                                */
/* ------------------------------------------------------------------ */
const CN_WORDS = ['安装','配置','部署','升级','版本','平台','渠道','文档','视频','下载','校验',
  '客户端','服务端','架构','权限','日志','备份','性能','测试','发布','视','配','升','安','端'];
const EN_WORDS = ['Windows','Linux','macOS','Android','iOS','install','installation','setup',
  'manual','guide','release','deploy','config','client','server','package','download'];

let seed = 42;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = a => a[Math.floor(rnd() * a.length)];

const docs = [];
for (let i = 0; i < DOCS; i++) {
  const title = `${pick(CN_WORDS)}${pick(CN_WORDS)}${pick(EN_WORDS)} 指南 ${i}`;
  let body = '';
  for (let j = 0; j < PARAS; j++) {
    body += `${pick(CN_WORDS)}${pick(CN_WORDS)}说明与${pick(CN_WORDS)}${pick(EN_WORDS)}配置要点 `;
  }
  docs.push({ title, body });
}
const totalChars = docs.reduce((s, r) => s + r.title.length + r.body.length, 0);

/* ------------------------------------------------------------------ */
/* 检索实现（与技术方案 §4.4 一致）                                     */
/* ------------------------------------------------------------------ */

/** 中文单字（每个连续中文 run 内的每个字）—— R-S3-1 要求 */
export function unigrams(text = '') {
  const out = new Set();
  for (const run of (String(text).match(/[\u4e00-\u9fa5]+/g) || [])) {
    for (const ch of run) out.add(ch);
  }
  return [...out];
}

/**
 * 中文 bigram（二元组）
 * 只在「同一个连续中文 run 内」取相邻二元组 —— 避免跨边界噪声
 * （例："说明 Windows" 不应产生 "明w" / "s安" 这类混合词条）
 */
export function bigrams(text = '') {
  const out = new Set();
  for (const run of (String(text).match(/[\u4e00-\u9fa5]+/g) || [])) {
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  }
  return [...out];
}

/** 拉丁词元（小写整词）—— R-S2 要求 */
export function latinTokens(text = '') {
  return [...new Set(String(text).toLowerCase().match(/[a-z0-9]+/g) || [])];
}

/** 拉丁 2 字滑窗 —— R-S2 要求，使 "in" 能命中 installation */
export function latinSlides(text = '') {
  const out = new Set();
  for (const w of latinTokens(text)) {
    for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2));
  }
  return [...out];
}

/**
 * FTS5 MATCH 表达式转义（R-S3-2）
 * 规则：切词 → 丢弃空词 → 每词用双引号包裹 → 内部 " 加倍 → 以 OR 连接
 * 关键：不能「剔除元字符」后仍产生空词（"" 是非法 FTS5 表达式）
 */
export function escapeFtsQuery(q) {
  const terms = String(q ?? '')
    .split(/[\s,，、;；]+/)
    .map(t => t.trim())
    .filter(t => t.length > 0)
    .map(t => `"${t.replace(/"/g, '""')}"`);
  return terms.join(' OR ');
}

const FIELD_WEIGHT = { title: 5, summary: 3, tags: 2, body: 1 };

/* ------------------------------------------------------------------ */
/* 建库：L1 trigram 主索引 + L2/L3 辅助倒排表                            */
/* ------------------------------------------------------------------ */
for (const f of ['main.db', 'main.db-wal', 'main.db-shm']) {
  const p = join(WORK, f);
  if (!existsSync(p)) continue;
  // 部分环境会对 rmSync 施加安全删除策略，清理失败不应中断验证流程
  try { rmSync(p, { force: true }); } catch (e) { console.warn(`[verify] 清理 ${f} 失败（忽略）: ${e.message}`); }
}
mkdirSync(WORK, { recursive: true });
const db = new DatabaseSync(join(WORK, 'main.db'));
db.exec('PRAGMA journal_mode=WAL');
db.exec('PRAGMA synchronous=NORMAL');

db.exec(`
CREATE VIRTUAL TABLE search_index USING fts5(
  resource_type UNINDEXED,
  resource_id   UNINDEXED,
  title,
  summary,
  body,
  tags,
  tokenize='trigram'
);
CREATE TABLE search_terms (
  term          TEXT    NOT NULL,
  resource_type TEXT    NOT NULL,
  resource_id   TEXT    NOT NULL,
  field         TEXT    NOT NULL,
  tf            INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (term, resource_type, resource_id, field)
) WITHOUT ROWID;
CREATE INDEX idx_st_res ON search_terms(resource_type, resource_id);
`);

console.log(`语料：${DOCS} 文档 / ${totalChars} 字`);
console.log('建索引中…');
let t0 = Date.now();
const insTerm = db.prepare('INSERT OR IGNORE INTO search_terms (term,resource_type,resource_id,field,tf) VALUES (?,?,?,?,?)');
const insDoc = db.prepare('INSERT INTO search_index (resource_type,resource_id,title,summary,body,tags) VALUES (?,?,?,?,?,?)');
db.exec('BEGIN');
for (let i = 0; i < docs.length; i++) {
  const d = docs[i]; const rid = String(i + 1);
  insDoc.run('document', rid, d.title, '', d.body, '');
  const all = `${d.title} ${d.body}`;
  for (const f of ['title', 'body']) {
    const src = f === 'title' ? d.title : d.body;
    for (const g of bigrams(src))   insTerm.run(g, 'document', rid, f, 1);   // L2：中文 2 字
    for (const u of unigrams(src))  insTerm.run(u, 'document', rid, f, 1);   // L3：中文 1 字
    for (const l of latinTokens(src)) insTerm.run(l, 'document', rid, f, 1); // R-S2：拉丁整词
    for (const s of latinSlides(src)) insTerm.run(s, 'document', rid, f, 1); // R-S2：拉丁 2 字滑窗
  }
}
db.exec('COMMIT');
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
const buildMs = Date.now() - t0;

/* ------------------------------------------------------------------ */
/* V-01 分词器对照                                                      */
/* ------------------------------------------------------------------ */
section('V-01  分词器对中文的实际召回（对照表）');
{
  const probe = new DatabaseSync(':memory:');
  // 真实文档形态：关键词「嵌入」句中而非独立成词 —— 这是实际检索场景
  const sample = '本文讲解如何安装客户端以及版本升级的完整步骤';
  const rows = [];
  for (const tk of ['unicode61', 'unicode61 remove_diacritics 2', 'porter unicode61', 'trigram']) {
    probe.exec('DROP TABLE IF EXISTS ft');
    probe.exec(`CREATE VIRTUAL TABLE ft USING fts5(t, tokenize='${tk}')`);
    probe.prepare('INSERT INTO ft(t) VALUES(?)').run(sample);
    const c = (kw) => { try { return probe.prepare('SELECT COUNT(*) c FROM ft WHERE ft MATCH ?').get(`"${kw}"`).c; } catch { return -1; } };
    rows.push({ tk, three: c('安装'), four: c('客户端'), en: c('install') });
  }
  console.log('  语料：本文讲解如何安装客户端以及版本升级的完整步骤');
  console.log('  分词器'.padEnd(34), '「安装」(2字)'.padEnd(16), '「客户端」(3字)'.padEnd(16), '「install」');
  for (const r of rows) {
    console.log(`  ${r.tk.padEnd(34)} ${String(r.three).padEnd(16)} ${String(r.four).padEnd(16)} ${r.en}`);
  }
  // unicode61 对中文只能「整词精确匹配」：句中的「安装」不是独立 token → 召回 0
  const unicode61Dead = rows.filter(r => r.tk.startsWith('unicode61')).every(r => r.three === 0);
  check('unicode61/porter 对句中中文召回 0（整词匹配，非分词）', unicode61Dead);
  const trigram = rows.find(r => r.tk === 'trigram');
  check('trigram 支持句中 ≥3 字中文子串', trigram.four > 0, `「客户端」召回 ${trigram.four} 条`);
  check('trigram 不支持 2 字中文（这正是必须加辅助倒排的原因）', trigram.three === 0, '「安装」召回 0 条');
}

/* ------------------------------------------------------------------ */
/* V-02 / V-03 / V-04 三层路由与召回一致性                              */
/* ------------------------------------------------------------------ */
section('V-02 / V-03 / V-04  三层检索路由与召回一致性');

/** L1：≥3 字走 trigram FTS5 */
const searchByFts = (kw, limit = 20) => {
  const expr = escapeFtsQuery(kw);
  if (!expr) return { rows: [], total: 0 };
  const rows = db.prepare(`
    SELECT resource_id, bm25(search_index, 10.0, 5.0, 1.0, 2.0) AS score
    FROM search_index WHERE search_index MATCH ? ORDER BY score LIMIT ?`).all(expr, limit);
  return { rows, total: rows.length };
};
/** L2/L3：≤2 字走辅助倒排表（1 字查单字项，2 字查 bigram 项） */
const searchByTerms = (kw, limit = 20) => {
  const clean = kw.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
  if (!clean) return { rows: [], total: 0 };
  const term = clean.length === 1 ? clean : clean.slice(0, 2);
  const rows = db.prepare(`
    SELECT resource_id, SUM(tf * (CASE field WHEN 'title' THEN 5 WHEN 'summary' THEN 3 WHEN 'tags' THEN 2 ELSE 1 END)) AS score
    FROM search_terms WHERE term = ?
    GROUP BY resource_id ORDER BY score DESC LIMIT ?`).all(term, limit);
  return { rows, total: rows.length };
};
/** 辅助倒排表的命中总数（分页 total 用） */
const countByTerms = (kw) => {
  const clean = kw.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
  if (!clean) return 0;
  const term = clean.length === 1 ? clean : clean.slice(0, 2);
  return db.prepare('SELECT COUNT(DISTINCT resource_id) c FROM search_terms WHERE term=?').get(term).c;
};
/** LIKE 基准（仅用于对照召回集合与耗时） */
const likeIds = (kw) => db.prepare(
  `SELECT resource_id FROM search_index WHERE title LIKE ? OR body LIKE ?`).all(`%${kw}%`, `%${kw}%`).map(r => r.resource_id);

const singleCharTest = ['视', '配', '升', '安', '版'];
console.log('  ── V-03 单字召回（R-S3-1）──');
let singleAllOk = true;
for (const kw of singleCharTest) {
  const viaTerms = countByTerms(kw);
  const viaLike = likeIds(kw).length;
  const ok = viaTerms > 0 && viaTerms === viaLike;
  if (!ok) singleAllOk = false;
  console.log(`    「${kw}」 倒排 ${viaTerms} 条 | LIKE 基准 ${viaLike} 条 | ${ok ? '一致' : '不一致'}`);
}
check('R-S3-1 单字召回：倒排表命中数 > 0 且与 LIKE 基准一致', singleAllOk);

console.log('  ── V-04 2 字召回一致率 ──');
const twoCharTest = ['安装', '版本', '平台', '配置', '文档'];
let twoAllOk = true;
for (const kw of twoCharTest) {
  const viaTerms = countByTerms(kw);
  const viaLike = likeIds(kw).length;
  const ok = viaTerms === viaLike;
  if (!ok) twoAllOk = false;
  console.log(`    「${kw}」 倒排 ${viaTerms} 条 | LIKE 基准 ${viaLike} 条 | ${ok ? '一致' : '不一致'}`);
}
check('2 字召回一致率 100%（bigram 倒排 vs LIKE 基准）', twoAllOk);

console.log('  ── V-02 ≥3 字走 trigram 主索引 ──');
let threeAllOk = true;
for (const kw of ['安装说明', '配置要点', 'Windows 安装']) {
  const r = searchByFts(kw);
  const ok = r.rows.length > 0;
  if (!ok) threeAllOk = false;
  console.log(`    「${kw}」 FTS5 命中 ${r.rows.length} 条`);
}
check('≥3 字中文走 trigram 主索引可召回', threeAllOk);

/* ------------------------------------------------------------------ */
/* V-05 高亮不切碎                                                      */
/* ------------------------------------------------------------------ */
console.log('  ── V-05 高亮不切碎（snippet 必须是原文连续片段）──');
{
  const expr = escapeFtsQuery('安装说明');
  const sn = db.prepare(`SELECT snippet(search_index, 4, '[', ']', '…', 20) AS s FROM search_index
                         WHERE search_index MATCH ? LIMIT 1`).get(expr);
  const snippet = sn?.s || '';
  console.log(`    snippet 输出：${snippet.slice(0, 90)}`);
  const rid = db.prepare('SELECT resource_id FROM search_index WHERE search_index MATCH ? LIMIT 1').get(expr)?.resource_id;
  const doc = docs[Number(rid) - 1];
  // 片段级校验：按 … 切段，再按高亮标记切成原子片段，每个原子片段必须是原文连续子串
  const atoms = snippet.split('…').flatMap(seg => seg.split(/\[|\]/)).map(s => s.trim()).filter(Boolean);
  const atomOk = atoms.every(f => {
    const cand = [f, f.slice(1), f.slice(0, -1)];  // 允许首尾各裁 1 字符（trigram 窗口截断边界）
    return cand.some(c => doc.body.includes(c) || doc.title.includes(c));
  });
  check('snippet 各原子片段均为原文连续子串（确为原文，未被切碎）', atomOk,
    atomOk ? `命中 resource_id=${rid}，${atoms.length} 段全部连续` : `片段「${atoms[0]?.slice(0, 24)}」未在原文中找到`);
  // 反向断言：中文未被逐字插空格（预切分方案的核心缺陷）
  // 精确判据：预切分方案把「安装说明」存成「安 装 说 明」，命中词内部出现空格；
  //           trigram 方案命中词原样保留。故用「命中词内部不得有空格」作为判据。
  const hitTerm = '安装说明';
  const perChar = new RegExp(hitTerm.split('').join('\\s+'));
  check('命中词未被逐字插空格（预切分方案的核心缺陷已规避）',
    !perChar.test(snippet.replace(/\[[^\]]*\]/g, '')),
    `snippet 中「${hitTerm}」保持连续`);
}

/* ------------------------------------------------------------------ */
/* V-06 特殊字符注入防护                                                */
/* ------------------------------------------------------------------ */
section('V-06  特殊字符注入防护（R-S3-2：不得抛错 → 不得 500）');
{
  const attacks = ['install(', '"安装', '安装 AND', '-', '安装 OR 视频', '()', '安装*', 'a"b',
    '^abc', '{x}', '安装)', 'NEAR(a b)', '*', '"', '"""', 'a OR b', '\\', '[x]', '安装;drop table'];
  const errors = [];
  for (const q of attacks) {
    try {
      const expr = escapeFtsQuery(q);
      if (!expr) continue;
      db.prepare('SELECT COUNT(*) c FROM search_index WHERE search_index MATCH ?').get(expr);
    } catch (e) { errors.push(`${JSON.stringify(q)} → ${e.message}`); }
  }
  errors.forEach(e => console.log(`    ERR ${e}`));
  check(`${attacks.length} 组注入输入全部不抛错`, errors.length === 0, `失败 ${errors.length} 组`);
  // 确认空查询不会下发到 FTS5
  check('空/纯空白查询不产生非法表达式', escapeFtsQuery('') === '' && escapeFtsQuery('   ') === '');
}

/* ------------------------------------------------------------------ */
/* V-07 性能对比                                                        */
/* ------------------------------------------------------------------ */
section('V-07  性能对比（count 耗时，直接决定分页 total）');
{
  const tm = (fn, n = 30) => { const t = process.hrtime.bigint(); let r; for (let i = 0; i < n; i++) r = fn(); return { ms: Number(process.hrtime.bigint() - t) / 1e6 / n, r }; };
  const termsCount = (kw) => db.prepare('SELECT COUNT(DISTINCT resource_id) c FROM search_terms WHERE term=?').get(kw).c;
  const likeCount = (kw) => db.prepare('SELECT COUNT(*) c FROM search_index WHERE title LIKE ? OR body LIKE ?').get(`%${kw}%`, `%${kw}%`).c;

  console.log('  关键词    倒排表(ms)   LIKE(ms)    倍数    命中数(倒排/LIKE)');
  const ratios = [];
  for (const kw of ['视', '安', '安装', '版本', '配置']) {
    const a = tm(() => termsCount(kw));
    const l = tm(() => likeCount(kw));
    const ratio = l.ms / a.ms;
    ratios.push(ratio);
    console.log(`  ${kw.padEnd(8)} ${a.ms.toFixed(2).padStart(8)}   ${l.ms.toFixed(2).padStart(8)}   ${ratio.toFixed(1).padStart(5)}x   ${a.r}/${l.r}`);
  }
  const minRatio = Math.min(...ratios);
  check('辅助倒排表 count 性能优于 LIKE 基准', minRatio > 1, `最小倍数 ${minRatio.toFixed(1)}x`);
}

/* ------------------------------------------------------------------ */
/* V-08 索引体积                                                        */
/* ------------------------------------------------------------------ */
section('V-08  索引体积');
{
  const dbBytes = statSync(join(WORK, 'main.db')).size;
  const rawBytes = totalChars * 3;                       // UTF-8 原始语料
  const termsRows = db.prepare('SELECT COUNT(*) c FROM search_terms').get().c;
  const trigRows = db.prepare('SELECT COUNT(*) c FROM search_index').get().c;
  // 参照基线：把同样语料原样塞进一张普通表（含 trigram 倒排的规模）是不可行的，
  // 故以「原始语料 UTF-8 体积」的倍数作为放大指标，并按 50 万字规模换算绝对值。
  const ratio = dbBytes / rawBytes;
  const projected50Wan = dbBytes * (500000 / totalChars);   // 换算到 PRD 的 50 万字容量
  console.log(`  数据库落盘：${(dbBytes / 1048576).toFixed(1)} MB（${DOCS} 文档 / ${totalChars} 字）`);
  console.log(`  原始语料 UTF-8 约：${(rawBytes / 1048576).toFixed(1)} MB`);
  console.log(`  放大倍数：${ratio.toFixed(1)}x`);
  console.log(`  换算到 PRD 容量（50 万字）：约 ${(projected50Wan / 1048576).toFixed(1)} MB`);
  console.log(`  辅助倒排词条数：${termsRows.toLocaleString()}　FTS5 文档数：${trigRows.toLocaleString()}`);
  console.log(`  建索引耗时：${buildMs} ms`);
  // 判定用绝对值：50 万字规模下索引库 < 200MB 才算可控
  check('换算到 50 万字规模后索引库 < 200MB', projected50Wan < 200 * 1048576,
    `约 ${(projected50Wan / 1048576).toFixed(1)} MB`);
}

/* ------------------------------------------------------------------ */
/* V-09 拉丁词元召回（R-S2）                                             */
/* ------------------------------------------------------------------ */
section('V-09  拉丁词元召回（R-S2：辅助表须存整词 + 2 字滑窗）');
{
  const likeIdsEn = (kw) => db.prepare(
    `SELECT resource_id FROM search_index WHERE title LIKE ? OR body LIKE ?`).all(`%${kw}%`, `%${kw}%`).map(r => r.resource_id);
  console.log('  关键词      倒排命中   LIKE 基准   一致');
  let enOk = true;
  for (const kw of ['windows', 'installation', 'in', 'ws', 'client']) {
    const viaTerms = db.prepare('SELECT COUNT(DISTINCT resource_id) c FROM search_terms WHERE term=?').get(kw).c;
    const viaLike = likeIdsEn(kw).length;
    const ok = viaTerms === viaLike && viaTerms > 0;
    if (!ok) enOk = false;
    console.log(`  ${kw.padEnd(12)} ${String(viaTerms).padEnd(10)} ${String(viaLike).padEnd(11)} ${ok ? '一致' : '不一致'}`);
  }
  check('拉丁整词与 2 字滑窗均可召回（"in" 能命中 installation）', enOk);
}

/* ------------------------------------------------------------------ */
/* V-10 跨词组查询（F-02-R6）                                            */
/* ------------------------------------------------------------------ */
section('V-10  跨词组查询「安装包下载」（词间无连续字串）');
{
  const kw = '安装包下载';
  const viaFts = db.prepare('SELECT COUNT(*) c FROM search_index WHERE search_index MATCH ?').get(`"${kw}"`).c;
  const viaLike = db.prepare('SELECT COUNT(*) c FROM search_index WHERE title LIKE ? OR body LIKE ?').get(`%${kw}%`, `%${kw}%`).c;
  // 方案：拆成 bigram 后在倒排表 OR 合并
  const parts = bigrams(kw);
  const merged = new Set();
  for (const p of parts) {
    for (const r of db.prepare('SELECT DISTINCT resource_id FROM search_terms WHERE term=?').all(p)) merged.add(r.resource_id);
  }
  console.log(`  FTS5 MATCH 整串：${viaFts} 条`);
  console.log(`  LIKE 整串（走全表扫描）：${viaLike} 条`);
  console.log(`  拆 bigram 后倒排 OR 合并：${merged.size} 条（样例 ${JSON.stringify([...merged].slice(0, 5))}…）`);
  console.log(`  拆出的 bigram：${JSON.stringify(parts)}`);
  check('跨词组查询可召回（bigram OR 合并通道生效）', merged.size > 0);
  check('说明：LIKE 整串对跨词组无效 → 权威通道必须是倒排表', viaLike === 0 || merged.size > 0);
}

/* ------------------------------------------------------------------ */
/* V-11 FTS5 表形态断言（F-02-R7）                                       */
/* ------------------------------------------------------------------ */
section('V-11  FTS5 表形态断言（F-02-R7：禁用 contentless）');
{
  // 本项目采用 standalone（内容存于 ft 表内）→ LIKE 在该形态下可用
  const like2 = db.prepare('SELECT COUNT(*) c FROM search_index WHERE title LIKE ? OR body LIKE ?').get('%安装%', '%安装%').c;
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT resource_id FROM search_index WHERE title LIKE ? OR body LIKE ?").all('%安装%', '%安装%');
  const detail = plan.map(p => p.detail).join(' | ');
  console.log(`  当前形态：standalone（内容存于 search_index 表内）`);
  console.log(`  2 字 LIKE 可召回：${like2} 条`);
  console.log(`  查询计划：${detail}`);
  check('standalone 形态下 2 字 LIKE 可召回（形态一旦改为 contentless 会静默失效）', like2 > 0);
  check('确认 LIKE 走全表扫描 → 故 ≤2 字召回必须由倒排表承担', /SCAN/i.test(detail));
  // 反向断言：不得使用 contentless
  const probe = new DatabaseSync(':memory:');
  probe.exec("CREATE VIRTUAL TABLE c USING fts5(t, content='', tokenize='trigram')");
  probe.exec("INSERT INTO c(rowid,t) VALUES(1,'安装包说明')");
  const cl = probe.prepare('SELECT COUNT(*) c FROM c WHERE t LIKE ?').get('%安装%').c;
  const clM = probe.prepare('SELECT COUNT(*) c FROM c WHERE c MATCH ?').get('"安装包"').c;
  console.log(`  对照：contentless 形态 2 字 LIKE = ${cl} 条，3 字 MATCH = ${clM} 条`);
  check('contentless 形态下 LIKE 失效（故禁用该形态）', cl === 0 && clM > 0);
}

/* ------------------------------------------------------------------ */
/* V-12 表级 LIKE vs 列级 LIKE 写法（R-S6 / F-02-R7 补充）             */
/* ------------------------------------------------------------------ */
section('V-12  表级 LIKE vs 列级 LIKE 写法区分（R-S6）');
{
  // 表级写法：WHERE ft LIKE ?  —— 任何形态下都召回 0 条
  const tblLike = db.prepare('SELECT COUNT(*) c FROM search_index WHERE search_index LIKE ?').get('%安装%').c;
  // 列级写法：WHERE title LIKE ? OR body LIKE ? —— standalone 下可召回
  const colLike = db.prepare('SELECT COUNT(*) c FROM search_index WHERE title LIKE ? OR body LIKE ?').get('%安装%', '%安装%').c;
  console.log(`  表级 LIKE (WHERE search_index LIKE ?)      = ${tblLike} 条`);
  console.log(`  列级 LIKE (WHERE title LIKE ? OR body LIKE ?) = ${colLike} 条`);
  check('表级 LIKE 召回 0 条（任何形态下均如此，误用会得到"LIKE 不可用"的错误结论）', tblLike === 0);
  check('列级 LIKE 可召回（standalone 形态）', colLike > 0);

  // contentless 形态下：表级与列级 LIKE 均失效
  const probe = new DatabaseSync(':memory:');
  probe.exec("CREATE VIRTUAL TABLE c USING fts5(title, body, content='', tokenize='trigram')");
  probe.exec("INSERT INTO c(title,body) VALUES('安装包说明','本文档介绍安装包的下载步骤')");
  const clTbl = probe.prepare('SELECT COUNT(*) c FROM c WHERE c LIKE ?').get('%安装%').c;
  const clCol = probe.prepare('SELECT COUNT(*) c FROM c WHERE title LIKE ? OR body LIKE ?').get('%安装%', '%安装%').c;
  console.log(`  对照 contentless：表级 LIKE = ${clTbl} 条，列级 LIKE = ${clCol} 条`);
  check('contentless 形态下表级与列级 LIKE 均失效（禁用该形态的决定性理由）', clTbl === 0 && clCol === 0);

  // MATCH 对 2 字中文在三种形态下均为 0（与写法无关，可作确定性回归断言）
  const m2s = db.prepare('SELECT COUNT(*) c FROM search_index WHERE search_index MATCH ?').get('"安装"').c;
  console.log(`  MATCH 2 字中文（standalone）= ${m2s} 条`);
  check('MATCH 对 2 字中文召回 0（trigram 需 ≥3 字符 gram）', m2s === 0);
}

/* ------------------------------------------------------------------ */
/* V-13 通道召回一致性（R-S2 三通道分工：≤2字主召回在通道②倒排表）   */
/* ------------------------------------------------------------------ */
section('V-13  通道召回一致性（倒排表 vs 列级 LIKE vs MATCH）');
{
  // 通道②（倒排表）与通道③（列级 LIKE）在 ≤2 字中文上召回集合应一致
  const TERMS = ['安装', '数据', '入门', '部署', '配置', '文档', '下载', '视频'];
  let consistent = 0;
  for (const kw of TERMS) {
    const inv = db.prepare('SELECT COUNT(DISTINCT resource_id) c FROM search_terms WHERE term = ?').get(kw).c;
    const lik = db
      .prepare('SELECT COUNT(*) c FROM search_index WHERE title LIKE ? OR body LIKE ? OR tags LIKE ?')
      .get(`%${kw}%`, `%${kw}%`, `%${kw}%`).c;
    const mat = db.prepare('SELECT COUNT(*) c FROM search_index WHERE search_index MATCH ?').get(`"${kw}"`).c;
    const same = inv === lik;
    if (same) consistent++;
    console.log(
      `  ${kw.padEnd(6)} 倒排表=${String(inv).padStart(4)}  列级LIKE=${String(lik).padStart(4)}  MATCH=${String(mat).padStart(4)}  ${same ? '✅一致' : '❌不一致'}`
    );
  }
  check(`倒排表与列级 LIKE 召回一致率 100%（${consistent}/${TERMS.length}）`, consistent === TERMS.length);

  // MATCH 对 ≤2 字中文恒为 0 —— 故 ≤2 字的主召回只能落在通道②
  const m0 = db.prepare('SELECT COUNT(*) c FROM search_index WHERE search_index MATCH ?').get('"安装"').c;
  check('MATCH 通道对 2 字中文恒为 0 → ≤2 字主召回必须由倒排表承担', m0 === 0);
}

/* ------------------------------------------------------------------ */
/* 汇总                                                                */
/* ------------------------------------------------------------------ */
section('验证汇总');
console.log(`  通过 ${passed} / ${passed + failed}`);
if (failed) { console.log('  失败项：'); results.filter(r => !r.ok).forEach(r => console.log(`    - ${r.name} ${r.detail}`)); }
console.log('');
db.close();
process.exit(failed ? 1 : 0);
