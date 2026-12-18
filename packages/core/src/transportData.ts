/**
 * 数据上报模块（M2 可靠性引擎）
 *
 * send() 语义不变：去重（errorId）→ beforeDataReport 钩子 → 按 dsn 路由。
 * 通道层升级（ADR：批量信封取代逐条请求）：
 *  - 浏览器环境默认走 BatchSender（批量 + gzip + 重试 + IndexedDB 离线兜底）；
 *  - 小程序环境保留旧通道（wxPost 逐条）；
 *  - beaconPost / xhrPost 保留为独立方法（离场同步通道 + 降级路径）。
 */

import type {
  TransportDataType,
  FinalReportType,
  AuthInfo,
  InitOptions,
  ITransportData,
  DeviceInfo,
  IBreadcrumb,
  ReportDataType,
  RuntimeAdapter,
  TransportOptions,
} from '@simple-monitor/types'
import { isReportDataType, isPerformanceData } from '@simple-monitor/types'
import type { SampleRates, TransportEnvelope } from '@simple-monitor/protocol'
import {
  Queue,
  sanitizePageUrl,
  isWxMiniEnv,
  isBrowserEnv,
  logger,
  getGlobal,
  maskDeep,
  validateOption,
  isEmpty,
} from '@simple-monitor/utils'
import { createErrorId } from './errorId'
import { isManualCapture } from './manualCapture'
import { isDefaultIgnored } from './defaultIgnores'
import { SDK_VERSION, SDK_NAME } from '@simple-monitor/shared'
import { toErrorEvent, toPerfEvent, buildEnvelope, type EnvelopeContext } from './envelope'
import { BatchSender } from './batchSender'
import { SessionManager } from './session'
import { DropLedger, type DropReason } from './drops'
import type { ClientOptions } from './options'
import { bindChannelLifecycle } from './lifecycle'
import { browserRuntime } from './runtime'

// 获取全局对象
const _global = getGlobal<any>()

/** TransportData 的运行时依赖（由 client 注入） */
export interface TransportDeps {
  breadcrumb: IBreadcrumb
  options: ClientOptions
  session: SessionManager
  /** 当前路由视图（信封 context.viewId；错误事件自带采集时刻的 viewId） */
  getViewId: () => string
  /** 业务用户身份（setUser，信封 context.user，S1） */
  getUser: () => { id?: string; username?: string; email?: string } | undefined
  /** 自由标签（setTag，信封 context.tags，S1） */
  getTags: () => Record<string, string>
  /** 命名的附加上下文（setContext，信封 context.extra，E-03）；不传视为没有 */
  getExtra?: () => Record<string, Record<string, unknown>>
  /** consent 是否已授予（requireConsent=false 恒真，S1） */
  isConsentGranted: () => boolean
  /** 运行时适配取值器（E-01）：client 首次 init 才定下来，所以是惰性取值；不传用浏览器实现 */
  getRuntime?: () => RuntimeAdapter
  /** 请求选项取值器（E-02）：自定义请求头 / withCredentials；不传视为没有 */
  getTransportOptions?: () => TransportOptions | undefined
}

/**
 * 数据上报类
 */
export class TransportData implements ITransportData {
  queue: Queue
  beforeDataReport: InitOptions['beforeDataReport']
  backTrackerId: InitOptions['backTrackerId']
  configReportXhr: InitOptions['configReportXhr']
  configReportUrl: InitOptions['configReportUrl']
  configReportWxRequest: InitOptions['configReportWxRequest']
  apikey: string
  errorDsn: string
  trackDsn: string
  /** 发版标识（发版关联分析的核心维度） */
  release?: string
  /** 环境标识：production / staging / dev */
  env?: string

  private readonly breadcrumb: IBreadcrumb
  private readonly options: ClientOptions
  private readonly session: SessionManager
  private readonly getViewId: () => string
  private readonly getUser: TransportDeps['getUser']
  private readonly getTags: TransportDeps['getTags']
  private readonly getExtra: TransportDeps['getExtra']
  private readonly isConsentGranted: TransportDeps['isConsentGranted']
  private readonly getRuntime: TransportDeps['getRuntime']
  /** 设备信息快照（采集端 setup 时写入，信封组装取用） */
  deviceInfo?: DeviceInfo
  private readonly sender: BatchSender
  private lifecycleBound = false
  private replayed = false
  /** 离场监听的摘除函数（destroy 时调用；不摘的话同页反复 init 会一轮一轮累积） */
  private detachLifecycle: (() => void) | null = null
  /** 在途的 send 管道（beforePost 里的钩子可以是异步的，入队可能晚于 send 返回） */
  private readonly pendingSends = new Set<Promise<void>>()
  /**
   * 丢弃账本（H-02）：两条通道与离线缓存共用，信封组装时在 envelopeBase() 结账。
   * 行为通道经 recordDrop 记到同一本账上。
   */
  private readonly drops = new DropLedger()

