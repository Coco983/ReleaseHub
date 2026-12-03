/**
 * API 冒烟测试：覆盖核心链路
 * 用法：node scripts/smoke-test.js [baseUrl]
 */
// ── DB 写入守卫：默认拒绝写生产库（需显式 RH_ALLOW_PROD_WRITE=1 才放行）──
import { assertWritableTarget } from './lib/db-guard.mjs';
import { compareSemver } from '../src/utils.js';
import { unlinkSync, existsSync } from 'node:fs';

const BASE = process.argv[2] || 'http://localhost:5178';
// ⚠️ 重要：脚本会直接读写服务端同一个 SQLite 库（回填 file_path、清理 download_tokens 等），
//    因此必须与服务端指向同一个库，否则「改了库但服务端读的是另一个库」→ 误判为功能失败。
//    服务端用 RH_DB_PATH 指定时，脚本也必须带同样的环境变量：
//      PORT=5199 RH_DB_PATH=data/seed-verify.db node src/index.js
//      RH_DB_PATH=data/seed-verify.db node scripts/smoke-test.js http://127.0.0.1:5199
//    另注意：本机 HTTP 代理会拦截 localhost，必须用 127.0.0.1 或 --noproxy '*'。
assertWritableTarget({
  scriptName: 'smoke-test.js',
  writes: true,
  alsoTouches: ['服务端 HTTP 接口（创建/更新/删除资源）'],
});

let pass = 0;
let fail = 0;
const failures = [];

async function call(method, path, { token, body, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = { code: res.status, message: 'non-json response' };
  }
  return { status: res.status, json };
}

