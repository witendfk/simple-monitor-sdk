/**
 * 归一化（docs/ARCHITECTURE.md §1 处理链）：清洗 / 归一 / 截断 / 服务端指纹。
 *
 * 纯函数、无 IO——与队列和存储解耦，可独立单测。
 * 职责：
 *  1. kind 归一（error/perf/replay，判别联合在协议 schema 已保证形状）；
 *  2. 字段白名单（协议 zod 校验已拦截未知形状，此处做落库投影）；
 *  3. 二次截断兜底（SDK 版本旧/未截断场景：message 1KB / 堆栈 32KB / 面包屑 512B×50）；
 *  4. 二次脱敏兜底（SPEC §3.4 独立防线）：不信任 SDK 出口——旧版本/被绕过的敏感值
 *     在落库前统一遮蔽，Memory 与 ClickHouse 两种存储同吃本函数输出，一处兜底双端生效；
 *  5. 服务端 fingerprint：type + message + 定位帧位置（第一个业务帧 inApp，E-04；旧版 SDK 的信封
 *     没有标记时是首帧）——分析精度高于 SDK 的 message 级 errorId（流量侧粗、分析侧细，两层分工）。
 *     注意脱敏先于指纹：分组基于脱敏后文本，同一错误跨 SDK 版本分组稳定。
 *  6. 协议加性字段原样保留（H-02 / H-03 / H-06 / D-09 / E-03）：error 的 mechanism / handled /
 *     extra / tags 落到事件上，自定义分组键改写 fingerprint 并留下原值；信封级的 sampleRates /
 *     dropped / extra 保留在归一化结果里。只到这一层——落库列未扩展。
 */
import type {
  TransportEnvelope,
  ErrorEvent,
  StackFrame,
  SampleRates,
  DropEntry,
} from '@simple-monitor/protocol'
import { LIMITS } from '@simple-monitor/protocol'
import { mask, maskDeep, stripPageViewUrl, stripUrlQuery } from '@simple-monitor/utils'

/** 落库事件（存储契约的输入形状，与 ClickHouse events 表一一对应） */
export interface NormalizedEvent {
  kind: 'error' | 'perf' | 'replay' | 'behavior' | 'api'
  type: string
  /** 客户端事件时间（协议 time / sentAt 兜底） */
  ts: Date
  apikey: string
  release?: string
  env?: string
  sdkName: string
  sdkVersion: string
  sessionId: string
  trackerId: string
  page: string
  viewId?: string
  device: Record<string, string>
  /** 业务用户身份（setUser → 信封 context.user.id，S1；仅 error 域落列） */
  userId?: string
  /** error 专属 */
  error?: {
    message: string
    name?: string
    level?: string
    errorId?: number
    /** 服务端指纹（首帧位置），错误分组主键；带自定义分组键时是它的 hash */
    fingerprint: string
    /** 自定义分组键的原值（D-09）：业务带 fingerprint 时才有 */
    customFingerprint?: string
    componentName?: string
    /** 资源错误细分（M7.5 P2 error_events 独立列） */
    resourceKind?: string
    /** 怎么被捕获的（H-06）：manual / onerror / onunhandledrejection / resource / http / vue / react */
    mechanism?: string
    /** 业务有没有处理它（H-06）：手动上报 true，全局处理器与框架错误处理器 false */
    handled?: boolean
    /** 错误链（D-01）：由外到内；分组指纹只用外层错误 */
    causes?: Array<{ message: string; name?: string; stackFrames: StackFrame[] }>
    /** 事件级结构化数据（D-09）：二次脱敏，键数与体积兜底 */
    extra?: Record<string, unknown>
    /** 事件级标签（D-09）：二次脱敏，个数与长度兜底 */
    tags?: Record<string, string>
    stackFrames: StackFrame[]
    http?: {
      method?: string
      url?: string
      status?: number
      elapsedTime?: number
      traceId?: string
    }
  }
  breadcrumbs?: Array<{
    type: string
    category?: string
    data?: unknown
    level?: string
    time?: number
  }>
  /** perf 专属 */
  perf?: Array<{ name: string; value: number; score?: number; detail?: Record<string, unknown> }>
  /** 行为域明细（M7 kind behavior） */
  behavior?: Record<string, unknown>
  /** 成功请求明细（M7 kind api） */
  api?: Record<string, unknown>
}

export interface NormalizeResult {
  events: NormalizedEvent[]
  /** 校验通过但归一后无有效内容的载荷（计数观测用，不入死信——协议已拦截大部分） */
  rejected: number
  /** 生效的三个采样率（H-03，信封 context.sampleRates 原样保留）：换算「收到的量 ↔ 发生的量」用 */
  sampleRates?: SampleRates
  /** SDK 丢弃账本（H-02，信封 context.dropped 原样保留） */
  dropped?: DropEntry[]
  /** 命名的附加上下文（E-03，信封 context.extra）：二次脱敏、键数与体积兜底后保留 */
  extra?: Record<string, Record<string, unknown>>
}

