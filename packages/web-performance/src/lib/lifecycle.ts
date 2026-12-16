/**
 * 引擎实例的生命周期登记。
 *
 * 引擎里的监听、定时器、PerformanceObserver 一律经由这里登记，归属「当前实例」，destroy() 时
 * 统一撤掉。不这样做的话，门面 destroy 之后旧实例的回调还会被页面事件唤醒，同一个页面也
 * 没法干净地重新 init（L-07）。
 *
 * 归属规则是「最近一次开始构造的实例」。引擎的模块级状态本就是单例语义，同一时刻只支持一个
 * 活着的实例；destroy 之后可以再建新的。
 */

/** 清理动作：摘监听 / 取消定时器 / 断开 observer */
export type Disposer = () => void

let active: Disposer[] | null = null

/** 实例开始构造：之后的登记都归它，直到 endLifecycle */
export function beginLifecycle(): Disposer[] {
  active = []
  return active
}

/** 实例销毁：执行全部清理动作；之后它不再接收登记 */
export function endLifecycle(disposers: Disposer[]): void {
  if (active === disposers) active = null
  for (const dispose of disposers.splice(0)) {
    try {
      dispose()
    } catch {
      /* 清理动作不允许抛：对象可能已被页面或别的代码动过 */
    }
  }
}

/** 登记一项清理动作；没有活着的实例时丢弃（页面级事实用的资源不该走这里） */
export function onDispose(dispose: Disposer): void {
  if (active) active.push(dispose)
}

/**
 * 可撤销的监听。
 * `page` 为 true 表示这是页面级事实（如「页面首次隐藏时间」）：不随实例销毁——页面事实跨实例
 * 成立，摘掉的话 destroy 之后新建的实例永远等不到那次事件。
 */
export function listen(
  target: EventTarget,
  type: string,
  listener: EventListenerOrEventListenerObject,
  options?: boolean | AddEventListenerOptions,
  page = false
): void {
  target.addEventListener(type, listener, options)
  if (!page) onDispose(() => target.removeEventListener(type, listener, options))
}

/** 可撤销的定时器：实例销毁时取消 */
export function later(fn: () => void, ms?: number): void {
  const timer = setTimeout(fn, ms)
  onDispose(() => clearTimeout(timer))
}
