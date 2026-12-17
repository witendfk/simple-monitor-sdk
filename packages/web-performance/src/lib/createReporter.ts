import type { IMetrics, IReportHandler, IReportData, IMetricsObj } from '../types'
import { onHidden } from './onHidden'
import { onDispose } from './lifecycle'

/** 空闲回调的最小类型声明（标准 DOM lib 不一定稳定提供，故本地声明而非 as any） */
type RequestIdleCallback = (cb: () => void, opts?: { timeout: number }) => void

/**
 * 创建上报器：把指标封装成 IReportData（含 sessionId/appId/version/timestamp），
 * 然后交给业务的 reportCallback。
 *
 * 两种上报时机（权衡：监控 SDK 不能拖慢页面，也不能在卸载时丢数据）：
 *  - 普通上报：走 requestIdleCallback，主线程空闲时回调，不阻塞渲染；
 *    timeout 兜底 3s 内必执行，防止数据积压。交接期间数据记在待交接队列里，
 *    页面在回调触发前隐藏时同步送齐（C-31）。
 *  - 紧急上报（页面隐藏/卸载）：同步回调。页面一旦销毁，requestIdleCallback 的
 *    回调永远不会触发——攒到 unload 的批量数据会被整批丢掉，所以必须同步。
 *
 * 边界（留给业务的决策点）：这里只保证「数据交到了 callback」。
 * 若业务 callback 内部用 fetch/XHR（异步请求），卸载时仍可能发不出去——
 * 卸载的可靠送达最终要靠 navigator.sendBeacon，但那需要采集引擎知道上报 URL，
 * 会打破「采集引擎不耦合网络」的契约，需另行决策。
 *
 * callback 抛错就地隔离：两条路径的调用方分别是页面离场监听器和浏览器的空闲回调，
 * 逃逸出去就是宿主的 uncaught error。不静默——回调的 bug 要让人看见。
 */
const createReporter = (
  sessionId: string,
  appId: string,
  version: string,
  callback: (data: IReportData) => void
): IReportHandler => {
  /**
   * 已交给空闲回调、尚未送达的上报（C-31）。数据只在回调闭包里的话，页面在回调触发之前
   * 隐藏或关闭就丢了——SPA 路由切换之后马上关标签是常见操作。页面首次隐藏时同步送齐；
   * 实例销毁时清掉（之后不再有任何上报）。
   */
  const inFlight: IReportData[] = []
  onHidden(() => {
    for (const reportData of inFlight.splice(0)) invokeCallback(callback, reportData)
  }, true)
  onDispose(() => {
    inFlight.length = 0
  })

  return (data: IMetrics | IMetricsObj, urgent = false): void => {
    const reportData: IReportData = {
      sessionId,
      appId,
      version,
      data,
      timestamp: +new Date(),
    }

    // 紧急上报 或 浏览器不支持 idle：同步回调，确保数据不丢
    if (urgent || !('requestIdleCallback' in window)) {
      invokeCallback(callback, reportData)
      return
    }

    // 普通上报：空闲时回调，不阻塞主线程
    inFlight.push(reportData)
    ;(window as unknown as { requestIdleCallback: RequestIdleCallback }).requestIdleCallback(
      () => {
        const index = inFlight.indexOf(reportData)
        // 页面隐藏时已经送达过
        if (index < 0) return
        inFlight.splice(index, 1)
        invokeCallback(callback, reportData)
      },
      { timeout: 3000 }
    )
  }
}

function invokeCallback(callback: (data: IReportData) => void, reportData: IReportData): void {
  try {
    callback(reportData)
  } catch (error) {
    console.error('[web-performance] reportCallback error:', error)
  }
}

export default createReporter
