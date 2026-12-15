/**
 * 隐私脱敏（M1 收尾批次，总纲 §3.4 / §4.1）
 *
 * 设计立场：**脱敏是隐私底线，默认全开且全局统一**——不随 client 实例配置变化，
 * 避免某个实例漏配导致泄露。业务确需原始数据（极少见）才显式关闭。
 * 策略取向：宁可遮错，不可泄露（粗匹配可接受）。
 *
 * 接入点（三入口）：
 *  1. DOM 序列化 innerText（utils/htmlElementAsString）
 *  2. console args（core/handleConsole）
 *  3. HTTP 请求/响应体（browser/replace）
 * 出口兜底：信封组装时嵌套结构整体过 maskDeep（core/envelope、core/behaviorEnvelope），
 * 覆盖上述入口未触达的旁路（行为 props / PV / 成功 API URL / perf detail）。
 */

import { interceptStr } from './string'

/** 开关默认开启；client.init 时按 enablePrivacyMask 显式同步 */
let enabled = true

export function setPrivacyMaskEnabled(value: boolean): void {
  enabled = value
}

export function isPrivacyMaskEnabled(): boolean {
  return enabled
}

/**
 * 凭证键的结尾片段（大小写不敏感）。键名**以此结尾**即视为凭证键：
 * password / user_password / userPassword / csrf-token / x-api-key 都命中；
 * author、passengerCount、sessionStorage、tokenizer 这类只含相近片段的不命中。
 * 单独的 pass 不进表（pass=true 这类普通标记太常见），由 maskDeep 的歧义键规则单独处理。
 * 文本扫描时同一起始位置按「长片段优先」排列，否则 session_id 会被 session 抢先匹配后落空。
 */
const CREDENTIAL_KEY_SOURCES = [
  'authorization',
  'session[-_]?id',
  'passphrase',
  'credential',
  'password',
  'passcode',
  'api[-_]?key',
  'secret[-_]?key',
  'private[-_]?key',
  'passwd',
  'session',
  'secret',
  'cookie',
  'token',
  'auth',
  'pwd',
  'jwt',
]

const CREDENTIAL_KEY_PATTERN = new RegExp(CREDENTIAL_KEY_SOURCES.join('|'), 'gi')

/** 键名以凭证片段结尾（maskDeep 用；与文本规则同一张表，两端口径一致） */
const SENSITIVE_KEY_SUFFIX = new RegExp(`(?:${CREDENTIAL_KEY_SOURCES.join('|')})$`, 'i')

