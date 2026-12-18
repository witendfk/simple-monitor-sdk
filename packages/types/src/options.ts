import { BreadcrumbPushData, IBreadcrumb } from './breadcrumb'
import type { RuntimeAdapter, TransportOptions } from './runtime'
import type { TransportEnvelope } from '@simple-monitor/protocol'
import { TransportDataType } from './transportData'
type CANCEL = null | undefined | boolean

export interface InitOptions
  extends SilentEventTypes, HooksTypes, WxSilentEventTypes, BrowserHooksTypes {
  dsn?: string
  disabled?: boolean
  apikey?: string
  debug?: boolean
  enableTraceId?: boolean
  includeHttpUrlTraceIdRegExp?: RegExp
  traceIdFieldName?: string
  filterXhrUrlRegExp?: RegExp
  maxBreadcrumbs?: number
  throttleDelayTime?: number
  trackDsn?: string
  maxDuplicateCount?: number
  /** 隐私脱敏开关（默认开）：遮蔽手机号/身份证/卡号/凭证，作用于 DOM 文本/console/HTTP body 三入口 */
  enablePrivacyMask?: boolean
  /** 发版标识（如 'v1.2.3'）：发版关联/回归检测的核心维度 */
  release?: string
  /** 环境标识：production / staging / dev */
  env?: string
  /** 性能数据采样率 0~1（默认 1；错误始终 100% 上报） */
  sampleRate?: number
  /** 行为域采样率（PV/停留/曝光/埋点），默认 1（错误不受影响）——M7 ADR-8 */
  trackSampleRate?: number
  /** 成功请求明细（kind api）采样率，默认 0.1（体量大头）——M7 ADR-8 */
  apiSampleRate?: number
  /** 性能采集开关（默认开，false 关闭 web-performance 采集） */
  performance?: boolean
  /** 慢资源判定阈值 ms（默认 300），透传给 web-performance RT */
  resourceThreshold?: number
  /** 慢资源 Top-N（默认 10），透传给 web-performance RT */
  resourceTopN?: number
  /** 标准错误过滤：message 命中任一条（字符串子串或正则）即丢弃自动采集的错误（S1；手动 capture 不受控） */
  ignoreErrors?: (string | RegExp)[]
  /** 标准错误过滤：设置后，堆栈帧 URL 均不命中的错误丢弃（S1） */
  allowUrls?: (string | RegExp)[]
  /** 标准错误过滤：任一堆栈帧 URL 命中即丢弃（优先级高于 allowUrls，S1） */
  denyUrls?: (string | RegExp)[]
  /**
   * 帧的业务代码标记（E-04）：堆栈每一帧上报时带 `inApp`（是不是业务代码），SDK 去重键与服务端分组指纹
   * 都按「第一个业务帧」定位——库里抛出的错误归到调用它的业务代码上。规则是子串或正则，按改写后的帧 URL 匹配；
   * 没命中这两个的用缺省表（`node_modules/`、浏览器扩展、SDK 自身的包名 `@simple-monitor/` 不是业务代码，其余是）
   *  - inAppInclude: 命中的算业务代码（比如放在 node_modules 里的自家包），优先于缺省表
   *  - inAppExclude: 命中的不算业务代码（比如自家域名下的第三方脚本），优先于 inAppInclude
   */
  inAppInclude?: (string | RegExp)[]
  inAppExclude?: (string | RegExp)[]
  /**
   * 帧地址改写（E-04）：按顺序试，第一条 `match` 命中的规则改写帧 URL（`replace` 支持 `$1` 捕获组），
   * 之后才判定 inApp 并上报。用来让上报的帧地址与上传 SourceMap 时登记的地址对上（服务端按精确或后缀匹配）
   */
  rewriteFrames?: Array<{ match: string | RegExp; replace: string }>
  /**
   * 关闭默认噪声忽略表（默认 false，即默认表生效）。默认表拦下 ResizeObserver loop 两类消息与
   * 顶层帧来自浏览器扩展的自动采集错误，与 ignoreErrors 合并生效；被拦下的计入丢弃账本（D-08）
   */
  disableDefaultIgnores?: boolean
  /** consent 门控：开启后未 setConsent(true) 前只发送错误域，行为/性能/API 域静默不采（S1） */
  requireConsent?: boolean
  /**
   * 行为埋点域开关（默认全关——采集决定权在接入方，量由接入方负责）：
   *  - pageView: true 自动采集 PV（首次加载 + 路由变更，含来源归因）
   *  - dwell: true 自动结算停留时长
   *  - click: true 全埋点点击——每次点击产出一条独立的 click 行为事件（目标选择器 / 标签名 /
   *    脱敏截断后的文本 / 链接目标），与点击面包屑、data-track、track() 并存、互不替代；
   *    采样与预算走行为通道（trackSampleRate 按会话、单会话 500 条）
   *  - clickIgnoreSelectors: 点击黑名单（CSS 选择器）——点击目标或其祖先命中即不采，计入丢弃账本；
   *    非字符串与空串在绑定时丢弃
   *  手动形态：trackPageView()（SPA 在 router 钩子里自己调，时机完全由接入方掌握）；
   *  曝光/代码埋点本就是声明式/显式调用，不受此开关影响。
   */
  behavior?: {
    pageView?: boolean
    dwell?: boolean
    click?: boolean
    clickIgnoreSelectors?: string[]
  }
  /**
   * 运行时适配（E-01）：SDK 对宿主环境的全部依赖（发请求 / 离场发送 / 离线存储 / 生命周期信号）。
   * 只在首次 init 生效；不传或缺少的成员用浏览器实现。小程序、Web Worker 等环境的注入口，
   * 形状见 RuntimeAdapter
   */
  runtime?: RuntimeAdapter
  /** 上报请求的请求选项（E-02）：自定义请求头（静态或每次发送前求值）与 withCredentials，见 TransportOptions */
  transportOptions?: TransportOptions
}

