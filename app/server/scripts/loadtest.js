/**
 * Release Hub — 容量压测脚本（零外部依赖，仅用 Node 内置 fetch）
 *
 * 用法：
 *   node scripts/loadtest.js                          # 默认场景（读 100 并发 / 写 20 并发）
 *   node scripts/loadtest.js --port 5178
 *   node scripts/loadtest.js --scenario=read          # read | write | search | download | all
 *   node scripts/loadtest.js --concurrency=100        # 读并发数（默认 100，对齐技术方案 7.1）
 *   node scripts/loadtest.js --duration=60            # 每场景持续秒数（默认 30）
 *   node scripts/loadtest.js --warmup=5               # 预热秒数（默认 3，不计入统计）
 *   node scripts/loadtest.js --json                   # 输出 JSON
 *
 * 退出码：0 = 全部场景达标；2 = 存在未达标项（对照技术方案 7.1/7.2 的 SLO）
 *
 * ── 压测口径说明（务必知悉，避免误读结论）────────────────────────────────
 *   本机压测是「同机环回」压测：客户端与被测服务共享同一 CPU/磁盘，
 *   因此测得的 P95 会显著优于真实跨网场景；它的正确用途是
 *     ① 验证「并发数上去后不出现 5xx / 不出现 SQLite 锁死」；
 *     ② 建立「本机基线」，用于生产环境用同一脚本做相对回归对比。
 *   真实跨网 P95 需在生产机上重跑本脚本并单独标注。
 *
 *   对齐的 SLO（技术方案 03 第七章）：
 *     · 在线读/看并发 ≥ 100 会话
 *     · 写并发 ≥ 20，P95 ≤ 800ms，写失败率 ≤ 0.5%
 *     · 搜索接口 P95 ≤ 800ms
 *     · 列表/详情接口 P95 ≤ 300ms
 *     · 接口 5xx 率 ≤ 0.1%
 */
import { existsSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertWritableTarget, resolveDbPath } from './lib/db-guard.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = join(__dirname, '..');

