/**
 * 传输协议 v1 —— zod schema 为单一事实来源，TS 类型全部由 schema 推导。
 *
 * 消费方式（ADR-2，docs/DESIGN.md）：
 *  - 服务端接收端：import schema（运行时校验）；
 *  - SDK 发送端：`import type` 只取类型（生产 build 将 zod 与 schema 全部摇树，
 *    运行时零依赖、零体积）。
 *
 * 演进纪律：只加可选字段 = 版本不变；删字段 / 改语义 = PROTOCOL_VERSION + 1。
 */
import { z } from 'zod'
import { LIMITS } from './limits'
import { PROTOCOL_VERSION } from './version'

/* ------------------------------------------------------------------ *
 * 公共片段
 * ------------------------------------------------------------------ */

/** 堆栈帧：字段与 utils/extractErrorStack 的解析产物对齐 */
export const StackFrameSchema = z.object({
  url: z.string().nullish(),
  func: z.string().nullish(),
  line: z.number().int().nullish(),
  column: z.number().int().nullish(),
  /** 这一帧是不是业务代码（E-04）；SDK 上报前判定，旧版 SDK 的信封不带——接收端按首帧处理 */
  inApp: z.boolean().optional(),
})

/** HTTP 请求上下文（FETCH_ERROR / 后续 trace 关联用） */
export const HttpPayloadSchema = z.object({
  method: z.string().optional(),
  url: z.string().optional(),
  status: z.number().int().optional(),
  /** 请求耗时 ms（status=0 时 SDK 用它区分跨域/超时） */
  elapsedTime: z.number().optional(),
  /** traceparent 追踪标识（ADR-7） */
  traceId: z.string().optional(),
  reqData: z.string().optional(),
  responseText: z.string().optional(),
})

/**
 * 已知错误类型（与 SDK ErrorTypes 的 wire 值对齐，注意 FETCH_ERROR 的值是 'HTTP_ERROR'）。
 * 仅作文档与看板分组参考；schema 校验为开放 string，保证向前兼容。
 */
export const KNOWN_ERROR_TYPES = [
  'JAVASCRIPT_ERROR',
  'PROMISE_ERROR',
  'HTTP_ERROR',
  'RESOURCE_ERROR',
  'VUE_ERROR',
  'REACT_ERROR',
  'LOG_ERROR',
  'ROUTE_ERROR',
  'UNKNOWN',
] as const

/**
 * 错误链的一层（D-01，docs/SPEC.md §3.2）：外层错误带 `cause` 时，沿链由外到内各收一项。
 * cause 不是 Error 时只有 message（字符串化）。
 */
export const ErrorCauseSchema = z.object({
  message: z.string(),
  name: z.string().optional(),
  stackFrames: z.array(StackFrameSchema).max(LIMITS.maxStackFrames).optional(),
})

/** 错误事件载荷 */
export const ErrorPayloadSchema = z.object({
  /** 错误类型，已知值见 KNOWN_ERROR_TYPES */
  type: z.string(),
  message: z.string(),
  name: z.string().optional(),
  level: z.string().optional(),
  /** 客户端发生时间戳 ms（离线重放场景区分 sentAt） */
  time: z.number().optional(),
  /** 出错页面 URL（SDK 端 getRealPath 归一后） */
  page: z.string().optional(),
  stackFrames: z.array(StackFrameSchema).max(LIMITS.maxStackFrames).optional(),
  /** SDK 流量去重指纹（hashCode 数字）；服务端自算 fingerprint 做分析分组，见 docs/SPEC.md 指纹规格 */
  errorId: z.number().optional(),
  componentName: z.string().optional(),
  customTag: z.string().optional(),
  /** 资源子类（仅 resource 类非空，9 分类分组用） */
  resourceKind: z.enum(['script', 'image', 'css', 'media', 'other']).optional(),
  /** SPA 路由视图标识（采集时刻打标，M3）：错误可归因到具体路由页 */
  viewId: z.string().optional(),
  /** 怎么被捕获的（H-06）：已知值 manual / onerror / onunhandledrejection / resource / http / vue / react，开放 string */
  mechanism: z.string().optional(),
  /** 业务有没有处理它：手动上报缺省 true，全局处理器与框架错误处理器为 false；非异常类错误不带 */
  handled: z.boolean().optional(),
  /** 错误链（D-01）：由外到内，最多 LIMITS.maxErrorCauses 层；一条事件承载整条链 */
  causes: z.array(ErrorCauseSchema).max(LIMITS.maxErrorCauses).optional(),
  /** 事件级结构化数据（D-09）：JSON 快照 */
  extra: z.record(z.string(), z.unknown()).optional(),
  /** 事件级标签（D-09），与信封级 context.tags 分开放 */
  tags: z.record(z.string(), z.string()).optional(),
  /** 自定义分组键（D-09） */
  fingerprint: z.string().optional(),
  http: HttpPayloadSchema.optional(),
})

