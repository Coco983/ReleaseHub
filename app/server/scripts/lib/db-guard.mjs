/**
 * 数据库写入守卫（DB Write Guard）
 * ---------------------------------------------------------------
 * 背景：R-06 / R-06b / R-11 三条风险同源 —— 带有写操作的脚本，
 * 在未显式指定隔离库时默认命中生产库 data/release-hub.db，
 * 造成基线数据被污染（压测文档、冒烟文档、access_logs 灌水、
 * download_count 被改写），进而让指标看板"稳定地说谎"。
 *
 * 核心原则：**约束必须在代码里强制，不能只写在注释里。**
 * 注释拦不住人 —— 实测证明「读完注释仍然踩坑」是常态。
 *
 * 规则：
 *   1. 凡具备写库能力的脚本，启动时必须通过本守卫；
 *   2. 目标库 == 生产库（data/release-hub.db）时，默认【拒绝执行】；
 *   3. 需要对生产库跑写操作时，必须显式设置 RH_ALLOW_PROD_WRITE=1；
 *   4. 拒绝时以退出码 3 结束，并打印可直接复制的正确命令。
 */
import { resolve, normalize, isAbsolute } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 生产库文件名（相对服务端根） */
const PROD_DB_REL = 'data/release-hub.db';

/** 解析本进程将要操作的数据库绝对路径 */
export function resolveDbPath(explicit) {
  const raw = explicit || process.env.RH_DB_PATH || PROD_DB_REL;
  return isAbsolute(raw) ? normalize(raw) : resolve(SERVER_ROOT, raw);
}

/** 是否为生产库 */
export function isProductionDb(dbPath) {
  const p = normalize(dbPath);
  const prod = resolve(SERVER_ROOT, PROD_DB_REL);
  return p === prod;
}

/** 是否显式放行了对生产库的写操作 */
function prodWriteAllowed() {
  return process.env.RH_ALLOW_PROD_WRITE === '1';
}

/**
 * 写入守卫。命中生产库且未显式放行 → 打印诊断并退出（码 3）。
 * @param {object} opts
 * @param {string} opts.scriptName 脚本名（用于提示）
 * @param {string} [opts.dbPath]   目标库路径（缺省取 RH_DB_PATH 或生产库）
 * @param {boolean} [opts.writes]  该脚本是否具备写库能力（读脚本可传 false 跳过）
 * @param {string[]} [opts.alsoTouches] 额外会被写入的目标描述（如 '远端 HTTP 接口'）
 */
export function assertWritableTarget({ scriptName, dbPath, writes = true, alsoTouches = [] }) {
  if (!writes) return { dbPath: resolveDbPath(dbPath), guarded: false };

  const target = resolveDbPath(dbPath);
  if (!isProductionDb(target)) {
    return { dbPath: target, guarded: false };
  }
  if (prodWriteAllowed()) {
    console.warn(
      `\x1b[33m⚠️  [DB 守卫] 已显式放行对生产库 ${target} 的写操作（RH_ALLOW_PROD_WRITE=1）。\x1b[0m\n` +
      `   写操作完成后建议执行 node src/seed.js 重置演示库，避免基线被污染。`
    );
    return { dbPath: target, guarded: true, forced: true };
  }

  const rel = target.replace(SERVER_ROOT, '.').replace(/\\/g, '/');
  console.error(
    `\n\x1b[31m╔══════════════════════════════════════════════════════════════╗\x1b[0m\n` +
    `\x1b[31m║  [DB 守卫] 已拒绝执行：目标库是生产库                          ║\x1b[0m\n` +
    `\x1b[31m╚══════════════════════════════════════════════════════════════╝\x1b[0m\n` +
    `  脚本      : ${scriptName}\n` +
    `  目标库    : ${target}\n` +
    (alsoTouches.length ? `  额外写入  : ${alsoTouches.join('、')}\n` : '') +
    `\n  \x1b[1m原因\x1b[0m：写操作落在生产库会污染基线数据，导致指标看板失真\n` +
    `        （压测文档、冒烟文档、access_logs 灌水、download_count 被改写）。\n\n` +
    `  \x1b[1m正确做法\x1b[0m（二选一）：\n` +
    `    \x1b[36m① 用隔离库跑\x1b[0m（推荐）：\n` +
    `       RH_DB_PATH=data/qa-suite.db node scripts/${scriptName}\n` +
    `       RH_DB_PATH=data/qa-suite.db PORT=5280 node src/index.js   # 服务端也要同库\n\n` +
    `    \x1b[36m② 确需对生产库跑\x1b[0m（会写入生产数据，谨慎）：\n` +
    `       RH_ALLOW_PROD_WRITE=1 node scripts/${scriptName}\n\n` +
    `  当前相对路径写法即等价于 ${rel}（生产库）→ 已拦截。\n`
  );
  process.exit(3);
}

/** 只读脚本用：确认库存在，不存在则提示 */
export function assertDbExists(dbPath) {
  const p = resolveDbPath(dbPath);
  if (!existsSync(p)) {
    console.error(`[DB 守卫] 数据库不存在：${p}\n  请先执行：node src/seed.js（或设置 RH_DB_PATH 指向已有库）`);
    process.exit(3);
  }
  return p;
}
