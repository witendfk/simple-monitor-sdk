/**
 * 行为域追踪器（M7，ADR-8）
 *
 * 职责：behavior / api 事件的入队、按域采样、防风暴与独立发送。
 *  - 独立 BatchSender 实例：行为信封不与 error/perf 混组（ADR-8 兼容双保险）；
 *  - 采样：trackSampleRate（行为域）/ apiSampleRate（成功请求明细）按会话决定（sampling.ts），
 *    错误主通道不受影响；
 *  - 防风暴：单会话 behavior 事件上限（LIMITS.maxBehaviorPerSession，超出记账丢弃）；
 *    track props 键数/序列化体积截断（LIMITS.trackPropsKeys / trackPropsBytes）。
 *  - 丢弃记账（H-02）：consent 拦截 / 采样未命中 / 预算耗尽与通道内的丢弃都记到 client 的账本上，
 *    随下一个组装的信封（任一通道）上报。
 *
 * DOM 侧采集（PV/停留/曝光/声明式委托/白屏）在 browser/behaviors.ts，
 * 通过本类实例上报；代码埋点 track()/time() 由 MonitorClient 转发到这里。
 */
import type { ApiPayload, BehaviorPayload } from '@simple-monitor/protocol'
import { LIMITS } from '@simple-monitor/protocol'
import { logger } from '@simple-monitor/utils'
import { BatchSender } from './batchSender'
import { bindChannelLifecycle } from './lifecycle'
import { buildBehaviorEnvelope, type BehaviorEnvelopeContext } from './behaviorEnvelope'
import { isSessionSampled } from './sampling'
import type { DropReason } from './drops'

export interface BehaviorTrackerDeps {
  /** 发送 dsn 取值器（惰性：bindOptions 后才有 trackDsn） */
  readonly getDsn: () => string
  /** 信封上下文取值器（session/options/viewId/device 惰性求值） */
  readonly getContext: () => BehaviorEnvelopeContext
  /** 会话 id 取值器：采样按会话决定（H-04） */
  readonly getSessionId: () => string
  /** 行为域采样率取值器（options.trackSampleRate） */
  readonly getTrackSampleRate: () => number
  /** 成功请求采样率取值器（options.apiSampleRate） */
  readonly getApiSampleRate: () => number
  /** consent 是否已授予（未提供视为恒授予；S1） */
  readonly isConsentGranted?: () => boolean
  /** 全局停用开关（options.disabled）：true 时行为域与 API 明细都不入队；未提供视为未停用 */
  readonly isDisabled?: () => boolean
  /** 全局属性取值器（setTag → track 事件级 tags，分析维度用） */
  readonly getTags?: () => Record<string, string>
  /** 丢弃记账（H-02）：记到 client 的账本上，随下一个组装的信封上报 */
  readonly recordDrop: (kind: string, reason: DropReason, count?: number) => void
}

/**
 * props 入缓冲前的归一：
 *  - 逐属性读取隔离——带抛错 getter 的属性跳过、其余照常。props 是业务对象，读属性就是在跑
 *    业务的 getter，异常不能从 track() 抛回业务调用栈；
 *  - 缓冲里存 JSON 归一后的快照（体积校验那次 stringify 的结果 parse 回来）：getter 只在这里
 *    求值一次，业务之后改对象不影响已入队的事件，体积上限按 wire 形态计量，Date 等也已是 JSON 形态；
 *  - 键名枚举或序列化本身抛错（Proxy 陷阱、嵌套对象里的抛错 getter、循环引用）：整个 props 丢弃。
 *    键级细截复杂度高于收益，宁可整弃不造假数据。
 */
