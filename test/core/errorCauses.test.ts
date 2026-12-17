// @vitest-environment jsdom
/**
 * D-01：错误链上 wire（`error.causes`，docs/SPEC.md §3.2）。一条事件承载整条链；
 * 出口脱敏与截断同样作用于每一层。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { LIMITS, TransportEnvelopeSchema } from '@simple-monitor/protocol'
import { MonitorClient, clearDedup } from '@simple-monitor/core'
import { sentEnvelopes, stubFetch } from './helpers/wire'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

afterEach(() => {
  // 手动上报的去重键是会话级的：每个 tag 在这个文件里只用一次
  clearDedup()
  vi.unstubAllGlobals()
})

/** 造一条链：第一个参数是最外层，依次包住后面每一个（全是 Error） */
const chain = (...messages: string[]): Error => {
  let error = new Error(messages[messages.length - 1])
  for (const message of messages.slice(0, -1).reverse()) {
    error = new Error(message, { cause: error })
  }
  return error
}

/** 从原始堆栈文本里取顶层帧的 url:line:column（不依赖被测的解析器，用来对照） */
function rawTopLocation(stack: string): { url: string; line: number; column: number } {
  const match = stack.split('\n')[1].match(/(\S+?):(\d+):(\d+)\)?\s*$/)
  if (!match) throw new Error(`解析不了原始顶层帧：${stack}`)
  return { url: match[1], line: Number(match[2]), column: Number(match[3]) }
}

/** 线上形态的 error 载荷（只列用例用到的字段） */
interface WireError {
  message: string
  causes?: Array<{
    message: string
    name?: string
    stackFrames?: Array<Record<string, unknown>>
  }>
}

/** 发出一条事件，返回线上形态的 error 载荷；顺带确认信封过 schema */
async function report(emit: (client: MonitorClient) => void): Promise<WireError> {
  const fetchMock = stubFetch()
  const client = new MonitorClient()
  client.init(baseOptions)
  emit(client)
  await expect(client.flush()).resolves.toBe(true)
  const [envelope] = sentEnvelopes(fetchMock)
  expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(true)
  return envelope.events[0].error
}

describe('D-01：错误链上 wire', () => {
  it('验收：new Error("b", { cause: new Error("a") }) 上报两条关联错误——外层在 error，内层在 error.causes', async () => {
    const inner = new Error('a')
    const error = await report((client) =>
      client.captureException(new Error('b', { cause: inner }), { tag: 'd01' })
    )

    expect(error.message).toBe('b')
    expect(error.causes).toHaveLength(1)
    expect(error.causes[0]).toMatchObject({ message: 'a', name: 'Error' })
    // 内层错误带自己的堆栈：顶层帧的位置与它原始堆栈文本里的第一帧一致。
    // 在箭头函数里创建的错误，这一帧是「无函数名、不带括号」的形态（C-29：以前被解析器整帧丢掉）
    expect(error.causes[0].stackFrames[0]).toMatchObject(rawTopLocation(inner.stack!))
  })

  it('超出上限的层不带：7 层的链只带 5 层，由外到内', async () => {
    const error = await report((client) =>
      client.captureException(chain('e7', 'e6', 'e5', 'e4', 'e3', 'e2', 'e1'), { tag: 'depth' })
    )

    expect(error.message).toBe('e7')
    expect(error.causes.map((c: { message: string }) => c.message)).toEqual([
      'e6',
      'e5',
      'e4',
      'e3',
      'e2',
    ])
    expect(LIMITS.maxErrorCauses).toBe(5)
  })

  it('出口脱敏与截断同样作用于每一层', async () => {
    const error = await report((client) =>
      client.captureException(
        new Error('outer', {
          cause: new TypeError(`phone 13812345678 ${'x'.repeat(LIMITS.message + 50)}`),
        }),
        { tag: 'privacy' }
      )
    )

    expect(error.causes[0].message).not.toContain('13812345678')
    expect(error.causes[0].message).toContain('[phone]')
    expect(error.causes[0].message.length).toBeLessThanOrEqual(LIMITS.message)
    expect(error.causes[0].name).toBe('TypeError')
  })

  it('cause 不是 Error 时这一项只有 message', async () => {
    const error = await report((client) =>
      client.captureException(new Error('outer', { cause: 'plain string' }), { tag: 'non-error' })
    )

    expect(error.causes).toEqual([{ message: 'plain string' }])
  })

  it('没有 cause 时不带这个字段', async () => {
    const error = await report((client) =>
      client.captureException(new Error('plain'), { tag: 'none' })
    )

    expect('causes' in error).toBe(false)
  })

  it('手动日志带 ex 时，ex 的 cause 链同样上报', async () => {
    const error = await report((client) =>
      client.log({ message: 'checkout failed', tag: 'log-cause', ex: chain('outer', 'inner') })
    )

    expect(error.causes.map((c: { message: string }) => c.message)).toEqual(['inner'])
  })
})
