/**
 * 旧版 Word(.doc, OLE2 复合文档) → docx 转换适配器
 *
 * 背景：mammoth 只能解析 .docx(OOXML)，无法读取 .doc 二进制格式。
 * 本机实测 Word COM (Word.Application) 可用，能高质量转换并保留图片/表格。
 * 方案：Node 把上传的 .doc buffer 落到临时目录 → 调用 PowerShell + Word COM
 *       转成 docx → 读回 buffer → 走既有 mammoth 流程。
 *
 * 设计约束：
 *   - 跨平台：非 win32 或未装 Word 时抛出明确错误，由调用方返回 422，
 *     不假装成功产出空正文（避免"导入成功但没内容"的假阳性）。
 *   - 安全：路径用系统临时目录 + 随机名，PS 脚本内联构造且对单引号转义；
 *     转换后立即删除临时文件（含失败路径）。
 *   - 无外部依赖：仅用 Node 内置 child_process / fs / os / path。
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';

/** 是否为旧版 .doc（mammoth 无法直接解析） */
export function isLegacyDoc(filename) {
  return extname(String(filename || '').toLowerCase()) === '.doc';
}

/**
 * 把 .doc buffer 转成 .docx buffer。
 * @returns {Promise<Buffer>} docx 二进制
 * @throws 平台不支持 / Word 不可用 / 转换失败，均带可读中文原因
 */
export async function convertDocToDocx(buffer, originalName = 'doc.doc') {
  if (process.platform !== 'win32') {
    throw new Error('旧版 .doc 转换仅支持 Windows（需 Microsoft Word COM）；非 Windows 请提供 .docx 文件');
  }

  const workDir = mkdtempSync(join(tmpdir(), 'rh-doc2docx-'));
  const src = join(workDir, 'input.doc');
  const dst = join(workDir, 'output.docx');
  // PS 单引号字符串转义：' → ''
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const ps = [
    '$ErrorActionPreference = "Stop"',
    `$src = ${q(src)}`,
    `$dst = ${q(dst)}`,
    '$word = $null; $doc = $null',
    'try {',
    '  $word = New-Object -ComObject Word.Application',
    '  $word.Visible = $false',
    '  $word.DisplayAlerts = 0',
    '  $doc = $word.Documents.Open($src, $false, $true)',
    '  $doc.SaveAs([ref]$dst, [ref]16)',
    '  Write-Output "OK"',
    '} catch {',
    '  Write-Output ("ERR: " + $_.Exception.Message)',
    '  exit 1',
    '} finally {',
    '  if ($doc) { try { $doc.Close([ref]$false) } catch {} }',
    '  if ($word) { try { $word.Quit([ref]$false) } catch {} }',
    '  [GC]::Collect(); [GC]::WaitForPendingFinalizers()',
    '}',
  ].join('\n');

  try {
    writeFileSync(src, buffer);
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      timeout: 90_000,
      windowsHide: true,
    });
    const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
    if (r.error) throw new Error(`启动 PowerShell 失败：${r.error.message}`);
    if (r.status !== 0 || !existsSync(dst)) {
      throw new Error(`Word 转换失败${out ? `：${out.slice(0, 200)}` : '（未生成 docx）'}`);
    }
    return readFileSync(dst);
  } finally {
    try { rmSync(workDir, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响主流程 */ }
  }
}
