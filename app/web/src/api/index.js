/**
 * Release Hub 前端 API 客户端
 * 统一响应结构 { code, message, data }，token 存 localStorage 并随请求携带
 */
const BASE = import.meta.env.VITE_API_BASE || '/api/v1';
const TOKEN_KEY = 'rh_token';

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}
export function setToken(t) {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
}

class ApiError extends Error {
  constructor(code, message, status, errorCode = '') {
    super(message);
    this.code = code;
    this.status = status;
    // 服务端 failWith 会把业务错误码放在 errorCode 字段（如 LOGIN_REQUIRED / FORBIDDEN），
    // 而 code 只是 HTTP 状态派生数字。前端必须保留 errorCode 才能区分「需登录」与普通 401。
    this.errorCode = errorCode || '';
  }
}

async function request(method, path, { body, params, raw } = {}) {
  let url = `${BASE}${path}`;
  if (params) {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') qs.append(k, v);
    });
    const s = qs.toString();
    if (s) url += `?${s}`;
  }

  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'include',
  });

  if (raw) return res;

  let json = null;
  try {
    json = await res.json();
  } catch {
    throw new ApiError(res.status, `服务响应异常 (${res.status})`, res.status);
  }
  if (json.code !== 0) throw new ApiError(json.code, json.message || '请求失败', res.status, json.errorCode || '');
  return json.data;
}

export const api = {
  get: (path, params) => request('GET', path, { params }),
  post: (path, body) => request('POST', path, { body }),
  put: (path, body) => request('PUT', path, { body }),
  del: (path) => request('DELETE', path),
  raw: (path, opts) => request('GET', path, { ...opts, raw: true }),
};

/* ------------------------- 认证 ------------------------- */
export const authApi = {
  login: (username, password) => api.post('/auth/login', { username, password }),
  logout: () => api.post('/auth/logout', {}),
  me: () => api.get('/auth/me'),
  changePassword: (oldPassword, newPassword) => api.post('/auth/password', { oldPassword, newPassword }),
};

/* ------------------------- 门户 ------------------------- */
/**
 * 门户接口一律走 /portal/* 前缀（匿名可读）。
 * ⚠️ 不要在门户页面调用 /products、/categories、/videos/:id 等后台接口：
 *    它们按 CR-002 权限矩阵需要登录，会让普通访客看到 401 / 空白筛选器 / 视频打不开。
 */
export const portalApi = {
  home: () => api.get('/portal/home'),
  products: () => api.get('/portal/products'),
  categories: (params) => api.get('/portal/categories', params),
  documents: (params) => api.get('/portal/documents', params),
  document: (id) => api.get(`/portal/documents/${id}`),
  documentVersion: (id, version) => api.get(`/portal/documents/${id}/versions/${version}`),
  videos: (params) => api.get('/portal/videos', params),
  video: (id) => api.get(`/portal/videos/${id}`),
  packages: (params) => api.get('/portal/packages', params),
  collections: (params) => api.get('/portal/collections', params),
  collection: (id) => api.get(`/portal/collections/${id}`),
};

/* ------------------------- 检索 ------------------------- */
export const searchApi = {
  search: (params) => api.get('/search', params),
  suggest: (q) => api.get('/search/suggest', { q }),
};

/* ------------------------- 管理 ------------------------- */
export const adminApi = {
  dashboard: () => api.get('/admin/dashboard'),
  logs: (params) => api.get('/admin/logs', params),
  users: () => api.get('/admin/users'),
  createUser: (body) => api.post('/admin/users', body),
  updateUser: (id, body) => api.put(`/admin/users/${id}`, body),
  deleteUser: (id) => api.del(`/admin/users/${id}`),
  settings: () => api.get('/admin/settings'),
  saveSettings: (body) => api.put('/admin/settings', body),
};

