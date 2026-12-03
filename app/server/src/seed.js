/**
 * 种子数据：初始化账号、产品、分类、示例文档/视频/安装包
 * 用法：npm run seed
 */
import { db, upsertSearchIndex, setSetting, now, STORAGE_DIR } from './db.js';
import { hashPassword } from './auth.js';
import { slugify, parseSemver } from './utils.js';
import { createHash } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const has = db.prepare('SELECT COUNT(*) c FROM users').get().c;
if (has > 0) {
  console.log('[seed] 数据库已有数据，跳过种子初始化。如需重置请删除 data/release-hub.db');
  process.exit(0);
}

console.log('[seed] 正在写入种子数据…');

/* ----------------------------- 用户 ---------------------------- */
const users = [
  { username: 'admin', password: 'admin123', display_name: '系统管理员', email: 'admin@releasehub.local', role: 'admin' },
  { username: 'operator', password: 'operator123', display_name: '内容运营', email: 'operator@releasehub.local', role: 'operator' },
  { username: 'demo', password: 'demo123', display_name: '演示客户', email: 'demo@customer.local', role: 'user' },
];
const userIds = {};
for (const u of users) {
  const info = db
    .prepare('INSERT INTO users (username, password_hash, display_name, email, role) VALUES (?, ?, ?, ?, ?)')
    .run(u.username, hashPassword(u.password), u.display_name, u.email, u.role);
  userIds[u.username] = Number(info.lastInsertRowid);
}

/* ---------------------------- 产品分类 -------------------------- */
const products = [
  { code: 'nova-suite', name: 'Nova 智能办公套件', icon: '🚀', description: '面向企业客户的智能办公与协同平台' },
  { code: 'atlas-data', name: 'Atlas 数据中台', icon: '📊', description: '数据采集、治理、分析与可视化一体化平台' },
  { code: 'sentinel-crm', name: 'Sentinel 客户管理', icon: '🛡️', description: '轻量级 CRM，覆盖线索、商机到回款全流程' },
];
const productIds = [];
for (const p of products) {
  const info = db
    .prepare('INSERT INTO products (code, name, description, icon) VALUES (?, ?, ?, ?)')
    .run(p.code, p.name, p.description, p.icon);
  productIds.push(Number(info.lastInsertRowid));
}

const categories = [
  { product_id: productIds[0], name: '快速入门', kind: 'doc' },
  { product_id: productIds[0], name: '功能指南', kind: 'doc' },
  { product_id: productIds[0], name: '常见问题', kind: 'doc' },
  { product_id: productIds[1], name: '部署手册', kind: 'doc' },
  { product_id: productIds[1], name: '数据模型', kind: 'doc' },
  { product_id: productIds[2], name: '销售流程', kind: 'doc' },
  { product_id: productIds[0], name: '产品演示', kind: 'video' },
  { product_id: productIds[1], name: '技术培训', kind: 'video' },
];
const categoryIds = [];
for (const c of categories) {
  const info = db
    .prepare('INSERT INTO categories (product_id, name, kind) VALUES (?, ?, ?)')
    .run(c.product_id, c.name, c.kind);
  categoryIds.push(Number(info.lastInsertRowid));
}

