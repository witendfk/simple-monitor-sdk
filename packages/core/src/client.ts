/**
 * MonitorClient —— SDK 组合根（M1 核心重构，ADR-1）
 *
 * 一个 client = 一套完整的监控运行时：事件总线 + 静默开关 + 面包屑 + 配置 + 上报引擎。
 * 全部状态随实例走，支持多实例与测试隔离；`init()` 语义是「配置默认实例」的便捷入口。
 *
 * 生命周期：
 *  - init(options)：校验必填项 → 绑定配置 → 绑定离场监听。返回 false 表示校验失败未启动。
 *    宿主环境依赖（发请求 / 离场发送 / 离线存储 / 生命周期信号）经 options.runtime 注入（E-01），
 *    只在首次 init 生效，不注入是浏览器实现。
 *  - flush(timeout)：立即发出两个通道的缓冲，返回是否都被服务端确认。
 *  - destroy()：停止上报（disabled）+ 清空总线/面包屑/开关 + 摘掉离场监听。已销毁的实例不能
 *    重新 init；同页重来是 instrumentation 层（browser）换绑新实例，见 browser 的 destroy()。
 */

import type {
  InitOptions,
  MonitorUser,
  ReportDataType,
  LogTypes,
  RuntimeAdapter,
} from '@simple-monitor/types'
import { HandlerRegistry } from './subscribe'
import { SilentFlags } from './flags'
import { Breadcrumb } from './breadcrumb'
import { Options } from './options'
import { TransportData } from './transportData'
import { BehaviorTracker, sanitizeTrackPayload } from './behavior'
import { SessionManager } from './session'
import { browserRuntime, normalizeRuntime } from './runtime'
import {
  addBreadcrumbToClient,
  captureExceptionToClient,
  captureMessageToClient,
  logToClient,
  type CaptureHint,
  type ManualBreadcrumb,
} from './external'
import { logger, setPrivacyMaskEnabled } from '@simple-monitor/utils'
import { LIMITS } from '@simple-monitor/protocol'
import { EXTRA_LIMITS, snapshotRecord } from './structuredData'

/** flush() 的默认等待上限：盖住完整退避阶梯（0.5s + 1s + 2s），请求快速失败时约 4 秒内出结果 */
const FLUSH_TIMEOUT_MS = 5000

export class MonitorClient {
  /** 事件总线：采集器 trigger，处理器 subscribe */
  readonly registry = new HandlerRegistry()
  /** 静默开关表 */
  readonly flags = new SilentFlags()
  /** 用户行为面包屑栈 */
  readonly breadcrumb = new Breadcrumb()
  /** 配置中心 */
  readonly options = new Options()
  /** 会话与用户标识 */
  readonly session = new SessionManager()
  /**
   * SPA 路由视图标识（M3）：browser 的路由采集在捕获时刻更新，
   * 错误/性能数据用它做「哪个路由页」归因。初始为空，setupReplace 时写入当前路由。
   */
  viewId: string = ''
  /** 上报引擎（依赖 breadcrumb/options/session 注入） */
  readonly transport: TransportData
  /** 行为域追踪器（M7 ADR-8）：独立信封组 + 按域采样 + 防风暴 */
  readonly behavior: BehaviorTracker

  /** init 是否已成功执行（幂等依据） */
  private initialized = false
  private destroyed = false
  /** 业务用户身份（setUser，S1）：随信封 context.user 上报 */
  private user?: MonitorUser
  /** 自由标签（setTag，S1）：随信封 context.tags 上报 */
  private tags: Record<string, string> = {}
  /** 命名的附加上下文（setContext，E-03）：随信封 context.extra 上报；值是调用时刻的 JSON 快照 */
  private extra: Record<string, Record<string, unknown>> = {}
  /** consent 授予状态（S1）：requireConsent=true 时未授予前行为/性能/API 域静默 */
  private consentGranted = false
  /** 运行时适配（E-01）：首次 init 定下来，之前与不注入时都是浏览器实现 */
  private runtime: RuntimeAdapter = browserRuntime

