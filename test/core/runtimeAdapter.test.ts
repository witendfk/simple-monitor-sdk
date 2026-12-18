// @vitest-environment jsdom
/**
 * E-01 可注入的传输适配（docs/SPEC.md §2.1「运行时适配」）
 *
 * SDK 对宿主环境的全部依赖（发请求 / 离场发送 / 离线存储 / 离场·恢复·联网信号）经 init({ runtime }) 注入；
 * 缺省是浏览器实现。重试、退避、Retry-After、丢弃记账留在 SDK 里，换适配不换策略。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MonitorClient, clearDedup } from '@simple-monitor/core'
import { logger } from '@simple-monitor/utils'
import type {
  RuntimeAdapter,
  RuntimeEnvelopeStore,
  RuntimeRequest,
  RuntimeResponse,
} from '@simple-monitor/types'

type Cached = { id: number; dsn: string; json: string; sentAt: number }

const ok: RuntimeResponse = { ok: true, status: 204, getHeader: () => null }

function cachedEnvelope(id: number, dsn: string): Cached {
  return {
    id,
    dsn,
    sentAt: Date.now(),
    json: JSON.stringify({
      protocolVersion: 1,
      sentAt: Date.now(),
      auth: { apiKey: 'k', sdk: { name: 't', version: '0' } },
      session: { sessionId: 'old', trackerId: 't' },
      context: { page: '/old' },
      events: [{ kind: 'perf', metrics: [{ name: 'fps', value: 60 }] }],
    }),
  }
}

/** 记录调用的适配：request 记下每次请求，返回 2xx；其余成员按需覆盖 */
function recordingRuntime(overrides: Partial<RuntimeAdapter> = {}) {
  const calls: Array<{ url: string; req: RuntimeRequest }> = []
  const request = vi.fn((url: string, req: RuntimeRequest): Promise<RuntimeResponse> => {
    calls.push({ url, req })
    return Promise.resolve(ok)
  })
  const runtime: RuntimeAdapter = { request, ...overrides }
  return { runtime, request, calls }
}

/** 离线存储替身：带内存条目，三个方法都是 mock */
function fakeStore(initial: Cached[] = []): RuntimeEnvelopeStore {
  const items = [...initial]
  return {
    save: vi.fn(async () => {}),
    drain: vi.fn(async () => items.map((i) => ({ ...i }))),
    deleteById: vi.fn(async (id: number) => {
      const index = items.findIndex((i) => i.id === id)
      if (index >= 0) items.splice(index, 1)
    }),
  }
}

const clients: MonitorClient[] = []
const fetchSpy = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))

function makeClient(extra: Record<string, unknown> = {}): MonitorClient {
  const client = new MonitorClient()
  clients.push(client)
  client.init({ dsn: 'http://x/report', trackDsn: 'http://x/track', apikey: 'k', ...extra })
  return client
}

/** 两个通道的内部发送器状态（leaving / active） */
const stateOf = (client: MonitorClient): { errors: string; behavior: string } => ({
  errors: (client.transport as unknown as { sender: { getState(): string } }).sender.getState(),
  behavior: (client.behavior as unknown as { sender: { getState(): string } }).sender.getState(),
})

/** 往 navigator 上放一个 sendBeacon 桩（jsdom 没有）；afterEach 里删掉 */
function stubNavigatorBeacon(): ReturnType<typeof vi.fn> {
  const beacon = vi.fn(() => true)
  Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true })
  return beacon
}

/** 等 send 管道把事件放进缓冲（captureMessage 是异步管道）：派发离场事件前必须先等这一步 */
const buffered = (client: MonitorClient): Promise<void> =>
  vi.waitFor(() => expect(client.transport.bufferedCount).toBe(1))

/** 等一轮真实的事件循环，让 unhandledRejection 有机会冒出来 */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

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

