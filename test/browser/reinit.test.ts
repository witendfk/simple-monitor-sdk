// @vitest-environment jsdom
/**
 * L-07：browser 采集层 destroy 后同页可以重新 init——独占文件（原生包装按文件装一次）。
 *
 * 修复前没有 destroy。用复位口解绑后换 client 重新 init，得到的是「半绑定」：error 这类监听器
 * 再装一套（新旧两个 client 各收到一次），XHR / fetch / console / history 的原生包装仍只认
 * 第一个 client。同一个页面两套口径并存，没有入口可以干净地重来。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ErrorTypes, BreadCrumbTypes } from '@simple-monitor/types'
import { MonitorClient } from '@simple-monitor/core'
import { init as initBrowser, destroy as destroyBrowser } from '../../packages/browser/src/index'
import { FakeXHR } from './helpers/fakeXhr'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('L-07：browser 采集层 destroy 后重新 init', () => {
  const RealXHR = globalThis.XMLHttpRequest
  /** 业务侧自己的 fetch：解绑后请求必须原样到达它 */
  const hostFetch = vi.fn((): Promise<Response> => Promise.resolve(new Response('ok')))
  /** 装在 SDK 包装之前：console 是否照常输出以它为准 */
  const rawConsoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  // 顺序铁律：fetch 替身先于第一次 init 就位。SDK 的 fetch 包装绑定的是 init 当时的 window.fetch，
  // 之后再给 window.fetch 赋值会把包装盖掉（与宿主运行时改写 window.fetch 是同一种情况）
  window.fetch = hostFetch as unknown as typeof fetch
  /** 每个 client 都关掉 send，只看「谁收到了几次」 */
  const armed = (): { client: MonitorClient; send: ReturnType<typeof vi.spyOn> } => {
    const client = new MonitorClient()
    return { client, send: vi.spyOn(client.transport, 'send').mockResolvedValue(undefined) }
  }
  const jsError = (message: string): void => {
    window.dispatchEvent(new ErrorEvent('error', { error: new Error(message) }))
  }

  beforeEach(() => {
    globalThis.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest
    hostFetch.mockReset()
    hostFetch.mockImplementation(() => Promise.resolve(new Response('ok')))
  })
  afterEach(() => {
    destroyBrowser()
    globalThis.XMLHttpRequest = RealXHR
  })

  it('验收：解绑后直通不采集；重新 init 后错误只进新 client、恰好一次', () => {
    const a = armed()
    expect(initBrowser(baseOptions, a.client)).toBe(true)
    jsError('first life')
    expect(a.send).toHaveBeenCalledTimes(1)

    destroyBrowser()
    let hostSaw = 0
    window.addEventListener('error', () => {
      hostSaw += 1
    })
    jsError('between')
    expect(hostSaw).toBe(1) // 宿主自己的监听器照常收到
    expect(a.send).toHaveBeenCalledTimes(1) // 旧 client 不再采集

    const b = armed()
    expect(initBrowser(baseOptions, b.client)).toBe(true)
    jsError('second life')
    // 修复前（用复位口模拟解绑）：a.send 变成 2——监听器又装了一套，旧 client 照常上报
    expect(b.send).toHaveBeenCalledTimes(1)
    expect(a.send).toHaveBeenCalledTimes(1)
  })

  it('原生包装只装一次：重新 init 不叠层，XHR 只进新 client', () => {
    const a = armed()
    initBrowser(baseOptions, a.client)
    const wrappedOpen = FakeXHR.prototype.open
    destroyBrowser()

    const b = armed()
    initBrowser(baseOptions, b.client)
    expect(FakeXHR.prototype.open).toBe(wrappedOpen)

    const xhr = new FakeXHR()
    xhr.open('GET', 'http://api.example.com/users')
    xhr.send()
    xhr.fire(500)
    // 修复前：包装闭包里是第一个 client——b.send 0 次、a.send 1 次
    expect(b.send).toHaveBeenCalledTimes(1)
    expect(a.send).not.toHaveBeenCalled()
  })

  it('解绑期间：fetch / XHR / console / 路由 / 点击全部直通，宿主行为不变，旧 client 零采集', async () => {
    const a = armed()
    initBrowser(baseOptions, a.client)
    destroyBrowser()
    a.client.breadcrumb.clear()

    // fetch：失败原样抛回业务，只发一次
    hostFetch.mockImplementationOnce(() => Promise.reject(new TypeError('down')))
    await expect(window.fetch('http://api.example.com/dropped')).rejects.toThrow('down')
    expect(hostFetch).toHaveBeenCalledTimes(1)
    hostFetch.mockClear()
    expect(await (window.fetch('http://api.example.com/ok') as Promise<Response>)).toBeDefined()
    expect(hostFetch).toHaveBeenCalledTimes(1)

    // XHR：业务自己的监听器照常触发，请求对象上不留 SDK 的记录
    const xhr = new FakeXHR()
    const hostLoadEnd = vi.fn()
    xhr.addEventListener('loadend', hostLoadEnd)
    xhr.open('GET', 'http://api.example.com/x')
    xhr.send()
    xhr.fire(500, 'body')
    expect(hostLoadEnd).toHaveBeenCalledTimes(1)
    expect(xhr.status).toBe(500)
    expect((xhr as unknown as { monitor_xhr?: unknown }).monitor_xhr).toBeUndefined()

    rawConsoleError.mockClear()
    console.error('still printed')
    expect(rawConsoleError).toHaveBeenCalledTimes(1)

    history.pushState({}, '', '#/unbound')
    expect(location.hash).toBe('#/unbound')

    const unboundButton = document.createElement('button')
    unboundButton.textContent = 'unbound'
    document.body.appendChild(unboundButton)
    unboundButton.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    unboundButton.remove()

    await tick()
    expect(a.send).not.toHaveBeenCalled()
    expect(a.client.breadcrumb.getStack()).toHaveLength(0)
  })

  it('重新 init 后：fetch 失败 / console / 路由 / 点击各进新 client 恰好一次，旧 client 不再收到', async () => {
    const a = armed()
    initBrowser(baseOptions, a.client)
    destroyBrowser()
    a.client.breadcrumb.clear()

    history.replaceState({}, '', '/')
    const b = armed()
    initBrowser(baseOptions, b.client)
    const boundAt = location.href

    hostFetch.mockImplementationOnce(() => Promise.reject(new TypeError('down')))
    await expect(window.fetch('http://api.example.com/reborn')).rejects.toThrow('down')
    expect(b.send).toHaveBeenCalledTimes(1)
    expect(b.send.mock.calls[0][0].type).toBe(ErrorTypes.FETCH_ERROR)

    console.error('reborn')
    history.pushState({}, '', '#/reborn')
    // 点在真实子元素上：body 本身不是有效的点击目标（htmlElementAsString 返回 null）
    const button = document.createElement('button')
    button.textContent = 'reborn'
    document.body.appendChild(button)
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    button.remove()
    await tick()

    const crumbs = b.client.breadcrumb.getStack()
    const count = (type: string): number => crumbs.filter((c) => c.type === type).length
    expect(count(BreadCrumbTypes.FETCH)).toBe(1)
    expect(count(BreadCrumbTypes.CONSOLE)).toBe(1)
    expect(count(BreadCrumbTypes.ROUTE)).toBe(1)
    expect(count(BreadCrumbTypes.CLICK)).toBe(1)
    // 路由的 from 是重新 init 时的地址，不是上一个 client 时代留下的旧值
    expect(crumbs.find((c) => c.type === BreadCrumbTypes.ROUTE)?.data).toMatchObject({
      from: boundAt,
    })

    expect(a.send).not.toHaveBeenCalled()
    expect(a.client.breadcrumb.getStack()).toHaveLength(0)
  })

  it('重新 init 的新 client 有自己的首屏 PV（不被上一个 client 的同 URL 去重吃掉）', () => {
    const withPv = { ...baseOptions, behavior: { pageView: true }, trackSampleRate: 1 }
    const a = armed()
    initBrowser(withPv, a.client)
    expect(a.client.behavior.pendingCount).toBe(1)

    destroyBrowser()
    const b = armed()
    initBrowser(withPv, b.client)
    // 修复前：lastPvUrl 还留着同一个 URL，新 client 的首屏 PV 被当成重复，0 条
    expect(b.client.behavior.pendingCount).toBe(1)
  })
})
