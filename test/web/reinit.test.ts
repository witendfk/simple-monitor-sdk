// @vitest-environment jsdom
/**
 * L-07：门面 destroy 后可以重新 init——独占文件（门面状态是模块级的：INIT_FLAG、默认实例、性能引擎）。
 *
 * 修复前门面没有 destroy。init 之后再调 init 被 INIT_FLAG 挡住（返回 true 但什么都不做），
 * 直接销毁默认 client 之后更是没有入口可以重来——「重置监控请刷新页面」。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { getDefaultMonitorClient, resetDefaultMonitorClient } from '@simple-monitor/core'
import * as web from '../../packages/web/src/index'

const dsn = 'http://localhost/report'
const options = { dsn, apikey: 'k', performance: false }
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/** jsdom 无 PerformanceObserver：按 entryType 路由的桩，记录实例与 disconnect */
function stubPerformanceObserver() {
  const handlers = new Map<string, Array<(entry: PerformanceEntry) => void>>()
  const instances: Array<{ disconnected: boolean }> = []
  class FakePO {
    static supportedEntryTypes = [
      'largest-contentful-paint',
      'paint',
      'event',
      'longtask',
      'layout-shift',
    ]
    disconnected = false
    constructor(private cb: (list: { getEntries: () => PerformanceEntry[] }) => void) {
      instances.push(this)
    }
    observe(obs: PerformanceObserverInit & { type: string }): void {
      handlers.set(obs.type, [
        ...(handlers.get(obs.type) ?? []),
        (entry) => this.cb({ getEntries: () => [entry] }),
      ])
    }
    disconnect(): void {
      this.disconnected = true
    }
    takeRecords(): PerformanceEntry[] {
      return []
    }
  }
  vi.stubGlobal('PerformanceObserver', FakePO)
  const deliver = (type: string, entry: PerformanceEntry): void => {
    handlers.get(type)?.forEach((fn) => fn(entry))
  }
  return { instances, deliver }
}

const hide = (): void => {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}
const show = (): void => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
}
const jsError = (message: string): void => {
  window.dispatchEvent(new ErrorEvent('error', { error: new Error(message) }))
}

describe('L-07：门面 destroy 后重新 init', () => {
  afterEach(() => {
    web.destroy()
    show()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('验收：init → destroy → init，错误只进新 client 恰好一次，旧 client 不再有任何上报', () => {
    expect(web.init(options)).toBe(true)
    const first = getDefaultMonitorClient()
    const firstSend = vi.spyOn(first.transport, 'send').mockResolvedValue(undefined)

    web.destroy()
    jsError('between')
    expect(firstSend).not.toHaveBeenCalled()

    // 修复前：没有 destroy，INIT_FLAG 还在——这一句返回 true，但没有重新装任何东西
    expect(web.init(options)).toBe(true)
    const second = getDefaultMonitorClient()
    expect(second).not.toBe(first)
    const secondSend = vi.spyOn(second.transport, 'send').mockResolvedValue(undefined)

    jsError('after')
    expect(secondSend).toHaveBeenCalledTimes(1)
    expect(firstSend).not.toHaveBeenCalled()
  })

  it('destroy 销毁的是门面自己初始化的那个实例；之后手动 API 落到新实例上', async () => {
    expect(web.init(options)).toBe(true)
    const first = getDefaultMonitorClient()
    expect(await first.flush()).toBe(true) // 还活着：缓冲为空也是 true

    web.destroy()
    expect(await first.flush()).toBe(false) // 已销毁：不再有任何发送行为

    web.captureMessage('lands on a fresh client', { tag: 'after-destroy' })
    expect(getDefaultMonitorClient()).not.toBe(first)
  })

  it('init / destroy 循环不在页面上累积监听', () => {
    // 默认实例可能已被上一条用例末尾的手动 API 懒创建（它的监听在计量窗口之外注册）：
    // 先重置，保证第一个循环把所有东西都建在窗口里，注册与摘除才对得上
    resetDefaultMonitorClient()
    const onWindow = vi.spyOn(window, 'addEventListener')
    const offWindow = vi.spyOn(window, 'removeEventListener')
    const onDoc = vi.spyOn(document, 'addEventListener')
    const offDoc = vi.spyOn(document, 'removeEventListener')
    // 净挂载数 = 注册次数 - 摘除次数。采集层的直通监听装一次后常驻，所以比较的是「不再增长」
    const net = (): number =>
      onWindow.mock.calls.length -
      offWindow.mock.calls.length +
      onDoc.mock.calls.length -
      offDoc.mock.calls.length

    web.init({ dsn, apikey: 'k' })
    web.destroy()
    const afterFirst = net()
    expect(afterFirst).toBeGreaterThan(0)

    for (let i = 0; i < 3; i++) {
      web.init({ dsn, apikey: 'k' })
      web.destroy()
    }
    expect(net()).toBe(afterFirst)
  })

  it('性能引擎：destroy 后旧实例断开、静音；重新 init 后新实例照常上报', async () => {
    const po = stubPerformanceObserver()

    expect(web.init({ dsn, apikey: 'k' })).toBe(true) // performance 默认开
    const first = getDefaultMonitorClient()
    const firstSend = vi.spyOn(first.transport, 'send').mockResolvedValue(undefined)
    await tick() // initPaint / afterLoad 的注册走 setTimeout

    web.destroy()
    expect(po.instances.length).toBeGreaterThan(0)
    expect(po.instances.every((instance) => instance.disconnected)).toBe(true)
    const createdBefore = po.instances.length

    // 旧实例：条目照投、离场照发，一条都不再上报
    po.deliver('paint', {
      entryType: 'paint',
      name: 'first-contentful-paint',
      startTime: 560,
      duration: 0,
    } as PerformanceEntry)
    hide()
    show()
    await tick()
    expect(firstSend).not.toHaveBeenCalled()
    expect(po.instances.length).toBe(createdBefore) // 销毁后不再补建 observer

    expect(web.init({ dsn, apikey: 'k' })).toBe(true)
    const second = getDefaultMonitorClient()
    const secondSend = vi.spyOn(second.transport, 'send').mockResolvedValue(undefined)
    await tick()

    // 上面那次 hide 已经记下「页面首次隐藏时间」。那是页面级事实，不随引擎实例销毁——
    // 新实例同样遵守：隐藏之后的绘制不算 FP/FCP/LCP。所以这里断言不受它约束的指标
    po.deliver('paint', {
      entryType: 'paint',
      name: 'first-contentful-paint',
      startTime: 560,
      duration: 0,
    } as PerformanceEntry)
    hide()
    show()
    await tick()

    const perfCalls = secondSend.mock.calls
      .map((call) => call[0])
      .filter((data) => data?.eventType === 'performance')
    expect(perfCalls).toHaveLength(1)
    expect(perfCalls[0].metrics['cumulative-layout-shift']).toMatchObject({ value: 0 })
    expect(perfCalls[0].metrics['page-information']).toEqual(
      expect.objectContaining({ host: window.location.host })
    )
    expect(firstSend).not.toHaveBeenCalled()
  })
})
