/**
 * Release Hub 运维守护器 — 公共基础库
 *
 * 零外部依赖：只用 Node 22 内置模块（node:sqlite / node:fs / node:http / node:crypto）。
 * 本文件不引用 src/** 下的任何业务代码，避免与业务迭代冲突。
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, statSync, readdirSync, readFileSync, mkdirSync, statfsSync, appendFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.RH_DATA_DIR || join(SERVER_DIR, 'data');
export const DB_PATH = process.env.RH_DB_PATH || join(DATA_DIR, 'release-hub.db');
export const STORAGE_DIR = join(DATA_DIR, 'storage');
export const TMP_DIR = join(DATA_DIR, 'tmp');
export const BACKUP_DIR = process.env.RH_BACKUP_DIR || join(DATA_DIR, 'backup');
export const LOG_DIR = process.env.RH_LOG_DIR || join(DATA_DIR, 'logs');
export const ALERT_DIR = process.env.RH_ALERT_DIR || join(DATA_DIR, 'alerts');
export const DEFAULT_PORT = Number(process.env.RH_PORT || 5178);

/** 业务表 → 检索索引 resource_type 的真实映射（见 src/repo/searchRepo.js 调用点） */
export const RESOURCE_TABLE = {
  document: 'documents',
  video: 'videos',
  package: 'packages',
  product: 'products',
};

/** 告警级别 */
export const LEVEL = { P0: 0, P1: 1, P2: 2, OK: 3 };
export const LEVEL_NAME = ['P0', 'P1', 'P2', 'OK'];

export function levelRank(level) {
  return LEVEL[level] ?? LEVEL.P2;
}

export function worstLevel(levels) {
  let worst = 'OK';
  for (const l of levels) {
    if (levelRank(l) < levelRank(worst)) worst = l;
  }
  return worst;
}

/* ------------------------------------------------------------------ */
/* 路径与容量工具                                                       */
/* ------------------------------------------------------------------ */

export function ensureDirs() {
  for (const d of [DATA_DIR, BACKUP_DIR, LOG_DIR, ALERT_DIR]) {
    if (!existsSync(d)) mkdirSync(d, { recursive: true });
  }
}

export function humanBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let x = v / 1024;
  let i = 0;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i += 1;
  }
  return `${x.toFixed(2)} ${units[i]}`;
}

/** 磁盘剩余空间（Windows/Linux 通用，Node 18.15+ 提供 fs.statfsSync） */
export function diskFree(dir = DATA_DIR) {
  try {
    const s = statfsSync(dir);
    return { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) };
  } catch {
    return { freeBytes: 0, totalBytes: 0 };
  }
}

export function dirSize(dir) {
  let total = 0;
  let files = 0;
  const walk = (d) => {
    let entries = [];
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        try {
          total += statSync(p).size;
          files += 1;
        } catch {
          /* 文件可能正在被清理，跳过 */
        }
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return { bytes: total, files };
}

export function fileAgeHours(path) {
  try {
    const st = statSync(path);
    return (Date.now() - st.mtimeMs) / 3600000;
  } catch {
    return Infinity;
  }
}

/* ------------------------------------------------------------------ */
/* 数据库访问                                                           */
/* ------------------------------------------------------------------ */

/** 只读连接：巡检专用，绝不写入业务库 */
export function openReadOnly(path = DB_PATH) {
  if (!existsSync(path)) throw new Error(`数据库文件不存在: ${path}`);
  return new DatabaseSync(path, { readOnly: true });
}

export function q1(db, sql, ...params) {
  return db.prepare(sql).get(...params);
}

export function qAll(db, sql, ...params) {
  return db.prepare(sql).all(...params);
}

/* ------------------------------------------------------------------ */
/* 请求日志解析                                                         */
/* ------------------------------------------------------------------ */
/**
 * 服务端请求日志格式（src/index.js:43 真实格式）：
 *   [HH:MM:SS] GET /api/v1/products → 200 (3ms)
 * 注意：日志只含 时:分:秒，不含日期，解析时按「今天」补齐。
 */
export const REQUEST_LOG_RE = /^\[(\d{2}:\d{2}:\d{2})\] (\S+)\s+(\S+)\s+→\s+(\d{3})\s+\((\d+)ms\)\s*$/;

export function parseRequestLogLine(line) {
  const m = REQUEST_LOG_RE.exec(line);
  if (!m) return null;
  return {
    time: m[1],
    method: m[2],
    path: m[3],
    status: Number(m[4]),
    ms: Number(m[5]),
  };
}

/** 读取日志目录下的所有 .log 文件（按修改时间升序） */
export function listLogFiles(dir = LOG_DIR) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.log'))
    .map((f) => join(dir, f))
    .map((p) => {
      let st;
      try {
        st = statSync(p);
      } catch {
        return null;
      }
      return { path: p, mtime: st.mtimeMs, size: st.size };
    })
    .filter(Boolean)
    .sort((a, b) => a.mtime - b.mtime);
}

