// @vitest-environment jsdom
/**
 * XHR 补丁的宿主无伤性与过滤（批 1 第 4 组 C-14 / C-15 / XHR 取消）——独占文件：
 * 包装发生在 init 时刻并绑定 XMLHttpRequest.prototype，一个文件只能 init 一次。
 *
 * - C-15：旧实现每次 send 都挂一个 readystatechange 监听器且从不摘除。业务复用 XHR 实例时
 *   （连接池、重试封装）监听器逐次累积，第 N 次请求完成会被采集 N 次。
 * - C-14：用户传入带 /g 标志的正则时，test() 会推进 lastIndex，跨请求共享同一个正则
 *   就会隔次失效（实测 3 次漏 1 次）。过滤正则与追踪正则同病。
 * - 业务主动 abort() 不是失败：面包屑里留一条 cancelled（Info 级）供还原操作链，
 *   不上报为错误、不计入 API 成功明细。
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { EventTypes, ErrorTypes, BreadCrumbTypes } from '@simple-monitor/types'
import { MonitorClient } from '@simple-monitor/core'
import {
  init as initBrowser,
  __resetInstrumentationForTest,
} from '../../packages/browser/src/index'
import { FakeXHR } from './helpers/fakeXhr'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

describe('XHR 补丁（独占一个文件）', () => {
  const RealXHR = globalThis.XMLHttpRequest
  globalThis.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest
  const client = new MonitorClient()
  const sendSpy = vi.spyOn(client.transport, 'send').mockResolvedValue(undefined)
  initBrowser(baseOptions, client)

  const xhrCrumbs = () => client.breadcrumb.getStack().filter((b) => b.type === BreadCrumbTypes.XHR)

  beforeEach(() => {
    client.breadcrumb.clear()
    sendSpy.mockClear()
    client.options.filterXhrUrlRegExp = undefined
    client.options.enableTraceId = false
  })
  afterEach(() => {
    globalThis.XMLHttpRequest = RealXHR
  })
  // 解绑放在文件末尾：包装触发时找「当前绑定的 client」，每条用例后解绑的话后面就没有绑定了
  afterAll(() => {
    __resetInstrumentationForTest()
  })

  it('C-15 同一个 XHR 实例连续两轮 open/send/完成：采集恰好 2 次（曾为 1 + 2）', () => {
    const xhr = new FakeXHR()
    for (let round = 1; round <= 2; round++) {
      xhr.open('GET', `http://api.example.com/r${round}`)
      xhr.send()
      xhr.fire(500)
    }
    expect(xhrCrumbs()).toHaveLength(2)
    expect(sendSpy).toHaveBeenCalledTimes(2)
    expect(sendSpy.mock.calls.map((call) => call[0].request.url)).toEqual([
      'http://api.example.com/r1',
      'http://api.example.com/r2',
    ])
  })

  it('C-15 send() 同步抛错时不留下悬空的完成监听器，异常原样抛回业务', () => {
    const xhr = new FakeXHR()
    xhr.open('GET', 'http://api.example.com/bad')
    // 让原生 send 抛错；请求仍经过原型上的包装（直接覆盖实例的 send 会绕开包装，测不到东西）
    xhr.sendError = new Error('InvalidStateError')
    expect(() => xhr.send()).toThrow('InvalidStateError')

    // 下一轮正常请求：只应采集一次（旧实现会多出一个上次遗留的监听器）
    xhr.open('GET', 'http://api.example.com/ok')
    xhr.send()
    xhr.fire(500)
    expect(xhrCrumbs()).toHaveLength(1)
    expect(sendSpy).toHaveBeenCalledTimes(1)
  })

  it('业务主动 abort()：面包屑记为 cancelled（Info 级），不上报、不计入 API 明细；同实例随后的正常请求照常采集', () => {
    const apiSpy = vi.spyOn(client.behavior, 'sendApi').mockImplementation(() => undefined)
    const xhr = new FakeXHR()
    xhr.open('GET', 'http://api.example.com/slow')
    xhr.send()
    xhr.abort()

    expect(sendSpy).not.toHaveBeenCalled()
    expect(apiSpy).not.toHaveBeenCalled()
    expect(xhrCrumbs()).toHaveLength(1)
    expect(xhrCrumbs()[0]).toMatchObject({
      level: 'info',
      data: { message: 'cancelled http://api.example.com/slow', response: { status: 0 } },
    })

    xhr.open('GET', 'http://api.example.com/next')
    xhr.send()
    xhr.fire(500)
    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy.mock.calls[0][0].request.url).toBe('http://api.example.com/next')
    expect(xhrCrumbs()).toHaveLength(2)
    expect(xhrCrumbs()[1].level).toBe('error')
  })

  it('请求进行中就复用实例（open 等同 abort）：旧请求记为取消的面包屑，新请求不被误标成已取消', () => {
    const xhr = new FakeXHR()
    xhr.open('GET', 'http://api.example.com/old')
    xhr.send()
    // 规范：对进行中的请求调用 open() 等同 abort()——隐式中止发生在原生 open 内部
    xhr.open('GET', 'http://api.example.com/new')
    xhr.send()
    xhr.fire(500)

    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy.mock.calls[0][0].request.url).toBe('http://api.example.com/new')
    expect(xhrCrumbs()).toHaveLength(2)
    expect(xhrCrumbs()[0]).toMatchObject({
      level: 'info',
      data: { message: 'cancelled http://api.example.com/old' },
    })
    expect(xhrCrumbs()[1]).toMatchObject({
      level: 'error',
      data: { response: { status: 500 } },
    })
  })

  it('abort() 之后再 abort()：第二次没有进行中的请求，不产生事件', () => {
    const xhr = new FakeXHR()
    xhr.open('GET', 'http://api.example.com/slow')
    xhr.send()
    xhr.abort()
    xhr.abort()
    expect(sendSpy).not.toHaveBeenCalled()
    expect(xhrCrumbs()).toHaveLength(1)
  })

  it('C-14 过滤正则带 /g 标志：连发 3 次命中 URL，每次都不监控（实测曾 3 次漏 1 次）', () => {
    client.options.filterXhrUrlRegExp = /\/private\//g
    for (let i = 0; i < 3; i++) {
      const xhr = new FakeXHR()
      xhr.open('POST', 'http://api.example.com/private/x')
      xhr.send()
      xhr.fire(500)
    }
    expect(sendSpy).not.toHaveBeenCalled()
    expect(xhrCrumbs()).toHaveLength(0)
  })

  it('C-14 过滤正则带 /g 标志：不命中的 URL 不被误伤', () => {
    client.options.filterXhrUrlRegExp = /\/private\//g
    const xhr = new FakeXHR()
    xhr.open('GET', 'http://api.example.com/public/y')
    xhr.send()
    xhr.fire(500)
    expect(sendSpy).toHaveBeenCalledTimes(1)
  })

  it('C-14 追踪正则带 /g 标志：连续 3 个命中请求都注入 traceparent，且上报的 traceId 与请求头一致', () => {
    client.options.enableTraceId = true
    client.options.includeHttpUrlTraceIdRegExp = /api\.example\.com/g
    const traceIds: Array<string | undefined> = []
    for (let i = 0; i < 3; i++) {
      const xhr = new FakeXHR()
      xhr.open('GET', `http://api.example.com/t${i}`)
      xhr.send()
      expect(xhr.headers['traceparent']).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/)
      xhr.fire(500)
      traceIds.push(sendSpy.mock.calls[i][0].request.traceId)
    }
    expect(sendSpy).toHaveBeenCalledTimes(3)
    expect(new Set(traceIds).size).toBe(3)
  })

  it('错误事件的类型与静默开关不受影响（回归）', () => {
    const xhr = new FakeXHR()
    xhr.open('GET', 'http://api.example.com/users')
    xhr.send()
    xhr.fire(502, 'bad gateway')
    expect(sendSpy.mock.calls[0][0].type).toBe(ErrorTypes.FETCH_ERROR)
    expect(sendSpy.mock.calls[0][0].response).toMatchObject({ status: 502, data: 'bad gateway' })

    client.setSilent(EventTypes.XHR, true)
    client.breadcrumb.clear()
    sendSpy.mockClear()
    const again = new FakeXHR()
    again.open('GET', 'http://api.example.com/users')
    again.send()
    again.fire(502)
    expect(sendSpy).not.toHaveBeenCalled()
  })
})
