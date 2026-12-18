/* eslint-disable @typescript-eslint/no-explicit-any -- 测试构造协议信封的脏数据场景豁免 */
import { describe, it, expect } from 'vitest'
import {
  PROTOCOL_VERSION,
  LIMITS,
  KNOWN_ERROR_TYPES,
  KNOWN_METRIC_NAMES,
  TransportEnvelopeSchema,
  validateEnvelope,
  isErrorEvent,
  isPerfEvent,
  type TransportEnvelope,
} from '../../packages/protocol/src'

/** 构造一份合法信封（测试工厂，字段与 docs/SPEC.md 协议 schema 一一对应） */
const validEnvelope = (): TransportEnvelope => ({
  protocolVersion: PROTOCOL_VERSION,
  sentAt: 1759000000000,
  auth: {
    apiKey: 'test-key',
    release: 'v1.0.0',
    env: 'production',
    sdk: { name: '@simple-monitor/web', version: '0.0.1' },
  },
  session: { sessionId: 'sess-1', trackerId: 'track-1' },
  context: { page: 'http://x.com/detail/{param}', viewId: '/detail' },
  events: [
    {
      kind: 'error',
      error: {
        type: 'JAVASCRIPT_ERROR',
        message: 'boom',
        name: 'Error',
        level: 'Normal',
        time: 1759000000000,
        page: 'http://x.com/detail/{param}',
        stackFrames: [{ url: 'http://x.com/app.js', func: 'doThing', line: 10, column: 20 }],
        errorId: 12345,
        http: { method: 'GET', url: 'http://x.com/api/1', status: 500, elapsedTime: 120 },
      },
      breadcrumbs: [{ type: 'click', category: 'user', data: '<button>提交</button>', time: 1 }],
    },
  ],
})

