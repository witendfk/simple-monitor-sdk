/**
 * INP（Interaction to Next Paint）—— 2024-03-12 取代 FID 成为 Core Web Vital。
 *
 * 测量整个页面生命周期内，用户交互（点击/按键/触摸）的「输入到下一帧绘制」全链路延迟。
 * FID 只测首次输入延迟，INP 覆盖所有交互，更准确。
 *
 * 【算法】对齐 Google web-vitals 官方定义：
 *  - 按 interactionId 聚合：一次交互产生多条 event entry（pointerdown/click 等），
 *    该交互的延迟 = 组内所有 entry 中最大的 duration。
 *  - 页面隐藏时计算最终值：
 *    · 交互数 ≤ 50：取所有交互里的最大延迟（worst-case）；
 *    · 交互数 > 50：取所有交互延迟的 P98（忽略 top 2%，过滤 GC/IO 等系统抖动噪声）。
 *  旧实现直接对所有 entry 取单个最大，长会话会被尾部噪声带偏、报值偏高。
 *
 * 【归因（D-02）】被选中的那次交互：目标选择器 + 三阶段耗时（输入延迟 / 处理 / 呈现延迟）。
 *
 * 【SPA（D-04）】路由切换即视图边界：本视图的 INP 定稿上报，交互从头累计。
 * 触发导航的那次交互记在新视图名下——它的 event entry 要到下一次绘制之后才派发，
 * 耗时到新视图首帧绘制为止，软导航规范也把导航起点定在这次交互。
 */
import { isPerformanceObserverSupported } from '../utils/isSupported'
import observe from '../lib/observe'
import getFirstHiddenTime from '../lib/getFirstHiddenTime'
import { onHidden } from '../lib/onHidden'
import { computeINPFromInteractions } from '../lib/computeINP'
import type { InteractionRecord } from '../lib/computeINP'
import type MetricsStore from '../lib/store'
import type {
  IReportHandler,
  IScoreConfig,
  IMetrics,
  PerformanceEventTiming,
  ViewEndRegistrar,
} from '../types'
import { metricsName } from '../constants'
import { roundByFour } from '../utils'
import calcScore from '../lib/calculateScore'
import selectorOf from '../lib/selector'

/** INP 值：数值主值 duration 在顶层，归因字段与它平级（对象型主值，core 整体当 detail） */
const toMetrics = (
  value: number,
  record: InteractionRecord | undefined,
  scoreConfig?: IScoreConfig
): IMetrics => {
  const attribution: Record<string, unknown> = { duration: roundByFour(value, 2) }
  if (record) {
    attribution.eventName = record.name
    if (record.target) {
      attribution.targetCls = (record.target as HTMLElement).className
      const target = selectorOf(record.target)
      if (target) attribution.target = target
    }
    const { startTime, processingStart, processingEnd } = record
    if (
      typeof startTime === 'number' &&
      typeof processingStart === 'number' &&
      typeof processingEnd === 'number'
    ) {
      attribution.inputDelay = Math.max(0, Math.round(processingStart - startTime))
      attribution.processingTime = Math.max(0, Math.round(processingEnd - processingStart))
      attribution.presentationDelay = Math.max(
        0,
        Math.round(startTime + record.duration - processingEnd)
      )
      attribution.startTime = Math.round(startTime)
    }
  }
  return {
    name: metricsName.INP,
    value: attribution,
    score: calcScore(metricsName.INP, value, scoreConfig),
  } as IMetrics
}

export const initINP = (
  store: MetricsStore,
  report: IReportHandler,
  immediately = true,
  scoreConfig?: IScoreConfig,
  onViewEnd?: ViewEndRegistrar
): void => {
  if (!isPerformanceObserverSupported()) {
    console.warn('browser do not support performanceObserver')
    return
  }

  const firstHiddenTime = getFirstHiddenTime()
  // 按 interactionId 聚合：一次交互的多条 entry 合并为一个 record（取组内最大 duration）
  const interactions = new Map<number, InteractionRecord>()

  const entryHandler = (entry: PerformanceEntry): void => {
    const e = entry as PerformanceEventTiming
    if (!e.interactionId || e.startTime >= firstHiddenTime.timeStamp) return

    const existing = interactions.get(e.interactionId)
    if (!existing || e.duration > existing.duration) {
      interactions.set(e.interactionId, {
        duration: e.duration,
        name: e.name,
        target: e.target,
        startTime: e.startTime,
        processingStart: e.processingStart,
        processingEnd: e.processingEnd,
      })
    }
  }

  // durationThreshold 40（对齐官方 web-vitals）：默认 104ms 会滤掉多数交互，
  // INP 的 P98 需要全量交互样本（§3.7）
  const po = observe('event', entryHandler, { durationThreshold: 40 })

  /** 定稿（仅在 hidden）：INP 的 P98 需要全量交互样本，提前定稿会偏 */
  const finalize = (): void => {
    if (po?.takeRecords) {
      po.takeRecords().map(entryHandler)
    }
    po?.disconnect()

    if (interactions.size === 0) return
    const { value, record } = computeINPFromInteractions([...interactions.values()])
    store.set(metricsName.INP, toMetrics(value, record, scoreConfig))
    // 立即形态终值走紧急通道；批量形态由编排层 flush 取走
    if (immediately) report(store.get(metricsName.INP), true)
  }

  // 视图结束（SPA 路由切换）：本视图的 INP 交编排层上报，交互从头累计
  onViewEnd?.(() => {
    if (po?.takeRecords) po.takeRecords().map(entryHandler)
    if (interactions.size === 0) return undefined
    const { value, record } = computeINPFromInteractions([...interactions.values()])
    interactions.clear()
    return store.set(metricsName.INP, toMetrics(value, record, scoreConfig), false)
  })

  // INP 在 afterLoad 才注册，晚于编排层 flush 的监听：批量形态必须走定稿器，
  // 自己监听 hidden 的话 flush 先发快照、INP 才定稿
  if (immediately) onHidden(finalize, true)
  else store.addFinalizer(finalize)
}
