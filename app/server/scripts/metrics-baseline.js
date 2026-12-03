/**
 * Release Hub —— 运营指标基线快照脚本
 *
 * 用途：输出当前可从真实数据库复算的运营核心指标 JSON 快照，
 *      用于版本迭代前后的指标对比（growth-retention.md §6 数据复盘）。
 *
 * 运行：node scripts/metrics-baseline.js
 *   可选：node scripts/metrics-baseline.js --db data/release-hub.db --out ../metrics/snapshot.json
 *   探针：node scripts/metrics-baseline.js --probe --base http://127.0.0.1:5178
 *         （对运行中的服务逐词请求 /api/v1/search，测算零结果率 G-04 与延迟 P95）
 *
 * ⚠️ pollution 段（污染检测）：QA 冒烟 / 容量压测曾多次直接写生产库
 *    release-hub.db，导致本脚本的供给数、搜索零结果率、留存等指标瞬间失真。
 *    当 pollution.isPolluted = true 时，该快照 **不可用于版本对比**，
 *    须先 `node src/seed.js` 重置演示库，再重新采集基线。
 *    详见 docs/07-运营增长方案.md §7 R-06 / R-06b。
 *
 * 依赖：Node v22 内置 node:sqlite（零外部依赖）
 * 注意：只读打开数据库，绝不写入。
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = resolve(__dirname, '..');

/* ------------------------------ CLI 参数 ------------------------------ */
const argv = process.argv.slice(2);
function argOf(flag, fallback) {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}
const DB_PATH = resolve(SERVER_ROOT, argOf('--db', 'data/release-hub.db'));
const OUT_PATH = argOf('--out', null);
const AS_OF = argOf('--as-of', new Date().toLocaleString('sv-SE').replace('T', ' '));
const PROBE = argv.includes('--probe');
const PROBE_BASE = argOf('--base', 'http://127.0.0.1:5178').replace(/\/$/, '');

/* ------------------------- 搜索质量探针词表（G-03/G-04） -------------------------
 * 覆盖四类真实用户输入：产品名 / 功能领域词 / 动作词 / 格式词。
 * 每次发布后跑一次，零结果词直接转成内容补齐任务单。
 */
const PROBE_KEYWORDS = [
  '安装', '部署', '数据', '操作', '视频', '教程', '配置', '入门', 'API', '销售',
  '下载', '更新', '客户端', '数据库', '报表', '流程', '安全', '办公', '移动端', '校验',
  '版本', '升级', '客户', '订单', '备份', 'excel', 'Markdown',
  'Nova', 'Atlas', 'Sentinel',
];

/* ------------------------------ 通用工具 ------------------------------ */
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);

/* ------------------------------ 搜索质量探针 ------------------------------ */
async function runProbe() {
  const results = [];
  const latencies = [];
  let zero = 0;
  for (const kw of PROBE_KEYWORDS) {
    const url = `${PROBE_BASE}/api/v1/search?q=${encodeURIComponent(kw)}&pageSize=20`;
    const t0 = Date.now();
    let total = 0;
    let error = null;
    try {
      const res = await fetch(url);
      const body = await res.json();
      if (body.code === 0) total = Number(body.data?.total || 0);
      else error = body.message || `code=${body.code}`;
    } catch (e) {
      error = e.message;
    }
    const ms = Date.now() - t0;
    latencies.push(ms);
    if (total === 0) zero++;
    results.push({ keyword: kw, total, latencyMs: ms, error });
  }
  const sorted = [...latencies].sort((a, b) => a - b);
  return {
    meta: { base: PROBE_BASE, keywordCount: PROBE_KEYWORDS.length, generatedAt: AS_OF },
    zeroResultKeywords: results.filter((r) => r.total === 0).map((r) => r.keyword),
    zeroResultCount: zero,
    zeroResultRate: pct(zero, PROBE_KEYWORDS.length),
    clickThroughRateApprox: pct(PROBE_KEYWORDS.length - zero, PROBE_KEYWORDS.length),
    latencyP50Ms: sorted[Math.floor(sorted.length / 2)] ?? 0,
    latencyP95Ms: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
    latencyMaxMs: sorted[sorted.length - 1] ?? 0,
    target: { zeroResultRate: '<=15% (G-04)', successRate: '>=85% (G-03)', latencyP95: '<=800ms' },
    details: results,
  };
}

