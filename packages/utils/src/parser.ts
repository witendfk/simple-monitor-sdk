import { ErrorTypes } from '@simple-monitor/types'
import { getLocationHref } from './helpers'
import { getTimestamp } from './time'
import { interceptStr } from './string'
import { mask } from './mask'
import { ReportDataType, Severity, type ErrorCauseData } from '@simple-monitor/types'

/**
 * 返回包含 id、class、innerText 的标签字符串（面包屑点击采集用）。
 * innerText 经过脱敏（手机号/身份证/卡号/凭证）+ 截断（50 字符）——
 * 点击的元素文本常含用户敏感数据，原文上报是隐私事故（旧实现原样输出却注释"脱敏"，已修复）。
 * @param target html节点
 */
export function htmlElementAsString(target: HTMLElement): string | null {
  const tagName = target.tagName.toLowerCase()
  if (tagName === 'body') {
    return null
  }
  let classNames = target.classList.value
  classNames = classNames !== '' ? ` class="${classNames}"` : ''
  const id = target.id ? ` id="${target.id}"` : ''
  const innerText = target.innerText
  return `<${tagName}${id}${classNames !== '' ? classNames : ''}>${interceptStr(mask(innerText || ''), 50)}</${tagName}>`
}

/**
 * 将地址字符串转换成对象
 * @returns 返回一个对象
 */
