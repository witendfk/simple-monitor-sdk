/**
 * 手动上报 API
 * 提供给业务方的主动监控接口，允许开发者手动上报错误和日志
 */

import { ErrorTypes, BreadCrumbTypes, Severity, SeverityUtils } from '@simple-monitor/types'
import type { LogTypes, IBreadcrumb, MonitorUser, SeverityLevel } from '@simple-monitor/types'
import {
  isError,
  extractErrorStack,
  getLocationHref,
  getTimestamp,
  unknownToString,
  isWxMiniEnv,
  getCurrentRoute,
} from '@simple-monitor/utils'
import type { MonitorClient } from './client'
import { getDefaultMonitorClient } from './global'
import { markManualCapture } from './manualCapture'

/** captureException/captureMessage 的可选提示（S1）：level 缺省 'warning'，tag 进 customTag */
export interface CaptureHint {
  /** 字符串字面量（SeverityLevel）——业务面零运行时枚举依赖 */
  level?: SeverityLevel
  tag?: string
  /**
   * 业务有没有真正处理这个异常（H-06）。缺省 true：手动上报是业务自己决定要报的。
   * 接住了但只是吞掉 / 降级时传 false，接收端才分得清「已处理的记录」和「漏出去的异常」。
   */
  handled?: boolean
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
  // 来源标记（H-06）：手动上报缺省按业务已处理，没真正处理的由 hint 如实声明
  error.mechanism = 'manual'
  error.handled = hint?.handled ?? true
  sendManual(error, exception, client)
}

/** 手动上报一条消息（S1）：LOG_ERROR 通道，level 缺省 Warning */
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
