/**
 * Release Hub 运维监控巡检脚本（零外部依赖，可独立运行）
 *
 * 用法：
 *   node scripts/monitor.js                 # 巡检并打印报告
 *   node scripts/monitor.js --json          # 输出 JSON（供计划任务/采集器消费）
 *   node scripts/monitor.js --quiet         # 只输出告警行
 *   node scripts/monitor.js --port 5178     # 指定服务端口（默认读 RH_PORT / 5178）
 *   node scripts/monitor.js --no-http       # 跳过 HTTP 探活（纯数据库/主机巡检）
 *   node scripts/monitor.js --window 10     # 请求日志统计窗口（分钟），默认 10
 *
 * 退出码（供 Windows 计划任务 / CI 判断级别）：
 *   0 = OK   全部检查通过
 *   1 = P2   存在 P2 告警（资源水位类，当日处理）
 *   2 = P1   存在 P1 告警（降级/劣化/超阈，工作时间 30 分钟内响应）
 *   3 = P0   存在 P0 告警（服务不可用/数据风险，15 分钟内响应并启动应急）
 *
 * 覆盖的三层指标（对齐 ops-monitoring.md §1）：
 *   可用性层：服务存活、核心接口可用、5xx 占比、证书临期
 *   性能层  ：P95 响应劣化、SQLite 锁等待、WAL 体积、磁盘水位、上传临时目录堆积
 *   业务层  ：业务量环比（静默故障）、下载票据使用率、检索索引一致性、存储与记录一致性
 */
