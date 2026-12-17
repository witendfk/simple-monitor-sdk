// @vitest-environment jsdom
/**
 * 首屏被路由切换打断：之后的首屏事件不再产出 ACT / CCP。
 *
 * CCP 只在「首访期」采集，首访期随第一次路由切换结束。立即形态下这个「结束」由引擎的路由通知转发
 * 触发（引擎对事件源只订阅一次，见 softNavigationImmediate.test.ts）。首屏完成之后再切走的话，
 * 另有闭锁挡着后续产出，`firstVisited` 的效果看不出来——只有「pageshow 之前就切走」才区分得出。
 * 编排层独占文件：只构造一个 WebVitals。
 */
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { WebVitals } from '../../packages/web-performance/src/index'
import { metricsName } from '../../packages/web-performance/src/constants'

const reports: string[][] = []
let route: () => void
let requestDone: ((url: string) => void) | undefined
let engine: WebVitals

beforeAll(async () => {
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

  class FakePO {
    static supportedEntryTypes = [
      'largest-contentful-paint',
      'paint',
      'event',
      'longtask',
      'long-animation-frame',
      'layout-shift',
    ]
    constructor(private cb: (list: { getEntries: () => PerformanceEntry[] }) => void) {}
    observe(): void {}
    disconnect(): void {}
    takeRecords(): PerformanceEntry[] {
      return []
    }
  }
  vi.stubGlobal('PerformanceObserver', FakePO)

  engine = new WebVitals({
    appId: 'app',
    version: '1.0.0',
    immediately: true, // CCP 的路由处理只在立即形态下存在
    eventSource: {
      onRequest(complete) {
        requestDone = complete
      },
      onRoute(cb) {
        route = cb
      },
    },
    reportCallback: (reportData) => {
      const data = reportData.data as Record<string, unknown>
      reports.push(typeof data['name'] === 'string' ? [String(data['name'])] : Object.keys(data))
    },
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
})

describe('首屏判定随第一次路由切换结束', () => {
  it('pageshow 之前就切走：之后的首屏事件不再产出 ACT / CCP', async () => {
    requestDone!('/api/cart')
    route()

    window.dispatchEvent(new Event('pageshow'))
    // computeCCP 在定时器里结算
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    const metrics = engine.getCurrentMetrics()
    expect(metrics[metricsName.ACT]).toBeUndefined()
    expect(metrics[metricsName.CCP]).toBeUndefined()
    expect(reports.flat()).not.toContain(metricsName.ACT)
    expect(reports.flat()).not.toContain(metricsName.CCP)
  })
})