describe('protocol v1（M0 契约）', () => {
  it('协议版本为 1，LIMITS 与 docs/SPEC.md 规格一致', () => {
    expect(PROTOCOL_VERSION).toBe(1)
    expect(LIMITS.message).toBe(1024)
    expect(LIMITS.httpBody).toBe(2048)
    expect(LIMITS.breadcrumbData).toBe(512)
    expect(LIMITS.maxStackFrames).toBe(50)
    expect(LIMITS.maxBreadcrumbs).toBe(50)
    expect(LIMITS.maxMetricsPerEvent).toBe(200)
    expect(LIMITS.maxEventsPerEnvelope).toBe(100)
  })

  it('KNOWN_ERROR_TYPES 记录 FETCH_ERROR 的 wire 值是 HTTP_ERROR（历史命名坑）', () => {
    expect(KNOWN_ERROR_TYPES).toContain('HTTP_ERROR')
  })

  it('合法信封：error 事件（含堆栈/面包屑/http 上下文）通过校验', () => {
    expect(TransportEnvelopeSchema.safeParse(validEnvelope()).success).toBe(true)
  })

  it('合法信封：perf 事件（value 一律 number + detail 富信息平级）通过校验', () => {
    const envelope = validEnvelope()
    envelope.events = [
      {
        kind: 'perf',
        metrics: [
          { name: 'largest-contentful-paint', value: 1234.56, unit: 'ms', score: 0.87 },
          // 红线回归位：INP 的交互明细放 detail，而不是混进 value
          {
            name: 'interaction-to-next-paint',
            value: 88,
            unit: 'ms',
            detail: { eventName: 'click' },
          },
        ],
      },
    ]
    const result = TransportEnvelopeSchema.safeParse(envelope)
    expect(result.success).toBe(true)
  })

  it('合法信封：replay 事件（rrweb 占位）通过校验', () => {
    const envelope = validEnvelope()
    envelope.events = [{ kind: 'replay', rrweb: { events: [{ type: 2 }] }, reason: 'error' }]
    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(true)
  })

  it('红线：perf metric 的 value 为字符串/对象时拒绝（§3.1 类型不一问题在 schema 层终结）', () => {
    const envelope = validEnvelope()
    envelope.events = [{ kind: 'perf', metrics: [{ name: 'x', value: '88' } as any] }]
    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(false)

    envelope.events = [{ kind: 'perf', metrics: [{ name: 'x', value: { duration: 88 } } as any] }]
    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(false)
  })

  it('拒绝：protocolVersion 错误 / apiKey 为空 / events 为空 / 未知 kind / 缺 session', () => {
    expect(
      TransportEnvelopeSchema.safeParse({ ...validEnvelope(), protocolVersion: 2 }).success
    ).toBe(false)
    expect(
      TransportEnvelopeSchema.safeParse({
        ...validEnvelope(),
        auth: { ...validEnvelope().auth, apiKey: '' },
      }).success
    ).toBe(false)
    expect(TransportEnvelopeSchema.safeParse({ ...validEnvelope(), events: [] }).success).toBe(
      false
    )
    expect(
      TransportEnvelopeSchema.safeParse({ ...validEnvelope(), events: [{ kind: 'track' } as any] })
        .success
    ).toBe(false)
    const noSession = { ...validEnvelope() } as any
    delete noSession.session
    expect(TransportEnvelopeSchema.safeParse(noSession).success).toBe(false)
  })

  it('拒绝：结构超限（面包屑 > 50 / 事件 > 100 / 指标 > 200）', () => {
    const manyBreadcrumbs = Array.from({ length: LIMITS.maxBreadcrumbs + 1 }, (_, i) => ({
      type: 'click',
      data: i,
    }))
    expect(
      TransportEnvelopeSchema.safeParse({
        ...validEnvelope(),
        events: [
          { kind: 'error', error: validEnvelope().events[0] as any, breadcrumbs: manyBreadcrumbs },
        ],
      }).success
    ).toBe(false)

    const manyEvents = Array.from({ length: LIMITS.maxEventsPerEnvelope + 1 }, () => ({
      kind: 'perf',
      metrics: [{ name: 'fps', value: 60 }],
    }))
    expect(
      TransportEnvelopeSchema.safeParse({ ...validEnvelope(), events: manyEvents }).success
    ).toBe(false)

    const manyMetrics = Array.from({ length: LIMITS.maxMetricsPerEvent + 1 }, () => ({
      name: 'fps',
      value: 60,
    }))
    expect(
      TransportEnvelopeSchema.safeParse({
        ...validEnvelope(),
        events: [{ kind: 'perf', metrics: manyMetrics }],
      }).success
    ).toBe(false)
  })

  it('validateEnvelope 返回 safeParse 结果，不抛错', () => {
    expect(validateEnvelope(validEnvelope()).success).toBe(true)
    expect(validateEnvelope({ nope: true }).success).toBe(false)
  })

  it('类型守卫：isErrorEvent / isPerfEvent', () => {
    const envelope = validEnvelope()
    envelope.events = [
      { kind: 'error', error: { type: 'JAVASCRIPT_ERROR', message: 'm' } },
      { kind: 'perf', metrics: [{ name: 'fps', value: 60 }] },
    ]
    const [e1, e2] = TransportEnvelopeSchema.parse(envelope).events
    expect(isErrorEvent(e1)).toBe(true)
    expect(isPerfEvent(e2)).toBe(true)
    expect(isErrorEvent(e2)).toBe(false)
  })
})

