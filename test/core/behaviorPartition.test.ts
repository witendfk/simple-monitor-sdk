// @vitest-environment jsdom
/**
 * 行为通道内按 behaviorType 分组（D-05 的兼容处理，docs/SPEC.md §3.5）。
 * `behavior` 是按 behaviorType 的判别联合：改动前的 schema 遇到不认识的值会把整个信封判为非法，
 * click 与 PV 同包时两者一起被拒。所以 BehaviorTracker 把 v1.1 四类之外的行为事件单独成组。
 * 分组能力在 BatchSender.add 的 partition 参数上：同一 dsn 下互不相干的缓冲组，
 * 各自定量、定时、离场 flush，目的地址都取组内载荷的 dsn。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MonitorClient } from '@simple-monitor/core'
import { BatchSender } from '../../packages/core/src/batchSender'
import {
  PROTOCOL_VERSION,
  TransportEnvelopeSchema,
  type TransportEnvelope,
} from '@simple-monitor/protocol'

const DSN = 'http://x/report'
type Call = [string, { body: string }]
type Sent = { g?: string; kind?: string; behavior?: { behaviorType: string } }

function stubFetch(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** 第 n 次 fetch 信封里的事件：分组测试看 g，行为通道测试看 behaviorType / api */
function sentEvents(fetchMock: ReturnType<typeof vi.fn>, n: number): string[] {
  const [, init] = fetchMock.mock.calls[n] as Call
  return (JSON.parse(init.body).events as Sent[]).map(
    (e) => e.g ?? e.behavior?.behaviorType ?? (e.kind === 'api' ? 'api' : '')
  )
}

function makeSender() {
  const fetchMock = stubFetch()
  const sender = new BatchSender({
    buildEnvelope: (payloads) => ({
      dsn: payloads[0].dsn,
      envelope: {
        protocolVersion: PROTOCOL_VERSION,
        sentAt: 1,
        auth: { apiKey: 'k', sdk: { name: 't', version: '0' } },
        session: { sessionId: 's', trackerId: 't' },
        context: { page: 'http://x/' },
        events: payloads.map((p) => p.data) as TransportEnvelope['events'],
      },
    }),
  })
  return { sender, fetchMock }
}

describe('BatchSender 分组（partition）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('同一 dsn 下 partition 不同的载荷分属两组：各自满 10 条才 flush，互不牵连', async () => {
    const { sender, fetchMock } = makeSender()
    for (let i = 0; i < 9; i++) sender.add(DSN, { g: 'base' })
    for (let i = 0; i < 10; i++) sender.add(DSN, { g: 'click' }, 'click')
    await vi.advanceTimersByTimeAsync(0)
    // click 组满 10 条已发出；base 组的 9 条还在缓冲
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sentEvents(fetchMock, 0)).toEqual(Array.from({ length: 10 }, () => 'click'))
    expect(sender.bufferedCount).toBe(9)

    await sender.flushAll()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(sentEvents(fetchMock, 1)).toEqual(Array.from({ length: 9 }, () => 'base'))
    // 目的地址取组内载荷的 dsn，不是带 partition 的组键
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([DSN, DSN])
  })

  it('不传 partition 的载荷仍是一组（既有调用方不受影响）', () => {
    const { sender } = makeSender()
    sender.add(DSN, { g: 'a' })
    sender.add(DSN, { g: 'b' })
    sender.add(DSN, { g: 'c' }, undefined)
    expect(sender.groups.size).toBe(1)
    expect(sender.bufferedCount).toBe(3)
  })

  it('离场：两组各发一个 beacon，投到同一个地址，各自只含本组事件', () => {
    const beacon = vi.fn(() => true)
    vi.stubGlobal('navigator', { sendBeacon: beacon })
    const { sender } = makeSender()
    sender.add(DSN, { g: 'base' })
    sender.add(DSN, { g: 'click' }, 'click')
    sender.markLeaving()
    expect(beacon.mock.calls.map(([url]) => url)).toEqual([DSN, DSN])
    expect(
      beacon.mock.calls.map(([, json]) => (JSON.parse(json).events as Sent[]).map((e) => e.g))
    ).toEqual([['base'], ['click']])
    expect(sender.bufferedCount).toBe(0)
  })

  it('带 partition 的组发送失败时，结果回调拿到的是真实 dsn（不是带后缀的组键）', async () => {
    const onSendResult = vi.fn()
    const sender = new BatchSender({
      buildEnvelope: (): never => {
        throw new Error('boom')
      },
      onSendResult,
    })
    sender.add(DSN, { g: 'click' }, 'click')
    expect(await sender.flushAll()).toBe(false)
    expect(onSendResult).toHaveBeenCalledWith(false, DSN, 1)
  })
})

describe('BehaviorTracker：v1.1 四类之外的行为事件单独成组', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('click 不与 PV / track / 曝光同包：发出的信封各自过协议校验、目的地址相同', async () => {
    const fetchMock = stubFetch()
    const client = new MonitorClient()
    // api 明细默认按会话采 0.1：这里要它在包里，采样率给满
    client.init({ dsn: DSN, apikey: 'k', apiSampleRate: 1 })
    client.behavior.sendBehavior({ behaviorType: 'page_view', url: '/' })
    client.behavior.sendBehavior({ behaviorType: 'expose', name: 'banner', dwellMs: 500 })
    client.behavior.sendBehavior({ behaviorType: 'click', selector: '#a', tagName: 'button' })
    client.behavior.sendBehavior({ behaviorType: 'track', name: 'x', from: 'api' })
    client.behavior.sendApi({ method: 'GET', url: '/api/x', status: 200, durationMs: 5 })
    client.behavior.sendBehavior({
      behaviorType: 'click',
      selector: '#b',
      tagName: 'a',
      href: '/b',
    })

    const groups = (client.behavior as unknown as { sender: { groups: Map<string, unknown[]> } })
      .sender.groups
    expect(groups.size).toBe(2)

    expect(await client.behavior.flush()).toBe(true)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([DSN, DSN])
    // api 明细与 v1.1 四类同组：既有的组包不因分组能力而改变
    expect(sentEvents(fetchMock, 0)).toEqual(['page_view', 'expose', 'track', 'api'])
    expect(sentEvents(fetchMock, 1)).toEqual(['click', 'click'])
    for (const [, init] of fetchMock.mock.calls as Call[]) {
      expect(TransportEnvelopeSchema.safeParse(JSON.parse(init.body)).success).toBe(true)
    }
  })
})