  constructor(deps: TransportDeps) {
    this.getRuntime = deps.getRuntime
    this.breadcrumb = deps.breadcrumb
    this.options = deps.options
    this.session = deps.session
    this.getViewId = deps.getViewId
    this.getUser = deps.getUser
    this.getTags = deps.getTags
    this.getExtra = deps.getExtra
    this.isConsentGranted = deps.isConsentGranted
    this.queue = new Queue()
    this.beforeDataReport = undefined
    this.backTrackerId = undefined
    this.configReportXhr = undefined
    this.configReportUrl = undefined
    this.configReportWxRequest = undefined
    this.apikey = ''
    this.errorDsn = ''
    this.trackDsn = ''
    this.sender = new BatchSender({
      getRuntime: deps.getRuntime,
      getTransportOptions: deps.getTransportOptions,
      buildEnvelope: (payloads) => this.buildEnvelopeFor(payloads),
      // 通道内的丢弃（缓冲溢出 / 服务端拒收 / 序列化失败…）按事件类别上账（H-02）
      classify: (data) => (isPerformanceData(data) ? 'perf' : 'error'),
      onDrop: (kind, reason, count) => this.drops.record(kind, reason, count),
      // 兼容 configReportUrl 钩子：批量通道在信封级调用（返回 falsy 取消发送，与旧语义一致）
      beforeSend: (envelope, dsn) => {
        if (typeof this.configReportUrl !== 'function') return dsn
        try {
          const custom = this.configReportUrl(envelope, dsn)
          return custom || false
        } catch (error) {
          logger.error('configReportUrl hook error:', error)
          return false
        }
      },
    })
  }

  /**
   * 把一批载荷组装成协议信封（供 BatchSender 回调）
   * 错误事件附带当前面包屑快照（flush 时刻的行为栈，覆盖错误到上报之间的操作）
   */
  private buildEnvelopeFor(
    payloads: Array<{ dsn: string; data: any }>
  ): { dsn: string; envelope: TransportEnvelope } | null {
    if (payloads.length === 0) return null
    const events = []
    for (const { data } of payloads) {
      if (isPerformanceData(data)) {
        // 事件级 viewId：这批指标定稿时刻的视图（门面已按视图分组），不是组装时刻的 context.viewId
        const perfEvent = toPerfEvent(data.metrics ?? {}, data.viewId)
        if (perfEvent) events.push(perfEvent)
      } else if (isReportDataType(data)) {
        events.push(toErrorEvent(data, this.breadcrumb.getStack()))
      }
    }
    // 有载荷没转换成事件（性能指标提不出数值主值，不造假数）：记一笔，别静默没了（H-02）
    if (events.length < payloads.length) {
      this.drops.record('perf', 'serialize', payloads.length - events.length)
    }
    if (events.length === 0) return null
    return { dsn: payloads[0].dsn, envelope: buildEnvelope(this.envelopeBase(), events) }
  }

  /**
   * 两类信封共用的基座（H-07）：项目与发布标识、SDK 标识、会话与设备身份、页面、视图、用户与全局标签。
   * 错误/性能信封与行为/api 信封都从这里取——trackerId 钩子、page 清洗、版本号只有一处口径。
   * 调用时刻求值：trackerId 钩子、用户身份、页面都可能在这批事件入队之后变化，以发送时刻为准。
   * 生效的采样率（H-03）与丢弃账本（H-02）也在这里落信封：账本一结清，计数就随这个信封走。
   */
  envelopeBase(): EnvelopeContext {
    const tags = this.getTags()
    const extra = this.getExtra?.() ?? {}
    return {
      apiKey: this.apikey,
      release: this.release,
      env: this.env,
      sdkName: SDK_NAME,
      sdkVersion: SDK_VERSION,
      sessionId: this.session.getSessionId(),
      trackerId: String(this.getTrackerId()),
      page: sanitizePageUrl(_global?.location?.href ?? ''),
      viewId: this.getViewId() || undefined,
      deviceInfo: this.deviceInfo,
      user: this.getUser(),
      // 出口兜底脱敏（C-30）：与事件里的字符串同一套规则；空的不走过场
      tags: Object.keys(tags).length > 0 ? (maskDeep(tags) as Record<string, string>) : tags,
      sampleRates: this.sampleRates(),
      dropped: this.drops.take(),
      // 附加上下文（E-03）：值是业务对象，同样在出口脱敏；没有设置时不带
      extra:
        Object.keys(extra).length > 0
          ? (maskDeep(extra) as Record<string, Record<string, unknown>>)
          : undefined,
    }
  }

