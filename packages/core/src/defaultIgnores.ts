/**
 * 默认噪声忽略表（D-08，docs/SPEC.md §2.3）
 *
 * 不配置 ignoreErrors 也生效。收的只有两类公认没有诊断价值的噪声：
 *  - ResizeObserver loop 两类消息：布局抖动的良性告警，浏览器自己会在下一帧重试；
 *  - 顶层帧来自浏览器扩展的错误：扩展注入的脚本在页面里抛错，不是页面的代码。
 * `Script error.` 不收——那是真实的跨域脚本错误，只是信息少；修法在页面（给 script 加 crossorigin），
 * 报上去接入方才知道要修。
 *
 * 只作用于自动采集（手动上报是业务自己的决定，照旧不受过滤）。被拦下的计入丢弃账本（error × filter），
 * 接收端看得到少了多少。`disableDefaultIgnores: true` 关闭整张表。
 */

/** 按 message 匹配：整条消息，兼容部分浏览器加的 Uncaught 前缀与结尾句号 */
export const DEFAULT_IGNORE_ERRORS: RegExp[] = [
  /^(?:Uncaught )?ResizeObserver loop (?:limit exceeded|completed with undelivered notifications)\.?$/i,
]

/** 按顶层帧 URL 匹配：浏览器扩展的协议（chrome-extension / moz-extension / safari-web-extension …）与 WebKit 的掩码地址 */
export const DEFAULT_IGNORE_URLS: RegExp[] = [
  /^[a-z0-9-]*-extension:\/\//i,
  /^webkit-masked-url:\/\//i,
]

/** 是否命中默认噪声忽略表。topFrameUrl 是出错位置那一帧（堆栈第一帧）的地址 */
export function isDefaultIgnored(message: string, topFrameUrl?: string | null): boolean {
  if (DEFAULT_IGNORE_ERRORS.some((pattern) => pattern.test(message))) return true
  return !!topFrameUrl && DEFAULT_IGNORE_URLS.some((pattern) => pattern.test(topFrameUrl))
}
