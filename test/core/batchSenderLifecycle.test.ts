// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-explicit-any -- 测试替身与私有字段观测场景豁免（对齐 batchSenderHardening 先例） */
/**
 * BatchSender 的生命周期（批 2 第 1 组 L-01 / L-02 / L-03）。
 *
 *  - L-02 离场时把所有 dsn 的缓冲摊平成一批，信封的目的地址取自组内第一条——B 组的事件
 *    投到 A 的地址，而且只发得出一个 beacon。
 *  - L-01 错误/性能通道与行为通道各有一个 sender，各自监听 online、各自重放同一个 IndexedDB
 *    存储；drain() 是「取全部」不认领，同一条缓存被发两遍。
 *  - L-03 reset() 只清定时器和缓冲：在途重试继续跑并落缓存，online 监听不移除——与
 *    「销毁后不再有任何发送行为」的声明不符。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PROTOCOL_VERSION, type TransportEnvelope } from '@simple-monitor/protocol'
import { BatchSender, EnvelopeCache, type CachedEnvelope } from '@simple-monitor/core'

const envelopeFixture = (n: number): TransportEnvelope => ({
  protocolVersion: PROTOCOL_VERSION,
  sentAt: Date.now(),
  auth: { apiKey: 'k', sdk: { name: 't', version: '0' } },
  session: { sessionId: 's', trackerId: 't' },
  context: { page: 'http://x/' },
  events: Array.from({ length: n }, () => ({
    kind: 'perf',
    metrics: [{ name: 'fps', value: 60 }],
  })),
})

/** 内存版缓存替身（模拟 IndexedDB 语义：save/drain/deleteById；id 自增） */
class FakeCache extends EnvelopeCache {
  public items: Array<CachedEnvelope & { id: number }> = []
  private seq = 0
  async save(dsn: string, json: string): Promise<void> {
    this.items.push({ dsn, json, sentAt: Date.now(), id: ++this.seq })
  }
  async drain(): Promise<Array<CachedEnvelope & { id: number }>> {
    return this.items
  }
  async deleteById(id: number): Promise<void> {
    this.items = this.items.filter((e) => e.id !== id)
  }
}

const buildFor = (
  payloads: Array<{ dsn: string }>
): { dsn: string; envelope: TransportEnvelope } => ({
  dsn: payloads[0].dsn,
  envelope: envelopeFixture(payloads.length),
})

describe('L-02：离场时按 dsn 逐组投递', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('验收：两个 dsn 各缓冲 1 条，markLeaving 后发 2 个 beacon，URL 各是各的', () => {
    const beacon = vi.fn<(url: string, data?: string) => boolean>(() => true)
    vi.stubGlobal('navigator', { sendBeacon: beacon })
    const batches: Array<Array<string>> = []
    const sender = new BatchSender({
      buildEnvelope: (payloads) => {
        batches.push(payloads.map((p) => p.dsn))
        return buildFor(payloads)
      },
    })
    sender.add('http://a/report', { a: 1 })
    sender.add('http://b/report', { b: 1 })

    sender.markLeaving()
    // 修复前：两组合成一批，只发 1 个 beacon，B 的事件投到 A 的地址
    expect(beacon).toHaveBeenCalledTimes(2)
    expect(beacon.mock.calls.map(([url]) => url)).toEqual(['http://a/report', 'http://b/report'])
    // 每次组装信封的载荷同属一个 dsn
    expect(batches).toEqual([['http://a/report'], ['http://b/report']])
    expect(sender.bufferedCount).toBe(0)
  })

  it('同一个 dsn 的多条事件离场时仍合并成一个信封（回归）', () => {
    const beacon = vi.fn<(url: string, data?: string) => boolean>(() => true)
    vi.stubGlobal('navigator', { sendBeacon: beacon })
    const sender = new BatchSender({ buildEnvelope: buildFor })
    sender.add('http://a/report', { a: 1 })
    sender.add('http://a/report', { a: 2 })

    sender.markLeaving()
    expect(beacon).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(beacon.mock.calls[0][1])).events).toHaveLength(2)
  })
})

