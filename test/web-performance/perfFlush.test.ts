/**
 * 性能编排层的离场 flush（批 1 第 2 组 C-05）。
 *
 * 模块级状态 + 永久监听：整个文件只构造一个 WebVitals，用例按页面生命周期顺序推进。
 * requestIdleCallback 桩成「永不回调」：离场数据只要走了空闲通道，断言会直接失败
 * ——这正是 C-06 在编排层的证明（终值与批量数据同一次紧急 flush 送达）。
 *
 * 此前：批量 flush 同时挂在 beforeunload / unload / 不带 once 的 onHidden 上，每切走一次标签
 * 就把整个 store 再报一遍（实测 4 次）；指标各自监听 hidden，与 flush 的先后取决于注册顺序。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { WebVitals } from '../../packages/web-performance/src/index'
import { metricsName } from '../../packages/web-performance/src/constants'

/** 单条上报 data 是 IMetrics { name, value }；批量上报 data 是 IMetricsObj { [name]: IMetrics } */
function metricNames(data: unknown): string[] {
  const d = data as Record<string, unknown>
  return typeof d['name'] === 'string' ? [d['name']] : Object.keys(d)
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
}

const reports: Array<{ names: string[]; data: Record<string, unknown> }> = []
let po: { emit: (entry: PerformanceEntry) => void }

beforeAll(async () => {
  vi.stubGlobal(
    'requestIdleCallback',
    vi.fn(() => 1)
  )
  vi.stubGlobal('cancelIdleCallback', vi.fn())
  // rAF 永不回调：FPS 一帧都采不到（C-08 的编排层断言）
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
      'layout-shift',
    ]
    constructor(private cb: (list: { getEntries: () => PerformanceEntry[] }) => void) {}
    observe(options: PerformanceObserverInit & { type: string }): void {
      handlers.set(options.type, [
        ...(handlers.get(options.type) ?? []),
        (entry) => this.cb({ getEntries: () => [entry] }),
      ])
    }
    disconnect(): void {}
    takeRecords(): PerformanceEntry[] {
      return []
    }
  }
  vi.stubGlobal('PerformanceObserver', FakePO)
  po = { emit: (entry) => (handlers.get(entry.entryType) ?? []).forEach((h) => h(entry)) }

  new WebVitals({
    appId: 'app',
    version: '1.0.0',
    immediately: false, // @simple-monitor/web 的默认形态
    eventSource: {
      onRequest() {},
      onRoute() {},
    },
    reportCallback: (reportData) => {
      reports.push({
        names: metricNames(reportData.data),
        data: reportData.data as Record<string, unknown>,
      })
    },
  })

  // afterLoad / initPaint 在 readyState=complete 时走 setTimeout；等 INP/FPS/NT 注册完
  if (document.readyState !== 'complete') window.dispatchEvent(new Event('pageshow'))
  await new Promise((resolve) => setTimeout(resolve, 0))
})

describe('编排层离场 flush（批量形态）', () => {
  afterEach(() => setVisibility('visible'))

  it('关标签事件序列 → 一次紧急 flush 带走全部待报指标，每个指标恰好 1 次', () => {
    // INP 在 afterLoad 里才注册（晚于 flush 的监听）：终值必须仍在这同一次 flush 里
    po.emit({
      entryType: 'event',
      name: 'click',
      duration: 240,
      startTime: 500,
      interactionId: 7,
    } as unknown as PerformanceEntry)

    const before = reports.length
    setVisibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    // 同步送达：rIC 桩永不回调，能收到就说明走了紧急通道
    expect(reports.length).toBe(before + 1)

    // Chrome 关标签顺序：visibilitychange → pagehide → beforeunload → unload
    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(new Event('beforeunload'))
    window.dispatchEvent(new Event('unload'))
    expect(reports.length).toBe(before + 1)

    const { names, data } = reports[before]
    expect(names).toContain(metricsName.PI)
    expect(names).toContain(metricsName.CLS)
    expect(names).toContain(metricsName.INP)
    expect(names).toContain(metricsName.RT)
    expect((data[metricsName.INP] as { value: { duration: number } }).value.duration).toBe(240)
    // 一帧未采到：不记 0 入库
    expect(names).not.toContain(metricsName.FPS)
    expect(new Set(names).size).toBe(names.length)
  })

  it('回到可见后新采到的指标：下次 hidden 只报新增，不重报已报的', () => {
    setVisibility('visible')
    // 晚到的 FCP：上一轮 flush 之后才入 store
    po.emit({
      entryType: 'paint',
      name: 'first-contentful-paint',
      startTime: 560,
      duration: 0,
    } as unknown as PerformanceEntry)

    return Promise.resolve().then(() => {
      const before = reports.length
      setVisibility('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      expect(reports.length).toBe(before + 1)
      expect(reports[before].names).toEqual([metricsName.FCP])
    })
  })

  it('没有新增指标时，再隐藏 N 次零上报；page-information 全程恰好 1 次', () => {
    const before = reports.length
    for (let i = 0; i < 3; i++) {
      setVisibility('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      setVisibility('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
    }
    expect(reports.length).toBe(before)

    const all = reports.flatMap((r) => r.names)
    expect(all.filter((name) => name === metricsName.PI)).toHaveLength(1)
  })
})
