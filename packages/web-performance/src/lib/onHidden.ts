import type { OnHiddenCallback } from '../types'
import { listen } from './lifecycle'

/**
 * 页面隐藏监听：visibilitychange + pagehide 双保险（部分浏览器 visibilitychange 有 bug）。
 * once=true 时触发后自动解绑。
 * page=true 表示页面级事实（跨实例成立），不随引擎实例销毁而摘除。
 */
export const onHidden = (cb: OnHiddenCallback, once?: boolean, page?: boolean): void => {
  // SSR/node 环境：无事件订阅能力即 no-op（监控引擎不允许在非浏览器环境崩溃）
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  const onHiddenOrPageHide = (event: Event): void => {
    if (event.type === 'pagehide' || document.visibilityState === 'hidden') {
      cb(event)
      if (once) {
        window.removeEventListener('visibilitychange', onHiddenOrPageHide, true)
        window.removeEventListener('pagehide', onHiddenOrPageHide, true)
      }
    }
  }
  listen(window, 'visibilitychange', onHiddenOrPageHide, true, page)
  listen(window, 'pagehide', onHiddenOrPageHide, true, page)
}
