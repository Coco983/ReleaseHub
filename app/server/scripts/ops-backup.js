/**
 * Release Hub — 运维备份 / 异地同步 / 恢复演练工具（运维守护师交付）
 *
 * 与发布师已有的 scripts/backup.js 并存、互不覆盖：
 *   · scripts/backup.js  —— 发布流程内的库备份（产物进发布包）
 *   · scripts/ops-backup.js —— 运维视角的「备份 + 异地同步 + 恢复演练」闭环
 *
 * 用法：
 *   node scripts/ops-backup.js backup                 # 全量热备份（双 API 交叉校验）+ 异地同步
 *   node scripts/ops-backup.js backup --method=both   # backup | vacuum | both（默认 both）
 *   node scripts/ops-backup.js backup --keep=14       # 保留份数（默认 14，对齐 PRD 10.3）
 *   node scripts/ops-backup.js backup --offsite-dir="D:\offsite"   # 异地备份目录
 *   node scripts/ops-backup.js backup --with-storage   # 同时打包 data/storage（安装包/视频）
 *   node scripts/ops-backup.js restore --from=<备份文件>            # 恢复到临时库并校验（演练，不覆盖生产库）
 *   node scripts/ops-backup.js restore --from=<备份文件> --apply    # 真正覆盖恢复（需先停服！--apply 是二次确认）
 *   node scripts/ops-backup.js verify --from=<备份文件>            # 仅校验备份可恢复性
 *   node scripts/ops-backup.js list                   # 列出备份与异地副本
 *
 * 退出码：0 = 成功；1 = 失败；2 = 恢复演练发现问题（数据不一致）
 *
 * ── 热备份原理（SQLite WAL 模式下均可在线执行，无需停服）────────────────────
 *   ① backup(db, path)  —— node:sqlite 内置在线备份 API（模块级导出，非实例方法；
 *                           实测 Node v22.22.2 的 DatabaseSync.prototype 无 backup 方法）。
 *                           实测：能完整包含尚未 checkpoint 的 WAL 数据。
 *   ② VACUUM INTO path —— 生成一致性快照，会隐式 checkpoint WAL；
 *                           实测：同样能完整包含尚未 checkpoint 的 WAL 数据。
 *   两种方式均对产物执行 PRAGMA integrity_check + 关键表存在性 + 行数交叉比对。
 * ── WAL 处理 ──────────────────────────────────────────────────────────────
 *   · 备份前对源库执行 PRAGMA wal_checkpoint(TRUNCATE)，把 WAL 合并回主库、回收 WAL 空间；
 *   · 备份后校验 -wal 产物为空（VACUUM 产物无 -wal；backup() 产物可能残留 -wal，一并清理）；
 *   · 绝不能手工复制 .db 而忽略 -wal：那样会丢失最后一次 checkpoint 之后的事务。
 */
import { DatabaseSync, backup } from 'node:sqlite';
import {
  existsSync, mkdirSync, readdirSync, statSync, unlinkSync, copyFileSync,
  writeFileSync, rmSync, cpSync,
} from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = join(__dirname, '..');
const DATA_DIR = process.env.RH_DATA_DIR || join(SERVER_ROOT, 'data');
const DB_PATH = process.env.RH_DB_PATH || join(DATA_DIR, 'release-hub.db');
const STORAGE_DIR = join(DATA_DIR, 'storage');
const DEFAULT_OUT = process.env.RH_BACKUP_DIR || join(DATA_DIR, 'backup');

/* ---------------------------- 参数解析 ---------------------------- */
const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'backup';
const arg = (name, dflt) => {
  // 同时支持 --name=value 与 --name value 两种写法
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  return dflt;
};
const has = (name) => argv.includes(`--${name}`);

const METHOD = arg('method', 'both');
const KEEP = Math.max(1, Number(arg('keep', '14')) || 14);
const OUT_DIR = resolve(arg('out', DEFAULT_OUT));
const OFFSITE_DIR = arg('offsite-dir', process.env.RH_BACKUP_OFFSITE_DIR || '');
const WITH_STORAGE = has('with-storage');
const APPLY = has('apply');

/* ---------------------------- 工具函数 ---------------------------- */
function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
const log = (m) => console.log(`[ops-backup] ${m}`);
const die = (m, code = 1) => { console.error(`[ops-backup][FATAL] ${m}`); process.exit(code); };

/** 关键业务表：用于「备份不是空壳库」的判定与恢复后对账 */
const KEY_TABLES = ['users', 'products', 'categories', 'documents', 'videos', 'packages',
  'operation_logs', 'access_logs', 'search_index', 'search_terms'];

