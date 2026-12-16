// @vitest-environment jsdom
/**
 * web 门面（facade）测试（M1）——独立文件：门面走默认 client + 全局 INIT_FLAG，
 * 需要干净的模块状态（与 browser 采集层测试文件隔离）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { resetDefaultMonitorClient, getDefaultMonitorClient } from '@simple-monitor/core'
import { __resetInstrumentationForTest } from '../../packages/browser/src/index'
import { init as initWeb, track, time, flush, captureMessage } from '../../packages/web/src/index'

describe('web 门面（facade）', () => {
  beforeEach(() => {
    resetDefaultMonitorClient()
    // browser 采集层绑定的是上一条用例的默认 client：不解除的话下一条的 init 会被当成重复而跳过
    __resetInstrumentationForTest()
    delete (globalThis as any).__Monitor__init__
    vi.restoreAllMocks()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  })

  it('L-04：门面转出 flush / track / time，默认 client 的缓冲经 flush() 全部发出', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })))
    vi.stubGlobal('fetch', fetchMock)
    expect(
      initWeb({
        dsn: 'http://localhost/report',
        apikey: 'k',
        performance: false,
        trackSampleRate: 1,
      })
    ).toBe(true)
    const client = getDefaultMonitorClient()

    // 手动 API 都落在默认 client 上；captureMessage 不等 send 的 promise
    captureMessage('via default client', { tag: 'facade' })
    track('signup', { plan: 'pro' })
    time('checkout')()
    expect(client.behavior.pendingCount).toBeGreaterThan(0)

    await expect(flush()).resolves.toBe(true)
    // 修复前：门面没有 flush / track / time 三个出口（undefined is not a function）
    expect(fetchMock).toHaveBeenCalledTimes(2) // 1 个错误信封 + 1 个行为信封（多条 track 合并）
    const bodies = fetchMock.mock.calls.map(([, init]) =>
      JSON.parse((init as RequestInit).body as string)
    )
    const behaviorEvents = bodies
      .filter((body) => body.events?.[0]?.kind === 'behavior')
      .flatMap((body) =>
        body.events.map((event: { behavior: { name: string } }) => event.behavior.name)
      )
    expect(behaviorEvents).toEqual(expect.arrayContaining(['signup', 'checkout']))
    expect(JSON.stringify(bodies)).toContain('via default client')
    expect(client.transport.bufferedCount).toBe(0)
    expect(client.behavior.pendingCount).toBe(0)
  })

  it('init 失败（缺 apikey）返回 false，不置全局标记、不启动性能采集', () => {
    expect(initWeb({ dsn: 'http://x' } as any)).toBe(false)
    expect((globalThis as any).__Monitor__init__).toBeUndefined()
  })

  it('init 成功置全局标记；重复 init 幂等返回 true', () => {
    const ok = initWeb({ dsn: 'http://localhost/report', apikey: 'k' })
    expect(ok).toBe(true)
    expect((globalThis as any).__Monitor__init__).toBe(true)
    expect(initWeb({ dsn: 'http://localhost/report', apikey: 'k' })).toBe(true)
  })

  it('performance:false 关闭性能采集', () => {
    // 仅验证不抛错且成功（性能引擎构造的断言在 web-performance 包测试中）
    expect(initWeb({ dsn: 'http://localhost/report', apikey: 'k', performance: false })).toBe(true)
  })

  it('性能批量 flush 经 client.send 上报：数值型指标带 score 与 detail，对象型保持扁平（C-04 胶水路径）', async () => {
    // jsdom 无 PerformanceObserver：注入按 entryType 路由的桩，让真实采集链产出一个数值型指标（FCP）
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
    const client = getDefaultMonitorClient()
    const send = vi.spyOn(client, 'send')
    expect(initWeb({ dsn: 'http://localhost/report', apikey: 'k' })).toBe(true)

    // initPaint 走 setTimeout（readyState 已 complete）：等它注册完再投递条目
    await new Promise((resolve) => setTimeout(resolve, 0))
    handlers.get('paint')?.forEach((deliver) =>
      deliver({
        entryType: 'paint',
        name: 'first-contentful-paint',
        startTime: 560,
        duration: 0,
      } as unknown as PerformanceEntry)
    )
    for (let i = 0; i < 4; i++) await Promise.resolve()
    expect(send).not.toHaveBeenCalled()

    // 离场 flush：定稿器 → 取走未报指标 → 紧急回调 → toPerformanceReport → client.send
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))

    const perfCalls = send.mock.calls
      .map((call) => call[0])
      .filter((data) => data?.eventType === 'performance')
    expect(perfCalls).toHaveLength(1)
    const { metrics } = perfCalls[0]

    // 数值型主值：{ value, score?, detail? }——修复前这里是裸的 560，score 整个丢掉
    expect(metrics['first-contentful-paint']).toEqual({
      value: 560,
      score: expect.any(Number),
    })
    expect(metrics['cumulative-layout-shift']).toMatchObject({ value: 0 })
    // 对象型主值扁平传递（core 从顶层读 pageLoad / duration / slowTop）
    expect(metrics['page-information']).toEqual(
      expect.objectContaining({ host: window.location.host })
    )
    expect(metrics['resource-timing']).toEqual(expect.objectContaining({ total: 0 }))
  })
})
