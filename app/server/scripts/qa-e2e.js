#!/usr/bin/env node
/**
 * QA 前端 E2E / 响应式 / 浏览器兼容测试（使用系统 Chrome/Edge + CDP DevTools Protocol）
 *
 * 特性：
 *  - 不依赖 playwright/puppeteer，直接用 CDP over WebSocket 驱动本机 Chrome/Edge
 *  - 多视口断言：scrollWidth <= clientWidth（无横向滚动）
 *  - 控制台错误采集：console error / pageerror / 请求失败
 *  - 幂等：每次独立拉起无头浏览器，结束即关闭
 *
 * 用法：node scripts/qa-e2e.js [--base http://127.0.0.1:5178] [--engine chrome|edge]
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertWritableTarget, resolveDbPath } from './lib/db-guard.mjs';
// Node 22 内置 WebSocket（全局），无需第三方 ws 依赖

const argv = process.argv.slice(2);
const argOf = (k, d = null) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
// ── DB 写入守卫：默认拒绝写生产库（需显式 RH_ALLOW_PROD_WRITE=1 才放行）──
assertWritableTarget({ scriptName: 'qa-e2e.js', writes: true, alsoTouches: ['服务端 HTTP 接口'] });
const BASE = argOf('--base', 'http://127.0.0.1:5178');
const ENGINE = argOf('--engine', 'chrome');

const BROWSERS = {
  chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
};

const VIEWPORTS = [
  { name: 'mobile-375', width: 375, height: 667, dsf: 2 },
  { name: 'tablet-768', width: 768, height: 1024, dsf: 2 },
  { name: 'desktop-1440', width: 1440, height: 900, dsf: 1 },
];

const PAGES = [
  { path: '/portal', name: '门户首页' },
  { path: '/portal/search?q=安装', name: '搜索结果' },
  { path: '/portal/docs', name: '文档列表' },
  { path: '/portal/videos', name: '视频列表' },
  { path: '/portal/packages', name: '安装包列表' },
];

const results = [];
function record(id, title, status, detail = '', extra = {}) {
  results.push({ id, title, status, detail, ...extra });
  const icon = status === 'PASS' ? '✅' : status === 'FAIL' ? '❌' : '⏭️';
  console.log(`  ${icon} ${id} ${title}${detail ? `  → ${detail}` : ''}`);
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

/* --------------------------- CDP 客户端 --------------------------- */
/** 解析 Runtime.evaluate 的返回值（兼容 byValue / 对象 / 未捕获异常） */
function parseEval(res) {
  const r = res?.result;
  if (r?.subtype === 'error') throw new Error(`页面脚本异常：${r.description || r.value}`);
  if (r?.type === 'string') return JSON.parse(r.value);
  if (typeof r?.value === 'string') return JSON.parse(r.value);
  if (r?.value && typeof r.value === 'object') return r.value;
  throw new Error(`无法解析页面返回值：${JSON.stringify(res).slice(0, 200)}`);
}

class CDP {
  constructor(wsUrl) {
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(new Error(`WebSocket 连接失败：${e.message || e.type || 'unknown'}`)));
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(`${msg.error.message}${msg.error.data ? ' — ' + msg.error.data : ''}`)) : resolve(msg.result);
      } else if (msg.method) {
        (this.listeners.get(msg.method) || []).forEach((fn) => fn(msg.params));
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    this.ws.send(JSON.stringify(msg));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

/* --------------------------- 浏览器启动 --------------------------- */
async function launchBrowser(engine) {
  const exe = BROWSERS[engine];
  if (!exe || !existsSync(exe)) throw new Error(`未找到浏览器可执行文件：${exe}`);
  const userDataDir = mkdtempSync(join(tmpdir(), 'qa-e2e-'));
  const port = 9222 + Math.floor(Math.random() * 500);
  const proc = spawn(exe, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: 'ignore' });

  // 等待 CDP 端点就绪
  const t0 = Date.now();
  let wsUrl = null;
  while (Date.now() - t0 < 30000) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      const j = await res.json();
      wsUrl = j.webSocketDebuggerUrl;
      if (wsUrl) break;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!wsUrl) {
    proc.kill();
    throw new Error('CDP 端点启动超时');
  }
  return { proc, port, userDataDir, wsUrl };
}

async function newPage(cdp) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  return sessionId;
}

