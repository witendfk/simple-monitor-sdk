import type { IMetrics, IMetricsObj } from '../types'

/**
 * 逐个执行回调，单个抛错就地隔离：这些回调跑在宿主的路由流程里（SPA 路由切换的监听器内），
 * 监控引擎自己的异常不允许打回去，也不拖累其余回调。返回每个回调的结果（抛错的为 undefined）。
 */
export function runIsolated(callbacks: Array<() => unknown>): unknown[] {
  return callbacks.map((callback) => {
    try {
      return callback()
    } catch {
      /* 就地隔离：该回调这次不生效，其余照常 */
      return undefined
    }
  })
}

/**
 * 路由切换时收尾当前视图：跑一遍视图级指标登记的收尾（定稿本视图的值、清空累加器），
 * 把有数据的指标按名字收成一批。视图没有数据的指标不出现（不报 0 之外的空指标）。
 */
export function collectViewEnds(finalizers: Array<() => IMetrics | undefined>): IMetricsObj {
  const ended: IMetricsObj = {}
  for (const metrics of runIsolated(finalizers)) {
    if (metrics) ended[(metrics as IMetrics).name] = metrics as IMetrics
  }
  return ended
}
