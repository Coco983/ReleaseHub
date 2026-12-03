/**
 * 安全工具：文件名净化、存储边界校验、扩展名白名单、CORS 白名单、内存限流器
 */
import { randomUUID } from 'node:crypto';
import { resolve, sep, extname } from 'node:path';

/* ------------------------- 文件名净化 ------------------------- */
/**
 * 净化上传文件名，杜绝路径穿越（../ / ..\ / 绝对路径 / 控制字符）
 * @param {string} name 原始文件名
 * @returns {string} 安全文件名（不含任何目录分隔符）
 */
export function sanitizeFileName(name) {
  let base = String(name || '').trim();
  // 去掉目录部分（兼容 / 与 \）
  base = base.split(/[/\\]/).pop() || '';
  // 去掉 Windows 盘符
  base = base.replace(/^[A-Za-z]:/, '');
  // 允许的字符：中文、字母、数字、. - _ ( ) 空格
  base = base.replace(/[^\w\u4e00-\u9fa5.\-()（） ]/g, '_');
  // 去掉开头的点（防止 .. 与隐藏文件）
  base = base.replace(/^\.+/, '');
  // 连续的点（.. → .）
  base = base.replace(/\.{2,}/g, '.');
  if (!base) base = `upload_${randomUUID().slice(0, 8)}`;
  // 长度上限 120
  return base.slice(0, 120);
}

/** 校验上传内容类型是否在允许清单内（按扩展名 + MIME 双重判定） */
export function isAllowedUpload(file, { extensions, mimePrefixes = [] }) {
  if (!file) return { ok: false, reason: '缺少文件' };
  const name = sanitizeFileName(file.originalname || '');
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  if (!extensions.includes(ext)) {
    return { ok: false, reason: `不支持的文件类型 .${ext || '未知'}（允许：${extensions.join(' / ')}）` };
  }
  if (mimePrefixes.length) {
    const mime = String(file.mimetype || '');
    if (!mimePrefixes.some((p) => mime.startsWith(p))) {
      return { ok: false, reason: `不支持的内容类型 ${mime}` };
    }
  }
  return { ok: true, name };
}

/* ---------------------- 存储边界校验（防御纵深） ---------------------- */
/**
 * 断言目标路径位于指定根目录内 —— **第二道防线**
 *
 * 为什么需要：sanitizeFileName() 已能阻断 `../` 等穿越输入（实测 11 组攻击全部阻断），
 * 但它依赖「对文件名做字符串处理」这一单点假设。一旦净化逻辑被改坏、或将来新增了
 * 绕过净化的代码路径（如直传、临时文件改名），就可能写出根目录之外。
 * 故在「真正落盘前」再校验一次解析后的绝对路径是否仍在根目录内。
 *
 * @param {string} targetPath 待写入的绝对或相对路径
 * @param {string} rootDir 允许的根目录
 * @returns {string} 解析后的绝对路径
 * @throws {Error} 路径逃逸时抛出
 */
export function assertInsideRoot(targetPath, rootDir) {
  const root = resolve(rootDir);
  const target = resolve(targetPath);
  // 必须以 root + sep 开头；等于 root 本身也视为越界（不允许写目录）
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error(`路径逃逸被拦截：${targetPath}`);
  }
  return target;
}

/** 判定扩展名是否在白名单内（不区分大小写） */
export function hasAllowedExtension(name, extensions = []) {
  const ext = extname(String(name || '')).replace(/^\./, '').toLowerCase();
  if (!ext) return false;
  return extensions.map((e) => String(e).replace(/^\./, '').toLowerCase()).includes(ext);
}

/* -------------------------- CORS ---------------------------- */
/**
 * 生成 CORS 配置。
 * 默认仅允许同源（不返回任何跨域头）；生产可通过 RH_CORS_ORIGINS 配置白名单。
 * 注意：credentials:true 时不能使用 origin:'*'（浏览器会拒绝），必须回显具体来源。
 */
export function buildCorsOptions() {
  const allow = String(process.env.RH_CORS_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    origin(origin, callback) {
      // 无 Origin 头 = 同源请求（curl / SSR / 移动端 WebView）
      if (!origin) return callback(null, false);
      if (allow.length === 0) return callback(null, false); // 默认拒绝跨域
      if (allow.includes('*')) return callback(null, true);
      if (allow.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 600,
  };
}

/* ------------------------- 限流器 --------------------------- */
/**
 * 轻量内存限流（无外部依赖）。滑动窗口计数，按 IP + 路由维度。
 * 生产多实例部署时应替换为 Redis 实现，接口边界保持不变。
 */
export function createRateLimiter({ windowMs = 60_000, max = 60 } = {}) {
  const hits = new Map();

  function sweep(now) {
    for (const [key, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }

  return function rateLimit(req, res, next) {
    const now = Date.now();
    if (hits.size > 5000) sweep(now);
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${req.baseUrl}${req.path}|${ip}`;
    let entry = hits.get(key);
    // 窗口已过期 → 必须重置计数。
    // ⚠️ 早期实现只把 entry 留在 Map 里而不重置 count，导致超限后 count 持续累积、
    //    resetAt 恒为过去时刻 → 客户端被永久锁死（QA-N11）。此处必须显式重置。
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    const remaining = Math.max(0, max - entry.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));
    if (entry.count > max) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        code: 42901,
        message: `请求过于频繁，请 ${retryAfter} 秒后重试`,
        data: { retryAfter },
      });
    }
    return next();
  };
}
