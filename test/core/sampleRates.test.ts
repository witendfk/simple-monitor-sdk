// @vitest-environment jsdom
/**
 * H-03：生效的三个采样率随每个信封上报（context.sampleRates，docs/SPEC.md §3.1）——
 * 接收端只有知道采样率，才能把「收到的量」换算回「发生的量」。
 * C-26：采样率传 NaN ——bindOptions 的收敛式 `Math.min(1, Math.max(0, NaN))` 结果还是 NaN，
 * 此后 perf 逐事件判定 `Math.random() < NaN` 恒假，性能上报静默停发，连日志都没有；
 * trackSampleRate / apiSampleRate 的 `|| 0` 则把 NaN 当成 0。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { TransportEnvelopeSchema } from '@simple-monitor/protocol'
import { MonitorClient, clearDedup } from '@simple-monitor/core'
import { logger } from '@simple-monitor/utils'
import { sentEnvelopes, stubFetch } from './helpers/wire'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }
const perf = () => ({ eventType: 'performance', metrics: { fps: 60 } })
const defaults = { sampleRate: 1, apiSampleRate: 0.1, trackSampleRate: 1 }

afterEach(() => {
  clearDedup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** 错误信封与行为信封各出一次，把两份 context.sampleRates 交出来 */
async function sampleRatesOf(options: Record<string, unknown>): Promise<unknown[]> {
  const fetchMock = stubFetch()
  const client = new MonitorClient()
  client.init(options as never)
  client.captureMessage('for the error envelope', { tag: 'h03' })
  client.track('for the behavior envelope')
  await expect(client.flush()).resolves.toBe(true)
  const envelopes = sentEnvelopes(fetchMock)
  for (const envelope of envelopes) {
    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(true)
  }
  return envelopes.map((envelope) => envelope.context.sampleRates)
}

describe('H-03：采样率随数据上报', () => {
  it('验收：init 的三个采样率原样出现在两类信封的 context.sampleRates', async () => {
    const rates = await sampleRatesOf({
      ...baseOptions,
      sampleRate: 0.5,
      apiSampleRate: 0.1,
      trackSampleRate: 1,
    })
    expect(rates).toEqual([
      { sampleRate: 0.5, apiSampleRate: 0.1, trackSampleRate: 1 },
      { sampleRate: 0.5, apiSampleRate: 0.1, trackSampleRate: 1 },
    ])
  })

  it('未配置时是默认值 1 / 0.1 / 1', async () => {
    const rates = await sampleRatesOf(baseOptions)
    expect(rates).toEqual([defaults, defaults])
  })

  it('越界值按 bindOptions 收敛后的值上报（1.5 → 1）', async () => {
    const rates = await sampleRatesOf({ ...baseOptions, sampleRate: 1.5 })
    expect(rates).toEqual([
      { ...defaults, sampleRate: 1 },
      { ...defaults, sampleRate: 1 },
    ])
  })

  it('出口兜底：options 在 init 之后被直接改成 NaN（绕过 bindOptions）——这一项不写，不出现 null，信封照过 schema', async () => {
    const fetchMock = stubFetch()
    const client = new MonitorClient()
    client.init(baseOptions)
    client.options.sampleRate = NaN
    client.captureMessage('for the error envelope', { tag: 'exit-guard' })
    await expect(client.flush()).resolves.toBe(true)

    const [envelope] = sentEnvelopes(fetchMock)
    expect(JSON.stringify(envelope)).not.toContain('null')
    expect(envelope.context.sampleRates).toEqual({ apiSampleRate: 0.1, trackSampleRate: 1 })
    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(true)
  })
})

describe('C-26：采样率传 NaN', () => {
  it('sampleRate：性能上报不再静默停发——回落默认值全量上报，并留一条错误日志', async () => {
    const errorLog = vi.spyOn(logger, 'error').mockImplementation(() => undefined)
    const fetchMock = stubFetch()
    const client = new MonitorClient()
    client.init({ ...baseOptions, sampleRate: NaN })
    await client.send(perf())
    await expect(client.flush()).resolves.toBe(true)

    const [envelope, extra] = sentEnvelopes(fetchMock)
    expect(extra).toBeUndefined()
    expect(envelope.events.map((event) => event.kind)).toEqual(['perf'])
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('sampleRate'))
    // NaN 上了 wire 就是 null：字段里只能是有限数
    expect(JSON.stringify(envelope)).not.toContain('null')
    expect(envelope.context.sampleRates).toEqual(defaults)
  })

  it('trackSampleRate：回落默认值，不再被当成 0（此前行为埋点整段不采）', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined)
    const fetchMock = stubFetch()
    const client = new MonitorClient()
    client.init({ ...baseOptions, trackSampleRate: NaN })
    client.track('still tracked')
    await expect(client.flush()).resolves.toBe(true)

    expect(sentEnvelopes(fetchMock)[0].events.map((event) => event.kind)).toEqual(['behavior'])
    expect(client.options.trackSampleRate).toBe(1)
    // apiSampleRate 默认 0.1，本次会话采不采由哈希决定：只断言生效值，不拿线上的事件赌
    expect(sentEnvelopes(fetchMock)[0].context.sampleRates).toEqual(defaults)
  })

  it('apiSampleRate：同样回落默认值', () => {
    const errorLog = vi.spyOn(logger, 'error').mockImplementation(() => undefined)
    const client = new MonitorClient()
    client.init({ ...baseOptions, apiSampleRate: NaN })

    expect(client.options.apiSampleRate).toBe(0.1)
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('apiSampleRate'))
  })

  it('0 仍然有效：传 0 就是全不采，不是非法值', () => {
    const client = new MonitorClient()
    client.init({ ...baseOptions, sampleRate: 0, trackSampleRate: 0, apiSampleRate: 0 })

    expect(client.options.sampleRate).toBe(0)
    expect(client.options.trackSampleRate).toBe(0)
    expect(client.options.apiSampleRate).toBe(0)
  })
})
