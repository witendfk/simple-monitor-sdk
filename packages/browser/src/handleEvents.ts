/**
 * 事件处理器（handleEvents）
 *
 * 每个 handler 通过 client.registry 注册一条「订阅 + transform + send」的同质逻辑。
 * 只暴露处理入口，不直接绑定原生 API——那是 replace.ts 的职责。
 *
 * M1：全部 handler 接收 client（静默开关 / 面包屑 / 上报 / filterXhrUrlRegExp 均从实例读），
 * 显式注册 id 保证幂等（ADR-1 / 总纲 §3.3）。
 */

import { EventTypes, ErrorTypes, Severity, BreadCrumbTypes, HttpTypes } from '@simple-monitor/types'
import { extractErrorStack, getTimestamp } from '@simple-monitor/utils'
import {
  resourceTransform,
  httpTransform,
  handleConsole,
  matchesPattern,
} from '@simple-monitor/core'
import type { MonitorClient } from '@simple-monitor/core'
import type { ResourceErrorTarget, MonitorHttp } from '@simple-monitor/types'
import { viewIdFromUrl } from './viewId'
import { trackPageViewInternal } from './behaviors'

/**
 * 预采集回放（L-05）经同一条总线分发：载荷包一层，带上错误真正发生的时刻。
 * 时间戳默认在处理时刻取；回放不覆盖的话，init 之前的错误全被记成 init 那一刻。
 */
export interface ReplayEnvelope<T = unknown> {
  replay: T
  time: number
}

export function replayEnvelope<T>(replay: T, time: number): ReplayEnvelope<T> {
  return { replay, time }
}

/** 拆出真实载荷与发生时刻；不是回放载荷就没有时刻 */
function unwrapReplay(data: unknown): { data: unknown; time?: number } {
  if (data && typeof data === 'object' && 'replay' in data) {
    const envelope = data as ReplayEnvelope
    return { data: envelope.replay, time: envelope.time }
  }
  return { data }
}

/**
 * 订阅 JS 运行时错误（window error 事件分流后的代码错误通道）
 */
export function handleError(client: MonitorClient): void {
  client.registry.subscribe({
    type: EventTypes.ERROR,
    id: 'browser.js-error',
    callback: (raw) => {
      const { data, time } = unwrapReplay(raw)
      if (client.isSilent(EventTypes.ERROR)) return

      // ErrorEvent 取它带的 error；没有（跨域脚本的 error 为 null、或直接分发原始抛出值）就用载荷本身
      const thrown =
        data && typeof data === 'object' && 'error' in data
          ? (data as { error?: unknown }).error
          : undefined
      const parsed = extractErrorStack(normalizeThrown(thrown || data), Severity.Normal)
      if (!parsed) return

      parsed.type = ErrorTypes.JAVASCRIPT_ERROR
      // 来源标记（H-06）：全局 error 事件收到的是没被业务接住的异常
      parsed.mechanism = 'onerror'
      parsed.handled = false
      // viewId 在捕获时刻打标：批量上报（5s 窗口）内的路由切换不影响错误归因（M3）
      parsed.viewId = client.viewId || undefined
      if (time !== undefined) parsed.time = time

      client.breadcrumb.push({
        type: BreadCrumbTypes.CODE_ERROR,
        category: client.breadcrumb.getCategory(BreadCrumbTypes.CODE_ERROR),
        data: parsed,
        level: Severity.Normal,
        time: parsed.time,
      })

      client.transport.send(parsed)
    },
  })
}

/**
 * 订阅资源加载错误（<img>/<script>/<link> 的 error 事件）。
 * 独立开关 silentResource（旧版被 silentError 连带静默且无法单独控制——已修复）。
 */