const MESSAGE_MAX = LIMITS.message
const STACK_FRAMES_MAX = LIMITS.maxStackFrames
const BREADCRUMBS_MAX = LIMITS.maxBreadcrumbs

function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text
}

/** 面包屑 data 的二次脱敏（与 SDK 出口同一策略，面包屑专属截断口径） */
function sanitizeBreadcrumbData(data: unknown): unknown {
  if (data === null || data === undefined) return undefined
  return maskDeep(data, {
    maxString: LIMITS.breadcrumbData,
    maxDepth: 3,
    maxArray: 20,
    maxKeys: 32,
  })
}

/** 堆栈帧的二次脱敏与截断兜底（外层错误与错误链的每一层共用）：帧数封顶，url / func 遮蔽凭证 */
function sanitizeFrames(frames: StackFrame[] | undefined): StackFrame[] {
  return (frames ?? []).slice(0, STACK_FRAMES_MAX).map((f) => ({
    ...f,
    url: typeof f.url === 'string' ? mask(f.url) : f.url,
    func: typeof f.func === 'string' ? mask(f.func) : f.func,
  }))
}

/** FNV-1a 32 位 → hex（比 SDK 的 java hashCode 冲突率低一个量级） */
export function fingerprintHash(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * 定位帧：第一个业务帧（inApp: true，E-04）；没有 true 的帧时取第一个没带标记的帧（旧版 SDK 的信封）；
 * 也没有时取首帧（整条堆栈都不是业务代码，分组仍要有稳定的落点）。
 * 与 SDK 去重键的取法同一口径（core 的 locateFrame）——接收端不能依赖 SDK 守规矩，这里独立实现。
 */
export function locateFrame(frames: StackFrame[] | undefined): StackFrame | undefined {
  if (!frames || frames.length === 0) return undefined
  return (
    frames.find((frame) => frame.inApp === true) ??
    frames.find((frame) => frame.inApp === undefined) ??
    frames[0]
  )
}

/**
 * 服务端错误指纹：type + message + 定位帧位置（第一个业务帧）。
 * 无堆栈时退化为 type + message（与 SDK 粒度对齐）。
 * 带自定义分组键（D-09）时分组由业务定义：hash('custom|' + fingerprint)，不再看 type / message / 定位帧。
 */
export function computeFingerprint(error: ErrorEvent['error']): string {
  if (error.fingerprint) return fingerprintHash(`custom|${error.fingerprint}`)
  const first = locateFrame(error.stackFrames)
  const location = first?.url ? `${first.url}:${first.line ?? '?'}:${first.column ?? '?'}` : ''
  return fingerprintHash(`${error.type}|${error.message}|${location}`)
}

/**
 * 手动上下文的兜底（D-09 / E-03；不信任 SDK 出口）：键数截断、体积超限整个丢弃、值二次脱敏。
 * 与 SDK 侧的快照规则同一套口径，服务端这一份独立实现——接收端不能依赖发送端守规矩。
 */
function boundExtra(extra: unknown): Record<string, unknown> | undefined {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return undefined
  const picked: Record<string, unknown> = {}
  try {
    for (const key of Object.keys(extra).slice(0, LIMITS.extraKeys)) {
      picked[key] = (extra as Record<string, unknown>)[key]
    }
    const json = JSON.stringify(picked)
    if (json === undefined || json.length > LIMITS.extraBytes) return undefined
  } catch {
    return undefined
  }
  return maskDeep(picked) as Record<string, unknown>
}

/** 事件级标签的兜底：个数截断，键 ≤64、值 ≤128 字符（与 setTag 同口径），值二次脱敏 */
function boundTags(tags: unknown): Record<string, string> | undefined {
  if (!tags || typeof tags !== 'object' || Array.isArray(tags)) return undefined
  const out: Record<string, string> = {}
  try {
    for (const key of Object.keys(tags).slice(0, LIMITS.maxEventTags)) {
      out[truncate(key, 64)] = truncate(mask(String((tags as Record<string, unknown>)[key])), 128)
    }
  } catch {
    return undefined
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * 命名上下文的兜底（E-03）：`{ [name]: {…} }` 两层——每个名字各自过 boundExtra（键数 / 体积 / 脱敏），
 * 不合规的名字整个不带；名字个数截断到 LIMITS.maxContextEntries。
 */
function boundContextExtra(extra: unknown): Record<string, Record<string, unknown>> | undefined {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return undefined
  const out: Record<string, Record<string, unknown>> = {}
  try {
    for (const name of Object.keys(extra).slice(0, LIMITS.maxContextEntries)) {
      const value = boundExtra((extra as Record<string, unknown>)[name])
      if (value) out[name] = value
    }
  } catch {
    return undefined
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function normalizeEnvelope(envelope: TransportEnvelope): NormalizeResult {
  const events: NormalizedEvent[] = []
  let rejected = 0

  for (const event of envelope.events) {
    const base = {
      apikey: envelope.auth.apiKey,
      release: envelope.auth.release,
      env: envelope.auth.env,
      sdkName: envelope.auth.sdk.name,
      sdkVersion: envelope.auth.sdk.version,
      sessionId: envelope.session.sessionId,
      trackerId: envelope.session.trackerId,
      page: stripUrlQuery(envelope.context.page),
      viewId: undefined, // 事件级 viewId 在分支内覆盖
      device: envelope.context.device ?? {},
    }

    if (event.kind === 'error') {
      // 二次脱敏先于指纹：分组基于脱敏后文本，跨 SDK 版本（出口脱敏与否）分组稳定
      const message = truncate(mask(event.error.message || '(empty)'), MESSAGE_MAX)
      const stackFrames = sanitizeFrames(event.error.stackFrames)
      const fingerprintSource = { ...event.error, message, stackFrames }
      const http = event.error.http
        ? (maskDeep(event.error.http) as NonNullable<ErrorEvent['error']['http']>)
        : undefined
      // 错误链（D-01）：每层与外层错误同一套脱敏与截断；服务端不信任 SDK 出口
      const causes = event.error.causes?.length
        ? event.error.causes.map((c) => ({
            message: truncate(mask(c.message || '(empty)'), MESSAGE_MAX),
            name: c.name ? mask(c.name) : undefined,
            stackFrames: sanitizeFrames(c.stackFrames),
          }))
        : undefined
      // 自定义分组键（D-09）：先脱敏截断再参与指纹——分组基于脱敏后的值
      const customFingerprint = event.error.fingerprint
        ? truncate(mask(event.error.fingerprint), LIMITS.fingerprint)
        : undefined
      const extra = boundExtra(event.error.extra)
      const tags = boundTags(event.error.tags)
      events.push({
        ...base,
        viewId: event.error.viewId ?? base.viewId,
        userId: envelope.context.user?.id,
        kind: 'error',
        type: event.error.type,
        ts: new Date(event.error.time ?? envelope.sentAt),
        error: {
          message,
          name: event.error.name ? mask(event.error.name) : undefined,
          level: event.error.level,
          errorId: event.error.errorId,
          fingerprint: computeFingerprint({ ...fingerprintSource, fingerprint: customFingerprint }),
          ...(customFingerprint ? { customFingerprint } : {}),
          componentName: event.error.componentName ? mask(event.error.componentName) : undefined,
          resourceKind: event.error.resourceKind,
          mechanism: event.error.mechanism,
          handled: event.error.handled,
          ...(causes ? { causes } : {}),
          ...(extra ? { extra } : {}),
          ...(tags ? { tags } : {}),
          stackFrames,
          http,
        },
        breadcrumbs: (event.breadcrumbs ?? []).slice(0, BREADCRUMBS_MAX).map((c) => ({
          type: mask(c.type),
          category: c.category ? mask(c.category) : undefined,
          data: sanitizeBreadcrumbData(c.data),
          level: c.level ? mask(c.level) : undefined,
          time: c.time,
        })),
      })
    } else if (event.kind === 'behavior') {
      // 行为域（M7 ADR-8）：PV/停留/曝光/埋点 白名单入库；PV url 与 SDK 出口同一策略
      // （保留 hash 路由、剥掉路径 query 与路由自己的 query）后整体二次脱敏
      const b = event.behavior
      const cleaned = b.behaviorType === 'page_view' ? { ...b, url: stripPageViewUrl(b.url) } : b
      events.push({
        ...base,
        viewId: base.viewId,
        kind: 'behavior',
        type: b.behaviorType,
        ts: new Date(envelope.sentAt),
        behavior: maskDeep(cleaned) as unknown as Record<string, unknown>,
      })
    } else if (event.kind === 'api') {
      // 成功请求明细（M7 ADR-8 kind api）：url 剥 query（聚合按路径语义）+ 整体二次脱敏
      events.push({
        ...base,
        kind: 'api',
        type: 'api',
        ts: new Date(envelope.sentAt),
        api: maskDeep({ ...event.api, url: stripUrlQuery(event.api.url) }) as unknown as Record<
          string,
          unknown
        >,
      })
    } else if (event.kind === 'perf') {
      for (const metric of event.metrics) {
        // perf 指标逐条落库（协议保证 value 为有限 number）；detail 富信息二次脱敏。
        // viewId 取事件级（这批指标定稿时刻的视图，D-04），没带时不回落到信封级——那是发送时刻的视图
        events.push({
          ...base,
          viewId: event.viewId ?? base.viewId,
          kind: 'perf',
          type: metric.name,
          ts: new Date(envelope.sentAt),
          perf: [
            {
              name: metric.name,
              value: metric.value,
              score: metric.score,
              detail: metric.detail
                ? (maskDeep(metric.detail) as Record<string, unknown>)
                : undefined,
            },
          ],
        })
      }
    } else {
      // replay：M6 实装；协议已占位，此处仅接受不落明细（计数）
      rejected += 1
    }
  }

  const { sampleRates, dropped } = envelope.context
  const extra = boundContextExtra(envelope.context.extra)
  return {
    events,
    rejected,
    ...(sampleRates ? { sampleRates } : {}),
    ...(dropped ? { dropped } : {}),
    ...(extra ? { extra } : {}),
  }
}