describe('E-01 运行时适配：信封经适配发出', () => {
  it('注入记录调用的适配：信封经它发出，不再调全局 fetch', async () => {
    const { runtime, request, calls } = recordingRuntime()
    const client = makeClient({ runtime })
    client.captureMessage('adapter-1')
    expect(await client.flush(0)).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledTimes(1)
    const [{ url, req }] = calls
    expect(url).toBe('http://x/report')
    expect(req.method).toBe('POST')
    expect(req.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(req.keepalive).toBe(true)
    expect(req.withCredentials).toBe(false)
    expect(req.timeoutMs).toBe(15_000)
    const body = JSON.parse(req.body as string) as { auth: { apiKey: string }; events: unknown[] }
    expect(body.auth.apiKey).toBe('k')
    expect(body.events).toHaveLength(1)
  })

  it('两条通道都走适配：行为信封投到埋点地址', async () => {
    const { runtime, calls } = recordingRuntime()
    const client = makeClient({ runtime })
    client.track('adapter-track', { plan: 'pro' })
    expect(await client.flush(0)).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('http://x/track')
    const body = JSON.parse(calls[0].req.body as string) as {
      events: Array<{ kind: string; behavior: { behaviorType: string; name: string } }>
    }
    expect(body.events[0].behavior).toMatchObject({ behaviorType: 'track', name: 'adapter-track' })
  })

  it('不注入：走全局 fetch 与浏览器实现（现有行为不变），请求带超时中断信号', async () => {
    // jsdom 里不一定有 AbortSignal.timeout：换成桩，验证缺省实现把 timeoutMs 交给了它
    const sentinel = {} as AbortSignal
    const timeout = vi.fn(() => sentinel)
    vi.stubGlobal('AbortSignal', { timeout })
    const client = makeClient()
    client.captureMessage('no-runtime')
    expect(await client.flush(0)).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0][0]).toBe('http://x/report')
    expect(timeout).toHaveBeenCalledWith(15_000)
    const init = fetchSpy.mock.calls[0][1] as { signal?: AbortSignal }
    expect(init.signal).toBe(sentinel)
  })

  it('runtime 不合法（没有 request 函数）：报错并回落浏览器实现', async () => {
    const errorLog = vi.spyOn(logger, 'error').mockImplementation(() => undefined)
    const client = makeClient({ runtime: { request: 'nope' } })
    client.captureMessage('bad-runtime')
    expect(await client.flush(0)).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('runtime'))
  })

  it('只在首次 init 生效：重复 init 传入的适配被忽略', async () => {
    const a = recordingRuntime()
    const b = recordingRuntime()
    const client = new MonitorClient()
    clients.push(client)
    client.init({ dsn: 'http://x/report', apikey: 'k', runtime: a.runtime })
    client.init({ dsn: 'http://x/report', apikey: 'k', runtime: b.runtime })
    client.captureMessage('init-twice')
    expect(await client.flush(0)).toBe(true)
    expect(a.request).toHaveBeenCalledTimes(1)
    expect(b.request).not.toHaveBeenCalled()
  })
})

