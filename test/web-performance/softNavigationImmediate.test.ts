// @vitest-environment jsdom
/**
 * SPA 软导航在立即形态（immediately=true，引擎独立使用的缺省）下的编排，以及引擎对事件源的路由订阅。
 * 编排层独占文件——整个文件只构造一个 WebVitals（§4.5），用例按页面生命周期顺序推进。
 *
 * 引擎对事件源的路由只订阅一次、内部转发给需要路由通知的指标（CCP 结束首访期）和视图收尾。
 * 此前各指标自己向事件源订阅：事件总线对同 type 同 id 的重复订阅是拒绝而不是替换，
 * 多一个订阅方就有一个被静默丢掉。这里把「订阅次数」和「两方都收到通知」都钉住。
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { WebVitals } from '../../packages/web-performance/src/index'
import { metricsName } from '../../packages/web-performance/src/constants'

type Metrics = { name: string; value: unknown; viewId?: string }
type Report = { names: string[]; data: Record<string, Metrics> }

/** 立即形态下上报以单条 IMetrics 为主（{ name, value, viewId }），批量才是 IMetricsObj：统一成按名字索引 */
function toReport(data: unknown): Report {
  const d = data as Record<string, unknown>
  if (typeof d['name'] === 'string') {
    return { names: [d['name']], data: { [d['name']]: d as Metrics } }
  }
  return { names: Object.keys(d), data: d as Record<string, Metrics> }
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
}

const entry = (props: object): PerformanceEntry =>
  ({ entryType: '', name: '', startTime: 0, duration: 0, ...props }) as unknown as PerformanceEntry

const reports: Report[] = []
let po: { emit: (entry: PerformanceEntry) => void }
let engine: WebVitals
let route: () => void
let routeSubscriptions = 0
let requestDone: ((url: string) => void) | undefined
let currentViewId = '/home'

const microtasks = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}
const macrotask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

beforeAll(async () => {
  // 非紧急上报立即送达：视图收尾的报价在路由切换的当下就能观察到
  vi.stubGlobal(
    'requestIdleCallback',
    vi.fn((cb: () => void) => {
      cb()
      return 1
    })
  )
  vi.stubGlobal('cancelIdleCallback', vi.fn())
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1)
  )
  vi.stubGlobal('cancelAnimationFrame', vi.fn())

  const handlers = new Map<string, Array<(entry: PerformanceEntry) => void>>()
  class FakePO {
    static supportedEntryTypes = [
      'largest-contentful-paint',
      'paint',
      'event',
      'longtask',
      'long-animation-frame',
      'layout-shift',
    ]
    private connected = true
    constructor(private cb: (list: { getEntries: () => PerformanceEntry[] }) => void) {}
    observe(options: PerformanceObserverInit & { type: string }): void {
      const deliver = (entry: PerformanceEntry): void => {
        if (this.connected) this.cb({ getEntries: () => [entry] })
      }
      handlers.set(options.type, [...(handlers.get(options.type) ?? []), deliver])
    }
    disconnect(): void {
      this.connected = false
    }
    takeRecords(): PerformanceEntry[] {
      return []
    }
  }
  vi.stubGlobal('PerformanceObserver', FakePO)
  po = { emit: (entry) => (handlers.get(entry.entryType) ?? []).forEach((h) => h(entry)) }

  engine = new WebVitals({
    appId: 'app',
    version: '1.0.0',
    immediately: true,
    eventSource: {
      onRequest(complete) {
        requestDone = complete
      },
      onRoute(cb) {
        routeSubscriptions += 1
        route = cb
      },
    },
    getViewId: () => currentViewId,
    reportCallback: (reportData) => {
      reports.push(toReport(reportData.data))
    },
  })
  if (document.readyState !== 'complete') window.dispatchEvent(new Event('pageshow'))
  await macrotask()
})

describe('路由通知的转发与立即形态下的视图收尾', () => {
  afterEach(() => setVisibility('visible'))

  it('T1 路由切换：CCP 经引擎的转发结束首访期并上报，视图收尾在同一次切换里报出', async () => {
    // 首屏：一个关键请求完成 + pageshow → ACT / CCP 入库（CCP 只在首访期间采集）
    requestDone!('/api/cart')
    window.dispatchEvent(new Event('pageshow'))
    await macrotask()
    await macrotask()
    expect(engine.getCurrentMetrics()[metricsName.CCP]).toBeDefined()
    expect(engine.getCurrentMetrics()[metricsName.ACT]).toBeDefined()

    const before = reports.length
    currentViewId = '/list'
    route()

    const emitted = reports
      .slice(before)
      .flatMap((r) => r.names)
      .sort()
    expect(emitted).toEqual(
      [
        metricsName.ACT,
        metricsName.CCP,
        metricsName.CLS, // 视图收尾：没有位移的视图也报 CLS 0
      ].sort()
    )
    // 转发先于视图收尾：两者都带着切换前那个视图的 id
    expect(reports[before].data[metricsName.ACT].viewId).toBe('/home')
    expect(reports[before + 2].data[metricsName.CLS].viewId).toBe('/home')
    // 首访期已结束：之后的请求不再产生 ACT
    requestDone!('/api/other')
    await macrotask()
    expect(engine.getCurrentMetrics()[metricsName.ACT]).toBeDefined()
    expect(reports.length).toBe(before + 3)
    await microtasks()
  })

  it('T2 引擎对事件源只订阅一次路由', () => {
    expect(routeSubscriptions).toBe(1)
  })

  it('T3 每个视图的 LCP 各报一次，带定稿时刻的 viewId；离场定稿的最后视图只报一次', async () => {
    // 当前视图 /list
    const before = reports.length
    po.emit(entry({ entryType: 'largest-contentful-paint', startTime: 1800 }))
    currentViewId = '/detail'
    route()
    expect(reports).toHaveLength(before + 1)
    expect(reports[before].names).toEqual([metricsName.CLS, metricsName.LCP])
    expect(reports[before].data[metricsName.LCP]).toMatchObject({ value: 1800, viewId: '/list' })
    await microtasks()

    po.emit(entry({ entryType: 'largest-contentful-paint', startTime: 3000 }))
    const mid = reports.length
    setVisibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    // 离场：LCP、CLS 各一次（紧急通道），视图 id 是最后这个视图的（RT 也在这一刻快照，不在断言范围内）
    const leaving = reports.slice(mid)
    expect(
      leaving
        .flatMap((r) => r.names)
        .filter((name) => name === metricsName.LCP || name === metricsName.CLS)
        .sort()
    ).toEqual([metricsName.CLS, metricsName.LCP].sort())
    expect(reports.slice(mid).flatMap((r) => Object.values(r.data))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: metricsName.LCP, value: 3000, viewId: '/detail' }),
      ])
    )
  })

  it('T4 再隐藏 N 次零上报；LCP 三个视图各一次', () => {
    const before = reports.length
    for (let i = 0; i < 3; i++) {
      setVisibility('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      setVisibility('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
    }
    expect(reports).toHaveLength(before)

    const lcp = reports.flatMap((r) => (r.data[metricsName.LCP] ? [r.data[metricsName.LCP]] : []))
    expect(lcp.map((m) => [m.viewId, m.value])).toEqual([
      ['/list', 1800],
      ['/detail', 3000],
    ])
  })
})
