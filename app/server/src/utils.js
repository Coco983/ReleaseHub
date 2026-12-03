/**
 * 通用工具：响应封装、SemVer 校验、slug、哈希、签名 URL
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export function ok(res, data = null, message = 'ok') {
  return res.json({ code: 0, message, data });
}

export function fail(res, status, code, message, data = null) {
  return res.status(status).json({ code, message, data });
}

/** 统一异常包装 */
export function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

/* --------------------------- slug --------------------------- */
export function slugify(input, fallbackPrefix = 'item') {
  const base = String(input || '')
    .trim()
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5\s-]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return base || `${fallbackPrefix}-${randomUUID().slice(0, 8)}`;
}

/* ------------------------- SemVer -------------------------- */
/**
 * 轻量 SemVer 2.0 校验 + 比较
 * 返回 { valid, reason, major, minor, patch, prerelease }
 */
export function parseSemver(input) {
  // SemVer 2.0.0 明确规定版本号本体不含 v 前缀（"v1.2.3" 是 Git tag 习惯，不是版本号）。
  // 早前这里 .replace(/^v/i,'') 主动剥前缀，会把非法输入洗成合法值 —— QA-N07 要求拒绝。
  const raw = String(input || '').trim();
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(raw);
  if (!m) {
    return { valid: false, reason: `版本号 "${input}" 不符合 SemVer 规范（应为 MAJOR.MINOR.PATCH）` };
  }
  // ── SemVer 2.0.0 严格性校验（QA-N07）──
  // 1) 数字段不得有前导零（"01.2.3" 非法）
  for (const [label, val] of [['主版本', m[1]], ['次版本', m[2]], ['修订号', m[3]]]) {
    if (val.length > 1 && val[0] === '0') {
      return { valid: false, reason: `版本号 "${input}" 不符合 SemVer 规范（${label}号不得有前导零）` };
    }
  }
  // 2) 预发布标识符：点分段不得为空；纯数字段不得有前导零
  if (m[4] !== undefined) {
    const parts = m[4].split('.');
    if (parts.some((seg) => seg === '')) {
      return { valid: false, reason: `版本号 "${input}" 不符合 SemVer 规范（预发布标识符不得为空段）` };
    }
    for (const seg of parts) {
      if (/^\d+$/.test(seg) && seg.length > 1 && seg[0] === '0') {
        return { valid: false, reason: `版本号 "${input}" 不符合 SemVer 规范（数字预发布标识符不得有前导零）` };
      }
    }
  }
  // 3) 构建元数据：点分段不得为空
  if (m[5] !== undefined && m[5].split('.').some((seg) => seg === '')) {
    return { valid: false, reason: `版本号 "${input}" 不符合 SemVer 规范（构建元数据不得为空段）` };
  }
  return {
    valid: true,
    raw,
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] || null,
    build: m[5] || null,
  };
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa.valid || !pb.valid) return 0;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  // 预发布版本小于正式版本
  if (pa.prerelease && !pb.prerelease) return -1;
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && pb.prerelease) {
    const as = pa.prerelease.split('.');
    const bs = pb.prerelease.split('.');
    for (let i = 0; i < Math.max(as.length, bs.length); i++) {
      const x = as[i];
      const y = bs[i];
      if (x === undefined) return -1;
      if (y === undefined) return 1;
      const nx = /^\d+$/.test(x) ? Number(x) : null;
      const ny = /^\d+$/.test(y) ? Number(y) : null;
      if (nx !== null && ny !== null) {
        if (nx !== ny) return nx - ny;
      } else if (x !== y) {
        return x < y ? -1 : 1;
      }
    }
  }
  return 0;
}

/** 判断 b 是否比 a 新（用于检测版本号倒退） */
export function isDowngrade(candidate, existing) {
  return compareSemver(candidate, existing) < 0;
}

/* -------------------------- 哈希 --------------------------- */
export function md5(buf) {
  return createHash('md5').update(buf).digest('hex');
}

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/* --------------------- 签名下载 URL ----------------------- */
const DOWNLOAD_SECRET = process.env.RH_DOWNLOAD_SECRET || 'release-hub-download-secret';

/**
 * 生成带过期时间的下载令牌（PRD §5.6）
 * token = base64url(payload) + "." + HMAC-SHA256(payload, SECRET) 前 32 位
 * payload = { fileId, userKey, exp, nonce }
 */
export function signDownload(packageId, expiresInSeconds = 900, email = '') {
  const exp = Date.now() + expiresInSeconds * 1000;
  const nonce = randomUUID();
  const payload = { fileId: Number(packageId), userKey: email || 'anon', exp, nonce };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', DOWNLOAD_SECRET).update(encoded).digest('hex').slice(0, 32);
  return { token: `${encoded}.${sig}`, expiresAt: new Date(exp).toISOString(), payload };
}

