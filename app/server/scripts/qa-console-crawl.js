#!/usr/bin/env node
/**
 * 全页浏览器控制台巡检（CDP 驱动本机 Chrome，零第三方依赖）
 *
 * 为什么要有它：项目档案里三条硬规则之一 ——「前端改动后必须爬一遍每个页面的
 * 浏览器控制台」。Vue 的「组件未注册」只是 console.warn、missing import 在构建期
 * 也不报错，只有页面真跑起来才暴露；qa-e2e.js 只覆盖 5 个门户列表页，详情页与
 * 后台页是盲区。本脚本把 13 个页面一次性扫干净。
 *
 * 用法：
 *   node scripts/qa-console-crawl.js [--base http://127.0.0.1:5178]
 *   node scripts/qa-console-crawl.js --base http://127.0.0.1:5397 \
 *        --extra /portal/docs/13 --expect "门户无需登录" \
 *        --forbid "Nova 套件快速入门指南|工作流自动化实战"
 *
 * 退出码：0 = 全部干净；1 = 存在控制台错误 / 未解析组件 / 4xx 请求 / 断言不符
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const argOf = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const BASE = argOf('--base', 'http://127.0.0.1:5178');
const EXTRA = argOf('--extra', null);
const EXPECT = argOf('--expect', null);
/** 附加页左侧栏禁止出现的文案（用 | 分隔），用于验证合集目录不混入全量知识库条目 */
const FORBID = argOf('--forbid', null);
const FORBID_LIST = FORBID ? FORBID.split('|').map((s) => s.trim()).filter(Boolean) : [];
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const PAGES = [
  { path: '/portal', auth: false },
  { path: '/portal/docs', auth: false },
  { path: '/portal/docs/1', auth: false },
  { path: '/portal/videos', auth: false },
  { path: '/portal/videos/1', auth: false },
  // upload 类型视频（带 <video> 元素）+ 未加入合集的文档：
  // 这两页用于「关键内容宽度」检查，覆盖两栏布局把正文/播放器压扁的缺陷
  { path: '/portal/videos/3', auth: false },
  { path: '/portal/docs/1', auth: false },
  { path: '/portal/packages', auth: false },
  { path: '/portal/collections', auth: false },
  { path: '/portal/collections/1', auth: false },
  { path: '/portal/search?q=%E5%AE%89%E8%A3%85', auth: false },
  { path: '/login', auth: false },
  { path: '/admin', auth: true },
  { path: '/admin/documents', auth: true },
  { path: '/admin/collections', auth: true },
  { path: '/admin/packages', auth: true },
  { path: '/admin/products', auth: true },
  { path: '/admin/users', auth: true },
];
const EXTRA_PAGE = EXTRA ? { path: EXTRA, auth: false } : null;
// 附加页排在最前：此时浏览器配置目录全新，localStorage 与 cookie 都还没有登录态，
// 才能真正代表「匿名访客」（放在 admin 页之后会被注入的 rh_token 串味）。
if (EXTRA_PAGE) PAGES.unshift(EXTRA_PAGE);

if (!existsSync(CHROME)) {
  console.error(`未找到 Chrome：${CHROME}`);
  process.exit(2);
}

const userDataDir = mkdtempSync(join(tmpdir(), 'qa-crawl-'));
const port = 9700 + Math.floor(Math.random() * 250);
const proc = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
  '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`, 'about:blank',
], { stdio: 'ignore' });

let wsUrl = null;
for (let i = 0; i < 100 && !wsUrl; i++) {
  try { wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl; }
  catch { await new Promise((r) => setTimeout(r, 200)); }
}
if (!wsUrl) { proc.kill(); console.error('CDP 端点启动超时'); process.exit(2); }

const ws = new WebSocket(wsUrl);
let seq = 0;
const pending = new Map();
const listeners = new Map();
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id); pending.delete(m.id);
    m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
  } else if (m.method) {
    (listeners.get(m.method) || []).forEach((fn) => fn(m.params));
  }
});
const send = (method, params = {}, sessionId) => {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
};
const on = (method, fn) => {
  if (!listeners.has(method)) listeners.set(method, []);
  listeners.get(method).push(fn);
  return fn;
};
const off = (method, fn) => {
  const arr = listeners.get(method) || [];
  const i = arr.indexOf(fn);
  if (i >= 0) arr.splice(i, 1);
};

/** 用管理员账号取 token，注入 localStorage（与 qa-e2e 同一手法） */
async function injectAuth(sessionId) {
  const r = await send('Runtime.evaluate', {
    expression: `(async () => {
      const res = await fetch('/api/v1/auth/login', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({username:'admin',password:'admin123'}) });
      const j = await res.json();
      if (j.code !== 0) return JSON.stringify({ok:false, msg:j.message});
      localStorage.setItem('rh_token', j.data.token);
      localStorage.setItem('rh_user', JSON.stringify(j.data.user));
      return JSON.stringify({ok:true});
    })()`,
    awaitPromise: true, returnByValue: true,
  }, sessionId);
  return r?.result?.value || '';
}

