// @vitest-environment jsdom
/**
 * Vitals 归因（批 4 第 3 组 D-02）：单指标层级，fake entry 带 element / sources / processingStart。
 *
 * 此前：LCP 只有数值；INP 只有目标元素的 className；CLS 没有任何元素信息——
 * 拿到「LCP 4.2s」之后无从下手。这里断言归因字段的形状与算法：
 *  - LCP：元素选择器 + 资源 URL + 三个子阶段（与官方 web-vitals 的 attribution 同算法）；
 *  - CLS：最大窗口里最大的一次偏移落在哪个元素上；
 *  - INP：被选中的那次交互的目标选择器 + 输入延迟 / 处理 / 呈现延迟。
 * 选择器不含文本内容与属性值（隐私默认安全）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { initLCP } from '../../packages/web-performance/src/metrics/getLCP'
import { initCLS } from '../../packages/web-performance/src/metrics/getCLS'
import { initINP } from '../../packages/web-performance/src/metrics/getINP'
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

/** jsdom 无 PerformanceObserver：注入可控桩，按 entryType 路由 */
function stubPerformanceObserver(): { emit: (entry: PerformanceEntry) => void } {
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
  return { emit: (entry) => (handlers.get(entry.entryType) ?? []).forEach((h) => h(entry)) }
}

const entry = (props: object): PerformanceEntry =>
  ({ entryType: '', name: '', startTime: 0, duration: 0, ...props }) as unknown as PerformanceEntry

function mount<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  parent: Element = document.body
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value)
  parent.appendChild(el)
  return el
}

/** 单条上报 data 是 IMetrics { name, value, detail? } */
type Reported = { name: string; value: unknown; detail?: Record<string, unknown> }
const lastDetail = (report: ReturnType<typeof vi.fn>): Record<string, unknown> =>
  (report.mock.calls[report.mock.calls.length - 1][0] as Reported).detail ?? {}
const lastValue = (report: ReturnType<typeof vi.fn>): Record<string, unknown> =>
  (report.mock.calls[report.mock.calls.length - 1][0] as Reported).value as Record<string, unknown>

