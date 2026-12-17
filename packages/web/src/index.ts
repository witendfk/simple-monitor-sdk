/**
 * Simple Monitor SDK - Web Integration Bundle
 *
 * 面向业务的聚合入口：把 browser 采集、web-performance、
 * Vue/React 适配统一暴露成一个 init()。
 * 业务方只需 `import { init, log } from '@simple-monitor/web'`。
 *
 * M1（ADR-3 统一拦截层）：门面把默认 client 的事件总线适配成 IEventSource
 * 注入 WebVitals——性能引擎订阅请求/路由数据而不再自行劫持 xhr/fetch/history，
 * 全页面只有 browser 一层补丁（独立使用 web-performance 时仍可自带 proxy）。
 */
import type { InitOptions, PerformanceReportData } from '@simple-monitor/types'
import { EventTypes } from '@simple-monitor/types'
import type { IEventSource } from '@simple-monitor/web-performance'
import { logger, getGlobal } from '@simple-monitor/utils'
import {
  getDefaultMonitorClient,
  resetDefaultMonitorClient,
  type MonitorClient,
} from '@simple-monitor/core'
import { init as initBrowser, destroy as destroyBrowser } from '@simple-monitor/browser'
import { WebVitals } from '@simple-monitor/web-performance'

// 转出手动 API 与类型（S1：手动捕获/上下文/consent 与 log 同级暴露）
export {
  log,
  captureException,
  captureMessage,
  setUser,
  setTag,
  setConsent,
  setContext,
  clearContext,
  addBreadcrumb,
  trackPageView,
  track,
  time,
  flush,
} from '@simple-monitor/browser'
export type { MonitorUser, SeverityLevel } from '@simple-monitor/types'
export type { CaptureHint, ManualBreadcrumb } from '@simple-monitor/core'
// 高级接入面（门面聚合原则：常用能力一个包可达，避免用户摸到内部包）
export { setDebugSink } from '@simple-monitor/utils'
export { getDefaultMonitorClient, buildEnvelope } from '@simple-monitor/core'
export type { MonitorClient } from '@simple-monitor/core'
export type { InitOptions } from '@simple-monitor/types'

// 框架适配已拆子路径（主入口零框架依赖，按需引入）：
//   import { MonitorVue } from '@simple-monitor/web/vue'
//   import { ErrorBoundary } from '@simple-monitor/web/react'

const _global = getGlobal<any>()

// 防重复初始化标记位：HMR / StrictMode 下 init 可能被多次调用
const INIT_FLAG = '__Monitor__init__'

/** web-performance 的 IMetrics（只列转换用得到的字段） */
interface MetricsLike {
  value?: unknown
  score?: unknown
  detail?: unknown
  /** 定稿 / 采集时刻的路由视图（引擎接入了视图来源时才有） */
  viewId?: unknown
}

/** 一批上报里的指标：`[名字, 指标体 | 原样透传的值]`。单条 IMetrics 与批量 IMetricsObj 都归一到这个形状 */
function reportEntries(data: Record<string, unknown>): Array<[string, unknown]> {
  return 'name' in data && 'value' in data ? [[String(data.name), data]] : Object.entries(data)
}

/**
 * 把 web-performance 的 IReportData 按视图拆成 core transport 的 PerformanceReportData（D-04）：
 * 一个性能事件只能有一个视图，指标各带定稿时刻的 viewId（离场的一批里会混着几个视图），
 * 有几个视图就拆成几份；没有视图来源的合成一份不带 viewId 的。门面的 reportCallback 用这个。
 */
export function toPerformanceReports(reportData: unknown): PerformanceReportData[] {
  const data = (reportData as { data?: unknown } | null)?.data
  if (!data || typeof data !== 'object') return []
  const groups = new Map<string | undefined, Record<string, unknown>>()
  for (const [name, val] of reportEntries(data as Record<string, unknown>)) {
    const m = val as MetricsLike
    const isMetric = Boolean(m) && typeof m === 'object' && 'value' in m
    const viewId = isMetric && typeof m.viewId === 'string' && m.viewId ? m.viewId : undefined
    const metrics = groups.get(viewId) ?? {}
    metrics[name] = isMetric ? toMetricValue(m) : val
    groups.set(viewId, metrics)
  }
  const reports: PerformanceReportData[] = []
  groups.forEach((metrics, viewId) => {
    reports.push({ eventType: 'performance', metrics, ...(viewId ? { viewId } : {}) })
  })
  return reports
}

/**
 * 把 web-performance 的 IReportData 转成 core transport 的 PerformanceReportData。
 * data 可能是单个 IMetrics { name, value } 或批量 IMetricsObj { [name]: IMetrics }。
 * 性能数据走 core transport（统一 sendBeacon 卸载兜底），eventType:performance 走 trackDsn、不去重。
 *
 * score 与 detail 必须一起交给 core：core 的 toPerfMetric 从 { value, score, detail } 里取评分，
 * 长任务三档（long-task-low/mid/high）也从 detail.tiers 拆行。只传 value 的话，
 * 自研 CWV 的评分和长任务分档在门面接入形态下全部丢失（独立形态下都有，一进门面就没了）。
 *
 * 不区分视图的出口：一批指标并成一份、不带 viewId。要保留路由归因用 `toPerformanceReports`。
 */
