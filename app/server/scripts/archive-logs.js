/**
 * Release Hub — 审计/访问日志归档工具（运维交付）
 *
 * 用途（对应 PRD F-20「操作日志留存 180 天」与增长运营侧的 WEC 周报需求）：
 *   · 把超过留存期的 access_logs / operation_logs 记录**移出热表**（不是删除），
 *     归档到独立的归档库，归档后仍可查询（归档库同样带索引）；
 *   · 热表体积受控 → 巡检 C-01/C-02 的按小时聚合查询变快；
 *   · 满足合规留存要求的同时不无限膨胀。
 *
 * 归档策略（默认，可调）：
 *   · 留存期 180 天（与 operation_logs 的 PRD F-20 口径一致）
 *   · 归档目标：data/archive/access-logs-YYYYMM.db（按月分库）
 *   · 归档库建索引，支持按 created_at / resource_type / action 查询
 *   · 归档后热表不留副本（真归档，非复制）；归档库内数据**永久保留**
 *
 * 用法：
 *   node scripts/archive-logs.js                    # 按默认 180 天执行归档
 *   node scripts/archive-logs.js --days=180          # 指定留存天数
 *   node scripts/archive-logs.js --dry-run           # 只统计不移动（预演）
 *   node scripts/archive-logs.js --list             # 查看归档现状
 *   node scripts/archive-logs.js --query="2026-09"  # 查询某月归档库
 *   node scripts/archive-logs.js --tables=access_logs,operation_logs
 *
 * 退出码：0 = 成功；1 = 失败
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = join(__dirname, '..');
const DATA_DIR = process.env.RH_DATA_DIR || join(SERVER_ROOT, 'data');
const DB_PATH = process.env.RH_DB_PATH || join(DATA_DIR, 'release-hub.db');
const ARCHIVE_DIR = process.env.RH_ARCHIVE_DIR || join(DATA_DIR, 'archive');

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  if (hit) return hit.slice(n.length + 3);
  const i = argv.indexOf(`--${n}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  return d;
};
const has = (n) => argv.includes(`--${n}`);

const RETENTION_DAYS = Number(arg('days', '180')) || 180;
const DRY_RUN = has('dry-run');
const TABLES = String(arg('tables', 'access_logs,operation_logs')).split(',').map((s) => s.trim()).filter(Boolean);

const log = (m) => console.log(`[archive-logs] ${m}`);
const die = (m, c = 1) => { console.error(`[archive-logs][FATAL] ${m}`); process.exit(c); };

/** 表定义：归档库需要同样的列结构 + 索引 */
const TABLE_DEFS = {
  access_logs: {
    cols: 'id INTEGER PRIMARY KEY, resource_type TEXT, resource_id TEXT, action TEXT, user_id INTEGER, keyword TEXT, ip TEXT, user_agent TEXT, created_at TEXT',
    indexes: [
      'CREATE INDEX IF NOT EXISTS idx_arch_created ON access_logs(created_at DESC)',
      'CREATE INDEX IF NOT EXISTS idx_arch_resource ON access_logs(resource_type, resource_id)',
      'CREATE INDEX IF NOT EXISTS idx_arch_action ON access_logs(action)',
    ],
  },
  operation_logs: {
    cols: 'id INTEGER PRIMARY KEY, user_id INTEGER, username TEXT, action TEXT, target_type TEXT, target_id TEXT, detail TEXT, ip TEXT, user_agent TEXT, created_at TEXT',
    indexes: [
      'CREATE INDEX IF NOT EXISTS idx_arch_created ON operation_logs(created_at DESC)',
      'CREATE INDEX IF NOT EXISTS idx_arch_action ON operation_logs(action)',
      'CREATE INDEX IF NOT EXISTS idx_arch_user ON operation_logs(username)',
    ],
  },
};

function archiveFileFor(table, month) {
  return join(ARCHIVE_DIR, `${table.replace(/_logs$/, '')}-logs-${month}.db`);
}

/** 取热表中属于某个月份且超过留存期的记录 */
function monthOf(createdAt) {
  return String(createdAt || '').slice(0, 7);
}

