/**
 * 文档内嵌图片外置
 * ---------------------------------------------------------------
 * 背景：Word 导入经 mammoth 产出的 HTML 会把图片以 base64 data URI 内联，
 * 一份带截图的手册可达 5 MB+。这些 HTML 被直接塞进 content_md，导致：
 *   1. Markdown 编辑器里显示的是 HTML 源码 + base64 串（用户看到的「乱码」）；
 *   2. textarea 载入数 MB 文本，编辑器几乎卡死，无法编辑。
 *
 * 方案：把 data URI 图片按内容哈希落盘为独立文件，正文只保留图片 URL。
 *   - 存储目录：data/storage/doc-images/
 *   - 访问路径：/api/v1/doc-images/<hash>.<ext>（由 index.js 挂载静态服务）
 *   - 同内容图片自动去重（按 sha256 命名）
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { STORAGE_DIR } from '../db.js';

/** 内嵌图片存放目录（位于 storage 之下，统一纳入存储治理） */
export const DOC_IMAGE_DIR = join(STORAGE_DIR, 'doc-images');

/** 对外访问前缀，与 index.js 的静态挂载路径保持一致 */
export const DOC_IMAGE_URL_PREFIX = '/api/v1/doc-images';

/** data URI → { ext, buffer } */
export function parseDataUri(uri) {
  const m = /^data:image\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(uri || '').trim());
  if (!m) return null;
  const ext = m[1].toLowerCase();
  if (!['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg+xml'].includes(ext)) return null;
  let buffer;
  try {
    buffer = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  } catch {
    return null;
  }
  if (!buffer.length) return null;
  return { ext: ext === 'svg+xml' ? 'svg' : ext === 'jpeg' ? 'jpg' : ext, buffer };
}

/**
 * 保存一张内嵌图片，返回可访问的 URL。
 * 已存在同哈希文件时直接复用（幂等，不重复占用磁盘）。
 * @returns {string|null} 访问 URL；解析失败返回 null
 */
export function saveInlineImage(dataUri) {
  const parsed = parseDataUri(dataUri);
  if (!parsed) return null;
  mkdirSync(DOC_IMAGE_DIR, { recursive: true });
  const hash = createHash('sha256').update(parsed.buffer).digest('hex').slice(0, 16);
  const filename = `${hash}.${parsed.ext}`;
  const full = join(DOC_IMAGE_DIR, filename);
  if (!existsSync(full)) {
    writeFileSync(full, parsed.buffer);
  }
  return `${DOC_IMAGE_URL_PREFIX}/${filename}`;
}

/**
 * 生成用于 HTML→Markdown 转换的图片回调。
 * @param {object} opts
 * @param {boolean} opts.extract  true=落盘并返回 URL；false=原样保留 data URI
 */
export function createImageSaver({ extract = true } = {}) {
  const seen = new Map();
  return (dataUri) => {
    if (!extract) return dataUri;
    // 同一篇文档里相同图片只落盘一次
    if (seen.has(dataUri)) return seen.get(dataUri);
    const url = saveInlineImage(dataUri);
    const result = url || dataUri;
    seen.set(dataUri, result);
    return result;
  };
}

/** 统计已外置图片的体积占用（运维排查用） */
export function imageStoreStats() {
  if (!existsSync(DOC_IMAGE_DIR)) return { count: 0, bytes: 0 };
  let count = 0;
  let bytes = 0;
  for (const f of readdirSync(DOC_IMAGE_DIR)) {
    const p = join(DOC_IMAGE_DIR, f);
    try {
      bytes += statSync(p).size;
      count++;
    } catch { /* 忽略读不到的条目 */ }
  }
  return { count, bytes };
}