export const productApi = {
  list: () => api.get('/products'),
  create: (body) => api.post('/products', body),
  update: (id, body) => api.put(`/products/${id}`, body),
  remove: (id) => api.del(`/products/${id}`),
  latest: (id, params) => api.get(`/products/${id}/latest`, params),
  release: (id, params) => api.get(`/products/${id}/latest`, params),
  categories: (params) => api.get('/categories', params),
  createCategory: (body) => api.post('/categories', body),
  updateCategory: (id, body) => api.put(`/categories/${id}`, body),
  removeCategory: (id) => api.del(`/categories/${id}`),
};

export const documentApi = {
  list: (params) => api.get('/documents', params),
  detail: (id) => api.get(`/documents/${id}`),
  create: (body) => api.post('/documents', body),
  update: (id, body) => api.put(`/documents/${id}`, body),
  remove: (id) => api.del(`/documents/${id}`),
  versions: (id) => api.get(`/documents/${id}/versions`),
  versionDetail: (id, version) => api.get(`/documents/${id}/versions/${version}`),
  rollback: (id, version) => api.post(`/documents/${id}/rollback`, { version }),
  printUrl: (id) => `${BASE}/documents/${id}/print`,
  exportUrl: (id) => `${BASE}/documents/${id}/export`,
  importFile: async (file) => {
    const fd = new FormData();
    fd.append('file', file);
    const headers = {};
    if (getToken()) headers.Authorization = `Bearer ${getToken()}`;
    const res = await fetch(`${BASE}/documents/import`, { method: 'POST', headers, body: fd });
    const json = await res.json();
    if (json.code !== 0) throw new ApiError(json.code, json.message, res.status);
    return json.data;
  },
};

export const videoApi = {
  list: (params) => api.get('/videos', params),
  detail: (id) => api.get(`/videos/${id}`),
  create: (body) => api.post('/videos', body),
  update: (id, body) => api.put(`/videos/${id}`, body),
  remove: (id) => api.del(`/videos/${id}`),
  progress: (id) => api.get(`/videos/${id}/progress`),
  saveProgress: (id, position) => api.post(`/videos/${id}/progress`, { position }),
  uploadInit: (body) => api.post('/videos/upload/init', body),
  uploadChunk: async (uploadId, index, blob) => {
    const fd = new FormData();
    fd.append('chunk', blob, `chunk-${index}`);
    fd.append('uploadId', uploadId);
    fd.append('index', String(index));
    const headers = {};
    if (getToken()) headers.Authorization = `Bearer ${getToken()}`;
    const res = await fetch(`${BASE}/videos/upload/chunk`, { method: 'POST', headers, body: fd });
    const json = await res.json();
    if (json.code !== 0) throw new ApiError(json.code, json.message, res.status);
    return json.data;
  },
  uploadMerge: (body) => api.post('/videos/upload/merge', body),
  /** 上传封面：multipart，返回 { cover: '/api/v1/video-covers/xxx.png' } */
  uploadCover: async (id, file) => {
    const fd = new FormData();
    fd.append('file', file);
    const headers = {};
    if (getToken()) headers.Authorization = `Bearer ${getToken()}`;
    const res = await fetch(`${BASE}/videos/${id}/cover`, { method: 'POST', headers, body: fd });
    const json = await res.json();
    if (json.code !== 0) throw new ApiError(json.code, json.message, res.status);
    return json.data;
  },
  deleteCover: (id) => api.del(`/videos/${id}/cover`),
};

