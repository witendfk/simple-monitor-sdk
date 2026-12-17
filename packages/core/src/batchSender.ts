/**
 * BatchSender —— 批量上报引擎（M2 可靠性核心，总纲 §七 M2）
 *
 * 职责：把准备好的 TransportDataType 按目标 dsn 分组缓冲，
 * 组装协议信封后经「fetch keepalive（主动期）/ sendBeacon（离场期）」发出；
 * 失败重试（指数退避 + Retry-After），重试耗尽落 IndexedDB 待重放。
 *
 * 状态机（替代旧 isUnloading 布尔标记）：
 *   active ── pagehide/hidden ──> leaving ── pageshow/visible ──> active
 *   - active：缓冲 + 定时/定量批量 flush，fetch(keepalive) + gzip
 *   - leaving：立即同步 flush，sendBeacon 通道（浏览器保证送达，不带 gzip——
 *     beacon 无法 await 异步压缩，换取「必达」；服务端 raw body 解析兼容 text/plain）
 *
 * 设计取舍（面试讲点）：
 *  - at-least-once：先落库/重试，成功才移除；重复由服务端 fingerprint 幂等消化
 *  - 重试只对网络错误/5xx；4xx（除 429/503）是协议/权限问题，重试无意义，直接丢弃
 *  - 缓冲上限：单 dsn 组超过 MAX_BATCH_EVENTS 强制 flush，防止异常风暴下内存膨胀
 *  - 丢弃上账（H-02，docs/SPEC.md §3.1）：通道内的丢弃（缓冲溢出 / 钩子取消 / 服务端拒收 / 序列化失败）
 *    经 onDrop 按事件类别记账，随下一个组装的信封上报；离线缓存里的丢弃由先建立的 sender 认领
 */
import { LIMITS, type TransportEnvelope } from '@simple-monitor/protocol'
import { logger } from '@simple-monitor/utils'
import { EnvelopeCache, type CachedEnvelope } from './idbCache'
import type { DropReason } from './drops'

/** 批量参数（总纲 §七 M2：5s 或 10 条触发 flush） */
export const FLUSH_INTERVAL_MS = 5000
export const MAX_BATCH_EVENTS = 10
/** 单组缓冲硬上限（超过立即 flush，防内存膨胀） */
export const MAX_BUFFERED_PER_DSN = 100
/** 重试参数 */
const MAX_ATTEMPTS = 3
const BACKOFF_BASE_MS = 500
const BACKOFF_JITTER_MS = 250
const RETRY_AFTER_CAP_MS = 10_000
/** gzip 最小阈值：小载荷压缩得不偿失 */
const GZIP_MIN_BYTES = 1024
/** keepalive 载荷安全上限（浏览器硬限 64KB，留余量） */
const KEEPALIVE_MAX_BYTES = 60_000
/** beacon 单次上限（浏览器约 64KB，超限自动拆批——ADR-8 增补 7） */
const BEACON_MAX_BYTES = 64 * 1024

/** 缓冲中的一条载荷：目的地址 + 已就绪的事件数据（对 BatchSender 不透明，只负责按组投递） */
type Payload = { dsn: string; data: any }

/** 组键：默认是 dsn；带 partition 时同一地址下再分组（行为通道把新 behaviorType 分开，见 behavior.ts） */
const groupKey = (dsn: string, partition?: string): string =>
  partition ? `${dsn}\n${partition}` : dsn

export type ChannelState = 'active' | 'leaving'

export interface BatchSenderDeps {
  /**
   * 由 TransportData 提供自身状态组装信封（auth/session/context/事件转换）。
   * 调用时 payloads 一定同属一个 dsn：离场、定量、定时都是按组 flush，目的地址取自组内第一条。
   */
  buildEnvelope: (
    payloads: Array<{ dsn: string; data: any }>
  ) => { dsn: string; envelope: TransportEnvelope } | null
  /** 每信封发送前回调（兼容 configReportUrl 钩子：返回 falsy 取消发送） */
  beforeSend?: (envelope: TransportEnvelope, dsn: string) => string | false | void
  /** 发送结果回调（观测/测试用） */
  onSendResult?: (ok: boolean, dsn: string, eventCount: number) => void
  /** 载荷 → 事件类别（error / perf / behavior / api）：通道内的丢弃按类别上账；缺省或失败记 other */
  classify?: (data: Payload['data']) => string
  /** 丢弃回调（H-02）：缓冲溢出 / 钩子取消 / 服务端拒收 / 序列化失败，以及认领到的离线缓存丢弃 */
  onDrop?: (kind: string, reason: DropReason, count: number) => void
  /** 离线缓存（可注入替身；缺省是页面级共享的 IndexedDB 实现，node/SSR 自动 no-op） */
  cache?: EnvelopeCache
}

