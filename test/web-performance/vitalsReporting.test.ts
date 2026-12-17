/**
 * 性能指标上报语义的路径级测试（批 1 第 2 组 C-06/07/08 的单指标层；C-05 的编排层见 perfFlush.test.ts）。
 *
 * 两种形态的契约：
 *  - 批量形态（immediately=false，@simple-monitor/web 的默认）：指标只「定稿入库」，不自己监听 hidden 上报。
 *    终值交给编排层的批量 flush——先跑定稿器，再取走尚未上报的指标，紧急上报一次。
 *    指标各自监听 hidden 时，与批量 flush 的先后取决于注册顺序：INP/FPS/FCP 晚于 flush 注册，
 *    关标签时 flush 先发快照、INP 才定稿，终值随 requestIdleCallback 一起丢。
 *  - 立即形态（immediately=true）：hidden 终值必须走紧急通道（urgent=true）——
 *    requestIdleCallback 在页面隐藏/销毁后不执行。
 *
 * 假绿的教训仍然适用：此前「上报语义修复」只过了构建和既有用例，修复的 hidden 分支没有任何测试驱动。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { initLCP } from '../../packages/web-performance/src/metrics/getLCP'
import { initCLS } from '../../packages/web-performance/src/metrics/getCLS'
import { initINP } from '../../packages/web-performance/src/metrics/getINP'
import { initFCP } from '../../packages/web-performance/src/metrics/getFCP'
import { initLongTask } from '../../packages/web-performance/src/metrics/getLongTask'
import { initFPS } from '../../packages/web-performance/src/metrics/getFPS'
import { metricsName } from '../../packages/web-performance/src/constants'
import MetricsStore from '../../packages/web-performance/src/lib/store'
import type { IMetrics } from '../../packages/web-performance/src/types'

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
}

/** 触发一次 hidden。事件 timeStamp 钉成固定值：此后的条目一律按「页面已隐藏过」处理，断言才确定 */
function hide(): void {
  setVisibility('hidden')
  const event = new Event('visibilitychange')
  Object.defineProperty(event, 'timeStamp', { value: 1e6, configurable: true })
  document.dispatchEvent(event)
}

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

/**
 * jsdom 无 PerformanceObserver：注入可控桩。按 entryType 路由到各自的 observer，
 * disconnect 之后不再投递（与真实行为一致，否则「定稿后不再采」测不出来）。
 */
