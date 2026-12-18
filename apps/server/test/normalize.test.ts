/**
 * normalize 纯函数测试：kind 归一 / 截断兜底 / 服务端指纹 / 二次脱敏兜底
 */
import { describe, it, expect } from 'vitest'
import { LIMITS, PROTOCOL_VERSION, type TransportEnvelope } from '@simple-monitor/protocol'
import { computeFingerprint, fingerprintHash, normalizeEnvelope } from '../src/ingest/normalize'

type FingerprintInput = Parameters<typeof computeFingerprint>[0]

const envelopeFixture = (): TransportEnvelope => ({
  protocolVersion: PROTOCOL_VERSION,
  sentAt: 1759000000000,
  auth: {
    apiKey: 'k1',
    release: 'v1.0.0',
    env: 'production',
    sdk: { name: 'web', version: '0.0.1' },
  },
  session: { sessionId: 's1', trackerId: 't1' },
  context: { page: 'http://x.com/pay', device: { browser: 'chrome' } },
  events: [
    {
      kind: 'error',
      error: {
        type: 'JAVASCRIPT_ERROR',
        message: 'boom at checkout',
        name: 'TypeError',
        viewId: '/checkout/{param}',
        time: 1758999999000,
        stackFrames: [
          { url: 'http://x.com/app.js', func: 'submit', line: 42, column: 7 },
          { url: 'http://x.com/lib.js', func: 'wrap', line: 1, column: 1 },
        ],
      },
      breadcrumbs: [{ type: 'Click', category: 'user', data: '<button>提交</button>' }],
    },
    { kind: 'perf', metrics: [{ name: 'largest-contentful-paint', value: 1234.5 }] },
  ],
})