describe('E-01 运行时适配：策略留在 SDK', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('网络失败由 SDK 退避重试：reject 两次后第三次成功，不落离线存储', async () => {
    const storage = fakeStore()
    const request = vi
      .fn<RuntimeAdapter['request']>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(ok)
    const client = makeClient({ runtime: { request, storage } })
    client.captureMessage('adapter-retry')
    const done = client.flush(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await done).toBe(true)
    expect(request).toHaveBeenCalledTimes(3)
    expect(storage.save).not.toHaveBeenCalled()
  })

  it('429：SDK 经 getHeader 读 Retry-After 并照它等待', async () => {
    const request = vi
      .fn<RuntimeAdapter['request']>()
      .mockResolvedValueOnce({ ok: false, status: 429, getHeader: () => '1' })
      .mockResolvedValue(ok)
    const client = makeClient({ runtime: { request } })
    client.captureMessage('adapter-429')
    const done = client.flush(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(request).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(request).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(request).toHaveBeenCalledTimes(2)
    expect(await done).toBe(true)
  })

  it('其余 4xx：SDK 判定拒收、不重试，计入丢弃账本', async () => {
    const request = vi
      .fn<RuntimeAdapter['request']>()
      .mockResolvedValue({ ok: false, status: 403, getHeader: () => null })
    const client = makeClient({ runtime: { request } })
    client.captureMessage('adapter-403')
    expect(await client.flush(0)).toBe(false)
    expect(request).toHaveBeenCalledTimes(1)
    expect(client.transport.envelopeBase().dropped).toEqual([
      { kind: 'error', reason: 'rejected', count: 1 },
    ])
  })

  it('不注入时：缺省实现从响应头读 Retry-After，429 等满它说的秒数再重试', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { 'retry-after': '1' } })
    )
    const client = makeClient()
    client.captureMessage('default-retry-after')
    const done = client.flush(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(await done).toBe(true)
  })

  it('适配挂起不返回：到点按网络失败处理，重试耗尽落注入的存储（一组不会永远等下去）', async () => {
    const storage = fakeStore()
    const request = vi
      .fn<RuntimeAdapter['request']>()
      .mockImplementation(() => new Promise<RuntimeResponse>(() => {}))
    const client = makeClient({ runtime: { request, storage } })
    client.captureMessage('adapter-hang')
    const done = client.flush(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(request).toHaveBeenCalledTimes(1)
    // 15s 超时 + 1s 宽限，再退避一次
    await vi.advanceTimersByTimeAsync(17_000)
    expect(request).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(await done).toBe(false)
    expect(request).toHaveBeenCalledTimes(3)
    expect(storage.save).toHaveBeenCalledTimes(1)
    const [url, json] = vi.mocked(storage.save).mock.calls[0]
    expect(url).toBe('http://x/report')
    expect((JSON.parse(json) as { events: unknown[] }).events).toHaveLength(1)
  })
})

