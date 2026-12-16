// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-explicit-any -- 读 fetch 桩里的线上形态；BatchSender 的载荷对通道不透明 */
/**
 * H-02：丢弃账本（context.dropped）——事件产生了但没有发出去，按「事件类别 × 原因」计数，
 * 挂在下一个组装的信封上随它走（docs/SPEC.md §3.1）。此前这些丢弃只有 logger.warn，甚至什么都没有：
 * 去重 / 采样 / 过滤 / consent 拦截 / 行为预算耗尽 / 缓冲溢出 / 离线缓存淘汰与过期 / 服务端拒收 / 序列化失败。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { PROTOCOL_VERSION, LIMITS, TransportEnvelopeSchema } from '@simple-monitor/protocol'
import type { TransportEnvelope } from '@simple-monitor/protocol'
import { MonitorClient, BatchSender, EnvelopeCache, clearDedup } from '@simple-monitor/core'
import { sentEnvelopes, stubFetch } from './helpers/wire'
import { installFakeIdb } from './helpers/fakeIdb'

const DSN = 'http://x/report'
const baseOptions = { dsn: 'http://localhost/report', apikey: 'k', trackSampleRate: 1 }
const errorReport = (message: string) => ({
  type: 'JAVASCRIPT_ERROR',
  url: 'http://x/',
  level: 'Low',
  message,
})
const perf = () => ({ eventType: 'performance', metrics: { fps: 60 } })

/** 全部信封上的账本条目拼起来（一笔丢弃只能出现一次） */
const allDropped = (fetchMock: ReturnType<typeof vi.fn>): unknown[] =>
  sentEnvelopes(fetchMock).flatMap((envelope) => envelope.context.dropped ?? [])

const envelopeFixture = (events: unknown[]): TransportEnvelope =>
  ({
    protocolVersion: PROTOCOL_VERSION,
    sentAt: 1,
    auth: { apiKey: 'k', sdk: { name: 't', version: '0' } },
    session: { sessionId: 's', trackerId: 't' },
    context: { page: 'http://x/' },
    events,
  }) as TransportEnvelope