describe('protocol v1.1 行为域（M7 ADR-8 加性扩展）', () => {
  const base = () => ({
    protocolVersion: PROTOCOL_VERSION,
    sentAt: Date.now(),
    auth: { apiKey: 'k', sdk: { name: 'web', version: '0.0.1' } },
    session: { sessionId: 's', trackerId: 't' },
    context: { page: 'http://x/orders' },
  })

  it('kind behavior：四类 behaviorType 全部通过', () => {
    const envelope = {
      ...base(),
      events: [
        {
          kind: 'behavior',
          behavior: { behaviorType: 'page_view', url: '/orders', loadType: 'navigate' },
        },
        {
          kind: 'behavior',
          behavior: { behaviorType: 'page_dwell', activeMs: 5200, startTime: 1, endTime: 5201 },
        },
        {
          kind: 'behavior',
          behavior: {
            behaviorType: 'expose',
            name: 'pay-btn',
            selector: '[data-expose="pay-btn"]',
            dwellMs: 500,
          },
        },
        {
          kind: 'behavior',
          behavior: {
            behaviorType: 'track',
            name: 'pay_click',
            from: 'declarative',
            props: { amount: 100 },
          },
        },
      ],
    }
    const r = validateEnvelope(envelope)
    expect(r.success).toBe(true)
    expect(r.success && r.data.events).toHaveLength(4)
  })

  it('kind behavior：click（全埋点点击，D-05）是加性分支，selector / text / href 可省', () => {
    const r = validateEnvelope({
      ...base(),
      events: [
        {
          kind: 'behavior',
          behavior: {
            behaviorType: 'click',
            selector: '#buy',
            tagName: 'button',
            text: '购买',
            href: '/order#/list',
          },
        },
        { kind: 'behavior', behavior: { behaviorType: 'click', tagName: 'a' } },
      ],
    })
    expect(r.success).toBe(true)
    expect(r.success && r.data.events).toHaveLength(2)
  })

  it('kind behavior：click 的 selector / href 超长被拒（LIMITS.behaviorName，与 expose 同规则）', () => {
    const tooLong = (field: string): ReturnType<typeof validateEnvelope> =>
      validateEnvelope({
        ...base(),
        events: [
          {
            kind: 'behavior',
            behavior: { behaviorType: 'click', tagName: 'button', [field]: '#'.repeat(200) },
          },
        ],
      })
    expect(tooLong('selector').success).toBe(false)
    expect(tooLong('href').success).toBe(false)
  })

  it('kind api：成功请求明细通过；behavior 名超长被拒（LIMITS）', () => {
    expect(
      validateEnvelope({
        ...base(),
        events: [
          {
            kind: 'api',
            api: { method: 'POST', url: '/api/orders', status: 201, durationMs: 45, slow: false },
          },
        ],
      }).success
    ).toBe(true)
    expect(
      validateEnvelope({
        ...base(),
        events: [
          {
            kind: 'behavior',
            behavior: { behaviorType: 'track', name: 'x'.repeat(200), from: 'api' },
          },
        ],
      }).success
    ).toBe(false)
  })

  it('behavior track props 键数超限被拒（LIMITS.trackPropsKeys）', () => {
    const props = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, i]))
    expect(
      validateEnvelope({
        ...base(),
        events: [
          { kind: 'behavior', behavior: { behaviorType: 'track', name: 'x', from: 'api', props } },
        ],
      }).success
    ).toBe(false)
  })
})

