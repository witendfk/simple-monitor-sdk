import { InitOptions, type TransportOptions } from '@simple-monitor/types'
import { generateUUID, logger, toStringValidateOption, validateOption } from '@simple-monitor/utils'
import { matchesPattern } from './matchPattern'
import { validateTransportOptions } from './transportHeaders'
import { compileFrameRules, type FrameRules } from './frames'

/**
 * 客户端配置中心（M1 类化，ADR-1）
 *
 * 旧实现是 _support 单例；现在随 MonitorClient 实例走，可多实例、可隔离测试。
 * wx-mini 专属钩子已随死配置清理移除（总纲 §3.5），小程序采集包实装时再恢复。
 */
export class Options {
  enableTraceId: boolean = false
  filterXhrUrlRegExp?: RegExp
  includeHttpUrlTraceIdRegExp?: RegExp
  /** 注入请求头的追踪字段名；默认 W3C Trace Context 的 `traceparent`（ADR-7） */
  traceIdFieldName: string = 'traceparent'
  throttleDelayTime: number = 200
  maxDuplicateCount: number = 2
  /** 性能数据采样率 0~1（默认 1 不采样；错误始终 100% 上报，docs/SPEC.md 采样规格） */
  sampleRate: number = 1
  /** 行为域采样率（默认 1） */
  trackSampleRate: number = 1
  /** 成功请求明细采样率（默认 0.1） */
  apiSampleRate: number = 0.1
  disabled: boolean = false
  /** 标准错误过滤（S1）：message 命中（子串/正则）即丢弃——只控自动采集，手动 capture 不受控 */
  ignoreErrors: (string | RegExp)[] = []
  /** 标准错误过滤（S1）：设置后堆栈帧 URL 均不命中则丢弃 */
  allowUrls: (string | RegExp)[] = []
  /** 标准错误过滤（S1）：任一帧 URL 命中即丢弃（优先级高于 allowUrls） */
  denyUrls: (string | RegExp)[] = []
  /** 关闭默认噪声忽略表（D-08）：默认 false，即默认表与 ignoreErrors 合并生效 */
  disableDefaultIgnores: boolean = false
  /** consent 门控（S1）：true 时未 setConsent(true) 前行为/性能/API 域不发送，错误域不受限 */
  requireConsent: boolean = false
  /** 行为埋点域开关（默认全关，接入方显式开启——显式 API trackPageView 不受此限） */
  behavior: {
    pageView: boolean
    dwell: boolean
    click: boolean
    /** 点击黑名单（CSS 选择器）：这里没有 DOM、校验不了合法性，非法条目在采集时跳过 */
    clickIgnoreSelectors: string[]
  } = { pageView: false, dwell: false, click: false, clickIgnoreSelectors: [] }
  onRouteChange?: InitOptions['onRouteChange']
  /** 上报请求的请求选项（E-02）：自定义请求头（静态或每次发送前求值）与 withCredentials；绑定时校验、清洗 */
  transportOptions: TransportOptions | undefined
  /** 帧的业务代码标记与改写规则（E-04）：绑定时校验；没配置时是共享的空规则，只有缺省表生效 */
  frameRules: FrameRules = compileFrameRules()

  /**
   * 模式数组配置的绑定校验（ignoreErrors / allowUrls / denyUrls / inAppInclude / inAppExclude）：
   * 传了就必须是 (string | RegExp)[]，否则整个数组忽略并告警——直接传一个字符串是最常见的写错
   */
  private bindPatternArray(
    value: (string | RegExp)[] | undefined,
    key: string
  ): (string | RegExp)[] | undefined {
    if (value === undefined) return undefined
    if (
      !Array.isArray(value) ||
      !value.every((v) => typeof v === 'string' || v instanceof RegExp)
    ) {
      logger.warn(`options.${key} 必须为 (string | RegExp)[]，已忽略`)
      return undefined
    }
    return value
  }