import { existsSync, statSync, readdirSync, readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import {
  DB_PATH, DATA_DIR, STORAGE_DIR, TMP_DIR, BACKUP_DIR, LOG_DIR,
  DEFAULT_PORT, THRESHOLD, RESOURCE_TABLE,
  openReadOnly, q1, qAll, listLogFiles, analyzeRequestLogs,
  diskFree, dirSize, humanBytes, worstLevel, writeAlert, pct,
} from './ops-lib.js';

/* ------------------------------ 参数解析 ------------------------------ */
const argv = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const hasFlag = (name) => argv.includes(`--${name}`);

const PORT = Number(argOf('port', process.env.RH_PORT || DEFAULT_PORT));
const BASE = `http://127.0.0.1:${PORT}`;
const USE_HTTP = !hasFlag('no-http');
const USE_JSON = hasFlag('json');
const QUIET = hasFlag('quiet');
const WINDOW = Number(argOf('window', 10));

const results = [];
function add(level, name, detail, value, threshold, action) {
  results.push({ level, name, detail, value, threshold, action });
}

/* --------------------------- HTTP 探活工具 --------------------------- */
async function probe(path, timeoutMs = 3000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const t0 = Date.now();
  try {
    const res = await fetch(`${BASE}${path}`, { signal: ac.signal });
    const body = await res.text();
    return { ok: res.status >= 200 && res.status < 400, status: res.status, ms: Date.now() - t0, body };
  } catch (e) {
    return { ok: false, status: 0, ms: Date.now() - t0, body: '', error: e.message };
  } finally {
    clearTimeout(timer);
  }
}

/* ============================ 检查项实现 ============================ */

/**
 * A-01 服务存活（可用性层）
 * 依据：GET /api/v1/health 返回 {code:0,message:'ok',data:{service:'release-hub',time:...}}
 */
async function checkServiceAlive() {
  if (!USE_HTTP) {
    add('OK', 'A-01 服务存活', '已跳过（--no-http）', 'skipped', '-', '-');
    return;
  }
  const r = await probe('/api/v1/health');
  let healthy = r.ok;
  let note = '';
  if (r.ok) {
    try {
      const j = JSON.parse(r.body);
      healthy = j.code === 0 && j.data?.service === 'release-hub';
      note = `service=${j.data?.service} time=${j.data?.time}`;
    } catch {
      healthy = false;
      note = '响应非合法 JSON';
    }
  }
  if (healthy) {
    add('OK', 'A-01 服务存活', `健康检查通过（${note}）`, `${r.status} / ${r.ms}ms`, 'HTTP 200 且 code=0', '-');
  } else {
    add('P0', 'A-01 服务存活', `健康检查失败：${r.error || `HTTP ${r.status}`}；${note}`, `${r.status} / ${r.ms}ms`, 'HTTP 200 且 code=0',
      '立即确认进程是否存活；未存活则按 §6.1 重启，连续 2 次失败即升级为电话通知');
  }
}

/**
 * A-02 核心接口可用性（可用性层）
 * 依据真实存在的门户/搜索接口
 */
async function checkCoreEndpoints() {
  if (!USE_HTTP) {
    add('OK', 'A-02 核心接口可用', '已跳过（--no-http）', 'skipped', '-', '-');
    return;
  }
  const eps = [
    ['/api/v1/portal/home', '门户首页'],
    ['/api/v1/documents', '文档列表'],
    ['/api/v1/packages', '安装包列表'],
    ['/api/v1/videos', '视频列表'],
    ['/api/v1/search?q=%E5%AE%89%E8%A3%85', '全局搜索'],
  ];
  const failed = [];
  for (const [p, name] of eps) {
    const r = await probe(p);
    if (!r.ok) failed.push(`${name}(${p})→HTTP ${r.status}`);
  }
  if (!failed.length) {
    add('OK', 'A-02 核心接口可用', `${eps.length} 个核心接口全部 2xx`, `${eps.length}/${eps.length}`, '全部 2xx', '-');
  } else if (failed.length >= eps.length) {
    add('P0', 'A-02 核心接口可用', `全部核心接口不可用：${failed.join('；')}`, `0/${eps.length}`, '全部 2xx',
      '判定为服务级故障，立即进入 §6.1 服务宕机预案');
  } else {
    add('P1', 'A-02 核心接口可用', `部分核心接口异常：${failed.join('；')}`, `${eps.length - failed.length}/${eps.length}`, '全部 2xx',
      '按 §6.2 定位是否单接口缺陷；30 分钟内未恢复升级 P0');
  }
}

/**
 * A-03 5xx 错误率与 P95 响应（性能层 + 可用性层）
 * 数据源：服务端请求日志（src/index.js 输出格式），经 scripts/ops-lib.js 解析
 */
function checkRequestLogMetrics() {
  const files = listLogFiles(LOG_DIR);
  if (!files.length) {
    add('P2', 'A-03 请求日志指标', `未找到请求日志文件（目录 ${LOG_DIR}）；5xx 率与 P95 无法计算`, 'no-log', '存在 .log 文件',
      '配置服务启动方式将 stdout 重定向到 data/logs/app-YYYYMMDD.log（见 §9 命令速查）');
    return;
  }
  const m = analyzeRequestLogs(files, WINDOW);
  if (!m.totalApiRequests) {
    add('P2', 'A-03 请求日志指标', `最近 ${WINDOW} 分钟窗口内无 API 请求样本，无法判定 5xx 率与 P95`, '0 samples', '样本数 > 0',
      '确认服务是否有真实流量；若无流量则标记为「静默故障」候选（见 C-01）');
    return;
  }
  if (m.err5xxRate > THRESHOLD.errorRate.alert) {
    add('P1', 'A-03a 5xx 错误率突增', `最近 ${WINDOW} 分钟 5xx ${m.err5xx} 次 / 共 ${m.totalApiRequests} 次请求`, pct(m.err5xxRate),
      '> 1% 持续 5 分钟', '立即查看 data/logs 下 [error] 行定位异常接口；5 分钟内未止血按 P0 升级');
  } else if (m.err5xxRate > THRESHOLD.errorRate.warn) {
    add('P2', 'A-03a 5xx 错误率突增', `最近 ${WINDOW} 分钟 5xx ${m.err5xx} 次 / 共 ${m.totalApiRequests} 次请求`, pct(m.err5xxRate),
      '> 0.1%', '当日工作窗口排查慢接口与异常分支');
  } else {
    add('OK', 'A-03a 5xx 错误率', `最近 ${WINDOW} 分钟 5xx ${m.err5xx} 次 / 共 ${m.totalApiRequests} 次请求`, pct(m.err5xxRate), '< 1%', '-');
  }

  const p95Threshold = THRESHOLD.latency.default;
  if (m.p95 > p95Threshold) {
    add('P1', 'A-03b P95 响应劣化', `P95=${m.p95}ms（P50=${m.p50}ms，P99=${m.p99}ms，max=${m.max}ms）；最慢：${m.slowPaths.map((s) => `${s.path}(${s.p95}ms)`).join('、') || '-'}`,
      `${m.p95}ms`, `> ${p95Threshold}ms 持续 10 分钟`, '对照 §4 容量瓶颈预判表定位瓶颈层；先止血后查因');
  } else {
    add('OK', 'A-03b P95 响应', `P95=${m.p95}ms（P50=${m.p50}ms），样本 ${m.totalApiRequests}`, `${m.p95}ms`, `< ${p95Threshold}ms`, '-');
  }
}

/**
 * B-01 磁盘水位（性能层）
 */
function checkDisk() {
  const d = diskFree(DATA_DIR);
  if (!d.freeBytes) {
    add('P2', 'B-01 磁盘水位', '无法读取磁盘剩余空间（statfs 不可用）', 'unknown', '可读', '人工用 df/explorer 核对');
    return;
  }
  const freeGB = d.freeBytes / 1024 ** 3;
  const usedPct = d.totalBytes ? (d.totalBytes - d.freeBytes) / d.totalBytes : 0;
  const t = THRESHOLD.disk;
  let level = 'OK';
  let action = '-';
  if (freeGB < t.p0FreeGB) {
    level = 'P0';
    action = '立即停止上传入口（临时下线 /packages/upload/init）并清理临时目录；按 §6.2 磁盘写满预案处理';
  } else if (freeGB < t.p1FreeGB) {
    level = 'P1';
    action = '清理 data/tmp 残留与过期备份；排查大文件上传；当日必须扩容或转移存储';
  } else if (freeGB < t.p2FreeGB || usedPct * 100 > t.p2UsedPct) {
    level = 'P2';
    action = '进入磁盘清理清单（§9 巡检表），当日处理';
  }
  add(level, 'B-01 磁盘水位', `剩余 ${humanBytes(d.freeBytes)}（${freeGB.toFixed(2)} GB），已用 ${(usedPct * 100).toFixed(1)}%；数据目录 ${DATA_DIR}`,
    `${freeGB.toFixed(2)} GB`, `剩余 < ${t.p1FreeGB} GB 告警 / < ${t.p0FreeGB} GB 紧急`, action);
}

/**
 * B-02 WAL 体积 + B-03 数据库完整性（性能层）
 * 依据：db-instance.js 设置 journal_mode=WAL；WAL 需靠 checkpoint 回收
 */
function checkWalAndDb(db) {
  const walPath = `${DB_PATH}-wal`;
  let walBytes = 0;
  try {
    walBytes = existsSync(walPath) ? statSync(walPath).size : 0;
  } catch {
    /* ignore */
  }
  const walMB = walBytes / 1024 ** 2;
  let level = 'OK';
  let action = '-';
  if (walMB > THRESHOLD.wal.p1MB) {
    level = 'P1';
    action = '执行 `node scripts/monitor.js --checkpoint` 触发 wal_checkpoint(TRUNCATE)；仍不降则排查长事务';
  } else if (walMB > THRESHOLD.wal.p2MB) {
    level = 'P2';
    action = '安排 checkpoint 回收 WAL 空间';
  }
  add(level, 'B-02 WAL 体积', `WAL 文件 ${walMB.toFixed(2)} MB（${walPath}）`, `${walMB.toFixed(2)} MB`,
    `> ${THRESHOLD.wal.p2MB} MB 关注 / > ${THRESHOLD.wal.p1MB} MB 告警`, action);

  const qc = q1(db, 'PRAGMA quick_check');
  const integrity = qc?.quick_check ?? 'unknown';
  if (integrity === 'ok') {
    const pc = q1(db, 'PRAGMA page_count');
    const fl = q1(db, 'PRAGMA freelist_count');
    const ps = q1(db, 'PRAGMA page_size');
    const dbMB = (pc.page_count * ps.page_size) / 1024 ** 2;
    const frag = pc.page_count ? fl.freelist_count / pc.page_count : 0;
    let l2 = 'OK';
    let a2 = '-';
    if (frag > 0.3) {
      l2 = 'P2';
      a2 = '碎片率偏高，执行 `VACUUM` 回收空间（需停服或低峰执行）';
    }
    add(l2, 'B-03 数据库完整性', `PRAGMA quick_check = ${integrity}；主库 ${dbMB.toFixed(2)} MB，页数 ${pc.page_count}，空闲页 ${fl.freelist_count}（${(frag * 100).toFixed(1)}%）`,
      integrity, 'quick_check = ok', a2);
  } else {
    add('P0', 'B-03 数据库完整性', `PRAGMA quick_check 返回 ${integrity}，数据库可能损坏`, integrity, 'quick_check = ok',
      '立即停止写入并执行 §6.3 数据库损坏预案：用最近备份恢复，禁止继续在损坏库上写入');
  }
}

/**
 * B-04 SQLite 写锁等待（性能层）
 * 依据：node:sqlite 同步 API 单写者；db-instance.js 未设置 busy_timeout（实测 busy_timeout=0）
 */
function checkWriteLock(db) {
  const t0 = Date.now();
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec('ROLLBACK');
    const cost = Date.now() - t0;
    if (cost > 200) {
      add('P1', 'B-04 SQLite 写锁等待', `写锁获取耗时 ${cost}ms`, `${cost}ms`, '> 200ms',
        '检查是否有长事务/大文件合并占用写锁；合并任务并发限流（§4.3）');
    } else {
      add('OK', 'B-04 SQLite 写锁', `写锁获取正常，耗时 ${cost}ms（busy_timeout 未设置，SQLITE_BUSY 将立即失败）`, `${cost}ms`, '< 200ms', '-');
    }
  } catch (e) {
    const busy = /SQLITE_BUSY|database is locked/i.test(String(e.message));
    add(busy ? 'P1' : 'P0', 'B-04 SQLite 写锁等待', `写锁获取失败：${e.message}`, 'locked', '可立即获取写锁',
      busy ? '数据库被长事务占用；查 tmp 合并任务与长事务；必要时按 §6.3 处置' : '写锁异常，立即按 §6.3 数据库故障预案处理');
  }
}

