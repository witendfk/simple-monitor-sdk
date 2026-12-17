// @vitest-environment jsdom
/**
 * D-08：默认噪声忽略表（docs/SPEC.md §2.3）。不配置 `ignoreErrors` 也生效：
 * `ResizeObserver loop …` 两类消息、顶层帧来自浏览器扩展的错误不上报。只作用于自动采集；
 * 被它拦下的计入丢弃账本（`error × filter`），所以「少了」是看得见的。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { TransportEnvelopeSchema } from '@simple-monitor/protocol'
import { Severity } from '@simple-monitor/types'
import { extractErrorStack } from '@simple-monitor/utils'
import { MonitorClient, clearDedup, isDefaultIgnored } from '@simple-monitor/core'
import { sentEnvelopes, stubFetch } from './helpers/wire'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

afterEach(() => {
  // 手动上报的去重键是会话级的：每个 tag 在这个文件里只用一次
  clearDedup()
  vi.unstubAllGlobals()
})

/** 自动采集形态的错误（未经 manual 标记，过滤对它生效） */
const autoError = (message: string, frames?: Array<{ url: string }>) => ({
  type: 'JAVASCRIPT_ERROR',
  url: 'http://localhost/page',
  level: 'Normal',
  message,
  stack: frames?.map((f) => ({ url: f.url, func: 'f', line: 1, column: 1 })),
})

/**
 * 发若干条自动采集的错误，再用一条手动消息把账本带出来。
 * 返回：自动错误上了几条 wire、账本里的 error × filter 计数
 */
async function autoReported(options: Record<string, unknown>, ...errors: unknown[]) {
  const fetchMock = stubFetch()
  const client = new MonitorClient()
  client.init(options as never)
  for (const error of errors) await client.transport.send(error as never)
  client.captureMessage('carries the ledger', { tag: 'd08' })
  await expect(client.flush()).resolves.toBe(true)
  const envelopes = sentEnvelopes(fetchMock)
  // 过滤没有破坏信封的形状
  for (const envelope of envelopes) {
    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(true)
  }
  const auto = envelopes.flatMap((e) => e.events).filter((e) => e.error?.customTag !== 'd08')
  const filterDrops = envelopes
    .flatMap((e) => e.context.dropped ?? [])
    .filter((d) => d.kind === 'error' && d.reason === 'filter')
    .reduce((sum: number, d) => sum + d.count, 0)
  return { auto, filterDrops }
}

