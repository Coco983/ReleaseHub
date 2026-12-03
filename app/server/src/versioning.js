/**
 * 安装包版本号自动分配（用户反馈 CR-009：发布/上传时不再手填版本号）
 *
 * 设计要点：
 *  1. 递增维度 = 产品 + 平台。与既有「版本号倒退」检测的口径一致
 *     （`WHERE product_id=? AND platform=? AND status IN ('release','beta')`），
 *     保证自动生成的版本永远不会撞上自己的倒退校验。
 *  2. 取该维度下所有未删除版本的最大「主.次.修」三元组，修订号 +1；
 *     首次发布从 1.0.0 起。渠道为 beta 时追加 `-beta.N` 并顺延序号。
 *  3. 唯一键是 (product_id, version, platform, channel)。计算时会把已占用
 *     版本一并纳入 pool，遇到占用就继续往上跳，避免与 draft / deprecated /
 *     archived 记录冲突。
 *  4. 显式传 version 时保持旧行为（严格 SemVer 2.0.0 校验 + 倒退/重复检测），
 *     既兼容既有客户端与测试，也让需要手动指定大版本的场景仍可用。
 */
import { db } from './db.js';
import { parseSemver } from './utils.js';

/** 取三元组最大的已解析版本（忽略预发布/构建元数据，只看数值） */
function maxNumericTriple(parsed) {
  let max = null;
  for (const s of parsed) {
    if (!max || s.major > max.major || (s.major === max.major && (s.minor > max.minor || (s.minor === max.minor && s.patch > max.patch)))) {
      max = s;
    }
  }
  return max;
}

/**
 * 纯函数：由已有版本号列表推出下一个版本号。
 * @param {string[]} existingVersions 已有版本号（可含非法值，会被忽略）
 * @param {string} channel stable | beta | partner
 * @returns {string} 合法 SemVer 版本号
 */
export function suggestNextVersion(existingVersions, channel = 'stable') {
  const list = (existingVersions || []).map((v) => String(v || '').trim()).filter(Boolean);
  const parsed = list.map((v) => parseSemver(v)).filter((s) => s.valid);
  const max = maxNumericTriple(parsed);
  if (!max) {
    return channel === 'beta' ? '1.0.0-beta.1' : '1.0.0';
  }
  const base = `${max.major}.${max.minor}.${max.patch + 1}`;
  if (channel !== 'beta') return base;

  // 同一 base 下已有 beta.N 时顺延，避免重复（如 2.5.1-beta.1 → -beta.2）
  let n = 1;
  for (const v of list) {
    const m = /^(\d+)\.(\d+)\.(\d+)-beta\.(\d+)$/.exec(v);
    if (m && `${m[1]}.${m[2]}.${m[3]}` === base) n = Math.max(n, Number(m[4]) + 1);
  }
  return `${base}-beta.${n}`;
}

/** 读取某产品+平台下全部未删除版本（含草稿/已弃用，用于避冲突） */
function historyOf(productId, platform) {
  return db
    .prepare('SELECT version FROM packages WHERE product_id = ? AND platform = ? AND deleted_at IS NULL')
    .all(productId, platform)
    .map((r) => r.version);
}

/**
 * 分配版本号。
 * @returns {{version:string, auto:boolean, basedOn:string|null, valid:boolean, reason?:string}}
 */
export function allocateVersion({ productId, platform, channel = 'stable', explicit } = {}) {
  if (explicit !== undefined && explicit !== null && String(explicit).trim() !== '') {
    const raw = String(explicit).trim();
    const sv = parseSemver(raw);
    return { version: raw, auto: false, basedOn: null, valid: sv.valid, reason: sv.reason };
  }

  const history = historyOf(productId, platform);
  const taken = new Set(
    db
      .prepare('SELECT version FROM packages WHERE product_id = ? AND platform = ? AND channel = ? AND deleted_at IS NULL')
      .all(productId, platform, channel)
      .map((r) => r.version)
  );
  const pool = [...history];
  const basedOn = maxNumericTriple(history.map((v) => parseSemver(v)).filter((s) => s.valid));

  for (let i = 0; i < 32; i += 1) {
    const candidate = suggestNextVersion(pool, channel);
    if (!taken.has(candidate)) {
      return {
        version: candidate,
        auto: true,
        basedOn: basedOn ? `${basedOn.major}.${basedOn.minor}.${basedOn.patch}` : null,
        valid: true,
      };
    }
    pool.push(candidate); // 让下一轮的三元组越过这个已占用版本
  }
  throw new Error('版本号自动分配失败：连续 32 次命中已有版本');
}

/** 预览端点用：不写入、不占用，仅返回「下一个将生成的版本号」 */
export function previewNextVersion(productId, platform, channel = 'stable') {
  const result = allocateVersion({ productId, platform, channel });
  return {
    version: result.version,
    auto: true,
    basedOn: result.basedOn,
    productId: Number(productId),
    platform,
    channel,
  };
}
