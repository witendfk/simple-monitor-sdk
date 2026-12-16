// @vitest-environment jsdom
/**
 * L-07：性能引擎独立使用（没注入 eventSource）时，xhr / fetch / history 由引擎自己代理。
 *
 * 代理每页只装一次、不还原。修复前它闭包里攥着第一个实例的回调：destroy 之后还在喂数据给
 * 已销毁的实例，新建的实例一个请求、一次路由都收不到；history 的包装更是每建一个实例叠一层。
 * 现在代理在调用时取「当前实例的回调」，没有活着的实例就直通。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { WebVitals } from '../../packages/web-performance/src/index'
import { metricsName } from '../../packages/web-performance/src/constants'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
/** 业务的 fetch：必须在第一个实例构造之前就位——代理绑定的是安装当时的 window.fetch */
const hostFetch = vi.fn((): Promise<Response> => Promise.resolve(new Response('ok')))
window.fetch = hostFetch as unknown as typeof fetch

const engines: WebVitals[] = []
/** 建一个独立形态的实例，上报全部收进 spy（jsdom 没有 requestIdleCallback，上报同步送达） */
const create = (immediately = false): { engine: WebVitals; send: ReturnType<typeof vi.fn> } => {
  const send = vi.fn()
  const engine = new WebVitals({
    appId: 'app',
    version: '1.0.0',
    immediately,
    reportCallback: send,
  })
  engines.push(engine)
  return { engine, send }
}
/** 这份上报里某个指标的值（单条 IMetrics 与批量 IMetricsObj 两种形态都找） */
const metricValue = (send: ReturnType<typeof vi.fn>, name: string): unknown => {
  for (const call of send.mock.calls) {
    const data = call[0]?.data as Record<string, unknown> | undefined
    if (!data) continue
    if (typeof data['name'] === 'string') {
      if (data['name'] === name) return data['value']
    } else if (data[name]) {
      return (data[name] as { value?: unknown }).value
    }
  }
  return undefined
}
const hide = (): void => {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}
const show = (): void => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
}

describe('L-07：性能引擎独立形态——代理只装一次，destroy 后直通、新实例照常收到数据', () => {
  afterEach(() => {
    engines.splice(0).forEach((engine) => engine.destroy())
    show()
    hostFetch.mockClear()
  })

  it('解绑期间请求直通、不记入任何实例；新建实例照常收到 fetch / XHR 数据', async () => {
    const first = create()
    first.engine.destroy()

    await window.fetch('http://localhost/api/unbound')
    expect(hostFetch).toHaveBeenCalledTimes(1) // 直通：业务自己的 fetch 照常被调用

    const second = create()
    await window.fetch('http://localhost/api/fetch')
    // XHR：open 即进「待完成」队列；loadend 人工触发，不发真实请求
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'http://localhost/api/xhr')
    xhr.dispatchEvent(new Event('loadend'))

    window.dispatchEvent(new Event('pageshow')) // 首屏判定：此刻关键 API 已全部结束 → ACT
    await tick() // computeCCP 走 setTimeout
    hide() // 批量形态：隐藏时紧急上报

    expect(metricValue(second.send, metricsName.ACT)).toMatchObject({
      remoteApis: ['/api/fetch', '/api/xhr'],
    })
    expect(first.send).not.toHaveBeenCalled()
  })

  it('history 包装只装一次；新建实例的路由回调生效，旧实例的不再被唤醒', async () => {
    const first = create(true)
    const wrappedPushState = history.pushState
    const wrappedReplaceState = history.replaceState
    first.engine.destroy() // 即时形态：构造时同步报过环境信息，之后的「零上报」从这里起算
    const firstReports = first.send.mock.calls.length

    const second = create(true)
    expect(history.pushState).toBe(wrappedPushState) // 修复前：每建一个实例叠一层
    expect(history.replaceState).toBe(wrappedReplaceState)

    history.pushState({}, '', '/next')
    // 路由切换结束新实例的首访期：之后的请求不再计入首屏关键 API
    await window.fetch('http://localhost/api/late')
    window.dispatchEvent(new Event('pageshow'))
    expect(metricValue(second.send, metricsName.ACT)).toBeUndefined()
    expect(first.send.mock.calls).toHaveLength(firstReports)
  })
})
