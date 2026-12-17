// @vitest-environment jsdom
/**
 * 性能事件的 viewId（批 4 第 3 组 D-04，门面层）。独立文件：门面走默认 client + 全局 INIT_FLAG，
 * 并给 history 打补丁。
 *
 * 此前：`toPerformanceReport` 把一批指标并成一个性能事件，信封的 `context.viewId` 是组装时刻的
 * 视图——SPA 会话的全部性能事件都挂在最后一个路由名下。
 * 现在：引擎给每个指标带定稿时刻的 viewId，门面按它把一批指标拆成多个性能事件，
 * 事件的 `viewId` 就是 wire 上 `perf.viewId`。断言读 fetch 桩里的信封（线上形态）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getDefaultMonitorClient, resetDefaultMonitorClient } from '@simple-monitor/core'
import { __resetInstrumentationForTest } from '../../packages/browser/src/index'
import { init as initWeb, flush } from '../../packages/web/src/index'
import { stubFetch, type WireEnvelope } from '../core/helpers/wire'

type PerfOnWire = Extract<WireEnvelope['events'][number], { kind?: string }> & {
  viewId?: string
  metrics: Array<{ name: string; value: number }>
}

const entry = (props: object): PerformanceEntry =>
  ({ entryType: '', name: '', startTime: 0, duration: 0, ...props }) as unknown as PerformanceEntry

function perfEvents(envelopes: WireEnvelope[]): PerfOnWire[] {
  return envelopes.flatMap((e) => e.events).filter((e) => e.kind === 'perf') as PerfOnWire[]
}

const withMetric = (events: PerfOnWire[], name: string): PerfOnWire[] =>
  events.filter((e) => e.metrics.some((m) => m.name === name))

describe('门面：性能事件带定稿时刻的视图', () => {
  let po: { emit: (entry: PerformanceEntry) => void }

  beforeEach(() => {
    resetFacade()
    history.replaceState({}, '', '/home')
  })
  afterEach(() => {
    history.replaceState({}, '', '/')
    vi.unstubAllGlobals()
    delete (navigator as unknown as Record<string, unknown>).sendBeacon
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  })

  function resetFacade(): void {
    resetDefaultMonitorClient()
    __resetInstrumentationForTest()
    delete (globalThis as Record<string, unknown>).__Monitor__init__
    vi.restoreAllMocks()
  }

  it('路由切换后新视图的 LCP 是独立的性能事件、viewId 是新路由；离场那批按视图拆成多个事件', async () => {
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
    stubFetch()
    // 离场 flush 走批量通道的 leaving 状态：信封经 navigator.sendBeacon 发出（jsdom 没有，桩在 navigator 上）
    const beacon = vi.fn(() => true)
    Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true })
    const client = getDefaultMonitorClient()
    const send = vi.spyOn(client, 'send')

    expect(initWeb({ dsn: 'http://localhost/report', apikey: 'k' })).toBe(true)
    // initPaint 走 setTimeout（readyState 已 complete）
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (let i = 0; i < 4; i++) await Promise.resolve()
    expect(client.viewId).toBe('/home')

    const perfCalls = (): Array<{ viewId?: string; metrics: Record<string, unknown> }> =>
      send.mock.calls.map((call) => call[0]).filter((data) => data?.eventType === 'performance')
    const lcp = (startTime: number): void =>
      po.emit(entry({ entryType: 'largest-contentful-paint', startTime }))
    /** 视图切换在微任务里完成：真实页面里两次导航之间隔着任务边界，这里显式让微任务跑完 */
    const settleView = async (): Promise<void> => {
      for (let i = 0; i < 4; i++) await Promise.resolve()
    }

    lcp(900)
    // 初始视图里采到的 FCP：留在待报集合里，直到离场 flush 才交出去
    po.emit(
      entry({ entryType: 'paint', name: 'first-contentful-paint', startTime: 560, duration: 0 })
    )
    history.pushState({}, '', '/list')
    // 视图定稿的非紧急上报：jsdom 没有 requestIdleCallback，上报器同步降级
    expect(perfCalls()).toHaveLength(1)
    expect(perfCalls()[0].viewId).toBe('/home')
    expect(perfCalls()[0].metrics['largest-contentful-paint']).toMatchObject({ value: 900 })
    await settleView()

    lcp(1800)
    history.pushState({}, '', '/detail')
    expect(perfCalls()).toHaveLength(2)
    expect(perfCalls()[1].viewId).toBe('/list')
    expect(perfCalls()[1].metrics['largest-contentful-paint']).toMatchObject({ value: 1800 })
    await settleView()

    // 离场 flush：待报集合里混着初始视图的 FCP 与最后视图的 CLS / RT
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await expect(flush()).resolves.toBe(true)

    const envelopes: WireEnvelope[] = beacon.mock.calls.map(([, body]) =>
      JSON.parse(body as string)
    )
    const events = perfEvents(envelopes)
    expect(
      withMetric(events, 'largest-contentful-paint').map((e) => [
        e.viewId,
        e.metrics.find((m) => m.name === 'largest-contentful-paint')?.value,
      ])
    ).toEqual([
      ['/home', 900],
      ['/list', 1800],
    ])
    // 初始视图的 FCP 归初始视图，不和最后视图的指标挤在一个事件里
    const fcpEvent = withMetric(events, 'first-contentful-paint')[0]
    expect(fcpEvent.viewId).toBe('/home')
    expect(fcpEvent.metrics.map((m) => m.name)).toEqual(['first-contentful-paint'])
    const lastCls = withMetric(events, 'cumulative-layout-shift').at(-1)!
    expect(lastCls.viewId).toBe('/detail')
    expect(lastCls.metrics.map((m) => m.name)).toContain('resource-timing')
    // 每个事件的 viewId 都落到了 wire 上
    for (const e of events) expect(typeof e.viewId).toBe('string')
  })
})