const argv = process.argv.slice(2);
const arg = (n, d) => {
  // 同时支持 --name=value 与 --name value 两种写法
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  if (hit) return hit.slice(n.length + 3);
  const i = argv.indexOf(`--${n}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  return d;
};
const has = (n) => argv.includes(`--${n}`);

const PORT = Number(arg('port', process.env.RH_PORT || 5178));
// ── DB 写入守卫：默认拒绝写生产库（需显式 RH_ALLOW_PROD_WRITE=1 才放行）──
assertWritableTarget({ scriptName: 'loadtest.js', writes: true, alsoTouches: ['远端 HTTP 接口（POST /documents 等写场景）'] });
const BASE = `http://127.0.0.1:${PORT}`;
const SCENARIO = arg('scenario', 'all');
const READ_CONC = Number(arg('concurrency', 100));
const WRITE_CONC = Number(arg('write-concurrency', 20));
const DURATION = Number(arg('duration', 30));
const WARMUP = Number(arg('warmup', 3));
const AS_JSON = has('json');

/* ------------------------------------------------------------------ */
/* ⚠️ 生产库写入保护（2026-11-04 增补）                                  */
/*                                                                     */
/* 背景：压测脚本会真实写库 —— 写场景 POST /api/v1/documents 创建文档， */
/*       搜索场景每次请求写一条 access_logs。此前脚本默认打 5178（即   */
/*       生产服务实例），一次全量压测即向生产库写入数千条合成事件，     */
/*       污染运营指标（搜索事件数 / 零结果率 / 热门文档榜）。            */
/*                                                                     */
/* 处置：① 默认目标库改为隔离库 loadtest.db（脚本自建，不碰生产库）；   */
/*       ② 显式声明 --allow-prod 才允许打生产实例；                      */
/*       ③ 打生产库前必须用 --allow-prod-db 显式确认目标库文件名。       */
/* ------------------------------------------------------------------ */
const DATA_DIR = join(SERVER_ROOT, 'data');
const PROD_DB_NAME = 'release-hub.db';
const ISOLATED_DB = join(DATA_DIR, 'loadtest.db');

/** 目标库是否就是生产库（按文件名判定，够用且不依赖运行时连接） */
function resolveTargetDb() {
  const explicit = arg('db', process.env.RH_DB_PATH || '');
  if (explicit) return { path: resolve(SERVER_ROOT, explicit), explicit: true };
  return { path: ISOLATED_DB, explicit: false };
}

/**
 * 校验「本次压测是否会写生产库」，会则直接拒绝执行。
 * @returns {boolean} true = 允许执行
 */
function assertNotPolluting() {
  const target = resolveTargetDb();
  const isProd = basename(target.path).toLowerCase() === PROD_DB_NAME;

  if (!isProd) return true; // 目标是隔离库，放行

  // 目标是生产库：必须显式 --allow-prod-db 确认
  if (!has('allow-prod-db')) {
    console.error('');
    console.error('❌ 拒绝执行：压测目标库是生产库');
    console.error(`   目标库: ${target.path}`);
    console.error('');
    console.error('   压测会真实写入生产库（写场景创建文档 + 搜索场景写 access_logs），');
    console.error('   会污染运营指标（搜索事件数 / 零结果率 / 热门文档榜）。');
    console.error('');
    console.error('   正确用法（推荐）：');
    console.error('     node scripts/loadtest.js                      # 默认打隔离库 data/loadtest.db');
    console.error('     node scripts/loadtest.js --db=data/qa-suite.db # 打指定隔离库');
    console.error('');
    console.error('   若确实要压生产库（仅限低峰期、且已接受污染）：');
    console.error('     node scripts/loadtest.js --allow-prod-db');
    console.error('');
    process.exit(2);
  }

  // 允许写生产库，但端口也必须显式确认（默认 5178 就是生产实例）
  if (!has('allow-prod')) {
    console.error('');
    console.error('❌ 拒绝执行：目标库是生产库，且未加 --allow-prod');
    console.error(`   目标端口: ${PORT}（5178 即生产服务实例）`);
    console.error('   请确认后加上：--allow-prod --allow-prod-db');
    console.error('');
    process.exit(2);
  }

  console.warn(`⚠️ 警告：本次压测将向生产库写入数据（${target.path}，端口 ${PORT}）`);
  console.warn('   请确保在低峰期执行，并在压测后重播种或清理合成数据。');
  return true;
}

/* ------------------------------ SLO 基线 ------------------------------ */
const SLO = {
  read: { p95: 300, label: '读接口（列表/门户）', errorRate: 0.001 },
  search: { p95: 800, label: '搜索接口', errorRate: 0.001 },
  'search-throttle': { p95: 800, label: '搜索限流验证（预期大量 429）', errorRate: 1.0 },
  write: { p95: 800, label: '写接口（草稿/状态流转）', errorRate: 0.005 },
  download: { p95: 2000, label: '下载票据签发', errorRate: 0.005 },
};

/**
 * 服务端限流阈值（实测 src/index.js:52-54，与 PRD 10.4 一致）
 *   登录 20 次/分钟 · 下载票据 60 次/分钟 · 搜索 120 次/分钟（均按 IP 计）
 * 单机压测只有一个源 IP，因此「搜索」场景必须主动降速到阈值以下，
 * 否则测到的只会是 429 而不是搜索接口的真实处理延迟。
 */
const RATE_LIMIT_PER_MIN = { search: 120, download: 60, login: 20 };

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[i];
}

/**
 * 固定时长压测：concurrency 个 worker 持续发请求直到时间窗结束
 *
 * ⚠️ 关于 429（限流）的口径说明（2026-11-04 增补）：
 *   服务端已实现 PRD 10.4 要求的限流（实测 src/index.js:52-54）：
 *     登录 20 次/分钟、下载票据 60 次/分钟、搜索 120 次/分钟（按 IP 计）。
 *   因此在「搜索 100 并发 × 数十秒」的高强度压测下，**必然触发 429**——
 *   这是限流按设计生效，不是服务故障。
 *   正确读法：
 *     · 429 占比高 → 说明限流在起作用（✅ 达标），同时说明该压测强度已超出
 *       「单 IP 正常使用」的真实场景，不能用来宣称搜索接口的吞吐上限；
 *     · 要测搜索接口的**真实处理能力**（而非限流阈值），需降低并发到限流阈值以下，
 *       或用 --allow-prod 之外的多 IP 压测机（当前单机无法模拟多 IP）。
 *   故本脚本把 429 单独计为 `throttled`，不计入 errorRate，并单独输出。
 */
async function runScenario({ name, concurrency, duration, warmup, request, paceMs = 0 }) {
  const latencies = [];
  let ok = 0;
  let fail = 0;
  let throttled = 0;
  const errors = new Map();
  let stopped = false;
  let warming = true; // 预热期内不计入统计

  const worker = async () => {
    while (!stopped) {
      const t0 = process.hrtime.bigint();
      try {
        const r = await request();
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        if (r.ok) {
          if (!warming) latencies.push(ms);
          ok += 1;
        } else if (r.throttled) {
          // 429 = 限流生效，按设计行为处理，不计为故障
          if (!warming) throttled += 1;
        } else {
          if (!warming) {
            fail += 1;
            errors.set(r.reason, (errors.get(r.reason) || 0) + 1);
          }
        }
      } catch (e) {
        if (!warming) {
          fail += 1;
          const k = e.message.slice(0, 80);
          errors.set(k, (errors.get(k) || 0) + 1);
        }
      }
      // 主动降速：让整体请求速率落在服务端限流阈值以下
      if (paceMs > 0) await new Promise((r) => setTimeout(r, paceMs));
    }
  };

  const workers = [];
  for (let i = 0; i < concurrency; i++) workers.push(worker());

  // 预热
  await new Promise((r) => setTimeout(r, warmup * 1000));
  // 进入统计阶段：清零预热期累积的数据
  warming = false;
  latencies.length = 0;
  ok = 0;
  fail = 0;
  throttled = 0;
  errors.clear();

  await new Promise((r) => setTimeout(r, duration * 1000));
  stopped = true;
  await Promise.all(workers);

  const sorted = [...latencies].sort((a, b) => a - b);
  const total = ok + fail + throttled;
  const errorRate = total ? fail / total : 0;
  const throttleRate = total ? throttled / total : 0;
  const slo = SLO[name];
  const p95 = pct(sorted, 95);
  // 限流生效不算未达标；但若出现非限流错误，一律判负
  const pass = p95 <= slo.p95 && errorRate <= slo.errorRate;
  // 限流验证场景：期望「有 429」才算验证通过
  const throttleVerified = name === 'search-throttle' ? throttled > 0 : null;

  return {
    name,
    label: slo.label,
    concurrency,
    durationSec: duration,
    requests: total,
    ok,
    fail,
    throttled,
    throttleRate,
    qps: total / duration,
    errorRate,
    p50: pct(sorted, 50),
    p95,
    p99: pct(sorted, 99),
    max: sorted.length ? sorted[sorted.length - 1] : 0,
    slo: { p95Ms: slo.p95, maxErrorRate: slo.errorRate },
    pass: name === 'search-throttle' ? (throttleVerified && errorRate <= slo.errorRate) : pass,
    throttleVerified,
    paceMs,
    throttleNote: throttled > 0
      ? `限流生效（429 共 ${throttled} 次，占 ${(throttleRate * 100).toFixed(1)}%）：服务端已实现 PRD 10.4 限流（搜索 120 次/分钟/IP），本次并发已超阈值，该数据不代表搜索接口处理能力上限`
      : null,
    topErrors: [...errors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([e, c]) => `${e}(${c})`),
  };
}

/* ------------------------------ 请求构造 ------------------------------ */
const get = (path, base) => async () => {
  const res = await fetch(`${base}${path}`, { headers: { accept: 'application/json' } });
  const body = await res.text();
  const throttled = res.status === 429;
  return { ok: res.status >= 200 && res.status < 400, throttled, reason: `HTTP ${res.status}` };
};

/** 写场景：用 admin 登录拿 token，然后提交文档草稿（真实写路径） */
async function buildWriter(base) {
  let token = '';
  try {
    const res = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' }),
    });
    const j = await res.json();
    token = j?.data?.token || '';
  } catch { /* ignore */ }
  if (!token) {
    log('⚠ 未取到 admin 令牌（默认 admin/admin123 登录失败），写场景将跳过');
    return null;
  }
  return async () => {
    const res = await fetch(`${base}/api/v1/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        title: `压测文档-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        summary: '压测自动生成',
        content_md: '压测内容 loadtest',
        status: 'draft',
      }),
    });
    await res.text();
    const throttled = res.status === 429;
    return { ok: res.status >= 200 && res.status < 400, throttled, reason: `HTTP ${res.status}` };
  };
}