/**
 * C-06 已发布资源供给数单日跌幅（运营侧指标，2026-11-04 由增长运营师提出）
 * 理由：QA 污染生产库时供给数会瞬间从 10 跌到 1，这是「内容资产丢失」最灵敏的信号，
 *       比「业务量骤降」更早暴露「资源被误删/被测试数据覆盖」。
 * 数据源：documents / videos / packages 的 published|release 计数（按 created_at 落在今天 vs 昨天）
 */
function checkSupplyDrop(db) {
  const todayStart = "datetime('now','localtime','start of day')";
  const yesterdayStart = "datetime('now','localtime','start of day','-1 day')";
  const todayEnd = "datetime('now','localtime','start of day','+1 day')";

  const countPublished = (from, to) => {
    const docs = q1(db, `SELECT COUNT(*) c FROM documents WHERE status='published' AND deleted_at IS NULL AND created_at >= ${from} AND created_at < ${to}`).c;
    const vids = q1(db, `SELECT COUNT(*) c FROM videos WHERE status='published' AND deleted_at IS NULL AND created_at >= ${from} AND created_at < ${to}`).c;
    const pkgs = q1(db, `SELECT COUNT(*) c FROM packages WHERE status='release' AND deleted_at IS NULL AND created_at >= ${from} AND created_at < ${to}`).c;
    return { total: docs + vids + pkgs, docs, vids, pkgs };
  };

  const today = countPublished(todayStart, todayEnd);
  const yesterday = countPublished(yesterdayStart, todayStart);

  // 同时统计「当前在架总量」（含历史累积），跌幅用同口径对比
  const liveTotal = q1(db, `
    SELECT (SELECT COUNT(*) FROM documents WHERE status='published' AND deleted_at IS NULL)
         + (SELECT COUNT(*) FROM videos   WHERE status='published' AND deleted_at IS NULL)
         + (SELECT COUNT(*) FROM packages WHERE status='release'  AND deleted_at IS NULL) AS c`).c;

  const drop = yesterday.total > 0 ? (yesterday.total - today.total) / yesterday.total : 0;
  const liveDrop = yesterday.total > 0 ? (yesterday.total - liveTotal) / yesterday.total : 0;

  if (yesterday.total < 3) {
    add('P2', 'C-06 供给数单日跌幅', `昨日新增发布 ${yesterday.total} 条（基线样本不足），在架总量 ${liveTotal} 条`, `今日 ${today.total}`,
      `跌幅 > ${THRESHOLD.supply.dropPct * 100}%`, '样本不足属正常；确认是否有真实发布动作');
  } else if (drop > THRESHOLD.supply.dropPct || liveDrop > THRESHOLD.supply.liveDropPct) {
    add('P1', 'C-06 供给数单日跌幅（内容资产丢失信号）',
      `昨日新增发布 ${yesterday.total} 条 → 今日 ${today.total} 条（跌 ${(drop * 100).toFixed(1)}%）；当前在架总量 ${liveTotal} 条（较昨日跌 ${(liveDrop * 100).toFixed(1)}%）`,
      `${today.total} vs ${yesterday.total}`, `跌幅 > ${THRESHOLD.supply.dropPct * 100}% 或跌破基线 ${THRESHOLD.supply.liveDropPct * 100}%`,
      '立即核对：是否有误删/重播种/测试数据覆盖生产库；查 operation_logs 的 delete 记录；必要时从备份恢复');
  } else {
    add('OK', 'C-06 供给数单日跌幅', `昨日新增发布 ${yesterday.total} 条 → 今日 ${today.total} 条（跌 ${(drop * 100).toFixed(1)}%）；在架总量 ${liveTotal} 条`,
      `${today.total} vs ${yesterday.total}`, `跌幅 ≤ ${THRESHOLD.supply.dropPct * 100}%`, '-');
  }
}

