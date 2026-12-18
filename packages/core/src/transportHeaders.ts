/**
 * 请求选项（E-02，docs/SPEC.md §2.1「请求选项」）：transportOptions.headers 的校验、清洗与发送时刻的求值。
 * 请求头函数出问题不该让上报停摆：抛错或返回的不是对象，这一次只带 SDK 请求头，照常发出。
 */
import { logger } from '@simple-monitor/utils'
import type { TransportOptions } from '@simple-monitor/types'

/** RFC 7230 的 token：HTTP 请求头名的合法字符 */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
/** header injection：值里不能有 CR / LF / NUL */
const HEADER_VALUE_FORBIDDEN = /[\r\n\0]/

const MESSAGES = {
  contentType: 'transportOptions.headers 不能覆盖 Content-Type（SDK 按是否 gzip 决定），已忽略',
  badName: 'transportOptions.headers 里有请求头名不合法的条目，已丢弃',
  badValue: 'transportOptions.headers 里有值不是字符串 / 数字 / 布尔的条目，已丢弃',
  newline: 'transportOptions.headers 里有值含换行的条目，已丢弃',
  threw: 'transportOptions.headers 函数抛错，这一次发送只带 SDK 请求头',
  notObject: 'transportOptions.headers 函数返回的不是对象，这一次发送只带 SDK 请求头',
} as const

/** 发送时刻的告警只报一次：每个请求都报会把控制台刷满 */
const warned = new Set<string>()
function warnOnce(message: string, error?: unknown): void {
  logger.debug(message, error ?? '')
  if (warned.has(message)) return
  warned.add(message)
  logger.warn(message)
}

/**
 * 清洗一组请求头：合法的留下（值转字符串），其余丢弃并经 report 报出来。
 * 遍历本身也可能抛（入参是 Proxy 之类）：抛了按没有自定义请求头处理。
 */
function sanitizeHeaders(
  raw: Record<string, unknown>,
  report: (message: string) => void
): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    for (const [name, value] of Object.entries(raw)) {
      if (name.toLowerCase() === 'content-type') {
        report(MESSAGES.contentType)
      } else if (!HEADER_NAME.test(name)) {
        report(MESSAGES.badName)
      } else if (
        typeof value !== 'string' &&
        typeof value !== 'number' &&
        typeof value !== 'boolean'
      ) {
        report(MESSAGES.badValue)
      } else if (HEADER_VALUE_FORBIDDEN.test(String(value))) {
        report(MESSAGES.newline)
      } else {
        out[name] = String(value)
      }
    }
  } catch {
    /* 读不出条目：按空处理 */
  }
  return out
}

/**
 * 发送时刻解析自定义请求头。静态对象在绑定时已清洗，原样返回；
 * 函数形态每次调用一次，结果当场清洗。
 */
export function resolveTransportHeaders(
  options: TransportOptions | undefined
): Record<string, string> {
  const source = options?.headers
  if (!source) return {}
  if (typeof source !== 'function') return source
  let raw: unknown
  try {
    raw = source()
  } catch (error) {
    warnOnce(MESSAGES.threw, error)
    return {}
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    warnOnce(MESSAGES.notObject)
    return {}
  }
  return sanitizeHeaders(raw as Record<string, unknown>, warnOnce)
}

/** 是否配了自定义请求头（函数也算，哪怕求值结果是空的）：配了之后离场发送不能走 beacon */
export function hasCustomHeaders(options: TransportOptions | undefined): boolean {
  const source = options?.headers
  return typeof source === 'function' || Object.keys(source ?? {}).length > 0
}

/**
 * 绑定校验（Options.bindOptions）：transportOptions 不是对象、headers 既不是对象也不是函数——整项忽略并告警。
 * 静态请求头在这里清洗一次；清洗后为空的（没配，或条目全不合法）按没配处理。withCredentials 只认 true。
 */
export function validateTransportOptions(raw: unknown): TransportOptions | undefined {
  if (raw === undefined) return undefined
  if (!raw || typeof raw !== 'object') {
    logger.warn('transportOptions 需要对象，已忽略')
    return undefined
  }
  const source = raw as TransportOptions
  const out: TransportOptions = {}
  const headers = source.headers
  if (typeof headers === 'function') {
    out.headers = headers
  } else if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
    const clean = sanitizeHeaders(headers as Record<string, unknown>, (message) =>
      logger.warn(message)
    )
    if (Object.keys(clean).length > 0) out.headers = clean
  } else if (headers !== undefined) {
    logger.warn('transportOptions.headers 需要对象或函数，已忽略')
  }
  if (source.withCredentials === true) out.withCredentials = true
  return out
}
