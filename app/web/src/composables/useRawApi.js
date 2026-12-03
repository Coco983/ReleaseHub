/**
 * 原始请求封装：保留后端完整错误信封（errorCode / data），
 * 用于需要按业务错误码分支处理的场景（如状态机二次确认、自动升级 API）。
 * 不修改 @/api/index.js，仅在本模块内补齐读取完整响应的能力。
 */
import { getToken } from '@/api';

const BASE = import.meta.env.VITE_API_BASE || '/api/v1';

function buildUrl(path, params) {
  let url = `${BASE}${path}`;
  if (params) {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') qs.append(k, v);
    });
    const s = qs.toString();
    if (s) url += `?${s}`;
  }
  return url;
}

/**
 * @returns {Promise<{code:number, errorCode?:string, message:string, data:any}>}
 */
export async function rawRequest(method, path, { body, params } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(buildUrl(path, params), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'include',
    });
  } catch (e) {
    return { code: -1, message: e?.message || '网络请求失败', data: null };
  }

  try {
    const json = await res.json();
    return json || { code: res.status, message: '服务响应异常', data: null };
  } catch {
    return { code: res.status, message: `服务响应异常 (${res.status})`, data: null };
  }
}