describe('D-08：默认噪声忽略表', () => {
  it('验收：不配 ignoreErrors 时，ResizeObserver 两类消息不上报，计入丢弃账本', async () => {
    const { auto, filterDrops } = await autoReported(
      baseOptions,
      autoError('ResizeObserver loop limit exceeded'),
      autoError('ResizeObserver loop completed with undelivered notifications.'),
      autoError('real failure')
    )

    expect(auto.map((e) => e.error.message)).toEqual(['real failure'])
    expect(filterDrops).toBe(2)
  })

  it('验收：顶层帧来自 chrome-extension:// 的错误不上报；其他扩展协议同样', async () => {
    const { auto, filterDrops } = await autoReported(
      baseOptions,
      autoError('extension blew up', [{ url: 'chrome-extension://abcdef/injected.js' }]),
      autoError('safari extension', [{ url: 'safari-web-extension://abcd/injected.js' }]),
      autoError('firefox extension', [{ url: 'moz-extension://ab12/injected.js' }]),
      autoError('page code', [{ url: 'https://app.example.com/app.js' }])
    )

    expect(auto.map((e) => e.error.message)).toEqual(['page code'])
    expect(filterDrops).toBe(3)
  })

  it('扩展只出现在更深的帧里（扩展调用了页面代码）：照常上报', async () => {
    const { auto } = await autoReported(
      baseOptions,
      autoError('thrown in page code', [
        { url: 'https://app.example.com/app.js' },
        { url: 'chrome-extension://abcdef/injected.js' },
      ])
    )

    expect(auto.map((e) => e.error.message)).toEqual(['thrown in page code'])
  })

  it('用户配置的 ignoreErrors 与默认表合并生效，不是替换', async () => {
    const { auto, filterDrops } = await autoReported(
      { ...baseOptions, ignoreErrors: [/known flaky/] },
      autoError('known flaky thing'),
      autoError('ResizeObserver loop limit exceeded'),
      autoError('real failure')
    )

    expect(auto.map((e) => e.error.message)).toEqual(['real failure'])
    expect(filterDrops).toBe(2)
  })

  it('手动上报不受默认表影响：业务自己决定要报的，照报', async () => {
    const fetchMock = stubFetch()
    const client = new MonitorClient()
    client.init(baseOptions)
    client.captureException(new Error('ResizeObserver loop limit exceeded'), { tag: 'manual' })
    await expect(client.flush()).resolves.toBe(true)

    expect(sentEnvelopes(fetchMock)[0].events[0].error.message).toBe(
      'ResizeObserver loop limit exceeded'
    )
  })

  it('disableDefaultIgnores: true 时默认表不生效，用户的 ignoreErrors 仍然生效', async () => {
    const { auto } = await autoReported(
      { ...baseOptions, disableDefaultIgnores: true, ignoreErrors: [/known flaky/] },
      autoError('ResizeObserver loop limit exceeded'),
      autoError('extension blew up', [{ url: 'chrome-extension://abcdef/injected.js' }]),
      autoError('known flaky thing')
    )

    expect(auto.map((e) => e.error.message)).toEqual([
      'ResizeObserver loop limit exceeded',
      'extension blew up',
    ])
  })

  it('Script error. 不在默认表里：它是真实的跨域脚本错误', async () => {
    const { auto } = await autoReported(baseOptions, autoError('Script error.'))

    expect(auto.map((e) => e.error.message)).toEqual(['Script error.'])
  })

  it('从堆栈文本解析出来的顶层帧同样算数：扩展里的匿名回调（无函数名、不带括号的帧，C-29）', async () => {
    const data = extractErrorStack(
      {
        name: 'Error',
        message: 'extension callback blew up',
        stack: [
          'Error: extension callback blew up',
          '    at chrome-extension://abcdef/injected.js:30:9',
          '    at trigger (https://app.example.com/app.js:10:5)',
        ].join('\n'),
      },
      Severity.Normal
    )
    expect(data!.stack![0].url).toBe('chrome-extension://abcdef/injected.js')

    const { auto, filterDrops } = await autoReported(baseOptions, data)

    expect(auto).toHaveLength(0)
    expect(filterDrops).toBe(1)
  })
})

describe('isDefaultIgnored（表驱动）', () => {
  it.each([
    ['ResizeObserver loop limit exceeded', undefined, true],
    ['ResizeObserver loop completed with undelivered notifications.', undefined, true],
    ['ResizeObserver loop completed with undelivered notifications', undefined, true],
    ['Uncaught ResizeObserver loop limit exceeded', undefined, true],
    ['resizeobserver loop limit exceeded', undefined, true],
    ['ResizeObserver loop detected something else', undefined, false],
    ['Cannot read properties of undefined', undefined, false],
    ['anything', 'chrome-extension://abcdef/x.js', true],
    ['anything', 'moz-extension://ab12/x.js', true],
    ['anything', 'safari-web-extension://abcd/x.js', true],
    ['anything', 'webkit-masked-url://hidden', true],
    ['anything', 'https://app.example.com/chrome-extension://fake', false],
    ['anything', 'https://app.example.com/app.js', false],
    ['anything', '', false],
  ] as const)('%s / %s → %s', (message, topFrameUrl, expected) => {
    expect(isDefaultIgnored(message, topFrameUrl as string | undefined)).toBe(expected)
  })
})