describe('fingerprintHash / computeFingerprint', () => {
  it('FNV 稳定：同输入同指纹', () => {
    expect(fingerprintHash('a|b|c')).toBe(fingerprintHash('a|b|c'))
    expect(fingerprintHash('a|b|c')).not.toBe(fingerprintHash('a|b|d'))
  })

  it('指纹含首帧位置：同 message 不同位置的错误分开分组', () => {
    const mk = (url: string, line: number) => ({
      type: 'JAVASCRIPT_ERROR',
      message: 'Cannot read property x of undefined',
      stackFrames: [{ url, func: 'f', line, column: 1 }],
    })
    const a = computeFingerprint(mk('app.js', 42) as unknown as FingerprintInput)
    const b = computeFingerprint(mk('app.js', 99) as unknown as FingerprintInput)
    expect(a).not.toBe(b)
  })

  it('无堆栈退化为 type+message 粒度（与 SDK errorId 对齐）', () => {
    const fp = computeFingerprint({ type: 'X', message: 'm' } as unknown as FingerprintInput)
    expect(fp).toBe(fingerprintHash('X|m|'))
  })

  it('已知答案：FNV-1a 32 的标准参数（offset basis 2166136261 / 质数 16777619）——fingerprint 是落库的分组主键，参数漂了会悄悄重排全部历史分组', () => {
    // 期望值由独立的 FNV-1a 32 标准实现算出（按 UTF-16 码元逐个入哈希），不引用被测函数
    expect(fingerprintHash('')).toBe('811c9dc5')
    expect(fingerprintHash('a')).toBe('e40c292c')
    expect(fingerprintHash('a|b|c')).toBe('fa972447')
    expect(fingerprintHash('提交')).toBe('7bb6fc31')
  })

  it('自定义分组键（D-09）：message / 堆栈不同的错误带同一个 fingerprint 归为一组；与自动指纹互不相撞', () => {
    const custom = (message: string, fingerprint: string): string =>
      computeFingerprint({
        type: 'JAVASCRIPT_ERROR',
        message,
        fingerprint,
      } as unknown as FingerprintInput)
    expect(custom('a', 'pay-failed')).toBe(custom('b', 'pay-failed'))
    expect(custom('a', 'pay-failed')).not.toBe(custom('a', 'other'))
    // 自定义键与「type + message + 首帧」算出来的指纹不在一个取值空间：同一个词各算各的
    const plain = computeFingerprint({
      type: 'X',
      message: 'custom|pay-failed',
    } as unknown as FingerprintInput)
    expect(custom('a', 'pay-failed')).not.toBe(plain)
  })

  it('定位帧取第一个业务帧（E-04）：库里抛出的错误按调用它的业务位置归组', () => {
    const mk = (frames: Array<{ url: string; inApp?: boolean }>) => ({
      type: 'JAVASCRIPT_ERROR',
      message: 'Request failed with status code 500',
      stackFrames: frames.map((f) => ({ ...f, func: 'f', line: 10, column: 1 })),
    })
    const lib = { url: '/node_modules/axios/lib/core/Axios.js', inApp: false }
    // 两个错误的非业务帧完全相同、第一个业务帧不同：分开分组
    const pay = computeFingerprint(
      mk([lib, { url: '/src/pay.js', inApp: true }]) as unknown as FingerprintInput
    )
    const refund = computeFingerprint(
      mk([lib, { url: '/src/refund.js', inApp: true }]) as unknown as FingerprintInput
    )
    expect(pay).not.toBe(refund)
    // 非业务帧怎么变都不影响分组：定位帧是业务帧
    const otherLib = { url: '/node_modules/other/lib.js', inApp: false }
    const payAgain = computeFingerprint(
      mk([otherLib, { url: '/src/pay.js', inApp: true }]) as unknown as FingerprintInput
    )
    expect(payAgain).toBe(pay)
  })

  it('定位帧的回落：帧都没带标记（旧版 SDK）或都不是业务代码时取首帧', () => {
    const mk = (frames: Array<{ url: string; inApp?: boolean }>) => ({
      type: 'JAVASCRIPT_ERROR',
      message: 'm',
      stackFrames: frames.map((f) => ({ ...f, func: 'f', line: 10, column: 1 })),
    })
    const at = (url: string): string => fingerprintHash(`JAVASCRIPT_ERROR|m|${url}:10:1`)
    // 旧版 SDK：首帧照旧
    expect(
      computeFingerprint(
        mk([{ url: '/lib.js' }, { url: '/app.js' }]) as unknown as FingerprintInput
      )
    ).toBe(at('/lib.js'))
    // 整条栈都不是业务代码：仍取首帧，分组有稳定的落点
    expect(
      computeFingerprint(
        mk([
          { url: '/lib.js', inApp: false },
          { url: '/app.js', inApp: false },
        ]) as unknown as FingerprintInput
      )
    ).toBe(at('/lib.js'))
    // 没带标记的帧排在业务帧后面时，业务帧优先
    expect(
      computeFingerprint(
        mk([{ url: '/lib.js' }, { url: '/app.js', inApp: true }]) as unknown as FingerprintInput
      )
    ).toBe(at('/app.js'))
    // 没带标记的帧排在非业务帧后面时，取没带标记的那一帧（而不是首帧）
    expect(
      computeFingerprint(
        mk([{ url: '/lib.js', inApp: false }, { url: '/app.js' }]) as unknown as FingerprintInput
      )
    ).toBe(at('/app.js'))
  })

  it('归一化后帧上的 inApp 保留（外层与错误链），落库与查询拿得到', () => {
    const envelope = envelopeFixture()
    const [event] = envelope.events
    if (event.kind !== 'error') throw new Error('夹具的第一个事件应是 error')
    event.error.stackFrames = [
      { url: 'http://x.com/node_modules/lib.js', func: 'a', line: 1, column: 1, inApp: false },
      { url: 'http://x.com/app.js', func: 'b', line: 2, column: 2, inApp: true },
    ]
    event.error.causes = [
      {
        message: 'inner',
        stackFrames: [{ url: 'http://x.com/c.js', func: 'c', line: 1, column: 1, inApp: true }],
      },
    ]
    const { events } = normalizeEnvelope(envelope)
    const errorEvent = events.find((e) => e.kind === 'error')!
    expect(errorEvent.error?.stackFrames.map((f) => f.inApp)).toEqual([false, true])
    expect(errorEvent.error?.causes?.[0].stackFrames[0].inApp).toBe(true)
  })
})