function stubPerformanceObserver(): { emit: (entry: PerformanceEntry) => void } {
  const handlers = new Map<string, Array<(entry: PerformanceEntry) => void>>()
  class FakePO {
    static supportedEntryTypes = [
      'largest-contentful-paint',
      'paint',
      'event',
      'longtask',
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
  return { emit: (entry) => (handlers.get(entry.entryType) ?? []).forEach((h) => h(entry)) }
}

const entry = (props: object): PerformanceEntry =>
  ({ entryType: '', name: '', startTime: 0, duration: 0, ...props }) as unknown as PerformanceEntry

const LCP_ENTRY = (): PerformanceEntry =>
  entry({ entryType: 'largest-contentful-paint', startTime: 900 })
const PAINT_ENTRY = (): PerformanceEntry =>
  entry({ entryType: 'paint', name: 'first-contentful-paint', startTime: 560 })

/** 可控的帧时钟：now 由测试推进，rAF 回调由测试逐帧调用 */
function stubFrameClock(): { setNow(t: number): void; frame(t: number): void } {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  let callback: FrameRequestCallback | undefined
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    callback = cb
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  return {
    setNow: (t) => {
      now = t
    },
    frame: (t) => {
      now = t
      callback!(t)
    },
  }
}

/** 模拟 n 秒、每秒 60 帧（不含创建时的首帧调用） */
function runFrames(clock: { frame(t: number): void }, seconds: number): void {
  for (let s = 0; s < seconds; s++) {
    for (let f = 1; f <= 60; f++) clock.frame(s * 1000 + (f * 1000) / 60)
  }
}

describe('批量形态（immediately=false）：指标只定稿入库，上报交给编排层 flush', () => {
  let po: { emit: (entry: PerformanceEntry) => void }
  beforeEach(() => {
    vi.restoreAllMocks()
    po = stubPerformanceObserver()
    setVisibility('visible')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('LCP：交互定格只落 store；指标自己不再监听 hidden；定稿器跑完后由 drain 一次取走', () => {
    const store = new MetricsStore()
    const report = vi.fn()
    initLCP(store, report, false)

    po.emit(LCP_ENTRY())
    window.dispatchEvent(new Event('click'))
    expect(report).not.toHaveBeenCalled()
    expect(store.get(metricsName.LCP).value).toBe(900)

    hide()
    expect(report).not.toHaveBeenCalled()

    store.runFinalizers()
    expect(Object.keys(store.drain())).toEqual([metricsName.LCP])
    expect(report).not.toHaveBeenCalled()
    // 取走即标记已报：第二次 flush 不会再带出同一指标
    expect(store.drain()).toEqual({})
  })

  it('LCP：未交互就隐藏——定稿器在 flush 时定稿', () => {
    const store = new MetricsStore()
    initLCP(store, vi.fn(), false)
    po.emit(LCP_ENTRY())
    expect(store.has(metricsName.LCP)).toBe(false)
    hide()
    store.runFinalizers()
    expect(store.get(metricsName.LCP).value).toBe(900)
  })

  it('CLS：位移只在 flush 时定稿入库，不单报', () => {
    const store = new MetricsStore()
    const report = vi.fn()
    initCLS(store, report, false)
    po.emit(
      entry({ entryType: 'layout-shift', value: 0.25, hadRecentInput: false, startTime: 300 })
    )
    hide()
    expect(report).not.toHaveBeenCalled()
    expect(store.has(metricsName.CLS)).toBe(false)
    store.runFinalizers()
    expect(store.get(metricsName.CLS).value).toBe(0.25)
    expect(Object.keys(store.drain())).toEqual([metricsName.CLS])
  })

  it('INP / LongTask：终值在 flush 时定稿入库，不单报', () => {
    const store = new MetricsStore()
    const report = vi.fn()
    initINP(store, report, false)
    initLongTask(store, report, false)
    po.emit(
      entry({ entryType: 'event', name: 'click', duration: 240, startTime: 500, interactionId: 7 })
    )
    po.emit(entry({ entryType: 'longtask', name: 'self', duration: 120, startTime: 300 }))
    hide()
    expect(report).not.toHaveBeenCalled()
    store.runFinalizers()
    expect(store.get(metricsName.INP).value).toMatchObject({ duration: 240 })
    expect(store.get(metricsName.LONG_TASK).value).toBe(1)
    expect(Object.keys(store.drain()).sort()).toEqual(
      [metricsName.INP, metricsName.LONG_TASK].sort()
    )
  })

  it('FCP：采到只落 store，hidden 不再补报（重复补报回归位）', async () => {
    const store = new MetricsStore()
    const report = vi.fn()
    initFCP(store, report, false)
    po.emit(PAINT_ENTRY())
    await flushMicrotasks()
    expect(store.has(metricsName.FCP)).toBe(true)

    hide()
    expect(report).not.toHaveBeenCalled()
    expect(Object.keys(store.drain())).toEqual([metricsName.FCP])
  })

  it('FPS：一帧都没采到时 flush 结算，不记 0（C-08）', () => {
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn(() => 1)
    )
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const store = new MetricsStore()
    const report = vi.fn()
    initFPS(store, report, 5, false)

    store.runFinalizers()
    expect(store.has(metricsName.FPS)).toBe(false)
    expect(store.drain()).toEqual({})
  })

  it('FPS：采到部分样本时 flush 结算，值先于 drain 入库；结果 promise 之后兑现也不重复入库', async () => {
    const clock = stubFrameClock()
    const store = new MetricsStore()
    const report = vi.fn()
    initFPS(store, report, 5, false)
    runFrames(clock, 2) // 采满需要 5 秒，2 秒时被打断

    store.runFinalizers()
    expect(store.get(metricsName.FPS).value).toBe(60)
    expect(Object.keys(store.drain())).toEqual([metricsName.FPS])
    expect(report).not.toHaveBeenCalled()

    await flushMicrotasks()
    expect(store.drain()).toEqual({})
  })
})

describe('立即形态（immediately=true）：hidden 终值走紧急通道', () => {
  let po: { emit: (entry: PerformanceEntry) => void }
  beforeEach(() => {
    vi.restoreAllMocks()
    po = stubPerformanceObserver()
    setVisibility('visible')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('LCP：交互定格即报（非紧急），hidden 不重复', () => {
    const store = new MetricsStore()
    const report = vi.fn()
    initLCP(store, report, true)

    po.emit(entry({ entryType: 'largest-contentful-paint', startTime: 800 }))
    window.dispatchEvent(new Event('click'))
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0][0].value).toBe(800)
    expect(report.mock.calls[0][1]).toBeFalsy()

    hide()
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('LCP：未交互就隐藏 → 终值 urgent 上报一次（C-06）', () => {
    const store = new MetricsStore()
    const report = vi.fn()
    initLCP(store, report, true)
    po.emit(LCP_ENTRY())

    hide()
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0][0].value).toBe(900)
    expect(report.mock.calls[0][1]).toBe(true)

    hide()
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('CLS：hidden 终值 urgent 上报一次（C-06）', () => {
    const store = new MetricsStore()
    const report = vi.fn()
    initCLS(store, report, true)
    po.emit(
      entry({ entryType: 'layout-shift', value: 0.25, hadRecentInput: false, startTime: 300 })
    )

    hide()
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0][0].value).toBe(0.25)
    expect(report.mock.calls[0][1]).toBe(true)
  })

  it('INP：hidden 终值 urgent 上报一次（C-06）', () => {
    const store = new MetricsStore()
    const report = vi.fn()
    initINP(store, report, true)
    po.emit(
      entry({ entryType: 'event', name: 'click', duration: 240, startTime: 500, interactionId: 7 })
    )

    hide()
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0][0].value).toMatchObject({ duration: 240, eventName: 'click' })
    expect(report.mock.calls[0][1]).toBe(true)
  })

  it('LongTask：hidden 终值 urgent 上报一次（C-06）', () => {
    const store = new MetricsStore()
    const report = vi.fn()
    initLongTask(store, report, true)
    po.emit(entry({ entryType: 'longtask', name: 'self', duration: 120, startTime: 300 }))

    hide()
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0][0].value).toBe(1)
    expect(report.mock.calls[0][1]).toBe(true)
  })

  it('FCP：采到即报（非紧急），hidden 不重复（C-07，曾报 2 次）', async () => {
    const store = new MetricsStore()
    const report = vi.fn()
    initFCP(store, report, true)
    po.emit(PAINT_ENTRY())
    await flushMicrotasks()
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0][0].value).toBe(560)
    expect(report.mock.calls[0][1]).toBeFalsy()

    hide()
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('FPS：一帧未采到就隐藏，不上报（C-08）', () => {
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn(() => 1)
    )
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const store = new MetricsStore()
    const report = vi.fn()
    initFPS(store, report, 5, true)

    hide()
    expect(report).not.toHaveBeenCalled()
    expect(store.has(metricsName.FPS)).toBe(false)
  })

  it('FPS：未采满就隐藏 → 已采均值 urgent 上报一次', async () => {
    const clock = stubFrameClock()
    const store = new MetricsStore()
    const report = vi.fn()
    initFPS(store, report, 5, true)
    runFrames(clock, 2)

    hide()
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0][0].value).toBe(60)
    expect(report.mock.calls[0][1]).toBe(true)

    await flushMicrotasks()
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('FPS：采满即报（非紧急），hidden 不重复', async () => {
    const clock = stubFrameClock()
    const store = new MetricsStore()
    const report = vi.fn()
    initFPS(store, report, 5, true)
    runFrames(clock, 5)
    await flushMicrotasks()

    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0][0].value).toBe(60)
    expect(report.mock.calls[0][1]).toBeFalsy()

    hide()
    expect(report).toHaveBeenCalledTimes(1)
  })
})