  constructor() {
    this.transport = new TransportData({
      breadcrumb: this.breadcrumb,
      options: this.options,
      session: this.session,
      getViewId: () => this.viewId,
      getUser: () => this.user,
      getTags: () => this.tags,
      getExtra: () => this.extra,
      isConsentGranted: () => !this.options.requireConsent || this.consentGranted,
      getRuntime: () => this.runtime,
      getTransportOptions: () => this.options.transportOptions,
    })
    this.behavior = new BehaviorTracker({
      isConsentGranted: () => !this.options.requireConsent || this.consentGranted,
      isDisabled: () => this.options.disabled,
      getDsn: () => this.transport.trackDsn,
      getRuntime: () => this.runtime,
      getTransportOptions: () => this.options.transportOptions,
      // 与错误/性能信封共用同一个基座（H-07）：trackerId 钩子、page 清洗、SDK 版本、用户身份
      // 只有一处口径，两条通道不会再各自漂
      getContext: () => this.transport.envelopeBase(),
      getSessionId: () => this.session.getSessionId(),
      getTrackSampleRate: () => this.options.trackSampleRate,
      getApiSampleRate: () => this.options.apiSampleRate,
      getTags: () => this.tags,
      // 行为通道的丢弃记到 transport 的账本上：两条通道一本账，随下一个组装的信封上报（H-02）
      recordDrop: (kind, reason, count) => this.transport.recordDrop(kind, reason, count),
    })
  }

  /**
   * 初始化客户端。校验失败（缺 dsn/apikey）返回 false 且不做任何绑定；
   * 重复调用直接返回 true（幂等，不重复绑定配置）。
   */
  init(options: InitOptions = {}): boolean {
    if (this.destroyed) {
      logger.error('MonitorClient 已销毁，无法重新 init；请创建新实例')
      return false
    }
    if (this.initialized) {
      logger.warn('MonitorClient 已初始化，重复 init() 已忽略')
      return true
    }
    if (!options.dsn || !options.apikey) {
      logger.error('初始化失败：dsn 与 apikey 为必填项，请在 init 中传入')
      return false
    }
    this.flags.bindOptions(options)
    // 隐私底线全局统一（utils 模块级开关）：默认开，显式传 false 才关
    setPrivacyMaskEnabled(options.enablePrivacyMask !== false)
    this.breadcrumb.bindOptions(options)
    logger.bindOptions(options.debug)
    this.transport.bindOptions(options)
    this.options.bindOptions(options)
    // 运行时适配只在首次 init 定（重复 init 上面已经挡住）：两条通道换到它上面，
    // 联网信号与离线存储跟着换；缺省适配订阅的监听在换的时候摘掉
    if (options.runtime) {
      this.runtime = normalizeRuntime(options.runtime)
      this.transport.useRuntime()
      this.behavior.useRuntime()
    }
    this.transport.bindLifecycle()
    this.initialized = true
    return true
  }

  /** 上报一条数据（错误 / 性能 / 行为），走 client 自己的上报引擎 */
  async send(data: ReportDataType | any): Promise<void> {
    return this.transport.send(data)
  }

