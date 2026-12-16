import type { OnPageChangeCallback } from '../types'
import { bindRouteHandler } from './proxyHandler'
import { listen, onDispose } from './lifecycle'

const unifiedHref = (href: string): string => {
  try {
    return decodeURIComponent(href?.replace(`${location?.protocol}//${location?.host}`, ''))
  } catch {
    return href || ''
  }
}

/** 初始地址（SSR 安全：无 location 时为空串） */
let lastHref = typeof location !== 'undefined' ? unifiedHref(location.href) : ''

/**
 * 监听 SPA 路由变化：hashchange / popstate / history.pushState|replaceState。
 *
 * M1 修复（总纲 §3.3）：
 *  - lastHref 旧为 const 永不更新 → pushState 去重条件恒真；现每次触发后更新；
 *  - 注册发生在函数调用时（惰性），模块 import 无副作用。
 * 三样都登记到当前引擎实例，destroy 时摘除 / 解绑。history 的包装不还原：每页只装一次，
 * 调用时取当前实例的回调（见 proxyHandler）。
 */
export const onPageChange = (cb: OnPageChangeCallback): void => {
  if (typeof window === 'undefined') return
  listen(window, 'hashchange', function (e) {
    cb(e)
  })
  listen(window, 'popstate', function (e) {
    cb(e)
  })
  onDispose(
    bindRouteHandler((_data, _unused, url) => {
      const currentHref = unifiedHref(url ? String(url) : '')
      if (lastHref !== currentHref) {
        lastHref = currentHref
        cb()
      }
    })
  )
}