afterEach(() => {
  // 手动上报的去重键是会话级的：不清理的话，同一个 tag 在这个文件里用到第 3 次就被去重
  clearDedup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('H-02：丢弃账本随信封上报', () => {
  it('验收：同一错误发 5 次，信封带 { kind: "error", reason: "dedup", count: 3 }，经 schema 解析仍在', async () => {
    const fetchMock = stubFetch()
    const client = new MonitorClient()
    client.init(baseOptions)
    for (let i = 0; i < 5; i += 1) client.captureException(new Error('dedup me'), { tag: 'h02' })
    await expect(client.flush()).resolves.toBe(true)

    const [envelope] = sentEnvelopes(fetchMock)
    // 默认 maxDuplicateCount = 2：前两次照报，后三次被去重
    expect(envelope.events).toHaveLength(2)
    expect(envelope.context.dropped).toEqual([{ kind: 'error', reason: 'dedup', count: 3 }])
    expect(TransportEnvelopeSchema.parse(envelope).context.dropped).toEqual([
      { kind: 'error', reason: 'dedup', count: 3 },
    ])
  })

  it('结账即清空：计数只挂一次，之后没有丢弃的信封不带这个字段', async () => {
    const fetchMock = stubFetch()
    const client = new MonitorClient()
    client.init(baseOptions)
    for (let i = 0; i < 3; i += 1) client.captureException(new Error('reported once'), { tag: 'a' })
    await expect(client.flush()).resolves.toBe(true)
    client.captureMessage('nothing dropped since', { tag: 'b' })
    await expect(client.flush()).resolves.toBe(true)

    const [first, second, extra] = sentEnvelopes(fetchMock)
    expect(extra).toBeUndefined()
    expect(first.context.dropped).toEqual([{ kind: 'error', reason: 'dedup', count: 1 }])
    expect('dropped' in second.context).toBe(false)
  })

  it('perf 采样未命中：perf × sample', async () => {
    const fetchMock = stubFetch()
    const client = new MonitorClient()
    client.init({ ...baseOptions, sampleRate: 0 })
    for (let i = 0; i < 3; i += 1) await client.send(perf())
    client.captureMessage('carries the ledger', { tag: 'sample' })
    await expect(client.flush()).resolves.toBe(true)

    const [envelope] = sentEnvelopes(fetchMock)
    expect(envelope.events.map((event) => event.kind)).toEqual(['error'])
    expect(envelope.context.dropped).toEqual([{ kind: 'perf', reason: 'sample', count: 3 }])
  })

  it('ignoreErrors 命中与 beforeDataReport 钩子否决：error × filter', async () => {
    const fetchMock = stubFetch()
    const client = new MonitorClient()
    client.init({
      ...baseOptions,
      ignoreErrors: [/ignored by rule/],
      beforeDataReport: (data) => (String(data.data?.message).includes('vetoed') ? false : data),
    })
    await client.send(errorReport('ignored by rule'))
    await client.send(errorReport('vetoed by hook'))
    client.captureMessage('carries the ledger', { tag: 'filter' })
    await expect(client.flush()).resolves.toBe(true)

    const [envelope] = sentEnvelopes(fetchMock)
    expect(envelope.context.dropped).toEqual([{ kind: 'error', reason: 'filter', count: 2 }])
  })

  it('consent 未授予期间被拦下的事件：perf / behavior / api × consent（错误域不受限，由错误信封带出）', async () => {
    const fetchMock = stubFetch()
    const client = new MonitorClient()
    client.init({ ...baseOptions, requireConsent: true })
    await client.send(perf())
    client.track('before consent')
    client.track('before consent')
    client.behavior.sendApi({ method: 'GET', url: '/api/orders', status: 200, durationMs: 5 })
    client.captureMessage('errors are not gated', { tag: 'consent' })
    await expect(client.flush()).resolves.toBe(true)

    const [envelope] = sentEnvelopes(fetchMock)
    expect(envelope.events.map((event) => event.kind)).toEqual(['error'])
    expect(envelope.context.dropped).toEqual([
      { kind: 'perf', reason: 'consent', count: 1 },
      { kind: 'behavior', reason: 'consent', count: 2 },
      { kind: 'api', reason: 'consent', count: 1 },
    ])
  })

  it('行为事件超出单会话预算：behavior × budget（此前到 500 条后静默停采）', async () => {
    const fetchMock = stubFetch()
    const client = new MonitorClient()
    client.init(baseOptions)
    // 每 10 条 flush 一次：整段同步入队的话在途请求推进不了，组会涨到上限、混进 queue_overflow
    for (let i = 0; i <= LIMITS.maxBehaviorPerSession; i += 1) {
      client.track(`evt-${i}`)
      if (i % 10 === 9) await expect(client.flush()).resolves.toBe(true)
    }
    // 被预算拦下的那条没有进缓冲：账本要等下一个组装的信封来带，这里补一条错误
    client.captureMessage('carries the ledger', { tag: 'budget' })
    await expect(client.flush()).resolves.toBe(true)

    const envelopes = sentEnvelopes(fetchMock)
    expect(envelopes.flatMap((envelope) => envelope.events)).toHaveLength(
      LIMITS.maxBehaviorPerSession + 1
    )
    expect(allDropped(fetchMock)).toEqual([{ kind: 'behavior', reason: 'budget', count: 1 }])
  })

  it('两条通道共用一本账：行为通道的丢弃由随后发出的错误信封带出', async () => {
    const fetchMock = stubFetch()
    const client = new MonitorClient()
    client.init({ ...baseOptions, apiSampleRate: 0 })
    const request = { method: 'GET', url: '/api/orders', status: 200, durationMs: 5 }
    client.behavior.sendApi(request)
    client.behavior.sendApi(request)
    client.captureMessage('carries the behavior ledger', { tag: 'api-sample' })
    await expect(client.flush()).resolves.toBe(true)

    const [envelope] = sentEnvelopes(fetchMock)
    expect(envelope.context.dropped).toEqual([{ kind: 'api', reason: 'sample', count: 2 }])
  })

  it('服务端 4xx 拒收整批：rejected，由下一个信封带出', async () => {
    const fetchMock = stubFetch()
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 400 }))
    const client = new MonitorClient()
    client.init(baseOptions)
    await client.send(errorReport('will be rejected'))
    await expect(client.flush()).resolves.toBe(false)
    client.captureMessage('carries the ledger', { tag: 'rejected' })
    await expect(client.flush()).resolves.toBe(true)

    const [, second] = sentEnvelopes(fetchMock)
    expect(second.context.dropped).toEqual([{ kind: 'error', reason: 'rejected', count: 1 }])
  })

  it('性能信封被服务端拒收：perf × rejected（通道内的丢弃按事件类别记，不是一律记 error）', async () => {
    const fetchMock = stubFetch()
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 400 }))
    const client = new MonitorClient()
    client.init(baseOptions)
    await client.send(perf())
    await expect(client.flush()).resolves.toBe(false)
    client.captureMessage('carries the ledger', { tag: 'perf-rejected' })
    await expect(client.flush()).resolves.toBe(true)

    const [, second] = sentEnvelopes(fetchMock)
    expect(second.context.dropped).toEqual([{ kind: 'perf', reason: 'rejected', count: 1 }])
  })

  it('行为信封被服务端拒收：behavior × rejected（行为通道自己的发送器同样接到账本上）', async () => {
    const fetchMock = stubFetch()
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 400 }))
    const client = new MonitorClient()
    client.init(baseOptions)
    client.track('will be rejected')
    await expect(client.flush()).resolves.toBe(false)
    client.captureMessage('carries the ledger', { tag: 'behavior-rejected' })
    await expect(client.flush()).resolves.toBe(true)

    const [, second] = sentEnvelopes(fetchMock)
    expect(second.context.dropped).toEqual([{ kind: 'behavior', reason: 'rejected', count: 1 }])
  })

  it('账本条目数不超过协议上限：装不下的组合并入 other 桶，计数一条不少，信封过 schema', async () => {
    const fetchMock = stubFetch()
    const client = new MonitorClient()
    client.init(baseOptions)
    const kinds = LIMITS.maxDropEntries + 6
    for (let i = 0; i < kinds; i += 1) client.transport.recordDrop(`kind-${i}`, 'dedup')
    client.captureMessage('carries the ledger', { tag: 'cap' })
    await expect(client.flush()).resolves.toBe(true)

    const [envelope] = sentEnvelopes(fetchMock)
    expect(envelope.context.dropped).toHaveLength(LIMITS.maxDropEntries)
    expect(envelope.context.dropped.reduce((sum: number, d: any) => sum + d.count, 0)).toBe(kinds)
    expect(envelope.context.dropped.at(-1)).toEqual({
      kind: 'other',
      reason: 'other',
      count: kinds - (LIMITS.maxDropEntries - 1),
    })
    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(true)
  })
})

