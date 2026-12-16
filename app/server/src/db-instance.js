/**
 * 数据库实例（单一职责）
 * 独立成文件以打破 db.js ↔ repo/searchRepo.js 的循环依赖：
 *   db.js（Schema + 业务辅助）──▶ db-instance.js
 *   repo/searchRepo.js ──────────▶ db-instance.js
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = join(__dirname, '..', 'data');
export const STORAGE_DIR = join(DATA_DIR, 'storage');
export const TMP_DIR = join(DATA_DIR, 'tmp');
// 视频封面独立目录：与视频源文件分开，便于静态服务暴露与容量管理
export const COVER_DIR = join(STORAGE_DIR, 'covers');

for (const d of [DATA_DIR, STORAGE_DIR, TMP_DIR, COVER_DIR]) mkdirSync(d, { recursive: true });

const DB_PATH = process.env.RH_DB_PATH || join(DATA_DIR, 'release-hub.db');

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
// 写锁等待：并发写入时不立即报 SQLITE_BUSY，而是等待最多 5s
db.exec('PRAGMA busy_timeout = 5000;');

export default db;
