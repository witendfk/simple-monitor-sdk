// @vitest-environment jsdom
/**
 * H-06：错误事件带 mechanism（怎么被捕获的）与 handled（业务有没有处理它），docs/SPEC.md §3.2。
 * 手动上报 = 业务自己决定要报的：manual / handled: true；captureException 的 hint 可以如实声明
 * 「接住了但没真正处理」。全局处理器与框架错误处理器的取值见 browser / vue / react 各自的用例。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { ErrorTypes } from '@simple-monitor/types'
import { TransportEnvelopeSchema } from '@simple-monitor/protocol'
import { MonitorClient, clearDedup } from '@simple-monitor/core'
import { sentEnvelopes, stubFetch } from './helpers/wire'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

afterEach(() => {
  // 手动上报的去重键是会话级的：每个 tag 在这个文件里只用一次
  clearDedup()
  vi.unstubAllGlobals()
})

/** 发出一条事件，返回线上形态的 error 载荷；顺带确认信封过 schema */
async function report(emit: (client: MonitorClient) => void): Promise<Record<string, unknown>> {
  const fetchMock = stubFetch()
  const client = new MonitorClient()
  client.init(baseOptions)
  emit(client)
  await expect(client.flush()).resolves.toBe(true)
  const [envelope, extra] = sentEnvelopes(fetchMock)
  expect(extra).toBeUndefined()
  expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(true)
  return envelope.events[0].error
}

describe('H-06：手动上报的 mechanism / handled', () => {
  it('验收：captureException 上报 mechanism: "manual"、handled: true', async () => {
    const error = await report((client) =>
      client.captureException(new Error('caught in the checkout flow'), { tag: 'manual' })
    )

    expect(error.type).toBe(ErrorTypes.JAVASCRIPT_ERROR)
    expect(error.mechanism).toBe('manual')
    expect(error.handled).toBe(true)
  })

  it('非 Error 值同样带 manual / true', async () => {
    const error = await report((client) =>
      client.captureException('plain string', { tag: 'manual-2' })
    )

    expect(error.mechanism).toBe('manual')
    expect(error.handled).toBe(true)
  })

  it('hint.handled: false —— 业务接住但没有真正处理时，可以如实声明', async () => {
    const error = await report((client) =>
      client.captureException(new Error('swallowed'), { tag: 'unhandled', handled: false })
    )

    expect(error.mechanism).toBe('manual')
    expect(error.handled).toBe(false)
  })

  it('captureMessage 与 log 同属手动上报：manual / true', async () => {
    const message = await report((client) =>
      client.captureMessage('a message, not an exception', { tag: 'message' })
    )
    expect(message.type).toBe(ErrorTypes.LOG_ERROR)
    expect(message.mechanism).toBe('manual')
    expect(message.handled).toBe(true)

    const log = await report((client) => client.log({ message: 'a log line', tag: 'log' }))
    expect(log.type).toBe(ErrorTypes.LOG_ERROR)
    expect(log.mechanism).toBe('manual')
    expect(log.handled).toBe(true)
  })
})