if (PROBE) {
  runProbe()
    .then((probe) => {
      const json = JSON.stringify(probe, null, 2);
      if (OUT_PATH) {
        const out = resolve(process.cwd(), OUT_PATH);
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, json, 'utf8');
        console.log(`[metrics-baseline] 搜索探针结果已写入：${out}`);
      } else {
        console.log(json);
      }
    })
    .catch((e) => {
      console.error(`[metrics-baseline] 探针失败：${e.message}`);
      process.exit(1);
    });
} else {
  runSnapshot();
}

/* ------------------------------ 快照主体 ------------------------------ */
function runSnapshot() {
if (!existsSync(DB_PATH)) {
  console.error(`[metrics-baseline] 数据库不存在：${DB_PATH}`);
  process.exit(1);
}

const db = new DatabaseSync(DB_PATH, { readOnly: true });
const one = (sql, ...p) => db.prepare(sql).get(...p);
const many = (sql, ...p) => db.prepare(sql).all(...p);
const num = (r, k) => (r && r[k] != null ? Number(r[k]) : 0);
const safe = (fn, fallback = 0) => {
  try {
    const v = fn();
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
};

/* ------------------------------ 1. 供给侧 ------------------------------ */
const supply = {
  products: num(one(`SELECT COUNT(*) c FROM products WHERE deleted_at IS NULL`), 'c'),
  documentsTotal: num(one(`SELECT COUNT(*) c FROM documents WHERE deleted_at IS NULL`), 'c'),
  documentsPublished: num(
    one(`SELECT COUNT(*) c FROM documents WHERE deleted_at IS NULL AND status='published'`),
    'c'
  ),
  videosTotal: num(one(`SELECT COUNT(*) c FROM videos WHERE deleted_at IS NULL`), 'c'),
  videosPublished: num(
    one(`SELECT COUNT(*) c FROM videos WHERE deleted_at IS NULL AND status='published'`),
    'c'
  ),
  packagesTotal: num(one(`SELECT COUNT(*) c FROM packages WHERE deleted_at IS NULL`), 'c'),
  packagesRelease: num(
    one(`SELECT COUNT(*) c FROM packages WHERE deleted_at IS NULL AND status='release'`),
    'c'
  ),
  categories: num(one(`SELECT COUNT(*) c FROM categories WHERE deleted_at IS NULL`), 'c'),
  searchIndexRows: num(one(`SELECT COUNT(*) c FROM search_index`), 'c'),
  searchTermRows: num(one(`SELECT COUNT(*) c FROM search_terms`), 'c'),
};
// G-01 口径：累计已发布资源（文档 published + 视频 published + 安装包正式 release）
supply.g01PublishedResources =
  supply.documentsPublished + supply.videosPublished + supply.packagesRelease;

const pkgByPlatform = many(
  `SELECT platform, channel, status, COUNT(*) c
     FROM packages WHERE deleted_at IS NULL
    GROUP BY platform, channel, status ORDER BY platform, channel, status`
);
const pkgVersionLadder = many(
  `SELECT p.name AS product, k.version, k.platform, k.channel, k.status
     FROM packages k LEFT JOIN products p ON p.id = k.product_id
    WHERE k.deleted_at IS NULL ORDER BY p.name, k.version`
);

/* --------------------- 测试/压测污染检测（R-06 / R-06b / R-11） ---------------------
 * 任何对生产库有写操作的工具（QA 套件 / 压测 / 冒烟）都可能污染基线。
 * 这里做每日巡检：一旦发现痕迹，指标快照即判定为「被污染」，不可用于对比。
 *
 * 判定策略：正向识别「已知 4 篇种子文档是否被软删」+「是否出现测试特征记录」，
 * 而不是反向排除未知前缀 —— 反向排除法会把「受限文档 · 需登录可见」这类
 * 合法测试文档误判成种子文档丢失。
 */
const SEED_DOC_TITLES = [
  'Nova 套件快速入门指南',
  '工作流自动化实战：报销审批',
  'Atlas 数据中台部署手册（单机版）',
  'Sentinel CRM 销售流程标准作业手册',
];
const TEST_DOC_PATTERNS = ['压测文档*', '冒烟测试*', 'QA_*', 'rbac_*', 'delprobe*', '自检*'];
const globCond = (col) => TEST_DOC_PATTERNS.map(() => `${col} GLOB ?`).join(' OR ');

const pollution = {
  // 种子文档被软删（正向识别，避免误判）
  seedDocsMissing: num(
    one(
      `SELECT COUNT(*) c FROM (
         SELECT title FROM documents WHERE title IN (${SEED_DOC_TITLES.map(() => '?').join(',')})
       ) WHERE title NOT IN (
         SELECT title FROM documents
          WHERE title IN (${SEED_DOC_TITLES.map(() => '?').join(',')})
            AND deleted_at IS NULL
       )`,
      ...SEED_DOC_TITLES,
      ...SEED_DOC_TITLES
    ),
    'c'
  ),
  seedDocsPresent: num(
    one(
      `SELECT COUNT(*) c FROM documents
        WHERE title IN (${SEED_DOC_TITLES.map(() => '?').join(',')}) AND deleted_at IS NULL`,
      ...SEED_DOC_TITLES
    ),
    'c'
  ),
  // 测试特征文档（压测 / 冒烟 / 自检 / QA）
  loadtestDocs: num(one(`SELECT COUNT(*) c FROM documents WHERE title GLOB '压测文档*'`), 'c'),
  smokeTestDocs: num(
    one(`SELECT COUNT(*) c FROM documents WHERE ${globCond('title')}`, ...TEST_DOC_PATTERNS),
    'c'
  ),
  // 探针包（probe 类版本）
  probePackages: num(
    one(`SELECT COUNT(*) c FROM packages WHERE version LIKE '%probe%' OR name LIKE '%probe%'`),
    'c'
  ),
  searchEventsTotal: num(
    one(`SELECT COUNT(*) c FROM access_logs WHERE action='search'`),
    'c'
  ),
  searchEventsToday: num(
    one(
      `SELECT COUNT(*) c FROM access_logs
        WHERE action='search' AND date(created_at) = date('now','localtime')`
    ),
    'c'
  ),
};
pollution.isPolluted =
  pollution.loadtestDocs > 0 ||
  pollution.smokeTestDocs > 0 ||
  pollution.probePackages > 0 ||
  pollution.seedDocsPresent < SEED_DOC_TITLES.length ||
  pollution.searchEventsToday > 500;
pollution.note =
  'isPolluted=true 时本快照不可用于版本对比 —— 先 node src/seed.js 重置演示库，再重新采集基线' +
  '（详见 docs/07-运营增长方案.md §7 R-06 / R-06b / R-11）';

/* ------------------------------ 2. 流量与访问 ------------------------------ */
const accessTotal = num(one(`SELECT COUNT(*) c FROM access_logs`), 'c');
const accessByTypeAction = many(
  `SELECT resource_type, action, COUNT(*) c
     FROM access_logs GROUP BY resource_type, action ORDER BY resource_type, action`
);
const accessByDay = many(
  `SELECT date(created_at) d, COUNT(*) total,
          SUM(CASE WHEN action IN ('view','play') THEN 1 ELSE 0 END) reads,
          SUM(CASE WHEN action='download' THEN 1 ELSE 0 END) downloads
     FROM access_logs GROUP BY date(created_at) ORDER BY d`
);
const distinctIp = num(one(`SELECT COUNT(DISTINCT ip) c FROM access_logs`), 'c');
const distinctUser = num(one(`SELECT COUNT(DISTINCT user_id) c FROM access_logs`), 'c');
const anonAccess = num(one(`SELECT COUNT(*) c FROM access_logs WHERE user_id IS NULL`), 'c');

/* ------------------------------ 3. 搜索漏斗（G-03/G-04） ------------------------------ */
const searchTotal = num(
  one(`SELECT COUNT(*) c FROM access_logs WHERE action='search'`),
  'c'
);
const searchKeywords = many(
  `SELECT keyword, COUNT(*) c
     FROM access_logs WHERE action='search' AND keyword IS NOT NULL AND keyword<>''
    GROUP BY keyword ORDER BY c DESC, keyword LIMIT 20`
);
// 零结果率：现有埋点无 result_count 字段，只能用「搜索后无任何 view/download/play」近似，
// 精确口径需要 V1.1 在 access_logs 增加 result_count 字段（见报告 §5.3 缺口 G-1）。
const searchFollowedByView = num(
  one(
    `SELECT COUNT(DISTINCT a.id) c
       FROM access_logs a
      WHERE a.action='search'
        AND EXISTS (
              SELECT 1 FROM access_logs b
               WHERE b.user_id IS a.user_id AND b.ip = a.ip
                 AND b.action IN ('view','play','download')
                 AND b.created_at >= a.created_at
                 AND b.created_at <= datetime(a.created_at, '+30 minutes')
            )`,
  ),
  'c'
);
const searchZeroApprox = searchTotal - searchFollowedByView;

/* ------------------------------ 4. 文档阅读（G-05） ------------------------------ */
const docViews = num(
  one(`SELECT COUNT(*) c FROM access_logs WHERE resource_type='document' AND action='view'`),
  'c'
);
const docDownloads = num(
  one(`SELECT COUNT(*) c FROM access_logs WHERE resource_type='document' AND action='download'`),
  'c'
);
// 阅读完成率：当前无 doc_read_complete 事件，只能用 documents.view_count 与 access_logs view 差值近似
const docViewCounterSum = num(one(`SELECT COALESCE(SUM(view_count),0) c FROM documents`), 'c');

/* ------------------------------ 5. 视频粘性（G-06） ------------------------------ */
const videoPlays = num(
  one(`SELECT COUNT(*) c FROM access_logs WHERE resource_type='video' AND action='play'`),
  'c'
);
const videoProgressRows = num(one(`SELECT COUNT(*) c FROM video_progress`), 'c');
const videoProgressUsers = num(one(`SELECT COUNT(DISTINCT user_id) c FROM video_progress`), 'c');
const videoDurationSum = num(one(`SELECT COALESCE(SUM(duration),0) c FROM videos`), 'c');
// 完播率：position / duration >= 0.9
const videoCompleted = num(
  one(
    `SELECT COUNT(*) c FROM video_progress vp
       JOIN videos v ON v.id = vp.video_id
      WHERE v.duration > 0 AND (vp.position / v.duration) >= 0.9`
  ),
  'c'
);
const videoResumable = num(
  one(
    `SELECT COUNT(*) c FROM video_progress vp
       JOIN videos v ON v.id = vp.video_id
      WHERE v.duration > 0 AND vp.position > 0 AND (vp.position / v.duration) < 0.9`
  ),
  'c'
);

/* ------------------------------ 6. 下载与留资（G-07） ------------------------------ */
const pkgDownloadEvents = num(
  one(`SELECT COUNT(*) c FROM access_logs WHERE resource_type='package' AND action='download'`),
  'c'
);
const downloadTokens = num(one(`SELECT COUNT(*) c FROM download_tokens`), 'c');
const downloadTokensWithEmail = num(
  one(`SELECT COUNT(*) c FROM download_tokens WHERE email IS NOT NULL AND email <> ''`),
  'c'
);
const emailGateRows = num(one(`SELECT COUNT(*) c FROM email_gate`), 'c');
const emailGateDistinct = num(one(`SELECT COUNT(DISTINCT email) c FROM email_gate`), 'c');
const pkgDownloadCounterSum = num(
  one(`SELECT COALESCE(SUM(download_count),0) c FROM packages`),
  'c'
);
const pkgRequireEmail = num(
  one(`SELECT COUNT(*) c FROM packages WHERE deleted_at IS NULL AND require_email=1`),
  'c'
);

/* ------------------------------ 7. 留存：用户活跃结构 ------------------------------ */
const users = many(
  `SELECT id, username, role, status, last_login_at, created_at
     FROM users WHERE deleted_at IS NULL ORDER BY id`
);
const loginEvents = num(
  one(`SELECT COUNT(*) c FROM operation_logs WHERE action='login'`),
  'c'
);
const loginByUser = many(
  `SELECT username, COUNT(*) c, MAX(created_at) last_at
     FROM operation_logs WHERE action='login' GROUP BY username ORDER BY c DESC`
);
const weeklyDistinctConsumers = many(
  `SELECT strftime('%Y-W%W', created_at) wk,
          COUNT(DISTINCT COALESCE(CAST(user_id AS TEXT), 'ip:'||ip)) consumers,
          COUNT(*) events
     FROM access_logs
    WHERE action IN ('view','play','download')
    GROUP BY wk ORDER BY wk`
);

/* ------------------------------ 8. 运营位与配置 ------------------------------ */
const settingsRows = many(`SELECT key, value FROM settings`);
const settingsMap = Object.fromEntries(settingsRows.map((r) => [r.key, r.value]));
const opLogsByAction = many(
  `SELECT action, COUNT(*) c FROM operation_logs GROUP BY action ORDER BY c DESC`
);
const opLogRetentionDays = 180; // PRD §4.2 F-20 口径

/* ------------------------------ 9. 装配快照 ------------------------------ */
const snapshot = {
  meta: {
    product: 'Release Hub 资源发布台',
    generatedAt: AS_OF,
    dbPath: DB_PATH,
    script: 'app/server/scripts/metrics-baseline.js',
    sourceOfTruth: 'app/server/data/release-hub.db（只读）',
    note: '所有数值由真实库聚合，未做任何模拟；缺口指标在报告中列明为 V1.1 待办。',
  },
  supply,
  supplyBreakdown: { pkgByPlatform, pkgVersionLadder },
  pollution,
  traffic: {
    accessLogTotal: accessTotal,
    distinctIp,
    distinctUserId: distinctUser,
    anonymousAccessCount: anonAccess,
    anonymousAccessRatio: pct(anonAccess, accessTotal),
    byTypeAction: accessByTypeAction,
    byDay: accessByDay,
  },
  search: {
    searchEventTotal: searchTotal,
    distinctKeywords: num(
      one(`SELECT COUNT(DISTINCT keyword) c FROM access_logs WHERE action='search'`),
      'c'
    ),
    topKeywords: searchKeywords,
    // 近似口径：搜索后 30 分钟内无任何消费事件 → 视为「无结果/未点击」
    followedByViewWithin30m: searchFollowedByView,
    zeroResultApprox: searchZeroApprox,
    zeroResultRateApprox: pct(searchZeroApprox, searchTotal),
    clickThroughRateApprox: pct(searchFollowedByView, searchTotal),
    gap: 'access_logs 无 result_count / clicked 字段，G-03/G-04 精确口径需 V1.1 补埋点',
  },
  docs: {
    viewEvents: docViews,
    downloadEvents: docDownloads,
    viewCounterSum: docViewCounterSum,
    readCompleteEvents: 0,
    readCompleteRate: null,
    gap: '无 doc_read_complete 事件；G-05 精确口径需 V1.1 补埋点（滚动到底 / 停留 ≥60s）',
  },
  video: {
    playEvents: videoPlays,
    progressRows: videoProgressRows,
    progressUsers: videoProgressUsers,
    completed90pct: videoCompleted,
    resumableMidway: videoResumable,
    totalDurationSeconds: videoDurationSum,
    completionRate: pct(videoCompleted, videoProgressRows),
    resumeHitRateApprox: pct(videoResumable, videoProgressRows),
    gap: '无 video_resume_seek 事件；G-06 精确口径需 V1.1 补埋点',
  },
  download: {
    packageDownloadEvents: pkgDownloadEvents,
    downloadCounterSum: pkgDownloadCounterSum,
    downloadTokens,
    downloadTokensWithEmail,
    emailGateRows,
    emailGateDistinctEmail: emailGateDistinct,
    packagesRequireEmail: pkgRequireEmail,
    leadCaptureTotal: downloadTokensWithEmail + emailGateDistinct,
  },
  retention: {
    userRows: users,
    loginEvents,
    loginByUser,
    weeklyDistinctConsumers,
    gap: '无 user_key/deviceId 字段，无法按 PRD §1.4 剔除内部账号后计算 WEC；需 V1.1 补 events 表 + user_weekly_effective 物化',
  },
  operations: {
    operationLogTotal: num(one(`SELECT COUNT(*) c FROM operation_logs`), 'c'),
    byAction: opLogsByAction,
    retentionPolicyDays: opLogRetentionDays,
  },
  settings: settingsMap,
};

/* ------------------------------ 输出 ------------------------------ */
const json = JSON.stringify(snapshot, null, 2);
if (OUT_PATH) {
  const out = resolve(process.cwd(), OUT_PATH);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, json, 'utf8');
  console.log(`[metrics-baseline] 快照已写入：${out}`);
} else {
  console.log(json);
}

db.close();
} // end runSnapshot()
