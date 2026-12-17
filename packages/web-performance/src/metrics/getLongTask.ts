/**
 * Long Task（M3）：主线程长任务（duration ≥ 50ms）采集。
 *
 * value = 长任务次数（协议 PerfMetric.value 一律 number），
 * 阻塞总时长 / worst / Top-N 归因样本进 detail——定位「谁在阻塞主线程」。
 * 页面隐藏时终值上报（与 CLS 同款 onHidden 模式）；SPA 路由切换时按视图定稿后从头累计（D-04）。
 */
import { isPerformanceObserverSupported } from '../utils/isSupported'
import observe from '../lib/observe'
import type MetricsStore from '../lib/store'
import type { IReportHandler, IMetrics, ViewEndRegistrar } from '../types'
import { metricsName } from '../constants'
import { onHidden } from '../lib/onHidden'
import { createLongTaskAccumulator } from '../lib/longTaskAccumulator'

export const initLongTask = (
  store: MetricsStore,
  report: IReportHandler,
  immediately = true,
  onViewEnd?: ViewEndRegistrar
): void => {
  if (!isPerformanceObserverSupported()) return
  if (!PerformanceObserver.supportedEntryTypes?.includes('longtask')) return

  let acc = createLongTaskAccumulator()
  const feed = (entry: PerformanceEntry): void => {
    const { duration, name } = entry
    const { attribution } = entry as PerformanceEntry & { attribution?: Record<string, string> }
    acc.process({ duration, name, attribution })
  }
  const po = observe('longtask', feed)

  /** 当前累计 → 指标；一个长任务都没有时不产生（不报 0） */
  const snapshot = (): IMetrics | undefined => {
    if (acc.state.count === 0) return undefined
    return {
      name: metricsName.LONG_TASK,
      value: acc.state.count,
      detail: {
        totalDuration: Math.round(acc.state.totalDuration),
        worst: Math.round(acc.state.worst),
        // 三档计数（50-100 / 100-200 / ≥200ms）——core 拆行成长任务分档独立指标（性能页分布卡）
        tiers: acc.state.tiers,
        top: acc.state.top,
      },
    } as unknown as IMetrics
  }

  /** 定稿（仅在 hidden） */
  const finalize = (): void => {
    if (po?.takeRecords) po.takeRecords().forEach(feed)
    po?.disconnect()
    const metrics = snapshot()
    if (!metrics) return
    store.set(metricsName.LONG_TASK, metrics)
    // 立即形态终值走紧急通道；批量形态由编排层 flush 取走
    if (immediately) report(store.get(metricsName.LONG_TASK), true)
  }

  // 视图结束（SPA 路由切换）：本视图的定稿值交编排层上报，新视图从 0 计起
  onViewEnd?.(() => {
    if (po?.takeRecords) po.takeRecords().forEach(feed)
    const metrics = snapshot()
    acc = createLongTaskAccumulator()
    return metrics ? store.set(metricsName.LONG_TASK, metrics, false) : undefined
  })

  if (immediately) onHidden(finalize, true)
  else store.addFinalizer(finalize)
}