export function toPerformanceReport(reportData: unknown): PerformanceReportData | null {
  const reports = toPerformanceReports(reportData)
  if (reports.length === 0) return null
  return { eventType: 'performance', metrics: Object.assign({}, ...reports.map((r) => r.metrics)) }
}

/**
 * 指标值 → core 认的形态，分两种主值：
 *  - 数值型（LCP / FCP / FPS / long-task…）：{ value, score?, detail? }，core 把数值主值与评分提到顶层；
 *  - 对象型（NT / RT / INP / ACT）：值本身就是明细，core 自己从里面提取数值主值、整体当 detail——
 *    所以保持扁平、score 平级并入；包成 { value: obj } 会让 detail 多套一层，读明细的路径全变。
 * score 只在是数值时才带：未配置评分的指标 web-performance 给的是 null，而 core 把整个对象当 detail，
 * 原样透传会在 wire 上留下 "score":null。
 */
function toMetricValue(m: MetricsLike): unknown {
  const score = typeof m.score === 'number' ? { score: m.score } : {}
  return m.value && typeof m.value === 'object'
    ? { ...(m.value as object), ...score }
    : { value: m.value, ...score, detail: m.detail }
}

/** 把 client 的事件总线适配成性能引擎的事件源（只订阅，不打补丁；client.destroy 时随总线一起清掉） */
function createEventSourceFromClient(client: MonitorClient): IEventSource {
  return {
    onRequest(complete: (url: string) => void): void {
      const relay = (data: { url?: string }): void => {
        if (data && typeof data.url === 'string' && data.url) complete(data.url)
      }
      client.registry.subscribe({ type: EventTypes.XHR, id: 'web-perf.ccp-xhr', callback: relay })
      client.registry.subscribe({
        type: EventTypes.FETCH,
        id: 'web-perf.ccp-fetch',
        callback: relay,
      })
    },
    onRoute(cb: () => void): void {
      // 引擎对路由只订阅一次、内部转发（总线对同 id 的重复订阅是拒绝不是替换）
      client.registry.subscribe({
        type: EventTypes.HISTORY,
        id: 'web-perf.route',
        callback: () => cb(),
      })
    },
  }
}

/** 门面持有的运行时：init 时建立，destroy 时销毁（重建靠再次 init） */
let engine: WebVitals | null = null
let boundClient: MonitorClient | null = null

/**
 * 初始化 Web 监控。
 *
 * - 幂等：已初始化过则告警并跳过，避免重复打补丁；要重来先 destroy()。
 * - browser 采集（错误/HTTP/面包屑）+ web-performance（性能）+ vue/react 适配统一在此编排。
 * - init 失败（缺 dsn/apikey）时短路：不装载采集器、不启用性能采集。
 *
 * @param options dsn / apikey 必填；performance（默认开）控制性能采集
 * @returns 是否成功启动
 */
export function init(options: InitOptions = {}): boolean {
  if (_global[INIT_FLAG]) {
    logger.warn('Simple Monitor 已初始化，请勿重复调用 init()')
    return true
  }

  const client = getDefaultMonitorClient()
  // SSR/Node 环境：只绑定配置（log 等手动 API 可用），不装载浏览器采集器与性能引擎
  if (typeof window === 'undefined') {
    if (!client.init(options)) return false
    logger.warn('SSR/Node 环境检测到 window：仅绑定配置，浏览器采集已跳过')
    boundClient = client
    _global[INIT_FLAG] = true
    return true
  }
  if (!initBrowser(options, client)) return false
  boundClient = client

  // 性能采集（配置驱动，默认开；performance:false 关闭）
  if (options.performance !== false) {
    engine = new WebVitals({
      immediately: false,
      eventSource: createEventSourceFromClient(client),
      getViewId: () => client.viewId,
      reportCallback: (reportData) => {
        // 一批指标可能来自几个视图（SPA 路由切换）：拆成几个性能事件，各带定稿时刻的 viewId
        for (const perf of toPerformanceReports(reportData)) client.send(perf)
      },
      resourceThreshold: options.resourceThreshold,
      resourceTopN: options.resourceTopN,
    })
  }

  _global[INIT_FLAG] = true
  return true
}

/**
 * 停止全部监控，之后可以重新 init（StrictMode 的双重调用、HMR、测试隔离）。
 *
 * - 浏览器采集解绑：原生包装保留、此后直通（宿主行为不变，只是不采集）；
 * - 性能引擎销毁：摘监听、取消定时器、断开 observer，不再上报；
 * - 门面初始化的那个 client 销毁：缓冲丢弃、在途重试停止，之后不再有任何发送行为。
 *   离开前想保住缓冲，先 `await flush()`；
 * - 默认实例与防重入标记一并撤掉，下一次 init 重新建。
 *
 * 没有初始化过（或 init 校验失败）时调用是 no-op。
 */
export function destroy(): void {
  if (!_global[INIT_FLAG]) return
  destroyBrowser()
  engine?.destroy()
  engine = null
  const client = boundClient
  boundClient = null
  client?.destroy()
  // 已销毁的实例不能重新 init：默认实例是门面建的那个的话，撤掉让下一次 init 重新建
  if (client && getDefaultMonitorClient() === client) resetDefaultMonitorClient()
  delete _global[INIT_FLAG]
}