/**
 * C-07 安装包文件落盘率（运营侧指标，2026-11-04 由增长运营师提出）
 * 理由：直接对应 D-01「发布了但下不了」——账面有记录但物理文件缺失，
 *       用户点下载会得到 404 FILE_UNAVAILABLE。
 */
function checkPackageFileOnDisk(db) {
  const rows = qAll(db, `
    SELECT id, name, version, status, file_path, file_size
    FROM packages WHERE status IN ('release','beta') AND deleted_at IS NULL`);
  const missing = rows.filter((r) => !r.file_path || !existsSync(r.file_path));
  const emptySize = rows.filter((r) => !r.file_path && Number(r.file_size) > 0);

  if (missing.length) {
    add('P1', 'C-07 安装包文件落盘率', `${missing.length}/${rows.length} 个在架安装包无物理文件：${missing.map((r) => `#${r.id} ${r.name} ${r.version}`).slice(0, 6).join('、')}${missing.length > 6 ? ' …' : ''}`,
      `${missing.length} 个缺失`, '在架包 100% 有物理文件',
      '用户下载会 404 FILE_UNAVAILABLE；按 §6.7 从备份的 storage 打包恢复，或重新上传；同步核对 D-03');
  } else {
    add('OK', 'C-07 安装包文件落盘率', `${rows.length} 个在架安装包全部有物理文件${emptySize.length ? `（其中 ${emptySize.length} 个账面 size>0 但路径为空，需复核）` : ''}`,
      `${rows.length - missing.length}/${rows.length}`, '100% 有物理文件',
      emptySize.length ? '账面大小与文件不一致，需核对 file_size 与实际文件大小' : '-');
  }
}

/**
 * C-08 搜索零结果率（运营侧指标，2026-11-04 由增长运营师提出，阈值由 60% 下调到 40%）
 * 理由：零结果率是检索质量最早的预警信号；当前基线约 30%，60% 的阈值要等到内容几乎清空才触发，太晚。
 * 数据源：access_logs 中 action='search' 的 keyword → 在 search_index 中查命中
 */
