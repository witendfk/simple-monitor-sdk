// @vitest-environment jsdom
/**
 * E-02 自定义请求头与请求选项（docs/SPEC.md §2.1「请求选项」）
 *
 * transportOptions.headers：静态对象，或每次发送前求值的函数；withCredentials：请求带凭证。
 * 两条通道与离线重放都带；Content-Type 归 SDK；beacon 带不了请求头——配了之后离场改走 keepalive 请求。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MonitorClient, clearDedup } from '@simple-monitor/core'
import { logger } from '@simple-monitor/utils'
import type { RuntimeAdapter } from '@simple-monitor/types'

const clients: MonitorClient[] = []
const fetchSpy = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))

type FetchInit = {
  method: string
  headers: Record<string, string>
  keepalive: boolean
  credentials?: string
}

function makeClient(extra: Record<string, unknown> = {}): MonitorClient {
  const client = new MonitorClient()
  clients.push(client)
  client.init({ dsn: 'http://x/report', trackDsn: 'http://x/track', apikey: 'k', ...extra })
  return client
}

/** 第 n 次 fetch 的请求选项 */
const initOf = (n = 0): FetchInit => fetchSpy.mock.calls[n][1] as FetchInit
const headersOf = (n = 0): Record<string, string> => initOf(n).headers

/** 等 send 管道把事件放进缓冲（captureMessage 是异步管道）：派发离场事件前必须先等这一步 */
const buffered = (client: MonitorClient): Promise<void> =>
  vi.waitFor(() => expect(client.transport.bufferedCount).toBe(1))

/** 往 navigator 上放一个 sendBeacon 桩（jsdom 没有）；afterEach 里删掉 */
function stubNavigatorBeacon(): ReturnType<typeof vi.fn> {
  const beacon = vi.fn(() => true)
  Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true })
  return beacon
}

beforeEach(() => {
  // 去重状态是会话级的模块状态（手动日志的键把数字段归一成 {n}），用例之间要清掉
  clearDedup()
  fetchSpy.mockClear()
  vi.stubGlobal('fetch', fetchSpy)
})

