import { isPerformanceObserverSupported } from '../utils/isSupported'
import getFirstHiddenTime from '../lib/getFirstHiddenTime'
import { onHidden } from '../lib/onHidden'
import { metricsName } from '../constants'
import type {
  IMetrics,
  IReportHandler,
  IScoreConfig,
  PerformanceLargestContentfulPaint,
  ViewEndRegistrar,
} from '../types'
import type MetricsStore from '../lib/store'
import { roundByFour, stripUrl } from '../utils'
import observe from '../lib/observe'
import calcScore from '../lib/calculateScore'
import { listen } from '../lib/lifecycle'
import selectorOf from '../lib/selector'

const getLCP = (lcp: { value: PerformanceEntry | undefined }): PerformanceObserver | undefined => {
  if (!isPerformanceObserverSupported()) {
    console.warn('browser do not support performanceObserver')
    return
  }
  const firstHiddenTime = getFirstHiddenTime()
  const entryHandler = (entry: PerformanceEntry) => {
    // 只接受「页面在前台时」发生的 LCP：后台加载时浏览器节流，测得的 LCP 不准
    if (entry.startTime < firstHiddenTime.timeStamp) {
      lcp.value = entry
    }
  }
  return observe('largest-contentful-paint', entryHandler)
}

/**
 * LCP 归因（与官方 web-vitals 的 attribution 同算法）：元素选择器、资源 URL 与三个子阶段——
 * 资源加载延迟（请求发起 − 页面激活）、资源加载耗时（请求 → 响应结束）、元素渲染延迟（响应结束 → 绘制）。
 * 文本类 LCP 没有资源阶段：前两个为 0，渲染延迟就是 startTime。
 */
export const lcpAttribution = (
  entry: PerformanceLargestContentfulPaint
): Record<string, unknown> => {
  const detail: Record<string, unknown> = {}
  const element = selectorOf(entry.element)
  if (element) detail.element = element
  if (entry.url) detail.url = stripUrl(entry.url)
  if (typeof entry.size === 'number') detail.size = entry.size
  let resourceLoadDelay = 0
  let resourceLoadDuration = 0
  let elementRenderDelay = entry.startTime
  // 资源类 LCP 才有请求起止（文本类为 0）；字段缺失或不是数时不猜，两个资源阶段按 0 记
  if (
    typeof entry.responseEnd === 'number' &&
    entry.responseEnd > 0 &&
    typeof entry.requestStart === 'number'
  ) {
    // activationStart（预渲染页面的激活时刻）在标准 DOM lib 的类型里还没有，本地补声明
    const navigation = (
      typeof performance.getEntriesByType === 'function'
        ? performance.getEntriesByType('navigation')[0]
        : undefined
    ) as PerformanceNavigationTiming | undefined
    const activationStart = (navigation as { activationStart?: number } | undefined)
      ?.activationStart
    resourceLoadDelay = entry.requestStart - (activationStart ?? 0)
    resourceLoadDuration = entry.responseEnd - entry.requestStart
    elementRenderDelay = entry.startTime - entry.responseEnd
  }
  detail.resourceLoadDelay = Math.round(Math.max(0, resourceLoadDelay))
  detail.resourceLoadDuration = Math.round(Math.max(0, resourceLoadDuration))
  detail.elementRenderDelay = Math.round(Math.max(0, elementRenderDelay))
  return detail
}

export const initLCP = (
  store: MetricsStore,
  report: IReportHandler,
  immediately = true,
  scoreConfig?: IScoreConfig,
  onViewEnd?: ViewEndRegistrar
): void => {
  // undefined 明确表示「尚未采到有效 LCP」，取代 encode 的 {} as PerformanceEntry
  // ——后者会让未命中分支时 value.startTime 为 undefined，最终上报 value=NaN、score=NaN
  const lcp = { value: undefined as PerformanceEntry | undefined }
  const po = getLCP(lcp)

  /** 本视图的值已经交出去（入库或上报）：同一个视图不交两次 */
  let delivered = false
  /** 页面级终点：用户首次输入之后 Chrome 不再产生 LCP 候选，之后的新视图没有 LCP 可报 */
  let finished = false

  /** 清空 observer 缓冲区里尚未回调的条目，避免漏采 */
  const collect = (): void => {
    if (!po?.takeRecords) return
    const firstHiddenTime = getFirstHiddenTime()
    po.takeRecords().forEach((entry: PerformanceEntry) => {
      if (entry.startTime < firstHiddenTime.timeStamp) {
        lcp.value = entry
      }
    })
  }

  /**
   * 交出本视图的 LCP，返回入库后的指标。
   * 未采到有效 LCP（页面秒卸载 / 后台加载 / 无内容）→ 跳过，避免 NaN 污染上报数据。
   * pending：进待报集合（离场 flush 取走）；视图结束时传 false——那份由编排层单独上报，离场不再报一遍
   */
  const deliver = (pending: boolean): IMetrics | undefined => {
    if (delivered || finished) return undefined
    delivered = true
    const value = lcp.value
    if (!value || value.startTime == null) return undefined
    return store.set(
      metricsName.LCP,
      {
        name: metricsName.LCP,
        value: roundByFour(value.startTime, 2),
        score: calcScore(metricsName.LCP, value.startTime, scoreConfig),
        detail: lcpAttribution(value as PerformanceLargestContentfulPaint),
      } as IMetrics,
      pending
    )
  }

  /**
   * 定格：用户首次输入后 Chrome 不再产生 LCP 候选；页面隐藏同理。清空缓冲、断开观察。
   * finished 在交值之后才置位——它挡的是之后的视图收尾，不能挡掉这次自己
   */
  const settle = (urgent: boolean): void => {
    collect()
    po?.disconnect()
    const metrics = deliver(true)
    finished = true
    // 立即形态：交互定格或 hidden 即报一次（delivered 防重复），hidden 触发的走紧急通道。
    // 批量形态不单报——终值已在待报集合，由编排层 flush 取走
    if (metrics && immediately) report(metrics, urgent)
  }

  // LCP 定义为「用户首次交互前的最大内容绘制」，交互或页面隐藏即定格
  if (immediately) onHidden(() => settle(true), true)
  else store.addFinalizer(() => settle(true))
  ;['click', 'keydown'].forEach((event: string) => {
    listen(
      window,
      event,
      () => {
        settle(false)
      },
      { once: true, capture: true }
    )
  })

  // 视图结束（SPA 路由切换，且此前没有用户输入）：本视图的 LCP 交编排层上报，新视图重新开始采。
  // 首次输入之后 observer 已断开：新视图没有候选，不交也不造数
  onViewEnd?.(() => {
    collect()
    const metrics = deliver(false)
    lcp.value = undefined
    delivered = false
    return metrics
  })
}