  bindOptions(options: InitOptions = {}): void {
    const {
      ignoreErrors,
      allowUrls,
      denyUrls,
      disableDefaultIgnores,
      requireConsent,
      enableTraceId,
      filterXhrUrlRegExp,
      traceIdFieldName,
      throttleDelayTime,
      includeHttpUrlTraceIdRegExp,
      maxDuplicateCount,
      sampleRate,
      trackSampleRate,
      apiSampleRate,
      disabled,
      onRouteChange,
      inAppInclude,
      inAppExclude,
      rewriteFrames,
    } = options
    if (validateOption(enableTraceId, 'enableTraceId', 'boolean')) {
      this.enableTraceId = !!enableTraceId
    }
    if (validateOption(traceIdFieldName, 'traceIdFieldName', 'string')) {
      this.traceIdFieldName = String(traceIdFieldName)
    }
    if (validateOption(throttleDelayTime, 'throttleDelayTime', 'number')) {
      this.throttleDelayTime = Number(throttleDelayTime)
    }
    if (validateOption(maxDuplicateCount, 'maxDuplicateCount', 'number')) {
      this.maxDuplicateCount = Number(maxDuplicateCount)
    }
    if (validateOption(sampleRate, 'sampleRate', 'number')) {
      this.sampleRate = boundRate(Number(sampleRate), 'sampleRate', this.sampleRate)
    }
    if (validateOption(trackSampleRate, 'trackSampleRate', 'number')) {
      this.trackSampleRate = boundRate(
        Number(trackSampleRate),
        'trackSampleRate',
        this.trackSampleRate
      )
    }
    if (validateOption(apiSampleRate, 'apiSampleRate', 'number')) {
      this.apiSampleRate = boundRate(Number(apiSampleRate), 'apiSampleRate', this.apiSampleRate)
    }
    validateOption(disabled, 'disabled', 'boolean') && (this.disabled = !!disabled)
    const ignoreErrorsBound = this.bindPatternArray(ignoreErrors, 'ignoreErrors')
    if (ignoreErrorsBound) this.ignoreErrors = ignoreErrorsBound
    const allowUrlsBound = this.bindPatternArray(allowUrls, 'allowUrls')
    if (allowUrlsBound) this.allowUrls = allowUrlsBound
    const denyUrlsBound = this.bindPatternArray(denyUrls, 'denyUrls')
    if (denyUrlsBound) this.denyUrls = denyUrlsBound
    validateOption(disableDefaultIgnores, 'disableDefaultIgnores', 'boolean') &&
      (this.disableDefaultIgnores = !!disableDefaultIgnores)
    validateOption(requireConsent, 'requireConsent', 'boolean') &&
      (this.requireConsent = !!requireConsent)
    if (options.behavior && typeof options.behavior === 'object') {
      this.behavior.pageView = options.behavior.pageView === true
      this.behavior.dwell = options.behavior.dwell === true
      this.behavior.click = options.behavior.click === true
      const selectors = options.behavior.clickIgnoreSelectors
      this.behavior.clickIgnoreSelectors = Array.isArray(selectors)
        ? selectors.filter((s): s is string => typeof s === 'string' && s.trim() !== '')
        : []
    }
    validateOption(onRouteChange, 'onRouteChange', 'function') &&
      (this.onRouteChange = onRouteChange)
    toStringValidateOption(filterXhrUrlRegExp, 'filterXhrUrlRegExp', '[object RegExp]') &&
      (this.filterXhrUrlRegExp = filterXhrUrlRegExp)
    toStringValidateOption(
      includeHttpUrlTraceIdRegExp,
      'includeHttpUrlTraceIdRegExp',
      '[object RegExp]'
    ) && (this.includeHttpUrlTraceIdRegExp = includeHttpUrlTraceIdRegExp)
    this.transportOptions = validateTransportOptions(options.transportOptions)
    this.frameRules = compileFrameRules(
      this.bindPatternArray(inAppInclude, 'inAppInclude'),
      this.bindPatternArray(inAppExclude, 'inAppExclude'),
      rewriteFrames
    )
  }

  /**
   * 判定请求是否需要注入追踪头，命中则回调（headerName, traceId）。
   *
   * ADR-7：默认产出 W3C traceparent 格式（00-<32hex>-<16hex>-01），
   * 请求头与 HTTP 错误上报里的 traceId 对齐，服务端可据此关联前后端链路。
   */
  resolveTraceId(
    httpUrl: string,
    callback: (headerFieldName: string, traceId: string) => void
  ): void {
    if (!this.enableTraceId || !this.includeHttpUrlTraceIdRegExp) return
    // 经 matchesPattern：带 /g 标志的追踪正则直接 test() 会隔次失效，第二个请求起就不再注入追踪头
    if (!matchesPattern(httpUrl, this.includeHttpUrlTraceIdRegExp)) return
    callback(this.traceIdFieldName, createTraceParent())
  }
}

/** client 内部引用别名（避免与 InitOptions 命名混淆） */
export type ClientOptions = Options

/**
 * 采样率入参收敛到 [0,1]；NaN / Infinity 是非法值，不是「越界」：
 * `Math.min(1, Math.max(0, NaN))` 还是 NaN，逐事件判定 `Math.random() < NaN` 恒假，
 * 性能上报就此静默停发（C-26）。非法值按「忽略这一项」处理——保留原值并报错。
 */
function boundRate(value: number, name: string, fallback: number): number {
  if (!Number.isFinite(value)) {
    logger.error(`${name}期望传入 0~1 之间的有限数，收到 ${value}，已忽略`)
    return fallback
  }
  return Math.min(1, Math.max(0, value))
}

/** W3C Trace Context：version 00 + 32hex traceId + 16hex spanId + flags 01 */
export function createTraceParent(): string {
  return `00-${generateUUID().replace(/-/g, '')}-${generateUUID().replace(/-/g, '').slice(0, 16)}-01`
}
