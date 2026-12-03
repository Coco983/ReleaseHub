#!/usr/bin/env node
/**
 * 上传路径穿越防护验证脚本
 * ============================================================
 * 背景：运维守护师在受控复现中发现分片合并阶段用
 *       `${Date.now()}_${session.file_name}` 拼路径，file_name 来自用户入参，
 *       若不做处理可写出 data/storage 之外（BUG-OPS-03）。
 *       修复采用「双层防护」：
 *         第 1 层 sanitizeFileName()  —— 净化文件名本身（去掉目录部分与 ..）
 *         第 2 层 assertInsideRoot()  —— 落盘前校验解析后的绝对路径仍在根目录内
 *       本脚本把两层都固化为断言，防止后续重构只保留一层或改坏其中一层。
 *
 * 用法：node scripts/check-path-traversal.mjs
 * 退出码：0 = 全部阻断；1 = 存在逃逸
 */
import { join, resolve, sep } from 'node:path';
import { sanitizeFileName, assertInsideRoot } from '../src/security.js';

const STORAGE = resolve('data/storage');

/** 分片合并阶段实际使用的拼装方式（与 packages.js / videos.js 保持一致） */
const buildFinalPath = (fileName) => join(STORAGE, `${Date.now()}_${sanitizeFileName(fileName)}`);

const ATTACKS = [
  '../../../../Windows/Temp/pwned.exe',
  '..\\..\\..\\..\\Windows\\Temp\\pwned.exe',
  'C:\\Windows\\Temp\\pwned.exe',
  '/etc/passwd',
  '/etc/shadow',
  '....//....//....//evil.sh',
  'a/b/../../../c.exe',
  '..',
  '.',
  '',
  '   ',
  'x/../../y.exe',
];

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed++;
};

console.log('=== 第 1 层：sanitizeFileName 净化结果 ===');
for (const a of ATTACKS) {
  const s = sanitizeFileName(a);
  const hasSep = /[/\\]/.test(s);
  const hasDotDot = s.includes('..');
  const ok = !hasSep && !hasDotDot;
  if (!ok) failed++;
  console.log(`  ${ok ? '✅' : '❌'} ${JSON.stringify(a).padEnd(42)} → ${JSON.stringify(s)}`);
}

console.log('\n=== 第 2 层：落盘路径是否逃出 STORAGE_DIR ===');
for (const a of ATTACKS) {
  const p = buildFinalPath(a);
  const out = resolve(p);
  const escaped = !(out.startsWith(STORAGE + sep));
  if (escaped) failed++;
  console.log(`  ${escaped ? '❌ 逃逸' : '✅ 安全'}  ${JSON.stringify(a).padEnd(42)} → ${out.replace(STORAGE, '<STORAGE>')}`);
}

console.log('\n=== assertInsideRoot 直接调用（应抛错即拦截）===');
for (const bad of [
  join(STORAGE, '..', '..', 'evil.exe'),
  resolve(STORAGE, '..', 'Windows', 'Temp', 'pwned.exe'),
  'C:\\Windows\\Temp\\pwned.exe',
]) {
  let threw = false;
  try {
    assertInsideRoot(bad, STORAGE);
  } catch {
    threw = true;
  }
  check(`拦截 ${JSON.stringify(bad).slice(0, 46)}`, threw);
}
console.log('\n=== 合法路径应通过 ===');
for (const good of [join(STORAGE, 'ok.exe'), join(STORAGE, '2024', 'sub', 'ok.exe')]) {
  let threw = false;
  try {
    assertInsideRoot(good, STORAGE);
  } catch {
    threw = true;
  }
  check(`放行 ${good.replace(STORAGE, '<STORAGE>')}`, !threw);
}

console.log(failed === 0 ? '\n  ✅ 全部阻断，无路径逃逸' : `\n  ❌ 共 ${failed} 处未阻断`);
process.exit(failed ? 1 : 0);
