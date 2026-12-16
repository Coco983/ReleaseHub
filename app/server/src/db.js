/**
 * 数据库层：使用 Node v22 内置 node:sqlite（零原生编译依赖）
 * 包含建表、索引、FTS5 全文检索虚拟表、种子数据
 */
// 数据库实例与路径常量统一由 db-instance.js 提供（打破循环依赖）
import { db, DATA_DIR, STORAGE_DIR, TMP_DIR, COVER_DIR } from './db-instance.js';

export { db, DATA_DIR, STORAGE_DIR, TMP_DIR, COVER_DIR };

/* ------------------------------------------------------------------ */
/* Schema                                                              */
/* ------------------------------------------------------------------ */
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  email         TEXT,
  role          TEXT NOT NULL DEFAULT 'user',     -- admin | operator | user
  status        TEXT NOT NULL DEFAULT 'active',    -- active | disabled
  last_login_at TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  deleted_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
/* 部分唯一索引：软删除的账号不占用用户名 */
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_active
  ON users(username) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS products (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  code        TEXT NOT NULL,
  name        TEXT NOT NULL,
  description TEXT,
  icon        TEXT DEFAULT '📦',
  status      TEXT NOT NULL DEFAULT 'active',   -- active | archived
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  deleted_at  TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_code_active ON products(code) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,
  parent_id  INTEGER REFERENCES categories(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'doc',      -- doc | video | package | mixed
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_categories_product ON categories(product_id);

/* ---------------- 合集（教程合集：文档与视频的编排目录） ---------------- */
CREATE TABLE IF NOT EXISTS collections (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  title        TEXT NOT NULL,
  slug         TEXT NOT NULL,
  summary      TEXT,
  cover        TEXT,
  status       TEXT NOT NULL DEFAULT 'draft',    -- draft | published | archived
  visibility   TEXT NOT NULL DEFAULT 'public',   -- public | login_required | role
  visibility_roles TEXT,
  sort_order   INTEGER NOT NULL DEFAULT 0,       -- 合集之间的展示顺序
  author_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  published_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  deleted_at   TEXT
);
/* 部分唯一索引：软删除的合集不占用 slug */
CREATE UNIQUE INDEX IF NOT EXISTS idx_collections_slug_active
  ON collections(slug) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_collections_status ON collections(status);

CREATE TABLE IF NOT EXISTS collection_items (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  resource_type TEXT NOT NULL,                    -- document | video
  resource_id   INTEGER NOT NULL,
  note          TEXT,                             -- 条目在目录里的说明（可选）
  sort_order    INTEGER NOT NULL DEFAULT 0,        -- 条目在合集内的先后顺序
  created_at    TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_collection_items_collection ON collection_items(collection_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_collection_items_resource ON collection_items(resource_type, resource_id);

CREATE TABLE IF NOT EXISTS documents (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id      INTEGER REFERENCES products(id) ON DELETE SET NULL,
  category_id     INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  title           TEXT NOT NULL,
  slug            TEXT NOT NULL,
  summary         TEXT,
  content_md      TEXT DEFAULT '',
  content_html    TEXT DEFAULT '',
  cover           TEXT,
  status          TEXT NOT NULL DEFAULT 'draft',   -- draft | published | archived
  visibility      TEXT NOT NULL DEFAULT 'public',  -- public | login_required | role
  visibility_roles TEXT,                            -- 逗号分隔的角色列表（visibility=role 时生效）
  current_version INTEGER NOT NULL DEFAULT 1,
  author_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  published_at    TEXT,
  view_count      INTEGER NOT NULL DEFAULT 0,
  download_count  INTEGER NOT NULL DEFAULT 0,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  deleted_at      TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_slug_active ON documents(slug) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_documents_product ON documents(product_id);
CREATE INDEX IF NOT EXISTS idx_documents_category ON documents(category_id);
CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);

CREATE TABLE IF NOT EXISTS document_versions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL,
  title       TEXT NOT NULL,
  content_md  TEXT DEFAULT '',
  content_html TEXT DEFAULT '',
  change_note TEXT,
  author_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_docver_doc ON document_versions(document_id, version);

CREATE TABLE IF NOT EXISTS videos (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id   INTEGER REFERENCES products(id) ON DELETE SET NULL,
  category_id  INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  title        TEXT NOT NULL,
  description  TEXT,
  cover        TEXT,
  source_type  TEXT NOT NULL DEFAULT 'upload',   -- upload | embed
  file_path    TEXT,
  hls_path     TEXT,
  embed_code   TEXT,
  duration     INTEGER DEFAULT 0,
  file_size    INTEGER DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'draft',     -- draft | published | archived
  visibility      TEXT NOT NULL DEFAULT 'public',  -- public | login_required | role
  visibility_roles TEXT,
  author_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  published_at TEXT,
  view_count   INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  deleted_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_videos_product ON videos(product_id);

CREATE TABLE IF NOT EXISTS video_progress (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id   INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  position   REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(video_id, user_id)
);

CREATE TABLE IF NOT EXISTS packages (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id     INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  version        TEXT NOT NULL,
  platform       TEXT NOT NULL,                   -- windows | macos | linux | android | ios | web
  channel        TEXT NOT NULL DEFAULT 'official',-- official | beta | partner
  description    TEXT,
  file_name      TEXT NOT NULL,
  file_path      TEXT NOT NULL,
  file_size      INTEGER NOT NULL DEFAULT 0,
  md5            TEXT,
  sha256         TEXT,
  status         TEXT NOT NULL DEFAULT 'draft',   -- draft | beta | release | deprecated | archived
  visibility      TEXT NOT NULL DEFAULT 'public',  -- public | login_required | role
  visibility_roles TEXT,
  require_email  INTEGER NOT NULL DEFAULT 0,
  download_limit INTEGER NOT NULL DEFAULT 0,
  download_count INTEGER NOT NULL DEFAULT 0,
  author_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  published_at   TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  deleted_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_packages_product ON packages(product_id);
CREATE INDEX IF NOT EXISTS idx_packages_status ON packages(status);
/* 部分唯一索引：软删除的行不再占用唯一键（表级 UNIQUE 会把 deleted_at 非空的行也算进去） */
CREATE UNIQUE INDEX IF NOT EXISTS idx_packages_unique_active
  ON packages(product_id, version, platform, channel) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS upload_sessions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  upload_id     TEXT NOT NULL UNIQUE,
  file_name     TEXT NOT NULL,
  file_size     INTEGER NOT NULL DEFAULT 0,
  chunk_size    INTEGER NOT NULL DEFAULT 0,
  total_chunks  INTEGER NOT NULL DEFAULT 0,
  received      TEXT NOT NULL DEFAULT '[]',
  md5           TEXT,
  target_type   TEXT NOT NULL DEFAULT 'package', -- package | video
  status        TEXT NOT NULL DEFAULT 'uploading',-- uploading | merged | failed
  created_at    TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS download_tokens (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  token      TEXT NOT NULL UNIQUE,
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  email      TEXT,
  expires_at TEXT NOT NULL,
  used       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS operation_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER,
  username    TEXT,
  action      TEXT NOT NULL,
  target_type TEXT,
  target_id   TEXT,
  detail      TEXT,
  ip          TEXT,
  user_agent  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_oplog_created ON operation_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS access_logs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  resource_type TEXT NOT NULL,   -- document | video | package | search
  resource_id  TEXT,
  action       TEXT NOT NULL,   -- view | download | play | search
  user_id      INTEGER,
  keyword      TEXT,
  ip           TEXT,
  user_agent   TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_accesslog_created ON access_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_accesslog_resource ON access_logs(resource_type, resource_id);

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS email_gate (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT NOT NULL,
  package_id INTEGER,
  ip         TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
`);

/* ------------------------------------------------------------------ */
/* 轻量迁移：为已存在的库补齐后加字段                                */
/* ------------------------------------------------------------------ */
function ensureColumn(table, column, ddl) {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  } catch (e) {
    console.warn(`[migrate] ${table}.${column}: ${e.message}`);
  }
}
ensureColumn('categories', 'deleted_at', "deleted_at TEXT");
ensureColumn('documents', 'visibility', "visibility TEXT NOT NULL DEFAULT 'public'");
ensureColumn('documents', 'visibility_roles', "visibility_roles TEXT");
ensureColumn('videos', 'visibility', "visibility TEXT NOT NULL DEFAULT 'public'");
ensureColumn('videos', 'visibility_roles', "visibility_roles TEXT");
ensureColumn('packages', 'visibility', "visibility TEXT NOT NULL DEFAULT 'public'");
ensureColumn('packages', 'visibility_roles', "visibility_roles TEXT");

/**
 * 迁移：把表级 / 列级 UNIQUE 约束改为「部分唯一索引」
 *
 * 背景：表级 UNIQUE 与列级 UNIQUE（如 `username TEXT NOT NULL UNIQUE`）都会把
 *       软删除（deleted_at 非空）的行也计入唯一键，导致「删除后无法用同名/同版本重建」。
 *       SQLite 不支持 DROP CONSTRAINT，只能重建表。
 *
 * 采用「建新表 → 拷数据 → 删旧表 → 改名」而非「改名旧表 → 建新表」，
 * 后者会被 SQLite 的外键引用重写机制破坏（ALTER TABLE RENAME 会改写其它表里的外键指向）。
 */
function migratePartialUnique(table, buildDdl) {
  const sql = db.prepare('SELECT sql FROM sqlite_master WHERE type = ? AND name = ?').get('table', table)?.sql || '';
  if (!/\bUNIQUE\b/i.test(sql)) return;

  const tmp = `${table}__mig`;
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  const colList = cols.join(', ');

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    db.exec(buildDdl(tmp));
    db.exec(`INSERT INTO ${tmp} (${colList}) SELECT ${colList} FROM ${table}`);
    db.exec(`DROP TABLE ${table}`);
    db.exec(`ALTER TABLE ${tmp} RENAME TO ${table}`);
    db.exec('COMMIT');
    console.warn(`[migrate] ${table}: UNIQUE 约束已改为部分唯一索引（${cols.length} 列数据已保留）`);
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    console.error(`[migrate] ${table} 迁移失败: ${e.message}`);
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

migratePartialUnique('users', (t) => `
  CREATE TABLE ${t} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL,
    email TEXT,
    role TEXT NOT NULL DEFAULT 'user',
    status TEXT NOT NULL DEFAULT 'active',
    last_login_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_users_role ON ${t}(role);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_active ON ${t}(username) WHERE deleted_at IS NULL;
`);

migratePartialUnique('products', (t) => `
  CREATE TABLE ${t} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    icon TEXT DEFAULT '📦',
    status TEXT NOT NULL DEFAULT 'active',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    deleted_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_products_code_active ON ${t}(code) WHERE deleted_at IS NULL;
`);

migratePartialUnique('documents', (t) => `
  CREATE TABLE ${t} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    slug TEXT NOT NULL,
    summary TEXT,
    content_md TEXT DEFAULT '',
    content_html TEXT DEFAULT '',
    cover TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    current_version INTEGER NOT NULL DEFAULT 1,
    author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    published_at TEXT,
    view_count INTEGER NOT NULL DEFAULT 0,
    download_count INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_documents_product ON ${t}(product_id);
  CREATE INDEX IF NOT EXISTS idx_documents_category ON ${t}(category_id);
  CREATE INDEX IF NOT EXISTS idx_documents_status ON ${t}(status);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_slug_active ON ${t}(slug) WHERE deleted_at IS NULL;
`);

migratePartialUnique('packages', (t) => `
  CREATE TABLE ${t} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    version TEXT NOT NULL,
    platform TEXT NOT NULL,
    channel TEXT NOT NULL DEFAULT 'stable',
    description TEXT,
    file_name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    md5 TEXT,
    sha256 TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    require_email INTEGER NOT NULL DEFAULT 0,
    download_limit INTEGER NOT NULL DEFAULT 0,
    download_count INTEGER NOT NULL DEFAULT 0,
    author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    published_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_packages_product ON ${t}(product_id);
  CREATE INDEX IF NOT EXISTS idx_packages_status ON ${t}(status);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_packages_unique_active
    ON ${t}(product_id, version, platform, channel) WHERE deleted_at IS NULL;
`);

/* ------------------------------------------------------------------ */
/* FTS5 全文检索                                                       */
/* 采用 trigram 分词器：支持中文子串检索（unicode61 不切分中文）。    */
/* 2 字中文查询由 search.js 的 LIKE 通道兜底。                        */
/* 生产目标：Elasticsearch —— 保持 search.js 的双通道抽象不变。       */
/* ------------------------------------------------------------------ */
db.exec(`
CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(
  resource_type UNINDEXED,
  resource_id   UNINDEXED,
  title,
  body,
  tags,
  tokenize = 'trigram'
);
`);

/* 辅助倒排表：解决 trigram 对 2 字中文查询召回为 0 的缺陷 */
db.exec(`
CREATE TABLE IF NOT EXISTS search_terms (
  term         TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id  TEXT NOT NULL,
  UNIQUE(term, resource_type, resource_id)
);
CREATE INDEX IF NOT EXISTS idx_search_terms_term ON search_terms(term);
CREATE INDEX IF NOT EXISTS idx_search_terms_res ON search_terms(resource_type, resource_id);
`);

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */
export const now = () => new Date().toLocaleString('sv-SE').replace('T', ' ');

/** 执行写操作并记录时间戳 */
// 检索索引的读写委托给数据访问层（见 src/repo/searchRepo.js）
export { upsertSearchIndex, removeFromSearchIndex } from './repo/searchRepo.js';

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now','localtime'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, String(value));
}

export function logOperation(req, action, targetType, targetId, detail) {
  try {
    db.prepare(
      `INSERT INTO operation_logs (user_id, username, action, target_type, target_id, detail, ip, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      req?.user?.id ?? null,
      req?.user?.username ?? 'anonymous',
      action,
      targetType ?? null,
      targetId != null ? String(targetId) : null,
      detail ?? null,
      clientIp(req),
      req?.get?.('user-agent') ?? null
    );
  } catch (e) {
    console.error('[logOperation]', e.message);
  }
}

export function logAccess(req, resourceType, resourceId, action, keyword = null) {
  try {
    db.prepare(
      `INSERT INTO access_logs (resource_type, resource_id, action, user_id, keyword, ip, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      resourceType,
      resourceId != null ? String(resourceId) : null,
      action,
      req?.user?.id ?? null,
      keyword,
      clientIp(req),
      req?.get?.('user-agent') ?? null
    );
  } catch (e) {
    console.error('[logAccess]', e.message);
  }
}

export function clientIp(req) {
  if (!req) return null;
  const fwd = req.headers?.['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.ip || req.socket?.remoteAddress || null;
}

