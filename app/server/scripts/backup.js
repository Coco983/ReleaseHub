/**
 * Release Hub — 数据库热备份 / 恢复 / 完整性校验工具
 *
 * 用法：
 *   node scripts/backup.js                       # 默认备份（backup() API），保留 14 份
 *   node scripts/backup.js --method=vacuum       # 使用 VACUUM INTO 方式备份
 *   node scripts/backup.js --method=both         # 两种方式都做（用于交叉验证）
 *   node scripts/backup.js --keep=30             # 覆盖保留份数（默认 14）
 *   node scripts/backup.js --out=D:\backup        # 覆盖输出目录（默认 server/data/backup）
 *   node scripts/backup.js --storage              # 同时打包 data/storage（tar.gz）
 *   node scripts/backup.js --label=pre-release-1 # 给备份打上业务标签
 *
 * 退出码：0 = 成功；非 0 = 失败（CI 卡点用）
 *
 * 原理（SQLite WAL 模式下可在线备份，无需停服）：
 *   ① backup(db, path)  —— node:sqlite 内置在线备份 API，源库保持可读写；
 *   ② VACUUM INTO path —— 生成一致性快照，会自动 checkpoint WAL；
 *   两者都在备份后对产物执行 PRAGMA integrity_check，失败则删除产物并以非 0 退出。
 *
 * 备份产物命名：release-hub-<YYYYMMDD-HHmmss>[-<label>].db
 */

import { DatabaseSync, backup } from 'node:sqlite';
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = join(__dirname, '..');
const DATA_DIR = join(SERVER_ROOT, 'data');
const DB_PATH = process.env.RH_DB_PATH || join(DATA_DIR, 'release-hub.db');
const STORAGE_DIR = join(DATA_DIR, 'storage');

/* ---------------------------- 参数解析 ---------------------------- */
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};
const has = (name) => argv.includes(`--${name}`);

const METHOD = arg('method', 'backup');            // backup | vacuum | both
const KEEP = Math.max(1, Number(arg('keep', '14')) || 14);
const OUT_DIR = resolve(arg('out', join(DATA_DIR, 'backup')));
const LABEL = arg('label', '');
const WITH_STORAGE = has('storage');

/* ---------------------------- 工具函数 ---------------------------- */
function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function baseName() {
  return `release-hub-${stamp()}${LABEL ? `-${LABEL.replace(/[^\w.-]/g, '_')}` : ''}`;
}

function log(msg) { console.log(`[backup] ${msg}`); }
function die(msg, code = 1) { console.error(`[backup][FATAL] ${msg}`); process.exit(code); }

/** 对备份产物做完整性校验；不通过则删除产物并抛错 */
function verifyIntegrity(dbFile) {
  let db;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true });
    const row = db.prepare('PRAGMA integrity_check').get();
    const verdict = Object.values(row)[0];
    if (verdict !== 'ok') throw new Error(`integrity_check = ${verdict}`);
    // 关键表存在性校验（防止备份了一个空壳库）
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('users','products','documents','videos','packages')")
      .all()
      .map((r) => r.name);
    const missing = ['users', 'products', 'documents', 'videos', 'packages'].filter((t) => !tables.includes(t));
    if (missing.length) throw new Error(`备份缺少关键表: ${missing.join(', ')}`);
    const users = db.prepare('SELECT COUNT(*) c FROM users').get().c;
    db.close();
    return { ok: true, users };
  } catch (e) {
    try { db?.close(); } catch { /* ignore */ }
    try { unlinkSync(dbFile); } catch { /* ignore */ }
    throw new Error(`完整性校验失败，产物已删除: ${e.message}`);
  }
}

/* ------------------------- 备份实现 ------------------------- */
async function backupViaApi(target) {
  log(`方式① node:sqlite backup() → ${target}`);
  const src = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    await backup(src, target);
  } finally {
    src.close();
  }
  return target;
}

