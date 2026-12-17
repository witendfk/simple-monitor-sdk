// @vitest-environment jsdom
/**
 * 全局处理器捕获的错误的 mechanism / handled（批 3 第 2 组 H-06）——独占文件：
 * 监听器在 init 时刻绑定到 window，一个文件只能 init 一次。
 *
 * window error → onerror / false；unhandledrejection → onunhandledrejection / false；
 * 资源加载失败 → resource、请求失败 → http——这两类不是异常，不带 handled。
 * 另：filterXhrUrlRegExp 命中的失败请求计入丢弃账本（H-02）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ErrorTypes } from '@simple-monitor/types'
import { MonitorClient } from '@simple-monitor/core'
import { init as initBrowser } from '../../packages/browser/src/index'
import { FakeXHR } from './helpers/fakeXhr'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

// XHR 包装在 init 时刻打在当时的 XMLHttpRequest 原型上：先换上替身再 init
;(globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = FakeXHR
const client = new MonitorClient()
const sendSpy = vi.spyOn(client.transport, 'send').mockResolvedValue(undefined)
initBrowser(baseOptions, client)

interface Sent {
  type: string
  mechanism?: string
  handled?: boolean
}

/** 上一条上报；没有上报或报了多条都算用例失败 */
function lastSent(): Sent {
  const calls = (sendSpy.mock.calls as Array<[Sent]>).slice()
  sendSpy.mockClear()
  expect(calls).toHaveLength(1)
  return calls[0][0]
}

describe('全局处理器捕获的 mechanism / handled', () => {
  beforeEach(() => {
    sendSpy.mockClear()
  })
  afterEach(() => {
    client.options.filterXhrUrlRegExp = undefined
  })

  it('window error 事件（代码错误）：onerror / false', () => {
    window.dispatchEvent(new ErrorEvent('error', { error: new Error('boom'), message: 'boom' }))

    expect(lastSent()).toMatchObject({
      type: ErrorTypes.JAVASCRIPT_ERROR,
      mechanism: 'onerror',
      handled: false,
    })
  })

  it('unhandledrejection：onunhandledrejection / false', () => {
    const event = new Event('unhandledrejection') as PromiseRejectionEvent
    Object.defineProperty(event, 'reason', { value: new Error('rejected') })
    window.dispatchEvent(event)

    expect(lastSent()).toMatchObject({
      type: ErrorTypes.PROMISE_ERROR,
      mechanism: 'onunhandledrejection',
      handled: false,
    })
  })

  it('资源加载失败：resource，不带 handled（不是异常）', () => {
    const img = document.createElement('img')
    const event = new ErrorEvent('error')
    Object.defineProperty(event, 'target', { value: img })
    window.dispatchEvent(event)

    const sent = lastSent()
    expect(sent.type).toBe(ErrorTypes.RESOURCE_ERROR)
    expect(sent.mechanism).toBe('resource')
    expect('handled' in sent).toBe(false)
  })

  it('请求失败：http，不带 handled', () => {
    const xhr = new FakeXHR()
    xhr.open('GET', 'http://api.example.com/users')
    xhr.send()
    xhr.fire(500)

    const sent = lastSent()
    expect(sent.type).toBe(ErrorTypes.FETCH_ERROR)
    expect(sent.mechanism).toBe('http')
    expect('handled' in sent).toBe(false)
  })

  it('filterXhrUrlRegExp 命中的失败请求：不监控，但计入丢弃账本 error × filter', () => {
    client.options.filterXhrUrlRegExp = /\/secret/
    const recordDrop = vi.spyOn(client.transport, 'recordDrop')
    const failed = new FakeXHR()
    failed.open('GET', 'http://api.example.com/secret')
    failed.send()
    failed.fire(500)

    expect(sendSpy).not.toHaveBeenCalled()
    // count 缺省 1：调用处不传第三个实参
    expect(recordDrop).toHaveBeenCalledWith('error', 'filter')

    // 成功请求本来就可能被采样掉：不算丢数据，不记账
    const ok = new FakeXHR()
    ok.open('GET', 'http://api.example.com/secret')
    ok.send()
    ok.fire(200)
    expect(recordDrop).toHaveBeenCalledTimes(1)
  })

  it('window error 事件的 cause 链同样带上（D-01）', () => {
    window.dispatchEvent(
      new ErrorEvent('error', {
        error: new Error('outer', { cause: new Error('inner') }),
        message: 'outer',
      })
    )

    const sent = lastSent() as Sent & { causes?: Array<{ message: string }> }
    expect(sent.message).toBe('outer')
    expect(sent.causes?.map((c) => c.message)).toEqual(['inner'])
  })
})