describe('L-01：online 重放不重复', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    delete (globalThis as any).fetch
  })

  it('验收：两个 sender 共用同一个缓存，2 条缓存在 online 后各发 1 次', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })))
    ;(globalThis as any).fetch = fetchMock
    const cache = new FakeCache()
    await cache.save('http://x/report', '{"a":1}')
    await cache.save('http://x/report', '{"b":2}')
    new BatchSender({ buildEnvelope: buildFor, cache })
    new BatchSender({ buildEnvelope: buildFor, cache })

    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)

    // 修复前：两个 sender 各重放一遍，2 条缓存发 4 次
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(cache.items).toHaveLength(0)
  })

  it('生产路径：不注入缓存时，同一页面的 sender 共享一个缓存实例（单飞锁才锁得住）', () => {
    const a = new BatchSender({ buildEnvelope: buildFor })
    const b = new BatchSender({ buildEnvelope: buildFor })
    expect((a as any).cache).toBe((b as any).cache)
  })

  it('各自注入的缓存互不阻塞：各重放各的（回归，防止锁得过宽）', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })))
    ;(globalThis as any).fetch = fetchMock
    const cacheA = new FakeCache()
    const cacheB = new FakeCache()
    await cacheA.save('http://a/report', '{"a":1}')
    await cacheB.save('http://b/report', '{"b":1}')
    new BatchSender({ buildEnvelope: buildFor, cache: cacheA })
    new BatchSender({ buildEnvelope: buildFor, cache: cacheB })

    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(cacheA.items).toHaveLength(0)
    expect(cacheB.items).toHaveLength(0)
  })

  it('重放进行中又来一次 online：不叠加第二次重放', async () => {
    let release!: () => void
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(new Response(null, { status: 200 }))
        })
    )
    ;(globalThis as any).fetch = fetchMock
    const cache = new FakeCache()
    await cache.save('http://x/report', '{"a":1}')
    await cache.save('http://x/report', '{"b":2}')
    new BatchSender({ buildEnvelope: buildFor, cache })

    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    // 修复前：两次重放并发，第一条缓存在途时就已被发了两遍
    expect(fetchMock).toHaveBeenCalledTimes(1)

    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('L-03：destroy 做诚实', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    delete (globalThis as any).fetch
  })

  it('验收：fetch 一直 500，destroy 后推进 60 秒不再有请求，也不落缓存', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 500 })))
    ;(globalThis as any).fetch = fetchMock
    const cache = new FakeCache()
    const saveSpy = vi.spyOn(cache, 'save').mockResolvedValue(undefined)
    const sender = new BatchSender({ buildEnvelope: buildFor, cache })
    sender.add('http://a/report', { a: 1 })
    await vi.advanceTimersByTimeAsync(5000) // 定时 flush：第 1 次请求 500，进入退避
    expect(fetchMock).toHaveBeenCalledTimes(1)

    sender.destroy()
    await vi.advanceTimersByTimeAsync(60_000)
    // 修复前：退避后继续重试到耗尽（共 3 次），再落缓存等下次重放
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(saveSpy).not.toHaveBeenCalled()
  })

  it('验收：destroy 后派发 online 不再触发重放', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })))
    ;(globalThis as any).fetch = fetchMock
    const cache = new FakeCache()
    await cache.save('http://x/report', '{"a":1}')
    const sender = new BatchSender({ buildEnvelope: buildFor, cache })
    sender.destroy()

    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    // 修复前：online 监听没摘，缓存照样被重放出去
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('destroy 后 add 不再缓冲，markLeaving 也不再发送', () => {
    const beacon = vi.fn<(url: string, data?: string) => boolean>(() => true)
    vi.stubGlobal('navigator', { sendBeacon: beacon })
    const sender = new BatchSender({ buildEnvelope: buildFor })
    sender.destroy()

    sender.add('http://a/report', { a: 1 })
    sender.markLeaving()
    expect(sender.bufferedCount).toBe(0)
    expect(beacon).not.toHaveBeenCalled()
  })

  it('重放进行中 destroy：在途那条发完即止，剩余缓存不再发送', async () => {
    let release!: () => void
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(new Response(null, { status: 200 }))
        })
    )
    ;(globalThis as any).fetch = fetchMock
    const cache = new FakeCache()
    await cache.save('http://x/report', '{"a":1}')
    await cache.save('http://x/report', '{"b":2}')
    const sender = new BatchSender({ buildEnvelope: buildFor, cache })

    const replaying = sender.replay()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    sender.destroy()
    release()
    await replaying

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(cache.items).toHaveLength(1) // 第二条留在缓存里，下次页面加载再重放
  })
})