describe('E-01 运行时适配：适配出错不逃逸', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('request 同步抛错：按失败处理，重试耗尽落存储，没有 unhandledRejection', async () => {
    const storage = fakeStore()
    const request = vi.fn<RuntimeAdapter['request']>(() => {
      throw new TypeError('adapter boom')
    })
    const client = makeClient({ runtime: { request, storage } })
    client.captureMessage('adapter-throw')
    const done = client.flush(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await done).toBe(false)
    expect(request).toHaveBeenCalledTimes(3)
    expect(storage.save).toHaveBeenCalledTimes(1)

    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    vi.useRealTimers()
    await settle()
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
  })

  it('request 返回值不合约（没有 ok）：按失败处理，不逃逸', async () => {
    const storage = fakeStore()
    const request = vi.fn<RuntimeAdapter['request']>(
      async () => undefined as unknown as RuntimeResponse
    )
    const client = makeClient({ runtime: { request, storage } })
    client.captureMessage('adapter-no-shape')
    const done = client.flush(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await done).toBe(false)
    expect(storage.save).toHaveBeenCalledTimes(1)

    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    vi.useRealTimers()
    await settle()
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
  })

  it('sendBeacon 抛错：不打进宿主页面（pagehide 监听器内），这一段落离线存储', async () => {
    const storage = fakeStore()
    const runtime = recordingRuntime({
      storage,
      sendBeacon: () => {
        throw new Error('beacon boom')
      },
    }).runtime
    const client = makeClient({ runtime })
    client.captureMessage('adapter-beacon-throw')
    await buffered(client)
    const pageError = vi.fn()
    window.addEventListener('error', pageError)
    expect(() => window.dispatchEvent(new Event('pagehide'))).not.toThrow()
    window.removeEventListener('error', pageError)
    expect(pageError).not.toHaveBeenCalled()
    expect(storage.save).toHaveBeenCalledTimes(1)
  })

  it('信号订阅抛错：init 照常成功，另一个信号照常订阅', () => {
    const onActive = vi.fn(() => () => {})
    const runtime = recordingRuntime({
      onLeaving: () => {
        throw new Error('cannot subscribe')
      },
      onActive,
    }).runtime
    const client = new MonitorClient()
    clients.push(client)
    expect(() =>
      client.init({
        dsn: 'http://x/report',
        apikey: 'k',
        runtime,
      })
    ).not.toThrow()
    // 两个通道各订阅一次
    expect(onActive).toHaveBeenCalledTimes(2)
  })

  it('存储写入 reject：不逃逸成 unhandledRejection，重试耗尽与离场两条路都照常走完', async () => {
    const saves: Array<[string, string]> = []
    // 存储用普通函数而不是 vi.fn：vi.fn 返回的 rejected promise 不触发 unhandledRejection，
    // 这条断言会是空的
    const storage: RuntimeEnvelopeStore = {
      save: (dsn, json) => {
        saves.push([dsn, json])
        return Promise.reject(new Error('quota exceeded'))
      },
      drain: async () => [],
      deleteById: async () => {},
    }
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    const request = vi.fn<RuntimeAdapter['request']>(() => {
      throw new TypeError('adapter boom')
    })
    const client = makeClient({ runtime: { request, storage } })
    client.captureMessage('save-rejects')
    const done = client.flush(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await done).toBe(false)
    expect(saves).toHaveLength(1)
    // 离场通道（没有 beacon 可用）：同样要写存储，同样不能逃逸
    client.captureMessage('save-rejects-leaving')
    await buffered(client)
    expect(() => window.dispatchEvent(new Event('pagehide'))).not.toThrow()
    expect(saves).toHaveLength(2)

    vi.useRealTimers()
    await settle()
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
  })
})

