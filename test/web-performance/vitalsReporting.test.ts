/**
 * S2 上报语义修复的路径级测试：immediately=false（web init 默认形态）下
 * hidden 终值必报一次；交互定格不重复上报。
 *
 * 此前修复只过了「构建+既有用例」——修复的 hidden 分支没有任何测试驱动，
 * 且 getFCP/getFPS 缺 onHidden import（esbuild 视未定义标识符为全局不报错，
 * 运行时 ReferenceError）——假绿的教训：修复必须配驱动修复路径的测试。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { initLCP } from '../../packages/web-performance/src/metrics/getLCP'
import { initFCP } from '../../packages/web-performance/src/metrics/getFCP'
import MetricsStore from '../../packages/web-performance/src/lib/store'

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
}

/** jsdom 无 PerformanceObserver：注入可控桩（entryHandler 捕获后手动投递条目） */
function stubPerformanceObserver(): {
  emit: (entry: PerformanceEntry) => void
} {
  const handlers: Array<(entry: PerformanceEntry) => void> = []
  const FakePO = class {
    static supportedEntryTypes = ['largest-contentful-paint', 'paint', 'event', 'longtask']
    constructor(cb: { (list: { getEntries: () => PerformanceEntry[] }): void }) {
      handlers.push((entry) => cb({ getEntries: () => [entry] }))
    }
    observe(): void {}
    disconnect(): void {}
    takeRecords(): PerformanceEntry[] {
      return []
    }
  }
  vi.stubGlobal('PerformanceObserver', FakePO)
  return { emit: (entry) => handlers.forEach((h) => h(entry)) }
}

function fakeEntry(startTime: number): PerformanceEntry {
  return {
    entryType: 'largest-contentful-paint',
    startTime,
    duration: 0,
    name: '',
  } as unknown as PerformanceEntry
}

describe('性能指标上报语义（immediately=false 默认形态）', () => {
  let po: { emit: (entry: PerformanceEntry) => void }
  beforeEach(() => {
    vi.restoreAllMocks()
    po = stubPerformanceObserver()
    setVisibility('visible')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('LCP：交互定格（立即形态外不上报）→ hidden 终值必报一次；再 hidden 不重复', () => {
    const store = new MetricsStore()
    const report = vi.fn()
    initLCP(store, report, false)

    po.emit(fakeEntry(1234.5))
    // 交互定格（click）：立即形态才上报——false 时只落 store
    window.dispatchEvent(new Event('click'))
    expect(report).not.toHaveBeenCalled()
    expect(store.has('largest-contentful-paint')).toBe(true)
    expect(store.get('largest-contentful-paint').value).toBe(1234.5)

    // hidden：终值必报一次
    setVisibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0][0].value).toBe(1234.5)

    // 重复 hidden：不再上报（reported 防重）
    setVisibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    setVisibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('LCP：立即形态（immediately=true）交互定格即报，hidden 不重复', () => {
    const store = new MetricsStore()
    const report = vi.fn()
    initLCP(store, report, true)

    po.emit(fakeEntry(800))
    window.dispatchEvent(new Event('click'))
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0][0].value).toBe(800)

    setVisibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('FCP：immediately=false 时 hidden 兜底补报一次（onHidden import 缺失回归位）', async () => {
    const store = new MetricsStore()
    const report = vi.fn()
    initFCP(store, report, false)

    // FCP 经 PerformanceObserver('paint') 采集：投递一条 paint 条目（promise 链需冲刷微任务）
    po.emit({
      entryType: 'paint',
      name: 'first-contentful-paint',
      startTime: 560,
      duration: 0,
    } as unknown as PerformanceEntry)
    await Promise.resolve()
    await Promise.resolve()

    // capture 完成落 store，但立即形态外不报
    expect(store.has('first-contentful-paint')).toBe(true)
    expect(report).not.toHaveBeenCalled()

    // hidden 兜底补报一次
    setVisibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0][0].value).toBe(560)
  })
})
