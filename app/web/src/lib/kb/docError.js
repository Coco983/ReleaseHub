/**
 * 文档加载异常 → 用户可读文案
 * ---------------------------------------------------------------
 * 本地知识库最常见的两类故障，用户看到的必须是两种不同的话：
 *   · 内容获取失败 = 请求没走通（服务没起来 / 接口 5xx / 网络中断 / 文件找不到）
 *     → 用户能做的是重试、确认服务在跑；
 *   · 文档解析失败 = 请求通了但正文取不出来（导入的文件损坏 / 扫描件没文本 / 正文为空）
 *     → 重试大概率无效，用户能做的是找发布方重新上传。
 *
 * 约束：
 *   1. 默认文案里不出现 HTTP 状态码、errorCode、异常类名 —— 这些进「技术详情」折叠区；
 *   2. 不带堆栈：前端本来也拿不到后端堆栈，这里只保留可复现的最小排查信息。
 */

export const KB_ERROR_KINDS = {
  fetch: 'fetch',
  parse: 'parse',
  notfound: 'notfound',
  forbidden: 'forbidden',
};

const COPY = {
  fetch: {
    title: '内容获取失败',
    desc: '没能取到这份文档的内容。通常是本地知识库服务没有正常响应，或文档所在的存储位置已变更。',
    hints: [
      '确认本地服务仍在运行（默认地址 127.0.0.1:5178），然后点击重试。',
      '如果刚重启过服务，等待几秒后再试一次。',
      '持续失败请联系发布方，并附上下方「排查信息」里的错误码。',
    ],
  },
  parse: {
    title: '文档解析失败',
    desc: '文档已经找到，但没能提取出可阅读的正文。常见原因是导入的文件已损坏、格式无法识别，或正文在转换过程中丢失。',
    hints: [
      '重试通常无效，建议联系发布方重新上传这份文档。',
      '如果这是 Word / PDF 导入的文档，请确认原文件可以正常打开。',
      '扫描件 PDF 需要先做文字识别，否则提取不到正文。',
    ],
  },
  notfound: {
    title: '文档不存在或已下架',
    desc: '这份文档可能已被移动、删除，或改为仅内部可见。可以回到知识库目录重新查找。',
    hints: ['确认链接是否完整（文档 ID 是否被截断）。', '在左侧目录或顶部搜索中按标题重新查找。'],
  },
  forbidden: {
    title: '当前账号无权访问',
    desc: '这份文档设置了访问范围，当前身份不在可查看名单内。',
    hints: ['可以先用目录里的其他文档继续查阅。', '需要开通权限时，联系发布方把你的账号加入可见名单。'],
  },
};

/**
 * @param {any} err 接口抛出的错误（ApiError / TypeError / 自定义对象）
 * @param {{ context?: 'doc'|'tree'|'version', emptyContent?: boolean }} opts
 * @returns {{kind:string,title:string,desc:string,hints:string[],technical:string,code:string,status:number,retryable:boolean}}
 */
export function classifyDocError(err, opts = {}) {
  const { context = 'doc', emptyContent = false } = opts;

  const status = Number(err?.status) || 0;
  const errorCode = String(err?.errorCode || '');
  const code = String(err?.code || '');
  const message = String(err?.message || '');

  let kind = KB_ERROR_KINDS.fetch;

  if (emptyContent) {
    kind = KB_ERROR_KINDS.parse;
  } else if (errorCode === 'LOGIN_REQUIRED' || errorCode === 'FORBIDDEN') {
    kind = KB_ERROR_KINDS.forbidden;
  } else if (status === 404 || code === '40420' || code === '40421' || errorCode === 'NOT_FOUND') {
    kind = KB_ERROR_KINDS.notfound;
  } else if (status === 422 || code === '42220' || code === '42221') {
    kind = KB_ERROR_KINDS.parse;
  } else if (status === 401 || status === 403) {
    kind = KB_ERROR_KINDS.forbidden;
  } else if (/解析|parse|decode|encoding|malformed|corrupt|unsupported/i.test(message)) {
    kind = KB_ERROR_KINDS.parse;
  }

  const base = COPY[kind] || COPY.fetch;
  const hints = base.hints.filter((h) => !h.startsWith('icon:'));

  return {
    kind,
    title: base.title,
    desc: base.desc,
    hints,
    code: errorCode || code || (status ? `HTTP_${status}` : 'NETWORK_ERROR'),
    status,
    retryable: kind !== KB_ERROR_KINDS.notfound && kind !== KB_ERROR_KINDS.forbidden,
    technical: buildTechnical({ kind, ctx: context, errorCode, code, status, message }),
  };
}

/** 面向排查的最小信息集：错误类型 / 错误码 / 请求地址 / 时间 / 原始描述 */
export function buildTechnical({ kind, ctx, errorCode, code, status, message }) {
  const lines = [
    `错误类型：${kind === KB_ERROR_KINDS.parse ? '文档解析失败' : kind === KB_ERROR_KINDS.fetch ? '内容获取失败' : kind === KB_ERROR_KINDS.notfound ? '资源不存在' : '权限受限'}`,
    `错误码：${errorCode || code || '—'}${status ? `（HTTP ${status}）` : ''}`,
    `请求地址：${currentApiUrl(ctx)}`,
    `页面地址：${typeof location !== 'undefined' ? location.href : '—'}`,
    `发生时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    `原始描述：${message || '无'}`,
  ];
  return lines.join('\n');
}

/** 用页面 URL 反推当前请求的那个接口地址，比展示 XHR 对象更可读 */
function currentApiUrl(ctx) {
  if (typeof location === 'undefined') return '—';
  const path = location.pathname.replace(/\/$/, '');
  if (ctx === 'tree') return `${location.origin}/api/v1/portal/documents`;
  const m = path.match(/\/portal\/docs\/(\d+)/);
  if (m) return `${location.origin}/api/v1/portal/documents/${m[1]}`;
  return `${location.origin}/api/v1/portal${path.replace(/^\/portal/, '')}`;
}

/** 正文为空时的「伪错误」：接口成功了，但内容不可读 */
export function emptyContentError() {
  return classifyDocError(
    { message: '正文内容为空或未能从源文件中提取', code: 'EMPTY_CONTENT' },
    { emptyContent: true }
  );
}