describe('normalizeEnvelope', () => {
  it('error 事件投影：指纹/面包屑/设备/会话维度齐全', () => {
    const { events, rejected } = normalizeEnvelope(envelopeFixture())
    expect(rejected).toBe(0)
    const errorEvent = events.find((e) => e.kind === 'error')!
    expect(errorEvent.apikey).toBe('k1')
    expect(errorEvent.release).toBe('v1.0.0')
    expect(errorEvent.sessionId).toBe('s1')
    expect(errorEvent.viewId).toBe('/checkout/{param}')
    expect(errorEvent.error?.fingerprint).toBeTruthy()
    expect(errorEvent.error?.stackFrames).toHaveLength(2)
    expect(errorEvent.breadcrumbs?.[0].data).toBe('<button>提交</button>')
    expect(errorEvent.device).toEqual({ browser: 'chrome' })
  })

  it('perf 指标逐条落库（一行一指标）', () => {
    const { events } = normalizeEnvelope(envelopeFixture())
    const perfs = events.filter((e) => e.kind === 'perf')
    expect(perfs).toHaveLength(1)
    expect(perfs[0].type).toBe('largest-contentful-paint')
    expect(perfs[0].perf?.[0].value).toBe(1234.5)
  })

  it('perf 事件的事件级 viewId 落到每条指标上；没带时不回落到信封级（D-04）', () => {
    // 信封级 viewId 是发送时刻的视图：SPA 里通常已经是最后一个路由，不能当采集时刻的视图用
    const env = envelopeFixture()
    env.context.viewId = '/last'
    env.events = [
      {
        kind: 'perf',
        viewId: '/home',
        metrics: [{ name: 'largest-contentful-paint', value: 900 }],
      },
      { kind: 'perf', metrics: [{ name: 'fps', value: 60 }] },
    ]

    const { events } = normalizeEnvelope(env)

    expect(events.map((e) => [e.type, e.viewId])).toEqual([
      ['largest-contentful-paint', '/home'],
      ['fps', undefined],
    ])
    expect('viewId' in events[1]).toBe(true) // 键在、值是 undefined（NormalizedEvent 的固定形状）
  })

  it('超长 message 截断到 1KB（服务端兜底）', () => {
    const env = envelopeFixture()
    const errorEvent = env.events[0] as Extract<(typeof env.events)[number], { kind: 'error' }>
    errorEvent.error.message = 'x'.repeat(5000)
    const { events } = normalizeEnvelope(env)
    expect(events[0].error?.message.length).toBe(1024)
  })

  it('replay 事件暂不落明细（计数 rejected）', () => {
    const env = envelopeFixture()
    env.events = [{ kind: 'replay', rrweb: { events: [] }, reason: 'error' }]
    const { events, rejected } = normalizeEnvelope(env)
    expect(events).toHaveLength(0)
    expect(rejected).toBe(1)
  })
})

