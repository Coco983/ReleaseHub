/**
 * Release Hub — 服务守护启动器（运维交付，零外部依赖）
 *
 * 为什么需要它（基于本仓库真实现状）：
 *   · src/index.js 的请求日志只走 console.log → stdout，**没有任何落盘代码**，
 *     因此磁盘上没有日志文件，5xx 率 / P95 响应时间无法离线统计；
 *   · src/index.js **没有注册 SIGINT/SIGTERM 处理**，也没有自动重启机制，
 *     进程崩溃后不会自愈（技术方案 7.3 承诺「崩溃后 ≤30s 恢复服务」需由本脚本兑现）；
 *   · 本机无 PM2（实测 `npx pm2` 会尝试联网安装）、无 systemd、Windows 无 supervisor，
 *     故用 Node 内置 child_process 自建最小守护。
 *
 * 用法：
 *   node scripts/run-server.js                 # 前台运行（Ctrl+C 退出）
 *   node scripts/run-server.js --port=5178
 *   node scripts/run-server.js --daemon         # Windows 下不适用，仅保留参数兼容
 *   node scripts/run-server.js --no-restart    # 崩溃不自动重启（仅调试）
 *   node scripts/run-server.js --rotate-mb=64   # 单个日志文件上限 MB，超出即滚动（默认 64）
 *   node scripts/run-server.js --keep-days=14  # 日志保留天数（默认 14，对齐参考文件「应用日志 ≥14 天」）
 *
 * 日志落盘位置：data/logs/app-YYYY-MM-DD.log（monitor.js 的 A-03 检查直接解析该格式）
 *
 * 退出码：0 = 正常退出；1 = 启动失败。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, openSync, writeSync, renameSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = join(__dirname, '..');

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  if (hit) return hit.slice(n.length + 3);
  const i = argv.indexOf(`--${n}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  return d;
};
const has = (n) => argv.includes(`--${n}`);

const PORT = Number(arg('port', process.env.RH_PORT || 5178));
const DATA_DIR = process.env.RH_DATA_DIR || join(SERVER_ROOT, 'data');
const LOG_DIR = process.env.RH_LOG_DIR || join(DATA_DIR, 'logs');
const ROTATE_MB = Number(arg('rotate-mb', '64')) || 64;
const KEEP_DAYS = Number(arg('keep-days', '14')) || 14;
const RESTART = !has('no-restart');
const MAX_RESTART = Number(arg('max-restart', '10')) || 10;
const RESTART_DELAY_MS = Number(arg('restart-delay', '3000')) || 3000;

mkdirSync(LOG_DIR, { recursive: true });

const log = (m) => console.log(`[run-server] ${m}`);

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function currentLogFile() {
  return join(LOG_DIR, `app-${today()}.log`);
}

/** 超出 ROTATE_MB 则把当前文件改名归档（.1 / .2 …） */
function rotateIfNeeded(file) {
  try {
    const st = statSync(file);
    if (st.size < ROTATE_MB * 1024 * 1024) return;
    let i = 1;
    let target = `${file}.${i}`;
    while (existsSync(target)) {
      i += 1;
      target = `${file}.${i}`;
    }
    renameSync(file, target);
    log(`日志已滚动: ${file} → ${target}`);
  } catch {
    /* 文件可能尚未创建 */
  }
}

/** 清理超过 KEEP_DAYS 的日志文件 */
function cleanupOldLogs() {
  try {
    const files = readdirSync(LOG_DIR);
    const cutoff = Date.now() - KEEP_DAYS * 86400000;
    for (const f of files) {
      const p = join(LOG_DIR, f);
      try {
        if (statSync(p).mtimeMs < cutoff) {
          unlinkSync(p);
          log(`已清理过期日志: ${f}`);
        }
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

let child = null;
let stopping = false;
let restarts = 0;

/** 把子进程 stdout/stderr 同时写到终端与日志文件 */
function attachStreams(proc, file) {
  const fd = openSync(file, 'a');
  const tee = (chunk, isErr) => {
    try { writeSync(fd, chunk); } catch { /* ignore */ }
    if (isErr) process.stderr.write(chunk);
    else process.stdout.write(chunk);
  };
  proc.stdout.on('data', (c) => tee(c, false));
  proc.stderr.on('data', (c) => tee(c, true));
  proc.on('exit', () => { try { writeSync(fd, '\n'); } catch { /* ignore */ } });
}

function start() {
  const file = currentLogFile();
  rotateIfNeeded(file);
  cleanupOldLogs();

  log(`启动服务：node src/index.js（端口 ${PORT}）`);
  log(`日志落盘：${file}`);

  child = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER_ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  attachStreams(child, file);

  child.on('exit', (code, signal) => {
    if (stopping) { log('服务已停止'); return; }
    restarts += 1;
    log(`❌ 服务进程退出（code=${code} signal=${signal}），第 ${restarts} 次重启`);
    if (!RESTART) { log('--no-restart 已指定，不再重启'); process.exit(code ?? 1); }
    if (restarts > MAX_RESTART) {
      log(`❌ 连续重启超过 ${MAX_RESTART} 次，判定为启动失败，停止守护。请人工检查 data/logs/ 下的日志`);
      process.exit(1);
    }
    log(`${RESTART_DELAY_MS / 1000}s 后重启…`);
    setTimeout(start, RESTART_DELAY_MS);
  });

  child.on('error', (e) => {
    log(`❌ 启动失败：${e.message}`);
    process.exit(1);
  });
}

/* --------------------------- 优雅退出 --------------------------- */
function shutdown(sig) {
  if (stopping) return;
  stopping = true;
  log(`收到 ${sig}，正在停止子进程…`);
  if (child) {
    // src/index.js 未注册信号处理，直接 kill 可能丢数据；
    // 先尝试 SIGTERM，给 5s 宽限期，超时再 SIGKILL。
    child.kill('SIGTERM');
    setTimeout(() => { try { child?.kill('SIGKILL'); } catch { /* ignore */ } }, 5000);
  }
  setTimeout(() => process.exit(0), 5200);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

start();
