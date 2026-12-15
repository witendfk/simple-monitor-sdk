/**
 * 行为域 DOM 侧采集（M7，ADR-8 + 增补细则）
 *
 * 覆盖：首次 PV / 路由 PV（handleHistoryEvent 调 trackPageView）/ 停留时长
 * （visibilitychange 累计可见时长，离场 flush）/ 声明式埋点（data-track 点击、
 * form submit、data-expose 曝光）/ 白屏检测（load 后视口采样）。
 *
 * 纪律（ADR-8 增补）：曝光需 500ms 有效停留 + 同 selector 1s 节流 + 每 view 去重；
 * PV 同 URL 连续合并；监听均为 addEventListener（不与 ADR-3 的原生包装冲突）。
 */
import type { MonitorClient } from '@simple-monitor/core'
import { getDefaultMonitorClient } from '@simple-monitor/core'
import { isHashRoute } from '@simple-monitor/utils'

/** 曝光停留定时器的元素挂载标记 */
interface ExposeElement extends HTMLElement {
  __exposeTimer?: ReturnType<typeof setTimeout>
}

let lastPvUrl: string | undefined = undefined
/** 曝光去重：viewId + 埋点名 */
const exposed = new Set<string>()
/** 曝光节流：selector → 上次触发时间 */
const exposeThrottle = new Map<string, number>()
let dwellStart = 0
let dwellAccumulated = 0
let dwellHidden = false
let initialized = false

function pageUrl(): string {
  try {
    // hash 路由是页面身份的一部分。只取 pathname + search 的话，hash 路由的 SPA 整个会话都是
    // 同一个 URL，路由变化被 trackPageViewInternal 的同 URL 去重合并成 1 条 PV。
    // 页内锚点（#section-2）不算路由，与出口策略、视图标识共用 isHashRoute 这一条判定
    const route = isHashRoute(location.hash) ? location.hash : ''
    return `${location.pathname}${location.search}${route}`
  } catch {
    return '/'
  }
}

function loadType(): 'navigate' | 'reload' | 'back_forward' {
  try {
    const nav = performance.getEntriesByType('navigation')[0] as
      | PerformanceNavigationTiming
      | undefined
    if (nav) return nav.type as 'navigate' | 'reload' | 'back_forward'
  } catch {
    /* 旧浏览器退化 */
  }
  return 'navigate'
}

/** 来源归因（M8 visits 前置）：referrer 主机 + UTM 参数（仅首次加载 PV 携带） */
function attribution(): {
  referrerHost?: string
  utmSource?: string
  utmMedium?: string
  utmCampaign?: string
} {
  const out: ReturnType<typeof attribution> = {}
  try {
    const ref = document.referrer
    if (ref) {
      const host = new URL(ref).hostname
      if (host && host !== location.hostname) out.referrerHost = host.slice(0, 128)
    }
    const q = new URLSearchParams(location.search)
    const us = q.get('utm_source')
    const um = q.get('utm_medium')
    const uc = q.get('utm_campaign')
    if (us) out.utmSource = us.slice(0, 128)
    if (um) out.utmMedium = um.slice(0, 128)
    if (uc) out.utmCampaign = uc.slice(0, 128)
  } catch {
    /* 解析失败不阻塞 PV */
  }
  return out
}

/** PV（自动模式：首次加载由 setupBehaviors 调；路由变化由 handleHistoryEvent 调——均需 behavior.pageView 显式开启） */
export function trackPageViewInternal(
  client: MonitorClient,
  forcedLoadType?: 'navigate' | 'reload' | 'back_forward',
  isFirstLoad = false
): void {
  const url = pageUrl()
  // 同 URL 连续 PV 合并（防 replaceState 刷 URL 重复上报——ADR-8 增补 1）
  if (url === lastPvUrl) return
  lastPvUrl = url
  client.behavior.sendBehavior({
    behaviorType: 'page_view',
    url,
    loadType: forcedLoadType,
    // 来源归因仅在首次加载 PV 携带（SPA 内部路由不改变来源）
    ...(isFirstLoad ? attribution() : {}),
  })
}

/**
 * 手动 PV（公开 API，接入方显式调用）：SPA 在 router 钩子里自行决定上报时机。
 * 复用自动模式的同 URL 去重；`attribution: true` 携带来源归因（手动首屏 PV 用）。
 */
export function trackPageView(options: { attribution?: boolean } = {}): void {
  trackPageViewInternal(getDefaultMonitorClient(), undefined, options.attribution === true)
}

/**
 * 停留时长：visibilitychange 累计可见时间，hidden/pagehide 结算（§3.3 P1）。
 * 只在可见期计时：hidden 后 pagehide 不再追加后台时间；同一段可见时长只结算一次
 * （hidden 已结算后，pagehide 贡献 0ms，不再产生第二条 dwell）。
 */
function setupDwell(client: MonitorClient): void {
  dwellStart = Date.now()
  // countSegment：本次结算是否计入「dwellStart → now」段。hidden 转换时结算的是
  // 刚结束的可见段（计入）；hidden 期 pagehide 的段是后台时间（不计入）。
  const settle = (now: number, countSegment: boolean): void => {
    const activeMs = dwellAccumulated + (countSegment ? now - dwellStart : 0)
    dwellAccumulated = 0
    dwellStart = now
    if (activeMs >= 1000) {
      client.behavior.sendBehavior({
        behaviorType: 'page_dwell',
        activeMs,
        startTime: now - activeMs,
        endTime: now,
      })
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      dwellHidden = true
      settle(Date.now(), true)
    } else {
      dwellHidden = false
      dwellStart = Date.now()
    }
  })
  window.addEventListener('pagehide', () => {
    // 现代浏览器关页前必先 hidden（彼时已结算，此处贡献 0ms——后台停留不计入）；
    // 兜底可见期直接关闭的路径（dwellHidden=false，结算可见段）。离场 flush 由行为通道生命周期负责。
    settle(Date.now(), !dwellHidden)
  })
}