describe('二次脱敏兜底（§3.3 P0：不信任 SDK 出口，落库前统一遮蔽）', () => {
  it('行为/API/perf 明细：敏感原值全通道无残留，标识键与数值保留', () => {
    const env = envelopeFixture()
    env.events = [
      {
        kind: 'behavior',
        behavior: {
          behaviorType: 'page_view',
          url: '/pay?token=secret9&phone=13812345678',
          utmSource: 'nl',
        },
      },
      {
        kind: 'behavior',
        behavior: {
          behaviorType: 'track',
          name: 'submit_order',
          props: { phone: '13812345678', jwt: 'Bearer eyJhbGciOiJIUzI1NiJ9.abc.def' },
          from: 'declarative',
        },
      },
      {
        kind: 'api',
        api: {
          method: 'GET',
          url: 'https://api.x.com/orders/1?token=secret9',
          status: 200,
          durationMs: 33,
          traceId: '1234567890abcdef1234567890abcdef',
        },
      },
      {
        kind: 'perf',
        metrics: [
          { name: 'navigation-timing', value: 2100, detail: { note: 'phone 13812345678' } },
        ],
      },
    ]
    const { events, rejected } = normalizeEnvelope(env)
    expect(rejected).toBe(0)
    const s = JSON.stringify(events)
    expect(s).not.toContain('13812345678')
    expect(s).not.toContain('secret9')
    expect(s).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(s).toContain('[phone]')
    const apiEvent = events.find((e) => e.kind === 'api')!
    expect((apiEvent.api as Record<string, unknown>).traceId).toBe(
      '1234567890abcdef1234567890abcdef'
    )
    expect((apiEvent.api as Record<string, unknown>).url).toBe('https://api.x.com/orders/1')
    const perfEvent = events.find((e) => e.kind === 'perf')!
    expect(perfEvent.perf?.[0].value).toBe(2100)
  })

  it('PV url 保留 hash 路由（C-18）：剥掉路径 query 与路由自己的 query，页内锚点不保留', () => {
    const env = envelopeFixture()
    env.events = [
      {
        kind: 'behavior',
        behavior: { behaviorType: 'page_view', url: '/app?uid=7#/list?token=secret9' },
      },
      { kind: 'behavior', behavior: { behaviorType: 'page_view', url: '/doc#section-2' } },
    ]
    const { events } = normalizeEnvelope(env)

    // SDK 出口已经保留 hash 路由；服务端若仍用 stripUrlQuery，入库时又会把 /#/list 削成 /，
    // hash 路由的各个页面在聚合里重新并成一个
    const urls = events
      .filter((e) => e.kind === 'behavior')
      .map((e) => (e.behavior as Record<string, unknown>)?.url)
    expect(urls).toEqual(['/app#/list', '/doc'])
    expect(JSON.stringify(events)).not.toContain('secret9')
  })

  it('旧版 SDK 的 error 载荷（未脱敏）：message/帧/面包屑/http 落库前遮蔽，指纹基于脱敏文本', () => {
    const env = envelopeFixture()
    const rawError = (env.events[0] as { error: Record<string, unknown> }).error
    rawError.message = 'login failed: token=abc123 phone 13812345678'
    rawError.stackFrames = [
      { url: 'http://x.com/app.js?token=secret9', func: 'submit', line: 42, column: 7 },
    ]
    rawError.http = {
      method: 'POST',
      url: 'http://api.x.com/login?token=secret9',
      status: 401,
      traceId: 't-1234567890',
    }
    ;(env.events[0] as { breadcrumbs: Array<Record<string, unknown>> }).breadcrumbs = [
      { type: 'Console', category: 'debug', data: { pwd: 'hunter2' } },
    ]
    const { events } = normalizeEnvelope(env)
    const errorEvent = events.find((e) => e.kind === 'error')!
    const s = JSON.stringify(errorEvent)
    expect(s).not.toContain('abc123')
    expect(s).not.toContain('13812345678')
    expect(s).not.toContain('secret9')
    expect(s).not.toContain('hunter2')
    expect(errorEvent.error?.message).toContain('[credential]')
    // 标识键保留（10 位数字段不被数字串规则咬掉）
    expect(errorEvent.error?.http?.traceId).toBe('t-1234567890')
    // 指纹基于脱敏后文本计算（跨 SDK 版本分组稳定）
    expect(errorEvent.error?.fingerprint).toBe(
      computeFingerprint({
        type: 'JAVASCRIPT_ERROR',
        message: errorEvent.error!.message,
        stackFrames: errorEvent.error!.stackFrames,
      } as unknown as FingerprintInput)
    )
  })
})

