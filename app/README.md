# 资源发布台 Release Hub

> 集中管理**操作文档 / 视频教程 / 安装文件**的统一发布出口 —— 纯 Web 应用（B/S 架构），含 Web 管理后台（发布端）+ Web 用户门户（消费端），移动端响应式适配。

本仓库基于 `需求文档.docx`（V2.0 B/S 架构版）实现，需求基线见 [`../docs/需求基线.md`](../docs/需求基线.md)。

---

## 一、快速启动

### 方式 A：单端口生产模式（推荐）

```bash
# 1. 构建前端
cd app/web
npm install
npm run build

# 2. 初始化数据库并写入种子数据
cd ../server
npm install
node src/seed.js

# 3. 启动（同时提供 API 与前端静态资源）
node src/index.js
```

打开 <http://localhost:5178> 即可访问。

### 方式 B：前后端分离开发模式

```bash
# 终端 1 —— 后端
cd app/server && npm run dev          # http://localhost:5178

# 终端 2 —— 前端（Vite 代理 /api → 5178）
cd app/web && npm run dev             # http://localhost:5179
```

### 演示账号

| 角色 | 账号 | 密码 | 权限 |
|---|---|---|---|
| 发布管理员 | `admin` | `admin123` | 全部权限 + 用户管理 / 操作日志 / 系统设置 |
| 内容运营 | `operator` | `operator123` | 内容管理 + 版本发布 |
| 终端用户 | `demo` | `demo123` | 仅浏览与下载 |

---

## 二、技术栈

| 层 | 选型 | 说明 |
|---|---|---|
| 前端 | Vue 3 + Vite 6 + Vue Router + Pinia + TailwindCSS 3 | 组件化 SPA，响应式断点 375 / 768 / 1440 |
| 图表 | ECharts 5 | 仪表盘趋势图与资源分布 |
| 视频 | hls.js + HTML5 `<video>` | 本地走原生渐进播放，生产可切 HLS |
| 传输 | fetch + FormData | 浏览器端分片上传（SparkMD5 校验） |
| 后端 | Node 22 + Express 4 | 无外部服务依赖 |
| 数据库 | **Node 22 内置 `node:sqlite`** | SQLite 3.51.2，**零原生编译依赖**；含 FTS5 全文检索 |
| 认证 | JWT（HS256）+ bcryptjs | HTTP-only Cookie + Bearer 双通道 |
| 存储 | 本地磁盘 `data/storage` | 生产可替换为 OSS/COS（接口边界不变） |

**依赖降级策略**：需求文档中的 Elasticsearch / Redis / OSS / FFmpeg HLS 转码 / Resumable.js / SparkMD5，在本实现中分别由 **SQLite FTS5 双层索引 / 无 / 本地磁盘 / MP4 直连 + hls.js 可切换 / 自研分片上传 / spark-md5** 承接，均保持**接口边界不变**，生产环境可平滑替换。

---

## 三、目录结构

```
D:\Release Hub\
├── 需求文档.docx                    # 用户原始需求
├── docs\                            # 全栈交付全案（5 阶段方案）
│   ├── 需求基线.md                   # 从 docx 提取的结构化需求（唯一事实源）
│   ├── 01-需求与平台选型报告.md
│   ├── 02-产品定义方案.md             # PRD（含 §7.5 检索实现口径）
│   ├── 03-技术研发方案.md
│   ├── 04-测试保障方案.md
│   ├── 05-上线发布方案.md
│   ├── 06-运维保障方案.md
│   └── 07-运营增长方案.md
└── app\
    ├── server\                      # Node + Express + SQLite
    │   ├── src\
    │   │   ├── index.js             # 入口：中间件 / 路由挂载 / 静态托管
    │   │   ├── db-instance.js       # 数据库实例（打破循环依赖）
    │   │   ├── db.js                # Schema + 迁移 + 业务辅助
    │   │   ├── auth.js              # JWT + RBAC 权限矩阵
    │   │   ├── utils.js             # 响应封装 / SemVer / 签名 URL / 错误码
    │   │   ├── repo\searchRepo.js   # 检索数据访问层（ES 替换边界）
    │   │   └── routes\              # auth / products / documents / videos /
    │   │                            # packages / search / admin / portal
    │   └── scripts\                 # smoke-test / qa-suite / 备份与巡检脚本
    └── web\                         # Vue 3 前端
        └── src\
            ├── api\index.js         # API 客户端 + 分片上传封装
            ├── layouts\              # AdminLayout / PortalLayout
            ├── components\           # RhModal / RhToast / RhPagination /
            │                        # RhStatusTag / RhMarkdownEditor
            ├── composables\          # useToast / useFormat
            ├── stores\               # Pinia auth
            └── views\                # portal/（消费端） admin/（发布端）
```