/**
 * 性能指标。value 一律为 number（总纲 §3.1 红线：杜绝 INP 曾把对象塞进 value 的问题），
 * 富信息放 detail 平级可选字段；已知指标名见 KNOWN_METRIC_NAMES。
 */
export const PerfMetricSchema = z.object({
  name: z.string(),
  value: z.number(),
  unit: z.enum(['ms', 'count', 'ratio', 'fps']).optional(),
  /** Chrome 对数正态模型好度分 0~1（可选，未配置评分的指标缺省） */
  score: z.number().min(0).max(1).optional(),
  /** 富信息平级字段：INP 交互明细 / NT 阶段拆解 / RT slowTop 等 */
  detail: z.record(z.string(), z.unknown()).optional(),
})

/** 已知性能指标名（与 web-performance metricsName 的 wire 值对齐），仅作文档参考 */
export const KNOWN_METRIC_NAMES = [
  'navigation-timing',
  'first-paint',
  'first-contentful-paint',
  'largest-contentful-paint',
  'custom-contentful-paint',
  'interaction-to-next-paint',
  'resource-timing',
  'cumulative-layout-shift',
  'fps',
  'api-complete-time',
  'long-task',
  // 长帧脚本归因（LoAF）
  'long-frame',
  'long-frame-script',
  // S2 结构化拆行（navigation-timing / long-task detail 的分位聚合行）
  'ttfb',
  'nt-dns',
  'nt-tcp',
  'nt-ssl',
  'nt-download',
  'nt-dom-parse',
  'nt-defer-exec',
  'nt-dcl-callback',
  'nt-resource-load',
  'long-task-low',
  'long-task-mid',
  'long-task-high',
] as const

/** 面包屑（用户行为）单条 */
export const BreadcrumbSchema = z.object({
  /** 已知值：xhr / fetch / click / route / console / code-error / resource / vue / react / customer */
  type: z.string(),
  /** http | user | debug | lifecycle | exception */
  category: z.string().optional(),
  data: z.unknown(),
  level: z.string().optional(),
  time: z.number().optional(),
})

/* ------------------------------------------------------------------ *
 * 事件判别联合
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * 行为域 v1.1（ADR-8 加性扩展：kind behavior / kind api）
 * ------------------------------------------------------------------ */