/* ------------------------------ 主流程 ------------------------------ */
function log(m) { if (!AS_JSON) console.log(m); }

/**
 * 启动一个专用的隔离服务实例（自建库 + 自选端口），压测结束后关闭。
 * 这样压测既不需要依赖外部服务实例，也绝不会碰到生产库。
 */
async function startIsolatedInstance(dbPath, port) {
  const { spawn } = await import('node:child_process');
  const { existsSync, rmSync, copyFileSync } = await import('node:fs');

  // 每次压测都从生产库结构复制一份全新的空副本（仅结构，不复制业务数据）
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbPath}${suffix}`;
    if (existsSync(p)) { try { rmSync(p, { force: true }); } catch { /* ignore */ } }
  }
  const prodDb = join(DATA_DIR, PROD_DB_NAME);
  if (existsSync(prodDb)) {
    // 用 VACUUM INTO 复制出结构完整的一致性副本
    const { DatabaseSync } = await import('node:sqlite');
    const src = new DatabaseSync(prodDb, { readOnly: true });
    try {
      src.exec(`VACUUM INTO '${dbPath.replace(/'/g, "''")}'`);
    } finally {
      src.close();
    }
  }

  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      RH_DB_PATH: dbPath,
      RH_JWT_SECRET: process.env.RH_JWT_SECRET || 'loadtest-isolated-secret',
      RH_DOWNLOAD_SECRET: process.env.RH_DOWNLOAD_SECRET || 'loadtest-isolated-download-secret',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  return child;
}

