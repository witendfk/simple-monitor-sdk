/**
 * 行为域信封构建（M7，ADR-8 加性扩展）
 *
 * 行为/api 事件走**独立信封**与独立发送实例（不与 error/perf 混组）——
 * 旧服务端不支持 behavior/api kind 时 400 只丢行为组，错误/性能主通道不受牵连。
 */
import type {
  BehaviorPayload,
  ApiPayload,
  MonitorEvent,
  TransportEnvelope,
} from '@simple-monitor/protocol'
import type { DeviceInfo } from '@simple-monitor/types'
import { PROTOCOL_VERSION, PROTOCOL_VERSION as PV } from '@simple-monitor/protocol'
import { maskDeep, stripPageViewUrl, stripUrlQuery } from '@simple-monitor/utils'
import type { EnvelopeContext } from './envelope'

/**
 * 行为/api 事件的出口隐私清洗（协议出口兜底，三入口之外的第 4-5 隐私入口）：
 *  - PV url 保留 hash 路由（`/app#/list` 是 SPA 的页面身份），剥掉路径 query 与路由自己的 query
 *    （token/用户标识藏身处）；
 *  - 成功请求 url 剥 query/hash（API 聚合按路径语义；error.http.url 不走此策略——那边的约定是
 *    遮蔽凭证、保留 query）；
 *  - 其余嵌套字符串（声明式/代码埋点 props 等）过 maskDeep 遮蔽+截断，traceId 等标识键保留。
 * 返回新对象不改写入参——载荷仍在 BehaviorTracker 缓冲中，失败重试会复用。
 */
function sanitizeEgress(
  payloads: Array<
    { kind: 'behavior'; behavior: BehaviorPayload } | { kind: 'api'; api: ApiPayload }
  >
): MonitorEvent[] {
  const cleaned = payloads.map((p) => {
    if (p.kind === 'api') {
      return { kind: 'api', api: { ...p.api, url: stripUrlQuery(p.api.url) } } as MonitorEvent
    }
    const behavior = p.behavior
    if (behavior.behaviorType === 'page_view') {
      return {
        kind: 'behavior',
        behavior: { ...behavior, url: stripPageViewUrl(behavior.url) },
      } as MonitorEvent
    }
    return { kind: 'behavior', behavior } as MonitorEvent
  })
  return maskDeep(cleaned) as MonitorEvent[]
}

/**
 * 行为信封上下文：与错误/性能信封是同一份基座（TransportData.envelopeBase），不另立形状。
 * 曾经各写一份，结果 trackerId 钩子不生效、page 不清洗、用户身份不上报（H-07）。
 */
export type BehaviorEnvelopeContext = EnvelopeContext

/** 设备快照（与 envelope.toDeviceSnapshot 同规则，此处独立避免循环耦合） */
function deviceSnapshot(deviceInfo?: DeviceInfo): Record<string, string> | undefined {
  if (!deviceInfo || typeof deviceInfo !== 'object') return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(deviceInfo)) {
    if (v !== null && v !== undefined && typeof v !== 'object') out[k] = String(v)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** 行为/api 载荷 → 独立信封（payloads 可混合 behavior 与 api 两种 kind） */
export function buildBehaviorEnvelope(
  ctx: BehaviorEnvelopeContext,
  payloads: Array<
    { kind: 'behavior'; behavior: BehaviorPayload } | { kind: 'api'; api: ApiPayload }
  >
): TransportEnvelope {
  const events = sanitizeEgress(payloads)
  return {
    protocolVersion: PROTOCOL_VERSION ?? PV,
    sentAt: Date.now(),
    auth: {
      apiKey: ctx.apiKey,
      release: ctx.release,
      env: ctx.env,
      sdk: { name: ctx.sdkName, version: ctx.sdkVersion },
    },
    session: { sessionId: ctx.sessionId, trackerId: ctx.trackerId },
    context: {
      page: ctx.page,
      viewId: ctx.viewId,
      device: deviceSnapshot(ctx.deviceInfo),
      // 与主信封一致：setUser / setTag 对行为信封同样生效
      user: ctx.user,
      tags: ctx.tags,
      // 生效的采样率与丢弃账本同样走共用基座（H-03 / H-02）
      sampleRates: ctx.sampleRates,
      dropped: ctx.dropped,
      // 命名的附加上下文（E-03）：与全局标签一样对行为信封生效；脱敏在共用基座里做过
      extra: ctx.extra,
    },
    events,
  }
}