  /**
   * 生效的三个采样率（H-03）：键名与 init 选项同名，取 bindOptions 收敛后的值。
   * 非有限数不写——NaN 序列化成 null，接收端会整包拒收（bindOptions 已经拦了 NaN，这里是出口兜底）。
   */
  private sampleRates(): SampleRates {
    const finite = (rate: number): number | undefined =>
      Number.isFinite(rate) ? Math.min(1, Math.max(0, rate)) : undefined
    return {
      sampleRate: finite(this.options.sampleRate),
      apiSampleRate: finite(this.options.apiSampleRate),
      trackSampleRate: finite(this.options.trackSampleRate),
    }
  }

  /** 记一笔丢弃（H-02）：采集层在进发送管道之前拦下的事件（如 filterXhrUrlRegExp 命中）从这里记账 */
  recordDrop(kind: string, reason: DropReason, count = 1): void {
    this.drops.record(kind, reason, count)
  }

  /**
   * 绑定配置项（使用 validateOption 验证）
   */
  bindOptions(options: InitOptions = {}): void {
    const {
      dsn,
      trackDsn,
      apikey,
      beforeDataReport,
      configReportXhr,
      configReportUrl,
      configReportWxRequest,
      backTrackerId,
      release,
      env,
    } = options

    if (validateOption(dsn, 'dsn', 'string')) this.errorDsn = dsn ?? ''
    // 性能数据走 trackDsn 通道；未配置（或显式空串）时回落 dsn，
    // 否则 send() 会因 trackDsn 为空而静默丢弃全部性能上报（总纲 §3.1 红线修复）
    if (validateOption(trackDsn, 'trackDsn', 'string') && trackDsn) {
      this.trackDsn = trackDsn
    } else if (this.errorDsn) {
      this.trackDsn = this.errorDsn
    }
    if (validateOption(apikey, 'apikey', 'string')) this.apikey = apikey ?? ''
    if (validateOption(beforeDataReport, 'beforeDataReport', 'function'))
      this.beforeDataReport = beforeDataReport
    if (validateOption(configReportXhr, 'configReportXhr', 'function'))
      this.configReportXhr = configReportXhr
    if (validateOption(configReportUrl, 'configReportUrl', 'function'))
      this.configReportUrl = configReportUrl
    if (validateOption(configReportWxRequest, 'configReportWxRequest', 'function'))
      this.configReportWxRequest = configReportWxRequest
    if (validateOption(backTrackerId, 'backTrackerId', 'function'))
      this.backTrackerId = backTrackerId
    if (validateOption(release, 'release', 'string')) this.release = release
    if (validateOption(env, 'env', 'string')) this.env = env
  }

  /**
   * 获取 TrackerId
   * 优先使用用户自定义的 backTrackerId，否则使用 SessionManager（localStorage 级）
   */
  getTrackerId(): string | number {
    if (typeof this.backTrackerId === 'function') {
      try {
        const trackerId = this.backTrackerId()
        if (typeof trackerId === 'string' || typeof trackerId === 'number') {
          return trackerId
        }
        logger.error(
          `trackerId:${trackerId} 期望 string 或 number 类型，但是传入类型为 ${typeof trackerId}`
        )
      } catch (error) {
        // 用户钩子异常不逃逸（send 是 fire-and-forget 调用，逃逸即 unhandled rejection）
        logger.error('backTrackerId hook error:', error)
      }
    }
    return this.session.getTrackerId()
  }