describe('protocol v1 加性扩展：丢弃账本 / 采样率 / 捕获机制（H-02 / H-03 / H-06）', () => {
  const contextOf = (envelope: TransportEnvelope): Record<string, unknown> =>
    envelope.context as unknown as Record<string, unknown>
  const errorOf = (envelope: TransportEnvelope): Record<string, unknown> =>
    (envelope.events[0] as unknown as { error: Record<string, unknown> }).error

  it('没带新字段的信封（旧版 SDK）照常通过，解析后也不凭空长出来', () => {
    const parsed = TransportEnvelopeSchema.parse(validEnvelope())
    expect('dropped' in parsed.context).toBe(false)
    expect('sampleRates' in parsed.context).toBe(false)
    expect('mechanism' in errorOf(parsed)).toBe(false)
    expect('handled' in errorOf(parsed)).toBe(false)
  })

  it('context.dropped 通过校验且解析后保留（H-02）', () => {
    const envelope = validEnvelope()
    const dropped = [{ kind: 'error', reason: 'dedup', count: 3 }]
    contextOf(envelope).dropped = dropped

    expect(TransportEnvelopeSchema.parse(envelope).context.dropped).toEqual(dropped)
  })

  it('dropped 是结构约束：条数超过 LIMITS.maxDropEntries / 计数为负 / 缺 reason 都拒收', () => {
    expect(LIMITS.maxDropEntries).toBe(64)
    const withDropped = (dropped: unknown[]): boolean =>
      TransportEnvelopeSchema.safeParse({
        ...validEnvelope(),
        context: { ...validEnvelope().context, dropped },
      }).success

    const full = Array.from({ length: LIMITS.maxDropEntries }, (_, i) => ({
      kind: 'error',
      reason: `r${i}`,
      count: 1,
    }))
    expect(withDropped(full)).toBe(true)
    expect(withDropped([...full, { kind: 'error', reason: 'one too many', count: 1 }])).toBe(false)
    expect(withDropped([{ kind: 'error', reason: 'dedup', count: -1 }])).toBe(false)
    expect(withDropped([{ kind: 'error', count: 1 }])).toBe(false)
  })

  it('kind / reason 是开放 string：没见过的取值照收（新增取值不升版本）', () => {
    const envelope = validEnvelope()
    contextOf(envelope).dropped = [{ kind: 'brand-new-kind', reason: 'brand-new-reason', count: 1 }]

    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(true)
  })

  it('context.sampleRates 解析后保留；越界与 null 拒收（H-03）', () => {
    const envelope = validEnvelope()
    const sampleRates = { sampleRate: 0.5, apiSampleRate: 0.1, trackSampleRate: 1 }
    contextOf(envelope).sampleRates = sampleRates
    expect(TransportEnvelopeSchema.parse(envelope).context.sampleRates).toEqual(sampleRates)

    const withRates = (rates: unknown): boolean =>
      TransportEnvelopeSchema.safeParse({
        ...validEnvelope(),
        context: { ...validEnvelope().context, sampleRates: rates },
      }).success
    expect(withRates({ sampleRate: 0 })).toBe(true)
    expect(withRates({ trackSampleRate: 1 })).toBe(true)
    // NaN 序列化后的形态：SDK 侧保证不写，接收端不能把它当成 0 放过去
    expect(withRates({ sampleRate: null })).toBe(false)
    expect(withRates({ sampleRate: 1.5 })).toBe(false)
    expect(withRates({ apiSampleRate: -0.1 })).toBe(false)
  })

  it('error.mechanism / error.handled 解析后保留；handled 只收布尔，mechanism 是开放 string（H-06）', () => {
    const envelope = validEnvelope()
    errorOf(envelope).mechanism = 'onerror'
    errorOf(envelope).handled = false
    const parsed = TransportEnvelopeSchema.parse(envelope)
    expect(errorOf(parsed).mechanism).toBe('onerror')
    expect(errorOf(parsed).handled).toBe(false)

    errorOf(envelope).mechanism = 'brand-new-mechanism'
    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(true)
    // 开放的是取值，不是类型
    errorOf(envelope).mechanism = 42
    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(false)
    errorOf(envelope).mechanism = 'onerror'

    errorOf(envelope).handled = 'true' as unknown as boolean
    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(false)
  })

  it('stackFrames[].inApp 解析后保留（外层与错误链都带）；只收布尔；没带时不留键（E-04）', () => {
    const envelope = validEnvelope()
    errorOf(envelope).stackFrames = [
      { url: 'http://x.com/node_modules/a.js', func: 'f', line: 1, column: 2, inApp: false },
      { url: 'http://x.com/app.js', func: 'g', line: 3, column: 4, inApp: true },
    ]
    errorOf(envelope).causes = [
      {
        message: 'inner',
        stackFrames: [{ url: 'http://x.com/c.js', func: 'h', line: 1, column: 1, inApp: true }],
      },
    ]
    const parsed = errorOf(TransportEnvelopeSchema.parse(envelope))
    expect(parsed.stackFrames.map((f) => f.inApp)).toEqual([false, true])
    expect(parsed.causes?.[0].stackFrames?.[0].inApp).toBe(true)

    // 开放的是带不带，不是类型
    errorOf(envelope).stackFrames[0].inApp = 'true' as unknown as boolean
    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(false)
    delete errorOf(envelope).stackFrames[0].inApp
    expect('inApp' in errorOf(TransportEnvelopeSchema.parse(envelope)).stackFrames[0]).toBe(false)
  })

  it('error.causes 解析后保留；超过 LIMITS.maxErrorCauses 层 / 缺 message 拒收（D-01）', () => {
    expect(LIMITS.maxErrorCauses).toBe(5)
    const envelope = validEnvelope()
    const causes = [
      {
        message: 'a',
        name: 'Error',
        stackFrames: [{ url: 'http://x.com/a.js', func: 'f', line: 1, column: 2 }],
      },
    ]
    errorOf(envelope).causes = causes
    expect(errorOf(TransportEnvelopeSchema.parse(envelope)).causes).toEqual(causes)

    const withCauses = (c: unknown): boolean =>
      TransportEnvelopeSchema.safeParse({
        ...validEnvelope(),
        events: [{ kind: 'error', error: { type: 'JAVASCRIPT_ERROR', message: 'b', causes: c } }],
      }).success
    expect(withCauses(Array.from({ length: 5 }, (_, i) => ({ message: `m${i}` })))).toBe(true)
    expect(withCauses(Array.from({ length: 6 }, (_, i) => ({ message: `m${i}` })))).toBe(false)
    expect(withCauses([{ name: 'Error' }])).toBe(false)
  })

  it('手动上下文的加性字段解析后保留，没带时不留键；形状不对拒收（D-09 / E-03）', () => {
    const envelope = validEnvelope()
    errorOf(envelope).extra = { orderId: 1, nested: { ok: true } }
    errorOf(envelope).tags = { plan: 'pro' }
    errorOf(envelope).fingerprint = 'pay-failed'
    envelope.context.extra = { checkout: { step: 2 } }
    const parsed = TransportEnvelopeSchema.parse(envelope)

    expect(errorOf(parsed).extra).toEqual({ orderId: 1, nested: { ok: true } })
    expect(errorOf(parsed).tags).toEqual({ plan: 'pro' })
    expect(errorOf(parsed).fingerprint).toBe('pay-failed')
    expect(parsed.context.extra).toEqual({ checkout: { step: 2 } })

    const bare = TransportEnvelopeSchema.parse(validEnvelope())
    expect('extra' in bare.context).toBe(false)
    expect('extra' in errorOf(bare)).toBe(false)
    expect('tags' in errorOf(bare)).toBe(false)
    expect('fingerprint' in errorOf(bare)).toBe(false)

    const withError = (error: Record<string, unknown>): boolean =>
      TransportEnvelopeSchema.safeParse({
        ...validEnvelope(),
        events: [{ kind: 'error', error: { type: 'JAVASCRIPT_ERROR', message: 'b', ...error } }],
      }).success
    expect(withError({ extra: 'oops' })).toBe(false)
    expect(withError({ extra: [1, 2] })).toBe(false)
    expect(withError({ tags: { plan: 1 } })).toBe(false)
    expect(withError({ fingerprint: 42 })).toBe(false)

    const withContext = (context: unknown): boolean =>
      TransportEnvelopeSchema.safeParse({ ...validEnvelope(), context }).success
    expect(withContext({ page: '/', extra: 'oops' })).toBe(false)
    expect(withContext({ page: '/', extra: { checkout: 'oops' } })).toBe(false)
  })

  it('键数是语义约束、不进 schema：超限的信封照收，由两端各自截断（整包拒收会连坐同批事件）', () => {
    const wide = Object.fromEntries(
      Array.from({ length: LIMITS.extraKeys + 1 }, (_, i) => [`k${i}`, i])
    )
    const envelope = validEnvelope()
    errorOf(envelope).extra = wide
    errorOf(envelope).tags = Object.fromEntries(
      Array.from({ length: LIMITS.maxEventTags + 1 }, (_, i) => [`t${i}`, 'v'])
    )
    envelope.context.extra = Object.fromEntries(
      Array.from({ length: LIMITS.maxContextEntries + 1 }, (_, i) => [`c${i}`, wide])
    )

    const parsed = TransportEnvelopeSchema.parse(envelope)
    expect(Object.keys(errorOf(parsed).extra ?? {})).toHaveLength(LIMITS.extraKeys + 1)
    expect(Object.keys(parsed.context.extra ?? {})).toHaveLength(LIMITS.maxContextEntries + 1)
  })

  it('手动上下文的限值钉在 SPEC §3.3 的数字上（改这里要同时改 SPEC）', () => {
    expect(LIMITS.extraKeys).toBe(32)
    expect(LIMITS.extraBytes).toBe(2048)
    expect(LIMITS.maxContextEntries).toBe(8)
    expect(LIMITS.maxEventTags).toBe(20)
    expect(LIMITS.fingerprint).toBe(128)
  })
})

