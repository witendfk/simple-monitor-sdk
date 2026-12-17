/**
 * 手动上报 API
 * 提供给业务方的主动监控接口，允许开发者手动上报错误和日志
 */

import { ErrorTypes, BreadCrumbTypes, Severity, SeverityUtils } from '@simple-monitor/types'
import type {
  LogTypes,
  IBreadcrumb,
  MonitorUser,
  SeverityLevel,
  EventContext,
  BreadcrumbPushData,
} from '@simple-monitor/types'
import {
  isError,
  extractErrorStack,
  getLocationHref,
  getTimestamp,
  unknownToString,
  isWxMiniEnv,
  getCurrentRoute,
  logger,
} from '@simple-monitor/utils'
import { LIMITS } from '@simple-monitor/protocol'
import type { MonitorClient } from './client'
import { getDefaultMonitorClient } from './global'
import { markManualCapture } from './manualCapture'
import { EXTRA_LIMITS, sanitizeFingerprint, sanitizeTags, snapshotRecord } from './structuredData'

/**
 * captureException / captureMessage 的可选提示（S1）：level 缺省 'warning'，tag 进 customTag。
 * 事件级上下文 extra / tags / fingerprint 见 EventContext（D-09）。
 */
export interface CaptureHint extends EventContext {
  /** 字符串字面量（SeverityLevel）——业务面零运行时枚举依赖 */
  level?: SeverityLevel
  tag?: string
  /**
   * 业务有没有真正处理这个异常（H-06）。缺省 true：手动上报是业务自己决定要报的。
   * 接住了但只是吞掉 / 降级时传 false，接收端才分得清「已处理的记录」和「漏出去的异常」。
   */
  handled?: boolean
}

/** 手动面包屑的入参（addBreadcrumb，D-09） */
export interface ManualBreadcrumb {
  /** 这条面包屑说了什么（非空字符串） */
  message: string
  /** 分类，缺省 'manual' */
  category?: string
  /** 级别，缺省 'info' */
  level?: SeverityLevel
  /** 结构化附注：调用时刻的 JSON 快照（上限与 extra 相同）；序列化不了就不带 */
  data?: Record<string, unknown>
}

/** 事件级上下文的快照与限值（D-09）：三者各自独立，一个不合规不影响其余 */
function attachEventContext(error: Record<string, unknown>, context: EventContext): void {
  if (context.extra !== undefined) {
    const extra = snapshotRecord(context.extra, EXTRA_LIMITS, 'extra')
    if (extra) error.extra = extra
  }
  if (context.tags !== undefined) {
    const tags = sanitizeTags(context.tags, LIMITS.maxEventTags)
    if (tags) error.tags = tags
  }
  const fingerprint = sanitizeFingerprint(context.fingerprint)
  if (fingerprint) error.fingerprint = fingerprint
}

/**
 * 手动捕获异常（S1）：Error → extractErrorStack 提取堆栈；非 Error → 字符串化。
 * 标记 manual 后不受 ignoreErrors/allowUrls/denyUrls 过滤。
 */
export function captureExceptionToClient(
  exception: unknown,
  hint: CaptureHint | undefined,
  client: MonitorClient
): void {
  const level = (hint?.level ?? Severity.Warning) as Severity
  let error: Record<string, unknown>
  if (isError(exception)) {
    // utils/isError 非类型守卫，这里显式收窄
    const err = exception as Error
    const parsed = extractErrorStack(err, level)
    error = {
      ...(parsed ?? {}),
      type: ErrorTypes.JAVASCRIPT_ERROR,
      name: err.name || 'captureException',
      message: err.message || unknownToString(exception),
    }
  } else {
    error = {
      type: ErrorTypes.JAVASCRIPT_ERROR,
      name: 'captureException',
      level,
      message: unknownToString(exception),
      time: getTimestamp(),
      url: isWxMiniEnv ? getCurrentRoute() : getLocationHref(),
    }
  }
  if (hint?.tag) error.customTag = String(hint.tag)
  if (hint) attachEventContext(error, hint)
  // 来源标记（H-06）：手动上报缺省按业务已处理，没真正处理的由 hint 如实声明
  error.mechanism = 'manual'
  error.handled = hint?.handled ?? true
  sendManual(error, exception, client)
}

/** 手动上报一条消息（S1）：LOG_ERROR 通道，level 缺省 Warning；事件级上下文同样生效（D-09） */
export function captureMessageToClient(
  message: string,
  hint: CaptureHint | undefined,
  client: MonitorClient
): void {
  logToClient(
    {
      message,
      level: hint?.level ?? Severity.Warning,
      tag: hint?.tag ?? '',
      type: ErrorTypes.LOG_ERROR,
      extra: hint?.extra,
      tags: hint?.tags,
      fingerprint: hint?.fingerprint,
    },
    client
  )
}

/** 手动上报公共尾：manual 标记 + 面包屑 + send（错误对象一并标记，过滤旁路覆盖整条数据链） */
function sendManual(error: Record<string, unknown>, raw: unknown, client: MonitorClient): void {
  markManualCapture(error)
  if (raw !== null && typeof raw === 'object') markManualCapture(raw as object)
  const breadcrumb: IBreadcrumb = client.breadcrumb
  breadcrumb.push({
    type: BreadCrumbTypes.CUSTOMER,
    category: breadcrumb.getCategory(BreadCrumbTypes.CUSTOMER),
    data: String(error.message ?? '').slice(0, 128),
    level: SeverityUtils.fromString(String(error.level ?? Severity.Warning)),
  })
  void client.send(error as never)
}