---

## 四、核心能力与实现位置

| PRD 功能 | 实现位置 | 关键说明 |
|---|---|---|
| F-02 全局搜索 | `routes/search.js` + `repo/searchRepo.js` | **三通道并集**：FTS5 trigram（≥3 字 + bm25 + 高亮）+ `search_terms` 辅助倒排（bigram + **单字** + 拉丁归一/前缀）+ 列级 LIKE（跨词组长尾，仅在索引通道召回不足时启用）。解决 unicode61 不切中文、trigram 表级 MATCH 对 2 字查询失效两大缺陷 |
| F-03 在线编辑器 | `components/RhMarkdownEditor.vue` | Markdown 分栏编辑 + 实时预览 + DOMPurify 净化 + 2s 防抖自动保存 |
| F-04 多格式导入 | `routes/documents.js` | Word（mammoth）/ PDF（pdf-parse v2）/ Markdown → HTML |
| F-05 文档版本 | `documents.js` + `document_versions` 表 | 版本快照 + 回滚（回滚生成新版本，不丢历史） |
| F-06 视频播放 | `routes/videos.js` + `PortalVideoDetail.vue` | HTML5 `<video>` + Range 请求；生产可切 HLS.js |
| F-07 断点续播 | `video_progress` 表 | 登录走服务端（跨设备），未登录走 localStorage |
| F-08 分片上传 | `api/index.js` + `routes/packages.js` | SparkMD5 计算 + 分片 + 断点续传 + 秒传判定 |
| F-09 签名下载 | `utils.js` `signDownload` | base64url(payload) + HMAC-SHA256，TTL 900s，nonce 一次性 |
| F-10 校验码 | `packages` 表 | 服务端 MD5/SHA256，落库 + 响应头 `X-Checksum-*` |
| F-11 自动升级 API | `routes/products.js` | `GET /api/v1/products/{id}/latest`，含 `upgradeRequired` / `isBeta` / 语义错误码 |
| F-12 状态机 | `routes/packages.js` `STATUS_FLOW` | 草稿→公测→正式→已弃用→已归档，跳档需二次确认 |
| F-13 冲突检测 | `routes/packages.js` | SemVer 校验 + 版本倒退 + 同版本同平台重复 |
| F-14 权限 | `auth.js` `PERMISSIONS` | 三角色 RBAC（admin / operator / user）+ guest 匿名态 |
| F-15 操作日志 | `operation_logs` 表 | 全量管理操作留痕 |
| F-16 数据看板 | `admin/dashboard` | ECharts 趋势图 + 分布图 + Top 榜 |
| F-17 响应式 | 全局 Tailwind 断点 | 375 / 768 / 1440 三断点，移动端折叠菜单 |

---

## 五、API 速览

统一响应结构：`{ code, message, data, errorCode? }`，`code === 0` 表示成功；业务错误附语义 `errorCode`。

### 门户（公开）
```
GET  /api/v1/portal/home
GET  /api/v1/portal/documents?product_id=&category_id=&keyword=&page=
GET  /api/v1/portal/documents/:id
GET  /api/v1/portal/videos?product_id=
GET  /api/v1/portal/packages?product_id=&platform=
GET  /api/v1/search?q=&type=&page=
GET  /api/v1/search/suggest?q=
```

### 认证
```
POST /api/v1/auth/login          { username, password } → { token, user }
POST /api/v1/auth/logout
GET  /api/v1/auth/me
POST /api/v1/auth/password       { oldPassword, newPassword }
```