/* ----------------------------- 文档 ----------------------------- */
const documents = [
  {
    product_id: productIds[0], category_id: categoryIds[0], title: 'Nova 套件快速入门指南',
    summary: '10 分钟内完成账号开通、工作区创建与第一个自动化流程搭建。',
    content_md: `# Nova 套件快速入门指南

欢迎使用 **Nova 智能办公套件**。本指南将带你在 10 分钟内完成核心配置。

## 一、开通账号

1. 访问企业门户 \`https://portal.example.com\`
2. 使用企业邮箱注册并完成邮箱验证
3. 系统将自动分配默认工作区 **默认空间**

> 💡 提示：首次登录后请立即在「设置 → 安全」中开启两步验证。

## 二、创建第一个工作区

| 步骤 | 操作 | 说明 |
| ---- | ---- | ---- |
| 1 | 点击右上角「新建工作区」 | 建议按部门或项目命名 |
| 2 | 选择模板 | 可从空白开始 |
| 3 | 邀请成员 | 支持邮箱批量导入 |

## 三、搭建自动化流程

\`\`\`yaml
flow: daily-report
trigger:
  type: schedule
  cron: "0 9 * * 1-5"
steps:
  - action: query_table
    table: orders
  - action: send_message
    channel: team-lead
\`\`\`

## 四、下一步

- 阅读 [功能指南](/portal/docs) 了解协同、审批与报表能力
- 观看 [产品演示视频](/portal/videos) 快速了解界面
- 遇到问题请查阅 [常见问题](/portal/faq)
`,
  },
  {
    product_id: productIds[0], category_id: categoryIds[1], title: '工作流自动化实战：报销审批',
    summary: '用条件分支实现「金额分级审批」，包含 3 个可直接复用的模板。',
    content_md: `# 工作流自动化实战：报销审批

本文以报销审批为例，演示如何用条件分支实现金额分级审批。

## 流程设计

\`\`\`mermaid
graph LR
  A[提交报销] --> B{金额判断}
  B -->|≤ 5000| C[直属主管审批]
  B -->|5000~50000| D[部门总监审批]
  B -->|> 50000| E[财务总监审批]
  C --> F[出纳付款]
  D --> F
  E --> F
\`\`\`

## 关键配置

1. 触发器选择「表单提交」
2. 条件分支读取 \`amount\` 字段
3. 每个分支指定审批人组

## 三个可复用模板

- **采购申请**：多级审批 + 预算校验
- **加班申请**：自动计算时长 + 抄送 HR
- **用章申请**：串联法务审核

> 复杂流程建议先在沙箱环境验证，再切换到生产环境。
`,
  },
  {
    product_id: productIds[1], category_id: categoryIds[3], title: 'Atlas 数据中台部署手册（单机版）',
    summary: '在 4C8G 规格的服务器上完成 Atlas 的单机部署，包含环境检查与验证步骤。',
    content_md: `# Atlas 数据中台部署手册（单机版）

## 环境要求

| 项 | 最低 | 推荐 |
| -- | ---- | ---- |
| CPU | 2 核 | 4 核 |
| 内存 | 4 GB | 8 GB |
| 磁盘 | 50 GB SSD | 200 GB SSD |

## 部署步骤

### 1. 安装运行时

\`\`\`bash
node -v   # 需要 >= 20
npm -v
\`\`\`

### 2. 解压并配置

\`\`\`bash
tar -xzf atlas-server-1.4.2-linux-x64.tar.gz -C /opt
cd /opt/atlas
cp .env.example .env
\`\`\`

### 3. 初始化数据库

\`\`\`bash
node scripts/migrate.js
node scripts/seed.js
\`\`\`

### 4. 启动并验证

\`\`\`bash
npm start
curl http://localhost:8080/api/health
\`\`\`

预期返回 \`{"status":"ok"}\` 即部署成功。

## 常见问题

- **端口被占用**：修改 \`.env\` 中 \`PORT\` 值
- **数据库连接失败**：确认 PostgreSQL 已启动且账号密码正确
`,
  },
  {
    product_id: productIds[2], category_id: categoryIds[5], title: 'Sentinel CRM 销售流程标准作业手册',
    summary: '从线索分配到回款确认的标准流程，含 8 个关键节点与责任分工。',
    content_md: `# Sentinel CRM 销售流程标准作业手册

## 角色分工

| 角色 | 职责 | 关键节点 |
| ---- | ---- | -------- |
| 销售顾问 | 线索跟进、商机推进 | 线索分配、商机确认 |
| 售前顾问 | 方案与报价 | 方案提交 |
| 销售主管 | 商机审核 | 商机审批 |
| 财务 | 回款确认 | 回款核销 |

## 标准流程

1. **线索分配**：系统按区域与行业自动分配，24 小时内首次触达
2. **商机确认**：需求明确后转为商机，填写预计金额与周期
3. **方案提交**：售前顾问在 3 个工作日内提交方案
4. **商机审批**：金额分级，> 50 万需总监审批
5. **合同签订**：使用标准合同模板
6. **回款核销**：财务确认到账

> 每一步都会写入操作日志，可在「数据统计」中回溯。
`,
  },
];