/** 声明式埋点：data-track（点击）/ form data-track（提交）/ data-expose（曝光） */
function setupDeclarative(client: MonitorClient): void {
  // 点击委托（capture 阶段，含 data-track 的最近祖先）
  document.addEventListener(
    'click',
    (e) => {
      const target = (e.target as HTMLElement | null)?.closest?.(
        '[data-track]'
      ) as HTMLElement | null
      if (!target) return
      const name = target.getAttribute('data-track')
      if (!name) return
      let props: Record<string, unknown> | undefined
      const raw = target.getAttribute('data-track-props')
      if (raw) {
        try {
          props = JSON.parse(raw)
        } catch {
          /* 非法 JSON：忽略 props */
        }
      }
      client.behavior.sendBehavior({
        behaviorType: 'track',
        name,
        props,
        from: 'declarative',
      })
    },
    { capture: true }
  )

  // 表单提交（capture 阶段；data-track 挂在 form 上）
  document.addEventListener(
    'submit',
    (e) => {
      const form = e.target as HTMLFormElement
      const name = form.getAttribute('data-track')
      if (!name) return
      client.behavior.sendBehavior({ behaviorType: 'track', name, from: 'declarative' })
    },
    { capture: true }
  )

  // 曝光：data-expose 元素进入视口且停留 ≥500ms 才算有效（ADR-8 增补 3）
  if (typeof IntersectionObserver === 'undefined') return
  const dwellMs = 500
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const el = entry.target as ExposeElement
        const name = el.getAttribute('data-expose')
        if (!name) continue
        const selector = `[data-expose="${name}"]`
        if (entry.isIntersecting) {
          const key = `${client.viewId}:${name}`
          if (exposed.has(key)) continue // 每 view 去重
          const last = exposeThrottle.get(selector) ?? 0
          if (Date.now() - last < 1000) continue // 同 selector 1s 节流
          el.__exposeTimer = setTimeout(() => {
            if (!exposed.has(key)) {
              exposed.add(key)
              exposeThrottle.set(selector, Date.now())
              client.behavior.sendBehavior({
                behaviorType: 'expose',
                name,
                selector,
                dwellMs,
              })
            }
          }, dwellMs)
        } else if (el.__exposeTimer) {
          clearTimeout(el.__exposeTimer)
          el.__exposeTimer = undefined
        }
      }
    },
    { threshold: 0.5 }
  )
  // 动态 DOM：轮询扫描（演示级实现；MutationObserver 增强留演进）
  const scan = (): void => {
    document.querySelectorAll('[data-expose]:not([data-expose-done])').forEach((el) => {
      el.setAttribute('data-expose-done', '1')
      observer.observe(el)
    })
  }
  scan()
  window.addEventListener('load', scan)
}

/** 白屏检测：对视口 4×4 采样点做 elementsFromPoint，全部无内容判定白屏 */
function detectWhiteScreen(client: MonitorClient): void {
  try {
    const w = window.innerWidth
    const h = window.innerHeight
    let empty = 0
    const total = 16
    for (let i = 1; i <= 4; i++) {
      for (let j = 1; j <= 4; j++) {
        const els = document.elementsFromPoint((w * i) / 5, (h * j) / 5)
        const top = els.find((el) => el !== document.documentElement && el !== document.body)
        if (!top) empty += 1
      }
    }
    if (empty === total) {
      // 白屏：走错误主通道（错误 100% 采样），type 开放枚举
      void client.transport.send({
        type: 'WHITE_SCREEN',
        message: 'blank screen detected (16 sampled points empty)',
      } as unknown as Parameters<typeof client.transport.send>[0])
    }
  } catch {
    /* 检测失败不影响宿主 */
  }
}

/**
 * load 之后 2 秒检测一次。init 可能晚于 load（脚本异步加载、SPA 延迟启动），那时 load 事件
 * 不会再触发——原来只挂 load 监听，这种页面上白屏检测整页都不跑。文档已是 complete 就直接调度。
 */
function setupWhiteScreen(client: MonitorClient): void {
  const schedule = (): void => {
    setTimeout(() => detectWhiteScreen(client), 2000)
  }
  if (document.readyState === 'complete') {
    schedule()
    return
  }
  window.addEventListener('load', schedule, { once: true })
}

/** 装配全部行为采集器（setupReplace 末尾调用一次；幂等） */
/** 测试专用：复位 setupBehaviors 的幂等标志（jsdom 每用例独立环境依赖此口） */
export function __resetBehaviorsForTest(): void {
  initialized = false
  lastPvUrl = undefined
}

export function setupBehaviors(client: MonitorClient): void {
  if (initialized || typeof window === 'undefined' || typeof document === 'undefined') return
  initialized = true
  // 行为埋点域默认全关（采集决定权在接入方，量由接入方负责）：
  // PV/dwell 仅在 init behavior 显式开启时自动；手动形态 trackPageView() 不受此限。
  // 曝光（data-expose 声明式）、代码埋点（data-track/track()）本就是显式声明，白屏属稳定性，均不受此限。
  if (client.options.behavior.pageView) {
    trackPageViewInternal(client, loadType(), true)
  }
  if (client.options.behavior.dwell) {
    setupDwell(client)
  }
  setupDeclarative(client)
  setupWhiteScreen(client)
}