  /**
   * 立即发出两个通道（错误/性能、行为/API）的全部缓冲，不等 5 秒定时 / 10 条阈值。
   * 返回 true：调用时刻缓冲里的事件都已处理完，且没有发送失败——拿到 2xx，或被发送前钩子
   * 主动取消（取消是配置意图，不算失败）；缓冲为空也是 true。
   * 返回 false：网络错误 / 5xx 重试耗尽（事件已进离线缓存，下次页面加载或网络恢复时重放）、
   * 服务端 4xx 拒绝、信封组装失败，或超过 timeout 还没发完。
   *
   * 超时只是不再等：在途请求与后台重试照常进行，不会因为返回而中断。离线缓存里的旧信封
   * 不在这里重放。timeoutMs 传 0 表示一直等到发完为止。
   */
  flush(timeoutMs: number = FLUSH_TIMEOUT_MS): Promise<boolean> {
    if (this.destroyed) return Promise.resolve(false)
    const done = Promise.all([this.transport.flush(), this.behavior.flush()]).then(
      ([errors, behavior]) => errors && behavior
    )
    if (!(timeoutMs > 0)) return done
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs)
      done.then((ok) => {
        clearTimeout(timer)
        resolve(ok)
      })
    })
  }

  /**
   * 代码埋点（M7 ADR-8）：上报一条 track 事件（kind: behavior / behaviorType: track / from: api）
   * @param name 埋点名（≤128 字符）
   * @param props 埋点属性（键数 ≤32、序列化 ≤2KB，超限丢弃）
   */
  track(name: string, props?: Record<string, unknown>): void {
    const sanitized = sanitizeTrackPayload(name, props)
    if (!sanitized.name) return
    this.behavior.sendBehavior({
      behaviorType: 'track',
      name: sanitized.name,
      props: sanitized.props,
      from: 'api',
    })
  }

  /**
   * 代码测速（M7 ADR-8）：time(name) 返回 end 函数，调用时上报 track 事件（props.durationMs）。
   * duration 非有限数/负数/超 24h 静默丢弃（防风暴纪律）。
   */
  time(name: string): () => void {
    const start = Date.now()
    return () => {
      const durationMs = Date.now() - start
      if (!Number.isFinite(durationMs) || durationMs < 0 || durationMs > 24 * 3600 * 1000) return
      this.track(name, { durationMs })
    }
  }

  /** 设置某类事件的静默开关 */
  setSilent(type: string, silent: boolean): void {
    this.flags.set(type, silent)
  }

  /** 查询某类事件是否静默 */
  isSilent(type: string): boolean {
    return this.flags.isSilent(type)
  }

  /** 手动上报日志（external.log 的实例方法形态） */
  log(options: LogTypes): void {
    logToClient(options, this)
  }

  /**
   * 手动捕获异常（S1）：Error → 提取堆栈；非 Error → 字符串化。
   * 手动捕获不受 ignoreErrors/allowUrls/denyUrls 过滤（显式调用是明确意图）。
   */
  captureException(exception: unknown, hint?: CaptureHint): void {
    captureExceptionToClient(exception, hint, this)
  }

  /** 手动上报一条消息（S1）：level 缺省 Warning */
  captureMessage(message: string, hint?: CaptureHint): void {
    captureMessageToClient(message, hint, this)
  }

  /**
   * 设置业务用户身份（S1）：随后续全部信封 context.user 上报；
   * 传 null 清除（如登出）。值截断 128 字符（context 字段口径）。
   */
  setUser(user: MonitorUser | null): void {
    if (user === null) {
      this.user = undefined
      return
    }
    if (user === null || typeof user !== 'object') {
      logger.warn('setUser 期望对象或 null，已忽略')
      return
    }
    const clean: MonitorUser = {}
    for (const key of ['id', 'username', 'email'] as const) {
      const v = user[key]
      if (typeof v === 'string' && v.length > 0) clean[key] = v.slice(0, 128)
    }
    this.user = clean
  }

  /** 设置自由标签（S1）：随信封 context.tags 上报；值截断 128 字符 */
  setTag(key: string, value: string | number | boolean): void {
    if (typeof key !== 'string' || key.length === 0) {
      logger.warn('setTag key 必须为非空字符串，已忽略')
      return
    }
    this.tags[key.slice(0, 64)] = String(value).slice(0, 128)
  }

  /**
   * 设置命名的附加上下文（E-03）：随后续全部信封的 context.extra[name] 上报。值是调用时刻的 JSON 快照，
   * 不合规的不收并告警（上限见 LIMITS）；命名上下文满员后拒绝新项，替换已有的名字不受限。传 null 删掉这个名字。
   */
  setContext(name: string, value: Record<string, unknown> | null): void {
    if (typeof name !== 'string' || name.trim() === '') {
      logger.warn('setContext 的 name 必须是非空字符串，已忽略')
      return
    }
    const key = name.slice(0, 64)
    if (value === null) {
      delete this.extra[key]
      return
    }
    const snapshot = snapshotRecord(value, EXTRA_LIMITS, 'setContext 的值 ')
    if (!snapshot) return
    if (!(key in this.extra) && Object.keys(this.extra).length >= LIMITS.maxContextEntries) {
      logger.warn(`setContext 的命名上下文最多 ${LIMITS.maxContextEntries} 个，已忽略新项`)
      return
    }
    this.extra[key] = snapshot
  }

  /**
   * 清空全部附加上下文（E-03）。不动 user 与 tags——它们各有自己的生命周期，登出时配合 setUser(null)。
   */
  clearContext(): void {
    this.extra = {}
  }

  /**
   * 手动面包屑（D-09）：进用户行为栈，随下一个错误事件的 breadcrumbs 上报。
   * 入参与限值见 ManualBreadcrumb；beforePushBreadcrumb 钩子与环形上限同样生效。
   */
  addBreadcrumb(crumb: ManualBreadcrumb): void {
    addBreadcrumbToClient(crumb, this)
  }

  /** 设置 consent 授予状态（S1）：授予后行为/性能/API 域恢复采集 */
  setConsent(granted: boolean): void {
    this.consentGranted = !!granted
  }

  /**
   * 停止客户端：停止上报、清空总线注册、清空面包屑与开关，摘掉离场监听。
   * 原生包装不还原，解绑见 browser 的 destroy()。
   */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.options.disabled = true
    this.registry.clear()
    this.breadcrumb.clear()
    this.flags.clear()
    this.extra = {}
    // 停掉两个发送器：缓冲、在途重试、离线重放、online 监听一并了结——销毁后不再有任何发送行为
    this.transport.destroy()
    this.behavior.destroy()
  }
}