/** behavior 单事件：behaviorType 判别（docs/SPEC.md v1.1） */
export const BehaviorPayloadSchema = z.discriminatedUnion('behaviorType', [
  z.object({
    behaviorType: z.literal('page_view'),
    /** getRealPath 归一后的页面路径 */
    url: z.string(),
    loadType: z.enum(['navigate', 'reload', 'back_forward']).optional(),
    /** 来源归因（M8 visits 前置）：referrer 主机与 UTM 参数 */
    referrerHost: z.string().max(128).optional(),
    utmSource: z.string().max(128).optional(),
    utmMedium: z.string().max(128).optional(),
    utmCampaign: z.string().max(128).optional(),
  }),
  z.object({
    behaviorType: z.literal('page_dwell'),
    /** 累计可见时长 ms（不含后台时间） */
    activeMs: z.number().int().nonnegative(),
    startTime: z.number().int(),
    endTime: z.number().int(),
  }),
  z.object({
    behaviorType: z.literal('expose'),
    /** 埋点名（data-expose 值） */
    name: z.string().max(LIMITS.behaviorName),
    /** 命中的选择器（调试归因用） */
    selector: z.string().max(LIMITS.behaviorName).optional(),
    /** 有效停留 ms（≥ 阈值才构成曝光） */
    dwellMs: z.number().int().nonnegative(),
  }),
  z.object({
    behaviorType: z.literal('track'),
    name: z.string().max(LIMITS.behaviorName),
    /** 埋点属性（键数受 LIMITS 约束；序列化体积由发送端截断） */
    props: z
      .record(z.string(), z.unknown())
      .refine((p) => Object.keys(p ?? {}).length <= LIMITS.trackPropsKeys)
      .optional(),
    /** 全局属性快照（setTag，事件级落地——分析可当维度切；发送端由 SDK 合并，接入方无需手带） */
    tags: z.record(z.string(), z.string()).optional(),
    from: z.enum(['api', 'declarative']),
  }),
  z.object({
    behaviorType: z.literal('click'),
    /** 采集与隐私规则见 docs/SPEC.md §2.2「全埋点点击」 */
    selector: z.string().max(LIMITS.behaviorName).optional(),
    tagName: z.string(),
    text: z.string().optional(),
    href: z.string().max(LIMITS.behaviorName).optional(),
  }),
])

/** api 单事件：成功请求明细（吞吐/耗时/状态码分布聚合源；4xx/5xx 仍走 error.http） */
export const ApiPayloadSchema = z.object({
  method: z.string(),
  url: z.string(),
  status: z.number().int(),
  durationMs: z.number().nonnegative(),
  /** 超过慢阈值标记（服务端 API 监控模块聚合用） */
  slow: z.boolean().optional(),
  traceId: z.string().optional(),
})

export const EventSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('error'),
    error: ErrorPayloadSchema,
    /** 出错现场行为栈（随错误上报；面包屑型数据不单独成事件） */
    breadcrumbs: z.array(BreadcrumbSchema).max(LIMITS.maxBreadcrumbs).optional(),
  }),
  z.object({
    kind: z.literal('perf'),
    metrics: z.array(PerfMetricSchema).min(1).max(LIMITS.maxMetricsPerEvent),
    /** 定稿时刻的路由视图（D-04），与 error.viewId 同口径 */
    viewId: z.string().optional(),
  }),
  z.object({
    kind: z.literal('behavior'),
    behavior: BehaviorPayloadSchema,
  }),
  z.object({
    kind: z.literal('api'),
    api: ApiPayloadSchema,
  }),
  z.object({
    kind: z.literal('replay'),
    /** rrweb 事件流快照（M6 实装；协议先占位，保证信封结构稳定） */
    rrweb: z.object({ events: z.array(z.unknown()) }),
    reason: z.literal('error').optional(),
  }),
])

/* ------------------------------------------------------------------ *
 * 信封：一次网络请求的传输单元
 * ------------------------------------------------------------------ */

/**
 * 生效的采样率（H-03，docs/SPEC.md §3.1）：键名与 SDK init 选项同名。
 * 接收端据此把「收到的量」换算回「发生的量」。
 */
export const SampleRatesSchema = z.object({
  sampleRate: z.number().min(0).max(1).optional(),
  apiSampleRate: z.number().min(0).max(1).optional(),
  trackSampleRate: z.number().min(0).max(1).optional(),
})

/**
 * 丢弃账本单条（H-02，docs/SPEC.md §3.1）：事件已经产生但没有发出去，按「事件类别 × 丢弃原因」计数。
 * kind 已知值 error / perf / behavior / api / other；reason 已知值 dedup / sample / filter / consent /
 * budget / queue_overflow / cache_overflow / offline_expired / rejected / serialize。
 * 两者都是开放 string：新增取值不需要升版本；旧接收端不认识整个字段，剥掉后信封照收。
 */
export const DropEntrySchema = z.object({
  kind: z.string(),
  reason: z.string(),
  count: z.number().int().nonnegative(),
})

