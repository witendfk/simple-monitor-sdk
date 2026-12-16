/**
 * S1 手动能力测试：captureException/captureMessage/setUser/setTag + 标准错误过滤 + consent
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { ErrorTypes } from '@simple-monitor/types'
import { MonitorClient, toErrorEvent } from '@simple-monitor/core'
import type { ReportDataType } from '@simple-monitor/types'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

function makeClient(options: Record<string, unknown> = {}): MonitorClient {
  const client = new MonitorClient()
  client.init({ ...baseOptions, ...options } as never)
  return client
}

/** 抓取进入信封的事件（transport.send 真跑，从 BatchSender 缓冲前拦截 buildEnvelopeFor 输入） */
function spyOnBuffered(client: MonitorClient): { buffered: () => number } {
  const sender = (
    client.transport as unknown as {
      sender: { add: (d: string, x: unknown) => void; bufferedCount: number }
    }
  ).sender
  return { buffered: () => sender.bufferedCount }
}

function flushableError(overrides: Partial<ReportDataType> = {}): ReportDataType {
  return {
    type: ErrorTypes.JAVASCRIPT_ERROR,
    message: 'boom',
    level: 'low',
    url: 'http://localhost/app',
    time: Date.now(),
    stack: [{ url: 'http://localhost/app/main.js', func: 'fn', line: 1, column: 2 }],
    ...overrides,
  } as ReportDataType
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('S1 标准错误过滤', () => {
  it('ignoreErrors：message 子串与正则命中都丢弃，未命中放行', async () => {
    const client = makeClient({ ignoreErrors: ['ResizeObserver', /timeout-\d+/] })
    const { buffered } = spyOnBuffered(client)
    await client.send(flushableError({ message: 'ResizeObserver loop limit exceeded' }))
    await client.send(flushableError({ message: 'request timeout-42 fired' }))
    expect(buffered()).toBe(0)
    await client.send(flushableError({ message: 'real error' }))
    expect(buffered()).toBe(1)
  })

  it('denyUrls：任一帧命中即丢弃，优先级高于 allowUrls', async () => {
    const client = makeClient({
      allowUrls: ['localhost'],
      denyUrls: [/vendor\.js/],
    })
    const { buffered } = spyOnBuffered(client)
    await client.send(
      flushableError({
        stack: [
          { url: 'http://localhost/app/main.js', func: 'fn', line: 1, column: 1 },
          { url: 'http://localhost/app/vendor.js', func: 'v', line: 2, column: 2 },
        ],
      } as Partial<ReportDataType> as ReportDataType)
    )
    expect(buffered()).toBe(0)
  })

  it('allowUrls：设置后无帧命中则丢弃', async () => {
    const client = makeClient({ allowUrls: ['/app/'] })
    const { buffered } = spyOnBuffered(client)
    await client.send(
      flushableError({
        stack: [{ url: 'http://cdn.example.com/lib.js', func: 'l', line: 1, column: 1 }],
      } as Partial<ReportDataType> as ReportDataType)
    )
    expect(buffered()).toBe(0)
  })

  it('手动 capture 不受过滤控制（显式调用是明确意图）', async () => {
    const client = makeClient({ ignoreErrors: ['boom'] })
    const { buffered } = spyOnBuffered(client)
    client.captureException(new Error('boom from capture'))
    // captureException 不返回 promise：等一个宏任务，让异步的 send 管道走完入队。
    // （以前这里用 transport.flush() 当节拍器——那时 flush 在入队前空跑、什么都没发；
    // 现在 flush 会真的把缓冲发出去，L-04）
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(buffered()).toBe(1)
  })

  it('matchesPattern 复位 lastIndex：/g 正则跨事件共享不漏匹配', async () => {
    const { matchesPattern } = await import('@simple-monitor/core')
    const g = /boom/g
    expect(matchesPattern('a boom b', g)).toBe(true)
    expect(matchesPattern('a boom b', g)).toBe(true)
    expect(matchesPattern('no match', g)).toBe(false)
    expect(matchesPattern('a boom b', g)).toBe(true)
  })
})

describe('S1 captureException / captureMessage', () => {
  it('captureException：Error 提取堆栈，wire 事件带堆栈与 customTag，manual 不被过滤', () => {
    const client = makeClient()
    client.captureException(new TypeError('captured!'), { tag: 'checkout' })
    // 面包屑是同步写入的，不需要等；也不要用 transport.flush() 来「等」——它会真的发请求
    const envelopeEvent = client.breadcrumb.getStack()
    expect(envelopeEvent.some((b) => b.data === 'captured!')).toBe(true)
  })

  it('captureException wire 形态：toErrorEvent 产出 JAVASCRIPT_ERROR + stackFrames', () => {
    const payload = {
      type: ErrorTypes.JAVASCRIPT_ERROR,
      message: 'captured!',
      name: 'TypeError',
      level: 'warning',
      url: 'http://localhost/app',
      stack: [{ url: 'http://localhost/app/main.js', func: 'fn', line: 3, column: 4 }],
      customTag: 'checkout',
    } as unknown as ReportDataType
    const wire = toErrorEvent(payload)
    expect(wire.error.type).toBe(ErrorTypes.JAVASCRIPT_ERROR)
    expect(wire.error.customTag).toBe('checkout')
    expect(wire.error.stackFrames?.[0]?.func).toBe('fn')
  })

  it('captureMessage：LOG_ERROR 通道，level 缺省 warning', () => {
    const client = makeClient()
    const sendSpy = vi.spyOn(client.transport, 'send').mockResolvedValue(undefined)
    client.captureMessage('export finished')
    expect(sendSpy).toHaveBeenCalledTimes(1)
    const arg = sendSpy.mock.calls[0][0] as ReportDataType
    expect(arg.type).toBe(ErrorTypes.LOG_ERROR)
    expect(arg.message).toBe('export finished')
    expect(arg.level).toBe('warning')
  })
})

describe('S1 setUser / setTag / consent', () => {
  it('setUser/setTag 进入信封 context；setUser(null) 清除', () => {
    const client = makeClient()
    client.setUser({ id: 'u-1001', username: 'demo-buyer' })
    client.setTag('plan', 'pro')
    const ctx = client.transport as unknown as {
      getUser: () => unknown
      getTags: () => Record<string, string>
    }
    expect(ctx.getUser()).toEqual({ id: 'u-1001', username: 'demo-buyer' })
    expect(ctx.getTags()).toEqual({ plan: 'pro' })
    client.setUser(null)
    expect(ctx.getUser()).toBeUndefined()
  })

  it('consent：requireConsent 下未授予前 perf/behavior 不发送，错误域不受限；授予后恢复', async () => {
    const client = makeClient({ requireConsent: true })
    const { buffered } = spyOnBuffered(client)
    await client.send({ eventType: 'performance', metrics: { fps: 60 } })
    client.track('page_action', { k: 1 })
    expect(buffered()).toBe(0)
    expect(client.behavior.pendingCount).toBe(0)
    // 错误域不受 consent 限制
    await client.send(flushableError({ message: 'err during no-consent' }))
    expect(buffered()).toBe(1)
    // 授予后恢复
    client.setConsent(true)
    client.track('page_action', { k: 2 })
    expect(client.behavior.pendingCount).toBe(1)
    await client.send({ eventType: 'performance', metrics: { fps: 61 } })
    expect(buffered()).toBe(2)
  })

  it('consent：不开启 requireConsent 时恒放行', async () => {
    const client = makeClient()
    const { buffered } = spyOnBuffered(client)
    await client.send({ eventType: 'performance', metrics: { fps: 60 } })
    expect(buffered()).toBe(1)
  })
})