describe('BatchSender：通道内的丢弃按事件类别上账', () => {
  const senderOf = (
    overrides: Partial<ConstructorParameters<typeof BatchSender>[0]>
  ): { sender: BatchSender; onDrop: ReturnType<typeof vi.fn> } => {
    const onDrop = vi.fn()
    const sender = new BatchSender({
      buildEnvelope: (payloads) => ({ dsn: DSN, envelope: envelopeFixture(payloads.length) }),
      classify: (data) => data.kind,
      onDrop,
      ...overrides,
    })
    return { sender, onDrop }
  }

  it('发送缓冲超出单组上限丢最旧：queue_overflow', async () => {
    let release!: (response: Response) => void
    const fetchMock = stubFetch()
    fetchMock.mockImplementationOnce(
      () => new Promise<Response>((resolve) => void (release = resolve))
    )
    const { sender, onDrop } = senderOf({})
    for (let i = 0; i < 10; i += 1) sender.add(DSN, { kind: 'perf' })
    // 第一批请求挂起（在途），期间继续入队：组只增不减
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    for (let i = 0; i < 100; i += 1) sender.add(DSN, { kind: 'perf' })

    expect(onDrop.mock.calls).toEqual([['perf', 'queue_overflow', 1]])
    release(new Response(null, { status: 200 }))
    await sender.flushAll()
    sender.destroy()
  })

  it('信封组装失败整批丢弃：serialize（按类别分别计数）', async () => {
    const { sender, onDrop } = senderOf({
      buildEnvelope: () => {
        throw new Error('boom')
      },
    })
    sender.add(DSN, { kind: 'error' })
    sender.add(DSN, { kind: 'perf' })
    sender.add(DSN, { kind: 'perf' })

    expect(await sender.flushAll()).toBe(false)
    expect(onDrop.mock.calls).toEqual([
      ['error', 'serialize', 1],
      ['perf', 'serialize', 2],
    ])
    sender.destroy()
  })

  it('发送前钩子取消发送：filter', async () => {
    const { sender, onDrop } = senderOf({ beforeSend: () => false })
    sender.add(DSN, { kind: 'error' })

    expect(await sender.flushAll()).toBe(true)
    expect(onDrop.mock.calls).toEqual([['error', 'filter', 1]])
    sender.destroy()
  })

  it('离场拆批：账本只挂在第一个分片上，接收端不会重复累计', () => {
    const beacon = vi.fn(() => true)
    vi.stubGlobal('navigator', { sendBeacon: beacon })
    const dropped = [{ kind: 'perf', reason: 'sample', count: 7 }]
    const sender = new BatchSender({
      buildEnvelope: (payloads) => ({
        dsn: DSN,
        envelope: {
          ...envelopeFixture(payloads.map((payload) => payload.data)),
          context: { page: 'http://x/', dropped },
        },
      }),
    })
    // 每个事件约 7.5KB（UTF-8）：9 条超过 beacon 的 64KB 上限，必然拆批
    for (let i = 0; i < 9; i += 1) sender.add(DSN, { m: `m${i}`, pad: '日'.repeat(2500) })

    sender.markLeaving()

    const parts = beacon.mock.calls.map(([, body]) => JSON.parse(body as string))
    expect(parts.length).toBeGreaterThanOrEqual(2)
    expect(parts[0].context.dropped).toEqual(dropped)
    expect(parts.slice(1).filter((part) => 'dropped' in part.context)).toEqual([])
    sender.destroy()
    vi.unstubAllGlobals()
  })
})

