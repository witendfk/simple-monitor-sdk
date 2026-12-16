// @vitest-environment jsdom
/**
 * fetch 补丁的宿主无伤性（批 1 第 4 组 C-09 / C-21）——独占文件：
 * 包装发生在 init 时刻并绑定 window.fetch 引用，一个文件只能 init 一次。
 *
 * - C-09：注入追踪头时用 `new Headers(init?.headers)` 整体替换请求头。input 是 Request、
 *   init 没给 headers 时，这个 Headers 是空的，Request 自带的 Content-Type / Authorization 被丢掉
 *   ——业务带着凭证的请求变成无凭证请求，监控改坏了宿主的功能。
 * - C-21：业务用 AbortController 主动取消请求时 fetch 以 AbortError 拒绝，旧实现把它记成
 *   status=0 的请求失败并上报。现在面包屑里留一条 cancelled（Info 级），不上报。
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { BreadCrumbTypes } from '@simple-monitor/types'
import { MonitorClient } from '@simple-monitor/core'
import {
  init as initBrowser,
  __resetInstrumentationForTest,
} from '../../packages/browser/src/index'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

describe('fetch 补丁：请求头与取消（独占一个文件）', () => {
  const client = new MonitorClient()
  const sendSpy = vi.spyOn(client.transport, 'send').mockResolvedValue(undefined)
  const stubFetch = vi.fn()

  // 顺序铁律：先 stub window.fetch，再 init（包装绑定这个引用）
  window.fetch = stubFetch as unknown as typeof fetch
  initBrowser(baseOptions, client)
  client.options.enableTraceId = true
  client.options.includeHttpUrlTraceIdRegExp = /api\.example\.com/
  // 解绑放在文件末尾：包装触发时找「当前绑定的 client」，每条用例后解绑的话后面就没有绑定了
  afterAll(() => __resetInstrumentationForTest())

  beforeEach(() => {
    stubFetch.mockReset()
    stubFetch.mockImplementation(() => Promise.resolve(new Response('{}')))
    client.breadcrumb.clear()
    sendSpy.mockClear()
    client.options.enableTraceId = true
  })

  /** 原生 fetch 实际收到的请求头 */
  const headersSeenByNative = (call = 0): Headers =>
    new Headers(stubFetch.mock.calls[call][1]?.headers)

  it('C-09 fetch(Request)：注入追踪头时保留 Request 自带的请求头', async () => {
    const request = new Request('https://api.example.com/pay', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer t' },
      body: '{"amount":1}',
    })
    await window.fetch(request)

    const headers = headersSeenByNative()
    expect(headers.get('traceparent')).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/)
    expect(headers.get('content-type')).toBe('application/json')
    expect(headers.get('authorization')).toBe('Bearer t')
  })

  it('C-09 init 与 Request 都带请求头时以 init 为准（与 fetch 规范一致：整体替换，不合并）', async () => {
    await window.fetch(
      new Request('https://api.example.com/a', { headers: { 'x-from': 'request' } }),
      {
        headers: { 'x-from': 'init' },
      }
    )
    const headers = headersSeenByNative()
    expect(headers.get('x-from')).toBe('init')
    expect(headers.get('traceparent')).toBeTruthy()
  })

  it('C-09 没开追踪头注入时 init 原样交给原生 fetch，Request 自带的头不经手', async () => {
    client.options.enableTraceId = false
    await window.fetch(new Request('https://api.example.com/a', { headers: { 'x-a': '1' } }))
    expect(stubFetch.mock.calls[0][0]).toBeInstanceOf(Request)
    expect(stubFetch.mock.calls[0][1]).toBeUndefined()
  })

  it('C-09 注入追踪头不改动业务传入的 init 对象', async () => {
    const init = { method: 'POST', headers: { 'x-a': '1' } }
    await window.fetch('https://api.example.com/a', init)

    expect(init).toEqual({ method: 'POST', headers: { 'x-a': '1' } })
    expect(stubFetch.mock.calls[0][1]).not.toBe(init)
    expect(headersSeenByNative().get('x-a')).toBe('1')
  })

  it('C-21 业务主动取消（AbortError）：面包屑记为 cancelled（Info 级）、不上报，异常原样抛回', async () => {
    const apiSpy = vi.spyOn(client.behavior, 'sendApi').mockImplementation(() => undefined)
    const abortError = new DOMException('The user aborted a request.', 'AbortError')
    stubFetch.mockReturnValueOnce(Promise.reject(abortError))

    await expect(window.fetch('https://api.example.com/slow')).rejects.toBe(abortError)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(sendSpy).not.toHaveBeenCalled()
    expect(apiSpy).not.toHaveBeenCalled()
    const crumbs = client.breadcrumb.getStack().filter((b) => b.type === BreadCrumbTypes.FETCH)
    expect(crumbs).toHaveLength(1)
    expect(crumbs[0]).toMatchObject({
      level: 'info',
      data: { message: 'cancelled https://api.example.com/slow', response: { status: 0 } },
    })
  })

  it('AbortSignal.timeout 触发的 TimeoutError 仍然上报（超时是真实失败）', async () => {
    stubFetch.mockReturnValueOnce(
      Promise.reject(new DOMException('Signal timed out.', 'TimeoutError'))
    )
    await expect(window.fetch('https://api.example.com/slow')).rejects.toThrow('Signal timed out.')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy.mock.calls[0][0].response.status).toBe(0)
  })

  it('普通网络错误照常上报 status=0（回归）', async () => {
    stubFetch.mockReturnValueOnce(Promise.reject(new TypeError('Failed to fetch')))
    await expect(window.fetch('https://api.example.com/down')).rejects.toThrow('Failed to fetch')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy.mock.calls[0][0].response.status).toBe(0)
  })
})