describe('视图结束（SPA 路由切换）的单指标语义：定稿本视图的值、清空累加器', () => {
  let po: { emit: (entry: PerformanceEntry) => void }
  beforeEach(() => {
    vi.restoreAllMocks()
    po = stubPerformanceObserver()
    setVisibility('visible')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('LCP：视图结束交出本视图的候选并清空；下一个视图没有候选就什么都不交；首次输入之后不再交', () => {
    const viewEnds: Array<() => IMetrics | undefined> = []
    const store = new MetricsStore()
    initLCP(store, vi.fn(), false, undefined, (finalize) => viewEnds.push(finalize))

    po.emit(LCP_ENTRY())
    expect(viewEnds.map((finalize) => finalize())).toEqual([
      expect.objectContaining({ name: metricsName.LCP, value: 900 }),
    ])
    // 新视图没有新候选：不带上一个视图的值
    expect(viewEnds.map((finalize) => finalize())).toEqual([undefined])

    // 首次输入：本视图的 LCP 进待报集合（批量形态），observer 断开；之后视图结束不再交值
    po.emit(entry({ entryType: 'largest-contentful-paint', startTime: 1500 }))
    window.dispatchEvent(new Event('click'))
    expect(store.get(metricsName.LCP).value).toBe(1500)
    expect(Object.keys(store.drain())).toEqual([metricsName.LCP])
    po.emit(entry({ entryType: 'largest-contentful-paint', startTime: 2500 }))
    expect(viewEnds.map((finalize) => finalize())).toEqual([undefined])
    expect(store.get(metricsName.LCP).value).toBe(1500)
  })

  it('CLS：视图结束交出的值不进待报集合，新视图从 0 计起', () => {
    const viewEnds: Array<() => IMetrics | undefined> = []
    const store = new MetricsStore()
    initCLS(store, vi.fn(), false, undefined, (finalize) => viewEnds.push(finalize))

    po.emit(entry({ entryType: 'layout-shift', value: 0.3, hadRecentInput: false, startTime: 300 }))
    expect(viewEnds.map((finalize) => finalize()?.value)).toEqual([0.3])
    expect(Object.keys(store.drain())).toEqual([])

    hide()
    store.runFinalizers()
    expect(store.get(metricsName.CLS).value).toBe(0)
  })

  it('INP：视图结束交出本视图的最慢交互并清空；没有交互的视图什么都不交', () => {
    const viewEnds: Array<() => IMetrics | undefined> = []
    const store = new MetricsStore()
    initINP(store, vi.fn(), false, undefined, (finalize) => viewEnds.push(finalize))

    const click = (duration: number, interactionId: number): void =>
      po.emit(entry({ entryType: 'event', name: 'click', duration, startTime: 500, interactionId }))
    expect(viewEnds.map((finalize) => finalize())).toEqual([undefined])

    click(300, 1)
    expect(viewEnds.map((finalize) => finalize()?.value)).toEqual([
      expect.objectContaining({ duration: 300 }),
    ])
    click(100, 2)
    expect(viewEnds.map((finalize) => finalize()?.value)).toEqual([
      expect.objectContaining({ duration: 100 }),
    ])
    expect(Object.keys(store.drain())).toEqual([])
  })
})