  /**
   * 获取认证信息（M2 增加 sessionId / release / env）
   */
  getAuthInfo(): AuthInfo {
    const trackerId = this.getTrackerId()
    const result: AuthInfo = {
      trackerId: String(trackerId),
      sdkVersion: SDK_VERSION,
      sdkName: SDK_NAME,
    }
    this.apikey && (result.apikey = this.apikey)
    this.release && (result.release = this.release)
    this.env && (result.env = this.env)
    return result
  }

  /**
   * 获取设备信息（采集端 setup 时写入 transportData.deviceInfo）
   */
  getDeviceInfo(): DeviceInfo | any {
    return this.deviceInfo || {}
  }

  /**
   * 组装完整的上报数据（旧逐条信封；批量通道在 BatchSender 内按协议组装）
   */
  getTransportData(data: FinalReportType): TransportDataType {
    return {
      authInfo: this.getAuthInfo(),
      breadcrumb: this.breadcrumb.getStack(),
      data,
      deviceInfo: this.getDeviceInfo(),
    }
  }

  /**
   * 判断目标 URL 是否为 SDK 的上报地址
   * 使用 indexOf 支持子路径匹配
   */
  isSdkTransportUrl(targetUrl: string): boolean {
    if (!targetUrl) return false
    let isSdkDsn = false
    if (this.errorDsn && targetUrl.indexOf(this.errorDsn) !== -1) {
      isSdkDsn = true
    }
    if (this.trackDsn && targetUrl.indexOf(this.trackDsn) !== -1) {
      isSdkDsn = true
    }
    return isSdkDsn
  }

  /**
   * 上报前数据处理
   * 生成 errorId 并执行钩子
   */
  async beforePost(data: FinalReportType): Promise<TransportDataType | false> {
    // 如果是错误数据，生成 errorId（性能数据不去重，跳过）
    if (!isPerformanceData(data) && isReportDataType(data) && this.apikey) {
      const errorId = createErrorId(data, this.apikey, this.options.maxDuplicateCount)
      if (errorId === null) {
        // 重复错误超过阈值，不上报
        this.drops.record('error', 'dedup')
        return false
      }
      data.errorId = errorId
    }

    let transportData = this.getTransportData(data)

    // 执行 beforeDataReport 钩子
    if (typeof this.beforeDataReport === 'function') {
      try {
        const result = await Promise.resolve(this.beforeDataReport(transportData))
        if (!result) {
          this.recordHookDrop(data)
          return false
        }
        transportData = result as TransportDataType
      } catch (error) {
        logger.error('beforeDataReport hook error:', error)
        this.recordHookDrop(data)
        return false
      }
    }

    return transportData
  }

  /** beforeDataReport 钩子否决或抛错：这条事件发不出去了，按它的类别记 filter（H-02） */
  private recordHookDrop(data: FinalReportType): void {
    const kind = isPerformanceData(data) ? 'perf' : isReportDataType(data) ? 'error' : 'other'
    this.drops.record(kind, 'filter')
  }

  /**
   * 使用 XHR 上报数据（队列模式；旧通道：img 模式 / 降级路径）
   */
  xhrPost(data: TransportDataType, url: string): void {
    const requestFun = (): void => {
      const XHRConstructor = _global.XMLHttpRequest
      if (!XHRConstructor) {
        logger.error('XMLHttpRequest is not supported')
        return
      }

      try {
        const xhr = new XHRConstructor()
        // open 对无法解析的 URL 同步抛 SyntaxError（如误配 'http://'）——
        // 必须在 try 内，否则异常穿透队列中断其余待发请求并逃逸成 unhandled rejection
        xhr.open('POST', url, true)
        xhr.setRequestHeader('Content-Type', 'application/json;charset=UTF-8')
        xhr.withCredentials = true

        // 执行 configReportXhr 钩子
        if (typeof this.configReportXhr === 'function') {
          try {
            this.configReportXhr(xhr, data)
          } catch (error) {
            logger.error('configReportXhr hook error:', error)
          }
        }

        xhr.send(JSON.stringify(data))
      } catch (error) {
        logger.error('XHR report error:', error)
      }
    }
    this.queue.addFn(requestFun)
  }