function backupViaVacuum(target) {
  log(`方式② VACUUM INTO → ${target}`);
  const src = new DatabaseSync(DB_PATH);
  try {
    // VACUUM INTO 要求目标文件不存在
    if (existsSync(target)) unlinkSync(target);
    src.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    src.exec(`VACUUM INTO '${target.replace(/'/g, "''")}';`);
  } finally {
    src.close();
  }
  return target;
}

/* ------------------------- 保留策略 ------------------------- */
function applyRetention() {
  if (!existsSync(OUT_DIR)) return;
  const files = readdirSync(OUT_DIR)
    .filter((f) => /^release-hub-.*\.db$/.test(f))
    .map((f) => {
      const full = join(OUT_DIR, f);
      return { f, full, mtime: statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);

  if (files.length <= KEEP) return;
  const expired = files.slice(KEEP);
  for (const e of expired) {
    unlinkSync(e.full);
    log(`已清理过期备份: ${e.f}`);
  }
  log(`保留策略生效：最新 ${KEEP} 份，已淘汰 ${expired.length} 份`);
}

/* ------------------------- storage 打包 ------------------------- */
function packStorage(tag) {
  if (!existsSync(STORAGE_DIR)) { log('storage 目录不存在，跳过'); return null; }
  const tarName = `storage-${tag}.tar.gz`;
  const tarPath = join(OUT_DIR, tarName);
  // Windows 自带 bsdtar（System32\tar.exe）支持 -czf；Git Bash 的 GNU tar 亦可
  execFileSync('tar', ['-czf', tarPath, '-C', DATA_DIR, 'storage'], { stdio: 'inherit' });
  log(`storage 已打包: ${tarPath}`);
  return tarPath;
}

/* ------------------------- 主流程 ------------------------- */
async function main() {
  if (!existsSync(DB_PATH)) die(`数据库文件不存在: ${DB_PATH}`);
  mkdirSync(OUT_DIR, { recursive: true });
  log(`源库: ${DB_PATH}`);
  log(`输出目录: ${OUT_DIR}`);
  log(`保留份数: ${KEEP}`);
  log(`备份方式: ${METHOD}`);

  const tag = baseName();
  const products = [];

  if (METHOD === 'backup' || METHOD === 'both') {
    const f = join(OUT_DIR, `${tag}-api.db`);
    await backupViaApi(f);
    const v = verifyIntegrity(f);
    log(`✅ backup() 备份校验通过（users=${v.users}）: ${f}`);
    products.push(f);
  }
  if (METHOD === 'vacuum' || METHOD === 'both') {
    const f = join(OUT_DIR, `${tag}-vacuum.db`);
    backupViaVacuum(f);
    const v = verifyIntegrity(f);
    log(`✅ VACUUM INTO 备份校验通过（users=${v.users}）: ${f}`);
    products.push(f);
  }
  if (METHOD === 'both' && products.length === 2) {
    const a = new DatabaseSync(products[0], { readOnly: true });
    const b = new DatabaseSync(products[1], { readOnly: true });
    const ta = a.prepare('SELECT COUNT(*) c FROM documents').get().c;
    const tb = b.prepare('SELECT COUNT(*) c FROM documents').get().c;
    a.close(); b.close();
    if (ta !== tb) die(`两种备份方式行数不一致（backup=${ta} / vacuum=${tb}），请人工核查`);
    log(`✅ 两种备份方式交叉验证一致（documents=${ta}）`);
  }

  if (WITH_STORAGE) packStorage(tag);

  applyRetention();

  const manifest = {
    at: new Date().toISOString(),
    source: DB_PATH,
    method: METHOD,
    label: LABEL || null,
    products: products.map((p) => ({ file: p, size: statSync(p).size })),
    keep: KEEP,
  };
  const mf = join(OUT_DIR, `${tag}.manifest.json`);
  mkdirSync(OUT_DIR, { recursive: true });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(mf, JSON.stringify(manifest, null, 2), 'utf8');
  log(`备份清单: ${mf}`);
  log('备份完成 ✅');
}

main().catch((e) => { console.error('[backup][ERROR]', e.message); process.exit(1); });
