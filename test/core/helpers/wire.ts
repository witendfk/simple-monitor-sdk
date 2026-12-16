/* eslint-disable @typescript-eslint/no-explicit-any -- 读 fetch 桩里的线上形态，字段随协议加性扩展 */
import { vi } from 'vitest'

/** SDK 经 fetch 发出的信封（线上形态，JSON 已解） */
export interface WireEnvelope {
  dsn: string
  context: Record<string, any>
  events: Array<Record<string, any>>
}

/**
 * 指定状态码的 fetch 桩。顺带关掉 CompressionStream：信封过 1KB 时发送端会转成 gzip，
 * body 就不是字符串了，读线上形态得先解压——这些用例只关心信封内容，不关心压缩。
 */
export function stubFetch(status = 200): ReturnType<typeof vi.fn> {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response(null, { status })))
  )
  vi.stubGlobal('CompressionStream', undefined)
  return globalThis.fetch as unknown as ReturnType<typeof vi.fn>
}

/** 读出 fetch 桩收到的全部信封（按发出顺序） */
export function sentEnvelopes(fetchMock: ReturnType<typeof vi.fn>): WireEnvelope[] {
  return fetchMock.mock.calls.map(([url, init]) => ({
    ...(JSON.parse((init as RequestInit).body as string) as Omit<WireEnvelope, 'dsn'>),
    dsn: url as string,
  }))
}