describe('LCP 归因', () => {
  let po: { emit: (entry: PerformanceEntry) => void }
  beforeEach(() => {
    vi.restoreAllMocks()
    po = stubPerformanceObserver()
    setVisibility('visible')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('资源类 LCP：元素选择器、去 query 与 hash 的资源 URL、三个子阶段', () => {
    const img = mount('img', { id: 'hero', class: 'banner' })
    const report = vi.fn()
    initLCP(new MetricsStore(), report, true)

    po.emit(
      entry({
        entryType: 'largest-contentful-paint',
        startTime: 900,
        size: 40000,
        element: img,
        url: 'https://cdn.example.com/a.png?token=abc#frag',
        renderTime: 900,
        loadTime: 900,
        requestStart: 600,
        responseEnd: 800,
      })
    )
    hide()

    expect(report.mock.calls[0][0].value).toBe(900)
    expect(lastDetail(report)).toEqual({
      element: '#hero',
      url: 'https://cdn.example.com/a.png',
      size: 40000,
      resourceLoadDelay: 600,
      resourceLoadDuration: 200,
      elementRenderDelay: 100,
    })
  })

  it('resourceLoadDelay 扣掉页面的 activationStart（预渲染页从激活时刻起算）', () => {
    mount('img', { id: 'hero' })
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      { activationStart: 200 },
    ] as unknown as PerformanceEntry[])
    const report = vi.fn()
    initLCP(new MetricsStore(), report, true)

    po.emit(
      entry({
        entryType: 'largest-contentful-paint',
        startTime: 900,
        size: 40000,
        url: 'https://cdn.example.com/a.png',
        requestStart: 600,
        responseEnd: 800,
      })
    )
    hide()

    expect(lastDetail(report)).toMatchObject({
      resourceLoadDelay: 400,
      resourceLoadDuration: 200,
      elementRenderDelay: 100,
    })
  })

  it('文本类 LCP：没有资源 URL，两个资源阶段为 0，渲染延迟 = startTime', () => {
    const h1 = mount('h1', { class: 'hero' })
    const report = vi.fn()
    initLCP(new MetricsStore(), report, true)

    po.emit(
      entry({
        entryType: 'largest-contentful-paint',
        startTime: 1200,
        size: 9000,
        element: h1,
        url: '',
        renderTime: 1200,
        loadTime: 0,
        requestStart: 0,
        responseEnd: 0,
      })
    )
    hide()

    const detail = lastDetail(report)
    expect(detail).toEqual({
      element: 'h1.hero',
      size: 9000,
      resourceLoadDelay: 0,
      resourceLoadDuration: 0,
      elementRenderDelay: 1200,
    })
    expect('url' in detail).toBe(false)
  })

  it('条目没有元素、没有 size：对应的键不带，指标照常上报', () => {
    const report = vi.fn()
    initLCP(new MetricsStore(), report, true)

    po.emit(entry({ entryType: 'largest-contentful-paint', startTime: 900 }))
    hide()

    expect(report.mock.calls[0][0].value).toBe(900)
    const detail = lastDetail(report)
    expect('element' in detail).toBe(false)
    expect('size' in detail).toBe(false)
    expect(detail.elementRenderDelay).toBe(900)
  })

  it('选择器不含文本内容与属性值', () => {
    const link = mount('a', {
      class: 'link',
      href: 'https://x.com/?token=secret-token',
      'data-user': '13812345678',
    })
    link.textContent = '个人中心'
    const report = vi.fn()
    initLCP(new MetricsStore(), report, true)

    po.emit(
      entry({ entryType: 'largest-contentful-paint', startTime: 900, element: link, url: '' })
    )
    hide()

    expect(lastDetail(report).element).toBe('a.link')
    expect(JSON.stringify(lastDetail(report))).not.toContain('secret-token')
    expect(JSON.stringify(lastDetail(report))).not.toContain('13812345678')
    expect(JSON.stringify(lastDetail(report))).not.toContain('个人中心')
  })

  it('没有 id 与 class 的元素：带 :nth-child 的路径，最多 5 层', () => {
    let node: HTMLElement = document.body
    for (let i = 0; i < 7; i++) node = mount('div', {}, node)
    mount('span', {}, node) // 兄弟在前：目标不是父元素的第 1 个子元素
    const target = mount('p', {}, node)
    const report = vi.fn()
    initLCP(new MetricsStore(), report, true)

    po.emit(
      entry({ entryType: 'largest-contentful-paint', startTime: 900, element: target, url: '' })
    )
    hide()

    const segments = String(lastDetail(report).element).split(' > ')
    expect(segments).toHaveLength(5)
    expect(segments[4]).toBe('p:nth-child(2)')
    for (const segment of segments.slice(0, 4)) expect(segment).toMatch(/^div(:nth-child\(\d+\))?$/)
  })

  it('选择器总长不超过 128 字符', () => {
    const wide = mount('div', { class: 'c'.repeat(300) })
    const report = vi.fn()
    initLCP(new MetricsStore(), report, true)

    po.emit(
      entry({ entryType: 'largest-contentful-paint', startTime: 900, element: wide, url: '' })
    )
    hide()

    expect(String(lastDetail(report).element).length).toBe(128)
  })

  it('class 最多取 3 个', () => {
    const classes = mount('div', { class: 'a b c d' })
    const report = vi.fn()
    initLCP(new MetricsStore(), report, true)

    po.emit(
      entry({ entryType: 'largest-contentful-paint', startTime: 900, element: classes, url: '' })
    )
    hide()

    expect(lastDetail(report).element).toBe('div.a.b.c')
  })

  it('元素自己就读不出属性：不带 element，指标照常上报', () => {
    const hostile = {
      nodeType: 1,
      tagName: 'DIV',
      get id(): string {
        throw new Error('detached')
      },
    }
    const report = vi.fn()
    initLCP(new MetricsStore(), report, true)

    po.emit(
      entry({ entryType: 'largest-contentful-paint', startTime: 900, element: hostile, url: '' })
    )
    hide()

    expect(report.mock.calls[0][0].value).toBe(900)
    expect('element' in lastDetail(report)).toBe(false)
  })

  it('读到一半抛错（父节点取不到）：保留已经取到的路径后缀', () => {
    const button = mount('button', { class: 'btn' })
    Object.defineProperty(button, 'parentElement', {
      get(): never {
        throw new Error('detached')
      },
      configurable: true,
    })
    const report = vi.fn()
    initLCP(new MetricsStore(), report, true)

    po.emit(
      entry({ entryType: 'largest-contentful-paint', startTime: 900, element: button, url: '' })
    )
    hide()

    expect(lastDetail(report).element).toBe('button.btn')
  })
})

