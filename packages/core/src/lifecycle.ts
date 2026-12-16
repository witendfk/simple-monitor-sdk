/**
 * 通道的离场生命周期（错误/性能通道与行为通道同语义，§3.3 P1）：
 * pagehide / hidden → onLeaving（立即 beacon 排空缓冲），pageshow / visible → onActive（恢复缓冲）。
 *
 * 返回摘除函数，通道 destroy 时调用。不摘的话，同页反复 init（门面 destroy 后重新 init）
 * 会一轮一轮累积；摘掉之后旧通道也不会再被页面事件唤醒。
 */
export function bindChannelLifecycle(onLeaving: () => void, onActive: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {}
  }
  const doc = window.document
  const onVisibility = (): void => {
    if (doc.visibilityState === 'hidden') onLeaving()
    else onActive()
  }
  window.addEventListener('pagehide', onLeaving)
  window.addEventListener('pageshow', onActive)
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', onVisibility)
  }
  return () => {
    window.removeEventListener('pagehide', onLeaving)
    window.removeEventListener('pageshow', onActive)
    if (doc && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('visibilitychange', onVisibility)
    }
  }
}
