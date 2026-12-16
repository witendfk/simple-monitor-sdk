// @vitest-environment jsdom
/**
 * C-25：手动日志的去重键不含 message。
 *
 * 修复前 LOG_ERROR 分支的键是 customTag + type + name——不带 tag 的 captureMessage('A')、('B')、('C')
 * 共用一份去重预算：整个会话只能发出前两条，第三条起不管内容是什么都被当成「重复」丢掉。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { MonitorClient, clearDedup } from '@simple-monitor/core'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

/** 发若干条手动消息，返回真正上了 wire 的消息（去重在 transport.send 里，所以从 fetch 桩数） */
async function messagesOnWire(messages: string[]): Promise<string[]> {
  clearDedup()
  const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })))
  vi.stubGlobal('fetch', fetchMock)
  const client = new MonitorClient()
  client.init(baseOptions)
  messages.forEach((message) => client.captureMessage(message))
  await expect(client.flush()).resolves.toBe(true)
  return fetchMock.mock.calls.flatMap(([, init]) =>
    (
      JSON.parse((init as RequestInit).body as string).events as Array<{
        error: { message: string }
      }>
    ).map((event) => event.error.message)
  )
}

describe('C-25：手动日志的去重键', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('不带 tag、文案不同的三条消息：三条都上报', async () => {
    expect(await messagesOnWire(['订单提交失败', '支付回调超时', '库存扣减异常'])).toEqual([
      '订单提交失败',
      '支付回调超时',
      '库存扣减异常',
    ])
  })

  it('同一条消息刷屏：防刷屏仍在，只报 2 次', async () => {
    const sent = await messagesOnWire(['支付回调超时', '支付回调超时', '支付回调超时'])
    expect(sent).toEqual(['支付回调超时', '支付回调超时'])
  })

  it('同一个日志点刷出来的动态消息（只差数字）：共用预算，只报 2 次', async () => {
    const sent = await messagesOnWire([
      '订单 1001 创建成功',
      '订单 1002 创建成功',
      '订单 1003 创建成功',
    ])
    expect(sent).toEqual(['订单 1001 创建成功', '订单 1002 创建成功'])
  })
})