function checkZeroResultRate(db) {
  const searches = qAll(db, `
    SELECT DISTINCT keyword FROM access_logs
    WHERE action='search' AND keyword IS NOT NULL AND keyword != ''
      AND created_at >= datetime('now','localtime','-7 days')`);
  if (!searches.length) {
    add('P2', 'C-08 搜索零结果率', '近 7 天无搜索埋点，无法计算零结果率', 'no-sample', '有搜索样本', '确认是否有真实用户搜索行为');
    return;
  }
  let zero = 0;
  const zeroTerms = [];
  for (const s of searches) {
    const kw = String(s.keyword);
    const like = q1(db, `
      SELECT COUNT(*) c FROM search_index
      WHERE title LIKE ? OR body LIKE ? OR tags LIKE ?`, `%${kw}%`, `%${kw}%`, `%${kw}%`).c;
    const terms = q1(db, 'SELECT COUNT(*) c FROM search_terms WHERE term = ?', kw).c;
    if (like === 0 && terms === 0) {
      zero += 1;
      if (zeroTerms.length < 10) zeroTerms.push(kw);
    }
  }
  const rate = zero / searches.length;
  if (rate > THRESHOLD.zeroResult.alertRate) {
    add('P1', 'C-08 搜索零结果率', `近 7 天 ${searches.length} 个不同搜索词中 ${zero} 个零结果（${(rate * 100).toFixed(1)}%）：${zeroTerms.join('、')}`,
      `${(rate * 100).toFixed(1)}%`, `> ${THRESHOLD.zeroResult.alertRate * 100}%`,
      '检索质量预警：核对内容是否缺失/索引是否漂移（见 C-04/C-05）；输出零结果词清单交内容侧补齐');
  } else if (rate > THRESHOLD.zeroResult.warnRate) {
    add('P2', 'C-08 搜索零结果率', `近 7 天 ${searches.length} 个不同搜索词中 ${zero} 个零结果（${(rate * 100).toFixed(1)}%）：${zeroTerms.join('、')}`,
      `${(rate * 100).toFixed(1)}%`, `> ${THRESHOLD.zeroResult.warnRate * 100}%`, '关注内容覆盖度');
  } else {
    add('OK', 'C-08 搜索零结果率', `近 7 天 ${searches.length} 个不同搜索词，零结果 ${zero} 个（${(rate * 100).toFixed(1)}%）`,
      `${(rate * 100).toFixed(1)}%`, `≤ ${THRESHOLD.zeroResult.warnRate * 100}%`, '-');
  }
}

/**
 * C-09 检索索引行数 vs 业务表行数偏差（2026-11-04 由研发师建议）
 * 理由：fs 的断言 V-18 建议 —— 正常应基本相等，偏差持续增大即说明有删除未同步索引。
 */
function checkIndexRowCountDrift(db) {
  const idx = q1(db, `
    SELECT COUNT(DISTINCT resource_type || '#' || resource_id) c
    FROM search_index WHERE resource_type IN ('document','video','package')`).c;
  const biz = q1(db, `
    SELECT (SELECT COUNT(*) FROM documents WHERE deleted_at IS NULL)
         + (SELECT COUNT(*) FROM videos   WHERE deleted_at IS NULL)
         + (SELECT COUNT(*) FROM packages WHERE deleted_at IS NULL) AS c`).c;
  const diff = idx - biz;
  if (diff > 0) {
    add('P1', 'C-09 索引行数偏差', `search_index 有效资源 ${idx} 条 vs 业务表在架 ${biz} 条，索引多出 ${diff} 条（疑似删除未同步索引）`,
      `diff=+${diff}`, 'diff ≈ 0',
      '按 §6.5 执行 node scripts/reindex-search.js 重建索引；根治需修 searchRepo.js 的删除类型（BUG-OPS-01）');
  } else if (diff < 0) {
    add('P1', 'C-09 索引行数偏差', `search_index 有效资源 ${idx} 条 vs 业务表在架 ${biz} 条，索引缺少 ${-diff} 条（有资源未进索引）`,
      `diff=${diff}`, 'diff ≈ 0', '按 §6.5 重建索引；对未进索引的资源确认是否需要被搜到');
  } else {
    add('OK', 'C-09 索引行数偏差', `search_index 有效资源 ${idx} 条 = 业务表在架 ${biz} 条，无偏差`, 'diff=0', 'diff ≈ 0', '-');
  }
}

/**
 * C-01 业务量与静默故障（业务层）
 * 数据源：access_logs（resource_type/action/created_at）
 */