afterEach(() => {
  clients.splice(0).forEach((client) => client.destroy())
  delete (navigator as { sendBeacon?: unknown }).sendBeacon
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('E-02 自定义请求头', () => {
  it('静态请求头：配置 headers 后请求带上它', async () => {
    const client = makeClient({ transportOptions: { headers: { 'x-tenant': 'a' } } })
    client.captureMessage('h-static')
    expect(await client.flush(0)).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(headersOf()).toEqual({ 'Content-Type': 'application/json', 'x-tenant': 'a' })
  })

  it('函数形态：每次发送前求值，取到的是发送当时的状态', async () => {
    let token = 't1'
    const headers = vi.fn(() => ({ 'x-token': token }))
    const client = makeClient({ transportOptions: { headers } })
    client.captureMessage('h-fn-1')
    expect(await client.flush(0)).toBe(true)
    token = 't2'
    client.captureMessage('h-fn-2')
    expect(await client.flush(0)).toBe(true)
    expect(headers).toHaveBeenCalledTimes(2)
    expect(headersOf(0)['x-token']).toBe('t1')
    expect(headersOf(1)['x-token']).toBe('t2')
  })

  it('重试时重新求值：第二次尝试带的是新令牌', async () => {
    vi.useFakeTimers()
    try {
      let token = 't1'
      fetchSpy.mockResolvedValueOnce(new Response(null, { status: 500 }))
      const client = makeClient({ transportOptions: { headers: () => ({ 'x-token': token }) } })
      client.captureMessage('h-retry')
      const done = client.flush(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      token = 't2'
      await vi.advanceTimersByTimeAsync(1000)
      expect(fetchSpy).toHaveBeenCalledTimes(2)
      expect(await done).toBe(true)
      expect(headersOf(0)['x-token']).toBe('t1')
      expect(headersOf(1)['x-token']).toBe('t2')
    } finally {
      vi.useRealTimers()
    }
  })

  it('行为通道同样带', async () => {
    const client = makeClient({ transportOptions: { headers: { 'x-tenant': 'a' } } })
    client.track('h-track')
    expect(await client.flush(0)).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0][0]).toBe('http://x/track')
    expect(headersOf()).toEqual({ 'Content-Type': 'application/json', 'x-tenant': 'a' })
  })

  it('离线重放的信封也带（经注入的适配发出时同样交给适配）', async () => {
    const request = vi
      .fn<RuntimeAdapter['request']>()
      .mockResolvedValue({ ok: true, status: 204, getHeader: () => null })
    const storage = {
      save: vi.fn(async () => {}),
      drain: vi.fn(async () => [
        { id: 3, dsn: 'http://x/report', sentAt: Date.now(), json: '{"protocolVersion":1}' },
      ]),
      deleteById: vi.fn(async () => {}),
    }
    makeClient({
      runtime: { request, storage },
      transportOptions: { headers: { 'x-tenant': 'a' } },
    })
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    expect(request.mock.calls[0][1].headers).toEqual({
      'Content-Type': 'application/json',
      'x-tenant': 'a',
    })
  })

  it('Content-Type 归 SDK：配置了也不生效，并告警', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const client = makeClient({
      transportOptions: { headers: { 'content-type': 'text/plain', 'x-a': '1' } },
    })
    client.captureMessage('h-content-type')
    expect(await client.flush(0)).toBe(true)
    expect(headersOf()).toEqual({ 'Content-Type': 'application/json', 'x-a': '1' })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Content-Type'))
  })

  it('不合法的条目丢弃：头名不合法、值含换行、值不是字符串 / 数字 / 布尔', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const client = makeClient({
      transportOptions: {
        headers: {
          'bad name': 'x',
          ok: 'y',
          nl: 'a\r\nInjected: 1',
          n: 1,
          b: true,
          o: {},
          u: undefined,
        } as Record<string, string>,
      },
    })
    client.captureMessage('h-invalid')
    expect(await client.flush(0)).toBe(true)
    expect(headersOf()).toEqual({
      'Content-Type': 'application/json',
      ok: 'y',
      n: '1',
      b: 'true',
    })
  })

  it('函数抛错：这一次照常发出，只带 SDK 请求头；只告警一次', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const client = makeClient({
      transportOptions: {
        headers: () => {
          throw new Error('token service down')
        },
      },
    })
    client.captureMessage('h-throw-1')
    expect(await client.flush(0)).toBe(true)
    client.captureMessage('h-throw-2')
    expect(await client.flush(0)).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(headersOf(0)).toEqual({ 'Content-Type': 'application/json' })
    expect(headersOf(1)).toEqual({ 'Content-Type': 'application/json' })
    const aboutHeaders = warn.mock.calls.filter((call) => String(call[0]).includes('headers'))
    expect(aboutHeaders).toHaveLength(1)
  })

  it('函数返回的不是对象：按没有自定义请求头处理', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const client = makeClient({
      transportOptions: { headers: (() => 'x') as unknown as () => Record<string, string> },
    })
    client.captureMessage('h-non-object')
    expect(await client.flush(0)).toBe(true)
    expect(headersOf()).toEqual({ 'Content-Type': 'application/json' })
  })

  it('函数返回的请求头同样清洗：Content-Type 不可覆盖，不合法的条目丢弃', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const client = makeClient({
      transportOptions: {
        headers: () =>
          ({ 'content-type': 'text/plain', 'bad name': 'x', ok: 'y' }) as Record<string, string>,
      },
    })
    client.captureMessage('h-fn-sanitize')
    expect(await client.flush(0)).toBe(true)
    expect(headersOf()).toEqual({ 'Content-Type': 'application/json', ok: 'y' })
  })

  it('绑定时校验：transportOptions 不是对象、headers 既不是对象也不是函数——都忽略并各告警一次', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const send = (message: string, transportOptions: unknown): Promise<boolean> => {
      const client = makeClient({ transportOptions })
      client.captureMessage(message)
      return client.flush(0)
    }
    expect(await send('h-bind-str', 'x')).toBe(true)
    expect(await send('h-bind-number', { headers: 42 })).toBe(true)
    // 数组不是请求头对象
    expect(await send('h-bind-array', { headers: [] })).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(3)
    for (let i = 0; i < 3; i += 1) {
      expect(headersOf(i)).toEqual({ 'Content-Type': 'application/json' })
    }
    expect(warn).toHaveBeenCalledTimes(3)
    expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
      expect.stringContaining('transportOptions'),
      expect.stringContaining('headers'),
      expect.stringContaining('headers'),
    ])
  })
})