### 管理（需登录 + RBAC）
```
GET    /api/v1/admin/dashboard
GET    /api/v1/admin/logs?action=&target_type=&keyword=
GET    /api/v1/admin/users
POST   /api/v1/admin/users
PUT    /api/v1/admin/users/:id
DELETE /api/v1/admin/users/:id
GET    /api/v1/admin/settings
PUT    /api/v1/admin/settings

GET    /api/v1/products
POST   /api/v1/products
PUT    /api/v1/products/:id
DELETE /api/v1/products/:id
GET    /api/v1/categories?product_id=
POST   /api/v1/categories
GET    /api/v1/products/:id/latest?platform=&channel=&current=&includeBeta=
```

### 内容
```
GET    /api/v1/documents?product_id=&category_id=&status=&keyword=&page=
POST   /api/v1/documents
GET    /api/v1/documents/:id
PUT    /api/v1/documents/:id
DELETE /api/v1/documents/:id
GET    /api/v1/documents/:id/versions
GET    /api/v1/documents/:id/versions/:version
POST   /api/v1/documents/:id/rollback     { version }
POST   /api/v1/documents/import            (multipart)
GET    /api/v1/documents/:id/print          (打印视图)
GET    /api/v1/documents/:id/export         (导出 HTML)

GET    /api/v1/videos
POST   /api/v1/videos                       (第三方 iframe 嵌入)
PUT    /api/v1/videos/:id
DELETE /api/v1/videos/:id
GET    /api/v1/videos/:id/stream            (Range 流式播放)
GET    /api/v1/videos/:id/hls/:file         (HLS，生产转码后启用)
GET    /api/v1/videos/:id/progress
POST   /api/v1/videos/:id/progress          { position }
```

### 安装包与发布
```
GET    /api/v1/packages?product_id=&platform=&channel=&status=
POST   /api/v1/packages
POST   /api/v1/releases                     (统一发布入口)
PUT    /api/v1/packages/:id
DELETE /api/v1/packages/:id
POST   /api/v1/packages/:id/status          { status, confirm? }
POST   /api/v1/packages/:id/download-ticket { email?, ttl? } → { downloadUrl }
GET    /api/v1/downloads/:token

POST   /api/v1/packages/upload/init
POST   /api/v1/packages/upload/chunk        (multipart)
POST   /api/v1/packages/upload/merge
GET    /api/v1/packages/upload/:uploadId/status
```

### 升级 API 语义错误码
`PRODUCT_NOT_FOUND` / `NO_RELEASE` / `PLATFORM_UNSUPPORTED` / `INVALID_PLATFORM` / `INVALID_VERSION` / `VERSION_DUPLICATE` / `VERSION_REGRESSION` / `ARTIFACT_DUPLICATE` / `INVALID_SEMVER` / `INVALID_STATE_TRANSITION` / `DOWNLOAD_TOKEN_EXPIRED` / `DOWNLOAD_TOKEN_INVALID` / `DOWNLOAD_TOKEN_USED` / `FILE_UNAVAILABLE`

---

## 六、测试

```bash
cd app/server
node scripts/smoke-test.js      # 端到端接口冒烟（约 50+ 断言）
node scripts/qa-suite.js        # QA 专项用例集（含 F-02-R1~R-02-R5 检索专项）
```

前端构建校验：

```bash
cd app/web && npm run build
```

---

## 七、环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `5178` | 服务端口 |
| `RH_DB_PATH` | `data/release-hub.db` | SQLite 数据库路径 |
| `RH_JWT_SECRET` | 开发默认值 | **生产必须覆盖**，用于签发登录态 |
| `RH_DOWNLOAD_SECRET` | 开发默认值 | **生产必须覆盖**，用于签发下载票据 |
| `RH_JWT_EXPIRES` | `12h` | 登录态有效期 |

---

## 八、生产上线前必做

1. 覆盖 `RH_JWT_SECRET` / `RH_DOWNLOAD_SECRET`（弱密钥等于无签名保护）
2. 全站 HTTPS，数据库纳入每日自动备份并演练恢复
3. 执行 `docs/04-测试保障方案.md` 的质量门禁（关键项 P0 缺陷 = 0）
4. 按 `docs/05-上线发布方案.md` 的 Go/No-Go 清单逐项确认
5. 按 `docs/06-运维保障方案.md` 配置监控告警与巡检脚本