describe('protocol v1 加性扩展：性能归因与软导航（D-02 / D-03 / D-04）', () => {
  it('perf 事件的 viewId 解析后保留；没带时不留键', () => {
    const envelope = validEnvelope()
    envelope.events = [
      {
        kind: 'perf',
        viewId: '/list',
        metrics: [
          {
            name: 'largest-contentful-paint',
            value: 900,
            score: 0.9,
            detail: {
              element: '#hero',
              url: 'https://cdn.example.com/a.png',
              resourceLoadDelay: 600,
              resourceLoadDuration: 200,
              elementRenderDelay: 100,
            },
          },
        ],
      },
      { kind: 'perf', metrics: [{ name: 'fps', value: 60 }] },
    ]

    const parsed = TransportEnvelopeSchema.parse(envelope)
    const perf = parsed.events.filter(isPerfEvent)
    expect(perf[0].viewId).toBe('/list')
    expect('viewId' in perf[1]).toBe(false)
    // 旧版 SDK 的信封（没有事件级 viewId）照常通过
    expect(TransportEnvelopeSchema.safeParse(validEnvelope()).success).toBe(true)
  })

  it('perf.viewId 只收字符串：其他类型拒收', () => {
    const envelope = validEnvelope()
    envelope.events = [{ kind: 'perf', viewId: 42, metrics: [{ name: 'fps', value: 60 }] }]
    expect(TransportEnvelopeSchema.safeParse(envelope).success).toBe(false)
  })

  it('长帧归因两行（long-frame / long-frame-script）带 unit 通过，detail 的归因字段保留', () => {
    const envelope = validEnvelope()
    envelope.events = [
      {
        kind: 'perf',
        viewId: '/search',
        metrics: [
          {
            name: 'long-frame',
            value: 1,
            unit: 'count',
            detail: {
              totalDuration: 126,
              totalBlocking: 76,
              worst: 126,
              top: [
                {
                  invoker: 'BUTTON#b1.onclick',
                  invokerType: 'event-listener',
                  sourceURL: 'http://x.com/app.js',
                  sourceFunctionName: 'onBlock',
                  sourceCharPosition: 1724,
                  duration: 120,
                  forcedStyleAndLayoutDuration: 0,
                  pauseDuration: 0,
                  frameStart: 855,
                  frameDuration: 126,
                },
              ],
            },
          },
          {
            name: 'long-frame-script',
            value: 120,
            unit: 'ms',
            detail: {
              invoker: 'BUTTON#b1.onclick',
              invokerType: 'event-listener',
              sourceURL: 'http://x.com/app.js',
              sourceFunctionName: 'onBlock',
              sourceCharPosition: 1724,
              forcedStyleAndLayoutDuration: 0,
              pauseDuration: 0,
              frameStart: 855,
              frameDuration: 126,
            },
          },
        ],
      },
    ]

    const parsed = TransportEnvelopeSchema.parse(envelope)
    const metrics = parsed.events.filter(isPerfEvent)[0].metrics
    expect(metrics.map((m) => [m.name, m.value, m.unit])).toEqual([
      ['long-frame', 1, 'count'],
      ['long-frame-script', 120, 'ms'],
    ])
    expect(metrics[1].detail).toMatchObject({
      sourceURL: 'http://x.com/app.js',
      sourceCharPosition: 1724,
    })
    expect(validateEnvelope(envelope).success).toBe(true)
  })

  it('已知指标名收录了长帧归因的两行（KNOWN_METRIC_NAMES 与 wire 值一致）', () => {
    expect(KNOWN_METRIC_NAMES).toContain('long-frame')
    expect(KNOWN_METRIC_NAMES).toContain('long-frame-script')
    expect(KNOWN_METRIC_NAMES).toContain('largest-contentful-paint')
  })

  it('LIMITS.longFrameScripts 钉在 SPEC §3.3 的数字上（改这里要同时改 SPEC）', () => {
    expect(LIMITS.longFrameScripts).toBe(10)
  })
})