/* --------------------------- 断言执行 --------------------------- */
/** 判定是否为「并发构建替换 dist/ 导致的瞬时 404」 */
function isTransient404(list) {
  return list.length > 0 && list.every((f) => /ENOENT|no such file or directory/.test(f));
}

async function assertPage(cdp, sessionId, base, page, vp, attempt = 1) {
  const errors = [];
  const failedRequests = [];
  const rateLimited = [];

  const onConsole = (p) => {
    if (p.type === 'error') errors.push(p.args?.map((a) => a.value ?? a.description ?? '').join(' ') || 'console.error');
  };
  const onException = (p) => errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'pageerror');
  const onNetwork = (p) => {
    if (p.response && p.response.status >= 400) {
      const status = p.response.status;
      // 429 属服务端限流特性（非缺陷），仅记录不计入失败
      if (status === 429) {
        rateLimited.push(`${status} ${p.response.url}`);
        return;
      }
      failedRequests.push(`${status} ${p.response.url}`);
      // 记录 404 响应体首段，便于定位是 SPA 回退缺失还是接口 404
      if (status === 404) {
        try {
          const { requestId } = p;
          cdp.send('Network.getResponseBody', { requestId }, sessionId)
            .then((b) => { if (b?.body) failedRequests[failedRequests.length - 1] += ` | body=${String(b.body).slice(0, 120)}`; })
            .catch(() => {});
        } catch { /* ignore */ }
      }
    }
  };
  const onLoad = (p) => cdp.listeners.get(`__load_${sessionId}`)?.forEach((f) => f(p));

  cdp.on('Runtime.consoleAPICalled', onConsole);
  cdp.on('Runtime.exceptionThrown', onException);
  cdp.on('Network.responseReceived', onNetwork);

  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Network.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: vp.width, height: vp.height, deviceScaleFactor: vp.dsf, mobile: vp.width < 768,
  }, sessionId);

  const loaded = new Promise((resolve) => {
    const fn = () => resolve();
    if (!cdp.listeners.has(`__load_${sessionId}`)) cdp.listeners.set(`__load_${sessionId}`, []);
    cdp.listeners.get(`__load_${sessionId}`).push(fn);
  });
  cdp.on('Page.loadEventFired', onLoad);

  const url = `${base}${page.path}`;
  await cdp.send('Page.navigate', { url }, sessionId);
  await Promise.race([loaded, new Promise((r) => setTimeout(r, 15000))]);
  await new Promise((r) => setTimeout(r, 900)); // 等待异步渲染与字体

  const evalRes = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const de = document.documentElement;
      const overflow = [];
      const all = document.querySelectorAll('body *');
      for (const el of all) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.right > de.clientWidth + 2) {
          overflow.push((el.tagName||'?').toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ').slice(0,2).join('.') : '') + ' right=' + Math.round(r.right));
          if (overflow.length >= 5) break;
        }
      }
      return JSON.stringify({
        title: document.title,
        scrollWidth: de.scrollWidth,
        clientWidth: de.clientWidth,
        bodyScrollWidth: document.body ? document.body.scrollWidth : 0,
        overflowEls: overflow,
        h1: (document.querySelector('h1,h2')||{}).textContent?.trim().slice(0,40) || '',
        hasContent: document.body ? document.body.innerText.trim().length : 0,
      });
    })()`,
    returnByValue: true,
  }, sessionId);

  const metrics = parseEval(evalRes);

  cdp.listeners.delete(`__load_${sessionId}`);
  // 并发构建会瞬时替换 dist/index.html → ENOENT 404，重试一次
  if (isTransient404(failedRequests) && attempt < 3) {
    await new Promise((r) => setTimeout(r, 2500));
    return assertPage(cdp, sessionId, base, page, vp, attempt + 1);
  }
  return { metrics, errors, failedRequests, rateLimited };
}

/* --------------------------- 主流程 --------------------------- */
async function main() {
  console.log('═'.repeat(66));
  console.log('  Release Hub — 前端 E2E / 响应式 / 浏览器兼容测试（CDP 驱动系统浏览器）');
  console.log(`  目标：${BASE}   引擎：${ENGINE}`);
  console.log('═'.repeat(66));

  const { proc, port, userDataDir, wsUrl } = await launchBrowser(ENGINE);
  const cdp = new CDP(wsUrl);
  await cdp.ready;

  try {
    for (const vp of VIEWPORTS) {
      console.log(`\n【视口 ${vp.name}（${vp.width}×${vp.height}）】`);
      const sessionId = await newPage(cdp);
      for (const page of PAGES) {
        const id = `TC-RWD-${vp.name}-${page.path.replace(/[^a-z0-9]+/gi, '_')}`;
        try {
          const { metrics, errors, failedRequests } = await assertPage(cdp, sessionId, BASE, page, vp);
          const noHScroll = metrics.scrollWidth <= metrics.clientWidth + 2;
          const contentOk = metrics.hasContent > 20;
          const problems = [];
          if (!noHScroll) problems.push(`横向滚动 scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth}；溢出元素=${metrics.overflowEls.join(' | ')}`);
          if (!contentOk) problems.push(`页面内容为空（innerText 长度 ${metrics.hasContent}）`);
          if (errors.length) problems.push(`JS 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);
          const realFailed = failedRequests.filter((f) => !f.includes('favicon'));
          if (realFailed.length) problems.push(`失败请求 ${realFailed.length} 条：${realFailed.slice(0, 3).join(' | ')}`);
          if (problems.length) {
            record(id, `${vp.name} ${page.name} 无横向滚动/无 JS 错误`, 'FAIL', problems.join('；'));
          } else {
            record(id, `${vp.name} ${page.name} 无横向滚动/无 JS 错误`, 'PASS',
              `scrollW=${metrics.scrollWidth}<=clientW=${metrics.clientWidth} 内容=${metrics.hasContent}字`);
          }
        } catch (e) {
          record(id, `${vp.name} ${page.name}`, 'FAIL', `执行异常：${e.message}`);
        }
      }
      await cdp.send('Target.closeTarget', { targetId: (await cdp.send('Target.getTargets')).targetInfos.find((t) => t.attached)?.targetId }).catch(() => {});
    }

    /* ---- 浏览器兼容：同一断言在 Edge 上复跑 ---- */
    console.log('\n【浏览器兼容：Edge 引擎复核（抽样 3 页 × 375/1440）】');
    {
      const engine = 'edge';
      const exe = BROWSERS[engine];
      if (!existsSync(exe)) {
        record('TC-COMPAT-EDGE', 'Edge 引擎复核', 'SKIP', `未安装 Edge：${exe}`);
      } else {
        const dir2 = mkdtempSync(join(tmpdir(), 'qa-edge-'));
        const port2 = 9800 + Math.floor(Math.random() * 150);
        const p2 = spawn(exe, [
          '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
          '--no-first-run', '--no-default-browser-check',
          `--remote-debugging-port=${port2}`, `--user-data-dir=${dir2}`, 'about:blank',
        ], { stdio: 'ignore' });
        let ws2 = null;
        const t2 = Date.now();
        while (Date.now() - t2 < 30000 && !ws2) {
          try { ws2 = (await (await fetch(`http://127.0.0.1:${port2}/json/version`)).json()).webSocketDebuggerUrl; } catch { await new Promise((r) => setTimeout(r, 250)); }
        }
        if (!ws2) {
          record('TC-COMPAT-EDGE', 'Edge 引擎复核', 'FAIL', 'Edge CDP 端点启动超时');
        } else {
          const cdp2 = new CDP(ws2);
          await cdp2.ready;
          try {
            const sid = await newPage(cdp2);
            for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
              for (const page of [PAGES[0], PAGES[3], PAGES[4]]) {
                const id = `TC-COMPAT-EDGE-${vp.name}-${page.path.replace(/[^a-z0-9]+/gi, '_')}`;
                try {
                  const { metrics, errors } = await assertPage(cdp2, sid, BASE, page, vp);
                  const okScroll = metrics.scrollWidth <= metrics.clientWidth + 2;
                  const problems = [];
                  if (!okScroll) problems.push(`横向滚动 scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth}`);
                  if (errors.length) problems.push(`JS 错误 ${errors.length} 条：${errors.slice(0, 2).join(' | ')}`);
                  if (problems.length) record(id, `Edge ${vp.name} ${page.name}`, 'FAIL', problems.join('；'));
                  else record(id, `Edge ${vp.name} ${page.name}`, 'PASS', `scrollW=${metrics.scrollWidth}<=clientW=${metrics.clientWidth}`);
                } catch (e) {
                  record(id, `Edge ${vp.name} ${page.name}`, 'FAIL', e.message);
                }
              }
            }
          } finally {
            cdp2.close();
            p2.kill();
            try { rmSync(dir2, { recursive: true, force: true }); } catch { /* ignore */ }
          }
        }
      }
    }

    /* ---- 移动端抽屉菜单（≤767px）---- */
    console.log('\n【移动端抽屉菜单】');
    {
      const sessionId = await newPage(cdp);
      try {
        await assertPage(cdp, sessionId, BASE, { path: '/portal', name: '首页' }, VIEWPORTS[0]);
        const r = await cdp.send('Runtime.evaluate', {
          expression: `(() => {
            const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
            const all = [...document.querySelectorAll('button,a,[role=button]')];
            // 菜单入口：带 aria-label 菜单 / 文本含 ☰ / 类名含 menu|drawer
            const cand = all.filter(el => {
              const t = ((el.getAttribute('aria-label')||'') + ' ' + (el.textContent||'') + ' ' + (typeof el.className === 'string' ? el.className : ''));
              return /菜单|☰|menu|hamburger|drawer/i.test(t);
            });
            const visible = cand.filter(vis);
            return JSON.stringify({
              found: visible.length,
              total: cand.length,
              sample: visible.slice(0,3).map(b => ((b.getAttribute('aria-label')||b.textContent||'').trim()).slice(0,20)),
            });
          })()`,
          returnByValue: true,
        }, sessionId);
        const menu = parseEval(r);
        assert(menu.found > 0, `375px 视口未找到可见的抽屉菜单入口（候选 ${menu.total} 个，可见 ${menu.found} 个）`);
        record('TC-RWD-DRAWER', '375px 视口菜单折叠为抽屉（存在可见菜单入口）', 'PASS', `可见菜单入口 ${menu.found} 个：${menu.sample.join(',')}`);
      } catch (e) {
        record('TC-RWD-DRAWER', '375px 视口菜单折叠为抽屉（存在可见菜单入口）', 'FAIL', e.message);
      }
    }

    /* ---- 登录流程 E2E ---- */
    console.log('\n【E2E：登录 → 后台仪表盘 → 门户搜索】');
    {
      const sessionId = await newPage(cdp);
      try {
        // 必须先导航到应用页面，否则 about:blank 的 origin 下相对 fetch 会失败
        await cdp.send('Page.navigate', { url: `${BASE}/portal` }, sessionId);
        await new Promise((r) => setTimeout(r, 2000));

        const loginRes = await cdp.send('Runtime.evaluate', {
          expression: `(async () => {
            try {
              const r = await fetch('/api/v1/auth/login', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: 'admin', password: 'admin123' })
              });
              const j = await r.json();
              if (j.code !== 0) return JSON.stringify({ ok: false, msg: j.message || ('HTTP ' + r.status) });
              localStorage.setItem('rh_token', j.data.token);
              localStorage.setItem('rh_user', JSON.stringify(j.data.user));
              return JSON.stringify({ ok: true, role: j.data.user.role });
            } catch (e) {
              return JSON.stringify({ ok: false, msg: 'fetch 异常：' + (e && e.message) });
            }
          })()`,
          awaitPromise: true,
          returnByValue: true,
        }, sessionId);
        const lr = parseEval(loginRes);
        assert(lr.ok, `登录失败：${lr.msg}`);

        // 访问后台仪表盘
        await cdp.send('Page.navigate', { url: `${BASE}/admin` }, sessionId);
        await new Promise((r) => setTimeout(r, 2500));
        const dash = await cdp.send('Runtime.evaluate', {
          expression: `JSON.stringify({
            url: location.pathname,
            text: document.body.innerText.slice(0, 200),
            hasCanvas: document.querySelectorAll('canvas').length,
            kpi: document.querySelectorAll('.kpi, [class*=kpi], [class*=stat]').length,
          })`,
          returnByValue: true,
        }, sessionId);
        const dashInfo = parseEval(dash);
        assert(dashInfo.text.trim().length > 20, `后台仪表盘空白：${dashInfo.text}`);
        record('TC-E2E-ADMIN', 'E2E：登录后台后仪表盘渲染', 'PASS',
          `path=${dashInfo.url} 内容长度=${dashInfo.text.trim().length} canvas=${dashInfo.hasCanvas} kpi=${dashInfo.kpi}`);

        // 门户搜索 E2E
        await cdp.send('Page.navigate', { url: `${BASE}/portal/search?q=安装` }, sessionId);
        await new Promise((r) => setTimeout(r, 2500));
        const sr = await cdp.send('Runtime.evaluate', {
          expression: `JSON.stringify({
            text: document.body.innerText.slice(0, 300),
            hasEm: document.querySelectorAll('em, mark, [class*=highlight]').length,
            links: document.querySelectorAll('a[href*="/portal/"]').length,
          })`,
          returnByValue: true,
        }, sessionId);
        const si = parseEval(sr);
        assert(si.text.trim().length > 20, '门户搜索页空白');
        record('TC-E2E-SEARCH', 'E2E：门户搜索结果页渲染', 'PASS',
          `内容长度=${si.text.trim().length} 高亮元素=${si.hasEm} 结果链接=${si.links}`);
      } catch (e) {
        record('TC-E2E-E2E', 'E2E 登录/后台/搜索流程', 'FAIL', e.message);
      }
    }

    /* ---- 上传视频播放器就绪（回归：上传后前端黑屏 0:00）---- */
    // 背景：曾经出现「后台上传视频 → 门户播放黑屏 0:00」的缺陷。接口 200、页面无报错，
    // 但 <video> 的 src 从未被设置（模板 ref 在 loading 骨架屏阶段未挂载），
    // 只有真正检查 video 元素的 readyState / duration 才能发现。
    console.log('\n【E2E：上传视频播放器就绪】');
    {
      const sessionId = await newPage(cdp);
      try {
        // 找一个 upload 类型的已发布视频（embed 视频没有 <video> 元素，不适用本断言）
        const listRes = await fetch(`${BASE}/api/v1/portal/videos?pageSize=50`);
        const listJson = await listRes.json();
        const uploads = (listJson?.data?.list || []).filter((v) => v.source_type === 'upload');
        if (!uploads.length) {
          record('TC-E2E-VIDEO', 'E2E：上传视频播放器就绪（src 已设置且可解码）', 'SKIP', '当前没有 upload 类型视频，跳过');
        } else {
          const target = uploads[0];
          await cdp.send('Page.navigate', { url: `${BASE}/portal/videos/${target.id}` }, sessionId);
          await new Promise((r) => setTimeout(r, 4000));
          const vr = await cdp.send('Runtime.evaluate', {
            expression: `(() => {
              const el = document.querySelector('video');
              if (!el) return JSON.stringify({ hasVideo: false });
              return JSON.stringify({
                hasVideo: true,
                hasSrc: !!el.src && el.src.length > 0,
                readyState: el.readyState,
                duration: el.duration,
                errCode: el.error ? el.error.code : null,
              });
            })()`,
            returnByValue: true,
          }, sessionId);
          const vi = parseEval(vr);
          assert(vi.hasVideo, '视频详情页没有 <video> 元素');
          assert(vi.hasSrc, '<video> 的 src 未被设置（播放器会黑屏 0:00）');
          assert(vi.readyState >= 1, `<video> readyState=${vi.readyState}（0=HAVE_NOTHING，媒体未加载）`);
          assert(vi.duration > 0, `视频时长无效：${vi.duration}（无法解码，通常因 src 未设置或 moov 缺失）`);
          assert(!vi.errCode, `<video> 报错 code=${vi.errCode}`);
          record('TC-E2E-VIDEO', 'E2E：上传视频播放器就绪（src 已设置且可解码）', 'PASS',
            `视频${target.id} readyState=${vi.readyState} duration=${Number(vi.duration).toFixed(1)}s`);
        }
      } catch (e) {
        record('TC-E2E-VIDEO', 'E2E：上传视频播放器就绪（src 已设置且可解码）', 'FAIL', e.message);
      }
    }
  } finally {
    cdp.close();
    proc.kill();
    try { rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  console.log('\n' + '═'.repeat(66));
  console.log(`  E2E 执行 ${results.length} · 通过 ${pass} · 失败 ${fail}`);
  console.log('═'.repeat(66));
  if (fail) {
    console.log('\n  失败清单：');
    results.filter((r) => r.status === 'FAIL').forEach((f) => console.log(`   - ${f.id} ${f.title}\n       ${f.detail}`));
  }
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error('E2E 执行异常：', e);
  process.exit(2);
});
