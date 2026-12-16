/**
 * Release Hub 服务端入口
 * 端口默认 5178（可通过 PORT 覆盖）
 */
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { db } from './db.js';
import { attachUser } from './auth.js';
import { fail } from './utils.js';
import { buildCorsOptions, createRateLimiter } from './security.js';
import { DOC_IMAGE_DIR } from './lib/doc-images.js';
import { COVER_DIR } from './db-instance.js';

import authRoutes from './routes/auth.js';
import productRoutes from './routes/products.js';
import documentRoutes from './routes/documents.js';
import videoRoutes from './routes/videos.js';
import packageRoutes from './routes/packages.js';
import collectionRoutes from './routes/collections.js';
import searchRoutes from './routes/search.js';
import adminRoutes from './routes/admin.js';
import portalRoutes from './routes/portal.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 5178;

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

app.use(cors(buildCorsOptions()));
app.use(express.json({ limit: '4mb' }));
app.use(express.urlencoded({ extended: true, limit: '4mb' }));
app.use(cookieParser());
app.use(attachUser);

// 请求日志（简洁版）
app.use((req, res, next) => {
  const t0 = Date.now();
  res.on('finish', () => {
    if (req.path.startsWith('/api')) {
      console.log(`[${new Date().toLocaleTimeString('zh-CN')}] ${req.method} ${req.originalUrl} → ${res.statusCode} (${Date.now() - t0}ms)`);
    }
  });
  next();
});

/* ---------------------------- API ---------------------------- */
// 限流（生产多实例应换成 Redis 实现，接口边界不变）
const authLimiter = createRateLimiter({ windowMs: 60_000, max: 20 });
const ticketLimiter = createRateLimiter({ windowMs: 60_000, max: 60 });
const searchLimiter = createRateLimiter({ windowMs: 60_000, max: 120 });

app.use('/api/v1/auth/login', authLimiter);
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1', productRoutes);
app.use('/api/v1', documentRoutes);
app.use('/api/v1', videoRoutes);
app.use('/api/v1/packages/:id/download-ticket', ticketLimiter);
app.use('/api/v1', packageRoutes);
app.use('/api/v1', collectionRoutes);
app.use('/api/v1/search', searchLimiter);
app.use('/api/v1', searchRoutes);
app.use('/api/v1', adminRoutes);
app.use('/api/v1', portalRoutes);

// 文档内嵌图片外置后的静态访问（Word 导入的图片不再以 base64 内联正文）
// express.static 默认拒绝目录穿越，且只提供文件不列目录。
app.use('/api/v1/doc-images', express.static(DOC_IMAGE_DIR, {
  maxAge: '30d',
  immutable: true,
  index: false,
  dotfiles: 'deny',
}));

// 视频封面静态访问（文件名随机不可猜测，express.static 默认拒绝目录穿越）
// 封面替换时文件名会变，故可长期缓存。
app.use('/api/v1/video-covers', express.static(COVER_DIR, {
  maxAge: '30d',
  immutable: true,
  index: false,
  dotfiles: 'deny',
}));

app.get('/api/v1/health', (_req, res) => {
  res.json({ code: 0, message: 'ok', data: { service: 'release-hub', time: new Date().toISOString() } });
});

/* ------------------------ 静态前端 -------------------------- */
const webDist = join(__dirname, '..', '..', 'web', 'dist');
if (existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(join(webDist, 'index.html'));
  });
  console.log(`[release-hub] 静态前端已挂载: ${webDist}`);
}

/* ------------------------- 错误处理 -------------------------- */
app.use((req, res) => fail(res, 404, 40400, `接口不存在: ${req.method} ${req.path}`));

app.use((err, _req, res, _next) => {
  // multer 体积超限 → 413（QA-N12：原实现落到 500，客户端无法区分「太大」与「服务端故障」）
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    const limit = err.limit ? `单次分片上限 ${Math.round(err.limit / 1024 / 1024)}MB` : '文件过大';
    console.warn('[error] 上传体积超限:', limit);
    return res.status(413).json({ code: 41301, message: `上传内容超出限制（${limit}），请减小分片大小`, data: null });
  }
  if (err && err.code === 'LIMIT_UNEXPECTED_FILE') {
    return res.status(400).json({ code: 40031, message: '非预期的上传字段', data: null });
  }
  console.error('[error]', err);
  const status = err.status || 500;
  res.status(status).json({ code: status * 100 + 1, message: err.message || '服务器内部错误', data: null });
});

app.listen(PORT, () => {
  console.log(`\n  资源发布台 Release Hub · 服务端已启动`);
  console.log(`  → http://localhost:${PORT}`);
  console.log(`  → 数据库: ${process.env.RH_DB_PATH || 'data/release-hub.db'}`);
  console.log(`  → 前端${existsSync(webDist) ? '（生产构建已挂载）' : '（开发模式请另启 vite: npm run dev -w app/web）'}\n`);
});

export default app;
