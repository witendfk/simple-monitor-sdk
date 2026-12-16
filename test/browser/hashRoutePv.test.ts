// @vitest-environment jsdom
/**
 * hash 路由的 PV（批 1 第 6 组 C-18）——独占文件：
 * history 补丁在 setupReplace 时绑定文件里的第一个 client（__monitor_wrapped 防重入），
 * 所以全部用例共用一个 client，「首屏」状态靠复位口重建。
 *
 * PV 的 url 原来只取 pathname + search：hash 路由的 SPA（/#/a → /#/b）整个会话页面身份不变，
 * 被同 URL 去重合并成 1 条 PV。并入 hash 路由后出口也要跟着改——PV url 过 stripUrlQuery，
 * 它在 `#` 处截断，路由到不了服务端。
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { MonitorClient } from '@simple-monitor/core'
import { setupReplace } from '../../packages/browser/src/setupReplace'
import { __resetInstrumentationForTest } from '../../packages/browser/src/index'
import {
  trackPageViewInternal,
  __resetBehaviorsForTest,
} from '../../packages/browser/src/behaviors'
import type { TransportEnvelope } from '@simple-monitor/protocol'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }
const prevFetch = globalThis.fetch

type Buffered = Array<{ data: { behavior: { behaviorType: string; url?: string } } }>

describe('hash 路由的 PV（C-18）', () => {
  const client = new MonitorClient()
  client.init({ ...baseOptions, behavior: { pageView: true }, trackSampleRate: 1 })
  setupReplace(client) // 自动 PV 开启：首屏 PV 在此刻入队
  const sender = (
    client.behavior as unknown as {
      sender: { groups: Map<string, Buffered>; reset(): void }
    }
  ).sender

  /** 缓冲里的 PV url（按入队顺序） */
  const pvUrls = (): Array<string | undefined> =>
    [...sender.groups.values()]
      .flat()
      .filter((p) => p.data.behavior?.behaviorType === 'page_view')
      .map((p) => p.data.behavior.url)

  /** 回到「首屏」：导航到指定 URL（触发的是路由事件，不是 PV 时机），清缓冲与去重状态，补一条首屏 PV */
  const backToFirstScreen = (url: string): void => {
    history.replaceState({}, '', url)
    __resetBehaviorsForTest()
    sender.reset()
    trackPageViewInternal(client, 'navigate', true)
  }

  beforeEach(() => {
    backToFirstScreen('/')
    expect(pvUrls()).toEqual(['/'])
  })
  // 全文件共用一个绑定（文件末尾才解绑）：history 包装触发时找「当前绑定的 client」
  afterEach(() => {
    __resetBehaviorsForTest()
  })
  afterAll(() => {
    __resetInstrumentationForTest()
  })

  it('C-18 验收：pushState("#/a") 再 pushState("#/b")，共 3 条 PV（首屏加两次路由）', () => {
    history.pushState({}, '', '#/a')
    history.pushState({}, '', '#/b')

    // 修复前：三次的 url 都是 '/'，后两次被同 URL 去重合并
    expect(client.behavior.pendingCount).toBe(3)
    expect(pvUrls()).toEqual(['/', '/#/a', '/#/b'])
  })

  it('PV 的 url 带 hash 路由；wire 上保留路由、剥掉 hash 内的 query（与路径 query 同一策略）', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      () => Promise.resolve(new Response(null, { status: 200 }))
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch
    try {
      // 假定时器装好之后再回到首屏：发送定时器是在首条事件入队时挂上的
      backToFirstScreen('/')
      history.pushState({}, '', '#/list?token=abc')
      expect(pvUrls()).toEqual(['/', '/#/list?token=abc'])

      await vi.advanceTimersByTimeAsync(5000)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const envelope = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as TransportEnvelope
      const urls = envelope.events.map((e) => (e as { behavior?: { url?: string } }).behavior?.url)
      expect(urls).toEqual(['/', '/#/list'])
    } finally {
      vi.useRealTimers()
      globalThis.fetch = prevFetch
    }
  })

  it('页内锚点（#section-2）不是路由：不产生新 PV', () => {
    history.pushState({}, '', '#section-2')
    expect(pvUrls()).toEqual(['/'])
  })

  it('同一 hash 路由连续出现仍合并（去重不受影响）', () => {
    history.pushState({}, '', '#/a')
    history.pushState({}, '', '#/a')
    expect(pvUrls()).toEqual(['/', '/#/a'])
  })

  it('hashchange 触发的路由变化（<a href="#/b"> 这类原生跳转）同样产生 PV', async () => {
    location.hash = '#/b'
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(pvUrls()).toEqual(['/', '/#/b'])
  })
})
