/**
 * Simple Monitor SDK - Web Performance（独立引擎，对齐 encode 架构）
 *
 * 决策（路线图 3.1）：
 *  - 采 INP，不采 FID（FID 已于 2024-03-12 被 INP 取代为 Core Web Vital）
 *  - 自研 PerformanceObserver 采集 + buffered flag + getFirstHiddenTime 处理页面隐藏
 *  - 独立引擎：经 reportCallback 把数据交还业务，不耦合 core transportData
 *  - 评分用 Chrome 对数正态分布模型
 *  - RT（Resource Timing）：定位慢资源文件，单文件 duration >= 阈值即上报
 */
import type { IConfig, IWebVitals, IMetricsObj, IEventSource, IReportHandler } from './types'
export type { IEventSource } from './types'
import generateUniqueID from './utils/generateUniqueID'
import { afterLoad, beforeUnload, unload } from './utils'
import { onHidden } from './lib/onHidden'
import { beginLifecycle, endLifecycle, later, listen, type Disposer } from './lib/lifecycle'
import createReporter from './lib/createReporter'
import MetricsStore from './lib/store'
import { measure } from './lib/measureCustomMetrics'
import { setMark, clearMark, getMark, hasMark } from './lib/markHandler'
import { initNavigationTiming } from './metrics/getNavigationTiming'
import { initDeviceInfo } from './metrics/getDeviceInfo'
import { initNetworkInfo } from './metrics/getNetworkInfo'
import { initPageInfo } from './metrics/getPageInfo'
import { initFP } from './metrics/getFP'
import { initFCP } from './metrics/getFCP'
import { initINP } from './metrics/getINP'
import { initLCP } from './metrics/getLCP'
import { initFPS } from './metrics/getFPS'
import { initCLS } from './metrics/getCLS'
import { initCCP } from './metrics/getCCP'
import { initResourceTiming } from './metrics/getResourceTiming'
import { initLongTask } from './metrics/getLongTask'

// 模块级句柄（getCurrentMetrics/setEndMark 等实例 API 需要访问最近一次构造的实例状态）。
// 同一时刻只支持一个活着的实例；destroy 之后可以再建新的（L-07）。各指标的回调闭包持有
// 构造时传进去的那一份 store / report，不经过这两个变量，所以旧实例不会被新实例串到。
let metricsStore: MetricsStore
let reporter: IReportHandler

class WebVitals implements IWebVitals {
  immediately: boolean = false
  /** 本实例登记的清理动作（监听 / 定时器 / observer），destroy 时统一执行 */
  private readonly disposers: Disposer[]
  private destroyed = false

