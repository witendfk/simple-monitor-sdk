// @vitest-environment jsdom
/**
 * E-03：命名的附加上下文（docs/SPEC.md §3.1 `context.extra`）。
 * 两类信封（错误 / 行为）共用同一个基座，都要带上。
 * C-30：信封 context 的出口脱敏——tags 与 extra 过 maskDeep，user 是有意的例外。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { LIMITS, TransportEnvelopeSchema } from '@simple-monitor/protocol'
import { MonitorClient, clearDedup, logger } from '@simple-monitor/core'
import { sentEnvelopes, stubFetch, type WireEnvelope } from './helpers/wire'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k', trackSampleRate: 1 }
type Emit = (client: MonitorClient) => void

interface Envelopes {
  error: WireEnvelope
  behavior: WireEnvelope
}

afterEach(() => {
  clearDedup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** 让两类信封各出一次（after 在事件入队前执行、before 在入队后 flush 前执行），从 fetch 桩里读出来 */
async function emitTwo(
  after: Emit = () => undefined,
  before: Emit = () => undefined,
  options: Record<string, unknown> = {}
): Promise<Envelopes> {
  const fetchMock = stubFetch()
  const client = new MonitorClient()
  client.init({ ...baseOptions, ...options } as never)
  after(client)
  client.captureMessage('for the error envelope', { tag: 'e03' })
  client.track('for the behavior envelope')
  before(client)
  await expect(client.flush()).resolves.toBe(true)
  const envelopes = sentEnvelopes(fetchMock)
  for (const envelope of envelopes) {
    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(true)
  }
  const error = envelopes.find((envelope) => envelope.events[0]?.kind === 'error')
  const behavior = envelopes.find((envelope) => envelope.events[0]?.kind === 'behavior')
  if (!error || !behavior) {
    throw new Error('两类信封没有都发出来：' + envelopes.map((e) => e.events[0]?.kind).join(', '))
  }
  return { error, behavior }
}

/** 造一个「读它就抛错」的可枚举属性 */
const withThrowingGetter = <T extends object>(target: T): T => {
  Object.defineProperty(target, 'boom', {
    enumerable: true,
    get() {
      throw new Error('getter boom')
    },
  })
  return target
}

