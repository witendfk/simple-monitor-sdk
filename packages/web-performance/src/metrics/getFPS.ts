import type { IReportHandler } from '../types'
import { metricsName } from '../constants'
import type MetricsStore from '../lib/store'
import calculateFps from '../lib/calculateFps'
import { onHidden } from '../lib/onHidden'

const getFPS = (logFpsCount: number): Promise<number> => {
  return calculateFps(logFpsCount)
}

export const initFPS = (
  store: MetricsStore,
  report: IReportHandler,
  logFpsCount: number,
  immediately = true
): void => {
  getFPS(logFpsCount)
    .then((fps: number) => {
      const metrics = { name: metricsName.FPS, value: fps }
      store.set(metricsName.FPS, metrics)
      if (immediately) {
        report(metrics)
        return
      }
      // immediately=false（批量形态）：hidden 兜底补报一次
      onHidden(() => {
        if (reported) return
        reported = true
        report(metrics)
      }, true)
    })
    .catch(() => {
      /* 采样异常静默：监控自身不允许产生 unhandled rejection */
    })
  let reported = false
}
