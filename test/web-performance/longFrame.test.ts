// @vitest-environment jsdom
/**
 * 长帧脚本归因 / LoAF（批 4 第 3 组 D-03）。
 *
 * long-task 只能回答「主线程被阻塞了多久」（容器级 attribution 没有脚本信息）；
 * LoAF 的 scripts 字段回答「哪段脚本」。三档计数照旧全量（long-task 基线不变），
 * 只给最慢的 Top-N 脚本做归因。字段对齐 PerformanceScriptTiming——形状取自
 * Chromium 131 的真实条目（HTTP 页面 + 外链脚本；file:// 页面上 scripts 为空）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { LIMITS } from '@simple-monitor/protocol'
import { initLongFrame } from '../../packages/web-performance/src/metrics/getLongFrame'
import {
  createLongFrameAccumulator,
  LONG_FRAME_SCRIPT_TOP_N,
} from '../../packages/web-performance/src/lib/longFrameAccumulator'
import { metricsName } from '../../packages/web-performance/src/constants'
import MetricsStore from '../../packages/web-performance/src/lib/store'

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
}

function hide(): void {
  setVisibility('hidden')
  const event = new Event('visibilitychange')
  Object.defineProperty(event, 'timeStamp', { value: 1e6, configurable: true })
  document.dispatchEvent(event)
}

/** 可控桩：记下注册过的 entryType；disconnect 之后不再投递 */
function stubPerformanceObserver(supported: string[]): {
  emit: (entry: PerformanceEntry) => void
  observed: string[]
} {
  const handlers = new Map<string, Array<(entry: PerformanceEntry) => void>>()
  const observed: string[] = []
  class FakePO {
    static supportedEntryTypes = supported
    private connected = true
    constructor(private cb: (list: { getEntries: () => PerformanceEntry[] }) => void) {}
    observe(options: PerformanceObserverInit & { type: string }): void {
      observed.push(options.type)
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
  return {
    observed,
    emit: (entry) => (handlers.get(entry.entryType) ?? []).forEach((h) => h(entry)),
  }
}

const ALL_TYPES = [
  'largest-contentful-paint',
  'paint',
  'event',
  'longtask',
  'long-animation-frame',
  'layout-shift',
]

const entry = (props: object): PerformanceEntry =>
  ({ entryType: '', name: '', startTime: 0, duration: 0, ...props }) as unknown as PerformanceEntry

/** Chromium 131 实测的一条脚本归因（外加 pauseDuration） */
const script = (duration: number, over: object = {}): Record<string, unknown> => ({
  invoker: 'BUTTON#b1.onclick',
  invokerType: 'event-listener',
  sourceURL: 'http://127.0.0.1:62933/app.js?v=1#m',
  sourceFunctionName: 'onBlock',
  sourceCharPosition: 1724,
  duration,
  forcedStyleAndLayoutDuration: 0,
  pauseDuration: 0,
  ...over,
})

const frame = (
  startTime: number,
  duration: number,
  scripts: Array<Record<string, unknown>> = [],
  blockingDuration = 0
): Record<string, unknown> => ({ startTime, duration, blockingDuration, scripts })

/** LoAF 条目（长帧，duration ≥ 50ms） */
const loafEntry = (props: object): PerformanceEntry =>
  entry({ entryType: 'long-animation-frame', name: 'long-animation-frame', ...props })

type Reported = { name: string; value: unknown; detail?: Record<string, unknown> }
const lastReport = (report: ReturnType<typeof vi.fn>): Reported =>
  report.mock.calls[report.mock.calls.length - 1][0] as Reported

describe('longFrameAccumulator（纯逻辑）', () => {
  it('计数 / 总时长 / 总阻塞 / worst', () => {
    const acc = createLongFrameAccumulator()
    acc.process(frame(100, 80, [], 40) as never)
    acc.process(frame(900, 220, [script(200)], 180) as never)
    expect(acc.state.count).toBe(2)
    expect(acc.state.totalDuration).toBe(300)
    expect(acc.state.totalBlocking).toBe(220)
    expect(acc.state.worst).toBe(220)
  })

  it('脚本样本按耗时降序，跨帧取最慢的', () => {
    const acc = createLongFrameAccumulator()
    acc.process(frame(100, 300, [script(120), script(60)]) as never)
    acc.process(frame(900, 200, [script(190)]) as never)
    expect(acc.state.top.map((s) => s.duration)).toEqual([190, 120, 60])
  })

  it('帧不带脚本（纯渲染的长帧）：只计数，不产生脚本样本', () => {
    const acc = createLongFrameAccumulator()
    acc.process(frame(100, 80) as never)
    expect(acc.state.count).toBe(1)
    expect(acc.state.top).toEqual([])
  })

  it('字段对齐 PerformanceScriptTiming，并带上所在帧的起点与耗时', () => {
    const acc = createLongFrameAccumulator()
    acc.process(
      frame(
        855,
        126,
        [script(120, { forcedStyleAndLayoutDuration: 12, pauseDuration: 3 })],
        76
      ) as never
    )
    expect(acc.state.top).toEqual([
      {
        invoker: 'BUTTON#b1.onclick',
        invokerType: 'event-listener',
        sourceURL: 'http://127.0.0.1:62933/app.js',
        sourceFunctionName: 'onBlock',
        sourceCharPosition: 1724,
        duration: 120,
        forcedStyleAndLayoutDuration: 12,
        pauseDuration: 3,
        frameStart: 855,
        frameDuration: 126,
      },
    ])
  })

  it('空函数名与 -1 的字符位置不带；没有 sourceURL 的样本照收', () => {
    const acc = createLongFrameAccumulator()
    acc.process(
      frame(100, 200, [
        script(90, { sourceFunctionName: '', sourceCharPosition: -1, sourceURL: '' }),
      ]) as never
    )
    const sample = acc.state.top[0] as Record<string, unknown>
    expect('sourceFunctionName' in sample).toBe(false)
    expect('sourceCharPosition' in sample).toBe(false)
    expect('sourceURL' in sample).toBe(false)
    expect(sample.invoker).toBe('BUTTON#b1.onclick')
  })

  it('非正的帧耗时、非数的脚本耗时不产生样本与计数', () => {
    const acc = createLongFrameAccumulator()
    acc.process(frame(100, 0, [script(120)]) as never)
    acc.process(frame(200, -1) as never)
    acc.process(frame(300, 100, [script(0), script(NaN), {}]) as never)
    expect(acc.state.count).toBe(1)
    expect(acc.state.top).toEqual([])
  })

  it('样本上限钉在 SPEC §3.3 的数字上，与 core 拆行的上限是同一个数', () => {
    expect(LONG_FRAME_SCRIPT_TOP_N).toBe(10)
    expect(LONG_FRAME_SCRIPT_TOP_N).toBe(LIMITS.longFrameScripts)
    const acc = createLongFrameAccumulator()
    for (let i = 1; i <= 15; i++) acc.process(frame(i * 1000, 60 + i, [script(50 + i)]) as never)
    expect(acc.state.top.map((s) => s.duration)).toEqual([65, 64, 63, 62, 61, 60, 59, 58, 57, 56])
    expect(acc.state.count).toBe(15)
  })
})

describe('initLongFrame（采集器）', () => {
  let po: ReturnType<typeof stubPerformanceObserver>
  beforeEach(() => {
    vi.restoreAllMocks()
    setVisibility('visible')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('环境没有 PerformanceObserver：静默跳过，不抛错', () => {
    // jsdom 本身没有这个全局；上一条用例的桩已在 afterEach 里撤掉
    vi.stubGlobal('PerformanceObserver', undefined)
    const store = new MetricsStore()
    expect(() => initLongFrame(store, vi.fn(), true)).not.toThrow()
    expect(store.has(metricsName.LONG_FRAME)).toBe(false)
  })

  it('支持 LoAF：注册 long-animation-frame 观察器；条目带 scripts 时 hidden 定稿 long-frame 行', () => {
    po = stubPerformanceObserver(ALL_TYPES)
    const store = new MetricsStore()
    const report = vi.fn()
    initLongFrame(store, report, true)

    expect(po.observed).toEqual(['long-animation-frame'])
    po.emit(
      loafEntry({
        startTime: 855,
        duration: 126,
        blockingDuration: 76,
        scripts: [script(120)],
      })
    )
    expect(report).not.toHaveBeenCalled()

    hide()
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0][1]).toBe(true)
    expect(lastReport(report).name).toBe(metricsName.LONG_FRAME)
    expect(lastReport(report).value).toBe(1)
    expect(lastReport(report).detail).toEqual({
      totalDuration: 126,
      totalBlocking: 76,
      worst: 126,
      top: [
        {
          invoker: 'BUTTON#b1.onclick',
          invokerType: 'event-listener',
          sourceURL: 'http://127.0.0.1:62933/app.js',
          sourceFunctionName: 'onBlock',
          sourceCharPosition: 1724,
          duration: 120,
          forcedStyleAndLayoutDuration: 0,
          pauseDuration: 0,
          frameStart: 855,
          frameDuration: 126,
        },
      ],
    })
  })

  it('不支持 LoAF：不注册观察器、不产生 long-frame 行、不抛错', () => {
    po = stubPerformanceObserver(ALL_TYPES.filter((t) => t !== 'long-animation-frame'))
    const store = new MetricsStore()
    const report = vi.fn()
    expect(() => initLongFrame(store, report, true)).not.toThrow()

    expect(po.observed).toEqual([])
    hide()
    expect(store.has(metricsName.LONG_FRAME)).toBe(false)
    expect(report).not.toHaveBeenCalled()
  })

  it('一帧都没有：hidden 时不定稿（不报 0）', () => {
    po = stubPerformanceObserver(ALL_TYPES)
    const store = new MetricsStore()
    const report = vi.fn()
    initLongFrame(store, report, true)

    hide()
    expect(store.has(metricsName.LONG_FRAME)).toBe(false)
    expect(report).not.toHaveBeenCalled()
  })

  it('批量形态：定稿器登记在 store 上，由编排层 flush 取走，不单报', () => {
    po = stubPerformanceObserver(ALL_TYPES)
    const store = new MetricsStore()
    const report = vi.fn()
    initLongFrame(store, report, false)

    po.emit(loafEntry(frame(100, 140, [script(90)])))
    hide()
    expect(report).not.toHaveBeenCalled()
    expect(store.has(metricsName.LONG_FRAME)).toBe(false)

    store.runFinalizers()
    expect(store.get(metricsName.LONG_FRAME).value).toBe(1)
    expect(Object.keys(store.drain())).toEqual([metricsName.LONG_FRAME])
  })

  it('视图结束：返回本视图的定稿值（不进待报集合，上报由编排层统一做），新视图从 0 计起', () => {
    po = stubPerformanceObserver(ALL_TYPES)
    const viewEnds: Array<() => unknown> = []
    const store = new MetricsStore()
    const report = vi.fn()
    initLongFrame(store, report, true, (finalize) => viewEnds.push(finalize))

    // 还没有长帧：视图结束时什么都不交
    expect(viewEnds).toHaveLength(1)
    expect(viewEnds.map((finalize) => finalize())).toEqual([undefined])
    expect(store.has(metricsName.LONG_FRAME)).toBe(false)

    po.emit(loafEntry(frame(100, 140, [script(90)])))
    expect(viewEnds.map((finalize) => finalize())).toEqual([
      expect.objectContaining({ name: 'long-frame', value: 1 }),
    ])
    expect(store.get(metricsName.LONG_FRAME).value).toBe(1)
    expect(Object.keys(store.drain())).toEqual([])
    expect(report).not.toHaveBeenCalled()

    // 新视图从 0 计起：hidden 定稿的是新视图的长帧
    po.emit(loafEntry(frame(5000, 160, [script(100)])))
    hide()
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0][1]).toBe(true)
    expect(lastReport(report).value).toBe(1)
    expect(
      (lastReport(report).detail as { top: Array<{ frameStart: number }> }).top[0].frameStart
    ).toBe(5000)
  })
})