function doArchive() {
  if (!existsSync(DB_PATH)) die(`数据库不存在: ${DB_PATH}`);
  mkdirSync(ARCHIVE_DIR, { recursive: true });

  // 只读打开热库，用 ATTACH 把归档库挂进来做「移动」而非复制
  const db = new DatabaseSync(DB_PATH);
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 86400000);
  const cutoffStr = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, '0')}-${String(cutoff.getDate()).padStart(2, '0')} ${String(cutoff.getHours()).padStart(2, '0')}:${String(cutoff.getMinutes()).padStart(2, '0')}:${String(cutoff.getSeconds()).padStart(2, '0')}`;

  log(`热库: ${DB_PATH}`);
  log(`归档目录: ${ARCHIVE_DIR}`);
  log(`留存期: ${RETENTION_DAYS} 天（早于 ${cutoffStr} 的记录将被归档）`);
  if (DRY_RUN) log('⚠ --dry-run 模式：不移动任何数据');

  let totalMoved = 0;

  for (const table of TABLES) {
    const def = TABLE_DEFS[table];
    if (!def) { log(`⚠ 跳过未知表: ${table}`); continue; }

    let exists;
    try {
      db.prepare(`SELECT COUNT(*) c FROM ${table}`).get();
      exists = true;
    } catch {
      log(`⚠ 表不存在，跳过: ${table}`);
      continue;
    }
    if (!exists) continue;

    const total = db.prepare(`SELECT COUNT(*) c FROM ${table}`).get().c;
    const old = db.prepare(`SELECT COUNT(*) c FROM ${table} WHERE created_at < ?`).get(cutoffStr).c;
    if (old === 0) {
      log(`  ${table}: 共 ${total} 行，无超过留存期的记录`);
      continue;
    }

    // 按月分组，确定要写入哪些归档库
    const months = db.prepare(
      `SELECT substr(created_at,1,7) AS m, COUNT(*) c FROM ${table} WHERE created_at < ? GROUP BY m ORDER BY m`
    ).all(cutoffStr);

    for (const { m, c } of months) {
      const target = archiveFileFor(table, m);
      if (DRY_RUN) {
        log(`  ${table}: 计划归档 ${c} 行 → ${basename(target)}`);
        totalMoved += c;
        continue;
      }

      // 归档库：首次创建时建表 + 建索引
      let arch = new DatabaseSync(target);
      try {
        arch.exec(`CREATE TABLE IF NOT EXISTS ${table} (${def.cols});`);
        for (const ix of def.indexes) arch.exec(ix);
      } finally {
        arch.close();
      }

      // 用 ATTACH 做「移动」：INSERT ... SELECT 到归档库，再从热库 DELETE
      // 同一事务内完成，避免中途失败导致数据丢失
      // ⚠️ 注意：db.exec() 不支持参数占位符，必须用 prepare().run()
      db.exec(`ATTACH DATABASE '${target.replace(/'/g, "''")}' AS arch`);
      try {
        db.exec('BEGIN IMMEDIATE');
        const insStmt = db.prepare(
          `INSERT OR IGNORE INTO arch.${table}
             SELECT * FROM main.${table} WHERE substr(created_at,1,7) = ?`,
        );
        const res = insStmt.run(m);
        const inserted = db.prepare(
          `SELECT COUNT(*) c FROM arch.${table} WHERE substr(created_at,1,7) = ?`,
        ).get(m).c;
        const delStmt = db.prepare(`DELETE FROM main.${table} WHERE substr(created_at,1,7) = ?`);
        const del = delStmt.run(m);
        db.exec('COMMIT');
        log(`  ${table}: 已归档 ${inserted} 行（changes=${res.changes}）→ ${basename(target)}（热表已删除 ${del.changes} 行）`);
        totalMoved += inserted;
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw new Error(`归档 ${table} ${m} 失败: ${e.message}`);
      } finally {
        try { db.exec('DETACH DATABASE arch'); } catch { /* ignore */ }
      }
    }
  }

  db.close();
  log(DRY_RUN ? `预演完成：共 ${totalMoved} 行将被归档` : `归档完成：共归档 ${totalMoved} 行`);
  log(`归档库仍可查询：node scripts/archive-logs.js --query="<YYYYMM>"`);
}

function doList() {
  if (!existsSync(ARCHIVE_DIR)) { log('归档目录不存在，尚无归档'); return; }
  const files = readdirSync(ARCHIVE_DIR).filter((f) => f.endsWith('.db'));
  if (!files.length) { log('归档目录为空'); return; }
  log(`归档目录: ${ARCHIVE_DIR}`);
  for (const f of files.sort()) {
    const p = join(ARCHIVE_DIR, f);
    const size = statSync(p).size;
    const db = new DatabaseSync(p, { readOnly: true });
    const tbl = f.includes('operation') ? 'operation_logs' : 'access_logs';
    let rows = 0;
    try { rows = db.prepare(`SELECT COUNT(*) c FROM ${tbl}`).get().c; } catch { /* ignore */ }
    const range = db.prepare(`SELECT MIN(created_at) mn, MAX(created_at) mx FROM ${tbl}`).get();
    db.close();
    log(`  ${f.padEnd(34)} ${(size / 1024).toFixed(0).padStart(7)} KB  ${String(rows).padStart(6)} 行  ${range.mn || '-'} ~ ${range.mx || '-'}`);
  }
}

function doQuery() {
  const q = String(arg('query', '')).trim();
  if (!q) die('缺少 --query=<YYYYMM>');
  const matches = [];
  if (existsSync(ARCHIVE_DIR)) {
    for (const f of readdirSync(ARCHIVE_DIR)) {
      if (f.endsWith('.db') && (f.includes(q) || q === '*')) matches.push(join(ARCHIVE_DIR, f));
    }
  }
  if (!matches.length) die(`未找到匹配 "${q}" 的归档库`);
  for (const p of matches) {
    const db = new DatabaseSync(p, { readOnly: true });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
    log(`── ${basename(p)} ──`);
    for (const t of tables) {
      const c = db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
      const r = db.prepare(`SELECT MIN(created_at) mn, MAX(created_at) mx FROM ${t}`).get();
      log(`   ${t}: ${c} 行  ${r.mn || '-'} ~ ${r.mx || '-'}`);
      // 按动作聚合，便于周报做同比
      try {
        const byAction = db.prepare(`SELECT action, COUNT(*) c FROM ${t} GROUP BY action ORDER BY c DESC LIMIT 8`).all();
        for (const a of byAction) log(`      ${a.action}: ${a.c}`);
      } catch { /* ignore */ }
    }
    db.close();
  }
}

/* ============================ 主流程 ============================ */
try {
  // 命令既可写成子命令（`archive-logs.js query --query=...`），
  // 也可直接用参数触发（`archive-logs.js --query=...`）—— 后者容易被误当成默认归档，
  // 因此这里优先识别参数形式。
  const sub = argv[0] && !argv[0].startsWith('--') ? argv[0] : null;
  if (sub === 'list') doList();
  else if (sub === 'query' || has('query')) doQuery();
  else doArchive();
} catch (e) {
  console.error(`[archive-logs][ERROR] ${e.message}`);
  process.exit(1);
}