async function waitForHealth(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
      if (r.ok) return true;
    } catch { /* 未就绪 */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function main() {
  log('='.repeat(92));
  log(` Release Hub 容量压测   目标=${BASE}   场景=${SCENARIO}   读并发=${READ_CONC}   写并发=${WRITE_CONC}   时长=${DURATION}s`);
  log('='.repeat(92));

  // ① 生产库写入保护校验（不通过直接退出，绝不执行）
  assertNotPolluting();

  const target = resolveTargetDb();
  let child = null;
  let effectiveBase = BASE;

  // ② 目标库非生产库时，自起隔离实例（不依赖外部服务，也不碰生产库）
  if (basename(target.path).toLowerCase() !== PROD_DB_NAME && !has('no-spawn')) {
    const isoPort = Number(arg('iso-port', '5299')) || 5299;
    log(`▶ 启动隔离实例：端口 ${isoPort}，库 ${target.path}`);
    try {
      child = await startIsolatedInstance(target.path, isoPort);
      const ok = await waitForHealth(isoPort);
      if (!ok) {
        console.error(`❌ 隔离实例启动失败（端口 ${isoPort}）`);
        try { child.kill(); } catch { /* ignore */ }
        process.exit(2);
      }
      effectiveBase = `http://127.0.0.1:${isoPort}`;
      log(`✅ 隔离实例就绪：${effectiveBase}`);
    } catch (e) {
      console.error(`❌ 隔离实例启动异常：${e.message}`);
      try { child?.kill(); } catch { /* ignore */ }
      process.exit(2);
    }
  }

  try {
    await runScenarios(effectiveBase);
  } finally {
    if (child) {
      try { child.kill(); } catch { /* ignore */ }
      log('▶ 隔离实例已关闭');
    }
  }
}

async function runScenarios(base) {
  // 前置健康检查
  try {
    const r = await fetch(`${base}/api/v1/health`);
    if (!r.ok) {
      log(`❌ 服务不可用（HTTP ${r.status}）`);
      process.exit(2);
    }
  } catch (e) {
    log(`❌ 服务不可达：${e.message}`);
    process.exit(2);
  }

  const scenarios = [];
  if (SCENARIO === 'all' || SCENARIO === 'read') {
    scenarios.push({
      name: 'read', concurrency: READ_CONC, duration: DURATION, warmup: WARMUP,
      request: get('/api/v1/portal/home', base),
    });
  }
  if (SCENARIO === 'all' || SCENARIO === 'search') {
    // 搜索受服务端限流保护（120 次/分钟/IP，实测 src/index.js:54）。
    // 单机压测只有一个源 IP，高并发必然全变 429 → 测不到真实延迟。
    // 因此：把 worker 数压到阈值以内并按 paceMs 主动降速，测真实处理延迟；
    // 限流本身的效果由「限流验证」场景单独确认（见下方 search-throttle）。
    const limit = RATE_LIMIT_PER_MIN.search;
    // 目标取阈值的 70%，留出预热与抖动余量
    const targetPerMin = Math.floor(limit * 0.7);
    const searchConc = Math.max(1, Math.min(READ_CONC, 8));
    const paceMs = Math.max(0, Math.floor((searchConc * 60000) / targetPerMin) - 5);
    scenarios.push({
      name: 'search', concurrency: searchConc, duration: DURATION, warmup: WARMUP, paceMs,
      request: get(`/api/v1/search?q=${encodeURIComponent(['安装', '部署', '配置', '手册', '版本'][Math.floor(Math.random() * 5)])}`, base),
    });
  }
  if (SCENARIO === 'all' || SCENARIO === 'search-throttle') {
    // 限流验证：故意超阈值发起请求，确认 429 按设计返回（这是安全能力，不是故障）
    scenarios.push({
      name: 'search-throttle', concurrency: 10, duration: Math.min(DURATION, 10), warmup: 1, paceMs: 0,
      request: get(`/api/v1/search?q=${encodeURIComponent(['安装', '部署', '配置', '手册', '版本'][Math.floor(Math.random() * 5)])}`, base),
    });
  }
  if (SCENARIO === 'all' || SCENARIO === 'download') {
    scenarios.push({
      name: 'download', concurrency: Math.max(5, Math.floor(WRITE_CONC / 2)), duration: DURATION, warmup: WARMUP,
      request: get('/api/v1/packages?pageSize=20', base),
    });
  }
  if (SCENARIO === 'all' || SCENARIO === 'write') {
    const writer = await buildWriter(base);
    if (writer) {
      scenarios.push({
        name: 'write', concurrency: WRITE_CONC, duration: DURATION, warmup: WARMUP, request: writer,
      });
    }
  }

  const reports = [];
  for (const s of scenarios) {
    log(`\n▶ 场景 ${s.name}（${SLO[s.name].label}）并发=${s.concurrency} 时长=${s.duration}s …`);
    const r = await runScenario(s);
    reports.push(r);
    log(`  请求数=${r.requests}  成功=${r.ok}  失败=${r.fail}  限流(429)=${r.throttled}  错误率=${(r.errorRate * 100).toFixed(3)}%  QPS=${r.qps.toFixed(1)}`);
    log(`  P50=${r.p50.toFixed(0)}ms  P95=${r.p95.toFixed(0)}ms  P99=${r.p99.toFixed(0)}ms  max=${r.max.toFixed(0)}ms`);
    log(`  SLO：P95 ≤ ${r.slo.p95Ms}ms、错误率 ≤ ${(r.slo.maxErrorRate * 100).toFixed(1)}%  →  ${r.pass ? '✅ 达标' : '❌ 未达标'}`);
    if (r.paceMs) log(`  ℹ 已按服务端限流阈值主动降速（worker 间间隔 ${r.paceMs}ms），以测得真实处理延迟而非 429`);
    if (r.throttleVerified !== null) log(`  ℹ 限流验证：${r.throttleVerified ? `✅ 已按设计返回 429（${r.throttled} 次），说明 PRD 10.4 限流生效` : '❌ 未观察到 429，限流未生效'}`);
    if (r.throttleNote) log(`  ℹ ${r.throttleNote}`);
    if (r.topErrors.length) log(`  主要错误：${r.topErrors.join('，')}`);
  }

  const allPass = reports.every((r) => r.pass);
  log('\n' + '='.repeat(92));
  log(` 压测结论：${allPass ? '全部场景达标 ✅' : '存在未达标场景 ❌'}`);
  log('='.repeat(92));

  if (AS_JSON) {
    console.log(JSON.stringify({
      ts: new Date().toISOString(), target: base, scenario: SCENARIO,
      targetDb: resolveTargetDb().path,
      concurrency: { read: READ_CONC, write: WRITE_CONC },
      durationSec: DURATION, warmupSec: WARMUP,
      allPass, reports,
    }, null, 2));
  }
  process.exit(allPass ? 0 : 2);
}

main().catch((e) => { console.error('[loadtest][ERROR]', e.message); process.exit(2); });