describe('E-03：setContext / clearContext', () => {
  it('验收：setContext 之后，两类信封的 context.extra 里都有它', async () => {
    const { error, behavior } = await emitTwo((client) =>
      client.setContext('checkout', { step: 2 })
    )

    expect(error.context.extra).toEqual({ checkout: { step: 2 } })
    expect(behavior.context.extra).toEqual(error.context.extra)
  })

  it('没有设置时不带这个字段', async () => {
    const { error, behavior } = await emitTwo()

    expect('extra' in error.context).toBe(false)
    expect('extra' in behavior.context).toBe(false)
  })

  it('clearContext() 之后不带', async () => {
    const { error, behavior } = await emitTwo((client) => {
      client.setContext('checkout', { step: 2 })
      client.clearContext()
    })

    expect('extra' in error.context).toBe(false)
    expect('extra' in behavior.context).toBe(false)
  })

  it('setContext(name, null) 删掉一个，其余保留', async () => {
    const { error } = await emitTwo((client) => {
      client.setContext('checkout', { step: 2 })
      client.setContext('experiment', { variant: 'b' })
      client.setContext('checkout', null)
    })

    expect(error.context.extra).toEqual({ experiment: { variant: 'b' } })
  })

  it('同名覆盖', async () => {
    const { error } = await emitTwo((client) => {
      client.setContext('checkout', { step: 1 })
      client.setContext('checkout', { step: 2 })
    })

    expect(error.context.extra).toEqual({ checkout: { step: 2 } })
  })

  it('值是调用时刻的 JSON 快照：之后改对象不影响；Date 变 ISO 字符串', async () => {
    const value = { step: 1, at: new Date(0) }
    const { error } = await emitTwo((client) => {
      client.setContext('checkout', value)
      value.step = 2
    })

    expect(error.context.extra).toEqual({ checkout: { step: 1, at: '1970-01-01T00:00:00.000Z' } })
  })

  it('入队之后、发送之前设置的也带上：以发送时刻为准', async () => {
    const { error, behavior } = await emitTwo(undefined, (client) =>
      client.setContext('late', { v: 1 })
    )

    expect(error.context.extra).toEqual({ late: { v: 1 } })
    expect(behavior.context.extra).toEqual({ late: { v: 1 } })
  })

  it('含手机号的值被遮蔽；凭证键下的值整值遮蔽', async () => {
    const { error, behavior } = await emitTwo((client) =>
      client.setContext('buyer', {
        phone: '13812345678',
        token: 'raw-secret',
        note: 'call 13812345678',
      })
    )

    for (const envelope of [error, behavior]) {
      expect(JSON.stringify(envelope.context.extra)).not.toContain('13812345678')
      expect(JSON.stringify(envelope.context.extra)).not.toContain('raw-secret')
      expect(envelope.context.extra).toEqual({
        buyer: { phone: '[phone]', token: '[credential]', note: 'call [phone]' },
      })
    }
  })

  it('带抛错 getter 的属性跳过，其余照常，异常不抛给业务', async () => {
    const { error } = await emitTwo((client) =>
      client.setContext('ctx', withThrowingGetter({ ok: 1 }))
    )

    expect(error.context.extra).toEqual({ ctx: { ok: 1 } })
  })

  it(`单个对象的键数上限 ${LIMITS.extraKeys}：超出截断，保留先写入的键`, async () => {
    const value = Object.fromEntries(
      Array.from({ length: LIMITS.extraKeys + 8 }, (_, i) => [`k${i}`, i])
    )
    const { error } = await emitTwo((client) => client.setContext('wide', value))

    expect(Object.keys(error.context.extra.wide)).toHaveLength(LIMITS.extraKeys)
    expect('k32' in error.context.extra.wide).toBe(false)
  })

  it('单个对象序列化超过上限：不收，并告警', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const { error } = await emitTwo((client) =>
      client.setContext('huge', { blob: 'x'.repeat(LIMITS.extraBytes + 1) })
    )

    expect('extra' in error.context).toBe(false)
    expect(warn).toHaveBeenCalled()
  })

  it(`命名上下文的个数上限 ${LIMITS.maxContextEntries}：超出拒绝新项并告警；替换已有的名字不受限`, async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const { error } = await emitTwo((client) => {
      for (let i = 0; i < LIMITS.maxContextEntries; i++) client.setContext(`c${i}`, { i })
      client.setContext('overflow', { rejected: true })
      client.setContext('c0', { replaced: true })
    })

    expect(Object.keys(error.context.extra).sort()).toEqual(
      Array.from({ length: LIMITS.maxContextEntries }, (_, i) => `c${i}`).sort()
    )
    expect(error.context.extra.c0).toEqual({ replaced: true })
    expect(warn).toHaveBeenCalled()
  })

  it.each([
    ['字符串', 'oops'],
    ['数组', [1, 2]],
    ['null 以外的空值', undefined],
  ])('值是%s：不收，并告警', async (_, value) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const { error } = await emitTwo((client) => client.setContext('ctx', value as never))

    expect('extra' in error.context).toBe(false)
    expect(warn).toHaveBeenCalled()
  })

  it('名字必须是非空字符串，超长截断到 64 字符', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const { error } = await emitTwo((client) => {
      client.setContext('   ', { a: 1 })
      client.setContext(42 as never, { a: 1 })
      client.setContext('n'.repeat(80), { a: 1 })
    })

    expect(Object.keys(error.context.extra)).toEqual(['n'.repeat(64)])
    expect(warn).toHaveBeenCalled()
  })

  it('clearContext() 不动 user 与 tags：登出时配合 setUser(null)', async () => {
    const { error } = await emitTwo((client) => {
      client.setUser({ id: 'u-1' })
      client.setTag('plan', 'pro')
      client.setContext('checkout', { step: 2 })
      client.clearContext()
    })

    expect('extra' in error.context).toBe(false)
    expect(error.context.user).toEqual({ id: 'u-1' })
    expect(error.context.tags).toEqual({ plan: 'pro' })
  })

  it('附加上下文属于实例：另一个 client 的信封不带', async () => {
    const fetchMock = stubFetch()
    const a = new MonitorClient()
    const b = new MonitorClient()
    a.init(baseOptions as never)
    b.init(baseOptions as never)
    a.setContext('only-a', { v: 1 })
    b.captureMessage('from b', { tag: 'ctx-b' })
    await expect(b.flush()).resolves.toBe(true)

    const [fromB] = sentEnvelopes(fetchMock)
    expect('extra' in fromB.context).toBe(false)
  })
})

describe('C-30：信封 context 的出口脱敏', () => {
  it('两类信封的 context.tags：手机号遮蔽、凭证键下的值整值遮蔽', async () => {
    const { error, behavior } = await emitTwo((client) => {
      client.setTag('contact', '13812345678')
      client.setTag('token', 'raw-secret')
    })

    for (const envelope of [error, behavior]) {
      expect(JSON.stringify(envelope.context.tags)).not.toContain('13812345678')
      expect(JSON.stringify(envelope.context.tags)).not.toContain('raw-secret')
      expect(envelope.context.tags).toEqual({ contact: '[phone]', token: '[credential]' })
    }
  })

  it('普通标签原样：版本号、短数字标识不变', async () => {
    const { error } = await emitTwo((client) => {
      client.setTag('plan', 'pro')
      client.setTag('build', 'v2-rc1')
      client.setTag('seq', '123456789')
    })

    expect(error.context.tags).toEqual({ plan: 'pro', build: 'v2-rc1', seq: '123456789' })
  })

  it('与 track 事件上的标签快照一致：同一个值在两处是同一个（脱敏后的）样子', async () => {
    const { behavior } = await emitTwo((client) => client.setTag('contact', '13812345678'))
    const track = behavior.events[0].behavior

    expect(track.tags).toEqual({ contact: '[phone]' })
    expect(behavior.context.tags).toEqual(track.tags)
  })

  it('context.user 不脱敏——身份是业务主动声明的，这是有意的例外', async () => {
    const { error, behavior } = await emitTwo((client) =>
      client.setUser({ id: '13812345678', username: 'demo-buyer', email: 'buyer@example.com' })
    )

    expect(error.context.user).toEqual({
      id: '13812345678',
      username: 'demo-buyer',
      email: 'buyer@example.com',
    })
    expect(behavior.context.user).toEqual(error.context.user)
  })
})