describe('L-04：flushAll 的结果（缓冲是否全部被服务端确认）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    delete (globalThis as any).fetch
  })

  it('服务端 2xx：发出缓冲并返回 true，缓冲清空', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })))
    ;(globalThis as any).fetch = fetchMock
    const sender = new BatchSender({ buildEnvelope: buildFor })
    sender.add('http://a/report', { a: 1 })
    sender.add('http://a/report', { a: 2 })

    await expect(sender.flushAll()).resolves.toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sender.bufferedCount).toBe(0)
  })

  it('没有缓冲时返回 true', async () => {
    const sender = new BatchSender({ buildEnvelope: buildFor })
    await expect(sender.flushAll()).resolves.toBe(true)
  })

  it('重试耗尽：返回 false——事件进了离线缓存，没被确认', async () => {
    const fetchMock = vi.fn(() => Promise.reject(new TypeError('offline')))
    ;(globalThis as any).fetch = fetchMock
    const cache = new FakeCache()
    const sender = new BatchSender({ buildEnvelope: buildFor, cache })
    sender.add('http://a/report', { a: 1 })

    const flushing = sender.flushAll()
    await vi.advanceTimersByTimeAsync(10_000) // 退避 500ms → 1s → 2s
    await expect(flushing).resolves.toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(cache.items).toHaveLength(1)
  })

  it('服务端 4xx 拒绝：返回 false，不重试', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 400 })))
    ;(globalThis as any).fetch = fetchMock
    const sender = new BatchSender({ buildEnvelope: buildFor })
    sender.add('http://a/report', { a: 1 })

    await expect(sender.flushAll()).resolves.toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('flush 时同组已有请求在途：等它结束，再把期间新入队的一并发出', async () => {
    // 前两次请求挂起（由用例决定何时结束）；之后一律立即 500——第二条的失败重试走这里
    const resolvers: Array<(res: Response) => void> = []
    const fetchMock = vi.fn((): Promise<Response> => {
      if (resolvers.length >= 2) return Promise.resolve(new Response(null, { status: 500 }))
      return new Promise<Response>((resolve) => {
        resolvers.push(resolve)
      })
    })
    ;(globalThis as any).fetch = fetchMock
    const sender = new BatchSender({ buildEnvelope: buildFor })
    sender.add('http://a/report', { a: 1 })
    await vi.advanceTimersByTimeAsync(5000) // 定时 flush 发出第 1 条，请求挂起
    expect(fetchMock).toHaveBeenCalledTimes(1)

    sender.add('http://a/report', { a: 2 })
    const flushing = sender.flushAll()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1) // 同组在途：不并发

    resolvers[0](new Response(null, { status: 200 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(2) // 在途结束后紧接着发第 2 条
    resolvers[1](new Response(null, { status: 500 }))
    await vi.advanceTimersByTimeAsync(10_000)
    // 修复前：flushAll 对在途组是 no-op，第 2 条要么滞留要么结果无从得知
    await expect(flushing).resolves.toBe(false)
    expect(sender.bufferedCount).toBe(0)
  })
})