/** 校验下载令牌（不落库，仅验签与时效） */
export function verifyDownload(token) {
  const str = String(token || '');
  const idx = str.lastIndexOf('.');
  if (idx <= 0) return { valid: false, reason: '令牌格式错误', code: ERR.DOWNLOAD_TOKEN_INVALID };
  const encoded = str.slice(0, idx);
  const sig = str.slice(idx + 1);
  const expect = createHmac('sha256', DOWNLOAD_SECRET).update(encoded).digest('hex').slice(0, 32);
  if (sig.length !== expect.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) {
    return { valid: false, reason: '下载链接无效（签名校验失败）', code: ERR.DOWNLOAD_TOKEN_INVALID };
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: '下载链接无效（载荷解析失败）', code: ERR.DOWNLOAD_TOKEN_INVALID };
  }
  if (!payload?.fileId || !payload?.exp || !payload?.nonce) {
    return { valid: false, reason: '下载链接无效（载荷缺字段）', code: ERR.DOWNLOAD_TOKEN_INVALID };
  }
  if (Number(payload.exp) < Date.now()) {
    return { valid: false, reason: '下载链接已过期，请重新获取', code: ERR.DOWNLOAD_TOKEN_EXPIRED };
  }
  return {
    valid: true,
    packageId: Number(payload.fileId),
    email: payload.userKey === 'anon' ? '' : payload.userKey,
    nonce: payload.nonce,
    exp: Number(payload.exp),
  };
}

/* ------------------- 平台 / 渠道枚举（对齐 PRD §7.2） ------------------- */
/**
 * PRD 约定平台键为 win/mac/linux/android/ios/web，渠道为 stable/beta。
 * 为兼容需求文档原文表述，normalize* 同时接受别名输入。
 */
export const PLATFORM_KEYS = ['win', 'mac', 'linux', 'android', 'ios', 'web'];
export const CHANNEL_KEYS = ['stable', 'beta', 'partner'];

const PLATFORM_ALIASES = {
  win: 'win', windows: 'win', win32: 'win', win64: 'win', winx64: 'win',
  mac: 'mac', macos: 'mac', osx: 'mac', darwin: 'mac',
  linux: 'linux', ubuntu: 'linux', debian: 'linux',
  android: 'android', ios: 'ios', ipa: 'ios', web: 'web', browser: 'web',
};

const CHANNEL_ALIASES = {
  stable: 'stable', official: 'stable', release: 'stable', formal: 'stable',
  beta: 'beta', gray: 'beta', test: 'beta', preview: 'beta',
  partner: 'partner', coop: 'partner',
};

export const PLATFORM_LABELS = {
  win: 'Windows', mac: 'macOS', linux: 'Linux', android: 'Android', ios: 'iOS', web: 'Web',
};
export const CHANNEL_LABELS = {
  stable: '正式渠道', beta: '灰度渠道', partner: '合作方渠道',
};

export function normalizePlatform(input) {
  const key = String(input || '').trim().toLowerCase();
  return PLATFORM_ALIASES[key] || null;
}

export function normalizeChannel(input) {
  const key = String(input || '').trim().toLowerCase();
  return CHANNEL_ALIASES[key] || null;
}

/* ------------------------ 错误码（PRD §7.3 语义） ------------------------ */
export const ERR = {
  PRODUCT_NOT_FOUND: 'PRODUCT_NOT_FOUND',
  NO_RELEASE: 'NO_RELEASE',
  PLATFORM_UNSUPPORTED: 'PLATFORM_UNSUPPORTED',
  INVALID_PLATFORM: 'INVALID_PLATFORM',
  INVALID_VERSION: 'INVALID_VERSION',
  VERSION_DUPLICATE: 'VERSION_DUPLICATE',
  VERSION_REGRESSION: 'VERSION_REGRESSION',
  ARTIFACT_DUPLICATE: 'ARTIFACT_DUPLICATE',
  INVALID_SEMVER: 'INVALID_SEMVER',
  INVALID_FILE_TYPE: 'INVALID_FILE_TYPE',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  INVALID_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  DOWNLOAD_TOKEN_EXPIRED: 'DOWNLOAD_TOKEN_EXPIRED',
  DOWNLOAD_TOKEN_INVALID: 'DOWNLOAD_TOKEN_INVALID',
  DOWNLOAD_TOKEN_USED: 'DOWNLOAD_TOKEN_USED',
  FILE_UNAVAILABLE: 'FILE_UNAVAILABLE',
};

/** 带语义错误码的失败响应 */
export function failWith(res, status, errorCode, message, data = null) {
  return res.status(status).json({ code: status * 100 + 1, errorCode, message, data });
}

/* ------------------------ 分页参数 ------------------------- */
export function paginate(query) {
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(2)} ${units[i]}`;
}
