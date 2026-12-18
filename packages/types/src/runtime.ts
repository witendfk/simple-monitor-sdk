import type { DropReason } from './drops'

/**
 * 运行时适配（E-01，docs/SPEC.md §2.1）：SDK 对宿主环境的全部依赖——
 * 发请求、离场发送、离线信封存储、离场 / 恢复 / 网络恢复三个信号。
 *
 * 缺省是浏览器实现（fetch / sendBeacon / IndexedDB / pagehide·pageshow·visibilitychange·online）；
 * 小程序、Web Worker 这类没有这套全局的环境，经 init({ runtime }) 注入自己的实现。
 * 只有 request 必填；其余成员缺哪个用哪个的浏览器实现。
 * 适配只做两件事：把这一次请求发出去、把这封信封存起来。重试、退避、Retry-After、gzip、
 * 信封拆批、丢弃记账、重放单飞都在 SDK 里，换适配不换策略。
 * 适配的任何异常（抛错、reject、返回值不合约、订阅失败）由 SDK 消化，按失败走既定的重试与离线缓存；
 * 挂起不返回时 SDK 到点（timeoutMs 再加 1 秒）按网络失败处理。
 */
export interface RuntimeAdapter {
  /**
   * 发一次请求。网络失败 / 超时用 reject 表示（SDK 按既定策略重试）；拿到 HTTP 响应就用
   * ok + status 交回 SDK 判定（429 / 503 等 Retry-After，其余 4xx 放弃，5xx 重试）。
   */
  request(url: string, req: RuntimeRequest): Promise<RuntimeResponse>
  /**
   * 离场发送：页面可能随时卸载时的一次性投递，返回是否已交给平台。
   * 浏览器实现也没有可用的离场发送时，离场信封落离线存储，下次启动重放。
   */
  sendBeacon?(url: string, body: string): boolean
  /** 离线信封存储（重试耗尽的信封落在这里，下次启动或联网时重放）；不提供用浏览器默认的 IndexedDB 实现 */
  storage?: RuntimeEnvelopeStore
  /** 离场信号（浏览器是 pagehide / 页面隐藏）：回调返回后 SDK 同步排空缓冲。返回取消订阅函数 */
  onLeaving?(cb: () => void): () => void
  /** 恢复信号（浏览器是 pageshow / 页面重新可见）。返回取消订阅函数 */
  onActive?(cb: () => void): () => void
  /** 网络恢复信号（浏览器是 online）：SDK 借此重放离线存储。返回取消订阅函数 */
  onOnline?(cb: () => void): () => void
}

/** 一次请求。SDK 把它连同策略决定（keepalive、超时、凭证）一起交给适配器 */
export interface RuntimeRequest {
  method: 'POST'
  /** 含 SDK 自己的 Content-Type（gzip 时是 application/gzip）与 transportOptions 配的请求头 */
  headers: Record<string, string>
  /** JSON 文本，或 gzip 后的字节 */
  body: string | Uint8Array
  /** 页面可能随时卸载：有离场保证的通道才发得出（浏览器的 fetch keepalive） */
  keepalive: boolean
  /** 这一次请求的超时 ms：实现应据此中断请求；到点还没返回，SDK 也会按网络失败处理 */
  timeoutMs: number
  /** 跨域请求带凭证（transportOptions.withCredentials） */
  withCredentials: boolean
}

/** 一次请求的 HTTP 结果 */
export interface RuntimeResponse {
  ok: boolean
  status: number
  getHeader(name: string): string | null
}

/** 离线信封存储；SDK 自带的 IndexedDB 实现（core 的 EnvelopeCache）满足它 */
export interface RuntimeEnvelopeStore {
  /** 落库一封；上限与过期由实现自己管 */
  save(dsn: string, json: string): Promise<void>
  /** 取出全部缓存（不清空）：过期项顺带删除，有效项原样保留，SDK 确认 2xx 后才按 id 删除 */
  drain(): Promise<Array<{ id: number; dsn: string; json: string; sentAt: number }>>
  deleteById(id: number): Promise<void>
  /**
   * 可选：缓存信封被淘汰 / 过期时调用，SDK 记入丢弃账本（kind 按信封内事件的类别计——
   * 一个信封里有几类事件就调几次）。不实现的话，这些丢弃接收端无从知道
   */
  onDrop?: (kind: string, reason: DropReason, count: number) => void
}

/**
 * 上报请求的请求选项（E-02，docs/SPEC.md §2.1）。两条通道与离线重放的信封都带。
 * beacon 带不了请求头：配了 headers 之后离场发送改走带请求头的 keepalive 请求。
 */
export interface TransportOptions {
  /** 自定义请求头：静态对象，或每次发送前求值的函数（刷新令牌用）。Content-Type 归 SDK，不可覆盖 */
  headers?: Record<string, string> | (() => Record<string, string>)
  /** 跨域上报带凭证（fetch credentials: 'include'）；默认不带 */
  withCredentials?: boolean
}
