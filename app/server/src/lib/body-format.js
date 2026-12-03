/**
 * 正文形态判定：content_md 是「HTML 冒充 Markdown」还是真 Markdown
 * ---------------------------------------------------------------
 * Word 导入早期把 mammoth 产出的 HTML 直接写进 content_md。门户渲染时
 * marked 会把 HTML 当原始块输出，看起来正常；但后台是 Markdown 编辑器，
 * 打开后 textarea 里是满屏标签源码（用户反馈的「乱码」）。
 *
 * 该判定用于：
 *   - 迁移脚本识别需要修复的存量文档
 *   - 回滚到旧版本时的兜底转换
 */

/**
 * 判断正文是否是「HTML 冒充 Markdown」
 * 判据：trim 后以 '<' 开头，且含常见块级标签。
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeHtmlBody(text) {
  const t = String(text || '').trim();
  if (!t.startsWith('<')) return false;
  return /<(p|div|img|h[1-6]|table|ul|ol|span|strong|em|br|figure|font)\b/i.test(t);
}