/** 业务用户身份（setUser；随信封 context.user 上报，S1） */
export interface MonitorUser {
  id?: string
  username?: string
  email?: string
}

export interface HooksTypes {
  configReportXhr?(xhr: XMLHttpRequest, reportData: TransportDataType | any): void

  /** wx.request 上报通道配置（wx 环境使用；configReportWxRequest 保留，其余 wx 生命周期钩子已随死配置清理移除） */
  configReportWxRequest?(event: TransportDataType | any): unknown

  beforeDataReport?(
    event: TransportDataType
  ): Promise<TransportDataType | null | CANCEL> | TransportDataType | any | CANCEL | null
  /**
   *
   * 钩子函数，每次发送前都会调用
   * @param {TransportDataType} event 上报的数据格式
   * @param {string} url 上报到服务端的地址
   * @returns {string} 返回空时不上报
   * @memberof HooksTypes
   */
  /** 上报 URL 钩子：实参为协议信封（M2 批量化后 TransportDataType 仅作历史兼容命名）——返回 falsy 取消发送 */
  configReportUrl?(event: TransportEnvelope, url: string): string | false | void

  beforePushBreadcrumb?(
    breadcrumb: IBreadcrumb,
    hint: BreadcrumbPushData
  ): BreadcrumbPushData | CANCEL

  backTrackerId?(): string | number
}

export interface SilentEventTypes {
  silentXhr?: boolean
  silentFetch?: boolean
  silentConsole?: boolean
  silentDom?: boolean
  silentHistory?: boolean
  silentError?: boolean
  /** 资源加载错误独立开关（旧版被 silentError 连带静默且无法单独控制） */
  silentResource?: boolean
  silentUnhandledrejection?: boolean
  silentVue?: boolean
}

export interface WxSilentEventTypes {
  silentWxOnError?: boolean
  silentWxOnPageNotFound?: boolean
  silentWxOnShareAppMessage?: boolean
}

export type IWxPageInstance = WechatMiniprogram.Page.Instance<WechatMiniprogram.IAnyObject>

export interface BrowserHooksTypes {
  onRouteChange?: (from: string, to: string) => unknown
}
