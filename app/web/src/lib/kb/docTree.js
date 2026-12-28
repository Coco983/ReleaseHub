/**
 * 知识库目录树：数据来源与结构
 * ---------------------------------------------------------------
 * 为什么在前端拼树、不新增后端接口：
 *   · 门户已有 /portal/documents（列表，按可见性过滤后下发），树只是把同一批数据
 *     按「产品 → 分类 → 文档」重新分组，不需要第二套口径；
 *   · 新增接口要重启本地服务，而本地服务是单端口常驻的，重启会打断正在查阅的人。
 *   · 代价是文档量极大时要翻页拉取，所以这里做了分页兜底 + 60s 缓存。
 *
 * ⚠️ 树里只能出现「已发布且当前访客可见」的文档 —— 由后端 visibilityFilter 保证，
 *    前端不做二次过滤，也不能拿后台接口来补全（会 401）。
 */
import { portalApi } from '@/api';

const PAGE_SIZE = 100;
const MAX_PAGES = 8; // 800 篇以内一次会话可全量建树，超出部分靠列表页检索
const TTL = 60 * 1000;

let cache = { at: 0, tree: null, promise: null };

function toDoc(d) {
  return {
    id: Number(d.id),
    title: d.title || '未命名文档',
    updated_at: d.updated_at || '',
    summary: d.summary || '',
  };
}

/** 扁平列表 → 产品/分类两层树（保持后端排序：sort_order, updated_at DESC） */
export function buildTree(list = []) {
  const products = new Map();

  for (const raw of list) {
    const pid = raw.product_id == null ? 0 : Number(raw.product_id);
    if (!products.has(pid)) {
      products.set(pid, {
        key: `p:${pid}`,
        id: pid,
        name: raw.product_name || '未分组文档',
        icon: raw.product_icon || '📁',
        count: 0,
        docs: [], // 未归类的文档
        categories: new Map(),
      });
    }
    const product = products.get(pid);
    product.count += 1;

    const catName = (raw.category_name || '').trim();
    if (!catName) {
      product.docs.push(toDoc(raw));
      continue;
    }
    const cKey = `c:${pid}:${catName}`;
    if (!product.categories.has(cKey)) {
      product.categories.set(cKey, { key: cKey, name: catName, count: 0, docs: [] });
    }
    const cat = product.categories.get(cKey);
    cat.count += 1;
    cat.docs.push(toDoc(raw));
  }

  return [...products.values()].map((p) => ({
    ...p,
    categories: [...p.categories.values()],
  }));
}

async function fetchAll() {
  const first = await portalApi.documents({ page: 1, pageSize: PAGE_SIZE });
  let list = Array.isArray(first?.list) ? first.list : [];
  const total = Number(first?.total) || list.length;
  const pages = Math.min(Math.ceil(total / PAGE_SIZE), MAX_PAGES);

  if (pages > 1) {
    const rest = await Promise.all(
      Array.from({ length: pages - 1 }, (_, i) =>
        portalApi
          .documents({ page: i + 2, pageSize: PAGE_SIZE })
          .then((r) => (Array.isArray(r?.list) ? r.list : []))
          .catch(() => [])
      )
    );
    rest.forEach((part) => {
      list = list.concat(part);
    });
  }
  return buildTree(list);
}

/** 读取目录树（60 秒缓存；并发请求复用同一个 promise，避免首屏打三遍接口） */
export async function loadDocTree({ force = false } = {}) {
  if (!force) {
    if (cache.tree && Date.now() - cache.at < TTL) return cache.tree;
    if (cache.promise) return cache.promise;
  }
  cache.promise = fetchAll()
    .then((tree) => {
      cache = { at: Date.now(), tree, promise: null };
      return tree;
    })
    .catch((err) => {
      cache.promise = null;
      throw err;
    });
  return cache.promise;
}

/** 按树的显示顺序拍平，用于「上一篇 / 下一篇」 */
export function flattenTree(tree = []) {
  const out = [];
  for (const p of tree) {
    for (const c of p.categories || []) out.push(...c.docs);
    out.push(...(p.docs || []));
  }
  return out;
}

/** 树里查标题：正文接口整个失败时，错误提示仍要能写出文档名称 */
export function findDoc(tree = [], id) {
  const target = Number(id);
  return flattenTree(tree).find((d) => d.id === target) || null;
}

export function countDocs(tree = []) {
  return tree.reduce((n, p) => n + (Number(p.count) || 0), 0);
}

export function invalidateDocTree() {
  cache = { at: 0, tree: null, promise: null };
}
