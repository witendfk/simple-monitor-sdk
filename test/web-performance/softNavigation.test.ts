// @vitest-environment jsdom
/**
 * SPA 软导航（批 4 第 3 组 D-04）：路由切换即视图边界。编排层独占文件——整个文件只构造一个
 * WebVitals（§4.5），用例按页面生命周期顺序推进。
 *
 * 此前：LCP 终身只取首次值（`store.has`），性能指标的 viewId 取的是 flush 时刻的信封上下文——
 * 一个 SPA 会话的全部性能数据都记在最后一个路由名下。
 * 现在：LCP / CLS / INP / long-task / long-frame 在路由切换时按视图定稿上报（带这个视图的 viewId）、
 * 从头累计；其余指标在采到时打标。定稿上报走非紧急通道，requestIdleCallback 桩成立即触发。
 *
 * 浏览器事实（Chromium 131 实测，探针结论写进了 SPEC §2.2）：用户首次输入之后 Chrome 不再产生
 * LCP 候选——所以「新视图一个 LCP」只对没有输入的导航成立，T2 钉住 SDK 在这种情况下不造数。
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { WebVitals } from '../../packages/web-performance/src/index'
import { metricsName } from '../../packages/web-performance/src/constants'

type Metrics = { name: string; value: unknown; viewId?: string }
type Report = { names: string[]; data: Record<string, Metrics> }

/** 单条上报 data 是 IMetrics；批量上报 data 是 IMetricsObj { [name]: IMetrics } */
function metricNames(data: unknown): string[] {
  const d = data as Record<string, unknown>
  return typeof d['name'] === 'string' ? [d['name']] : Object.keys(d)
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
}

const entry = (props: object): PerformanceEntry =>
  ({ entryType: '', name: '', startTime: 0, duration: 0, ...props }) as unknown as PerformanceEntry

const reports: Report[] = []
let po: { emit: (entry: PerformanceEntry) => void }
let engine: WebVitals
/** 引擎登记到事件源上的路由回调 */
let route: () => void
/** 模拟 client.viewId：浏览器采集层的路由订阅负责更新它 */
let currentViewId = '/home'
/** 让视图来源抛错（T6） */
let viewIdThrows = false

const microtasks = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

beforeAll(async () => {
  // 非紧急上报立即送达：视图定稿的报价在路由切换的当下就能观察到
  vi.stubGlobal(
    'requestIdleCallback',
    vi.fn((cb: () => void) => {
      cb()
      return 1
    })
  )
  vi.stubGlobal('cancelIdleCallback', vi.fn())
  // rAF 永不回调：FPS 一帧都采不到，不干扰断言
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
    immediately: false, // @simple-monitor/web 的默认形态
    eventSource: {
      onRequest() {},
      onRoute(cb) {
        route = cb
      },
    },
    getViewId: () => {
      if (viewIdThrows) throw new Error('view source exploded')
      return currentViewId
    },
    reportCallback: (reportData) => {
      reports.push({
        names: metricNames(reportData.data),
        data: reportData.data as Record<string, Metrics>,
      })
    },
  })

  // afterLoad / initPaint 在 readyState=complete 时走 setTimeout；等 INP/FPS/NT 注册完
  if (document.readyState !== 'complete') window.dispatchEvent(new Event('pageshow'))
  await new Promise((resolve) => setTimeout(resolve, 0))
})

