/**
 * 长帧脚本归因（LoAF，D-03）：long-animation-frame 条目的 scripts 字段回答「哪段脚本在阻塞」。
 *
 * 与 long-task 的分工：三档计数全量在 long-task 上（基线不变），这里只加脚本归因——
 * 主值是长帧次数，detail.top 是最慢的脚本样本（门面形态由 core 拆成逐脚本的 long-frame-script 行）。
 * 浏览器不支持 LoAF 时什么都不装。
 * 页面隐藏时终值上报；SPA 路由切换时按视图定稿后从头累计（D-04）。
 */
import { isPerformanceObserverSupported } from '../utils/isSupported'
import observe from '../lib/observe'
import type MetricsStore from '../lib/store'
import type { IReportHandler, IMetrics, ViewEndRegistrar } from '../types'
import { metricsName } from '../constants'
import { onHidden } from '../lib/onHidden'
import { createLongFrameAccumulator } from '../lib/longFrameAccumulator'
import type { LongFrameInput } from '../lib/longFrameAccumulator'

export const initLongFrame = (
  store: MetricsStore,
  report: IReportHandler,
  immediately = true,
  onViewEnd?: ViewEndRegistrar
): void => {
  if (!isPerformanceObserverSupported()) return

  // 支不支持 LoAF 由 observe 查 supportedEntryTypes 决定：不支持时什么都不装（返回 undefined）
  let acc = createLongFrameAccumulator()
  const feed = (entry: PerformanceEntry): void => acc.process(entry as unknown as LongFrameInput)
  const po = observe('long-animation-frame', feed)

  /** 当前累计 → 指标；一帧都没有时不产生（不报 0） */
  const snapshot = (): IMetrics | undefined => {
    if (acc.state.count === 0) return undefined
    return {
      name: metricsName.LONG_FRAME,
      value: acc.state.count,
      detail: {
        totalDuration: Math.round(acc.state.totalDuration),
        totalBlocking: Math.round(acc.state.totalBlocking),
        worst: Math.round(acc.state.worst),
        top: acc.state.top,
      },
    } as IMetrics
  }

  /** 定稿（仅在 hidden） */
  const finalize = (): void => {
    if (po?.takeRecords) po.takeRecords().forEach(feed)
    po?.disconnect()
    const metrics = snapshot()
    if (!metrics) return
    store.set(metricsName.LONG_FRAME, metrics)
    // 立即形态终值走紧急通道；批量形态由编排层 flush 取走
    if (immediately) report(store.get(metricsName.LONG_FRAME), true)
  }

  // 视图结束：本视图的定稿值交编排层上报（已报过的不进待报集合），新视图从 0 计起
  onViewEnd?.(() => {
    if (po?.takeRecords) po.takeRecords().forEach(feed)
    const metrics = snapshot()
    acc = createLongFrameAccumulator()
    return metrics ? store.set(metricsName.LONG_FRAME, metrics, false) : undefined
  })

  if (immediately) onHidden(finalize, true)
  else store.addFinalizer(finalize)
}