  /**
   * 使用微信小程序 wx.request 上报数据（队列模式）
   */
  wxPost(data: TransportDataType, url: string): void {
    const requestFun = (): void => {
      const wx = _global.wx
      if (!wx || !wx.request) {
        logger.error('wx.request is not available')
        return
      }

      let requestOptions: any = {
        method: 'POST',
        data,
        url,
      }

      // 执行 configReportWxRequest 钩子
      if (typeof this.configReportWxRequest === 'function') {
        try {
          const params = this.configReportWxRequest(data)
          if (params) {
            requestOptions = { ...requestOptions, ...params }
          }
        } catch (error) {
          logger.error('configReportWxRequest hook error:', error)
        }
      }

      wx.request(requestOptions)
    }
    this.queue.addFn(requestFun)
  }

  /**
   * 使用 navigator.sendBeacon 上报（离场同步通道，浏览器保证发出）。
   * 不可用或排队失败时降级到 xhrPost。数据以 JSON 字符串发送。
   */
  beaconPost(data: TransportDataType, url: string): void {
    const beacon = (_global.navigator as any)?.sendBeacon
    if (typeof beacon === 'function') {
      try {
        if (beacon.call(_global.navigator, url, JSON.stringify(data))) return
      } catch (error) {
        logger.error('sendBeacon error:', error)
      }
    }
    // 降级到 XHR
    this.xhrPost(data, url)
  }

  /**
   * 生命周期绑定（信号来自运行时适配，E-01；浏览器实现是 pagehide/hidden 与 pageshow/visible）：
   * 离场 → sender.markLeaving（立即排空缓冲）；恢复 → sender.markActive（复位，修复旧版粘滞 bug）。
   * 首次绑定时触发离线缓存重放（fire-and-forget）。
   */
  bindLifecycle(): void {
    if (this.lifecycleBound) return
    this.lifecycleBound = true
    this.detachLifecycle = bindChannelLifecycle(
      this.getRuntime?.() ?? browserRuntime,
      () => this.sender.markLeaving(),
      () => this.sender.markActive()
    )
    if (!this.replayed) {
      this.replayed = true
      void this.sender.replay()
    }
  }

  /**
   * 换运行时适配（client 首次 init 注入时调用）：发送器（联网信号、离线存储）跟着换；
   * 已经绑过的离场 / 恢复信号摘掉重订。离线重放只在首次绑定触发，这里不重放。
   */
  useRuntime(): void {
    this.sender.useRuntime()
    if (!this.lifecycleBound) return
    this.detachLifecycle?.()
    this.detachLifecycle = null
    this.lifecycleBound = false
    this.bindLifecycle()
  }

  /**
   * 标准错误过滤（S1）：ignoreErrors 匹配 message；denyUrls 任一帧命中即弃；
   * allowUrls 设置后要求至少一帧命中。只作用于自动采集——手动 capture 经
   * markManualCapture 标记后直接放行（显式调用是明确意图）。
   * 默认噪声忽略表（D-08）同样只管自动采集，在用户规则之前判。
   */
  private passesErrorFilters(data: ReportDataType): boolean {
    if (isManualCapture(data)) return true
    // 只看出错位置那一帧（堆栈第一帧）：扩展只出现在更深的帧里，说明是扩展调用了页面代码、错在页面，照常上报
    if (!this.options.disableDefaultIgnores) {
      const top = Array.isArray(data.stack)
        ? (data.stack[0] as { url?: unknown } | undefined)
        : undefined
      const topUrl = typeof top?.url === 'string' ? top.url : ''
      if (isDefaultIgnored(String(data.message ?? ''), topUrl)) return false
    }
    const { ignoreErrors, allowUrls, denyUrls } = this.options
    const message = String(data.message ?? '')
    if (ignoreErrors.some((p) => matchesPattern(message, p))) return false
    const frameUrls = Array.isArray(data.stack)
      ? data.stack.map((f: { url?: unknown }) => String(f?.url ?? ''))
      : []
    if (denyUrls.length > 0 && frameUrls.some((u) => denyUrls.some((p) => matchesPattern(u, p)))) {
      return false
    }
    if (
      allowUrls.length > 0 &&
      !frameUrls.some((u) => allowUrls.some((p) => matchesPattern(u, p)))
    ) {
      return false
    }
    return true
  }

  /** 性能数据采样（docs/SPEC.md 采样规格：错误 100%，perf 按 sampleRate） */
  private shouldSamplePerf(): boolean {
    const rate = this.options.sampleRate
    if (rate === undefined || rate >= 1) return true
    if (rate <= 0) return false
    return Math.random() < rate
  }