/**
 * 页面级共享的默认离线缓存。错误/性能通道与行为通道各有一个 sender，落的是同一个 IndexedDB
 * 存储；各建各的缓存实例的话，下面的重放单飞锁就锁不住（锁按缓存实例计），同一条缓存会发两遍。
 */
let sharedCache: EnvelopeCache | null = null
function getDefaultCache(): EnvelopeCache {
  sharedCache ??= new EnvelopeCache()
  return sharedCache
}

/**
 * 重放单飞锁（按缓存实例）：online 事件会被每个 sender 各听一次，重放进行中再来事件也不叠加——
 * drain() 是「取全部」不认领，并发重放会把同一条缓存发多遍。
 */
const replayInFlight = new WeakMap<EnvelopeCache, Promise<void>>()

export class BatchSender {
  private state: ChannelState = 'active'
  /** 组键 → 缓冲的载荷（保持到达顺序；同组一定同 dsn） */
  private groups = new Map<string, Payload[]>()
  private timer: ReturnType<typeof setTimeout> | null = null
  /** 进行中的 flush（按组）：防并发重复发送同一组；后来的 flush 等它结束再发期间新入队的 */
  private inFlight = new Map<string, Promise<boolean>>()
  private readonly cache: EnvelopeCache
  /** destroy 后不再有任何发送行为：入队、重试、重放、离场全部停 */
  private destroyed = false
  /** 离线缓存里的丢弃（过期 / 淘汰）上账到本通道 */
  private readonly handleCacheDrop = (kind: string, reason: DropReason, count: number): void => {
    this.deps.onDrop?.(kind, reason, count)
  }