describe('路由切换即视图边界（批量形态）', () => {
  afterEach(() => setVisibility('visible'))

  it('T1 路由切换：当前视图的 LCP 当即上报、带这个视图的 viewId；新视图的 LCP 属于新视图', async () => {
    const before = reports.length
    po.emit(entry({ entryType: 'largest-contentful-paint', startTime: 900 }))
    // 浏览器采集层的路由订阅先跑：路由回调到来时 client.viewId 已经是新视图
    currentViewId = '/list'
    route()

    expect(reports).toHaveLength(before + 1)
    expect(reports[before].names).toEqual([metricsName.CLS, metricsName.LCP])
    expect(reports[before].data[metricsName.LCP]).toMatchObject({ value: 900, viewId: '/home' })
    expect(reports[before].data[metricsName.CLS].viewId).toBe('/home')
    // 切换之后入库的快照仍是旧视图的 id（收尾发生在切换之前）
    expect(engine.getCurrentMetrics()[metricsName.LCP].viewId).toBe('/home')

    await microtasks()
    const mid = reports.length
    po.emit(entry({ entryType: 'largest-contentful-paint', startTime: 1800 }))
    currentViewId = '/detail'
    route()

    expect(reports).toHaveLength(mid + 1)
    expect(reports[mid].data[metricsName.LCP]).toMatchObject({ value: 1800, viewId: '/list' })
    await microtasks()
  })

  it('T2 首次输入之后切换路由：LCP 不再按视图上报（Chrome 不再给候选，SDK 不造数）', async () => {
    // 当前视图 /detail
    po.emit(entry({ entryType: 'largest-contentful-paint', startTime: 3000 }))
    window.dispatchEvent(new Event('click')) // 首次输入：本视图的 LCP 定格（批量形态只落 store）

    const before = reports.length
    currentViewId = '/search'
    route()
    expect(reports).toHaveLength(before + 1)
    expect(reports[before].names).toEqual([metricsName.CLS])
    await microtasks()
  })

  it('T3 CLS / INP / long-task / long-frame：按视图定稿后从头累计；视图 id 的读取不依赖订阅顺序', async () => {
    // 当前视图 /search
    po.emit(
      entry({ entryType: 'layout-shift', value: 0.2, startTime: 5000, hadRecentInput: false })
    )
    po.emit(
      entry({ entryType: 'event', name: 'click', duration: 300, startTime: 5100, interactionId: 1 })
    )
    po.emit(entry({ entryType: 'longtask', name: 'self', duration: 120, startTime: 5200 }))
    po.emit(
      entry({
        entryType: 'long-animation-frame',
        startTime: 5300,
        duration: 200,
        blockingDuration: 150,
        scripts: [{ invoker: 'BUTTON#go.onclick', duration: 180 }],
      })
    )

    const before = reports.length
    route()
    // 这一次反过来：视图 id 在路由回调返回之后才更新（订阅顺序靠后的采集层）
    currentViewId = '/cart'

    expect(reports).toHaveLength(before + 1)
    const viewEnd = reports[before]
    expect([...viewEnd.names].sort()).toEqual(
      [metricsName.CLS, metricsName.LONG_TASK, metricsName.LONG_FRAME, metricsName.INP].sort()
    )
    for (const metrics of Object.values(viewEnd.data)) expect(metrics.viewId).toBe('/search')
    expect(viewEnd.data[metricsName.CLS].value).toBe(0.2)
    expect(viewEnd.data[metricsName.INP].value).toMatchObject({ duration: 300 })
    expect(viewEnd.data[metricsName.LONG_TASK].value).toBe(1)
    expect(viewEnd.data[metricsName.LONG_FRAME].value).toBe(1)

    // 新视图从 0 计起
    await microtasks()
    po.emit(
      entry({ entryType: 'layout-shift', value: 0.1, startTime: 7000, hadRecentInput: false })
    )
    po.emit(
      entry({
        entryType: 'event',
        name: 'keydown',
        duration: 100,
        startTime: 7100,
        interactionId: 2,
      })
    )
    const mid = reports.length
    currentViewId = '/done'
    route()

    expect(reports).toHaveLength(mid + 1)
    expect(reports[mid].names).toEqual([metricsName.CLS, metricsName.INP])
    expect(reports[mid].data[metricsName.CLS].value).toBe(0.1)
    expect(reports[mid].data[metricsName.CLS].viewId).toBe('/cart')
    expect(reports[mid].data[metricsName.INP].value).toMatchObject({
      duration: 100,
      eventName: 'keydown',
    })
    await microtasks()
  })

  it('T3b 同一个任务里连续两次路由变更（重定向链）只算一次视图边界：刚结束的视图不用 0 值再报一遍', async () => {
    // 当前视图 /done（T3 的最后一次切换）
    po.emit(
      entry({ entryType: 'layout-shift', value: 0.05, startTime: 8000, hadRecentInput: false })
    )
    const before = reports.length
    currentViewId = '/redirect-a'
    route()
    currentViewId = '/redirect-b'
    route()

    expect(reports).toHaveLength(before + 1)
    expect(reports[before].names).toEqual([metricsName.CLS])
    expect(reports[before].data[metricsName.CLS]).toMatchObject({ value: 0.05, viewId: '/done' })
    await microtasks()

    // 之后入库的指标带最终那个视图的 id
    const mid = reports.length
    currentViewId = '/last'
    route()
    expect(reports).toHaveLength(mid + 1)
    expect(reports[mid].data[metricsName.CLS]).toMatchObject({ value: 0, viewId: '/redirect-b' })
    await microtasks()
  })

  it('T4 路由切换与隐藏落在同一个任务里：离场定稿的指标归最后那个视图（不等微任务切视图）', async () => {
    const before = reports.length
    currentViewId = '/last-minute'
    route()
    setVisibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))

    // 视图收尾（/last 的 CLS 0）与离场 flush（最后视图的定稿值）是两次上报
    expect(reports).toHaveLength(before + 2)
    expect(reports[before].data[metricsName.CLS]).toMatchObject({ value: 0, viewId: '/last' })
    // 待报集合里混着几个视图：初始视图采到的、首次输入时定格的、最后视图定稿的
    const { names, data } = reports[before + 1]
    expect(names).toContain(metricsName.PI)
    expect(data[metricsName.PI].viewId).toBe('/home')
    expect(data[metricsName.LCP]).toMatchObject({ value: 3000, viewId: '/detail' })
    expect(data[metricsName.CLS]).toMatchObject({ value: 0, viewId: '/last-minute' })
    expect(new Set(names).size).toBe(names.length)
  })

  it('T5 再隐藏 N 次零上报；每个视图的每个指标恰好报了一次', () => {
    const before = reports.length
    for (let i = 0; i < 3; i++) {
      setVisibility('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      setVisibility('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
    }
    expect(reports).toHaveLength(before)

    // LCP：/home 900、/list 1800（视图结束时各报一次）+ /detail 3000（首次输入定格，离场批里报）
    const lcp = reports.flatMap((r) => (r.data[metricsName.LCP] ? [r.data[metricsName.LCP]] : []))
    expect(lcp.map((m) => [m.viewId, m.value])).toEqual([
      ['/home', 900],
      ['/list', 1800],
      ['/detail', 3000],
    ])
    // CLS：每个视图一次——视图结束时（/home /list /detail /search /cart /done /redirect-b /last；
    // 重定向链不多报 /done）+ 最后视图 /last-minute 的离场定稿
    const cls = reports.flatMap((r) => (r.data[metricsName.CLS] ? [r.data[metricsName.CLS]] : []))
    expect(cls.map((m) => m.viewId)).toEqual([
      '/home',
      '/list',
      '/detail',
      '/search',
      '/cart',
      '/done',
      '/redirect-b',
      '/last',
      '/last-minute',
    ])
  })

  it('T6 视图来源抛错：按「没有视图」处理，异常不打回宿主的路由流程', async () => {
    viewIdThrows = true
    const before = reports.length
    expect(() => route()).not.toThrow()
    await microtasks()
    // 这次收尾的指标是在最后一个已知视图里采到的，仍带那个视图的 id；视图切换之后来源读不出值，不再打标
    expect(reports).toHaveLength(before + 1)
    expect(reports[before].data[metricsName.CLS]).toMatchObject({
      value: 0,
      viewId: '/last-minute',
    })

    const mid = reports.length
    expect(() => route()).not.toThrow()
    expect(reports).toHaveLength(mid + 1)
    expect(reports[mid].data[metricsName.CLS]).toMatchObject({ value: 0 })
    expect('viewId' in reports[mid].data[metricsName.CLS]).toBe(false)
  })
})