/**
 * 将一条手动日志写入指定 client（面包屑 + send）
 */
export function logToClient(
  {
    message = 'emptyMsg',
    tag = '',
    level = Severity.Critical,
    ex = '',
    type = ErrorTypes.LOG_ERROR,
    extra,
    tags,
    fingerprint,
  }: LogTypes,
  client: MonitorClient
): void {
  // 如果是 Error 对象，提取堆栈信息
  let errorInfo: any = {}
  if (isError(ex)) {
    // SeverityLevel 与 Severity 的 wire 值一一对应（SeverityLevel = `${Severity}`），此处收窄安全
    const stackResult = extractErrorStack(ex, level as Severity)
    if (stackResult) {
      errorInfo = stackResult
    }
  }

  // 组装错误数据（手动日志同样带来源标记：manual / 已处理，H-06）
  const error = {
    type,
    level,
    message: unknownToString(message),
    name: 'Monitor.log',
    customTag: unknownToString(tag),
    time: getTimestamp(),
    url: isWxMiniEnv ? getCurrentRoute() : getLocationHref(),
    mechanism: 'manual',
    handled: true,
    ...errorInfo,
  }
  // 事件级上下文（D-09）
  attachEventContext(error, { extra, tags, fingerprint })

  // 添加到用户行为栈
  const breadcrumb: IBreadcrumb = client.breadcrumb
  breadcrumb.push({
    type: BreadCrumbTypes.CUSTOMER,
    category: breadcrumb.getCategory(BreadCrumbTypes.CUSTOMER),
    data: message,
    level: SeverityUtils.fromString(level.toString()),
  })

  // 发送到服务端
  client.send(error)
}

/**
 * 手动上报日志（默认 client 的便捷入口）
 */
export function log(options: LogTypes): void {
  logToClient(options, getDefaultMonitorClient())
}

/** 手动捕获异常（默认 client 便捷入口，S1） */
export function captureException(exception: unknown, hint?: CaptureHint): void {
  captureExceptionToClient(exception, hint, getDefaultMonitorClient())
}

/** 手动上报消息（默认 client 便捷入口，S1） */
export function captureMessage(message: string, hint?: CaptureHint): void {
  captureMessageToClient(message, hint, getDefaultMonitorClient())
}

/** 设置业务用户身份（默认 client 便捷入口，S1） */
export function setUser(user: MonitorUser | null): void {
  getDefaultMonitorClient().setUser(user)
}

/** 设置自由标签（默认 client 便捷入口，S1） */
export function setTag(key: string, value: string | number | boolean): void {
  getDefaultMonitorClient().setTag(key, value)
}

/** 设置 consent 授予状态（默认 client 便捷入口，S1） */
export function setConsent(granted: boolean): void {
  getDefaultMonitorClient().setConsent(granted)
}

/** 设置命名的附加上下文（默认 client 便捷入口，E-03）；语义见 MonitorClient.setContext */
export function setContext(name: string, value: Record<string, unknown> | null): void {
  getDefaultMonitorClient().setContext(name, value)
}

/** 清空全部附加上下文（默认 client 便捷入口，E-03） */
export function clearContext(): void {
  getDefaultMonitorClient().clearContext()
}

/**
 * 手动面包屑（D-09）：wire 形态 `{ type: 'Customer', category, data: { …, message }, level }`——
 * data 里带 message，读的人不用区分字符串型和对象型 data。beforePushBreadcrumb 钩子与环形上限同样生效。
 */
export function addBreadcrumbToClient(crumb: ManualBreadcrumb, client: MonitorClient): void {
  if (!crumb || typeof crumb.message !== 'string' || crumb.message.trim() === '') {
    logger.warn('addBreadcrumb 需要非空的 message，已忽略')
    return
  }
  // data 是业务对象：入栈前做快照与限值（内存有界），读 getter 抛错不外抛
  const data =
    crumb.data === undefined
      ? undefined
      : snapshotRecord(crumb.data, EXTRA_LIMITS, 'addBreadcrumb 的 data ')
  const breadcrumb: IBreadcrumb = client.breadcrumb
  const entry: BreadcrumbPushData = {
    type: BreadCrumbTypes.CUSTOMER,
    category: String(crumb.category ?? 'manual').slice(0, 64),
    data: { ...data, message: crumb.message.slice(0, LIMITS.breadcrumbData) },
    level: SeverityUtils.fromString(crumb.level ?? Severity.Info),
  }
  breadcrumb.push(entry)
}

/** 手动面包屑（默认 client 便捷入口，D-09） */
export function addBreadcrumb(crumb: ManualBreadcrumb): void {
  addBreadcrumbToClient(crumb, getDefaultMonitorClient())
}

/** 代码埋点（默认 client 便捷入口）：上报一条 track 事件 */
export function track(name: string, props?: Record<string, unknown>): void {
  getDefaultMonitorClient().track(name, props)
}

/** 代码测速（默认 client 便捷入口）：返回 end 函数，调用时上报 track 事件（props.durationMs） */
export function time(name: string): () => void {
  return getDefaultMonitorClient().time(name)
}

/**
 * 立即发出缓冲（默认 client 便捷入口），返回是否都被服务端确认。语义见 MonitorClient.flush。
 * 这些默认 client 入口都在调用时才取实例：导入本包不创建任何东西。
 */
export function flush(timeoutMs?: number): Promise<boolean> {
  return getDefaultMonitorClient().flush(timeoutMs)
}