export const packageApi = {
  list: (params) => api.get('/packages', params),
  meta: () => api.get('/packages/meta'),
  // CR-009：上传表单预览「系统自动生成的下一个版本号」（只读，不占用）
  nextVersion: (params) => api.get('/packages/next-version', params),
  detail: (id) => api.get(`/packages/${id}`),
  create: (body) => api.post('/packages', body),
  update: (id, body) => api.put(`/packages/${id}`, body),
  remove: (id) => api.del(`/packages/${id}`),
  changeStatus: (id, status) => api.post(`/packages/${id}/status`, { status }),
  downloadTicket: (id, email, ttl) => api.post(`/packages/${id}/download-ticket`, { email, ttl }),
  downloadToken: (id, email) => api.post(`/packages/${id}/download-ticket`, { email }),
  createRelease: (body) => api.post('/releases', body),
  changeStatusConfirm: (id, status, confirm) => api.post(`/packages/${id}/status`, { status, confirm }),
  uploadInit: (body) => api.post('/packages/upload/init', body),
  uploadStatus: (uploadId) => api.get(`/packages/upload/${uploadId}/status`),
  uploadChunk: async (uploadId, index, blob) => {
    const fd = new FormData();
    fd.append('chunk', blob, `chunk-${index}`);
    fd.append('uploadId', uploadId);
    fd.append('index', String(index));
    const headers = {};
    if (getToken()) headers.Authorization = `Bearer ${getToken()}`;
    const res = await fetch(`${BASE}/packages/upload/chunk`, { method: 'POST', headers, body: fd });
    const json = await res.json();
    if (json.code !== 0) throw new ApiError(json.code, json.message, res.status);
    return json.data;
  },
  uploadMerge: (body) => api.post('/packages/upload/merge', body),
};

/* ---------------------- 浏览器端分片上传 ---------------------- */
/**
 * 计算文件 MD5（使用 spark-md5，分片读取避免大文件占内存）
 */
export async function calcFileMd5(file, chunkSize = 2 * 1024 * 1024, onProgress) {
  const { default: SparkMD5 } = await import('spark-md5');
  const buffer = await file.arrayBuffer();
  const spark = new SparkMD5.ArrayBuffer();
  spark.append(buffer);
  onProgress?.(100);
  return spark.end();
}

/**
 * 分片上传通用流程（支持断点续传：先查已收分片，只补传缺失的）
 */
export async function chunkedUpload({ file, initFn, chunkFn, mergeFn, chunkSize = 5 * 1024 * 1024, onProgress, onStatus }) {
  onStatus?.('计算文件校验码…');
  const md5 = await calcFileMd5(file, chunkSize, (p) => onStatus?.(`计算文件校验码 ${p}%`));

  onStatus?.('初始化上传会话…');
  const session = await initFn({ file_name: file.name, file_size: file.size, chunk_size: chunkSize, md5 });
  if (session.instant) {
    onProgress?.(100);
    return session.package;
  }

  const uploadId = session.uploadId;
  const total = session.totalChunks;
  const received = new Set(session.received || []);

  for (let i = 0; i < total; i++) {
    if (received.has(i)) {
      onProgress?.(Math.round((received.size / total) * 100));
      continue;
    }
    const start = i * chunkSize;
    const blob = file.slice(start, Math.min(start + chunkSize, file.size));
    await chunkFn(uploadId, i, blob);
    received.add(i);
    onProgress?.(Math.round((received.size / total) * 100));
  }

  onStatus?.('服务端合并分片…');
  const result = await mergeFn({ uploadId, ...(session.extra || {}) });
  onProgress?.(100);
  return result;
}

/* ------------------------- 教程合集 ------------------------- */
export const collectionApi = {
  list: (params) => api.get('/collections', params),
  detail: (id) => api.get(`/collections/${id}`),
  create: (body) => api.post('/collections', body),
  update: (id, body) => api.put(`/collections/${id}`, body),
  remove: (id) => api.del(`/collections/${id}`),
  addItems: (id, items) => api.post(`/collections/${id}/items`, { items }),
  reorder: (id, itemIds) => api.put(`/collections/${id}/items/order`, { item_ids: itemIds }),
  removeItem: (id, itemId) => api.del(`/collections/${id}/items/${itemId}`),
  resources: (params) => api.get('/collections-resources/list', params),
};

export { ApiError };