export function handleResourceError(client: MonitorClient): void {
  client.registry.subscribe({
    type: EventTypes.RESOURCE_ERROR_EVENT,
    id: 'browser.resource-error',
    callback: (raw) => {
      const { data, time } = unwrapReplay(raw)
      if (client.isSilent(EventTypes.RESOURCE_ERROR_EVENT)) return

      const parsed = resourceTransform(data as ResourceErrorTarget)
      // 资源加载失败不是异常：只标来源，不带 handled（H-06）
      parsed.mechanism = 'resource'
      parsed.viewId = client.viewId || undefined
      if (time !== undefined) parsed.time = time

      client.breadcrumb.push({
        type: BreadCrumbTypes.RESOURCE,
        category: client.breadcrumb.getCategory(BreadCrumbTypes.RESOURCE),
        data: parsed,
        level: Severity.Low,
        time: parsed.time,
      })

      client.transport.send(parsed)
    },
  })
}

/**
 * 订阅未捕获的 Promise rejection。
 */
export function handleUnhandledRejection(client: MonitorClient): void {
  client.registry.subscribe({
    type: EventTypes.UNHANDLEDREJECTION,
    id: 'browser.unhandledrejection',
    callback: (raw) => {
      const { data, time } = unwrapReplay(raw)
      if (client.isSilent(EventTypes.UNHANDLEDREJECTION)) return

      const source = normalizeThrown(data, 'unhandledrejection')

      const parsed = extractErrorStack(source, Severity.Low)
      if (!parsed) return

      parsed.type = ErrorTypes.PROMISE_ERROR
      // 来源标记（H-06）：unhandledrejection 按定义就是没人接的
      parsed.mechanism = 'onunhandledrejection'
      parsed.handled = false
      parsed.viewId = client.viewId || undefined
      if (time !== undefined) parsed.time = time

      client.breadcrumb.push({
        type: BreadCrumbTypes.UNHANDLEDREJECTION,
        category: client.breadcrumb.getCategory(BreadCrumbTypes.UNHANDLEDREJECTION),
        data: parsed,
        level: Severity.Low,
        time: parsed.time,
      })

      client.transport.send(parsed)
    },
  })
}

/**
 * 把非 Error 的 reject 原因转成可读字符串。
 */
function stringifyReason(reason: unknown): string {
  if (typeof reason === 'string') return reason
  if (reason == null) return String(reason)
  try {
    return JSON.stringify(reason)
  } catch {
    return String(reason)
  }
}

/**
 * 把 reject 原因 / 抛出值规范化成 extractErrorStack 认的形态。
 * reject / throw 的不一定是 Error：'boom'、{ code } 这类值上没有 message，直接交给
 * extractErrorStack 得到的 message 是 undefined——错误上报出来了，内容是空的。
 * 带 message 字符串属性的对象（Error、ErrorEvent）原样通过；其余转成 { name, message }。
 * name 只在规范化时补（如 unhandledrejection），Error 自带的 name 不被覆盖。
 */
function normalizeThrown(value: unknown, name?: string): unknown {
  if (
    value &&
    typeof value === 'object' &&
    typeof (value as { message?: unknown }).message === 'string'
  ) {
    return value
  }
  return { name, message: stringifyReason(value) }
}

/**
 * 订阅 XHR / Fetch 请求事件（两条通道共用 dispatch）。
 * httpTransform 规范化后：所有请求进面包屑，
 * 仅失败请求（status===0 跨域/超时，或 status>=400）才上报为 FETCH_ERROR。
 * 业务主动取消的请求只留一条 cancelled 面包屑（Info 级）：不上报，也不计入 API 成功明细。
 *
 * filterXhrUrlRegExp 在此集中消费：命中则完全不监控该请求（敏感接口排除）。
 */
