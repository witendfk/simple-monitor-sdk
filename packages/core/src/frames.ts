/**
 * 堆栈帧的业务代码标记与改写（E-04，docs/SPEC.md §3.2「stackFrames[].inApp」）
 *
 * 上报前给每个帧判定 inApp；SDK 去重键与服务端分组指纹都按「第一个业务帧」定位（§3.4）——
 * 库里抛出的错误归到调用它的业务代码上，而不是按库里创建错误的位置。
 * 顺序：先按 rewriteFrames 改写地址，再看 inAppExclude、inAppInclude，都没命中用缺省表。
 * 已经带布尔 inApp 的帧不再判定：同一条数据重复经过这里时改写不会叠加。
 */
import { logger } from '@simple-monitor/utils'
import { DEFAULT_IGNORE_URLS } from './defaultIgnores'
import { matchesPattern } from './matchPattern'

export type FramePattern = string | RegExp

export interface RewriteRule {
  match: FramePattern
  replace: string
}

export interface FrameRules {
  include: FramePattern[]
  exclude: FramePattern[]
  rewrite: RewriteRule[]
}

/**
 * 缺省不算业务代码的地址：第三方依赖、SDK 自身的包名、浏览器扩展（与默认噪声忽略表同一组）。
 * SDK 自身按包名认而不按「simple-monitor」认：仓库目录名里带这几个字的业务代码不该被误判。
 */
const NOT_IN_APP_BY_DEFAULT: FramePattern[] = [
  'node_modules/',
  '@simple-monitor/',
  ...DEFAULT_IGNORE_URLS,
]

/** 三组规则都没有时共享的一份空规则：只有缺省表生效 */
const NO_FRAME_RULES: FrameRules = { include: [], exclude: [], rewrite: [] }

/** 空字符串的规则不匹配任何地址：否则一条空规则就把所有帧都划进（或划出）业务代码 */
function matches(url: string, pattern: FramePattern): boolean {
  return pattern !== '' && matchesPattern(url, pattern)
}

function bindRewrite(value: unknown): RewriteRule[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    logger.warn('options.rewriteFrames 必须是数组，已忽略')
    return []
  }
  const rules: RewriteRule[] = []
  for (const entry of value) {
    const { match, replace } = (entry ?? {}) as { match?: unknown; replace?: unknown }
    const matchOk = (typeof match === 'string' && match !== '') || match instanceof RegExp
    if (!matchOk) {
      logger.warn('options.rewriteFrames 里有规则的 match 不是非空字符串或正则，该条已丢弃')
    } else if (typeof replace !== 'string') {
      logger.warn('options.rewriteFrames 里有规则的 replace 不是字符串，该条已丢弃')
    } else {
      rules.push({ match: match as FramePattern, replace })
    }
  }
  return rules
}

/**
 * 把绑定校验过的 include / exclude（Options.bindPatternArray）与 rewriteFrames（在这里校验）
 * 收拢成一份规则；三组都为空时返回共享的空规则
 */
export function compileFrameRules(
  include: FramePattern[] = [],
  exclude: FramePattern[] = [],
  rewriteFrames?: unknown
): FrameRules {
  const rewrite = bindRewrite(rewriteFrames)
  return include.length === 0 && exclude.length === 0 && rewrite.length === 0
    ? NO_FRAME_RULES
    : { include, exclude, rewrite }
}

function rewriteUrl(url: string, rules: RewriteRule[]): string {
  for (const rule of rules) {
    if (!matches(url, rule.match)) continue
    try {
      return url.replace(rule.match, rule.replace)
    } catch {
      return url
    }
  }
  return url
}

function isInApp(url: string, rules: FrameRules): boolean {
  if (url === '') return false
  if (rules.exclude.some((pattern) => matches(url, pattern))) return false
  if (rules.include.some((pattern) => matches(url, pattern))) return true
  return !NOT_IN_APP_BY_DEFAULT.some((pattern) => matches(url, pattern))
}

/**
 * 定位帧：第一个业务帧（inApp: true）；没有 true 的帧时取第一个没带标记的帧（旧版 SDK 的信封）；
 * 也没有时取首帧（整条堆栈都不是业务代码）。服务端指纹用同一口径（apps/server 的 locateFrame）。
 */
export function locateFrame(stack: unknown): Record<string, unknown> | undefined {
  if (!Array.isArray(stack) || stack.length === 0) return undefined
  const inAppOf = (frame: unknown): unknown => (frame as { inApp?: unknown } | null)?.inApp
  return (
    (stack.find((frame) => inAppOf(frame) === true) as Record<string, unknown> | undefined) ??
    (stack.find((frame) => inAppOf(frame) === undefined) as Record<string, unknown> | undefined) ??
    (stack[0] as Record<string, unknown>)
  )
}

/**
 * 给一段堆栈标 inApp 并改写地址，返回新数组，不动传进来的帧对象。
 * 每一帧都已经判定过时返回原数组（不分配）；没有可判定的帧时返回 undefined。
 */
export function classifyFrames(stack: unknown, rules: FrameRules): unknown[] | undefined {
  if (!Array.isArray(stack) || stack.length === 0) return undefined
  let changed = false
  const out = stack.map((entry: unknown) => {
    const frame = (entry ?? {}) as Record<string, unknown>
    if (typeof frame.inApp === 'boolean') return entry
    changed = true
    const source = typeof frame.url === 'string' ? frame.url : ''
    const url = rewriteUrl(source, rules.rewrite)
    // 没有 URL 的帧不算业务代码，地址原样保留（可能是 null / undefined / 空串，出口各自处理）
    return { ...frame, url: source === '' ? frame.url : url, inApp: isInApp(url, rules) }
  })
  return changed ? out : stack
}

/** 给一条错误数据的外层堆栈与错误链每一层的堆栈标 inApp（就地换掉 stack 数组，帧对象不动） */
export function applyFrameRules(
  data: { stack?: unknown; causes?: unknown },
  rules: FrameRules
): void {
  const stack = classifyFrames(data.stack, rules)
  if (stack) data.stack = stack
  if (!Array.isArray(data.causes)) return
  for (const cause of data.causes as Array<unknown>) {
    if (!cause || typeof cause !== 'object') continue
    const record = cause as { stack?: unknown }
    const causeStack = classifyFrames(record.stack, rules)
    if (causeStack) record.stack = causeStack
  }
}