/** 键值分隔：可选的键收尾引号 + 空白 + = 或 : + 空白——JSON 的 "password":"x" 与表单的 password=x 同吃 */
const KEY_SEPARATOR = /["']?\s*[=:]\s*/y

/** 带引号的值（双引号或单引号，允许转义引号）：整段到闭合引号，空格与逗号都是值的一部分 */
const QUOTED_VALUE = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/y

/**
 * 未加引号的值：到空白 / & / ; / 引号 / 括号类为止。
 * @ : = % ! , 等凭证常见字符不截断值（曾把 hello@secret 咬成 hello）；
 * 前置的 Bearer / Basic 等方案名连同令牌一起视为值。
 */
const UNQUOTED_VALUE = /(?:(?:Bearer|Basic|Token|Digest)\s+)?[^\s&;<>"'`\\()[\]{}|]+/y

/** Cookie 头的值以 ; 分隔多条，逐条遮蔽会漏后半段——整行到换行为止 */
const REST_OF_LINE = /[^\r\n]*/y

/** 无键名的令牌片段：方案名 + 令牌、JWT 三段式 */
const TOKEN_PATTERN =
  /(?:Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*|eyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)*/g

const CREDENTIAL_PLACEHOLDER = '[credential]'

/**
 * 长数字串整体捕获（>=10 位）再分类——避免多个定长正则交叠执行
 * 把 18 位身份证咬出「110101[phone]8」这类残片（顺序敏感正则的经典错误）。
 * 分类语义 best-effort：手机号精确，其余一律按身份证/卡号遮蔽（宁可遮错不可泄露）。
 */
const DIGIT_RUN_PATTERN = /\d{10,}[Xx]?/g

function maskDigitRun(run: string): string {
  if (run.length === 11 && /^1[3-9]/.test(run)) return '[phone]'
  if (/^\d{17}[\dXx]$/.test(run)) return '[id]'
  return '[card]'
}

/**
 * 键值形态的凭证遮蔽：定位「以凭证片段结尾的键」，**遮值不遮键**——
 * 键名不是秘密，留着才能看出哪一项被遮（password=[credential] 仍是合法形态的 JSON/表单）。
 * 单次线性扫描，不回溯：响应体整包先 mask 后截断（browser/replace），不能拖慢宿主。
 */
function maskKeyedCredentials(text: string): string {
  let out = ''
  let copied = 0
  CREDENTIAL_KEY_PATTERN.lastIndex = 0
  for (
    let m = CREDENTIAL_KEY_PATTERN.exec(text);
    m !== null;
    m = CREDENTIAL_KEY_PATTERN.exec(text)
  ) {
    KEY_SEPARATOR.lastIndex = m.index + m[0].length
    if (!KEY_SEPARATOR.exec(text)) continue
    const span = matchSecret(text, KEY_SEPARATOR.lastIndex, m[0].toLowerCase() === 'cookie')
    if (!span) continue
    out += text.slice(copied, span[0]) + CREDENTIAL_PLACEHOLDER
    copied = span[1]
    CREDENTIAL_KEY_PATTERN.lastIndex = span[1]
  }
  return copied === 0 ? text : out + text.slice(copied)
}

/** 值的秘密区间 [start, end)：带引号取引号内侧，不带引号取到分隔符为止 */
function matchSecret(text: string, start: number, toEndOfLine: boolean): [number, number] | null {
  QUOTED_VALUE.lastIndex = start
  const quoted = QUOTED_VALUE.exec(text)
  if (quoted && (quoted[1] || quoted[2])) return [start + 1, QUOTED_VALUE.lastIndex - 1]
  const rest = toEndOfLine ? REST_OF_LINE : UNQUOTED_VALUE
  rest.lastIndex = start
  return rest.exec(text) && rest.lastIndex > start ? [start, rest.lastIndex] : null
}

/**
 * 对文本做敏感信息遮蔽；非字符串或未开启时原样返回。
 * 顺序：键值形态 → 无键名令牌 → 长数字串。幂等（占位符不含可再匹配的片段）。
 */
export function mask(text: string): string {
  if (!enabled || !text || typeof text !== 'string') return text
  return maskKeyedCredentials(text)
    .replace(TOKEN_PATTERN, CREDENTIAL_PLACEHOLDER)
    .replace(DIGIT_RUN_PATTERN, maskDigitRun)
}

/**
 * 剥离 URL 的 query 与 hash（绝对 URL 保留 origin，相对路径保留 pathname）。
 * query 是 token/用户标识的常见藏身处，路径本体保留路由定位价值。
 * 与 sanitizePageUrl 同一立场，但不做 URL 解析（纯字符串截断，相对/绝对/残缺形态统一处理）。
 * 页面/成功请求明细的 URL 策略；error.http.url 另有「遮蔽凭证、保留 query」的独立设计（core/envelope）。
 */
export function stripUrlQuery(url: string): string {
  if (!url || typeof url !== 'string') return url
  const hashIdx = url.indexOf('#')
  const noHash = hashIdx === -1 ? url : url.slice(0, hashIdx)
  const queryIdx = noHash.indexOf('?')
  return queryIdx === -1 ? noHash : noHash.slice(0, queryIdx)
}

/**
 * hash 路由判定：带前导斜杠的 hash 才是路由（vue-router / React Router 的 hash 模式都是 `#/…`）。
 * 页内锚点（`#section-2`）不是路由——它的跳转不改变页面身份，不能让它产生新的 PV。
 * PV 采集（页面身份）、出口（stripPageViewUrl）、视图标识（viewId）共用这一条规则，三处不能漂移。
 */
export function isHashRoute(hash: string): boolean {
  return hash.startsWith('#/')
}

/**
 * PV url 的出口策略：保留 pathname 与 hash 路由，剥掉路径的 query 与 hash 路由自己的 query
 * （以及路由后面的页内锚点）。
 * hash 路由是 SPA 的页面身份，不能跟着 query 一起被剥掉——stripUrlQuery 在 `#` 处截断，
 * 出口会把 `/#/list` 削成 `/`，hash 路由的各个页面在服务端又聚成一个。
 * `#/list?token=…` 里的 query 与路径 query 同样是凭证藏身处，一并剥掉；不是路由的 hash 不保留。
 */
export function stripPageViewUrl(url: string): string {
  if (!url || typeof url !== 'string') return url
  const hashIdx = url.indexOf('#')
  const hash = hashIdx === -1 ? '' : url.slice(hashIdx)
  const path = stripUrlQuery(hashIdx === -1 ? url : url.slice(0, hashIdx))
  if (!isHashRoute(hash)) return path
  const routeEnd = hash.slice(1).search(/[?#]/)
  return routeEnd === -1 ? path + hash : path + hash.slice(0, routeEnd + 1)
}

export interface MaskDeepOptions {
  /** 单字符串截断上限（先 mask 后截断——截断边界不会漏出半段凭证） */
  maxString?: number
  /** 递归深度上限（防超深嵌套） */
  maxDepth?: number
  /** 数组元素数上限 */
  maxArray?: number
  /** 对象键数上限 */
  maxKeys?: number
}

const MASK_DEEP_DEFAULTS: Required<MaskDeepOptions> = {
  maxString: 2048,
  maxDepth: 8,
  maxArray: 200,
  maxKeys: 64,
}

/**
 * 结构性标识键：值是 ID / 指纹 / 追踪号，**不做内容脱敏**——
 * 数字串规则会把哈希里偶现的长数字段咬成 [card]，traceId 就再也链不回去了。
 */
const STRUCTURAL_ID_KEYS = new Set([
  'errorId',
  'traceId',
  'spanId',
  'sessionId',
  'trackerId',
  'viewId',
  'apiKey',
  'fingerprint',
])

/** 非普通对象里 JSON 表达不了的那一类：给明确的占位符，不再静默塌成 {} */
const UNSERIALIZABLE = '[unserializable]'

/**
 * 键名分级（小写后按结尾片段匹配，与文本规则共用同一张表）：
 *  - 2 凭证键：字符串/数值/布尔/数组整值遮蔽——`{ pwd: 123456 }` 的数值也是口令；
 *    对象例外（按子键判定），信封上下文自己的 session / auth 是对象；
 *  - 1 歧义键（单独的 pass、以 auth 结尾）：只遮字符串，`{ pass: true }`、`{ auth: 1 }` 多为普通标记；
 *  - 0 普通键。
 */
function keySensitivity(key: string): 0 | 1 | 2 {
  const k = key.toLowerCase()
  if (k === 'pass' || k.endsWith('auth')) return 1
  return SENSITIVE_KEY_SUFFIX.test(k) ? 2 : 0
}

/**
 * 数值遮蔽：只遮「长得像手机号」与「>=16 位整数」两类。
 * 10~15 位整数是秒/毫秒时间戳与订单号的区间，原样保留
 * （13 位时间戳曾被数字串规则误伤成 [card] 的教训）；数值形态的证件号/卡号位数更多，不可泄露。
 */
function maskNumber(value: number): number | string {
  const s = String(value)
  if (/^1[3-9]\d{9}$/.test(s) || /^\d{16,}$/.test(s)) return maskDigitRun(s)
  return value
}

/**
 * 非普通对象降级：此前 Date / Error / Map / Set 一律塌成 {}——
 * 它们没有自有可枚举属性，而采集端（JSON.stringify 校验）把它们当字符串/结构放行，出口即丢且无痕迹。
 * 能用 JSON 表达的转成普通结构（容量上限由后续遍历施加），其余给 [unserializable]；
 * 任何一步抛错都兜住——脱敏是监控旁路，不能伤宿主。
 */
function toPlainValue(value: object): unknown {
  try {
    const tag = Object.prototype.toString.call(value)
    if (tag === '[object Date]') return (value as Date).toISOString()
    if (tag === '[object Error]') {
      const { name, message, stack } = value as Error
      return { name, message, stack }
    }
    if (tag === '[object Map]') return Object.fromEntries(value as Map<string, unknown>)
    if (tag === '[object Set]') return [...(value as Set<unknown>)]
    if (tag === '[object RegExp]' || tag === '[object URL]') return String(value)
    return tag === '[object Object]' ? value : UNSERIALIZABLE
  } catch {
    return UNSERIALIZABLE
  }
}

/**
 * 嵌套结构深度脱敏（信封出口兜底）：递归遍历对象/数组，
 *  - 凭证键下的字符串/数值/布尔整值遮蔽；标识键原样保留；
 *  - 其余数值：手机号形态与 >=16 位整数遮蔽，时间戳/计数/评分原样保留；
 *  - 非普通对象降级为可读形态（见 toPlainValue）；
 *  - 先 mask 后截断，超限字符串截断到 maxString。
 *
 * 幂等：对已脱敏的结构重复执行结果不变（[phone] / [credential] 不含凭证/长数字段），
 * 入口三件套与出口兜底双层调用安全。URL 字段不在此处理——剥 query 还是
 * 遮蔽凭证是各载荷自己的设计决策（页面/成功请求剥 query，error.http 保 query）。
 * 返回新容器，不改写入参（缓冲中的载荷对象可能被重复用于重建信封）。
 */
export function maskDeep(value: unknown, options: MaskDeepOptions = {}): unknown {
  const opts = { ...MASK_DEEP_DEFAULTS, ...options }
  return walk(value, opts, undefined, 0)
}

function walk(
  value: unknown,
  opts: Required<MaskDeepOptions>,
  key: string | undefined,
  depth: number
): unknown {
  if (value === null || value === undefined) return value
  if (key && STRUCTURAL_ID_KEYS.has(key)) return value
  const sensitivity = key ? keySensitivity(key) : 0
  if (typeof value === 'string') {
    if (sensitivity) return CREDENTIAL_PLACEHOLDER
    return interceptStr(mask(value), opts.maxString)
  }
  if (typeof value === 'number') {
    return sensitivity === 2 ? CREDENTIAL_PLACEHOLDER : maskNumber(value)
  }
  if (typeof value === 'boolean') return sensitivity === 2 ? CREDENTIAL_PLACEHOLDER : value
  if (depth >= opts.maxDepth) return '[truncated]'
  if (Array.isArray(value)) {
    // 凭证键下的数组整值遮蔽（逐元素过文本规则会漏裸值）；对象不能这样做——
    // 信封上下文自己的 session / auth 就是对象，只能按子键判定
    if (sensitivity === 2) return CREDENTIAL_PLACEHOLDER
    return value.slice(0, opts.maxArray).map((v) => walk(v, opts, undefined, depth + 1))
  }
  if (typeof value === 'object') {
    const plain = toPlainValue(value)
    if (plain !== value) return walk(plain, opts, key, depth)
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, opts.maxKeys)) {
      out[k] = walk(v, opts, k, depth + 1)
    }
    return out
  }
  return interceptStr(mask(String(value)), opts.maxString)
}

/**
 * 页面 URL 脱敏（第四隐私入口）：只保留 origin + pathname，剥离 query 与 hash。
 * query 是 token/用户标识的常见藏身处（`?token=...&uid=...`）；hash 路由的页面
 * 身份由 viewId 字段承载（采集时刻归一化），此处不再重复。
 * 非法/相对 URL 降级为 mask 遮蔽（至少保证凭证不外泄）。
 */
export function sanitizePageUrl(url: string): string {
  if (!url || typeof url !== 'string') return url
  try {
    const u = new URL(url)
    return u.origin + u.pathname
  } catch {
    return mask(url)
  }
}
