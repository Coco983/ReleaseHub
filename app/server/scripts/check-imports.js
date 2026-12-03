/**
 * Release Hub — 静态导入图检查（CI 卡点）
 *
 * 背景：`node --check` 只做语法检查，**不校验 import 路径是否存在**。
 * 一旦有人在 src/ 下写出错误的相对路径（如 '../auth.js' 而非 './auth.js'），
 * 语法检查会全绿，但进程在 import 阶段直接崩溃 —— 表现为"部署后才炸"。
 * 本脚本在打包前把这类缺陷拦下来。
 *
 * 用法：
 *   node scripts/check-imports.js                # 检查 src/ 下全部 .js
 *   node scripts/check-imports.js --dir=src      # 指定目录
 *   node scripts/check-imports.js --json         # 机器可读输出
 *
 * 退出码：0 = 全部可解析；1 = 存在无法解析的导入
 */

import { readdirSync, statSync, existsSync, readFileSync } from 'node:fs';
import { join, dirname, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (n, d) => { const h = argv.find((a) => a.startsWith(`--${n}=`)); return h ? h.slice(n.length + 3) : d; };
const AS_JSON = argv.includes('--json');
const TARGET = resolve(arg('dir', join(__dirname, '..', 'src')));

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (extname(full) === '.js') out.push(full);
  }
  return out;
}

// 匹配： import ... from 'x' / import 'x' / export ... from 'x' / import('x')
const RE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\bexport\s+[^;]*?\sfrom\s*)['"]([^'"]+)['"]/g;
// 匹配： import { x } from './y.js' 形式中可能出现的 .js 后缀与目录导入
function isRelative(spec) { return spec.startsWith('./') || spec.startsWith('../'); }

const files = existsSync(TARGET) ? walk(TARGET) : [];
const problems = [];

for (const file of files) {
  const src = readFileSync(file, 'utf8');
  // 去掉注释与字符串里的假匹配（简易处理，够用）
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  RE.lastIndex = 0;
  let m;
  while ((m = RE.exec(code)) !== null) {
    const spec = m[1];
    if (!isRelative(spec)) continue;      // 裸模块说明符交给包管理器，不在此校验
    const base = resolve(dirname(file), spec);
    const candidates = [base, `${base}.js`, `${base}.mjs`, join(base, 'index.js')];
    if (!candidates.some((c) => existsSync(c))) {
      problems.push({
        file: file.replace(/\\/g, '/'),
        spec,
        resolved: base.replace(/\\/g, '/'),
        message: `无法解析的相对导入 '${spec}'`,
      });
    }
  }
}

if (AS_JSON) {
  console.log(JSON.stringify({
    at: new Date().toISOString(),
    dir: TARGET.replace(/\\/g, '/'),
    scanned: files.length,
    ok: problems.length === 0,
    problemCount: problems.length,
    problems,
  }, null, 2));
} else {
  console.log(`[check-imports] 扫描 ${files.length} 个文件于 ${TARGET.replace(/\\/g, '/')}`);
  if (problems.length === 0) {
    console.log('[check-imports] ✅ 全部相对导入均可解析');
  } else {
    console.log(`[check-imports] ❌ 发现 ${problems.length} 个无法解析的导入：`);
    for (const p of problems) console.log(`   - ${p.file}: ${p.message}  →  ${p.resolved}`);
  }
}

process.exit(problems.length === 0 ? 0 : 1);
