/**
 * Release Hub — 部署后健康检查 / 冒烟探针
 *
 * 用法：
 *   node scripts/health-check.js                              # 检查 http://127.0.0.1:5178
 *   node scripts/health-check.js --url=http://127.0.0.1:5178
 *   node scripts/health-check.js --timeout=30 --retries=10     # 最多重试 10 次，每次间隔 3s
 *   node scripts/health-check.js --json                        # 机器可读输出（CI 用）
 *
 * 检查项：
 *   ① /api/v1/health        —— 进程存活且 DB 可用
 *   ② /                     —— 前端 index.html 可访问（生产构建已挂载）
 *   ③ /<任意前端路由>       —— SPA history 回落正常（非 /api 前缀返回 HTML）
 *   ④ /api/v1/nonexistent  —— API 404 语义正确（返回 JSON 错误码而非 HTML）
 *   ⑤ /api/v1/auth/login   —— 认证链路可用（错误密码应返回 401/400，而非 5xx）
 *
 * 退出码：0 = 全部通过；1 = 存在失败项
 */

const argv = process.argv.slice(2);
const arg = (n, d) => { const h = argv.find((a) => a.startsWith(`--${n}=`)); return h ? h.slice(n.length + 3) : d; };
const has = (n) => argv.includes(`--${n}`);

const BASE = arg('url', process.env.RH_HEALTH_URL || 'http://127.0.0.1:5178').replace(/\/$/, '');
const TIMEOUT = Number(arg('timeout', '10')) * 1000;
const RETRIES = Number(arg('retries', '1'));
const RETRY_INTERVAL = Number(arg('interval', '3')) * 1000;
const AS_JSON = has('json');

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail: String(detail ?? '') });
  if (!AS_JSON) console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function fetchWithTimeout(url, opts = {}, ms = TIMEOUT) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

async function checkOnce() {
  results.length = 0;

  // ① 健康检查
  let healthBody = null;
  try {
    const res = await fetchWithTimeout(`${BASE}/api/v1/health`);
    const json = await res.json().catch(() => null);
    healthBody = json;
    record('① /api/v1/health 返回 200 且 code=0', res.status === 200 && json?.code === 0,
      `status=${res.status} body=${JSON.stringify(json)?.slice(0, 120)}`);
  } catch (e) {
    record('① /api/v1/health 返回 200 且 code=0', false, `请求失败: ${e.message}`);
    return false;
  }

  // ② 前端首页
  try {
    const res = await fetchWithTimeout(`${BASE}/`);
    const ct = res.headers.get('content-type') || '';
    const body = await res.text();
    record('② 前端首页返回 HTML', res.status === 200 && ct.includes('text/html') && body.includes('<div id="app"'),
      `status=${res.status} ct=${ct} len=${body.length}`);
  } catch (e) {
    record('② 前端首页返回 HTML', false, e.message);
  }

  // ③ SPA history 回落
  try {
    const res = await fetchWithTimeout(`${BASE}/products`);
    const ct = res.headers.get('content-type') || '';
    record('③ SPA 路由回落（非 /api 返回 index.html）', res.status === 200 && ct.includes('text/html'),
      `status=${res.status} ct=${ct}`);
  } catch (e) {
    record('③ SPA 路由回落（非 /api 返回 index.html）', false, e.message);
  }

  // ④ API 404 语义
  try {
    const res = await fetchWithTimeout(`${BASE}/api/v1/__release_probe_nonexistent__`);
    const json = await res.json().catch(() => null);
    record('④ 未知 API 返回 JSON 404', res.status === 404 && json?.code === 40400,
      `status=${res.status} code=${json?.code}`);
  } catch (e) {
    record('④ 未知 API 返回 JSON 404', false, e.message);
  }

  // ⑤ 认证链路（错误密码必须被拒，且不得 5xx）
  try {
    const res = await fetchWithTimeout(`${BASE}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '__probe__', password: '__probe__' }),
    });
    const json = await res.json().catch(() => null);
    const rejected = res.status === 401 || res.status === 400;
    record('⑤ 登录接口可用且错误凭据被拒（非 5xx）', rejected && res.status < 500,
      `status=${res.status} code=${json?.code} msg=${json?.message}`);
  } catch (e) {
    record('⑤ 登录接口可用且错误凭据被拒（非 5xx）', false, e.message);
  }

  return results.every((r) => r.ok);
}

async function main() {
  let ok = false;
  for (let i = 1; i <= Math.max(1, RETRIES); i++) {
    if (!AS_JSON) console.log(`\n▶ 健康检查 ${BASE}（第 ${i}/${RETRIES} 次）\n`);
    ok = await checkOnce();
    if (ok) break;
    if (i < RETRIES) {
      if (!AS_JSON) console.log(`  …未通过，${RETRY_INTERVAL / 1000}s 后重试`);
      await new Promise((r) => setTimeout(r, RETRY_INTERVAL));
    }
  }
  const failed = results.filter((r) => !r.ok);
  if (AS_JSON) {
    console.log(JSON.stringify({ base: BASE, at: new Date().toISOString(), ok, total: results.length, failed: failed.length, results }, null, 2));
  } else {
    console.log(`\n${ok ? '✅ 健康检查全部通过' : `❌ 健康检查失败 ${failed.length}/${results.length} 项`}`);
    failed.forEach((f) => console.log(`   - ${f.name}（${f.detail}）`));
  }
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { console.error('[health-check][ERROR]', e.message); process.exit(1); });
