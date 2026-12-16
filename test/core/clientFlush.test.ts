// @vitest-environment jsdom
/**
 * client.flush()（批 2 第 2 组 L-04）：把两个通道（错误/性能、行为/API）的缓冲立即发出，
 * 不等 5 秒定时或 10 条阈值；返回值说明缓冲里的每一条是否都被服务端确认。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { ErrorTypes } from '@simple-monitor/types'
import { MonitorClient } from '@simple-monitor/core'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k', trackSampleRate: 1 }
const prevFetch = globalThis.fetch

describe('client.flush()', () => {
  afterEach(() => {
    vi.useRealTimers()
    globalThis.fetch = prevFetch
  })

  // 错误去重是会话级的（同 key 最多报 2 次）：每条用例各用一个 customTag，互不吃掉对方的名额
  const flushError = (client: MonitorClient, tag: string): Promise<void> =>
    client.transport.send({
      type: ErrorTypes.LOG_ERROR,
      url: 'http://x/',
      level: 'Low',
      message: 'm',
      customTag: tag,
    })

  it('把错误通道与行为通道的缓冲都发出，返回 true', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const client = new MonitorClient()
    client.init(baseOptions)
    await flushError(client, 'both')
    client.track('evt')
    expect(client.transport.bufferedCount).toBe(1)
    expect(client.behavior.pendingCount).toBe(1)

    await expect(client.flush()).resolves.toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(client.transport.bufferedCount).toBe(0)
    expect(client.behavior.pendingCount).toBe(0)
  })

  it('上报后不等 send 的 promise 就 flush：事件照样发出，不漏', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const client = new MonitorClient()
    // beforeDataReport 允许异步：入队要晚于 send() 返回
    client.init({ ...baseOptions, beforeDataReport: async (data) => data })
    client.captureMessage('fire and forget', { tag: 'immediate' })
    client.track('evt')

    // 修复前：flush 同步读缓冲时事件还没入队——什么都没发却返回 true
    await expect(client.flush()).resolves.toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(client.transport.bufferedCount).toBe(0)
    expect(client.behavior.pendingCount).toBe(0)
  })

  it('服务端不确认（重试耗尽）：返回 false', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(() => Promise.reject(new TypeError('offline')))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const client = new MonitorClient()
    client.init(baseOptions)
    await flushError(client, 'exhausted')

    const flushing = client.flush()
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(flushing).resolves.toBe(false)
  })

  it('超过 timeout 仍在重试：返回 false，后台重试不中断', async () => {
    vi.useFakeTimers()
    let finish!: () => void
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((_resolve, reject) => {
          finish = () => reject(new TypeError('offline'))
        })
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const client = new MonitorClient()
    client.init(baseOptions)
    await flushError(client, 'timeout')

    const flushing = client.flush(100)
    await vi.advanceTimersByTimeAsync(100)
    await expect(flushing).resolves.toBe(false)

    // 超时只是不再等：请求仍在途，之后重试照常进行
    expect(fetchMock).toHaveBeenCalledTimes(1)
    finish()
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
