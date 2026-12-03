#!/usr/bin/env node
/**
 * Release Hub — 发布门禁聚合器（CI Gate Runner）
 * ---------------------------------------------------------------
 * 定位：把「发布前必须全绿的实测门禁」固化成一个可重复执行的入口，
 *      供 release.ps1 的 test 阶段、Git Hook、以及人工发布前自检共用。
 *
 * 为什么需要它（基于本仓库真实现状）：
 *   · 门禁脚本散落在两处 —— app/server/scripts/（服务端侧）与 scripts/（仓库根，
 *     检索层验证），release.ps1 的 test 阶段**只**读 qa-report.json 的 p0Fail，
 *     检索层两道门禁（verify-search 24/24、verify-search-prod 31/31）**没有**
 *     被接进流水线 —— 这正是「文档写一套、脚本跑另一条」的典型缺口。
 *   · 前端 npm run build 与 check-undeclared / check-path-traversal 同理，
 *     均未被 release.ps1 串成一道可直接判定成败的门禁。
 *   · 因此「门禁全绿」在发布前无法一键验证，只能靠人记住逐条手跑。
 *
 * 本脚本把这些门禁串成一条流水线，逐项记录耗时与结论，最后给出总判定。
 *
 * 用法：
 *   node scripts/release-gate.js                    # 跑全部门禁（默认）
 *   node scripts/release-gate.js --only=static      # 只跑静态门禁
 *   node scripts/release-gate.js --only=search      # 只跑检索层门禁
 *   node scripts/release-gate.js --only=build       # 只跑前端构建
 *   node scripts/release-gate.js --only=smoke       # 只跑 API 冒烟（需隔离实例）
 *   node scripts/release-gate.js --json             # 机器可读输出（写入 data/gate-report.json）
 *   node scripts/release-gate.js --skip=build       # 跳过指定门禁（逗号分隔，仅限 dev）
 *
 * 门禁项与硬门槛（门槛值来自实测结果，不是拍脑袋）：
 *   G1  check-undeclared      0 个未声明标识符
 *   G2  check-path-traversal  0 个路径逃逸
 *   G3  check-imports         全部相对导入可解析
 *   G4  verify-search         ≥24 断言通过（自建检索实现）
 *   G5  verify-search-prod    ≥31 断言通过（生产模块直连）
 *   G6  frontend build        vite build 成功且产出 index.html
 *   G7  smoke-test            80 通过 / 0 失败（API 冒烟，需隔离库+隔离实例）
 *
 * 退出码：
 *   0 = 全部通过
 *   1 = 有门禁失败（详见输出）
 *   2 = 执行异常（环境问题，如 Node 版本过低）
 *   3 = 被 DB 守卫拦截（目标库是生产库，需显式指定 RH_DB_PATH）
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = resolve(__dirname, '..');
const REPO_ROOT = resolve(SERVER_ROOT, '..', '..');
const DATA_DIR = join(SERVER_ROOT, 'data');

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const has = (n) => argv.includes(`--${n}`);

const ONLY = arg('only', 'all');
const SKIP = arg('skip', '').split(',').map((s) => s.trim()).filter(Boolean);
const AS_JSON = has('json');

/* ------------------------------------------------------------------ */
/* 环境前置检查                                                        */
/* ------------------------------------------------------------------ */
const nodeVer = process.versions.node;
// 注意：不能用 Number("22.22") 与 22.5 直接比大小 —— 22.22 是「主.次」语义，
// 必须按 major / minor 分段比较（22.22 > 22.5，因为次版本号 22 > 5）。
const [nodeMajor, nodeMinor] = nodeVer.split('.').map(Number);
if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 5)) {
  console.error(`[gate] Node 版本过低（${nodeVer}），node:sqlite 需要 >= 22.5.0`);
  process.exit(2);
}

/* ------------------------------------------------------------------ */
/* 门禁定义                                                            */
/* ------------------------------------------------------------------ */
/**
 * 每项门禁：
 *   id / title / cmd+args / cwd / env / expect（判定函数，接收 stdout+stderr 文本）
 */
