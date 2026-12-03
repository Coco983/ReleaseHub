/**
 * 响应式溢出根因定位探针（QA 专用）
 * 用法：node scripts/qa-overflow-probe.js <baseUrl> <path>
 */
import { assertWritableTarget } from './lib/db-guard.mjs';

const BASE = process.env.QA_BASE || 'http://127.0.0.1:5178';
// 注意：Git Bash 会把形如 /portal/x 的参数做 MSYS 路径转换，
// 故路由不带前导斜杠，由脚本内部拼接，避免被改写成 Windows 绝对路径。
const RAW_ROUTE = process.env.QA_ROUTE || 'portal/packages';
const PATH = RAW_ROUTE.startsWith('/') ? RAW_ROUTE : `/${RAW_ROUTE}`;
const { spawn } = await import('node:child_process');
const { mkdtempSync, rmSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');

assertWritableTarget({
  scriptName: 'qa-overflow-probe.js',
  writes: true,
  alsoTouches: ['服务端 HTTP 接口'],
});

const exe = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const dir = mkdtempSync(join(tmpdir(), 'qa-ovf-'));
const port = 9600 + Math.floor(Math.random() * 300);
const proc = spawn(exe, ['--headless=new', '--disable-gpu', '--no-sandbox', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, 'about:blank'], { stdio: 'ignore' });
let wsUrl = null;
for (let i = 0; i < 60 && !wsUrl; i++) {
  try { wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl; } catch { await new Promise(r => setTimeout(r, 250)); }
}
const ws = new WebSocket(wsUrl);
let id = 0; const pending = new Map();
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
});
const send = (method, params = {}, sessionId) => { const i = ++id; ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); return new Promise((resolve, reject) => pending.set(i, { resolve, reject })); };

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);
await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 667, deviceScaleFactor: 2, mobile: true }, sessionId);
await send('Page.navigate', { url: `${BASE}${PATH}` }, sessionId);
await new Promise(r => setTimeout(r, 3000));

const r = await send('Runtime.evaluate', {
  expression: `(() => {
    const de = document.documentElement;
    const out = [];
    const all = [...document.querySelectorAll('body *')];
    for (const el of all) {
      const rect = el.getBoundingClientRect();
      if (rect.width > de.clientWidth + 2) {
        // 判定是否为「自身内容撑宽」：比较 clientWidth 与 scrollWidth
        out.push({
          sel: el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).slice(0,3).join('.') : ''),
          rectW: Math.round(rect.width), scrollW: el.scrollWidth, clientW: el.clientWidth,
          text: (el.textContent || '').trim().slice(0, 40),
          children: el.children.length,
        });
      }
    }
    return JSON.stringify({ docScrollW: de.scrollWidth, docClientW: de.clientWidth, wide: out.slice(0, 12) }, null, 1);
  })()`,
  returnByValue: true,
}, sessionId);
console.log(`路径 ${PATH} @375px`);
console.log(r.result.value);
ws.close(); proc.kill(); rmSync(dir, { recursive: true, force: true });
