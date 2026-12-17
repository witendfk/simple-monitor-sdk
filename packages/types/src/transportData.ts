import { BreadcrumbPushData } from './breadcrumb'
import { DeviceInfo } from './device'
import { ErrorData } from './error'
import { InitOptions } from './options'

// 权限信息
export interface AuthInfo {
  apikey?: string
  sdkVersion: string
  sdkName: string
  trackerId: string
  /** 会话标识（sessionStorage 级，M2） */
  sessionId?: string
  /** 发版标识（M2） */
  release?: string
  /** 环境标识（M2） */
  env?: string
}

export interface TransportDataType {
  authInfo: AuthInfo
  breadcrumb?: BreadcrumbPushData[]
  data?: FinalReportType
  deviceInfo?: DeviceInfo
}

export type FinalReportType = ReportDataType | PerformanceReportData

/**
 * 错误的捕获机制（H-06，wire 上是 error.mechanism）：
 * manual（手动上报）/ onerror / onunhandledrejection（全局处理器）/ resource（资源加载失败）/
 * http（请求失败）/ vue / react（框架错误处理器）
 */
export type ErrorMechanism =
  | 'manual'
  | 'onerror'
  | 'onunhandledrejection'
  | 'resource'
  | 'http'
  | 'vue'
  | 'react'

/**
 * 错误链的一层（D-01，wire 上是 error.causes）：外层错误的 cause。
 * cause 是 Error 时带 name 与解析好的堆栈帧；不是 Error 时只有 message（字符串化）。
 */
export interface ErrorCauseData {
  message: string
  name?: string
  stack?: any[]
}

/**
 * 手动上报的事件级上下文（D-09，wire 上是 error.extra / error.tags / error.fingerprint）：
 * captureException / captureMessage / log 的入参都带上这三项。上 wire 前做 JSON 快照并受限值约束。
 */
export interface EventContext {
  /** 结构化数据：调用时刻的 JSON 快照（带抛错 getter 的属性跳过；序列化不了或超限就不带，事件照发） */
  extra?: Record<string, unknown>
  /** 这条事件自己的标签。与信封级 context.tags 分开放——一个信封最多装 10 条事件，并进去会串到别的事件上 */
  tags?: Record<string, string | number | boolean>
  /** 自定义分组键：带上它时服务端指纹取 hash('custom|' + fingerprint)，SDK 的流量去重键不变 */
  fingerprint?: string
}

export interface ReportDataType {
  type?: string
  message?: string
  url: string
  name?: string
  stack?: any
  time?: number
  errorId?: number
  level: string
  // ajax
  elapsedTime?: number
  request?: {
    httpType?: string
    traceId?: string
    method: string
    url: string
    data: any
  }
  response?: {
    status: number
    data: string
  }
  // vue
  componentName?: string
  propsData?: any
  customTag?: string
  /** SPA 路由视图标识（采集时刻打标，M3） */
  viewId?: string
  /** 怎么被捕获的（H-06） */
  mechanism?: ErrorMechanism
  /** 业务有没有处理它：手动上报缺省 true，全局错误处理器与框架错误处理器为 false；非异常类错误不带 */
  handled?: boolean
  /** 错误链（D-01）：由外到内，cause 链上每一层一项；没有 cause 时不带 */
  causes?: ErrorCauseData[]
  /** 事件级上下文（D-09）：已做快照与限值的 extra；只有手动上报带 */
  extra?: Record<string, unknown>
  /** 事件级标签（D-09）：键 ≤64、值 ≤128 字符；只有手动上报带 */
  tags?: Record<string, string>
  /** 自定义分组键（D-09）：≤128 字符；只有手动上报带 */
  fingerprint?: string
}

export function isReportDataType(data: FinalReportType): data is ReportDataType {
  return !(data as PerformanceReportData).eventType
}

/**
 * 上报数据类型 (新版)
 */
export type ReportData = ErrorReportData | PerformanceReportData | BehaviorReportData

/**
 * 错误上报数据
 */
export interface ErrorReportData {
  /** 事件类型标识 */
  eventType: 'error'

  /** 错误详情 */
  errorInfo: ErrorData
}

/**
 * 性能上报数据 (指标定义在 web-performance 包)
 */
export interface PerformanceReportData {
  /** 事件类型标识 */
  eventType: 'performance'

  /** 性能指标（值可为数值或结构化对象，如 RT 慢资源列表、NavigationTiming 瀑布） */
  metrics: Record<string, unknown>

  /** 这批指标定稿时刻的路由视图（SPA 软导航归因，D-04）：一个性能事件一个视图；没有视图来源时不带 */
  viewId?: string
}

/**
 * 行为上报数据
 */
export interface BehaviorReportData {
  /** 事件类型标识 */
  eventType: 'behavior'

  /** 行为数据 */
  behavior: Record<string, unknown>
}

/**
 * 判断是否为性能上报数据（eventType: 'performance'）。
 * 性能数据走 trackDsn、不生成 errorId（不去重），所以必须在 isReportDataType 之前判断——
 * 否则性能（无 actionType/isTrackData）会被 isReportDataType 误判为 error 走去重。
 */
export function isPerformanceData(data: FinalReportType): data is PerformanceReportData {
  return (data as PerformanceReportData).eventType === 'performance'
}

/**
 * TransportData 接口（类型定义）
 */
export interface ITransportData {
  queue: any
  beforeDataReport: unknown
  backTrackerId: unknown
  configReportXhr: unknown
  configReportUrl: unknown
  configReportWxRequest: unknown
  apikey: string
  errorDsn: string
  trackDsn: string

  send(data: any): Promise<void>
  bindOptions(options: InitOptions): void
  isSdkTransportUrl(targetUrl: string): boolean
}