  constructor(private readonly deps: BatchSenderDeps) {
    this.cache = deps.cache ?? getDefaultCache()
    this.claimCacheDrops()
    // 网络恢复即时重放离线缓存（ADR-8 增补 7：不等下次页面加载）；destroy 时摘除
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleOnline)
    }
  }

  /**
   * 缓存是页面级共享的（两个通道、同页多个 client 落的是同一个存储），它的丢弃只能记到一本账上：
   * 谁先建立谁认领，destroy 后释放，下次重放 / 落库时由还在的 sender 接手。同页多实例时，
   * 缓存的丢弃全部记在认领的那个实例上——总数不错，归属是近似的。
   */
  private claimCacheDrops(): void {
    this.cache.onDrop ??= this.handleCacheDrop
  }

  /** 一批载荷整批丢弃：按事件类别分别上账 */
  private reportDropped(payloads: Payload[], reason: DropReason): void {
    if (!this.deps.onDrop) return
    const tally = new Map<string, number>()
    for (const { data } of payloads) {
      let kind = 'other'
      try {
        kind = this.deps.classify?.(data) ?? 'other'
      } catch {
        /* 分类失败按 other 记：记不上类别不能让丢弃本身记不上 */
      }
      tally.set(kind, (tally.get(kind) ?? 0) + 1)
    }
    tally.forEach((count, kind) => this.deps.onDrop?.(kind, reason, count))
  }

  private readonly handleOnline = (): void => {
    void this.replay()
  }

  /** 当前通道状态（测试观测用） */
  getState(): ChannelState {
    return this.state
  }

  /** 当前缓冲的事件数（测试观测用） */
  get bufferedCount(): number {
    let n = 0
    this.groups.forEach((g) => (n += g.length))
    return n
  }

  /**
   * 入队一条已就绪的载荷。leaving 状态下直接同步走 beacon。
   * partition：同一 dsn 下再分组（见 groupKey）；不传即按 dsn 一组。
   */
  add(dsn: string, data: any, partition?: string): void {
    if (!dsn || this.destroyed) return
    if (this.state === 'leaving') {
      this.flushLeaving([{ dsn, data }])
      return
    }
    const key = groupKey(dsn, partition)
    let group = this.groups.get(key)
    if (!group) {
      group = []
      this.groups.set(key, group)
    }
    group.push({ dsn, data })
    // 同组请求在途期间事件照样入队（flush 会等在途结束再发，不并发重发），组必须自限防无界
    // 膨胀（§3.7 P1）：超缓冲上限丢最老——监控数据可容忍丢失，对齐队列 MAXLEN「丢最旧」语义
    if (group.length >= MAX_BUFFERED_PER_DSN) {
      const oldest = group.shift()!
      logger.warn(`batchSender buffer overflow for ${dsn}, dropped oldest event`)
      this.reportDropped([oldest], 'queue_overflow')
    }
    if (group.length >= MAX_BATCH_EVENTS) {
      // 同组已有请求在途时这次 flush 不会立即发，但触发源不会丢：它等着在途结束再发
      void this.flush(key)
      return
    }
    this.scheduleTimer()
  }

  /** 通道进入离场：立即同步 flush（beacon），不再缓冲。逐组发 */
  markLeaving(): void {
    if (this.state === 'leaving' || this.destroyed) return
    this.state = 'leaving'
    this.clearTimer()
    // 逐组发：信封的目的地址取自组内第一条，把多个组的缓冲摊成一批会让 B 组的事件投到
    // A 的地址，而且只发得出一个 beacon。flush 在离场态走的是同步的 beacon 分支
    for (const key of [...this.groups.keys()]) void this.flush(key)
  }

  /** 通道恢复活跃（pageshow/visible：复位旧版粘滞 bug 的正确形态） */
  markActive(): void {
    if (this.destroyed) return
    this.state = 'active'
  }

  private scheduleTimer(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flushAll()
    }, FLUSH_INTERVAL_MS)
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** 立即 flush 全部组（定时器到期 / 手动 flush / 测试）。返回所有缓冲是否都被服务端确认 */
  flushAll(): Promise<boolean> {
    if (this.destroyed) return Promise.resolve(false)
    const sends = [...this.groups.keys()].map((key) => this.flush(key))
    return Promise.all(sends).then((results) => results.every(Boolean))
  }

  /**
   * flush 指定组（key：没有 partition 时就是 dsn）：组装信封 → 发送（fetch + 重试 + 离库兜底）。
   * 返回这组的缓冲是否被服务端确认（没有缓冲也算确认；被 beforeSend 钩子主动取消的不算失败，
   * 那是配置意图）。
   *
   * 同组已有请求在途时不并发（防重发），也不放弃：等它结束，再把期间新入队的一并发出去。
   * 在途期间到期的定时器、满 10 条的定量触发都走这里——触发源不会被在途吞掉。
   * 在途那一次的失败同样计入：调用方问的是「缓冲里的都送到了吗」。
   */
  flush(key: string): Promise<boolean> {
    if (this.destroyed) return Promise.resolve(false)
    if (this.state === 'leaving') {
      const group = this.groups.get(key)
      if (!group) return Promise.resolve(true)
      this.groups.delete(key)
      return Promise.resolve(this.flushLeaving(group))
    }
    const running = this.inFlight.get(key)
    if (running) {
      return running.then((sent) => this.flush(key).then((rest) => sent && rest))
    }
    const group = this.groups.get(key)
    if (!group || group.length === 0) return Promise.resolve(true)
    const run = this.sendGroup(key, group)
    this.inFlight.set(key, run)
    return run
  }

  /**
   * 一次在途发送的执行体：取走缓冲、重挂其他组的定时器、消化一切异常。
   * 定时器触发的 flush 是 fire-and-forget（void），任何异常必须就地消化——
   * 监控 SDK 自身不允许产生 unhandled rejection（CI 事故同类纪律）
   */
  private sendGroup(key: string, payloads: Payload[]): Promise<boolean> {
    this.groups.delete(key)
    this.clearTimer()
    // 其他组仍在缓冲时必须重挂定时器：定时器是全局共享的，
    // 否则 A 组 flush 会吃掉 B 组唯一的触发源（滞留到下一个事件进来）
    if (this.groups.size > 0) {
      this.scheduleTimer()
    }
    // 目的地址取组内第一条的 dsn：带 partition 的组键里多了后缀，不能当 URL 用
    const dsn = payloads[0].dsn
    return this.sendWithRetry(dsn, payloads)
      .catch((error) => {
        logger.error('flush error:', error)
        this.deps.onSendResult?.(false, dsn, payloads.length)
        return false
      })
      .finally(() => {
        this.inFlight.delete(key)
      })
  }

  /**
   * 离场同步通道：beacon 逐信封发送（不缓冲不重试，浏览器保证尽力送达）。
   * 返回这批是否全部被浏览器接收（beacon 拒收的段落了离线缓存，不算送达）
   */
  private flushLeaving(payloads: Payload[]): boolean {
    if (payloads.length === 0) return true
    // 本方法在 pagehide/visibilitychange 监听器内同步执行：任何异常都会以
    // uncaught error 形式打进宿主页面——buildEnvelope / 钩子 / 序列化全部就地防护
    let built: { dsn: string; envelope: TransportEnvelope } | null
    try {
      built = this.deps.buildEnvelope(payloads)
    } catch (error) {
      logger.error('buildEnvelope error (leaving):', error)
      this.reportDropped(payloads, 'serialize')
      return false
    }
    if (!built) return true
    let url: string | false | void = built.dsn
    if (typeof this.deps.beforeSend === 'function') {
      try {
        url = this.deps.beforeSend(built.envelope, built.dsn)
      } catch (error) {
        logger.error('beforeSend hook error:', error)
        // 钩子抛错：这批发不出去，也没有下一轮重试（离场通道不重试）
        this.reportDropped(payloads, 'filter')
        return true
      }
    }
    if (!url) {
      this.reportDropped(payloads, 'filter')
      return true
    }
    let json: string
    let eventsLost = false
    try {
      json = JSON.stringify(built.envelope)
    } catch (error) {
      // 循环引用等序列化失败：降级为「SDK 自有安全字段」重建的最小信封
      // （auth/session 无用户数据必可序列化；浅展开不行——嵌套循环引用会原样保留）
      logger.error('envelope serialize error (leaving), fallback to minimal envelope:', error)
      try {
        const env = built.envelope
        const minimal = {
          protocolVersion: env.protocolVersion,
          sentAt: env.sentAt,
          auth: env.auth,
          session: env.session,
          context: { page: env.context?.page ?? '' },
          events: [],
        }
        json = JSON.stringify(minimal)
      } catch {
        this.reportDropped(payloads, 'serialize')
        return false
      }
      eventsLost = true
    }
    if (eventsLost) this.reportDropped(payloads, 'serialize')
    // 单段路径：整体 ≤64KB（UTF-8 字节）直接发
    if (utf8ByteLength(json) <= BEACON_MAX_BYTES) {
      const sent = this.sendLeavingPart(built.dsn, url as string, json, payloads.length)
      return sent && !eventsLost
    }
    // 超限拆批（§3.3 P1）：按每个事件的真实 UTF-8 字节精确装箱——信封上下文开销恒定，
    // 每个事件恰好进入一个分片（旧实现每段从事件数组起点截取：后续事件丢失且首段重复；
    // 且以 UTF-16 length 判 64KB，中日文载荷会被低估）。单事件超限时独立成段，
    // beacon 拒收后仅该段落库待重放。
    const events = built.envelope.events
    const sizes = events.map((e) => utf8ByteLength(JSON.stringify(e)))
    // json = 上下文 + [e1,...,en]；事件数组段 = Σsize + (n-1) 逗号 + 2 方括号
    const overhead =
      utf8ByteLength(json) - (sizes.reduce((sum, n) => sum + n, 0) + events.length + 1)
    let ok = true
    let start = 0
    while (start < events.length) {
      let bytes = overhead + 2
      let end = start
      while (end < events.length) {
        const add = sizes[end] + (end > start ? 1 : 0)
        if (end > start && bytes + add > BEACON_MAX_BYTES) break
        bytes += add
        end += 1
      }
      let partJson: string
      try {
        // 账本只挂在第一个分片上：接收端逐片累计，每片都带就多算了（undefined 序列化时不出现在 wire 上）
        partJson = JSON.stringify({
          ...built.envelope,
          context:
            start === 0
              ? built.envelope.context
              : { ...built.envelope.context, dropped: undefined },
          events: events.slice(start, end),
        })
      } catch (error) {
        logger.error('leaving part serialize error:', error)
        this.reportDropped(payloads.slice(start), 'serialize')
        return false
      }
      ok = this.sendLeavingPart(built.dsn, url as string, partJson, end - start) && ok
      start = end
    }
    return ok
  }

  /** 离场单段发送：成功即止；失败仅缓存本段（已接受分段不重放，§3.3 P1）。返回 beacon 是否接收 */
  private sendLeavingPart(dsn: string, url: string, json: string, count: number): boolean {
    try {
      const beacon = (globalThis as any)?.navigator?.sendBeacon
      if (typeof beacon === 'function' && beacon.call(globalThis.navigator, url, json)) {
        this.deps.onSendResult?.(true, dsn, count)
        return true
      }
    } catch (error) {
      logger.error('sendBeacon error:', error)
    }
    this.claimCacheDrops()
    void this.cache.save(String(url), json)
    this.deps.onSendResult?.(false, dsn, count)
    return false
  }

  /** 主动期发送：gzip（可用时）→ fetch keepalive → 指数退避重试 → IndexedDB 兜底 */
  private async sendWithRetry(dsn: string, payloads: Payload[]): Promise<boolean> {
    // 超过协议单信封上限时分片；每个分片都要被确认
    let ok = true
    for (let i = 0; i < payloads.length; i += LIMITS.maxEventsPerEnvelope) {
      const slice = payloads.slice(i, i + LIMITS.maxEventsPerEnvelope)
      ok = (await this.sendSlice(dsn, slice)) && ok
    }
    return ok
  }

  /** 发送一个分片，返回它是否拿到服务端 2xx（没有可发的事件、被钩子取消都算 true） */
  private async sendSlice(dsn: string, payloads: Payload[]): Promise<boolean> {
    // buildEnvelope / JSON.stringify 消费用户数据（beforeDataReport 钩子可注入任意对象，
    // 循环引用会让 stringify 抛错）——任何同步异常在此就地消化
    let built: { dsn: string; envelope: TransportEnvelope } | null
    try {
      built = this.deps.buildEnvelope(payloads)
    } catch (error) {
      logger.error('buildEnvelope error:', error)
      this.deps.onSendResult?.(false, dsn, payloads.length)
      this.reportDropped(payloads, 'serialize')
      return false
    }
    if (!built) return true
    let url: string | false | void = built.dsn
    if (typeof this.deps.beforeSend === 'function') {
      try {
        url = this.deps.beforeSend(built.envelope, built.dsn)
      } catch (error) {
        logger.error('beforeSend hook error:', error)
        this.reportDropped(payloads, 'filter')
        return true
      }
    }
    if (!url) {
      this.reportDropped(payloads, 'filter')
      return true
    }

    let json: string
    try {
      json = JSON.stringify(built.envelope)
    } catch (error) {
      // 循环引用等序列化失败：丢弃本批并告警，不让异常逃逸成 unhandled rejection
      logger.error('envelope serialize error:', error)
      this.deps.onSendResult?.(false, dsn, payloads.length)
      this.reportDropped(payloads, 'serialize')
      return false
    }
    const { body, gzip } = await maybeGzip(json)
    const contentType = gzip ? 'application/gzip' : 'application/json'
    // fetch keepalive 有 64KB body 硬限，超出直接 reject 且会被误判为网络错误
    // → 重试 → 落库 → replay 再 reject 的死循环；大信封主动放弃 keepalive（主动期无需必达）
    const bodySize = typeof body === 'string' ? body.length : body.byteLength
    const keepalive = bodySize <= KEEPALIVE_MAX_BYTES

    let attempt = 0
    let backoff = BACKOFF_BASE_MS
    while (attempt < MAX_ATTEMPTS) {
      // destroy 后不再发起下一次尝试（在退避等待中被销毁的情况）
      if (this.destroyed) return false
      attempt += 1
      try {
        const res = await fetch(url as string, {
          method: 'POST',
          headers: { 'Content-Type': contentType },
          body: body as BodyInit,
          keepalive,
          // 挂起的服务端不能让 inFlight 永不释放（组随之无界等待）——超时视同网络错误进退避
          signal: sendTimeoutSignal(),
        })
        if (res.ok) {
          this.deps.onSendResult?.(true, dsn, payloads.length)
          return true
        }
        // 429/503 限流：尊重 Retry-After；其余 4xx 直接放弃（重试无意义）
        if (res.status === 429 || res.status === 503) {
          const ra = Number(res.headers.get('retry-after') || 0)
          const waitMs =
            Number.isFinite(ra) && ra > 0
              ? Math.min(ra * 1000, RETRY_AFTER_CAP_MS)
              : backoff + Math.random() * BACKOFF_JITTER_MS
          await sleep(waitMs)
          backoff *= 2
          continue
        }
        if (res.status >= 500) {
          await sleep(backoff + Math.random() * BACKOFF_JITTER_MS)
          backoff *= 2
          continue
        }
        logger.error(`上报被服务端拒绝（${res.status}），丢弃本批 ${payloads.length} 条`)
        this.deps.onSendResult?.(false, dsn, payloads.length)
        this.reportDropped(payloads, 'rejected')
        return false
      } catch {
        // 网络错误：退避后重试
        await sleep(backoff + Math.random() * BACKOFF_JITTER_MS)
        backoff *= 2
      }
    }
    // 重试耗尽：落库待重放。destroy 后不落——落了缓存就等于下次页面加载还会发出去
    if (this.destroyed) return false
    // 落库可能挤掉最老的一封：先确认缓存的丢弃有人认领
    this.claimCacheDrops()
    await this.cache.save(String(url), json)
    this.deps.onSendResult?.(false, dsn, payloads.length)
    return false
  }

  /**
   * 启动时重放离线缓存：确认 2xx 才删除对应条目，网络失败/非 2xx 保留待下轮
   * （§3.8 P1：旧实现取走即删，重放失败即丢信封）。堆积由缓存上限（50 条丢最老）
   * 与过期（3 天）兜底，不因失败保留而无限增长。手动 flush 不触发它（只发当前缓冲）。
   *
   * 单飞（按缓存实例）：每个 sender 都监听 online，不锁的话同一个存储会被各重放一遍；
   * 重放进行中再来 online 也不叠加。
   */
  async replay(): Promise<void> {
    if (this.destroyed) return
    // 过期清理由这次重放触发：认领过的 sender 可能已经销毁
    this.claimCacheDrops()
    const running = replayInFlight.get(this.cache)
    if (running) return running
    const run = this.replayCached().finally(() => {
      replayInFlight.delete(this.cache)
    })
    replayInFlight.set(this.cache, run)
    return run
  }

  /** 重放的执行体（在单飞锁内） */
  private async replayCached(): Promise<void> {
    let cached: Array<CachedEnvelope & { id: number }>
    try {
      cached = await this.cache.drain()
    } catch {
      return /* 缓存不可用 */
    }
    for (const item of cached) {
      // destroy 后剩余缓存不再发送：留在缓存里，等下次页面加载
      if (this.destroyed) return
      try {
        const res = await fetch(item.dsn, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: item.json,
          keepalive: item.json.length <= KEEPALIVE_MAX_BYTES,
          signal: sendTimeoutSignal(),
        })
        if (res.ok) {
          try {
            await this.cache.deleteById(item.id)
          } catch {
            /* 删除失败：下轮重复发送（服务端按 errorId 幂等），优于丢失 */
          }
        }
        // 非 2xx / 网络失败：保留缓存，下轮再试
      } catch {
        // 仍不可达：保留缓存，放弃本轮
      }
    }
  }

  /** 丢弃缓冲、清掉定时器（测试用）。不停用：之后仍可入队发送；要彻底停用用 destroy */
  reset(): void {
    this.clearTimer()
    this.groups.clear()
  }

  /**
   * 销毁：丢弃缓冲、摘掉 online 监听，之后不再有任何发送行为（flush 一律返回 false）。
   * 只清缓冲挡不住这些：在途的重试会继续跑到耗尽并落缓存（落了缓存就等于下次页面加载还会
   * 发出去），online 一来缓存照样被重放。所以重试与重放在每个尝试点都看停用标志。
   */
  destroy(): void {
    this.destroyed = true
    this.reset()
    // 释放对缓存丢弃的认领：同页还有别的实例时，它的下次重放 / 落库会接手
    if (this.cache.onDrop === this.handleCacheDrop) this.cache.onDrop = undefined
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleOnline)
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** UTF-8 字节长度（beacon 的 64KB 限额按字节计；UTF-16 length 会低估中日文/emoji 载荷） */
function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    try {
      return new TextEncoder().encode(text).length
    } catch {
      /* 退化到 UTF-16 length 估算 */
    }
  }
  return text.length
}

/** 发送超时（挂起的服务端会让 inFlight 永不释放）；旧环境无 AbortSignal.timeout 时退化为不限时 */
const SEND_TIMEOUT_MS = 15_000
function sendTimeoutSignal(): AbortSignal | undefined {
  try {
    return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(SEND_TIMEOUT_MS)
      : undefined
  } catch {
    return undefined
  }
}

/** CompressionStream gzip（可用且载荷足够大时）；失败降级原文 */
async function maybeGzip(json: string): Promise<{ body: string | Uint8Array; gzip: boolean }> {
  const CS = (globalThis as any).CompressionStream
  if (!CS || json.length < GZIP_MIN_BYTES) return { body: json, gzip: false }
  try {
    const stream = new Blob([json]).stream().pipeThrough(new CS('gzip'))
    const buf = await new Response(stream).arrayBuffer()
    return { body: new Uint8Array(buf), gzip: true }
  } catch {
    return { body: json, gzip: false }
  }
}