function checkBusinessVolume(db) {
  const hourly = qAll(db, `
    SELECT strftime('%Y-%m-%d %H:00', created_at) AS bucket, COUNT(*) AS c
    FROM access_logs
    WHERE created_at >= datetime('now','localtime','-48 hours')
    GROUP BY bucket ORDER BY bucket`);
  const byHour = new Map(hourly.map((r) => [r.bucket, r.c]));
  const now = new Date();
  const bucketOf = (d) => {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:00`;
  };
  const cur = byHour.get(bucketOf(now)) ?? 0;
  const prev = byHour.get(bucketOf(new Date(now.getTime() - 3600000))) ?? 0;
  const baseline = prev;

  if (baseline < THRESHOLD.business.minBaseline) {
    add('P2', 'C-01 业务量环比', `上一小时访问量 ${baseline}（低于基线阈值 ${THRESHOLD.business.minBaseline}），环比不可判定`, `cur vs ${baseline}`,
      `跌幅 > ${THRESHOLD.business.dropPct * 100}%`, '样本不足属正常；确认是否有真实用户流量');
  } else {
    const drop = (baseline - cur) / baseline;
    if (drop > THRESHOLD.business.dropPct) {
      add('P1', 'C-01 业务量环比（静默故障信号）', `本小时访问量 ${cur}，上一小时 ${baseline}，环比下跌 ${(drop * 100).toFixed(1)}%（阈值 ${THRESHOLD.business.dropPct * 100}%）`,
        `${cur} vs ${baseline}`, `跌幅 > ${THRESHOLD.business.dropPct * 100}%`,
        '资源层正常但业务量骤降 = 静默故障：立即核对搜索/下载链路是否 5xx 或鉴权失败');
    } else {
      add('OK', 'C-01 业务量环比', `本小时访问量 ${cur}，上一小时 ${baseline}，环比 ${drop >= 0 ? '下跌' : '上涨'} ${Math.abs(drop * 100).toFixed(1)}%`,
        `${cur} vs ${baseline}`, `跌幅 ≤ ${THRESHOLD.business.dropPct * 100}%`, '-');
    }
  }

  const act = qAll(db, `
    SELECT resource_type, action, COUNT(*) AS c
    FROM access_logs
    WHERE created_at >= datetime('now','localtime','-24 hours')
    GROUP BY resource_type, action ORDER BY c DESC`);
  add('OK', 'C-02 业务动作分布（近 24h）', act.length ? act.map((r) => `${r.resource_type}/${r.action}=${r.c}`).join('，') : '近 24h 无访问埋点',
    act.reduce((s, r) => s + r.c, 0), '仅观测', '-');

  const tk = q1(db, `
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN used = 1 THEN 1 ELSE 0 END) AS used,
           SUM(CASE WHEN expires_at < datetime('now','localtime') AND used = 0 THEN 1 ELSE 0 END) AS expired_unused
    FROM download_tokens`);
  const total = tk?.total ?? 0;
  const used = tk?.used ?? 0;
  const expiredUnused = tk?.expired_unused ?? 0;
  if (total > 0 && used === 0 && expiredUnused === total) {
    add('P2', 'C-03 下载票据使用率', `已签发 ${total} 张票据，使用 0 张，全部过期未使用`, `0/${total}`, '使用率 > 0',
      '核对前端下载入口是否正常取票；排查票据签发后是否因文件缺失导致下载失败');
  } else {
    add('OK', 'C-03 下载票据使用率', `已签发 ${total} 张，已使用 ${used} 张，过期未使用 ${expiredUnused} 张`, `${used}/${total}`, '仅观测', '-');
  }
}

/**
 * C-04 / C-05 检索索引一致性（业务层 · 对应 §6.5 索引漂移预案）
 */
function checkSearchIndexConsistency(db) {
  const orphanFts = q1(db, `
    SELECT COUNT(*) AS c FROM (
      SELECT DISTINCT resource_type, resource_id FROM search_index
      EXCEPT
      SELECT DISTINCT resource_type, resource_id FROM search_terms)`);
  const orphanTerms = q1(db, `
    SELECT COUNT(*) AS c FROM (
      SELECT DISTINCT resource_type, resource_id FROM search_terms
      EXCEPT
      SELECT DISTINCT resource_type, resource_id FROM search_index)`);
  const ftsRows = q1(db, 'SELECT COUNT(*) AS c FROM search_index')?.c ?? 0;
  const termRows = q1(db, 'SELECT COUNT(*) AS c FROM search_terms')?.c ?? 0;

  if (orphanFts.c > 0 || orphanTerms.c > 0) {
    add('P1', 'C-04 检索索引一致性', `search_index 与 search_terms 漂移：仅 FTS 侧存在 ${orphanFts.c} 个资源，仅倒排侧存在 ${orphanTerms.c} 个资源（FTS ${ftsRows} 行 / 倒排 ${termRows} 行）`,
      `drift=${orphanFts.c + orphanTerms.c}`, '两侧资源集合完全一致',
      '按 §6.5 执行索引重建（重建前先备份）；确认受影响资源是否已被软删却仍可被搜到');
  } else {
    add('OK', 'C-04 检索索引一致性', `两侧资源集合一致（FTS ${ftsRows} 行 / 倒排 ${termRows} 行）`, 'consistent', '两侧完全一致', '-');
  }

  const orphanDetail = [];
  for (const [rtype, table] of Object.entries(RESOURCE_TABLE)) {
    const rows = qAll(db, 'SELECT resource_id FROM search_index WHERE resource_type = ?', rtype);
    for (const r of rows) {
      const biz = q1(db, `SELECT deleted_at FROM ${table} WHERE id = ?`, Number(r.resource_id));
      if (!biz) orphanDetail.push(`${rtype}#${r.resource_id}(业务无此记录)`);
      else if (biz.deleted_at) orphanDetail.push(`${rtype}#${r.resource_id}(已软删但仍可搜)`);
    }
  }
  if (orphanDetail.length) {
    add('P1', 'C-05 可搜集合 vs 门户可见集合', `发现 ${orphanDetail.length} 条「已删除/不存在却仍在检索索引」的记录：${orphanDetail.slice(0, 8).join('、')}${orphanDetail.length > 8 ? ' …' : ''}`,
      orphanDetail.length, '差集为空（PRD F-02-R8）',
      '立即执行 §6.5 索引重建修复；这是「已下架内容仍可被搜到」的合规风险');
  } else {
    add('OK', 'C-05 可搜集合 vs 门户可见集合', '检索索引中的资源与业务表可见集合完全一致（差集为空）', 0, '差集为空', '-');
  }
}

