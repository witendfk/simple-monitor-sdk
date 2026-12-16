import { isPerformanceObserverSupported } from '../utils/isSupported'
import getFirstHiddenTime from '../lib/getFirstHiddenTime'
import { onHidden } from '../lib/onHidden'
import { metricsName } from '../constants'
import type { IMetrics, IReportHandler, IScoreConfig } from '../types'
import type MetricsStore from '../lib/store'
import { roundByFour } from '../utils'
import observe from '../lib/observe'
import calcScore from '../lib/calculateScore'
import { listen } from '../lib/lifecycle'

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

export const initLCP = (
  store: MetricsStore,
  report: IReportHandler,
  immediately = true,
  scoreConfig?: IScoreConfig
): void => {
  // undefined 明确表示「尚未采到有效 LCP」，取代 encode 的 {} as PerformanceEntry
  // ——后者会让未命中分支时 value.startTime 为 undefined，最终上报 value=NaN、score=NaN
  const lcp = { value: undefined as PerformanceEntry | undefined }
  const po = getLCP(lcp)

  let reported = false
  const finalize = (fromHidden: boolean): void => {
    // 清空 observer 缓冲区里尚未回调的条目，避免漏采
    if (po?.takeRecords) {
      po.takeRecords().forEach((entry: PerformanceEntry) => {
        const firstHiddenTime = getFirstHiddenTime()
        if (entry.startTime < firstHiddenTime.timeStamp) {
          lcp.value = entry
        }
      })
    }
    po?.disconnect()

    // 未采到有效 LCP（页面秒卸载 / 后台加载 / 无内容）→ 跳过，避免 NaN 污染上报数据
    const value = lcp.value
    if (!value || value.startTime == null) return

    if (!store.has(metricsName.LCP)) {
      store.set(metricsName.LCP, {
        name: metricsName.LCP,
        value: roundByFour(value.startTime, 2),
        score: calcScore(metricsName.LCP, value.startTime, scoreConfig),
      } as IMetrics)
    }
    // 立即形态：交互定格或 hidden 即报一次（reported 防重复），hidden 触发的走紧急通道。
    // 批量形态不单报——终值已在 store，由编排层 flush 取走
    if (immediately && !reported) {
      reported = true
      report(store.get(metricsName.LCP), fromHidden)
    }
  }

  // LCP 定义为「用户首次交互前的最大内容绘制」，交互或页面隐藏即定格
  if (immediately) onHidden(() => finalize(true), true)
  else store.addFinalizer(() => finalize(true))
  ;['click', 'keydown'].forEach((event: string) => {
    listen(
      window,
      event,
      () => {
        finalize(false)
      },
      { once: true, capture: true }
    )
  })
}