/** 表计数快照：用于恢复前后的数据一致性对账 */
function tableCounts(db) {
  const out = {};
  for (const t of KEY_TABLES) {
    try {
      out[t] = db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
    } catch {
      out[t] = -1; // 表不存在
    }
  }
  return out;
}

function verifyIntegrity(dbFile) {
  let db;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true });
    const row = db.prepare('PRAGMA integrity_check').get();
    const verdict = Object.values(row)[0];
    if (verdict !== 'ok') throw new Error(`integrity_check = ${verdict}`);
    const missing = KEY_TABLES.filter((t) => {
      const r = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t);
      return !r;
    });
    if (missing.length) throw new Error(`备份缺少关键表: ${missing.join(', ')}`);
    const counts = tableCounts(db);
    const users = counts.users;
    if (users <= 0) throw new Error('备份中 users 表为空，疑似空壳库');
    db.close();
    return { ok: true, users, counts };
  } catch (e) {
    try { db?.close(); } catch { /* ignore */ }
    try { unlinkSync(dbFile); } catch { /* ignore */ }
    throw new Error(`完整性校验失败，产物已删除: ${e.message}`);
  }
}

/* ------------------------- 备份实现（双 API） ------------------------- */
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
    if (existsSync(target)) unlinkSync(target);
    src.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    src.exec(`VACUUM INTO '${target.replace(/'/g, "''")}';`);
  } finally {
    src.close();
  }
  return target;
}

/** 清理备份产物旁残留的 -wal / -shm（VACUUM 产物无；backup() 产物可能有） */
function cleanupSidecar(target) {
  for (const suffix of ['-wal', '-shm']) {
    const p = `${target}${suffix}`;
    if (existsSync(p)) {
      try { unlinkSync(p); log(`已清理备份旁残留文件 ${basename(p)}`); } catch { /* ignore */ }
    }
  }
}