describe('E-02 withCredentials', () => {
  it('withCredentials: true：请求带凭证', async () => {
    const client = makeClient({ transportOptions: { withCredentials: true } })
    client.captureMessage('cred-1')
    expect(await client.flush(0)).toBe(true)
    expect(initOf().credentials).toBe('include')
  })

  it('默认不带凭证，选项里也不出现 credentials', async () => {
    const client = makeClient()
    client.captureMessage('cred-0')
    expect(await client.flush(0)).toBe(true)
    expect('credentials' in initOf()).toBe(false)
  })

  it('只认 true：字符串 / 数字都不算', async () => {
    const client = makeClient({ transportOptions: { withCredentials: 'true' } })
    client.captureMessage('cred-str')
    expect(await client.flush(0)).toBe(true)
    expect('credentials' in initOf()).toBe(false)
  })

  it('适配注入时随请求交给适配（RuntimeRequest.withCredentials）', async () => {
    const request = vi
      .fn<RuntimeAdapter['request']>()
      .mockResolvedValue({ ok: true, status: 204, getHeader: () => null })
    const client = makeClient({ runtime: { request }, transportOptions: { withCredentials: true } })
    client.captureMessage('cred-adapter')
    expect(await client.flush(0)).toBe(true)
    expect(request.mock.calls[0][1].withCredentials).toBe(true)
  })
})

describe('E-02 beacon 带不了请求头：配了请求头，离场改走带请求头的 keepalive 请求', () => {
  it('静态请求头：离场发送不发 beacon，改发带请求头的 fetch keepalive', async () => {
    const beacon = stubNavigatorBeacon()
    const client = makeClient({ transportOptions: { headers: { 'x-tenant': 'a' } } })
    client.captureMessage('h-leaving')
    await buffered(client)
    window.dispatchEvent(new Event('pagehide'))
    expect(beacon).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    expect(initOf().keepalive).toBe(true)
    expect(headersOf()).toEqual({ 'Content-Type': 'application/json', 'x-tenant': 'a' })
    const body = JSON.parse(fetchSpy.mock.calls[0][1].body as string) as { events: unknown[] }
    expect(body.events).toHaveLength(1)
  })

  it('请求头是函数、哪怕求值结果是空对象，也不走 beacon', async () => {
    const beacon = stubNavigatorBeacon()
    const client = makeClient({ transportOptions: { headers: () => ({}) } })
    client.captureMessage('h-leaving-empty')
    await buffered(client)
    window.dispatchEvent(new Event('pagehide'))
    expect(beacon).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    expect(headersOf()).toEqual({ 'Content-Type': 'application/json' })
  })

  it('离场请求失败：只发一次不重试，这一段落离线存储', async () => {
    const beacon = stubNavigatorBeacon()
    const storage = {
      save: vi.fn(async () => {}),
      drain: vi.fn(async () => []),
      deleteById: vi.fn(async () => {}),
    }
    const request = vi.fn<RuntimeAdapter['request']>().mockRejectedValue(new TypeError('offline'))
    const client = makeClient({
      runtime: { request, storage, sendBeacon: beacon },
      transportOptions: { headers: { 'x-tenant': 'a' } },
    })
    client.captureMessage('h-leaving-fail')
    await buffered(client)
    expect(() => window.dispatchEvent(new Event('pagehide'))).not.toThrow()
    expect(beacon).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(storage.save).toHaveBeenCalledTimes(1))
    expect(request).toHaveBeenCalledTimes(1)
    const [url, json] = storage.save.mock.calls[0]
    expect(url).toBe('http://x/report')
    expect((JSON.parse(json) as { events: unknown[] }).events).toHaveLength(1)
  })

  it('离场请求拿到非 2xx：同样只发一次，这一段落离线存储', async () => {
    const beacon = stubNavigatorBeacon()
    const storage = {
      save: vi.fn(async () => {}),
      drain: vi.fn(async () => []),
      deleteById: vi.fn(async () => {}),
    }
    const request = vi
      .fn<RuntimeAdapter['request']>()
      .mockResolvedValue({ ok: false, status: 503, getHeader: () => '1' })
    const client = makeClient({
      runtime: { request, storage, sendBeacon: beacon },
      transportOptions: { headers: { 'x-tenant': 'a' } },
    })
    client.captureMessage('h-leaving-non-2xx')
    await buffered(client)
    window.dispatchEvent(new Event('pagehide'))
    expect(beacon).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(storage.save).toHaveBeenCalledTimes(1))
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('没配请求头：离场照旧走 beacon', async () => {
    const beacon = stubNavigatorBeacon()
    const client = makeClient()
    client.captureMessage('h-leaving-beacon')
    await buffered(client)
    window.dispatchEvent(new Event('pagehide'))
    expect(beacon).toHaveBeenCalledTimes(1)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('headers 配置不合法（绑定时就忽略）：离场照旧走 beacon', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const beacon = stubNavigatorBeacon()
    const client = makeClient({ transportOptions: { headers: 42 } })
    client.captureMessage('h-leaving-invalid')
    await buffered(client)
    window.dispatchEvent(new Event('pagehide'))
    expect(beacon).toHaveBeenCalledTimes(1)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