const docIds = [];
for (const d of documents) {
  const slug = slugify(d.title, 'doc');
  const html = `<h1>${d.title}</h1>`; // 种子内容以 Markdown 为主，前端实时渲染
  const info = db
    .prepare(
      `INSERT INTO documents (product_id, category_id, title, slug, summary, content_md, content_html,
                              status, author_id, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)`
    )
    .run(d.product_id, d.category_id, d.title, slug, d.summary, d.content_md, html, userIds.operator, now());
  const id = Number(info.lastInsertRowid);
  docIds.push(id);
  db.prepare(
    `INSERT INTO document_versions (document_id, version, title, content_md, content_html, change_note, author_id)
     VALUES (?, 1, ?, ?, ?, '初始版本', ?)`
  ).run(id, d.title, d.content_md, html, userIds.operator);
  upsertSearchIndex({ type: 'document', id, title: d.title, body: `${d.summary} ${d.content_md.replace(/[#*`>\-|]/g, ' ')}`, tags: '' });
}

/* ----------------------------- 视频 ----------------------------- */
const videos = [
  {
    product_id: productIds[0], category_id: categoryIds[6], title: 'Nova 套件 3 分钟上手演示',
    description: '从登录到跑通第一个自动化流程，全流程实操演示。',
    embed_code: '<iframe src="https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ" title="Nova 演示" allowfullscreen loading="lazy" style="width:100%;aspect-ratio:16/9;border:0;border-radius:12px"></iframe>',
  },
  {
    product_id: productIds[1], category_id: categoryIds[7], title: 'Atlas 数据接入实战培训',
    description: '涵盖数据源接入、建模与报表搭建三个环节。',
    embed_code: '<iframe src="https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ" title="Atlas 培训" allowfullscreen loading="lazy" style="width:100%;aspect-ratio:16/9;border:0;border-radius:12px"></iframe>',
  },
];
for (const v of videos) {
  const info = db
    .prepare(
      `INSERT INTO videos (product_id, category_id, title, description, source_type, embed_code, status, author_id, published_at)
       VALUES (?, ?, ?, ?, 'embed', ?, 'published', ?, ?)`
    )
    .run(v.product_id, v.category_id, v.title, v.description, v.embed_code, userIds.operator, now());
  const id = Number(info.lastInsertRowid);
  upsertSearchIndex({ type: 'video', id, title: v.title, body: v.description || '', tags: 'embed' });
}

/* --------------------------- 安装包 --------------------------- */
const packages = [
  { product_id: productIds[0], name: 'Nova 办公套件客户端', version: '2.4.1', platform: 'win', channel: 'stable', status: 'release', size: 156_372_864 },
  { product_id: productIds[0], name: 'Nova 办公套件客户端', version: '2.5.0-beta.1', platform: 'win', channel: 'beta', status: 'beta', size: 159_204_096 },
  { product_id: productIds[0], name: 'Nova 办公套件客户端', version: '2.4.1', platform: 'mac', channel: 'stable', status: 'release', size: 148_897_792 },
  { product_id: productIds[1], name: 'Atlas 数据中台服务端', version: '1.4.2', platform: 'linux', channel: 'stable', status: 'release', size: 342_814_720 },
  { product_id: productIds[1], name: 'Atlas 数据中台服务端', version: '1.5.0', platform: 'linux', channel: 'stable', status: 'draft', size: 351_477_376 },
  { product_id: productIds[2], name: 'Sentinel CRM 桌面端', version: '3.0.7', platform: 'win', channel: 'stable', status: 'release', size: 89_128_960 },
  { product_id: productIds[2], name: 'Sentinel CRM 桌面端', version: '2.9.9', platform: 'win', channel: 'stable', status: 'deprecated', size: 87_654_272 },
];
for (const p of packages) {
  const sv = parseSemver(p.version);
  // 真实落盘：生成一个小的占位二进制（不模拟数百 MB 体积），并回填 file_path / file_size / md5 / sha256
  // ⚠️ 必须真实存在且校验码与内容一致，否则下载链路 404、F-10 校验码展示是错的
  const ext = p.platform === 'win' ? 'exe' : p.platform === 'mac' ? 'dmg' : 'sh';
  const fileName = `${p.name}-${sv.raw}-${p.platform}.${ext}`;
  const storedName = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${fileName}`;
  // 绝对路径：避免依赖进程 CWD（双击启动 / 由 PM2 拉起时 CWD 不确定）
  const absPath = join(STORAGE_DIR, storedName);
  mkdirSync(dirname(absPath), { recursive: true });
  // 占位内容：头部带可读标识，便于人工确认是示例文件
  const payload = Buffer.concat([
    Buffer.from(`Release Hub 示例安装包占位文件\nname=${p.name}\nversion=${sv.raw}\nplatform=${p.platform}\n`),
    Buffer.from(p.name + p.version + p.platform),
  ]);
  writeFileSync(absPath, payload);
  const fileMd5 = createHash('md5').update(payload).digest('hex');
  const fileSha = createHash('sha256').update(payload).digest('hex');
  const info = db
    .prepare(
      `INSERT INTO packages (product_id, name, version, platform, channel, description, file_name, file_path,
                             file_size, md5, sha256, status, require_email, download_limit, author_id, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      p.product_id, p.name, sv.raw, p.platform, p.channel,
      `${p.name} ${sv.raw} 官方安装包（示例数据，文件为占位内容）`,
      fileName,
      absPath, payload.length, fileMd5, fileSha, p.status,
      p.channel === 'partner' ? 1 : 0, 0, userIds.operator,
      p.status === 'release' ? now() : null
    );
  const id = Number(info.lastInsertRowid);
  upsertSearchIndex({ type: 'package', id, title: `${p.name} ${sv.raw}`, body: `${p.platform} ${p.channel}`, tags: `${p.platform} ${p.channel}` });
}

/* --------------------------- 操作日志 -------------------------- */
db.prepare(
  `INSERT INTO operation_logs (username, action, target_type, detail, ip)
   VALUES ('system', 'init', 'system', '初始化种子数据', '127.0.0.1')`
).run();

setSetting('siteName', '资源发布台 Release Hub');
setSetting('siteNotice', '欢迎使用资源发布台 —— 统一查阅产品文档、观看教程视频、下载最新安装包。');

console.log('[seed] 完成 ✅');
console.log('  管理员：admin / admin123');
console.log('  内容运营：operator / operator123');
console.log('  演示用户：demo / demo123');
console.log(`  产品 ${productIds.length} 个 · 文档 ${docIds.length} 篇 · 视频 ${videos.length} 个 · 安装包 ${packages.length} 个`);
process.exit(0);
