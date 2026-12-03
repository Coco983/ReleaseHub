#!/usr/bin/env node
/**
 * 静态检查：找出源文件中「使用但未导入/未声明」的标识符
 * ============================================================
 * 背景：并发编辑时多次出现「用了 resolve/isAbsolute 但忘记 import」的
 *       问题——node --check 只查语法，查不出未声明标识符，
 *       运行时才炸（ReferenceError）。本脚本在 CI 里提前拦截。
 *
 * 用法：node scripts/check-undeclared.mjs
 * 退出码：0 = 通过；1 = 有未声明标识符
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(__dirname, '..', 'src');

const GLOBALS = new Set(['console','process','Buffer','URL','URLSearchParams','fetch','setTimeout','clearTimeout','setInterval','clearInterval','queueMicrotask','structuredClone','TextEncoder','TextDecoder','AbortController','performance','crypto','globalThis','Math','JSON','Date','Object','Array','String','Number','Boolean','RegExp','Map','Set','Promise','Error','TypeError','RangeError','SyntaxError','Symbol','BigInt','parseInt','parseFloat','isNaN','isFinite','encodeURIComponent','decodeURIComponent','encodeURI','decodeURI','undefined','NaN','Infinity','require','exports','module','__dirname','__filename','this','arguments']);

// 常见 Node 内置与项目内自定义符号（被检查但需已声明）
const CANDIDATES = ['resolve','dirname','join','isAbsolute','basename','extname','relative','sep','normalize','parse','format',
  'existsSync','readFileSync','writeFileSync','mkdirSync','rmSync','unlinkSync','renameSync','statSync','createReadStream','createWriteStream','readdirSync','copyFileSync','appendFileSync','realpathSync',
  'createHash','randomUUID','randomBytes','timingSafeEqual','createHmac',
  'signDownload','verifyDownload','parseSemver','compareSemver','isDowngrade','md5','sha256','formatBytes',
  'ok','fail','failWith','asyncRoute','paginate','logAccess','logOperation','upsertSearchIndex','removeFromSearchIndex',
  'db','now','hashPassword','slugify','setSetting','getSetting','requireAuth','requirePermission',
  'normalizePlatform','normalizeChannel','PLATFORM_KEYS','CHANNEL_KEYS','PLATFORM_LABELS','CHANNEL_LABELS','ERR',
  'STORAGE_DIR','TMP_DIR','DATA_DIR'];

const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.js')) files.push(p);
  }
})(SRC);

const collectDeclared = (src) => {
  const d = new Set(GLOBALS);
  for (const m of src.matchAll(/import\s+(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from/g)) {
    if (m[1]) d.add(m[1]);
    if (m[2]) for (const p of m[2].split(',')) { const n = p.trim().split(/\s+as\s+/).pop().trim(); if (n) d.add(n); }
  }
  for (const m of src.matchAll(/\b(?:const|let|var)\s+([\w$]+)/g)) d.add(m[1]);
  for (const m of src.matchAll(/\bfunction\s+([\w$]+)/g)) d.add(m[1]);
  for (const m of src.matchAll(/\bclass\s+([\w$]+)/g)) d.add(m[1]);
  // 函数/箭头函数的形参（含 Promise executor 的 resolve/reject）
  for (const m of src.matchAll(/\(([^()]*)\)\s*(?:=>|\{)/g))
    for (const p of m[1].split(',')) {
      const n = p.trim().split(/[:=]/)[0].trim().replace(/^\.\.\./, '');
      if (/^[\w$]+$/.test(n)) d.add(n);
    }
  // 解构赋值
  for (const m of src.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=/g))
    for (const p of m[1].split(',')) {
      const n = p.trim().split(/[:=]/)[0].trim().replace(/^\.\.\./, '');
      if (/^[\w$]+$/.test(n)) d.add(n);
    }
  return d;
};

let issues = 0;
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  const declared = collectDeclared(src);
  const code = src.split('\n').filter((l) => !l.trim().startsWith(('*', '//', '/*'))).join('\n');
  for (const c of CANDIDATES) {
    if (declared.has(c)) continue;
    if (new RegExp(`(?<![\\w$.])${c}\\s*\\(`).test(code)) {
      console.log(`  ❌ ${path.relative(SRC, f)}: 未声明的 '${c}'（用了但没 import/声明）`);
      issues++;
    }
  }
}
console.log(issues === 0 ? '  ✅ 未发现未声明标识符' : `  共 ${issues} 处`);
process.exit(issues ? 1 : 0);