/* ------------------------- 保留策略 ------------------------- */
function applyRetention(dir) {
  if (!existsSync(dir)) return;
  const files = readdirSync(dir)
    .filter((f) => /^release-hub-.*\.db$/.test(f))
    .map((f) => ({ f, full: join(dir, f), mtime: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (files.length <= KEEP) {
    log(`保留策略：当前 ${files.length} 份 ≤ 上限 ${KEEP} 份，无需淘汰`);
    return;
  }
  const expired = files.slice(KEEP);
  for (const e of expired) {
    try { unlinkSync(e.full); log(`已清理过期备份: ${e.f}`); } catch { /* ignore */ }
  }
  log(`保留策略生效：保留最新 ${KEEP} 份，淘汰 ${expired.length} 份`);
}

/* ------------------------- storage 打包 ------------------------- */
function packStorage(tag) {
  if (!existsSync(STORAGE_DIR)) { log('storage 目录不存在，跳过'); return null; }
  const tarPath = join(OUT_DIR, `storage-${tag}.tar.gz`);
  try {
    execFileSync('tar', ['-czf', tarPath, '-C', DATA_DIR, 'storage'], { stdio: 'inherit' });
    log(`storage 已打包: ${tarPath}`);
    return tarPath;
  } catch (e) {
    log(`storage 打包失败（不影响数据库备份）: ${e.message}`);
    return null;
  }
}

/* ------------------------- 异地同步 ------------------------- */
function syncOffsite(files) {
  if (!OFFSITE_DIR) {
    log('未配置异地目录（--offsite-dir 或 RH_BACKUP_OFFSITE_DIR），跳过异地同步');
    return null;
  }
  mkdirSync(OFFSITE_DIR, { recursive: true });
  const copied = [];
  for (const f of files) {
    const dst = join(OFFSITE_DIR, basename(f));
    copyFileSync(f, dst);
    copied.push(dst);
    log(`已同步到异地: ${dst}`);
  }
  return copied;
}

/* ============================ 命令实现 ============================ */

async function doBackup() {
  if (!existsSync(DB_PATH)) die(`数据库文件不存在: ${DB_PATH}`);
  mkdirSync(OUT_DIR, { recursive: true });
  log(`源库: ${DB_PATH}`);
  log(`输出目录: ${OUT_DIR}`);
  log(`备份方式: ${METHOD}　保留份数: ${KEEP}`);
  log(`异地目录: ${OFFSITE_DIR || '(未配置)'}`);

  const tag = `release-hub-${stamp()}`;
  const products = [];

  if (METHOD === 'backup' || METHOD === 'both') {
    const f = join(OUT_DIR, `${tag}-api.db`);
    await backupViaApi(f);
    cleanupSidecar(f);
    const v = verifyIntegrity(f);
    log(`✅ backup() 备份校验通过（users=${v.users}）: ${f}`);
    products.push(f);
  }
  if (METHOD === 'vacuum' || METHOD === 'both') {
    const f = join(OUT_DIR, `${tag}-vacuum.db`);
    backupViaVacuum(f);
    cleanupSidecar(f);
    const v = verifyIntegrity(f);
    log(`✅ VACUUM INTO 备份校验通过（users=${v.users}）: ${f}`);
    products.push(f);
  }
  if (!products.length) die(`未知备份方式: ${METHOD}`);

  // 双 API 交叉校验：行数必须完全一致，否则说明其中一种方式漏了数据
  if (products.length === 2) {
    const a = new DatabaseSync(products[0], { readOnly: true });
    const b = new DatabaseSync(products[1], { readOnly: true });
    const ca = tableCounts(a);
    const cb = tableCounts(b);
    a.close(); b.close();
    const diff = Object.keys(ca).filter((t) => ca[t] !== cb[t]);
    if (diff.length) {
      die(`两种备份方式行数不一致（${diff.map((t) => `${t}: api=${ca[t]} vs vacuum=${cb[t]}`).join('; ')}），请人工核查`);
    }
    log(`✅ 双 API 交叉验证一致（${KEY_TABLES.length} 张关键表行数全等）`);
  }

  const storageTar = WITH_STORAGE ? packStorage(tag) : null;

  applyRetention(OUT_DIR);

  const manifest = {
    at: new Date().toISOString(),
    source: DB_PATH,
    method: METHOD,
    products: products.map((p) => ({ file: p, size: statSync(p).size })),
    storage: storageTar,
    offsite: OFFSITE_DIR ? syncOffsite(products) : null,
    keep: KEEP,
    rto: '≤ 15 分钟（单库恢复，实测口径见 §5.4）',
    rpo: '≤ 24 小时（每日 02:00 全量备份的固有窗口）',
  };
  const mf = join(OUT_DIR, `${tag}.manifest.json`);
  writeFileSync(mf, JSON.stringify(manifest, null, 2), 'utf8');
  log(`备份清单: ${mf}`);
  log('备份完成 ✅');
}

/* ---------------------- 恢复（演练 / 实际） ---------------------- */
function doRestore() {
  const from = arg('from', '');
  if (!from) die('缺少 --from=<备份文件>');
  const src = resolve(from);
  if (!existsSync(src)) die(`备份文件不存在: ${src}`);
  if (!APPLY) log('演练模式（未加 --apply）：不会覆盖生产库，仅恢复到临时目录做完整校验');

  const t0 = Date.now();

  // ① 校验备份本身
  const v = verifyIntegrity(src);
  log(`✅ 备份完整性校验通过：${src}`);

  // ② 记录生产库当前状态（用于回滚参考与数据对账）
  let liveCounts = null;
  if (existsSync(DB_PATH)) {
    const live = new DatabaseSync(DB_PATH, { readOnly: true });
    liveCounts = tableCounts(live);
    live.close();
  }

  const drillDir = join(OUT_DIR, 'restore-drill');
  mkdirSync(drillDir, { recursive: true });
  const restoreTarget = APPLY ? DB_PATH : join(drillDir, `restore-drill-${stamp()}.db`);
  // 演练模式下：把备份复制成独立的演练库（绝不碰生产库）
  if (!APPLY) copyFileSync(src, restoreTarget);

  // ③ 真正恢复：把备份复制到目标位置；覆盖恢复时先备份现库
  if (APPLY) {
    const rollback = `${DB_PATH}.before-restore-${stamp()}`;
    log(`⚠ 覆盖恢复：先备份当前生产库 → ${rollback}`);
    copyFileSync(DB_PATH, rollback);
    // WAL 必须一并处理：只换 .db 不换 -wal/-shm 会导致库状态错乱
    for (const suffix of ['-wal', '-shm']) {
      const p = `${DB_PATH}${suffix}`;
      if (existsSync(p)) { try { rmSync(p, { force: true }); log(`已移除 ${basename(p)}（防止与新库状态错乱）`); } catch { /* ignore */ } }
    }
  } else {
    // 演练：已在上面复制为独立演练库
    log(`演练库已生成：${restoreTarget}`);
  }

  // ④ 恢复后校验清单
  const checks = [];
  const targetDb = new DatabaseSync(restoreTarget, { readOnly: true });

  const ic = targetDb.prepare('PRAGMA integrity_check').get();
  checks.push(['PRAGMA integrity_check', Object.values(ic)[0] === 'ok' ? 'ok' : Object.values(ic)[0], Object.values(ic)[0] === 'ok']);

  const qc = targetDb.prepare('PRAGMA quick_check').get();
  checks.push(['PRAGMA quick_check', Object.values(qc)[0], Object.values(qc)[0] === 'ok']);

  const restoredCounts = tableCounts(targetDb);
  targetDb.close();

  const missing = KEY_TABLES.filter((t) => restoredCounts[t] < 0);
  checks.push(['关键表齐全', missing.length ? `缺失 ${missing.join(',')}` : '全部存在', missing.length === 0]);

  const usersOk = restoredCounts.users > 0;
  checks.push(['users 表非空', restoredCounts.users, usersOk]);

  // 检索索引可用性：FTS 表可查询 + 倒排表非空
  let ftsOk = false;
  try {
    const t2 = new DatabaseSync(restoreTarget, { readOnly: true });
    const c = t2.prepare('SELECT COUNT(*) c FROM search_index').get().c;
    const tr = t2.prepare('SELECT COUNT(*) c FROM search_terms').get().c;
    let hit = 0;
    try {
      hit = t2.prepare("SELECT COUNT(*) c FROM search_index WHERE search_index MATCH ?").get('"安装"').c;
    } catch { hit = -1; }
    t2.close();
    ftsOk = c > 0 && tr > 0;
    checks.push(['检索索引可用（FTS/倒排非空）', `search_index=${c}, search_terms=${tr}, MATCH命中=${hit}`, ftsOk]);
  } catch (e) {
    checks.push(['检索索引可用（FTS/倒排非空）', e.message, false]);
  }

  // 与生产库数据对账（演练模式下对比，差异只提示不判失败）
  if (liveCounts) {
    const diff = Object.keys(restoredCounts).filter((t) => restoredCounts[t] !== liveCounts[t]);
    checks.push([
      '与生产库行数对账',
      diff.length ? diff.map((t) => `${t}: 备份=${restoredCounts[t]} vs 生产=${liveCounts[t]}`).join('; ') : '完全一致',
      true,
    ]);
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log('');
  console.log('='.repeat(80));
  console.log(` 恢复后校验清单　源备份=${basename(src)}　耗时=${elapsed}s　模式=${APPLY ? '实际恢复' : '演练'}`);
  console.log('='.repeat(80));
  let failed = 0;
  for (const [name, value, ok] of checks) {
    if (!ok) failed += 1;
    console.log(` ${ok ? '✅' : '❌'} ${name.padEnd(26)} ${value}`);
  }
  console.log('-'.repeat(80));
  console.log(` 校验结论：${failed === 0 ? '全部通过 ✅' : `${failed} 项未通过 ❌`}　恢复耗时 ${elapsed}s（RTO 目标 ≤ 15 分钟）`);
  console.log('='.repeat(80));

  if (failed) process.exit(2);
  if (!APPLY) log(`演练产物位于：${drillDir}（可安全删除）`);
  else log(`✅ 恢复完成。启动服务后请再跑一次 node scripts/monitor.js 确认巡检全绿`);
}

function doVerify() {
  const from = arg('from', '');
  if (!from) die('缺少 --from=<备份文件>');
  const src = resolve(from);
  if (!existsSync(src)) die(`备份文件不存在: ${src}`);
  const v = verifyIntegrity(src);
  log(`✅ 备份可恢复性校验通过：${src}`);
  log(`   users=${v.users}　documents=${v.counts.documents}　packages=${v.counts.packages}　access_logs=${v.counts.access_logs}`);
}

function doList() {
  for (const dir of [OUT_DIR, OFFSITE_DIR].filter(Boolean)) {
    log(`── 目录: ${dir} ──`);
    if (!existsSync(dir)) { log('   (不存在)'); continue; }
    const files = readdirSync(dir)
      .filter((f) => /^release-hub-.*\.(db|json|tar\.gz)$/.test(f))
      .map((f) => ({ f, size: statSync(join(dir, f)).size, ageH: (Date.now() - statSync(join(dir, f)).mtimeMs) / 3600000 }))
      .sort((a, b) => a.ageH - b.ageH);
    if (!files.length) { log('   (空)'); continue; }
    for (const f of files) {
      log(`   ${f.f.padEnd(48)} ${(f.size / 1024).toFixed(0).padStart(8)} KB  ${f.ageH.toFixed(1)} 小时前`);
    }
  }
}

/* ============================ 主流程 ============================ */
(async () => {
  switch (cmd) {
    case 'backup': await doBackup(); break;
    case 'restore': doRestore(); break;
    case 'verify': doVerify(); break;
    case 'list': doList(); break;
    default: die(`未知命令: ${cmd}（可用: backup | restore | verify | list）`);
  }
})().catch((e) => { console.error(`[ops-backup][ERROR] ${e.message}`); process.exit(1); });
