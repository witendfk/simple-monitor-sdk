// @vitest-environment jsdom
/**
 * P2 回归：destroy 丢弃批量缓冲（销毁后不再有任何发送行为）
 */
import { describe, it, expect, vi } from 'vitest'
import { ErrorTypes } from '@simple-monitor/types'
import { MonitorClient, clearDedup } from '@simple-monitor/core'

describe('client.destroy 清理批量缓冲', () => {
  it('销毁后缓冲归零、disabled 置位', async () => {
    clearDedup()
    const client = new MonitorClient()
    client.init({ dsn: 'http://localhost/report', apikey: 'k' })
    await client.transport.send({
      type: ErrorTypes.LOG_ERROR,
      message: 'pending',
      level: 'Low',
      url: 'http://x/',
    })
    expect(client.transport.bufferedCount).toBe(1)

    client.destroy()
    expect(client.transport.bufferedCount).toBe(0)
    expect(client.options.disabled).toBe(true)
  })

  it('L-03 销毁后不再有任何发送：在途重试停止，online 不再触发重放', async () => {
    vi.useFakeTimers()
    const prevFetch = globalThis.fetch
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 500 })))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    try {
      clearDedup()
      const client = new MonitorClient()
      client.init({ dsn: 'http://localhost/report', apikey: 'k' })
      await client.transport.send({
        type: ErrorTypes.LOG_ERROR,
        message: 'pending',
        level: 'Low',
        url: 'http://x/',
      })
      await vi.advanceTimersByTimeAsync(5000) // 定时 flush：第 1 次请求 500，进入退避
      expect(fetchMock).toHaveBeenCalledTimes(1)

      client.destroy()
      await vi.advanceTimersByTimeAsync(60_000)
      // 修复前：重试继续跑到耗尽（共 3 次），再落缓存
      expect(fetchMock).toHaveBeenCalledTimes(1)

      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
      globalThis.fetch = prevFetch
    }
  })
})