describe('E-01 运行时适配：离场、恢复与联网信号', () => {
  it('离场发送走适配的 sendBeacon，不碰 navigator.sendBeacon', async () => {
    const navigatorBeacon = stubNavigatorBeacon()
    const adapterBeacon = vi.fn(() => true)
    const runtime = recordingRuntime({ sendBeacon: adapterBeacon }).runtime
    const client = makeClient({ runtime })
    client.captureMessage('adapter-leaving')
    await buffered(client)
    window.dispatchEvent(new Event('pagehide'))
    expect(adapterBeacon).toHaveBeenCalledTimes(1)
    expect(navigatorBeacon).not.toHaveBeenCalled()
    const [url, body] = adapterBeacon.mock.calls[0] as [string, string]
    expect(url).toBe('http://x/report')
    expect((JSON.parse(body) as { events: unknown[] }).events).toHaveLength(1)
  })

  it('离场 / 恢复信号走适配：页面事件不再驱动通道，window / document 上不留生命周期监听', () => {
    stubNavigatorBeacon()
    const leaving: Array<() => void> = []
    const active: Array<() => void> = []
    const runtime = recordingRuntime({
      onLeaving: (cb) => {
        leaving.push(cb)
        return () => {}
      },
      onActive: (cb) => {
        active.push(cb)
        return () => {}
      },
      onOnline: () => () => {},
    }).runtime
    const windowAdd = vi.spyOn(window, 'addEventListener')
    const windowRemove = vi.spyOn(window, 'removeEventListener')
    const documentAdd = vi.spyOn(document, 'addEventListener')
    const documentRemove = vi.spyOn(document, 'removeEventListener')
    const client = makeClient({ runtime })

    // 页面自己的 pagehide 不再驱动通道
    window.dispatchEvent(new Event('pagehide'))
    expect(stateOf(client)).toEqual({ errors: 'active', behavior: 'active' })

    // 适配的信号驱动两个通道
    expect(leaving).toHaveLength(2)
    leaving.forEach((cb) => cb())
    expect(stateOf(client)).toEqual({ errors: 'leaving', behavior: 'leaving' })
    expect(active).toHaveLength(2)
    active.forEach((cb) => cb())
    expect(stateOf(client)).toEqual({ errors: 'active', behavior: 'active' })

    // 挂了多少就摘了多少：净留数为零
    const net = (add: typeof windowAdd, remove: typeof windowRemove, type: string): number =>
      add.mock.calls.filter(([t]) => t === type).length -
      remove.mock.calls.filter(([t]) => t === type).length
    for (const type of ['pagehide', 'pageshow', 'online']) {
      expect(net(windowAdd, windowRemove, type), type).toBe(0)
    }
    expect(net(documentAdd, documentRemove, 'visibilitychange')).toBe(0)
  })

  it('联网信号走适配：onOnline 到来时重放注入存储里的旧信封（两个通道只重放一遍）', async () => {
    const storage = fakeStore()
    const online: Array<() => void> = []
    const { runtime, request, calls } = recordingRuntime({
      storage,
      onOnline: (cb) => {
        online.push(cb)
        return () => {}
      },
    })
    makeClient({ runtime })
    // 两个通道各订阅一次；单飞锁保证同一份存储只重放一遍
    expect(online).toHaveLength(2)
    // 启动时的重放还握着单飞锁（重放进行中不叠加），等它跑完再模拟联网
    await new Promise((resolve) => setTimeout(resolve, 0))
    const cached = cachedEnvelope(7, 'http://x/report')
    vi.mocked(storage.drain).mockResolvedValue([cached])
    online.forEach((cb) => cb())
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    expect(calls[0].url).toBe('http://x/report')
    expect(calls[0].req.body).toBe(cached.json)
    expect(storage.deleteById).toHaveBeenCalledWith(7)
  })

  it('启动时重放注入存储里的旧信封：经适配发出，2xx 才删除', async () => {
    const storage = fakeStore([cachedEnvelope(8, 'http://x/report')])
    const { runtime, request } = recordingRuntime({ storage })
    makeClient({ runtime })
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    expect(request.mock.calls[0][0]).toBe('http://x/report')
    expect(request.mock.calls[0][1].headers).toEqual({ 'Content-Type': 'application/json' })
    expect(request.mock.calls[0][1].keepalive).toBe(true)
    expect(storage.deleteById).toHaveBeenCalledWith(8)
  })

  it('重放的旧信封超过 keepalive 上限：不带 keepalive（浏览器的 64KB 硬限会让它永远发不出去）', async () => {
    const big = cachedEnvelope(12, 'http://x/report')
    big.json = JSON.stringify({ protocolVersion: 1, padding: 'x'.repeat(70_000) })
    const storage = fakeStore([big])
    const { runtime, request } = recordingRuntime({ storage })
    makeClient({ runtime })
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    expect(request.mock.calls[0][1].keepalive).toBe(false)
    expect(request.mock.calls[0][1].body).toBe(big.json)
  })

  it('重放拿到非 2xx：旧信封留在存储里，等下一轮', async () => {
    const storage = fakeStore([cachedEnvelope(9, 'http://x/report')])
    const request = vi
      .fn<RuntimeAdapter['request']>()
      .mockResolvedValue({ ok: false, status: 503, getHeader: () => null })
    makeClient({ runtime: { request, storage } })
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    expect(storage.deleteById).not.toHaveBeenCalled()
  })

  it('适配只提供 request：缺的成员用浏览器实现（离场仍由页面事件驱动、仍走 navigator.sendBeacon）', async () => {
    const navigatorBeacon = stubNavigatorBeacon()
    const { runtime, request } = recordingRuntime()
    const client = makeClient({ runtime })
    client.captureMessage('partial-runtime')
    await buffered(client)
    window.dispatchEvent(new Event('pagehide'))
    expect(stateOf(client)).toEqual({ errors: 'leaving', behavior: 'leaving' })
    expect(navigatorBeacon).toHaveBeenCalledTimes(1)
    expect(request).not.toHaveBeenCalled()
    // 恢复信号同样回落到浏览器实现
    window.dispatchEvent(new Event('pageshow'))
    expect(stateOf(client)).toEqual({ errors: 'active', behavior: 'active' })
  })

  it('适配没有 sendBeacon：用浏览器的；浏览器也没有（jsdom）时离场信封落离线存储，不抛错', async () => {
    const storage = fakeStore()
    const { runtime } = recordingRuntime({ storage })
    const client = makeClient({ runtime })
    client.captureMessage('no-beacon')
    await buffered(client)
    expect(() => window.dispatchEvent(new Event('pagehide'))).not.toThrow()
    expect(storage.save).toHaveBeenCalledTimes(1)
  })

  it('destroy：逐个调用信号订阅返回的取消函数，并释放对存储丢弃的认领', () => {
    const offLeaving = vi.fn(() => {})
    const offActive = vi.fn(() => {})
    const offOnline = vi.fn(() => {})
    const storage = fakeStore()
    const runtime = recordingRuntime({
      storage,
      onLeaving: () => offLeaving,
      onActive: () => offActive,
      onOnline: () => offOnline,
    }).runtime
    const client = makeClient({ runtime })
    // SDK 认领了存储的丢弃回调
    expect(typeof storage.onDrop).toBe('function')
    client.destroy()
    expect(offLeaving).toHaveBeenCalledTimes(2)
    expect(offActive).toHaveBeenCalledTimes(2)
    expect(offOnline).toHaveBeenCalledTimes(2)
    expect(storage.onDrop).toBeUndefined()
  })

  it('注入的存储报缓存丢弃：记入 client 的丢弃账本，随下一个信封上报', async () => {
    const storage = fakeStore()
    const { runtime, calls } = recordingRuntime({ storage })
    const client = makeClient({ runtime })
    storage.onDrop?.('error', 'cache_overflow', 2)
    client.captureMessage('adapter-ondrop')
    expect(await client.flush(0)).toBe(true)
    const body = JSON.parse(calls[0].req.body as string) as { context: { dropped: unknown } }
    expect(body.context.dropped).toEqual([{ kind: 'error', reason: 'cache_overflow', count: 2 }])
  })

  it('适配没有 onOnline：联网信号用浏览器的（window 的 online 触发重放注入存储里的旧信封）', async () => {
    const storage = fakeStore()
    const { runtime, request } = recordingRuntime({ storage })
    makeClient({ runtime })
    // 启动时的重放还握着单飞锁，等它跑完
    await new Promise((resolve) => setTimeout(resolve, 0))
    vi.mocked(storage.drain).mockResolvedValue([cachedEnvelope(10, 'http://x/report')])
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    expect(request.mock.calls[0][0]).toBe('http://x/report')
    expect(storage.deleteById).toHaveBeenCalledWith(10)
  })

  it('信号订阅不返回取消函数：destroy 不抛错', () => {
    const runtime = recordingRuntime({
      onLeaving: (cb) => {
        void cb
        return undefined as unknown as () => void
      },
    }).runtime
    const client = makeClient({ runtime })
    expect(() => client.destroy()).not.toThrow()
  })

  it('取消函数抛错：destroy 就地消化，另一个通道的取消函数照样被调用', () => {
    const offActive = vi.fn(() => {})
    const runtime = recordingRuntime({
      onLeaving: () => () => {
        throw new Error('cannot unsubscribe')
      },
      onActive: () => offActive,
    }).runtime
    const client = makeClient({ runtime })
    expect(() => client.destroy()).not.toThrow()
    // 抛错的那个取消函数挡不住后面的
    expect(offActive).toHaveBeenCalledTimes(2)
  })
})
