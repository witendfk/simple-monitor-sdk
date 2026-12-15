// @vitest-environment jsdom
/**
 * 白屏检测的调度（批 1 第 6 组 C-17）。
 *
 * 检测原来只挂在 window 的 load 事件上。init 晚于 load 时（脚本异步加载、SPA 延迟启动）那个事件
 * 不会再触发，白屏检测整页都不会跑。jsdom 里 readyState 本就是 complete，正好就是「init 晚于 load」
 * 的形态。此前这段逻辑没有任何测试。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MonitorClient } from '@simple-monitor/core'
import { setupBehaviors, __resetBehaviorsForTest } from '../../packages/browser/src/behaviors'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

type ElementsFromPoint = (x: number, y: number) => Element[]

describe('白屏检测的调度（C-17）', () => {
  const originalElementsFromPoint = document.elementsFromPoint
  const originalReadyState = Object.getOwnPropertyDescriptor(document, 'readyState')

  /** 桩掉 elementsFromPoint（jsdom 没有实现）：返回值决定采样点「有无内容」 */
  const stubPoints = (point: ElementsFromPoint): ReturnType<typeof vi.fn> => {
    const fn = vi.fn(point)
    document.elementsFromPoint = fn as unknown as ElementsFromPoint
    return fn
  }
  const setReadyState = (state: string): void => {
    Object.defineProperty(document, 'readyState', { value: state, configurable: true })
  }
  /** 装配行为采集器（文档此时已 load） */
  const setup = (): MonitorClient => {
    const client = new MonitorClient()
    client.init(baseOptions)
    setupBehaviors(client)
    return client
  }

  beforeEach(() => {
    __resetBehaviorsForTest()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    if (originalElementsFromPoint) document.elementsFromPoint = originalElementsFromPoint
    else delete (document as unknown as Record<string, unknown>).elementsFromPoint
    if (originalReadyState) Object.defineProperty(document, 'readyState', originalReadyState)
    else delete (document as unknown as Record<string, unknown>).readyState
    __resetBehaviorsForTest()
  })

  it('C-17 init 时文档已 load：2 秒后做 16 点采样，不等永远不会再来的 load 事件', async () => {
    expect(document.readyState).toBe('complete') // 前提：jsdom 的 readyState 本就是 complete
    const points = stubPoints(() => [document.createElement('div')])
    setup()

    await vi.advanceTimersByTimeAsync(2000)
    expect(points).toHaveBeenCalledTimes(16)
  })

  it('已经直接调度过：之后再派发 load 也不重复检测', async () => {
    const points = stubPoints(() => [document.createElement('div')])
    setup()
    window.dispatchEvent(new Event('load'))

    await vi.advanceTimersByTimeAsync(2000)
    expect(points).toHaveBeenCalledTimes(16)
  })

  it('init 早于 load：仍在 load 之后 2 秒检测，之前不跑（回归）', async () => {
    setReadyState('loading')
    const points = stubPoints(() => [document.createElement('div')])
    setup()

    await vi.advanceTimersByTimeAsync(5000)
    expect(points).not.toHaveBeenCalled()

    window.dispatchEvent(new Event('load'))
    await vi.advanceTimersByTimeAsync(1999)
    expect(points).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(points).toHaveBeenCalledTimes(16)
  })

  it('16 个采样点全部无内容：上报一条 WHITE_SCREEN', async () => {
    const points = stubPoints(() => [])
    const client = setup()
    const sendSpy = vi.spyOn(client.transport, 'send')

    await vi.advanceTimersByTimeAsync(2000)
    expect(points).toHaveBeenCalledTimes(16)
    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy.mock.calls[0][0].type).toBe('WHITE_SCREEN')
  })

  it('init 晚于 load 时，init 时刻已在 DOM 里的曝光元素照常曝光（曝光不受 load 时序影响）', async () => {
    type Entry = { isIntersecting: boolean; target: Element }
    let report: ((entries: Entry[]) => void) | undefined
    class FakeIntersectionObserver {
      constructor(callback: (entries: Entry[]) => void) {
        report = callback
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)

    const client = new MonitorClient()
    client.init({ ...baseOptions, trackSampleRate: 1 })
    const el = document.createElement('div')
    el.setAttribute('data-expose', 'hero-c17')
    document.body.appendChild(el)
    setupBehaviors(client)

    report?.([{ isIntersecting: true, target: el }])
    await vi.advanceTimersByTimeAsync(500)
    expect(client.behavior.pendingCount).toBe(1)

    el.remove()
  })
})
