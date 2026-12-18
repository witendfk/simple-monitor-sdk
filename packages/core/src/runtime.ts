/**
 * 运行时适配（E-01，docs/SPEC.md §2.1「运行时适配」）：SDK 对宿主环境的依赖——发请求、离场发送、
 * 离线存储、离场 / 恢复 / 网络恢复信号——收在 RuntimeAdapter 后面，经 init({ runtime }) 注入，
 * 不注入用下面的浏览器实现。策略（重试 / 退避 / gzip / 拆批 / 记账）留在 BatchSender，换适配不换策略。
 * 成员都是调用时才碰全局，导入本模块不碰 window（sideEffects: false 成立）。
 */
import { logger } from '@simple-monitor/utils'
import type { RuntimeAdapter } from '@simple-monitor/types'

/** 到点中断请求；旧环境没有 AbortSignal.timeout 时不限时（BatchSender 自己的停等上限兜底） */
function abortAt(ms: number): AbortSignal | undefined {
  try {
    return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(ms)
      : undefined
  } catch {
    return undefined
  }
}

function hasWindow(): boolean {
  return typeof window !== 'undefined' && typeof window.addEventListener === 'function'
}

function hasDocument(): boolean {
  return typeof document !== 'undefined' && typeof document.addEventListener === 'function'
}

/**
 * 浏览器运行时适配（缺省）：fetch keepalive / navigator.sendBeacon / IndexedDB（storage 缺省，由
 * BatchSender 取页面级共享的 EnvelopeCache）/ pagehide·pageshow·visibilitychange / online。
 * 不注入 runtime 时两条通道用的就是它，行为与收拢之前逐条相同。
 */
export const browserRuntime: RuntimeAdapter = {
  async request(url, req) {
    const init: RequestInit = {
      method: req.method,
      headers: req.headers,
      body: req.body as BodyInit,
      keepalive: req.keepalive,
    }
    if (req.withCredentials) init.credentials = 'include'
    const signal = abortAt(req.timeoutMs)
    if (signal) init.signal = signal
    const res = await fetch(url, init)
    return {
      ok: res.ok,
      status: res.status,
      getHeader: (name: string): string | null => res.headers.get(name),
    }
  },

  sendBeacon(url, body) {
    const beacon = (
      globalThis as { navigator?: { sendBeacon?(url: string, body: string): boolean } }
    ).navigator?.sendBeacon
    return typeof beacon === 'function'
      ? Boolean(beacon.call(globalThis.navigator, url, body))
      : false
  },

  onLeaving(cb) {
    if (!hasWindow()) return () => {}
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') cb()
    }
    window.addEventListener('pagehide', cb)
    if (hasDocument()) document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', cb)
      if (hasDocument()) document.removeEventListener('visibilitychange', onVisibility)
    }
  },

  onActive(cb) {
    if (!hasWindow()) return () => {}
    const onVisibility = (): void => {
      if (document.visibilityState !== 'hidden') cb()
    }
    window.addEventListener('pageshow', cb)
    if (hasDocument()) document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pageshow', cb)
      if (hasDocument()) document.removeEventListener('visibilitychange', onVisibility)
    }
  },

  onOnline(cb) {
    if (!hasWindow()) return () => {}
    window.addEventListener('online', cb)
    return () => window.removeEventListener('online', cb)
  },
}

const isRuntimeAdapter = (value: unknown): value is RuntimeAdapter =>
  !!value &&
  typeof value === 'object' &&
  typeof (value as { request?: unknown }).request === 'function'

/**
 * init 传入的 runtime 收敛：合法原样用，不合法（没有 request 函数）报错并回落浏览器实现。
 * 只看 request——其余成员缺哪个用哪个的浏览器实现。
 */
export function normalizeRuntime(value: unknown): RuntimeAdapter {
  if (isRuntimeAdapter(value)) return value
  logger.error('runtime 不是合法的运行时适配（需要 request 函数），已回落浏览器实现')
  return browserRuntime
}