/**
 * B-05 上传临时目录堆积（性能层 · 对应 §6.6）
 */
function checkTmpResidue(db) {
  const size = dirSize(TMP_DIR);
  const mb = size.bytes / 1024 ** 2;
  const sessions = qAll(db, `
    SELECT upload_id, file_name, status, updated_at, file_size
    FROM upload_sessions WHERE status != 'merged' ORDER BY updated_at`);
  const stale = qAll(db, `
    SELECT upload_id, file_name, updated_at FROM upload_sessions
    WHERE status != 'merged' AND updated_at < datetime('now','localtime','-24 hours')`);

  let level = 'OK';
  let action = '-';
  if (mb > THRESHOLD.tmp.p1MB || stale.length > 20) {
    level = 'P1';
    action = '按 §6.6 清理 data/tmp 残留（先确认无进行中上传），并把过期清理做成定时任务';
  } else if (mb > 512 || stale.length > 0) {
    level = 'P2';
    action = '清理 data/tmp 残留分片；核对 upload_sessions 是否有卡在 uploading 的会话';
  }
  add(level, 'B-05 上传临时目录', `data/tmp 占用 ${mb.toFixed(2)} MB / ${size.files} 个分片文件；未完成上传会话 ${sessions.length} 个，其中超 24h 的 ${stale.length} 个`,
    `${mb.toFixed(2)} MB`, `> ${THRESHOLD.tmp.p1MB} MB 或滞留会话过多告警`, action);
}

/**
 * D-01 / D-02 备份新鲜度与保留份数（备份层）
 */
function checkBackup(db) {
  if (!existsSync(BACKUP_DIR)) {
    add('P1', 'D-01 备份新鲜度', `备份目录不存在：${BACKUP_DIR}`, 'missing', '目录存在且有备份文件',
      '立即执行首次备份：`node scripts/backup.js`');
    return;
  }
  let entries = [];
  try {
    entries = readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db') || f.endsWith('.db.gz'));
  } catch {
    /* ignore */
  }
  if (!entries.length) {
    add('P1', 'D-01 备份新鲜度', `备份目录为空：${BACKUP_DIR}`, 'empty', '至少 1 份备份', '立即执行首次备份');
    return;
  }
  const files = entries.map((f) => {
    const p = `${BACKUP_DIR}\\${f}`;
    let st;
    try {
      st = statSync(p);
    } catch {
      return null;
    }
    return { name: f, path: p, size: st.size, ageH: (Date.now() - st.mtimeMs) / 3600000 };
  }).filter(Boolean).sort((a, b) => a.ageH - b.ageH);

  const newest = files[0];
  let level = 'OK';
  let action = '-';
  if (newest.ageH > THRESHOLD.backup.p2AgeHours) {
    level = 'P1';
    action = '备份已超 48h 未更新，立即补备份并排查定时任务';
  } else if (newest.ageH > THRESHOLD.backup.p1AgeHours) {
    level = 'P1';
    action = '备份已超 26h 未更新，检查备份计划任务是否执行失败';
  }
  add(level, 'D-01 备份新鲜度', `共 ${files.length} 份备份，最新 ${newest.name}（${humanBytes(newest.size)}，${newest.ageH.toFixed(1)} 小时前）`,
    `${newest.ageH.toFixed(1)}h`, `< ${THRESHOLD.backup.p1AgeHours}h`, action);

  if (files.length > THRESHOLD.backup.keep) {
    add('P2', 'D-02 备份保留份数', `备份 ${files.length} 份，超过保留上限 ${THRESHOLD.backup.keep} 份`, files.length, `<= ${THRESHOLD.backup.keep}`,
      '运行备份脚本时按保留策略自动淘汰最旧副本');
  } else {
    add('OK', 'D-02 备份保留份数', `备份 ${files.length} 份（保留上限 ${THRESHOLD.backup.keep}）`, files.length, `<= ${THRESHOLD.backup.keep}`, '-');
  }
}

/**
 * D-03 存储与业务记录一致性（数据完整性）
 */
function checkStorageConsistency(db) {
  const pkgs = qAll(db, "SELECT id, file_name, file_path FROM packages WHERE file_path != '' AND deleted_at IS NULL");
  const vids = qAll(db, "SELECT id, title, file_path FROM videos WHERE file_path IS NOT NULL AND file_path != '' AND deleted_at IS NULL");
  const missing = [];
  for (const p of pkgs) if (!existsSync(p.file_path)) missing.push(`package#${p.id}(${p.file_name})`);
  for (const v of vids) if (!existsSync(v.file_path)) missing.push(`video#${v.id}(${v.title})`);
  const storage = dirSize(STORAGE_DIR);
  if (missing.length) {
    add('P1', 'D-03 存储与记录一致性', `${missing.length} 条记录的物理文件缺失：${missing.slice(0, 10).join('、')}`, missing.length, '0',
      '缺失文件会导致下载 404 FILE_UNAVAILABLE；按 §6.7 从备份恢复文件，并核对 packages.file_path 记录');
  } else {
    add('OK', 'D-03 存储与记录一致性', `安装包 ${pkgs.length} 个 / 视频 ${vids.length} 个文件均存在；storage 占用 ${humanBytes(storage.bytes)}（${storage.files} 个文件）`,
      0, '0', '-');
  }
}