const GATES = [
  {
    id: 'G1',
    title: '静态检查 · 未声明标识符',
    cmd: process.execPath,
    args: [join(SERVER_ROOT, 'scripts', 'check-undeclared.mjs')],
    cwd: SERVER_ROOT,
    expect: (out) => {
      const m = out.match(/未发现未声明标识符/) || out.match(/✅/);
      if (!m) return { ok: false, detail: '输出未包含「未发现未声明标识符」' };
      return { ok: true, detail: '0 个未声明标识符' };
    },
  },
  {
    id: 'G2',
    title: '静态检查 · 上传路径穿越防护',
    cmd: process.execPath,
    args: [join(SERVER_ROOT, 'scripts', 'check-path-traversal.mjs')],
    cwd: SERVER_ROOT,
    expect: (out) => {
      if (out.includes('全部阻断，无路径逃逸')) return { ok: true, detail: '0 个路径逃逸' };
      const fails = (out.match(/❌/g) || []).length;
      return { ok: false, detail: `存在 ${fails} 处未阻断` };
    },
  },
  {
    id: 'G3',
    title: '静态检查 · 导入图可解析',
    cmd: process.execPath,
    args: [join(SERVER_ROOT, 'scripts', 'check-imports.js')],
    cwd: SERVER_ROOT,
    expect: (out) => {
      if (/✅|全部|通过|OK/i.test(out) && !/❌/.test(out)) {
        return { ok: true, detail: '相对导入全部可解析' };
      }
      return { ok: false, detail: '存在无法解析的相对导入' };
    },
  },
  {
    id: 'G4',
    title: '检索层 · 自建实现验证（V-01~V-13）',
    cmd: process.execPath,
    args: [join(REPO_ROOT, 'scripts', 'verify-search.mjs'), '--quick'],
    cwd: REPO_ROOT,
    expect: (out) => {
      const m = out.match(/通过\s*(\d+)\s*\/\s*(\d+)/);
      if (!m) return { ok: false, detail: '未解析到断言汇总' };
      const pass = Number(m[1]);
      const total = Number(m[2]);
      if (pass < 24) return { ok: false, detail: `仅 ${pass}/${total}，低于门槛 24` };
      return { ok: true, detail: `${pass}/${total} 断言通过` };
    },
  },
  {
    id: 'G5',
    title: '检索层 · 生产模块一致性验证（V-P1~V-P8）',
    cmd: process.execPath,
    args: [join(REPO_ROOT, 'scripts', 'verify-search-prod.mjs')],
    cwd: REPO_ROOT,
    expect: (out) => {
      const m = out.match(/通过\s*(\d+)\s*\/\s*(\d+)/);
      if (!m) return { ok: false, detail: '未解析到断言汇总' };
      const pass = Number(m[1]);
      const total = Number(m[2]);
      if (pass < 31) return { ok: false, detail: `仅 ${pass}/${total}，低于门槛 31` };
      return { ok: true, detail: `${pass}/${total} 断言通过` };
    },
  },
  {
    id: 'G6',
    title: '前端构建 · vite build',
    // 直接执行 vite 的 JS 入口：Node 22 在 Windows 上 spawn 'npx.cmd' 会抛 EINVAL
    // （.cmd 需 shell=true，而新版本 Node 默认禁止隐式 shell），改用 node 直跑更稳。
    cmd: process.execPath,
    args: [join(REPO_ROOT, 'app', 'web', 'node_modules', 'vite', 'bin', 'vite.js'), 'build'],
    cwd: join(REPO_ROOT, 'app', 'web'),
    expect: (out) => {
      if (!/built in/i.test(out)) return { ok: false, detail: '未见 vite build 成功标识' };
      const dist = join(REPO_ROOT, 'app', 'web', 'dist', 'index.html');
      if (!existsSync(dist)) return { ok: false, detail: '未产出 dist/index.html' };
      return { ok: true, detail: 'dist/index.html 已产出' };
    },
  },
];

/**
 * G7 冒烟：需要「隔离实例 + 隔离库」同时在线，故单独编排。
 * 规则（与任务书一致）：
 *   · 服务端与脚本必须指向同一个库，否则「改了库但服务端读的是另一个库」→ 误判失败；
 *   · 库必须是隔离库（db-guard 会以退出码 3 拦截生产库写操作）；
 *   · 端口不得占用 5178（生产实例）。
 */
const SMOKE = {
  id: 'G7',
  title: 'API 冒烟 · smoke-test',
  port: Number(arg('smoke-port', '5271')),
  db: arg('smoke-db', 'data/rel-gate.db'),
};