/**
 * 解析请求日志，返回聚合指标。
 * @param {string[]} files 日志文件列表
 * @param {number} windowMinutes 只统计最近 N 分钟（基于 时:分:秒）
 */
export function analyzeRequestLogs(files, windowMinutes = 10) {
  const now = new Date();
  const nowSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  const cutoff = nowSec - windowMinutes * 60;

  const samples = [];
  for (const f of files) {
    let content;
    try {
      content = readFileSync(f.path, 'utf8');
    } catch {
      continue;
    }
    for (const line of content.split(/\r?\n/)) {
      const r = parseRequestLogLine(line);
      if (!r) continue;
      const sec = Number(r.time.slice(0, 2)) * 3600 + Number(r.time.slice(3, 5)) * 60 + Number(r.time.slice(6, 8));
      // 处理跨零点：cutoff 可能为负
      const inWindow = cutoff >= 0 ? sec >= cutoff : sec >= cutoff + 86400 || sec <= nowSec;
      samples.push({ ...r, sec, inWindow });
    }
  }

  const recent = samples.filter((s) => s.inWindow);
  const api = recent.filter((s) => s.path.startsWith('/api'));

  const statusCount = {};
  for (const s of api) statusCount[s.status] = (statusCount[s.status] || 0) + 1;
  const total = api.length;
  const err5xx = api.filter((s) => s.status >= 500).length;
  const err4xx = api.filter((s) => s.status >= 400 && s.status < 500).length;

  const sortedMs = api.map((s) => s.ms).sort((a, b) => a - b);
  const pct = (p) => {
    if (!sortedMs.length) return 0;
    const idx = Math.min(sortedMs.length - 1, Math.ceil((p / 100) * sortedMs.length) - 1);
    return sortedMs[idx];
  };

  // 按路径聚合 P95，找最慢接口
  const byPath = new Map();
  for (const s of api) {
    const key = `${s.method} ${s.path.split('?')[0]}`;
    if (!byPath.has(key)) byPath.set(key, []);
    byPath.get(key).push(s.ms);
  }
  const slowPaths = [...byPath.entries()]
    .map(([path, arr]) => {
      const sorted = arr.sort((a, b) => a - b);
      const i = Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1);
      return { path, count: sorted.length, p95: sorted[i], max: sorted[sorted.length - 1] };
    })
    .sort((a, b) => b.p95 - a.p95)
    .slice(0, 5);

  return {
    windowMinutes,
    totalApiRequests: total,
    statusCount,
    err5xx,
    err4xx,
    err5xxRate: total ? err5xx / total : 0,
    p50: pct(50),
    p95: pct(95),
    p99: pct(99),
    max: sortedMs.length ? sortedMs[sortedMs.length - 1] : 0,
    slowPaths,
    sampledFiles: files.length,
  };
}

/* ------------------------------------------------------------------ */
/* 告警记录                                                            */
/* ------------------------------------------------------------------ */

/**
 * 写入一条告警到 data/alerts/YYYY-MM-DD.jsonl（追加、便于审计与回溯）
 */
export function writeAlert(alert) {
  if (!existsSync(ALERT_DIR)) mkdirSync(ALERT_DIR, { recursive: true });
  const day = new Date().toISOString().slice(0, 10);
  const file = join(ALERT_DIR, `${day}.jsonl`);
  const line = JSON.stringify({ ts: new Date().toISOString(), ...alert });
  appendFileSync(file, `${line}\n`, 'utf8');
  return file;
}

/* ------------------------------------------------------------------ */
/* 阈值常量（与技术方案 03 第七章非功能性基线对齐）                     */
/* ------------------------------------------------------------------ */

export const THRESHOLD = {
  /** 技术方案 7.2 响应时间基线 */
  latency: { list: 300, search: 800, home: 2000, upgrade: 200, save: 500, default: 2000 },
  /** 技术方案 7.4 错误率 */
  errorRate: { warn: 0.001, alert: 0.01 },
  /** 磁盘水位 */
  disk: { p2FreeGB: 10, p1FreeGB: 5, p0FreeGB: 1, p2UsedPct: 85 },
  /** WAL */
  wal: { p2MB: 64, p1MB: 256 },
  /** 上传临时目录残留 */
  tmp: { p2Hours: 24, p1Hours: 72, p1MB: 2048 },
  /** 备份 */
  backup: { p1AgeHours: 26, p2AgeHours: 48, keep: 14 },
  /** 业务量同比跌幅 */
  business: { dropPct: 0.3, minBaseline: 5 },
  /** 供给数单日跌幅（运营侧指标，2026-11-04 增长运营师提出） */
  supply: { dropPct: 0.1, liveDropPct: 0.2, minBaseline: 3 },
  /** 搜索零结果率（运营侧指标，阈值由 60% 下调到 40%） */
  zeroResult: { warnRate: 0.2, alertRate: 0.4 },
  /** 证书 */
  cert: { p2Days: 30, p1Days: 7, p0Days: 1 },
};

export function pct(n) {
  return `${(Number(n) * 100).toFixed(2)}%`;
}
