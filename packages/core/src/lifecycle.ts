/**
 * 通道的离场生命周期（错误/性能通道与行为通道同语义，§3.3 P1）：离场 → onLeaving，恢复 → onActive。
 * 信号来自运行时适配（E-01），适配没有的用浏览器实现的。返回摘除函数，通道 destroy 时调用——
 * 不摘的话同页反复 init 会一轮一轮累积。信号源是注入进来的：订阅 / 退订抛错都在这里消化。
 */
import { logger } from '@simple-monitor/utils'
import type { RuntimeAdapter } from '@simple-monitor/types'
import { browserRuntime } from './runtime'

export function bindChannelLifecycle(
  runtime: RuntimeAdapter,
  onLeaving: () => void,
  onActive: () => void
): () => void {
  const offs: Array<() => void> = []
  const bind = (subscribe: ((cb: () => void) => () => void) | undefined, cb: () => void): void => {
    if (typeof subscribe !== 'function') return
    try {
      const off = subscribe(cb)
      if (typeof off === 'function') offs.push(off)
    } catch (error) {
      logger.error('runtime 生命周期信号订阅失败:', error)
    }
  }
  bind(runtime.onLeaving ?? browserRuntime.onLeaving, onLeaving)
  bind(runtime.onActive ?? browserRuntime.onActive, onActive)
  return () => {
    for (const off of offs) {
      try {
        off()
      } catch (error) {
        logger.error('runtime 生命周期信号退订失败:', error)
      }
    }
  }
}