describe('协议加性扩展的保留（H-02 / H-03 / H-06）', () => {
  it('error 的 mechanism / handled 落到归一化事件上', () => {
    const env = envelopeFixture()
    const rawError = (env.events[0] as { error: Record<string, unknown> }).error
    rawError.mechanism = 'onerror'
    rawError.handled = false

    const errorEvent = normalizeEnvelope(env).events[0]
    expect(errorEvent.error?.mechanism).toBe('onerror')
    expect(errorEvent.error?.handled).toBe(false)
  })

  it('context.sampleRates / context.dropped 原样保留在归一化结果里；没带时不带', () => {
    const env = envelopeFixture()
    const sampleRates = { sampleRate: 0.5, apiSampleRate: 0.1, trackSampleRate: 1 }
    const dropped = [{ kind: 'error', reason: 'dedup', count: 3 }]
    env.context.sampleRates = sampleRates
    env.context.dropped = dropped

    const result = normalizeEnvelope(env)
    expect(result.sampleRates).toEqual(sampleRates)
    expect(result.dropped).toEqual(dropped)

    const bare = normalizeEnvelope(envelopeFixture())
    expect('sampleRates' in bare).toBe(false)
    expect('dropped' in bare).toBe(false)
  })

  it('error.causes 保留并脱敏（D-01）；没带时不带', () => {
    const env = envelopeFixture()
    const rawError = (env.events[0] as { error: Record<string, unknown> }).error
    rawError.causes = [
      {
        message: 'phone 13812345678',
        name: 'TypeError',
        stackFrames: [{ url: 'http://x.com/a.js?token=secret9', func: 'f', line: 1, column: 2 }],
      },
    ]

    const errorEvent = normalizeEnvelope(env).events[0]
    const causes = errorEvent.error?.causes
    const s = JSON.stringify(causes)
    expect(s).not.toContain('13812345678')
    expect(s).not.toContain('secret9')
    expect(causes).toHaveLength(1)
    expect(causes![0].name).toBe('TypeError')
    expect(causes![0].stackFrames[0]).toMatchObject({ func: 'f', line: 1, column: 2 })

    expect('causes' in normalizeEnvelope(envelopeFixture()).events[0].error!).toBe(false)
  })

  it('手动上下文：error.extra / tags 保留并二次脱敏；自定义 fingerprint 改写分组指纹并留下原值；context.extra 保留（D-09 / E-03）', () => {
    const env = envelopeFixture()
    const rawError = (env.events[0] as { error: Record<string, unknown> }).error
    rawError.extra = { phone: '13812345678', token: 'secret9', orderId: 1 }
    rawError.tags = { contact: '13812345678', plan: 'pro' }
    // SDK 出口对 fingerprint 键不脱敏（它当标识键处理）：服务端这一道是唯一防线
    rawError.fingerprint = 'pay-13812345678'
    env.context.extra = { checkout: { step: 2, phone: '13812345678' } }

    const result = normalizeEnvelope(env)
    const error = result.events[0].error!
    expect(JSON.stringify(error)).not.toContain('13812345678')
    expect(JSON.stringify(error)).not.toContain('secret9')
    expect(error.extra).toEqual({ phone: '[phone]', token: '[credential]', orderId: 1 })
    expect(error.tags).toEqual({ contact: '[phone]', plan: 'pro' })
    expect(error.customFingerprint).toBe('pay-[phone]')
    expect(error.fingerprint).toBe(fingerprintHash('custom|pay-[phone]'))
    expect(JSON.stringify(result.extra)).not.toContain('13812345678')
    expect(result.extra).toEqual({ checkout: { step: 2, phone: '[phone]' } })

    // 没带时不留键；没带自定义指纹时分组指纹不变
    const plain = normalizeEnvelope(envelopeFixture())
    const plainError = plain.events[0].error!
    expect('extra' in plainError).toBe(false)
    expect('tags' in plainError).toBe(false)
    expect('customFingerprint' in plainError).toBe(false)
    expect(plainError.fingerprint).toBe(
      fingerprintHash('JAVASCRIPT_ERROR|boom at checkout|http://x.com/app.js:42:7')
    )
    expect('extra' in plain).toBe(false)
  })

  it('手动上下文的兜底（不信任 SDK 出口）：键数、标签个数、长度按 LIMITS 截，体积超限整个不带', () => {
    const env = envelopeFixture()
    const rawError = (env.events[0] as { error: Record<string, unknown> }).error
    rawError.extra = Object.fromEntries(
      Array.from({ length: LIMITS.extraKeys + 8 }, (_, i) => [`k${i}`, i])
    )
    rawError.tags = Object.fromEntries(
      Array.from({ length: LIMITS.maxEventTags + 8 }, (_, i) =>
        i === 0 ? ['t'.repeat(80), 'v'.repeat(200)] : [`t${i}`, 'v']
      )
    )
    rawError.fingerprint = 'f'.repeat(LIMITS.fingerprint + 20)
    env.context.extra = {
      wide: Object.fromEntries(
        Array.from({ length: LIMITS.extraKeys + 8 }, (_, i) => [`k${i}`, i])
      ),
      huge: { blob: 'x'.repeat(LIMITS.extraBytes + 1) },
      ok: { step: 2 },
    }

    const error = normalizeEnvelope(env).events[0].error!
    expect(Object.keys(error.extra!)).toHaveLength(LIMITS.extraKeys)
    expect(Object.keys(error.tags!)).toEqual([
      't'.repeat(64),
      ...Array.from({ length: LIMITS.maxEventTags - 1 }, (_, i) => `t${i + 1}`),
    ])
    expect(error.tags!['t'.repeat(64)]).toBe('v'.repeat(128))
    expect(error.customFingerprint).toHaveLength(LIMITS.fingerprint)
    // 命名上下文逐个过限值：超键数的截断，超体积的整个名字不带，合规的原样
    expect(normalizeEnvelope(env).extra).toEqual({
      wide: Object.fromEntries(Array.from({ length: LIMITS.extraKeys }, (_, i) => [`k${i}`, i])),
      ok: { step: 2 },
    })

    const huge = envelopeFixture()
    ;(huge.events[0] as { error: Record<string, unknown> }).error.extra = {
      blob: 'x'.repeat(LIMITS.extraBytes + 1),
    }
    expect('extra' in normalizeEnvelope(huge).events[0].error!).toBe(false)
  })
})