/**
 * A-04 证书临期（可用性层）
 * 当前部署形态为 HTTP（单端口 5178 由 Express 托管），无 TLS 证书；
 * 在 Nginx/IIS 前置 HTTPS 后，此项自动生效（通过 RH_TLS_CERT 指定证书文件）。
 */
function checkCertificate() {
  const certPath = process.env.RH_TLS_CERT;
  if (!certPath) {
    add('OK', 'A-04 证书有效期', '当前为 HTTP 内网部署，未配置 RH_TLS_CERT，证书项不适用；对外 HTTPS 前置后需设置该变量', 'n/a', '到期前 30/7/1 天分级提醒', '-');
    return;
  }
  if (!existsSync(certPath)) {
    add('P2', 'A-04 证书有效期', `RH_TLS_CERT 指向的证书文件不存在：${certPath}`, 'missing', '文件存在', '核对证书路径配置');
    return;
  }
  try {
    const cert = new X509Certificate(readFileSync(certPath));
    const daysLeft = (new Date(cert.validTo) - Date.now()) / 86400000;
    let level = 'OK';
    let action = '-';
    if (daysLeft < THRESHOLD.cert.p0Days) {
      level = 'P0';
      action = '证书已过期/即将过期：立即续期替换（§6.8）';
    } else if (daysLeft < THRESHOLD.cert.p1Days) {
      level = 'P1';
      action = '证书 7 天内到期：立即续期';
    } else if (daysLeft < THRESHOLD.cert.p2Days) {
      level = 'P2';
      action = '证书 30 天内到期：安排续期';
    }
    add(level, 'A-04 证书有效期', `证书 ${certPath} 有效期至 ${cert.validTo}，剩余 ${daysLeft.toFixed(1)} 天`, `${daysLeft.toFixed(1)} 天`,
      '到期前 30/7/1 天分级提醒', action);
  } catch (e) {
    add('P2', 'A-04 证书有效期', `证书解析失败：${e.message}`, 'parse-error', '可解析', '人工核对证书');
  }
}

/* ============================ 主流程 ============================ */
async function main() {
  let db = null;
  try {
    db = openReadOnly();
  } catch (e) {
    add('P0', 'X-01 数据库可访问', `无法打开数据库：${e.message}`, 'open-failed', '可只读打开', '检查 data/release-hub.db 是否存在与文件权限');
  }

  await checkServiceAlive();
  await checkCoreEndpoints();
  checkRequestLogMetrics();

  if (db) {
    checkDisk();
    checkWalAndDb(db);
    checkWriteLock(db);
    checkBusinessVolume(db);
    checkSupplyDrop(db);
    checkPackageFileOnDisk(db);
    checkZeroResultRate(db);
    checkIndexRowCountDrift(db);
    checkSearchIndexConsistency(db);
    checkTmpResidue(db);
    checkBackup(db);
    checkStorageConsistency(db);
  }
  checkCertificate();

  const level = worstLevel(results.map((r) => r.level));
  const exitCode = { P0: 3, P1: 2, P2: 1, OK: 0 }[level];

  if (USE_JSON) {
    console.log(JSON.stringify({
      ts: new Date().toISOString(),
      level,
      exitCode,
      port: PORT,
      db: DB_PATH,
      checks: results,
    }, null, 2));
  } else {
    printReport(level, exitCode);
  }

  if (level !== 'OK') {
    const alertFile = writeAlert({
      level,
      summary: results.filter((r) => r.level !== 'OK').map((r) => `${r.level} ${r.name}: ${r.detail}`).join(' | '),
      exitCode,
    });
    if (!USE_JSON && !QUIET) console.log(`\n告警已落盘: ${alertFile}`);
  }

  if (db) db.close();
  process.exit(exitCode);
}

function printReport(level, exitCode) {
  const pad = (s, n) => {
    const w = [...String(s)].reduce((a, ch) => a + (/[\u4e00-\u9fff]/.test(ch) ? 2 : 1), 0);
    return String(s) + ' '.repeat(Math.max(0, n - w));
  };
  console.log('='.repeat(96));
  console.log(` Release Hub 运维巡检报告   时间=${new Date().toLocaleString('zh-CN')}   端口=${PORT}   库=${DB_PATH}`);
  console.log('='.repeat(96));
  if (QUIET) {
    for (const r of results.filter((x) => x.level !== 'OK')) {
      console.log(`${r.level}  ${r.name}  ${r.detail}  → ${r.action}`);
    }
    console.log('-'.repeat(96));
    console.log(`总体级别: ${level}    退出码: ${exitCode}`);
    return;
  }
  for (const r of results) {
    console.log(`[${r.level}] ${pad(r.name, 26)} ${r.detail}`);
    if (r.action && r.action !== '-') console.log(`       ${' '.repeat(25)}处置动作: ${r.action}`);
  }
  console.log('-'.repeat(96));
  console.log(`总体级别: ${level}    退出码: ${exitCode}   （0=OK 1=P2 2=P1 3=P0）`);
}

main().catch((e) => {
  console.error('[monitor] 巡检脚本异常:', e);
  process.exit(3);
});