describe('CLS 归因', () => {
  let po: { emit: (entry: PerformanceEntry) => void }
  beforeEach(() => {
    vi.restoreAllMocks()
    po = stubPerformanceObserver()
    setVisibility('visible')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const shift = (value: number, startTime: number, node?: Element, hadRecentInput = false): void =>
    po.emit(
      entry({
        entryType: 'layout-shift',
        value,
        startTime,
        hadRecentInput,
        sources: node ? [{ node }] : [],
      })
    )

  it('最大窗口里最大的一次偏移：元素、偏移值、时刻', () => {
    const ad = mount('div', { class: 'ad' })
    const banner = mount('img', { id: 'banner' })
    const report = vi.fn()
    initCLS(new MetricsStore(), report, true)

    shift(0.1, 300, ad)
    shift(0.25, 350, banner)
    hide()

    expect(report.mock.calls[0][0].value).toBe(0.35)
    expect(lastDetail(report)).toEqual({ element: '#banner', shiftValue: 0.25, shiftTime: 350 })
  })

  it('最大窗口换了：归因跟着换到新窗口里最大的那次偏移', () => {
    const first = mount('div', { id: 'first' })
    const other = mount('div', { id: 'other' })
    const winner = mount('div', { id: 'winner' })
    const report = vi.fn()
    initCLS(new MetricsStore(), report, true)

    shift(0.3, 100, first)
    // 距上次位移超过 1s：开新窗口，累计 0.45 成为最大窗口
    shift(0.2, 2000, other)
    shift(0.25, 2100, winner)
    hide()

    expect(report.mock.calls[0][0].value).toBe(0.45)
    expect(lastDetail(report)).toEqual({ element: '#winner', shiftValue: 0.25, shiftTime: 2100 })
  })

  it('sources 为空或节点不是元素：不带 element 键，偏移值与时刻仍在', () => {
    const report = vi.fn()
    initCLS(new MetricsStore(), report, true)

    shift(0.12, 300)
    hide()

    const detail = lastDetail(report)
    expect('element' in detail).toBe(false)
    expect(detail.shiftValue).toBe(0.12)
    expect(detail.shiftTime).toBe(300)
  })

  it('没有位移：detail 不带归因键', () => {
    const report = vi.fn()
    initCLS(new MetricsStore(), report, true)

    hide()

    expect(report.mock.calls[0][0].value).toBe(0)
    expect(lastDetail(report)).toEqual({})
  })

  it('用户输入引起的位移不计入值，也不参与归因', () => {
    const stable = mount('div', { id: 'stable' })
    const jumpy = mount('div', { id: 'jumpy' })
    const report = vi.fn()
    initCLS(new MetricsStore(), report, true)

    shift(0.4, 300, jumpy, true)
    shift(0.05, 400, stable)
    hide()

    expect(report.mock.calls[0][0].value).toBe(0.05)
    expect(lastDetail(report).element).toBe('#stable')
  })
})

describe('INP 归因', () => {
  let po: { emit: (entry: PerformanceEntry) => void }
  beforeEach(() => {
    vi.restoreAllMocks()
    po = stubPerformanceObserver()
    setVisibility('visible')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** 一次交互的 event entry：输入延迟 / 处理 / 呈现延迟由四个时间戳得出 */
  const interaction = (
    name: string,
    duration: number,
    interactionId: number,
    target?: Element,
    startTime = 500
  ): void =>
    po.emit(
      entry({
        entryType: 'event',
        name,
        duration,
        startTime,
        processingStart: startTime + 20,
        processingEnd: startTime + duration - 40,
        interactionId,
        target,
      })
    )

  it('被选中的交互：目标选择器 + 输入延迟 / 处理 / 呈现延迟', () => {
    const button = mount('button', { class: 'btn primary' })
    const report = vi.fn()
    initINP(new MetricsStore(), report, true)

    interaction('click', 240, 7, button)
    hide()

    expect(lastValue(report)).toEqual({
      eventName: 'click',
      targetCls: 'btn primary',
      target: 'button.btn.primary',
      duration: 240,
      inputDelay: 20,
      processingTime: 180,
      presentationDelay: 40,
      startTime: 500,
    })
  })

  it('一次交互多条 entry：取 duration 最大的那条，阶段耗时也取它', () => {
    const button = mount('button', { class: 'btn' })
    const report = vi.fn()
    initINP(new MetricsStore(), report, true)

    interaction('pointerdown', 100, 7, button, 500)
    interaction('click', 240, 7, button, 600)
    hide()

    expect(lastValue(report)).toMatchObject({
      eventName: 'click',
      duration: 240,
      startTime: 600,
      inputDelay: 20,
      processingTime: 180,
      presentationDelay: 40,
    })
  })

  it('最慢的那次交互被选中：不是它的事件不参与归因', () => {
    const slow = mount('button', { class: 'slow' })
    mount('button', { class: 'fast' })
    const report = vi.fn()
    initINP(new MetricsStore(), report, true)

    interaction('click', 120, 1, undefined)
    interaction('keydown', 480, 2, slow)
    interaction('click', 90, 3, undefined)
    hide()

    expect(lastValue(report)).toMatchObject({
      eventName: 'keydown',
      target: 'button.slow',
      duration: 480,
    })
  })

  it('没有 target：不带 target / targetCls 键', () => {
    const report = vi.fn()
    initINP(new MetricsStore(), report, true)

    interaction('click', 240, 7)
    hide()

    const value = lastValue(report)
    expect('target' in value).toBe(false)
    expect('targetCls' in value).toBe(false)
    expect(value.duration).toBe(240)
  })

  it('超过 50 次交互时取 P98：归因属于被选中的那次交互', () => {
    const targets = Array.from({ length: 60 }, (_, i) => mount('button', { class: `b${i}` }))
    const report = vi.fn()
    initINP(new MetricsStore(), report, true)

    targets.forEach((target, i) => interaction('click', 40 + i, i + 1, target))
    hide()

    // 60 条按耗时升序，P98 取下标 floor(60 × 0.98) − 1 = 57 → 耗时 97 的那次
    expect(lastValue(report)).toMatchObject({ target: 'button.b57', duration: 97 })
  })
})