  /**
   * 核心发送方法：处理数据并入队缓冲。
   * 在途的管道记入 pendingSends——flush 要先等它们入队，否则「上报后立刻 flush」会漏发。
   * 各 handler 以 fire-and-forget 方式调用（nativeTryCatch 只挡同步异常）：任何异步异常在此消化，
   * 监控 SDK 不允许产生 unhandled rejection。
   */
  send(data: FinalReportType): Promise<void> {
    const task = this.sendInner(data).catch((error) => {
      logger.error('transport send error:', error)
    })
    this.pendingSends.add(task)
    void task.then(() => this.pendingSends.delete(task))
    return task
  }

  private async sendInner(data: FinalReportType): Promise<void> {
    // disabled：完全关闭上报（采集器仍装载、面包屑仍记录，但不发出请求）
    if (this.options.disabled) return
    let dsn = ''

    // 判断数据类型并选择对应的 DSN
    // 性能数据走 trackDsn（埋点通道），不走 error 去重
    if (isPerformanceData(data)) {
      // consent 门控（S1）：未授予前性能域不发送（错误域不受限）
      if (!this.isConsentGranted()) {
        this.drops.record('perf', 'consent')
        return
      }
      // 性能采样：在采集出口过滤（省流量也省内存）
      if (!this.shouldSamplePerf()) {
        this.drops.record('perf', 'sample')
        return
      }
      dsn = this.trackDsn
      if (isEmpty(dsn)) {
        logger.error('trackDsn为空，没有传入埋点上报的dsn地址，请在init中传入')
        return
      }
    } else if (isReportDataType(data)) {
      // 标准错误过滤（S1）：ignoreErrors/allowUrls/denyUrls 未命中的自动采集错误丢弃
      if (!this.passesErrorFilters(data)) {
        this.drops.record('error', 'filter')
        return
      }
      dsn = this.errorDsn
      if (isEmpty(dsn)) {
        logger.error('dsn为空，没有传入监控错误上报的dsn地址，请在init中传入')
        return
      }
    } else {
      dsn = this.trackDsn
      if (isEmpty(dsn)) {
        logger.error('trackDsn为空，没有传入埋点上报的dsn地址，请在init中传入')
        return
      }
    }

    // 执行 beforePost 处理（去重 + 钩子）
    const result = await this.beforePost(data)
    if (!result) return

    // 根据环境选择上报方式
    if (isBrowserEnv) {
      // 批量信封通道（BatchSender 内部处理 active/leaving 状态与降级）。
      // 旧的图片通道已移除：它把未经出口脱敏的旧格式数据拼进 URL，服务端也只收 v1 信封
      this.sender.add(dsn, result.data)
      return
    }
    if (isWxMiniEnv) {
      return this.wxPost(result, dsn)
    }
  }

  /** 立即发出全部缓冲，返回是否都被服务端确认（语义见 BatchSender.flushAll） */
  flush(): Promise<boolean> {
    // 先等在途的 send 管道走完入队（异步的 beforeDataReport 钩子）：调用时刻之前交进来的事件
    // 一条都不能漏；等待期间又有新管道进来就接着等
    if (this.pendingSends.size === 0) return this.sender.flushAll()
    return Promise.all([...this.pendingSends]).then(() => this.flush())
  }

  /** 销毁上报通道：丢弃缓冲、停掉重试与重放、摘掉 online 与离场监听——销毁后不再有任何发送行为 */
  destroy(): void {
    this.sender.destroy()
    this.queue.clear()
    this.detachLifecycle?.()
    this.detachLifecycle = null
  }

  /** 当前缓冲条数（测试观测用） */
  get bufferedCount(): number {
    return this.sender.bufferedCount
  }
}

// SessionManager 由 client 装配时创建；此处导出类型引用方便测试
export { SessionManager }

/**
 * 单值匹配：字符串子串或正则。正则用完后复位 lastIndex——
 * 用户传入 /g 标志正则时 test() 会推进状态，跨事件共享会漏匹配（P2 挂账既有条目）。
 */
export function matchesPattern(value: string, pattern: string | RegExp): boolean {
  if (typeof pattern === 'string') return value.includes(pattern)
  const prev = pattern.lastIndex
  pattern.lastIndex = 0
  try {
    return pattern.test(value)
  } finally {
    pattern.lastIndex = prev
  }
}