function sanitizeProps(
  props: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!props || typeof props !== 'object') return undefined
  let keys: string[]
  try {
    keys = Object.keys(props).slice(0, LIMITS.trackPropsKeys)
  } catch {
    return undefined
  }
  const out: Record<string, unknown> = {}
  for (const k of keys) {
    try {
      out[k] = props[k]
    } catch {
      /* 抛错 getter 的属性：跳过 */
    }
  }
  try {
    const json = JSON.stringify(out)
    if (json.length > LIMITS.trackPropsBytes) return undefined
    const plain: unknown = JSON.parse(json)
    // props 里的 toJSON 之类的键会让 stringify 的结果不是对象——协议要求 props 是对象，不是就丢弃
    return plain && typeof plain === 'object' && !Array.isArray(plain)
      ? (plain as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

export class BehaviorTracker {
  private readonly sender: BatchSender
  private count = 0
  private destroyed = false
  /** 离场监听的摘除函数（destroy 时调用；不摘的话同页反复 init 会一轮一轮累积） */
  private detachLifecycle: (() => void) | null = null

  constructor(private readonly deps: BehaviorTrackerDeps) {
    this.sender = new BatchSender({
      // 行为信封：auth/session/context 齐备，无用户脏数据；失败按 BatchSender 常规退避
      buildEnvelope: (payloads) => {
        const envelope = buildBehaviorEnvelope(
          this.deps.getContext(),
          payloads.map((p) => p.data)
        )
        return { dsn: payloads[0].dsn, envelope }
      },
      // 通道内的丢弃（缓冲溢出 / 服务端拒收 / 序列化失败…）按事件类别记账（H-02）
      classify: (data) => String((data as { kind?: unknown }).kind ?? 'other'),
      onDrop: (kind, reason, count) => this.deps.recordDrop(kind, reason, count),
    })
    // 离场生命周期（与 transportData 主通道同语义，§3.3 P1）：hidden/pagehide →
    // 立即 beacon 排空缓冲（此前无绑定，缓冲事件在关页时随 5s 定时器一起丢失）；
    // visible/pageshow → 恢复缓冲。destroy 时摘除。
    this.detachLifecycle = bindChannelLifecycle(
      () => this.sender.markLeaving(),
      () => this.sender.markActive()
    )
  }

  /** 入队一条 behavior 事件（disabled / consent 门控 + 按域采样 + 防风暴 + LIMITS 对齐） */
  sendBehavior(behavior: BehaviorPayload): void {
    // disabled 是全局停用开关：错误/性能通道在 send 入口拦，行为域在这里拦。
    // 以前只有错误通道消费它，disabled: true 下 PV / track 照常入队、照常发送
    if (this.destroyed || this.deps.isDisabled?.()) return
    // consent 门控（S1）：未授予前行为域不发送
    if (this.deps.isConsentGranted && !this.deps.isConsentGranted()) {
      logger.debug(
        `[consent] 未授予，拦截 behavior: ${behavior.behaviorType}${'name' in behavior ? `:${String(behavior.name)}` : ''}`
      )
      this.deps.recordDrop('behavior', 'consent')
      return
    }
    // 会话级采样（H-04）：同一会话要么整段采、要么整段不采，漏斗 / 路径这类需要连续性的分析不被砍半
    if (!isSessionSampled(this.deps.getSessionId(), 'track', this.deps.getTrackSampleRate())) {
      this.deps.recordDrop('behavior', 'sample')
      return
    }
    // 声明式入口（data-track-props）与代码埋点在此统一对齐 LIMITS（§3.3 P2）：
    // name ≤128 / props 键数 ≤32 / 序列化 ≤2KB——超限丢 props 而非整包拒绝
    const normalized =
      behavior.behaviorType === 'track' && typeof behavior.name === 'string'
        ? { ...behavior, ...sanitizeTrackPayload(behavior.name, behavior.props) }
        : behavior
    // 全局属性事件级落地（setTag → tags）：track 事件自动快照，接入方无需手带
    if (normalized.behaviorType === 'track' && this.deps.getTags) {
      const tags = this.deps.getTags()
      if (Object.keys(tags).length > 0) normalized.tags = { ...tags }
    }
    this.enqueue({ kind: 'behavior', behavior: normalized })
  }

  /** 入队一条成功请求明细（独立采样，默认 0.1） */
  sendApi(api: ApiPayload): void {
    if (this.destroyed || this.deps.isDisabled?.()) return
    // consent 门控（S1）：未授予前成功 API 明细不发送
    if (this.deps.isConsentGranted && !this.deps.isConsentGranted()) {
      logger.debug(`[consent] 未授予，拦截 api 明细: ${api.method} ${api.url}`)
      this.deps.recordDrop('api', 'consent')
      return
    }
    if (!isSessionSampled(this.deps.getSessionId(), 'api', this.deps.getApiSampleRate())) {
      this.deps.recordDrop('api', 'sample')
      return
    }
    this.enqueue({ kind: 'api', api })
  }

  private enqueue(
    event: { kind: 'behavior'; behavior: BehaviorPayload } | { kind: 'api'; api: ApiPayload }
  ): void {
    const dsn = this.deps.getDsn()
    // 单会话行为预算只计 behavior 事件（§3.3 P2）：成功 API 是体量大头，挤占预算会让
    // 埋点在富请求页面上提前枯竭；API 只受独立采样与发送缓冲自限（丢最旧）约束
    if (event.kind === 'behavior') {
      // 预算是防风暴的硬闸，到限之后的行为事件整段不再采集——必须让接收端知道（H-02）
      if (this.count >= LIMITS.maxBehaviorPerSession) {
        this.deps.recordDrop('behavior', 'budget')
        return
      }
      this.count += 1
    }
    this.sender.add(dsn, event as unknown as Record<string, unknown>)
  }

  /** 测试观测：当前缓冲的行为事件数 */
  get pendingCount(): number {
    return this.sender.bufferedCount
  }

  /** 立即发出全部缓冲，返回是否都被服务端确认（语义见 BatchSender.flushAll） */
  flush(): Promise<boolean> {
    return this.sender.flushAll()
  }

  /** 测试观测：本会话已消耗的行为采集预算（仅 behavior 事件计数） */
  get behaviorBudgetUsed(): number {
    return this.count
  }

  /** 离场状态切换入口（测试用）：直接驱动内部 BatchSender 的通道状态机 */
  markLeaving(): void {
    this.sender.markLeaving()
  }

  markActive(): void {
    this.sender.markActive()
  }

  /** 销毁行为通道：丢弃缓冲、停掉重试、摘掉 online 与离场监听——销毁后不再有任何发送行为 */
  destroy(): void {
    this.destroyed = true
    this.sender.destroy()
    this.detachLifecycle?.()
    this.detachLifecycle = null
  }
}

/** 供 monitorClient.track() 使用的便捷构造（保持 track 语义与防风暴在同一处） */
export function sanitizeTrackPayload(
  name: string,
  props: Record<string, unknown> | undefined
): { name: string; props?: Record<string, unknown> } {
  if (!name || typeof name !== 'string') {
    logger.warn('track(name) 需要非空字符串')
    return { name: '' }
  }
  return { name: name.slice(0, LIMITS.behaviorName), props: sanitizeProps(props) }
}