async function runSmoke() {
  const { port, db } = SMOKE;
  const dbPath = db.includes('/') || db.includes('\\') ? db : join(SERVER_ROOT, db);
  const env = { ...process.env, RH_DB_PATH: dbPath, PORT: String(port) };

  // ① 准备隔离库（不存在则播种）
  const absDb = resolve(SERVER_ROOT, dbPath);
  if (!existsSync(absDb)) {
    const seed = await runCmd(process.execPath, [join(SERVER_ROOT, 'src', 'seed.js')], SERVER_ROOT, env);
    if (seed.code !== 0) {
      return { ok: false, detail: `隔离库播种失败（退出码 ${seed.code}）` };
    }
  }

  // ② 拉起隔离实例
  const child = spawn(process.execPath, [join(SERVER_ROOT, 'src', 'index.js')], {
    cwd: SERVER_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverOut = '';
  child.stdout.on('data', (c) => { serverOut += c; });
  child.stderr.on('data', () => {});

  const ready = await waitForHealth(`http://127.0.0.1:${port}`, 15000);
  if (!ready) {
    child.kill('SIGKILL');
    return { ok: false, detail: `隔离实例 ${port} 未在 15s 内就绪：${serverOut.slice(-200)}` };
  }

  // ③ 跑冒烟
  const smoke = await runCmd(
    process.execPath,
    [join(SERVER_ROOT, 'scripts', 'smoke-test.js'), `http://127.0.0.1:${port}`],
    SERVER_ROOT,
    env,
  );

  // ④ 收尾：停实例
  try { child.kill('SIGTERM'); } catch { /* ignore */ }
  await new Promise((r) => setTimeout(r, 800));
  try { child.kill('SIGKILL'); } catch { /* ignore */ }

  const m = smoke.out.match(/通过\s*(\d+)\s*·\s*失败\s*(\d+)/);
  if (!m) {
    return { ok: false, detail: `未解析到冒烟汇总（退出码 ${smoke.code}）：${smoke.out.slice(-200)}` };
  }
  const pass = Number(m[1]);
  const fail = Number(m[2]);
  if (fail > 0) return { ok: false, detail: `${pass} 通过 / ${fail} 失败` };
  if (pass < 80) return { ok: false, detail: `仅 ${pass} 通过，低于门槛 80` };
  return { ok: true, detail: `${pass} 通过 / ${fail} 失败` };
}

function waitForHealth(base, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const tick = async () => {
      if (Date.now() > deadline) return resolve(false);
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 1500);
        const res = await fetch(`${base}/api/v1/health`, { signal: ctrl.signal });
        clearTimeout(t);
        if (res.ok) return resolve(true);
      } catch { /* retry */ }
      setTimeout(tick, 400);
    };
    tick();
  });
}

/* ------------------------------------------------------------------ */
/* 执行器                                                              */
/* ------------------------------------------------------------------ */
function runCmd(cmd, args, cwd, env) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: env || process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    child.on('error', (e) => resolve({ code: -1, out: out + `\n[spawn error] ${e.message}` }));
    child.on('exit', (code) => resolve({ code: code ?? -1, out }));
  });
}

function selectGates() {
  const map = { static: ['G1', 'G2', 'G3'], search: ['G4', 'G5'], build: ['G6'], smoke: ['G7'] };
  if (ONLY === 'all') return GATES.concat([SMOKE]);
  const ids = map[ONLY];
  if (!ids) return [];
  return GATES.filter((g) => ids.includes(g.id)).concat(ids.includes('G7') ? [SMOKE] : []);
}

async function main() {
  const gates = selectGates();
  if (gates.length === 0) {
    console.error(`[gate] 未知的 --only=${ONLY}（可选：all / static / search / build / smoke）`);
    process.exit(2);
  }

  const results = [];
  let failed = 0;

  for (const g of gates) {
    if (SKIP.includes(g.id)) {
      results.push({ id: g.id, title: g.title, ok: null, skipped: true, detail: '按 --skip 跳过' });
      if (!AS_JSON) console.log(`⏭  ${g.id}  ${g.title} —— 跳过`);
      continue;
    }
    const t0 = Date.now();
    let r;
    if (g.id === 'G7') {
      r = await runSmoke();
    } else {
      const res = await runCmd(g.cmd, g.args, g.cwd);
      const verdict = g.expect(res.out);
      r = { ok: verdict.ok, detail: verdict.detail, exitCode: res.code, raw: res.out };
    }
    const ms = Date.now() - t0;
    results.push({ id: g.id, title: g.title, ok: r.ok, detail: r.detail, ms, exitCode: r.exitCode });
    if (!r.ok) failed++;
    if (!AS_JSON) {
      const mark = r.ok ? '✅' : '❌';
      console.log(`${mark} ${g.id}  ${g.title} —— ${r.detail}（${ms}ms）`);
    }
  }

  const passed = results.filter((r) => r.ok === true).length;
  const skipped = results.filter((r) => r.skipped).length;

  if (AS_JSON) {
    const report = {
      at: new Date().toISOString(),
      node: nodeVer,
      only: ONLY,
      total: results.length,
      passed,
      failed,
      skipped,
      ok: failed === 0,
      results: results.map((r) => ({ id: r.id, title: r.title, ok: r.ok, detail: r.detail, ms: r.ms })),
    };
    mkdirSync(DATA_DIR, { recursive: true });
    const outFile = join(DATA_DIR, 'gate-report.json');
    writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify(report, null, 2));
    console.error(`\n[gate] 报告已写入 ${outFile}`);
  } else {
    console.log('\n' + '─'.repeat(64));
    console.log(`  门禁结果：通过 ${passed} · 失败 ${failed}${skipped ? ` · 跳过 ${skipped}` : ''}`);
    console.log('─'.repeat(64));
  }

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error('[gate][ERROR]', e.message);
  process.exit(2);
});