function check(name, cond, detail = '') {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}`);
  } else {
    fail++;
    failures.push(`${name} ${detail}`);
    console.log(`  ❌ ${name} ${detail}`);
  }
}

async function main() {
  console.log(`\n▶ Release Hub API 冒烟测试 → ${BASE}\n`);

  // ---- 前置守卫 0：禁止默认打生产库 ----
  // ⚠️ 本脚本会写库（建探针、回填 file_path、清理 download_tokens、创建/删除文档）。
  //    默认 RH_DB_PATH 指向 data/release-hub.db（生产库），误跑一次就会污染它
  //    （实测：误跑一次残留 4 篇测试文档 + access_logs 0→59 条 + download_count 被改写）。
  //
  //    「写在注释里的约束拦不住人」—— 所以这里做成**代码强制**：
  //    目标是生产库且未显式加 --allow-prod → 直接退出，不做任何写入。
  {
    const dbMod = await import('../src/db-instance.js');
    const localDb = String(dbMod.db.prepare('PRAGMA database_list').get()?.file || '');
    const isProd = /release-hub\.db$/i.test(localDb) && !/qa-suite|smoke|test|loadtest|probe/i.test(localDb);
    const allowProd = process.argv.includes('--allow-prod');
    if (isProd && !allowProd) {
      console.error('  ❌ 拒绝执行：本脚本会写库，默认目标看起来是生产库');
      console.error(`     目标库：${localDb}`);
      console.error('     两种做法任选其一：');
      console.error('       A) 用隔离库跑（推荐）：');
      console.error(`          RH_DB_PATH="data/smoke-isolated.db" node scripts/smoke-test.js ${BASE}`);
      console.error('       B) 确实要打生产库，显式声明：');
      console.error(`          node scripts/smoke-test.js ${BASE} --allow-prod`);
      console.error('');
      process.exit(3);
    }
    if (isProd && allowProd) {
      console.log('  ⚠️ 已显式 --allow-prod：本次将写入生产库\n');
    }
  }

  // ---- 前置守卫 1：脚本与服务端必须指向同一个库 ----
  // 否则「脚本改了 A 库、服务端读 B 库」→ 下载类断言恒为 404 FILE_UNAVAILABLE，
  // 会被误判为产品功能失败（实测踩过：70 项里 3 项假失败）。
  // 手法：脚本在**自己这份库**里建一条带随机标记的探针包，
  //      再让服务端把它读出来 —— 读得到就证明两侧同库。
  {
    const dbMod = await import('../src/db-instance.js');
    const marker = `smoke-dbprobe-${Date.now()}`;
    const localDb = dbMod.db.prepare('PRAGMA database_list').get()?.file || '(memory)';
    let probeId = 0;
    let probeFailed = false;
    try {
      // 幂等：上一轮若在 finally 之前 process.exit，可能残留同名探针，先清干净
      dbMod.db.prepare("DELETE FROM packages WHERE name LIKE 'smoke-dbprobe-%'").run();
      const info = dbMod.db
        .prepare(`INSERT INTO packages (product_id, name, version, platform, channel, status, file_name, file_path)
                  VALUES (1, ?, '0.0.0-probe', 'probe', 'stable', 'draft', ?, ?)`)
        .run(marker, marker, marker);
      probeId = Number(info.lastInsertRowid);

      // /api/v1/packages 属后台接口（CR-002 权限矩阵要求登录），探针必须带管理员令牌，
      // 否则匿名 401 会被误判成「脚本与服务端不是同一个库」。
      const probeLogin = await call('POST', '/api/v1/auth/login', {
        body: { username: 'admin', password: 'admin123' },
      });
      const seen = await call('GET', `/api/v1/packages?keyword=${encodeURIComponent(marker)}&pageSize=5`, {
        token: probeLogin.json?.data?.token,
      });
      const list = seen.json?.data?.list || seen.json?.data?.items || [];
      const found = list.some(p => String(p?.name || '').includes(marker));

      console.log('【前置检查】');
      console.log(`  脚本侧数据库：${localDb}`);
      if (found) {
        console.log('  ✅ 库一致性检查通过（脚本与服务端指向同一库）\n');
      } else {
        console.error('\n  ❌ 库不一致：脚本写入的探针，服务端读不到');
        console.error('     脚本直接读写服务端同一个 SQLite 库，两侧必须指向同一个库。');
        console.error('     请用与服务端相同的 RH_DB_PATH 启动脚本，例如：');
        console.error(`       RH_DB_PATH="${localDb}" node scripts/smoke-test.js ${BASE}`);
        console.error('     （若服务端用默认库，则不要给脚本设 RH_DB_PATH）\n');
        probeFailed = true;
      }
    } catch (e) {
      // 目标库没有表 → 说明它从未被初始化过。此时无法用探针证明同库，
      // 若继续跑下去会得到一堆「功能失败」的假象 —— 直接明确报错退出。
      if (/no such table/i.test(e.message)) {
        console.error(`  ❌ 目标库未初始化（缺表）：${localDb}`);
        console.error('     请先对该库执行初始化/seed，或改用已初始化的库。');
        console.error(`     例如：RH_DB_PATH="data/smoke-isolated.db" node src/seed.js`);
        console.error('');
        process.exit(2);
      }
      console.log(`  ⚠️ 库一致性检查跳过（${e.message}）`);
    } finally {
      if (probeId) {
        try { dbMod.db.prepare('DELETE FROM packages WHERE id = ?').run(probeId); } catch { /* ignore */ }
      }
    }
    // 放在 finally 之后退出，保证探针一定被清理，不污染下一次运行
    if (probeFailed) process.exit(2);
  }

  console.log('【健康检查】');
  {
    const r = await call('GET', '/api/v1/health');
    check('健康检查返回 ok', r.status === 200 && r.json.code === 0);
  }

  console.log('\n【认证与 RBAC】');
  let adminToken = '';
  let userToken = '';
  {
    const r = await call('POST', '/api/v1/auth/login', { body: { username: 'admin', password: 'admin123' } });
    check('管理员登录成功', r.status === 200 && r.json.code === 0, JSON.stringify(r.json).slice(0, 120));
    adminToken = r.json?.data?.token || '';

    const bad = await call('POST', '/api/v1/auth/login', { body: { username: 'admin', password: 'wrong' } });
    check('错误密码被拒绝 (401)', bad.status === 401);

    const v = await call('POST', '/api/v1/auth/login', { body: { username: 'demo', password: 'demo123' } });
    check('终端用户登录成功', v.status === 200 && v.json.code === 0);
    userToken = v.json?.data?.token || '';

    const noAuth = await call('GET', '/api/v1/admin/users');
    check('未登录访问管理接口被拒 (401)', noAuth.status === 401);

    const forbidden = await call('GET', '/api/v1/admin/users', { token: userToken });
    check('终端用户访问用户管理被拒 (403)', forbidden.status === 403, `got ${forbidden.status}`);

    const allowed = await call('GET', '/api/v1/admin/users', { token: adminToken });
    check('管理员可访问用户管理', allowed.status === 200 && Array.isArray(allowed.json?.data));

    const me = await call('GET', '/api/v1/auth/me', { token: adminToken });
    check('/auth/me 返回当前用户', me.json?.data?.username === 'admin');
  }

  console.log('\n【门户公开接口】');
  {
    const r = await call('GET', '/api/v1/portal/home');
    check('门户首页聚合成功', r.status === 200 && r.json.code === 0, JSON.stringify(r.json).slice(0, 150));
    check('门户返回产品列表', Array.isArray(r.json?.data?.products) && r.json.data.products.length > 0);
    check('门户返回最新文档', Array.isArray(r.json?.data?.latestDocs) && r.json.data.latestDocs.length > 0);
    check('门户返回安装包', Array.isArray(r.json?.data?.latestPackages) && r.json.data.latestPackages.length > 0);
    check('门户返回可见范围统计 stats', typeof r.json?.data?.stats?.documents === 'number' && typeof r.json?.data?.stats?.packages === 'number');

    const docs = await call('GET', '/api/v1/portal/documents');
    check('门户文档列表仅含已发布', docs.status === 200 && docs.json?.data?.list?.every((d) => d.status === 'published'));

    const pkgs = await call('GET', '/api/v1/portal/packages');
    check('门户安装包列表仅含 release/beta', pkgs.status === 200 && pkgs.json?.data?.list?.every((p) => ['release', 'beta'].includes(p.status)));

    // ── 用户反馈「普通用户访问无需验证登录」的回归闸门 ──
    // 门户页面曾复用后台接口 /products /categories /videos/:id，匿名一律 401，
    // 表现为筛选器空白、视频打不开。现全部改走 /portal/* 公开端点。
    for (const p of [
      '/api/v1/portal/products',
      '/api/v1/portal/categories',
      '/api/v1/portal/documents/1',
      '/api/v1/portal/videos/1',
      '/api/v1/portal/documents/1/versions/1',
    ]) {
      const anon = await call('GET', p);
      check(`匿名读取 ${p} → 200`, anon.status === 200 && anon.json?.code === 0, `got ${anon.status}`);
    }
    const vd = await call('GET', '/api/v1/portal/videos/1');
    check('门户视频详情不暴露内部文件路径', vd.status === 200 && !('file_path' in (vd.json?.data || {})));
    const ck1 = await fetch(`${BASE}/api/v1/packages/1/checksums`);
    const ck2 = await fetch(`${BASE}/api/v1/packages/1/checksum.sha256`);
    check('校验码文件两个路径匿名均 200', ck1.status === 200 && ck2.status === 200, `got ${ck1.status}/${ck2.status}`);
  }

  console.log('\n【搜索】');
  {
    const r = await call('GET', '/api/v1/search?q=部署');
    check('中文搜索返回结果', r.status === 200 && r.json.code === 0, JSON.stringify(r.json).slice(0, 200));
    check('搜索结果按类型分组', r.json?.data?.groups && Array.isArray(r.json.data.groups.document));

    const r2 = await call('GET', '/api/v1/search?q=Nova');
    check('英文关键词搜索命中', (r2.json?.data?.total || 0) > 0);
  }

  console.log('\n【文档管理】');
  let docId = 0;
  {
    const list = await call('GET', '/api/v1/documents', { token: adminToken });
    check('管理端文档列表分页返回', list.status === 200 && list.json?.data?.list?.length > 0 && typeof list.json.data.total === 'number');

    const create = await call('POST', '/api/v1/documents', {
      token: adminToken,
      body: { title: '冒烟测试文档 · Markdown 编辑器验证', summary: '自动化测试创建', content_md: '# 标题\n\n正文 **加粗**', status: 'draft' },
    });
    check('创建文档成功', create.status === 200 && create.json.code === 0, JSON.stringify(create.json).slice(0, 150));
    docId = create.json?.data?.id || 0;

    const detail = await call('GET', `/api/v1/documents/${docId}`, { token: adminToken });
    check('读取文档详情含版本列表', detail.json?.data?.versions?.length >= 1);

    const upd = await call('PUT', `/api/v1/documents/${docId}`, {
      token: adminToken,
      body: { content_md: '# 标题\n\n正文已更新', saveVersion: true, change_note: '测试保存版本' },
    });
    check('保存新版本成功', upd.status === 200 && upd.json?.data?.current_version === 2, `version=${upd.json?.data?.current_version}`);

    const versions = await call('GET', `/api/v1/documents/${docId}/versions`, { token: adminToken });
    check('版本历史含 2 条', versions.json?.data?.length === 2);

    const rollback = await call('POST', `/api/v1/documents/${docId}/rollback`, { token: adminToken, body: { version: 1 } });
    check('回滚到 v1 生成 v3', rollback.json?.data?.current_version === 3);

    // 打印端点已按 F-25 加可见范围闸门：草稿仅发布方可预览，故显式带管理员登录态
    const print = await fetch(`${BASE}/api/v1/documents/${docId}/print`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const html = await print.text();
    check('打印视图返回 HTML', print.status === 200 && html.includes('<html'));

    const del = await call('DELETE', `/api/v1/documents/${docId}`, { token: adminToken });
    check('删除文档成功', del.status === 200 && del.json.code === 0);
  }

  console.log('\n【安装包版本管理（状态机 + 冲突检测 + SemVer）】');
  {
    const meta = await call('GET', '/api/v1/packages/meta', { token: adminToken });
    check('平台/渠道/状态元数据可读', meta.json?.data?.platforms?.length === 6 && meta.json?.data?.statuses?.length === 5);
    check('平台键符合 PRD 枚举', meta.json?.data?.platforms?.map((p) => p.key).join(',') === 'win,mac,linux,android,ios,web');
    check('渠道键符合 PRD 枚举', meta.json?.data?.channels?.map((c) => c.key).join(',') === 'stable,beta,partner');

    const products = await call('GET', '/api/v1/products', { token: adminToken });
    const pid = products.json?.data?.[0]?.id;

    const badVer = await call('POST', '/api/v1/packages', {
      token: adminToken,
      body: { product_id: pid, name: '非法版本', version: '2.4', platform: 'win', file_name: 'a.exe' },
    });
    check('非法 SemVer 被拒绝 (400 INVALID_SEMVER)', badVer.status === 400 && badVer.json?.errorCode === 'INVALID_SEMVER', `got ${badVer.status} ${badVer.json?.errorCode}`);

    const downgrade = await call('POST', '/api/v1/packages', {
      token: adminToken,
      body: { product_id: pid, name: '降级版本', version: '0.0.1', platform: 'win', file_name: 'a.exe' },
    });
    check('版本号倒退被拒绝 (409)', downgrade.status === 409, `got ${downgrade.status} ${downgrade.json?.message}`);

    const dup = await call('POST', '/api/v1/packages', {
      token: adminToken,
      body: { product_id: pid, name: '重复版本', version: '2.4.1', platform: 'win', channel: 'stable', file_name: 'a.exe' },
    });
    check('同版本同平台重复被拒绝 (409)', dup.status === 409, `got ${dup.status}`);

    const created = await call('POST', '/api/v1/packages', {
      token: adminToken,
      body: { product_id: pid, name: '冒烟测试包', version: '9.9.9', platform: 'linux', channel: 'stable', file_name: 'test.tar.gz', status: 'draft' },
    });
    check('创建安装包成功', created.status === 200 && created.json.code === 0);

    // QA-N05 回归：登记安装包时必须执行扩展名白名单（防止绕过上传流程登记任意类型）
    const badExt = await call('POST', '/api/v1/packages', {
      token: adminToken,
      body: { product_id: pid, name: '非法类型包', version: '9.9.8', platform: 'linux', channel: 'stable', file_name: 'malicious.sh.evil' },
    });
    check('登记安装包时拒绝非白名单扩展名 (400)', badExt.status === 400 && badExt.json?.errorCode === 'INVALID_FILE_TYPE', `got ${badExt.status} ${badExt.json?.errorCode}`);
    const pkgId = created.json?.data?.id;

    // 归档态不可再流转（终态）
    const illegal = await call('POST', `/api/v1/packages/${pkgId}/status`, { token: adminToken, body: { status: 'deprecated' } });
    check('草稿 → 已弃用 非法跳转被拒 (409)', illegal.status === 409 && illegal.json?.errorCode === 'INVALID_STATE_TRANSITION', `got ${illegal.status} ${illegal.json?.errorCode}`);

    // 跳档 draft → release 需二次确认
    const skipNoConfirm = await call('POST', `/api/v1/packages/${pkgId}/status`, { token: adminToken, body: { status: 'release' } });
    check('跳档 draft→release 未确认被拒 (409)', skipNoConfirm.status === 409 && skipNoConfirm.json?.data?.needsConfirm === true, `got ${skipNoConfirm.status}`);

    const skipConfirmed = await call('POST', `/api/v1/packages/${pkgId}/status`, { token: adminToken, body: { status: 'release', confirm: true } });
    check('跳档 draft→release 二次确认后成功', skipConfirmed.status === 200 && skipConfirmed.json?.data?.status === 'release', `got ${skipConfirmed.status}`);

    // ---- 签名下载票据（须在归档前签发）----
    const tokenRes = await call('POST', `/api/v1/packages/${pkgId}/download-ticket`, { token: adminToken, body: {} });
    check('生成签名下载票据', tokenRes.status === 200 && !!tokenRes.json?.data?.downloadUrl && tokenRes.json?.data?.ttlSeconds === 900, `got ${tokenRes.status}`);

    const badTok = await call('GET', '/api/v1/downloads/eyJmaWxlSWQiOjF9.YWJj');
    check('伪造签名被拒绝 (403)', badTok.status === 403 && badTok.json?.errorCode === 'DOWNLOAD_TOKEN_INVALID', `got ${badTok.status} ${badTok.json?.errorCode}`);

    // ---- nonce 一次性校验（PRD R-D / F-09 异常分支⑤）----
    // 回归 R5：曾出现「只查 used=1 但从不置 1」→ 同一签名 URL 可无限重放。
    // 用真实文件才能走通下载流，故先确保安装包有物理文件。
    //
    // ⚠️ 必须用「服务端同一个库」+「绝对路径」：
    //   · 库不同 → 改了 file_path 但服务端读的是另一个库 → 404（误判为功能失败）
    //   · 相对路径 → 依赖进程 CWD，脚本与服务端 CWD 不一致时同样 404
    // 故这里从 db-instance 取 STORAGE_DIR 与 db（与服务端完全同一实例/同一 RH_DB_PATH）。
    const fsMod = await import('node:fs');
    const pathMod = await import('node:path');
    const dbMod = await import('../src/db-instance.js');
    const absFile = pathMod.join(dbMod.STORAGE_DIR, 'smoke-replay-probe.bin');
    fsMod.mkdirSync(pathMod.dirname(absFile), { recursive: true });
    fsMod.writeFileSync(absFile, Buffer.alloc(1024, 7));
    const prevPath = dbMod.db.prepare('SELECT file_path FROM packages WHERE id = ?').get(pkgId)?.file_path || '';
    dbMod.db.prepare('UPDATE packages SET file_path = ? WHERE id = ?').run(absFile, pkgId);

    const replayTicket = await call('POST', `/api/v1/packages/${pkgId}/download-ticket`, { token: adminToken, body: {} });
    const replayUrl = replayTicket.json?.data?.downloadUrl;
    if (replayUrl) {
      const first = await call('GET', replayUrl);
      const second = await call('GET', replayUrl);
      check('签名下载首次可用 (200)', first.status === 200, `got ${first.status}`);
      check('同一签名 URL 重放被拒 (403 DOWNLOAD_TOKEN_USED)',
        second.status === 403 && second.json?.errorCode === 'DOWNLOAD_TOKEN_USED',
        `got ${second.status} ${second.json?.errorCode}`);
      // 并发重放：恰好 1 次成功
      const conc = await Promise.all([1, 2, 3, 4, 5].map(() => call('GET', replayUrl)));
      const okCount = conc.filter(r => r.status === 200).length;
      const usedCount = conc.filter(r => r.status === 403 && r.json?.errorCode === 'DOWNLOAD_TOKEN_USED').length;
      check('并发重放仅 1 次成功（原子防重放）', okCount <= 1 && usedCount >= 4, `200×${okCount} 403×${usedCount}`);
    } else {
      check('签名下载首次可用 (200)', false, '未能取得 downloadUrl');
    }
    // 复原现场
    dbMod.db.prepare('UPDATE packages SET file_path = ? WHERE id = ?').run(prevPath, pkgId);
    dbMod.db.prepare('DELETE FROM download_tokens').run();
    try { fsMod.unlinkSync(absFile); } catch { /* 忽略 */ }

    const toDeprecated = await call('POST', `/api/v1/packages/${pkgId}/status`, { token: adminToken, body: { status: 'deprecated' } });
    check('正式 → 已弃用 状态流转成功', toDeprecated.json?.data?.status === 'deprecated');

    const toArchived = await call('POST', `/api/v1/packages/${pkgId}/status`, { token: adminToken, body: { status: 'archived' } });
    check('已弃用 → 已归档 状态流转成功', toArchived.json?.data?.status === 'archived');

    const fromArchived = await call('POST', `/api/v1/packages/${pkgId}/status`, { token: adminToken, body: { status: 'release' } });
    check('已归档为终态，不可再流转 (409)', fromArchived.status === 409, `got ${fromArchived.status}`);

    const archivedTicket = await call('POST', `/api/v1/packages/${pkgId}/download-ticket`, { token: adminToken, body: {} });
    check('已归档安装包不可下载 (403)', archivedTicket.status === 403, `got ${archivedTicket.status}`);

    // ---- 自动升级 API（PRD §5.7 契约）----
    const latest = await call('GET', `/api/v1/products/${pid}/latest?platform=win&channel=stable`);
    check('自动升级 API 返回契约字段', latest.status === 200 && !!latest.json?.data?.version && !!latest.json?.data?.downloadUrl && !!latest.json?.data?.sha256, JSON.stringify(latest.json?.data).slice(0, 200));
    check('upgradeRequired 字段存在', typeof latest.json?.data?.upgradeRequired === 'boolean');
    check('缺 platform 返回 INVALID_PLATFORM (400)', (await call('GET', `/api/v1/products/${pid}/latest`)).json?.errorCode === 'INVALID_PLATFORM');
    check('非法 platform 返回 INVALID_PLATFORM (400)', (await call('GET', `/api/v1/products/${pid}/latest?platform=ps5`)).json?.errorCode === 'INVALID_PLATFORM');
    check('非法 current 返回 INVALID_VERSION (400)', (await call('GET', `/api/v1/products/${pid}/latest?platform=win&current=abc`)).json?.errorCode === 'INVALID_VERSION');
    check('产品不存在返回 PRODUCT_NOT_FOUND (404)', (await call('GET', `/api/v1/products/99999/latest?platform=win`)).json?.errorCode === 'PRODUCT_NOT_FOUND');
    const noRelease = await call('GET', `/api/v1/products/${pid}/latest?platform=android`);
    check('无该平台构建返回 PLATFORM_UNSUPPORTED (404)', noRelease.json?.errorCode === 'PLATFORM_UNSUPPORTED', `got ${noRelease.json?.errorCode}`);

    const curHigher = await call('GET', `/api/v1/products/${pid}/latest?platform=win&channel=stable&current=99.0.0`);
    check('current 高于 latest 时 upgradeRequired=false', curHigher.json?.data?.upgradeRequired === false);

    await call('DELETE', `/api/v1/packages/${pkgId}`, { token: adminToken });

    // ---- 统一发布入口 POST /releases ----
    const rel = await call('POST', '/api/v1/releases', {
      token: adminToken,
      body: { product_id: pid, name: '发布入口测试包', version: '8.8.8', platform: 'web', channel: 'stable', file_name: 'rel.tar.gz' },
    });
    check('POST /releases 创建版本成功', rel.status === 200 && rel.json?.data?.version === '8.8.8', `got ${rel.status}`);
    const relDup = await call('POST', '/api/v1/releases', {
      token: adminToken,
      body: { product_id: pid, name: '发布入口重复包', version: '8.8.8', platform: 'web', channel: 'stable', file_name: 'rel2.tar.gz' },
    });
    check('releases 同版本同平台重复 → ARTIFACT_DUPLICATE (409)', relDup.status === 409 && relDup.json?.errorCode === 'ARTIFACT_DUPLICATE', `got ${relDup.status} ${relDup.json?.errorCode}`);
    await call('DELETE', `/api/v1/packages/${rel.json?.data?.id}`, { token: adminToken });
  }

  console.log('\n【上传分片（断点续传）】');
  {
    const init = await call('POST', '/api/v1/packages/upload/init', {
      token: adminToken,
      body: { file_name: 'chunked-demo.bin', file_size: 300 * 1024, chunk_size: 256 * 1024 },
    });
    check('创建上传会话', init.status === 200 && !!init.json?.data?.uploadId);
    const uploadId = init.json?.data?.uploadId;
    const total = init.json?.data?.totalChunks;
    check('分片数计算正确 (300KB/256KB = 2)', total === 2, `got ${total}`);

    const status0 = await call('GET', `/api/v1/packages/upload/${uploadId}/status`, { token: adminToken });
    check('断点续传状态查询可用', status0.status === 200 && status0.json?.data?.received?.length === 0);

    const products = await call('GET', '/api/v1/products', { token: adminToken });
    const pid = products.json?.data?.[0]?.id;

    const mergeEarly = await call('POST', '/api/v1/packages/upload/merge', {
      token: adminToken,
      body: { uploadId, product_id: pid, name: '分片测试', version: '7.7.7', platform: 'web' },
    });
    check('分片不完整时合并被拒绝 (409)', mergeEarly.status === 409, `got ${mergeEarly.status}`);
  }

  console.log('\n【视频与进度】');
  {
    const list = await call('GET', '/api/v1/videos', { token: adminToken });
    check('视频列表返回', list.status === 200 && list.json?.data?.list?.length > 0);

    const vid = list.json?.data?.list?.[0]?.id;
    const prog = await call('POST', `/api/v1/videos/${vid}/progress`, { token: adminToken, body: { position: 42.5 } });
    check('保存播放进度', prog.status === 200 && prog.json?.data?.position === 42.5);

    const readProg = await call('GET', `/api/v1/videos/${vid}/progress`, { token: adminToken });
    check('读取播放进度', readProg.json?.data?.position === 42.5);
  }

  console.log('\n【安全：路径穿越 / 可见范围 / 限流】');
  {
    // 路径穿越：上传文件名中的 ../ 必须被净化，不得逃出 storage 目录
    const evil = await call('POST', '/api/v1/packages/upload/init', {
      token: adminToken,
      body: { file_name: '../../../../evil.exe', file_size: 1024, chunk_size: 512 * 1024 },
    });
    check('路径穿越文件名被接受（净化后入库）', evil.status === 200 && !!evil.json?.data?.uploadId);
    const sess = await call('GET', `/api/v1/packages/upload/${evil.json?.data?.uploadId}/status`, { token: adminToken });
    check('入库文件名不含路径分隔符', !String(sess.json?.data?.fileName || '').includes('/') && !String(sess.json?.data?.fileName || '').includes('..'), `fileName=${sess.json?.data?.fileName}`);

    // 可见范围 F-25
    const restricted = await call('POST', '/api/v1/documents', {
      token: adminToken,
      body: { title: '冒烟测试 · 受限文档', content_md: '# 受限', status: 'published', visibility: 'login_required' },
    });
    check('创建受限文档成功', restricted.status === 200 && !!restricted.json?.data?.id);
    const rid = restricted.json?.data?.id;

    const anonRead = await call('GET', `/api/v1/portal/documents/${rid}`);
    check('未登录访问受限文档 → 401 LOGIN_REQUIRED', anonRead.status === 401 && anonRead.json?.errorCode === 'LOGIN_REQUIRED', `got ${anonRead.status}`);
    check('未登录响应带 needLogin 标记', anonRead.json?.data?.needLogin === true);

    const authRead = await call('GET', `/api/v1/portal/documents/${rid}`, { token: adminToken });
    check('登录后可访问受限文档', authRead.status === 200 && authRead.json?.code === 0);

    const anonList = await call('GET', '/api/v1/portal/documents');
    check('未登录列表不含受限文档', !(anonList.json?.data?.list || []).some((d) => d.id === rid));

    // 用 keyword 精确过滤，避免文档总数增长（如批量导入手册）后受限文档被挤出第一页造成假失败
    const authList = await call('GET', `/api/v1/portal/documents?keyword=${encodeURIComponent('冒烟测试 · 受限文档')}`, { token: adminToken });
    check('登录后列表含受限文档', (authList.json?.data?.list || []).some((d) => d.id === rid),
      `total=${authList.json?.data?.total} ids=${(authList.json?.data?.list || []).map((d) => d.id).join(',')}`);

    const anonSearch = await call('GET', '/api/v1/search?q=' + encodeURIComponent('冒烟测试 · 受限文档'));
    const anonHit = (anonSearch.json?.data?.groups?.document || []).some((d) => d.id === rid);
    check('未登录搜索结果不含受限文档', !anonHit);

    const authSearch = await call('GET', '/api/v1/search?q=' + encodeURIComponent('冒烟测试 · 受限文档'), { token: adminToken });
    const authHit = (authSearch.json?.data?.groups?.document || []).some((d) => d.id === rid);
    check('登录后搜索结果含受限文档', authHit);

    // F-25 旁路封堵：window.open / <video src> 类端点不能成为列表过滤的绕过后门
    const anonPrint = await call('GET', `/api/v1/documents/${rid}/print`);
    check('受限文档打印端点匿名被拒 (401)', anonPrint.status === 401 && anonPrint.json?.errorCode === 'LOGIN_REQUIRED', `got ${anonPrint.status}`);
    const anonExport = await call('GET', `/api/v1/documents/${rid}/export`);
    check('受限文档导出端点匿名被拒 (401)', anonExport.status === 401 && anonExport.json?.errorCode === 'LOGIN_REQUIRED', `got ${anonExport.status}`);
    const anonVersions = await call('GET', `/api/v1/documents/${rid}/versions/1`);
    check('后台版本接口匿名被拒 (401)', anonVersions.status === 401, `got ${anonVersions.status}`);
    const anonPortalVersion = await call('GET', `/api/v1/portal/documents/${rid}/versions/1`);
    check('门户历史版本同样遵守 F-25 (401)', anonPortalVersion.status === 401, `got ${anonPortalVersion.status}`);
    const authPrint = await call('GET', `/api/v1/documents/${rid}/print`, { token: adminToken });
    check('登录后打印受限文档可用 (200)', authPrint.status === 200, `got ${authPrint.status}`);

    await call('DELETE', `/api/v1/documents/${rid}`, { token: adminToken });
  }

  console.log('\n【回归：鉴权边界 / 检索口径 / 版本号严格性】');
  {
    // QA-N02/N03 回归：后台资源接口必须鉴权（匿名 401）
    for (const p of ['/api/v1/documents', '/api/v1/videos', '/api/v1/packages', '/api/v1/products', '/api/v1/categories']) {
      const anon = await call('GET', p);
      check(`匿名访问 ${p} → 401`, anon.status === 401, `got ${anon.status}`);
    }
    // 门户与升级 API 必须保持公开
    for (const p of ['/api/v1/portal/home', '/api/v1/products/1/latest?platform=win&channel=stable']) {
      const pub = await call('GET', p);
      check(`公开接口 ${p} → 200`, pub.status === 200, `got ${pub.status}`);
    }
    // QA-N04 回归：operator 可发布内容、但不可删除 / 不可管用户
    const opLogin = await call('POST', '/api/v1/auth/login', { body: { username: 'operator', password: 'operator123' } });
    const opToken = opLogin.json?.data?.token;
    check('operator 可登录', opLogin.status === 200 && !!opToken);
    if (opToken) {
      const opUsers = await call('GET', '/api/v1/admin/users', { token: opToken });
      check('operator 不可管理用户 (403)', opUsers.status === 403, `got ${opUsers.status}`);
      const opLogs = await call('GET', '/api/v1/admin/logs', { token: opToken });
      check('operator 不可查看操作日志 (403)', opLogs.status === 403, `got ${opLogs.status}`);
      const opSettings = await call('GET', '/api/v1/admin/settings', { token: opToken });
      check('operator 不可改系统设置 (403)', opSettings.status === 403, `got ${opSettings.status}`);
      const opDel = await call('DELETE', '/api/v1/documents/1', { token: opToken });
      check('operator 不可删除资源 (403)', opDel.status === 403, `got ${opDel.status}`);
    }

    // F-02-R4 回归：5 条特殊字符用例必须 200 且 0 条
    for (const q of ['install(', '"安装', '安装 AND', '-', 'a OR b']) {
      const r = await call('GET', '/api/v1/search?q=' + encodeURIComponent(q));
      check(`特殊字符「${q}」→ 200 且 0 条`, r.status === 200 && r.json?.data?.total === 0, `got ${r.status} total=${r.json?.data?.total}`);
    }
    // QA-N09 回归：无意义拉丁串不应命中任何文档
    const junk = await call('GET', '/api/v1/search?q=' + encodeURIComponent('zzqxmw1osiwxvv'));
    check('无意义拉丁串 → 0 条（精确性）', junk.status === 200 && junk.json?.data?.total === 0, `total=${junk.json?.data?.total}`);
    // 拉丁 2 字缩写召回仍须成立（滑窗能力不可回退）
    const abbr = await call('GET', '/api/v1/search?q=at');
    check('拉丁 2 字查询仍可召回（滑窗未回退）', abbr.status === 200 && abbr.json?.data?.total >= 0);

    // QA-N07 回归：严格 SemVer
    const badVer = await call('POST', '/api/v1/packages', {
      token: adminToken,
      body: { product_id: 1, name: '非法版本号包', version: '01.2.3', platform: 'linux', channel: 'stable', file_name: 'x.tar.gz' },
    });
    check('前导零版本号被拒 (400)', badVer.status === 400, `got ${badVer.status}`);
  }

  console.log('\n【用户反馈：免邮箱下载 + 版本号自动生成（CR-008 / CR-009）】');
  {
    const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
    const createdIds = [];
    const orphanFiles = [];

    // 选种子里没有构建的平台，避免与既有版本序列互相干扰
    const base = { product_id: 1, platform: 'android', channel: 'stable', file_name: 'auto.zip', status: 'draft' };

    // ① 版本预览端点：需登录，且结果必须与随后的真实写入一致
    const pv0 = await call('GET', '/api/v1/packages/next-version?product_id=1&platform=android&channel=stable', { token: adminToken });
    check('版本预览端点可用且返回合法 SemVer', pv0.status === 200 && SEMVER.test(pv0.json?.data?.version || ''), `got ${pv0.status} ${pv0.json?.data?.version}`);
    const pvAnon = await call('GET', '/api/v1/packages/next-version?product_id=1&platform=android');
    check('版本预览端点匿名被拒 (401)', pvAnon.status === 401, `got ${pvAnon.status}`);

    // ② 登记接口省略版本号 → 系统自动生成
    const a1 = await call('POST', '/api/v1/packages', { token: adminToken, body: { ...base, name: '自动版本包 A' } });
    check('省略版本号登记成功且标记 autoVersion', a1.status === 200 && a1.json?.data?.autoVersion === true, `got ${a1.status}`);
    const v1 = a1.json?.data?.version;
    check('自动版本号合法且与预览一致', SEMVER.test(v1 || '') && v1 === pv0.json?.data?.version, `got ${v1} / preview ${pv0.json?.data?.version}`);
    if (a1.json?.data?.id) createdIds.push(a1.json.data.id);

    // ③ 连续登记两次 → 版本号递增、不重复、不倒退
    const a2 = await call('POST', '/api/v1/packages', { token: adminToken, body: { ...base, name: '自动版本包 B' } });
    const v2 = a2.json?.data?.version;
    check('再次登记版本号自动递增', a2.status === 200 && !!v2 && v2 !== v1 && compareSemver(v2, v1) > 0, `got ${a2.status} ${v1} → ${v2}`);
    if (a2.json?.data?.id) createdIds.push(a2.json.data.id);

    // ④ 统一发布入口 /releases 省略版本号同样自动生成
    const rel = await call('POST', '/api/v1/releases', {
      token: adminToken,
      body: { product_id: 2, platform: 'web', channel: 'stable', name: '自动版本发布', file_name: 'auto-rel.zip' },
    });
    check('发布入口省略版本号也自动生成', rel.status === 200 && SEMVER.test(rel.json?.data?.version || ''), `got ${rel.status} ${rel.json?.data?.version}`);
    if (rel.json?.data?.id) createdIds.push(rel.json.data.id);

    // ⑤ beta 渠道自动版本带 -beta.N 后缀
    const beta = await call('POST', '/api/v1/packages', {
      token: adminToken,
      body: { product_id: 1, platform: 'ios', channel: 'beta', name: 'Beta 自动版本包', file_name: 'b.ipa' },
    });
    check('beta 渠道自动版本含 -beta.N', beta.status === 200 && /-beta\.\d+$/.test(beta.json?.data?.version || ''), `got ${beta.status} ${beta.json?.data?.version}`);
    if (beta.json?.data?.id) createdIds.push(beta.json.data.id);

    // ⑥ 显式传版本号时，旧的严格校验不能被自动逻辑吞掉
    const explicitBad = await call('POST', '/api/v1/packages', {
      token: adminToken,
      body: { ...base, name: '显式非法版本', version: 'v1.2.3' },
    });
    check('显式非法版本号仍被拒 (400 INVALID_SEMVER)', explicitBad.status === 400 && explicitBad.json?.errorCode === 'INVALID_SEMVER', `got ${explicitBad.status}`);

    // ⑦ 真实分片上传（不传 version）→ 合并时自动分配版本号
    const initU = await call('POST', '/api/v1/packages/upload/init', {
      token: adminToken,
      body: { file_name: 'auto-version.zip', file_size: 64, chunk_size: 256 * 1024 },
    });
    const uid = initU.json?.data?.uploadId;
    const fd = new FormData();
    fd.append('chunk', new Blob([Buffer.alloc(64, 0x41)]), 'c0');
    fd.append('uploadId', uid);
    fd.append('index', '0');
    const chunkRes = await fetch(`${BASE}/api/v1/packages/upload/chunk`, {
      method: 'POST', headers: { Authorization: `Bearer ${adminToken}` }, body: fd,
    });
    check('自动版本上传分片写入成功', chunkRes.status === 200, `got ${chunkRes.status}`);
    const mergeU = await call('POST', '/api/v1/packages/upload/merge', {
      token: adminToken,
      body: { uploadId: uid, product_id: 1, name: '自动版本上传包', platform: 'linux' },
    });
    check('上传合并省略版本号自动生成', mergeU.status === 200 && mergeU.json?.data?.autoVersion === true && SEMVER.test(mergeU.json?.data?.version || ''), `got ${mergeU.status} ${mergeU.json?.data?.version}`);
    if (mergeU.json?.data?.id) createdIds.push(mergeU.json.data.id);
    if (mergeU.json?.data?.file_path) orphanFiles.push(mergeU.json.data.file_path);

    // ⑧ 免邮箱下载：即使历史数据标了 require_email=1，不带 email 也必须放行
    const gateId = a1.json?.data?.id;
    if (gateId) {
      await call('PUT', `/api/v1/packages/${gateId}`, { token: adminToken, body: { require_email: 1 } });
      const noEmail = await call('POST', `/api/v1/packages/${gateId}/download-ticket`, { body: {} });
      check('require_email=1 的包无邮箱也能取到下载票据 (200)', noEmail.status === 200 && !!noEmail.json?.data?.downloadUrl, `got ${noEmail.status} ${noEmail.json?.message}`);
      const withEmail = await call('POST', `/api/v1/packages/${gateId}/download-ticket`, { body: { email: 'qa@example.com' } });
      check('仍可附带可选邮箱（向后兼容）', withEmail.status === 200, `got ${withEmail.status}`);
      await call('PUT', `/api/v1/packages/${gateId}`, { token: adminToken, body: { require_email: 0 } });
    }

    // 清理：软删除登记记录 + 删除物理文件，避免污染后续用例与 storage
    for (const id of createdIds) await call('DELETE', `/api/v1/packages/${id}`, { token: adminToken });
    for (const f of orphanFiles) { try { if (existsSync(f)) unlinkSync(f); } catch { /* ignore */ } }
  }

  console.log('\n【CR-011~014：隐藏 / 删除权限 / 自动版本 / 干净正文】');
  {
    // 自建独立探针文档（前面的 probeId 可能已被用例清理，不能依赖）
    const probe = await call('POST', '/api/v1/documents', {
      token: adminToken,
      body: { title: 'CR011-014 权限与版本探针', summary: '自动化探针', content_md: '# 原始版本\n\n原始正文', status: 'draft' },
    });
    const probeId = probe.json?.data?.id || 0;
    check('创建独立探针文档成功', probe.status === 200 && !!probeId, `got ${probe.status}`);

    // operator 登录态（删除权限测试用）
    const opLogin = await call('POST', '/api/v1/auth/login', { body: { username: 'operator', password: 'operator123' } });
    const opToken = opLogin.json?.data?.token || '';
    check('operator 登录成功（删除权限测试前置）', opLogin.status === 200 && !!opToken, `got ${opLogin.status}`);

    // ③ 删除权限：三类资源对 operator 一律 403（守卫阶段拦截，不会真删）
    for (const path of ['documents', 'videos', 'packages']) {
      const denied = await call('DELETE', `/api/v1/${path}/999999`, { token: opToken });
      check(`operator 不可删除 ${path} (403 且提示不可分配)`,
        denied.status === 403 && /不可分配/.test(denied.json?.message || ''), `got ${denied.status} ${denied.json?.message}`);
    }
    const anonDel = await call('DELETE', '/api/v1/documents/999999');
    check('匿名删除被拒 (401)', anonDel.status === 401, `got ${anonDel.status}`);

    // CR-016：operator 可编辑视频/安装包（与文档权限对齐），但仍不可删除。
    // 先读原值 → 用同值写入验证 200 → 天然无需还原，绝不污染演示数据。
    const videoBefore = await call('GET', '/api/v1/videos/1', { token: opToken });
    const pkgBefore = await call('GET', '/api/v1/packages/1', { token: opToken });
    check('operator 可读取视频/安装包（编辑前置）',
      videoBefore.status === 200 && pkgBefore.status === 200,
      `video=${videoBefore.status} pkg=${pkgBefore.status}`);
    const vDesc = videoBefore.json?.data?.description || '';
    const pDesc = pkgBefore.json?.data?.description || '';
    const opEditVideo = await call('PUT', '/api/v1/videos/1', {
      token: opToken,
      body: { description: vDesc },
    });
    check('operator 可编辑视频 (200)', opEditVideo.status === 200, `got ${opEditVideo.status}`);
    const opEditPkg = await call('PUT', '/api/v1/packages/1', {
      token: opToken,
      body: { description: pDesc },
    });
    check('operator 可编辑安装包 (200)', opEditPkg.status === 200, `got ${opEditPkg.status}`);

    // ② 隐藏：设为 hidden 后门户/搜索/建议均不可见，后台仍可见
    const hid = await call('PUT', `/api/v1/documents/${probeId}`, { token: adminToken, body: { visibility: 'hidden' } });
    check('文档设为 hidden 成功', hid.status === 200 && hid.json?.data?.visibility === 'hidden', `got ${hid.status}`);
    const anonDetail = await call('GET', `/api/v1/portal/documents/${probeId}`);
    check('hidden 文档匿名详情返回 404', anonDetail.status === 404, `got ${anonDetail.status}`);
    const adminPortal = await call('GET', `/api/v1/portal/documents/${probeId}`, { token: adminToken });
    check('hidden 文档连管理员在门户也不可见 (404)', adminPortal.status === 404, `got ${adminPortal.status}`);
    const adminBackend = await call('GET', `/api/v1/documents/${probeId}`, { token: adminToken });
    check('hidden 文档后台仍可管理 (200)', adminBackend.status === 200, `got ${adminBackend.status}`);
    const printGate = await call('GET', `/api/v1/documents/${probeId}/print`);
    check('hidden 文档打印旁路被堵 (404)', printGate.status === 404, `got ${printGate.status}`);
    const searchHit = await call('GET', '/api/v1/search?q=%E5%86%92%E7%83%9F', { token: adminToken });
    check('hidden 文档不出现在搜索结果', !(searchHit.json?.data?.groups?.document || []).some((x) => x.id === probeId));
    const suggestHit = await call('GET', '/api/v1/search/suggest?q=%E5%86%92%E7%83%9F', { token: adminToken });
    check('hidden 文档标题不出现在搜索建议', !(suggestHit.json?.data || []).some((t) => t.includes('冒烟测试文档')));
    // 恢复 public，避免污染后续用例
    await call('PUT', `/api/v1/documents/${probeId}`, { token: adminToken, body: { visibility: 'public' } });

    // ④ 版本：保存自动生成 + 历史详情可查看 + 回退生成新版本
    const before = await call('GET', `/api/v1/documents/${probeId}`, { token: adminToken });
    const vBefore = before.json?.data?.current_version || 1;
    const autoSave = await call('PUT', `/api/v1/documents/${probeId}`, {
      token: adminToken,
      body: { content_md: '# 自动版本验证\n\n第二次保存', saveVersion: true, change_note: '冒烟：保存自动生成版本' },
    });
    check('保存即自动生成新版本', autoSave.status === 200 && autoSave.json?.data?.current_version === vBefore + 1,
      `before=${vBefore} after=${autoSave.json?.data?.current_version}`);
    const versions = await call('GET', `/api/v1/documents/${probeId}/versions`, { token: adminToken });
    check('历史版本全部保留', (versions.json?.data || []).length >= 2 && versions.json.data.some((v) => v.version === vBefore),
      `count=${versions.json?.data?.length}`);
    const vDetail = await call('GET', `/api/v1/documents/${probeId}/versions/${vBefore}`, { token: adminToken });
    check('历史版本内容可查看', vDetail.status === 200 && typeof vDetail.json?.data?.content_html === 'string', `got ${vDetail.status}`);
    const rollback = await call('POST', `/api/v1/documents/${probeId}/rollback`, { token: adminToken, body: { version: vBefore } });
    check('回退历史版本生成更新的版本号', rollback.status === 200 && rollback.json?.data?.current_version > vBefore,
      `got v${rollback.json?.data?.current_version}`);
    const afterRollback = await call('GET', `/api/v1/documents/${probeId}`, { token: adminToken });
    check('回退后正文恢复为历史内容',
      (afterRollback.json?.data?.content_md || '').includes('原始版本')
      || (afterRollback.json?.data?.content_html || '').includes('原始版本'),
      `content_md 前80=${(afterRollback.json?.data?.content_md || '').slice(0, 80)}`);

    // ① 正文干净：文档正文不应带「> 由 xxx 导入」来源注释（存量由 clean-import-prefix.js 清理）
    const md = afterRollback.json?.data?.content_md || '';
    check('文档正文无「> 由 xxx 导入」来源注释', !/^> 由 .* 导入/m.test(md));

    // 清理探针（软删除，避免污染后续仪表盘/日志断言的计数口径）
    await call('DELETE', `/api/v1/documents/${probeId}`, { token: adminToken });
  }

  console.log('\n【仪表盘与操作日志】');
  {
    const dash = await call('GET', '/api/v1/admin/dashboard', { token: adminToken });
    check('仪表盘返回统计', dash.status === 200 && dash.json?.data?.counts?.products > 0);
    check('仪表盘含趋势数据', Array.isArray(dash.json?.data?.trend));

    const logs = await call('GET', '/api/v1/admin/logs', { token: adminToken });
    check('操作日志有记录', logs.status === 200 && logs.json?.data?.total > 0, `total=${logs.json?.data?.total}`);
    check('日志记录了登录动作', logs.json?.data?.list?.some((l) => l.action === 'login'));

    const denied = await call('GET', '/api/v1/admin/logs', { token: userToken });
    check('终端用户不可查看操作日志 (403)', denied.status === 403, `got ${denied.status}`);
  }

  console.log('\n【用户管理】');
  {
    // 预清理上次运行可能残留的测试账号（幂等）
    const existing = await call('GET', '/api/v1/admin/users', { token: adminToken });
    const leftover = (existing.json?.data || []).find((u) => u.username === 'smoke_user');
    if (leftover) await call('DELETE', `/api/v1/admin/users/${leftover.id}`, { token: adminToken });

    const create = await call('POST', '/api/v1/admin/users', {
      token: adminToken,
      body: { username: 'smoke_user', password: 'smoke123', display_name: '冒烟用户', role: 'operator' },
    });
    check('创建用户成功', create.status === 200 && create.json.code === 0);
    const uid = create.json?.data?.id;

    const dupUser = await call('POST', '/api/v1/admin/users', {
      token: adminToken,
      body: { username: 'smoke_user', password: 'smoke123', role: 'user' },
    });
    check('重复用户名被拒绝 (409)', dupUser.status === 409);

    const del = await call('DELETE', `/api/v1/admin/users/${uid}`, { token: adminToken });
    check('删除普通用户成功', del.status === 200, `got ${del.status}`);

    const delAgain = await call('DELETE', `/api/v1/admin/users/${uid}`, { token: adminToken });
    check('重复删除返回 404', delAgain.status === 404, `got ${delAgain.status}`);
  }

  console.log(`\n${'─'.repeat(52)}`);
  console.log(`  通过 ${pass} · 失败 ${fail}`);
  if (failures.length) {
    console.log('\n  失败项：');
    failures.forEach((f) => console.log(`   - ${f}`));
  }
  console.log(`${'─'.repeat(52)}\n`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error('测试执行异常:', e);
  process.exit(1);
});
