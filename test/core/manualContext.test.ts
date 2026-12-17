// @vitest-environment jsdom
/**
 * D-09：手动上报的事件级上下文（docs/SPEC.md §3.2 `error.extra` / `error.tags` / `error.fingerprint`）
 * 与手动面包屑 `addBreadcrumb`（§2.3）。读的都是 fetch 桩里的信封（线上形态）。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { LIMITS, TransportEnvelopeSchema } from '@simple-monitor/protocol'
import { BreadCrumbTypes, ErrorTypes } from '@simple-monitor/types'
import {
  MonitorClient,
  clearDedup,
  logger,
  getDefaultMonitorClient,
  resetDefaultMonitorClient,
  addBreadcrumb,
  setContext,
  clearContext,
} from '@simple-monitor/core'
import { sentEnvelopes, stubFetch, type WireEnvelope } from './helpers/wire'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }
type Emit = (client: MonitorClient) => void

/** 线上的 error 载荷（只列用例用到的字段） */
interface WireError {
  type: string
  message: string
  extra?: Record<string, unknown>
  tags?: Record<string, string>
  fingerprint?: string
}

interface WireCrumb {
  type: string
  category?: string
  level?: string
  time?: number
  data: { message?: string; [key: string]: unknown }
}

const errorOf = ([envelope]: WireEnvelope[]): WireError => envelope.events[0].error
const crumbsOf = ([envelope]: WireEnvelope[]): WireCrumb[] => envelope.events[0].breadcrumbs ?? []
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