  constructor(config: IConfig) {
    if (typeof window === 'undefined') {
      // SSR 安全：性能采集依赖浏览器 API，服务端渲染环境直接跳过（什么都没装，也没有可清理的）
      this.disposers = []
      return
    }
    this.disposers = beginLifecycle()
    const {
      appId,
      version,
      reportCallback,
      immediately = false,
      isCustomEvent = false,
      logFpsCount = 5,
      apiConfig = {},
      hashHistory = true,
      excludeRemotePath = [],
      maxWaitCCPDuration = 30 * 1000,
      scoreConfig = {},
      resourceThreshold = 300,
      resourceTopN = 10,
      eventSource,
    } = config

    this.immediately = immediately

    const sessionId = generateUniqueID()
    window.__monitor_sessionId__ = sessionId
    const deliver = createReporter(sessionId, appId as string, version as string, reportCallback)
    // 实例自己的上报口：destroy 之后静音——旧实例的回调即使被页面事件唤醒，也不会再上报
    const report: IReportHandler = (metrics, urgent) => {
      if (!this.destroyed) deliver(metrics, urgent)
    }
    metricsStore = new MetricsStore()
    // 指标的注册一律用实例自己的这两份，不读模块级变量
    const store = metricsStore
    reporter = report

    initPageInfo(store, report, immediately)
    initNetworkInfo(store, report, immediately)
    initDeviceInfo(store, report, immediately)
    initCLS(store, report, immediately, scoreConfig)
    initLCP(store, report, immediately, scoreConfig)
    initCCP(
      store,
      report,
      isCustomEvent,
      apiConfig,
      hashHistory,
      excludeRemotePath,
      maxWaitCCPDuration,
      immediately,
      scoreConfig,
      eventSource as IEventSource | undefined
    )
    // 资源耗时：hidden/unload 时快照慢资源 Top-N（阈值可配；批量形态作为定稿器由 flush 触发）
    initResourceTiming(store, report, resourceThreshold, resourceTopN, immediately)
    // 长任务：hidden 时终值上报（定位主线程阻塞源，M3）
    initLongTask(store, report, immediately)

    // FP/FCP 注册时机：晚于 load 注入（动态加载/运营脚本）时 pageshow 已错过，
    // 退化为 once 监听会永久缺失——readyState 已 complete 则立即采集（M3 修复）
    const initPaint = (): void => {
      // 定时器 / pageshow 到来之前实例已被销毁：不再注册新的 observer
      if (this.destroyed) return
      initFP(store, report, immediately, scoreConfig)
      initFCP(store, report, immediately, scoreConfig)
    }
    if (document.readyState === 'complete') {
      later(initPaint)
    } else {
      listen(window, isCustomEvent ? 'custom-contentful-paint' : 'pageshow', initPaint, {
        once: true,
        capture: true,
      })
    }

    afterLoad(() => {
      if (this.destroyed) return
      initNavigationTiming(store, report, immediately)
      initINP(store, report, immediately, scoreConfig)
      initFPS(store, report, logFpsCount as number, immediately)
    })

    // immediately=false（批量形态）：页面隐藏 / 卸载时批量上报。每次都是
    // 「定稿终值 → 取走尚未上报的指标 → 紧急上报」：
    //  - 定稿器由各指标登记在 store 上，flush 先跑它们再取数——指标不各自监听 hidden，
    //    否则先后取决于注册顺序（INP/FPS/FCP 晚于这里的监听），关标签时终值赶不上；
    //  - 按指标记已报：来回切标签不重报，首次 flush 之后才采到的（自定义 mark、后台加载完的 NT）下次照报；
    //  - 必须同步（urgent=true）：requestIdleCallback 在页面销毁后不执行。
    if (!immediately) {
      const flush = (): void => {
        if (this.destroyed) return
        store.runFinalizers()
        const pending = store.drain()
        if (Object.keys(pending).length > 0) report(pending, true)
      }
      ;[beforeUnload, unload, onHidden].forEach((fn) => fn(flush))
    }
  }

  getCurrentMetrics(): IMetricsObj {
    return metricsStore.getValues()
  }

  /**
   * 销毁：摘掉本实例登记的全部监听、取消定时器、断开 PerformanceObserver，上报口静音。
   * 之后可以新建实例。页面级的事实（「页面首次隐藏时间」）不随实例销毁。
   */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    endLifecycle(this.disposers)
  }

  private static dispatchCustomEvent(): void {
    const event = document.createEvent('Events')
    event.initEvent('custom-contentful-paint', false, true)
    document.dispatchEvent(event)
  }

  setStartMark(markName: string): void {
    setMark(`${markName}_start`)
  }

  setEndMark(markName: string): void {
    if (this.destroyed) return
    setMark(`${markName}_end`)

    if (hasMark(`${markName}_start`)) {
      const value = measure(`${markName}Metrics`, markName)
      this.clearMark(markName)
      const metrics = { name: `${markName}Metrics`, value }
      metricsStore.set(`${markName}Metrics`, metrics)
      if (this.immediately) {
        reporter(metrics)
      }
    } else {
      const value = getMark(`${markName}_end`)?.startTime
      this.clearMark(markName)
      const metrics = { name: `${markName}Metrics`, value }
      metricsStore.set(`${markName}Metrics`, metrics)
      if (this.immediately) {
        reporter(metrics)
      }
    }
  }

  clearMark(markName: string): void {
    clearMark(`${markName}_start`)
    clearMark(`${markName}_end`)
  }

  customContentfulPaint(): void {
    if (this.destroyed) return
    later(() => {
      WebVitals.dispatchCustomEvent()
    })
  }
}

export { WebVitals }