export function handleHttp(client: MonitorClient): void {
  const dispatch = (data: MonitorHttp): void => {
    const silent =
      data.type === HttpTypes.XHR
        ? client.isSilent(EventTypes.XHR)
        : client.isSilent(EventTypes.FETCH)
    if (silent) return

    // 取消后的 status 是 0，但取消不是失败：不进错误上报
    const isError = !data.aborted && (data.status === 0 || (data.status ?? 0) >= 400)

    // 敏感接口过滤（旧版配置只存不用——现在真正生效）。
    // 经 matchesPattern：用户传入带 /g 标志的正则时 test() 会推进 lastIndex，跨请求共享同一个
    // 正则就会隔次失效（实测 3 次漏 1 次）
    const filter = client.options.filterXhrUrlRegExp
    if (filter && data.url && matchesPattern(data.url, filter)) {
      // 命中的失败请求本来会进错误上报，这是一笔丢弃，记账（H-02）；
      // 成功请求本来就可能被采样掉，不算丢数据
      if (isError) client.transport.recordDrop('error', 'filter')
      return
    }

    const parsed = httpTransform(data)
    // 请求失败不是异常：只标来源，不带 handled（H-06）
    parsed.mechanism = 'http'
    const crumbType = data.type === HttpTypes.XHR ? BreadCrumbTypes.XHR : BreadCrumbTypes.FETCH

    client.breadcrumb.push({
      type: crumbType,
      category: client.breadcrumb.getCategory(crumbType),
      data: parsed,
      level: isError ? Severity.Error : Severity.Info,
      time: data.time,
    })

    if (isError) {
      client.transport.send(parsed)
    } else if ((data.status ?? 0) >= 200 && (data.status ?? 0) < 400) {
      // 成功请求明细（M7 ADR-8 kind api）：独立采样（默认 0.1），供 API 监控模块聚合
      client.behavior.sendApi({
        method: String(data.method ?? 'GET'),
        url: String(data.url ?? ''),
        status: data.status ?? 0,
        durationMs: data.elapsedTime ?? 0,
        slow: (data.elapsedTime ?? 0) > 1000,
        traceId: typeof data.traceId === 'string' ? data.traceId : undefined,
      })
    }
  }

  client.registry.subscribe({
    type: EventTypes.XHR,
    id: 'browser.http-xhr',
    callback: dispatch,
  })
  client.registry.subscribe({
    type: EventTypes.FETCH,
    id: 'browser.http-fetch',
    callback: dispatch,
  })
}

/**
 * 订阅 console 调用 → 写入面包屑。
 */
export function handleConsoleEvent(client: MonitorClient): void {
  client.registry.subscribe({
    type: EventTypes.CONSOLE,
    id: 'browser.console',
    callback: (data: { level: string; args: unknown[] }) => {
      if (client.isSilent(EventTypes.CONSOLE)) return
      handleConsole(data, client.breadcrumb)
    },
  })
}

/**
 * 订阅 DOM 点击 → 写入面包屑（还原用户操作链）。
 */
export function handleDomEvent(client: MonitorClient): void {
  client.registry.subscribe({
    type: EventTypes.DOM,
    id: 'browser.dom-click',
    callback: (data: { category: string; data: string }) => {
      client.breadcrumb.push({
        type: BreadCrumbTypes.CLICK,
        category: client.breadcrumb.getCategory(BreadCrumbTypes.CLICK),
        data,
        level: Severity.Info,
        time: getTimestamp(),
      })
    },
  })
}

/**
 * 订阅路由变化 → 触发 onRouteChange 钩子 + 写入面包屑。
 */
export function handleHistoryEvent(client: MonitorClient): void {
  client.registry.subscribe({
    type: EventTypes.HISTORY,
    id: 'browser.history',
    callback: (data: { from: string; to: string }) => {
      const hook = client.options.onRouteChange
      if (typeof hook === 'function') {
        try {
          hook(data.from, data.to)
        } catch {
          // 用户钩子报错不影响采集流程
        }
      }

      // 更新路由视图标识：此后的错误归因到新视图（M3）
      client.viewId = viewIdFromUrl(data.to)

      // 行为域 PV（M7 ADR-8）：路由变化即 PV，同 URL 合并由 trackPageView 内部处理。
      // behavior.pageView 未显式开启时不自动（接入方可用 trackPageView 手动接管时机）
      if (client.options.behavior.pageView) {
        trackPageViewInternal(client)
      }

      client.breadcrumb.push({
        type: BreadCrumbTypes.ROUTE,
        category: client.breadcrumb.getCategory(BreadCrumbTypes.ROUTE),
        data,
        level: Severity.Info,
        time: getTimestamp(),
      })
    },
  })
}
