import type { IMetrics, IMetricsObj } from '../types'
import { metricsName } from '../constants'

/**
 * 指标存储：Map<name, {name, value, score}>
 *
 * 除读写外承担批量上报的两件事（编排层的离场 flush 依赖）：
 *  - 定稿器：指标把「hidden 时的终值计算」登记到这里，由 flush 先于取数统一执行。
 *    指标各自监听 hidden 的话，与 flush 的先后取决于注册顺序（INP/FPS/FCP 晚于 flush 注册），
 *    关标签时 flush 先发快照、指标才定稿，终值随 requestIdleCallback 一起丢。
 *  - 待报集合：set 即记为待报，drain 取走后标记已报。按指标记，不是全局一次——
 *    首次 flush 之后才采到的指标（自定义 mark、后台加载完的 NT）下次 flush 照报，不丢也不重。
 */
class MetricsStore {
  state: Map<metricsName | string, IMetrics>
  private pending = new Set<metricsName | string>()
  private finalizers: Array<() => void> = []
  /** 当前视图标识（路由切换时更新）；undefined = 没有视图来源（引擎独立使用），指标不带 viewId */
  private viewId: string | undefined

  constructor() {
    this.state = new Map<metricsName | string, IMetrics>()
  }

  setViewId(viewId: string | undefined): void {
    this.viewId = viewId
  }

  /**
   * 入库，返回带上当前视图 id 的指标（定稿 / 采集时刻打标，SPA 软导航归因）。
   * pending=false 只更新快照、不进待报集合——给「视图结束时已经单独报过」的指标用，离场 flush 不会再报一遍。
   */
  set(key: metricsName | string, value: IMetrics, pending = true): IMetrics {
    const metrics: IMetrics = this.viewId === undefined ? value : { ...value, viewId: this.viewId }
    this.state.set(key, metrics)
    if (pending) this.pending.add(key)
    return metrics
  }

  /** 登记定稿器（每个只执行一次，首次 flush 时触发） */
  addFinalizer(finalizer: () => void): void {
    this.finalizers.push(finalizer)
  }

  /**
   * 执行全部待跑的定稿器。离场路径：单个定稿器抛错就地隔离，
   * 不允许监控引擎自己的异常打进宿主的卸载流程，也不拖累其余指标。
   */
  runFinalizers(): void {
    const due = this.finalizers
    this.finalizers = []
    for (const finalizer of due) {
      try {
        finalizer()
      } catch {
        /* 离场路径静默隔离；该指标不上报，其余照常 */
      }
    }
  }

  /** 取走尚未上报的指标快照并标记已报（批量形态的 flush 调用；没有新数据时返回空对象） */
  drain(): IMetricsObj {
    const obj: IMetricsObj = {}
    this.pending.forEach((key) => {
      const metrics = this.state.get(key)
      if (metrics) obj[key] = metrics
    })
    this.pending.clear()
    return obj
  }

  get(key: metricsName | string): IMetrics {
    return this.state.get(key) as IMetrics
  }

  has(key: metricsName | string): boolean {
    return this.state.has(key)
  }

  clear(): void {
    this.state.clear()
    this.pending.clear()
  }

  getValues(): IMetricsObj {
    const obj: IMetricsObj = {}
    this.state.forEach((value, key) => {
      obj[key] = value
    })
    return obj
  }
}

export default MetricsStore
