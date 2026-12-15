// @vitest-environment jsdom
/**
 * SDK 标识的两条通道一致性：错误/性能信封（TransportData）与行为信封（BehaviorTracker）
 * 的 auth.sdk 必须同源。
 *
 * 曾经 shared 常量是 0.0.1、行为信封在 client 里硬编码 0.1.0——同一次会话里两条通道报不同的
 * SDK 版本，按版本做的发版回归分析直接失真。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { ErrorTypes } from '@simple-monitor/types'
import { MonitorClient } from '@simple-monitor/core'
import { SDK_NAME, SDK_VERSION } from '@simple-monitor/shared'
import type { TransportEnvelope } from '@simple-monitor/protocol'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }
const prevFetch = globalThis.fetch

describe('SDK 标识两条通道一致', () => {
  afterEach(() => {
    vi.useRealTimers()
    globalThis.fetch = prevFetch
  })

  it('错误信封与行为信封的 auth.sdk 相同，且都来自 shared 常量', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      () => Promise.resolve(new Response(null, { status: 200 }))
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const client = new MonitorClient()
    client.init({ ...baseOptions, trackSampleRate: 1 })
    await client.transport.send({
      type: ErrorTypes.LOG_ERROR,
      url: 'http://x/',
      level: 'Low',
      message: 'm',
    })
    client.track('evt')
    await vi.advanceTimersByTimeAsync(5000)

    const envelopes = fetchMock.mock.calls.map(
      ([, init]) => JSON.parse(String(init?.body)) as TransportEnvelope
    )
    expect(envelopes).toHaveLength(2)
    for (const envelope of envelopes) {
      expect(envelope.auth.sdk).toEqual({ name: SDK_NAME, version: SDK_VERSION })
    }
  })
})
