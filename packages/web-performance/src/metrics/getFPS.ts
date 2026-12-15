import type { IReportHandler } from '../types'
import { metricsName } from '../constants'
import type MetricsStore from '../lib/store'
import createFpsSampler from '../lib/createFpsSampler'
import { onHidden } from '../lib/onHidden'

/**
 * FPS：采满 logFpsCount 秒取平均；页面隐藏时结算已采样本。
 *
 * 入库至多一次（reported 防重）——采样器的结果 promise 与结算回调都会走到 commit。
 * 一帧未采到不记 0。
 */
export const initFPS = (
  store: MetricsStore,
  report: IReportHandler,
  logFpsCount: number,
  immediately = true
): void => {
  const sampler = createFpsSampler(logFpsCount)
  let reported = false

  const commit = (urgent: boolean): void => {
    const fps = sampler.settle()
    if (reported || fps === undefined) return
    reported = true
    const metrics = { name: metricsName.FPS, value: fps }
    store.set(metricsName.FPS, metrics)
    if (immediately) report(metrics, urgent)
  }

  sampler.result
    .then(() => commit(false))
    .catch(() => {
      /* 采样异常静默：监控自身不允许产生 unhandled rejection */
    })

  if (immediately) {
    // 未采满就隐藏：rAF 在后台停摆，立即结算并走紧急通道
    //（rIC 在页面隐藏后不执行；原实现的兜底监听在结果兑现后才注册，赶不上这次 hidden，值整个丢掉）
    onHidden(() => commit(true), true)
  } else {
    // 批量形态：作为定稿器由 flush 触发，值先于取数入库
    store.addFinalizer(() => commit(false))
  }
}