async function crawl(page) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const errors = [];
  const warnings = [];
  const httpErrors = [];

  const onConsole = on('Runtime.consoleAPICalled', (p) => {
    const text = p.args?.map((a) => a.value ?? a.description ?? '').join(' ') || '';
    if (p.type === 'error') errors.push(`console.error: ${text.slice(0, 220)}`);
    // Vue 的「Failed to resolve component」是 warn 级，但意味着页面少渲染了一块
    if (p.type === 'warning' && /Failed to resolve component|Invalid prop|Unhandled error|missing template|is not defined/i.test(text)) {
      warnings.push(`console.warn: ${text.slice(0, 220)}`);
    }
  });
  const onException = on('Runtime.exceptionThrown', (p) => {
    errors.push(`pageerror: ${(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').slice(0, 220)}`);
  });
  const onNetwork = on('Network.responseReceived', (p) => {
    if (p.response?.status >= 400 && p.response.status !== 429) {
      httpErrors.push(`${p.response.status} ${String(p.response.url).replace(BASE, '')}`);
    }
  });

  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Network.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);

  if (page.auth) {
    // 先落到同域页面，localStorage 才有归属
    await send('Page.navigate', { url: `${BASE}/portal` }, sessionId);
    await new Promise((r) => setTimeout(r, 700));
    const auth = await injectAuth(sessionId);
    if (!String(auth).includes('"ok":true')) errors.push(`登录态注入失败: ${auth}`);
  }
  await send('Page.navigate', { url: `${BASE}${page.path}` }, sessionId);
  await new Promise((r) => setTimeout(r, 2200));

  const info = await send('Runtime.evaluate', {
    expression: `JSON.stringify({ title: document.title, text: (document.body?.innerText||'').trim().length, h1: (document.querySelector('h1,h2')?.textContent||'').trim().slice(0,36), body: (document.body?.innerText||'').trim().slice(0,1200), rail: (document.querySelector('.kb-rail')?.innerText||'').trim().slice(0,4000), url: location.pathname + location.search })`,
    returnByValue: true,
  }, sessionId);

  // 关键内容宽度检查：正文/播放器被压扁属于「接口正常、页面正常、只有尺寸不对」，
  // 光看状态码与文字长度发现不了，必须量实际渲染宽度。
  // 阈值取 600px：低于此值说明 grid 列数写死导致内容被塞进侧栏窄列。
  const layout = await send('Runtime.evaluate', {
    expression: `(() => {
      const pick = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height) };
      };
      return JSON.stringify({
        prose: pick('.rh-prose'),
        player: pick('video') ? (() => { const v = document.querySelector('video'); const p = v.closest('.aspect-video') || v; const r = p.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })() : null,
        aside: pick('.collection-aside'),
        // 注意：不能用 querySelector('.lg\:grid') —— 选择器转义层数极易出错，
        // 非法选择器会抛 SyntaxError 让整个表达式失败（检查被静默跳过）。
        // 这里用 classList 匹配，避开转义问题。
        gridCols: (() => {
          const g = [...document.querySelectorAll('div')].find((el) => el.classList.contains('lg:grid'));
          return g ? getComputedStyle(g).gridTemplateColumns : null;
        })(),
      });
    })()`,
    returnByValue: true,
  }, sessionId);

  off('Runtime.consoleAPICalled', onConsole);
  off('Runtime.exceptionThrown', onException);
  off('Network.responseReceived', onNetwork);
  try { await send('Target.closeTarget', { targetId }); } catch { /* ignore */ }

  let meta = {};
  let lay = {};
  try { meta = JSON.parse(info?.result?.value || '{}'); } catch { /* ignore */ }
  try { lay = JSON.parse(layout?.result?.value || '{}'); } catch { /* ignore */ }
  // 关键内容宽度下限：低于 600px 视为被压扁（侧栏窄列吞掉正文）
  if (lay.prose && lay.prose.w > 0 && lay.prose.w < 600) {
    errors.push(`正文宽度异常：仅 ${lay.prose.w}px（预期 ≥600px）→ grid 列数=${lay.gridCols}，内容被压进侧栏窄列`);
  }
  if (lay.player && lay.player.w > 0 && lay.player.w < 600) {
    errors.push(`播放器宽度异常：仅 ${lay.player.w}px（预期 ≥600px）→ grid 列数=${lay.gridCols}，播放器被压进侧栏窄列`);
  }
  return { ...page, ...meta, layout: lay, errors, warnings, httpErrors };
}

const results = [];
for (const p of PAGES) results.push(await crawl(p));

console.log(`\n▶ 全页控制台巡检 → ${BASE}（${PAGES.length} 页）\n`);
let bad = 0;
for (const r of results) {
  const issues = [...r.errors, ...r.warnings, ...r.httpErrors];
  // 受限资源返回 401 是产品预期（局部提示而非跳转登录页），不算页面故障
  const isExpectedGate = EXTRA_PAGE && r.path === EXTRA_PAGE.path;
  const expected401 = isExpectedGate && r.httpErrors.every((e) => e.startsWith('401 '));
  const gateHttp = expected401 ? [] : r.httpErrors;
  const expectMiss = isExpectedGate && EXPECT && !String(r.body || '').includes(EXPECT)
    ? [`期望文案未出现: ${EXPECT}`] : [];
  const forbidHit = isExpectedGate && FORBID_LIST.length
    ? FORBID_LIST.filter((w) => String(r.rail || '').includes(w)).map((w) => `侧栏不应出现非合集条目: ${w}`)
    : [];
  const all = isExpectedGate
    ? [...r.errors, ...r.warnings, ...gateHttp, ...expectMiss, ...forbidHit]
    : issues;
  if (all.length) bad++;
  console.log(`  ${all.length ? '❌' : '✅'} ${r.path.padEnd(34)} 文本=${String(r.text).padStart(5)} 字  ${r.h1 || ''}`);
  all.forEach((i) => console.log(`       · ${i}`));
  if (isExpectedGate && EXPECT) {
    console.log(`       · 落在 ${r.url}，命中「${EXPECT}」=${String(r.body || '').includes(EXPECT)}`);
  }
}
console.log(`\n  干净 ${results.length - bad} / ${results.length} 页 · 问题 ${bad} 页\n`);

ws.close();
proc.kill();
try { rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
process.exit(bad ? 1 : 0);