describe('离线缓存里的丢弃（过期 / 超上限淘汰）', () => {
  const FOUR_DAYS = 4 * 24 * 60 * 60 * 1000
  const envelopeJson = (kinds: string[]): string =>
    JSON.stringify({ events: kinds.map((kind) => ({ kind })) })

  it('EnvelopeCache.drain：过期信封按里面的事件类别上报 offline_expired，并删除', async () => {
    vi.useFakeTimers()
    installFakeIdb()
    const cache = new EnvelopeCache()
    cache.onDrop = vi.fn()
    await cache.save(DSN, envelopeJson(['error', 'perf', 'perf']))

    vi.setSystemTime(Date.now() + FOUR_DAYS)
    expect(await cache.drain()).toEqual([])
    expect(cache.onDrop).toHaveBeenCalledWith('error', 'offline_expired', 1)
    expect(cache.onDrop).toHaveBeenCalledWith('perf', 'offline_expired', 2)
    expect(await cache.count()).toBe(0)
  })

  it('EnvelopeCache.save：缓存到上限时淘汰最旧的一封，上报 cache_overflow', async () => {
    installFakeIdb()
    const cache = new EnvelopeCache()
    cache.onDrop = vi.fn()
    for (let i = 0; i < 50; i += 1) await cache.save(DSN, envelopeJson([`k${i}`]))
    expect(cache.onDrop).not.toHaveBeenCalled()

    await cache.save(DSN, envelopeJson(['newest']))

    expect(cache.onDrop).toHaveBeenCalledWith('k0', 'cache_overflow', 1)
    expect(await cache.count()).toBe(50)
  })

  it('解析不出事件的缓存信封：按 other 记 1', async () => {
    vi.useFakeTimers()
    installFakeIdb()
    const cache = new EnvelopeCache()
    cache.onDrop = vi.fn()
    await cache.save(DSN, 'not json')

    vi.setSystemTime(Date.now() + FOUR_DAYS)
    expect(await cache.drain()).toEqual([])
    expect(cache.onDrop).toHaveBeenCalledWith('other', 'offline_expired', 1)
  })

  it('缓存是页面级共享的：先建立的 sender 认领它的丢弃；destroy 后释放，下一个 sender 的重放接手', async () => {
    vi.useFakeTimers()
    installFakeIdb()
    const cache = new EnvelopeCache()
    const build = (payloads: Array<{ dsn: string }>) => ({
      dsn: DSN,
      envelope: envelopeFixture(payloads.length),
    })
    const fetchMock = stubFetch()
    const firstDrops = vi.fn()
    const secondDrops = vi.fn()
    const first = new BatchSender({ buildEnvelope: build, cache, onDrop: firstDrops })
    const second = new BatchSender({ buildEnvelope: build, cache, onDrop: secondDrops })
    await cache.save(DSN, envelopeJson(['error']))

    // 由不是认领者的 sender 触发重放：丢弃仍然记在认领者（先建立的那个）的账上
    vi.setSystemTime(Date.now() + FOUR_DAYS)
    await second.replay()
    expect(firstDrops).toHaveBeenCalledWith('error', 'offline_expired', 1)
    expect(secondDrops).not.toHaveBeenCalled()

    first.destroy()
    await cache.save(DSN, envelopeJson(['perf', 'perf']))
    vi.setSystemTime(Date.now() + FOUR_DAYS)
    await second.replay()
    expect(firstDrops).toHaveBeenCalledTimes(1)
    expect(secondDrops).toHaveBeenCalledWith('perf', 'offline_expired', 2)
    // 过期的都删了，没有可重放的
    expect(fetchMock).not.toHaveBeenCalled()
    second.destroy()
  })
})