export const TransportEnvelopeSchema = z.object({
  protocolVersion: z.literal(PROTOCOL_VERSION),
  /** SDK 发送时刻 ms（离线重放时与 event 内 time / 服务端 receiveAt 三方对照） */
  sentAt: z.number(),
  auth: z.object({
    apiKey: z.string().min(1),
    release: z.string().optional(),
    env: z.string().optional(),
    sdk: z.object({
      name: z.string(),
      version: z.string(),
    }),
  }),
  session: z.object({
    /** 会话标识：sessionStorage 级，关标签页失效 */
    sessionId: z.string().min(1),
    /** 用户标识：localStorage 级，跨会话稳定 */
    trackerId: z.string().min(1),
  }),
  context: z.object({
    page: z.string(),
    referrer: z.string().optional(),
    viewport: z.string().optional(),
    /** SPA 路由级标识（M3），错误/性能事件可关联到具体路由视图 */
    viewId: z.string().optional(),
    /** 设备快照（browser/os/deviceType/netType/screen 等，值统一字符串化） */
    device: z.record(z.string(), z.string()).optional(),
    /** 业务用户身份（setUser，S1 加性扩展：只加可选字段版本不变） */
    user: z
      .object({
        id: z.string().optional(),
        username: z.string().optional(),
        email: z.string().optional(),
      })
      .optional(),
    /** 自由标签（setTag，S1 加性扩展） */
    tags: z.record(z.string(), z.string()).optional(),
    /** 生效的三个采样率（H-03 加性扩展）：两类信封都带 */
    sampleRates: SampleRatesSchema.optional(),
    /** 丢弃账本（H-02 加性扩展）：挂在下一个组装的信封上随它走，没有丢弃时不带 */
    dropped: z.array(DropEntrySchema).max(LIMITS.maxDropEntries).optional(),
    /** 命名的附加上下文（E-03）：setContext 设置 */
    extra: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  }),
  events: z.array(EventSchema).min(1).max(LIMITS.maxEventsPerEnvelope),
})

/* ------------------------------------------------------------------ *
 * 类型推导（唯一类型出口，SDK/服务端禁止自行手写 wire 类型）
 * ------------------------------------------------------------------ */

export type StackFrame = z.infer<typeof StackFrameSchema>
export type HttpPayload = z.infer<typeof HttpPayloadSchema>
export type ErrorPayload = z.infer<typeof ErrorPayloadSchema>
export type ErrorCause = z.infer<typeof ErrorCauseSchema>
export type PerfMetric = z.infer<typeof PerfMetricSchema>
export type Breadcrumb = z.infer<typeof BreadcrumbSchema>
export type MonitorEvent = z.infer<typeof EventSchema>
export type ErrorEvent = Extract<MonitorEvent, { kind: 'error' }>
export type PerfEvent = Extract<MonitorEvent, { kind: 'perf' }>
export type ReplayEvent = Extract<MonitorEvent, { kind: 'replay' }>
export type BehaviorEvent = Extract<MonitorEvent, { kind: 'behavior' }>
export type BehaviorPayload = z.infer<typeof BehaviorPayloadSchema>
export type ApiEvent = Extract<MonitorEvent, { kind: 'api' }>
export type ApiPayload = z.infer<typeof ApiPayloadSchema>
export type TransportEnvelope = z.infer<typeof TransportEnvelopeSchema>
export type SampleRates = z.infer<typeof SampleRatesSchema>
export type DropEntry = z.infer<typeof DropEntrySchema>

/* ------------------------------------------------------------------ *
 * 便捷校验入口
 * ------------------------------------------------------------------ */

/** 不抛错的信封校验（服务端 /report 接收端用；SDK 生产 build 不引用本文件） */
export function validateEnvelope(
  input: unknown
): z.SafeParseReturnType<unknown, TransportEnvelope> {
  return TransportEnvelopeSchema.safeParse(input)
}

export function isErrorEvent(event: MonitorEvent): event is ErrorEvent {
  return event.kind === 'error'
}

export function isPerfEvent(event: MonitorEvent): event is PerfEvent {
  return event.kind === 'perf'
}