afterEach(() => {
  clearDedup()
  resetDefaultMonitorClient()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** 建一个 client、执行 emit、flush；返回全部信封（每个都确认过 schema） */
async function wire(emit: Emit, options: Record<string, unknown> = {}): Promise<WireEnvelope[]> {
  const fetchMock = stubFetch()
  const client = new MonitorClient()
  client.init({ ...baseOptions, ...options } as never)
  emit(client)
  await expect(client.flush()).resolves.toBe(true)
  const envelopes = sentEnvelopes(fetchMock)
  for (const envelope of envelopes) {
    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(true)
  }
  return envelopes
}

describe('D-09：手动上报的事件级上下文', () => {
  it('验收：captureException 的 extra / tags / fingerprint 出现在信封里', async () => {
    const error = errorOf(
      await wire((client) =>
        client.captureException(new Error('payment failed'), {
          extra: { orderId: 1 },
          tags: { plan: 'pro' },
          fingerprint: 'pay-failed',
        })
      )
    )

    expect(error.message).toBe('payment failed')
    expect(error.extra).toEqual({ orderId: 1 })
    expect(error.tags).toEqual({ plan: 'pro' })
    expect(error.fingerprint).toBe('pay-failed')
  })

  it('captureMessage 同样带上三个字段', async () => {
    const error = errorOf(
      await wire((client) =>
        client.captureMessage('export finished', {
          tag: 'export',
          extra: { rows: 120 },
          tags: { plan: 'free' },
          fingerprint: 'export',
        })
      )
    )

    expect(error.type).toBe(ErrorTypes.LOG_ERROR)
    expect(error.extra).toEqual({ rows: 120 })
    expect(error.tags).toEqual({ plan: 'free' })
    expect(error.fingerprint).toBe('export')
  })

  it('log() 同样接受这三个字段', async () => {
    const error = errorOf(
      await wire((client) =>
        client.log({
          message: 'retry exhausted',
          extra: { attempt: 3 },
          tags: { plan: 'pro' },
          fingerprint: 'retry',
        })
      )
    )

    expect(error.extra).toEqual({ attempt: 3 })
    expect(error.tags).toEqual({ plan: 'pro' })
    expect(error.fingerprint).toBe('retry')
  })

  it('事件级标签放在事件上，不并入信封级的 context.tags', async () => {
    const [envelope] = await wire((client) => {
      client.setTag('region', 'cn')
      client.captureMessage('one event', { tag: 'evt-tags', tags: { plan: 'pro' } })
    })

    expect(envelope.context.tags).toEqual({ region: 'cn' })
    expect(envelope.events[0].error.tags).toEqual({ plan: 'pro' })
  })

  it('自动采集的事件不带这三个字段', async () => {
    const error = errorOf(
      await wire((client) =>
        client.send({
          type: ErrorTypes.JAVASCRIPT_ERROR,
          message: 'auto captured',
          level: 'low',
          url: 'http://localhost/app',
        })
      )
    )

    expect('extra' in error).toBe(false)
    expect('tags' in error).toBe(false)
    expect('fingerprint' in error).toBe(false)
  })

  it('出口兜底：不经手动入口、直接交给 send 的 extra / tags / fingerprint 同样受限', async () => {
    const extra = Object.fromEntries(
      Array.from({ length: LIMITS.extraKeys + 8 }, (_, i) => [`k${i}`, i])
    )
    const tags = Object.fromEntries(
      Array.from({ length: LIMITS.maxEventTags + 8 }, (_, i) => [`t${i}`, 'v'])
    )
    const auto = (message: string, context: Record<string, unknown>) => ({
      type: ErrorTypes.JAVASCRIPT_ERROR,
      message,
      level: 'low',
      url: 'http://localhost/app',
      ...context,
    })

    const [bounded] = await wire((client) =>
      client.send(
        auto('raw send', {
          extra,
          tags,
          fingerprint: 'f'.repeat(LIMITS.fingerprint + 20),
        })
      )
    )
    const error = bounded.events[0].error
    expect(Object.keys(error.extra)).toHaveLength(LIMITS.extraKeys)
    expect(Object.keys(error.tags)).toHaveLength(LIMITS.maxEventTags)
    expect(error.fingerprint).toHaveLength(LIMITS.fingerprint)

    const [huge] = await wire((client) =>
      client.send(auto('huge send', { extra: { blob: 'x'.repeat(LIMITS.extraBytes + 1) } }))
    )
    expect(huge.events[0].error.message).toBe('huge send')
    expect('extra' in huge.events[0].error).toBe(false)
  })

  it('出口脱敏：extra 与 tags 里的手机号、凭证值被遮蔽', async () => {
    const error = errorOf(
      await wire((client) =>
        client.captureMessage('masked', {
          tag: 'evt-mask',
          extra: {
            phone: '13812345678',
            token: 'raw-secret',
            nested: { contact: 'call 13812345678' },
          },
          tags: { contact: '13812345678', session: 'raw-secret' },
        })
      )
    )

    expect(JSON.stringify(error)).not.toContain('13812345678')
    expect(JSON.stringify(error)).not.toContain('raw-secret')
    expect(error.extra?.phone).toBe('[phone]')
    expect(error.extra?.nested.contact).toBe('call [phone]')
    expect(error.tags).toEqual({ contact: '[phone]', session: '[credential]' })
  })

  it('extra 是调用时刻的快照：之后改对象不影响已入队的事件', async () => {
    const extra = { step: 1 }
    const error = errorOf(
      await wire((client) => {
        client.captureException(new Error('snapshot'), { extra, tag: 'evt-snap' })
        extra.step = 2
      })
    )

    expect(error.extra).toEqual({ step: 1 })
  })

  it('extra 里带抛错 getter 的属性跳过，其余照常，异常不抛给业务', async () => {
    const error = errorOf(
      await wire((client) =>
        client.captureException(new Error('getter'), {
          extra: withThrowingGetter({ ok: 1 }),
          tag: 'evt-getter',
        })
      )
    )

    expect(error.extra).toEqual({ ok: 1 })
  })

  it(`extra 的键数上限 ${LIMITS.extraKeys}：超出截断，保留先写入的键`, async () => {
    const extra = Object.fromEntries(
      Array.from({ length: LIMITS.extraKeys + 8 }, (_, i) => [`k${i}`, i])
    )
    const error = errorOf(
      await wire((client) => client.captureException(new Error('keys'), { extra, tag: 'evt-keys' }))
    )

    expect(Object.keys(error.extra ?? {})).toHaveLength(LIMITS.extraKeys)
    expect(error.extra?.k0).toBe(0)
    expect('k32' in (error.extra ?? {})).toBe(false)
  })

  it('extra 序列化超过上限：整个不带，事件照发，并告警', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const [envelope] = await wire((client) =>
      client.captureMessage('too big', {
        tag: 'evt-big',
        extra: { blob: 'x'.repeat(LIMITS.extraBytes + 1) },
      })
    )

    expect(envelope.events[0].error.message).toBe('too big')
    expect('extra' in envelope.events[0].error).toBe(false)
    expect(warn).toHaveBeenCalled()
  })

  it.each([
    ['字符串', 'oops'],
    ['数组', [1, 2]],
    ['null', null],
  ])('extra 是%s时不带这个字段', async (_, extra) => {
    const error = errorOf(
      await wire((client) =>
        client.captureException(new Error('shape'), { extra: extra as never, tag: 'evt-shape' })
      )
    )

    expect('extra' in error).toBe(false)
  })

  it(`事件级标签：键 ≤64 字符、值 ≤128 字符、单条事件最多 ${LIMITS.maxEventTags} 个；非字符串值转成字符串`, async () => {
    const tags: Record<string, string | number | boolean> = { count: 3, ok: true, plan: 'pro' }
    tags['k'.repeat(80)] = 'v'.repeat(200)
    for (let i = 0; i < LIMITS.maxEventTags; i++) tags[`extra${i}`] = String(i)
    const error = errorOf(
      await wire((client) => client.captureException(new Error('tags'), { tags, tag: 'evt-limit' }))
    )

    expect(Object.keys(error.tags ?? {})).toHaveLength(LIMITS.maxEventTags)
    expect(error.tags?.count).toBe('3')
    expect(error.tags?.ok).toBe('true')
    expect(error.tags?.['k'.repeat(64)]).toBe('v'.repeat(128))
  })

  it('fingerprint：空串与空白不带；超长截断到 LIMITS.fingerprint', async () => {
    const blank = errorOf(
      await wire((client) =>
        client.captureMessage('blank fp', { tag: 'fp-blank', fingerprint: '   ' })
      )
    )
    const empty = errorOf(
      await wire((client) =>
        client.captureMessage('empty fp', { tag: 'fp-empty', fingerprint: '' })
      )
    )
    const long = errorOf(
      await wire((client) =>
        client.captureMessage('long fp', {
          tag: 'fp-long',
          fingerprint: 'f'.repeat(LIMITS.fingerprint + 20),
        })
      )
    )

    expect('fingerprint' in blank).toBe(false)
    expect('fingerprint' in empty).toBe(false)
    expect(long.fingerprint).toHaveLength(LIMITS.fingerprint)
  })

  it('fingerprint 不进去重键：同一条错误换着 fingerprint 报三次，仍按去重阈值只发出一条', async () => {
    const same = new Error('same')
    const envelopes = await wire(
      (client) => {
        client.captureException(same, { fingerprint: 'a' })
        client.captureException(same, { fingerprint: 'b' })
        client.captureException(same, { fingerprint: 'c' })
      },
      { maxDuplicateCount: 1 }
    )

    expect(envelopes.flatMap((e) => e.events).map((e) => e.error.fingerprint)).toEqual(['a'])
  })
})

describe('addBreadcrumb：手动面包屑', () => {
  const manual = (envelopes: WireEnvelope[], category: string): WireCrumb | undefined =>
    crumbsOf(envelopes).find((b) => b.category === category)

  it('验收：addBreadcrumb 的条目出现在下一个错误事件的 breadcrumbs 里', async () => {
    const crumb = manual(
      await wire((client) => {
        client.addBreadcrumb({
          message: 'checkout started',
          category: 'checkout',
          level: 'info',
          data: { step: 2 },
        })
        client.captureMessage('boom', { tag: 'crumb-accept' })
      }),
      'checkout'
    )

    expect(crumb).toMatchObject({
      type: BreadCrumbTypes.CUSTOMER,
      category: 'checkout',
      level: 'info',
      data: { step: 2, message: 'checkout started' },
    })
    expect(typeof crumb?.time).toBe('number')
  })

  it('category 缺省 manual、level 缺省 info；不带 data 时 data 只有 message', async () => {
    const crumb = manual(
      await wire((client) => {
        client.addBreadcrumb({ message: 'just a note' })
        client.captureMessage('boom', { tag: 'crumb-default' })
      }),
      'manual'
    )

    expect(crumb).toMatchObject({ category: 'manual', level: 'info' })
    expect(crumb?.data).toEqual({ message: 'just a note' })
  })

  it('data 是调用时刻的快照：之后改对象不影响已入栈的面包屑', async () => {
    const data = { step: 1 }
    const crumb = manual(
      await wire((client) => {
        client.addBreadcrumb({ message: 'snap', category: 'snap', data })
        data.step = 2
        client.captureMessage('boom', { tag: 'crumb-snap' })
      }),
      'snap'
    )

    expect(crumb?.data).toEqual({ step: 1, message: 'snap' })
  })

  it('data 里带抛错 getter 的属性跳过；data 序列化不了时面包屑照常入栈、只是不带 data 的内容', async () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    const [envelope] = await wire((client) => {
      client.addBreadcrumb({
        message: 'hostile',
        category: 'hostile',
        data: withThrowingGetter({ ok: 1 }),
      })
      client.addBreadcrumb({ message: 'circular', category: 'circular', data: circular })
      client.captureMessage('boom', { tag: 'crumb-hostile' })
    })

    expect(manual([envelope], 'hostile')?.data).toEqual({ ok: 1, message: 'hostile' })
    expect(manual([envelope], 'circular')?.data).toEqual({ message: 'circular' })
  })

  it('出口脱敏：message 与 data 里的手机号被遮蔽', async () => {
    const crumb = manual(
      await wire((client) => {
        client.addBreadcrumb({
          message: 'call 13812345678',
          category: 'mask',
          data: { phone: '13812345678' },
        })
        client.captureMessage('boom', { tag: 'crumb-mask' })
      }),
      'mask'
    )

    expect(JSON.stringify(crumb)).not.toContain('13812345678')
    expect(crumb?.data).toEqual({ phone: '[phone]', message: 'call [phone]' })
  })

  it('beforePushBreadcrumb 钩子对手动面包屑同样生效：返回 null 丢弃，返回改写后的条目则用改写后的', async () => {
    const [envelope] = await wire(
      (client) => {
        client.addBreadcrumb({ message: 'drop me', category: 'drop' })
        client.addBreadcrumb({ message: 'keep me', category: 'keep' })
        client.captureMessage('boom', { tag: 'crumb-hook' })
      },
      {
        beforePushBreadcrumb: (_breadcrumb: unknown, crumb: { category?: string }) =>
          crumb.category === 'drop' ? null : { ...crumb, data: 'rewritten' },
      }
    )

    expect(manual([envelope], 'drop')).toBeUndefined()
    expect(manual([envelope], 'keep')?.data).toBe('rewritten')
  })

  it.each([
    ['空串', ''],
    ['空白', '  '],
    ['不是字符串', 42],
  ])('message 是%s：不入栈，并告警', async (_, message) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const [envelope] = await wire((client) => {
      client.addBreadcrumb({ message: message as never, category: 'bad' })
      client.captureMessage('boom', { tag: 'crumb-bad' })
    })

    expect(manual([envelope], 'bad')).toBeUndefined()
    expect(warn).toHaveBeenCalled()
  })

  it('受 maxBreadcrumbs 的环形上限约束：超出丢最早的', async () => {
    const [envelope] = await wire(
      (client) => {
        for (let i = 0; i < 12; i++)
          client.addBreadcrumb({ message: `note ${i}`, category: 'ring' })
        client.captureMessage('boom', { tag: 'crumb-ring' })
      },
      { maxBreadcrumbs: 10 }
    )
    // 栈容量 10：12 条手动面包屑留下 note 2–11，手动上报自己再压一条，留下 note 3–11
    const notes = crumbsOf([envelope]).filter((b) => b.category === 'ring')

    expect(notes.map((b) => b.data.message)).toEqual(
      Array.from({ length: 9 }, (_, i) => `note ${i + 3}`)
    )
  })

  it('默认 client 的便捷入口：addBreadcrumb / setContext / clearContext 落在默认 client 上', async () => {
    const fetchMock = stubFetch()
    const client = getDefaultMonitorClient()
    client.init(baseOptions)
    setContext('via-facade', { step: 1 })
    addBreadcrumb({ message: 'via facade', category: 'facade' })
    client.captureMessage('facade', { tag: 'facade' })
    await expect(client.flush()).resolves.toBe(true)

    const [first] = sentEnvelopes(fetchMock)
    expect(first.context.extra).toEqual({ 'via-facade': { step: 1 } })
    expect(
      crumbsOf([first]).some((b) => b.category === 'facade' && b.data.message === 'via facade')
    ).toBe(true)

    clearContext()
    client.captureMessage('after clear', { tag: 'facade-clear' })
    await expect(client.flush()).resolves.toBe(true)

    const last = sentEnvelopes(fetchMock).at(-1) as WireEnvelope
    expect('extra' in last.context).toBe(false)
  })
})