export function parseUrlToObj(url: string): {
  host?: string
  path?: string
  protocol?: string
  relative?: string
} {
  if (!url) {
    return {}
  }

  const match = url.match(/^(([^:/?#]+):)?(\/\/([^/?#]*))?([^?#]*)(\?([^#]*))?(#(.*))?$/)

  if (!match) {
    return {}
  }

  const query = match[6] || ''
  const fragment = match[8] || ''
  return {
    host: match[4] || undefined,
    path: match[5] || undefined,
    protocol: match[2] || undefined,
    relative: (match[5] || '') + query + fragment,
  }
}

/** 堆栈帧的解析结果（ReportDataType.stack 的一项） */
interface ParsedFrame {
  url: string | null
  func: string
  args: string[]
  line: number | null
  column: number | null
}

/** `<anonymous>`、`[native code]`、`[eval code]` 这类不是地址：记 null，别把字面量当 url 报上去 */
function realUrl(url: string | null): string | null {
  if (!url) return null
  return /^(\[.*\]|<.*>)$/.test(url) ? null : url
}

/**
 * 把堆栈文本逐行解析成帧。认 V8（Chrome / Edge / Node）、WinJS、JSC（Safari）、Gecko（Firefox）
 * 四种形态；一行都认不出时返回 undefined（minify / 格式异常），由调用方降级。
 *
 * @param topFrameColumn 顶层帧在文本里没有列号时用来补的列号——Firefox 的 `error.columnNumber`
 *   （0 基，其余引擎都是 1 基，所以加 1）。eval 帧不补：它的位置是 eval 调用点，与这个列号无关。
 */
function parseStackLines(stack: string, topFrameColumn?: number): ParsedFrame[] | undefined {
  const chrome =
      /^\s*at (.*?) ?\(((?:file|https?|blob|chrome-extension|native|eval|webpack|<anonymous>|[a-z]:|\/).*?)(?::(\d+))?(?::(\d+))?\)?\s*$/i,
    gecko =
      /^\s*(.*?)(?:\((.*?)\))?(?:^|@)((?:file|https?|blob|chrome|webpack|resource|\[native).*?|[^@]*bundle)(?::(\d+))?(?::(\d+))?\s*$/i,
    // V8：没有函数名的帧没有括号，`at` 后面直接是位置——顶层脚本、匿名回调都是这个形态。
    // 位置不限定协议：绝对路径（Node / 小程序）、webpack-internal、扩展地址都会出现在这里
    chromeBare = /^\s*at (\S.*?):(\d+)(?::(\d+))?\s*$/,
    winjs =
      /^\s*at (?:((?:\[object object\])?.+) )?\(?((?:file|ms-appx|https?|webpack|blob):.*?):(\d+)(?::(\d+))?\)?\s*$/i,
    // Used to additionally parse URL/line/column from eval frames
    geckoEval = /(\S+) line (\d+)(?: > eval line \d+)* > eval/i,
    chromeEval = /\((\S*)(?::(\d+))(?::(\d+))\)/,
    lines = stack.split('\n'),
    frames: ParsedFrame[] = []

  let submatch: RegExpExecArray | null
  let parts: RegExpExecArray | null

  for (let i = 0; i < lines.length; ++i) {
    let element: ParsedFrame | undefined
    if ((parts = chrome.exec(lines[i]))) {
      const location = parts[2]
      const isNative = location && location.indexOf('native') === 0 // start of line
      const isEval = location && location.indexOf('eval') === 0 // start of line
      if (isEval && (submatch = chromeEval.exec(location))) {
        // throw out eval line/column and use top-most line/column number
        parts[2] = submatch[1] // url
        parts[3] = submatch[2] // line
        parts[4] = submatch[3] // column
      }
      element = {
        url: realUrl(!isNative ? parts[2] : null),
        func: parts[1] || ErrorTypes.UNKNOWN_FUNCTION,
        args: isNative ? [String(location)] : [],
        line: parts[3] ? +parts[3] : null,
        column: parts[4] ? +parts[4] : null,
      }
    } else if ((parts = chromeBare.exec(lines[i]))) {
      element = {
        url: realUrl(parts[1]),
        func: ErrorTypes.UNKNOWN_FUNCTION,
        args: [],
        line: +parts[2],
        column: parts[3] ? +parts[3] : null,
      }
    } else if ((parts = winjs.exec(lines[i]))) {
      element = {
        url: realUrl(parts[2]),
        func: parts[1] || ErrorTypes.UNKNOWN_FUNCTION,
        args: [],
        line: +parts[3],
        column: parts[4] ? +parts[4] : null,
      }
    } else if ((parts = gecko.exec(lines[i]))) {
      const isEval = !!parts[3] && parts[3].indexOf(' > eval') > -1
      if (isEval && (submatch = geckoEval.exec(parts[3]))) {
        parts[3] = submatch[1]
        parts[4] = submatch[2]
      }
      element = {
        url: realUrl(parts[3]),
        func: parts[1] || ErrorTypes.UNKNOWN_FUNCTION,
        args: parts[2] ? parts[2].split(',') : [],
        line: parts[4] ? +parts[4] : null,
        // eval 帧的位置是 eval 调用点，文本里没有它的列号
        column: !isEval && parts[5] ? +parts[5] : null,
      }
      // 顶层帧在文本里没有列号（eval 帧除外）：用 error.columnNumber 补。
      // 必须在帧解析出来之后写。原来是往 frames[0] 上写，而那一刻数组还是空的，直接抛 TypeError，
      // 整条错误上报丢失（C-27）——现代 Firefox 的堆栈自带列号，走不到这里，一直没暴露。
      if (
        !isEval &&
        frames.length === 0 &&
        element.column === null &&
        typeof topFrameColumn === 'number'
      ) {
        element.column = topFrameColumn + 1
      }
    }
    if (!element) continue

    if (!element.func && element.line) {
      element.func = ErrorTypes.UNKNOWN_FUNCTION
    }

    frames.push(element)
  }

  return frames.length > 0 ? frames : undefined
}

/** cause 链的缺省层数上限（与协议 LIMITS.maxErrorCauses 同值；utils 不依赖 protocol，core 在出口按 LIMITS 再截一次） */
const DEFAULT_MAX_CAUSES = 5

/**
 * 沿 `cause` 链由外到内取出各层错误（D-01，docs/SPEC.md §3.2）。
 *  - 最多 limit 层；
 *  - 链上有环（`a.cause = a`、互相成环）时停在环之前；
 *  - 读取某一层抛错时取到上一层为止——cause 是宿主对象，读它就是在跑宿主的 getter；
 *  - cause 是 null / undefined 视为链结束。一层都没取到时返回 undefined，调用方不带这个字段。
 */
export function extractErrorCauses(
  error: unknown,
  limit: number = DEFAULT_MAX_CAUSES
): ErrorCauseData[] | undefined {
  const causes: ErrorCauseData[] = []
  const seen = new Set<unknown>()
  if (error !== null && typeof error === 'object') seen.add(error)
  let current = error
  while (causes.length < limit) {
    let cause: unknown
    try {
      cause =
        current !== null && typeof current === 'object'
          ? (current as { cause?: unknown }).cause
          : undefined
    } catch {
      break
    }
    if (cause === null || cause === undefined) break
    if (typeof cause === 'object' && seen.has(cause)) break
    try {
      causes.push(describeCause(cause))
    } catch {
      break
    }
    if (typeof cause === 'object') seen.add(cause)
    current = cause
  }
  return causes.length > 0 ? causes : undefined
}

/** 一层 cause 的形态：带字符串 message 的对象按错误处理（带 name 与堆栈帧），其余只留字符串化的 message */
function describeCause(cause: unknown): ErrorCauseData {
  if (
    cause !== null &&
    typeof cause === 'object' &&
    typeof (cause as { message?: unknown }).message === 'string'
  ) {
    const err = cause as { message: string; name?: unknown; stack?: unknown }
    const frames =
      typeof err.stack === 'string' && err.stack ? parseStackLines(err.stack) : undefined
    return {
      message: err.message,
      ...(typeof err.name === 'string' && err.name ? { name: err.name } : {}),
      ...(frames ? { stack: frames } : {}),
    }
  }
  return { message: stringifyCause(cause) }
}

/** cause 不是错误对象时的 message：字符串原样，其余 JSON 化（循环引用等序列化失败退回 String） */
function stringifyCause(cause: unknown): string {
  if (typeof cause === 'string') return cause
  if (cause === null || typeof cause !== 'object') return String(cause)
  try {
    return JSON.stringify(cause) ?? String(cause)
  } catch {
    return String(cause)
  }
}

/**
 * 解析error的stack，并返回args、column、line、func、url；带 cause 的错误同时取出 cause 链（D-01）。
 * 所有捕获路径（全局处理器、框架适配器、手动上报）都经过这里，cause 链只有这一处口径。
 * @param ex
 * @param level
 */
export function extractErrorStack(ex: any, level: Severity): ReportDataType | null {
  // cause 是宿主对象上的属性，读它就是在跑宿主的 getter：抛错不能让整条错误丢了
  let causes: ErrorCauseData[] | undefined
  try {
    causes = extractErrorCauses(ex)
  } catch {
    causes = undefined
  }
  const normal = {
    time: getTimestamp(),
    url: getLocationHref(),
    name: ex.name,
    level,
    message: ex.message,
    ...(causes ? { causes } : {}),
  }
  if (typeof ex.stack === 'undefined' || !ex.stack) {
    return normal
  }

  const stack = parseStackLines(
    ex.stack,
    typeof ex.columnNumber === 'number' ? ex.columnNumber : undefined
  )
  if (!stack) {
    // 堆栈逐行都匹配不上（minify/格式异常）：降级上报 normal（仅 message/url），
    // 不丢弃——与「完全没有 stack 字段」的分支保持一致，避免丢失 message 线索。
    // 上游 handleError 仍会因 parsed 存在而走 send；若需更严格过滤可改回 null。
    return normal
  }
  return {
    ...normal,
    stack,
  }
}
