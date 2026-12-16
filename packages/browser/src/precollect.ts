/**
 * 预采集（loader）：SDK 加载之前先把全局错误接住（L-05）。
 *
 * 场景：脚本异步加载 / 懒加载，init 之前的 JS 错误、未处理的 Promise rejection、资源加载失败
 * 没人接，直接丢。业务在入口最前面调一次 precollect()：只挂 error 与 unhandledrejection
 * 两个页面级监听，把原始事件按发生时刻入队；采集层装配时封存队列、取走全部条目，交给正式
 * 采集通道回放（replace.ts 的 replayPrecollected）。
 *
 * 这个文件不能 import 任何东西：它单独构建成 @simple-monitor/browser/precollect，要能在 SDK
 * 主体之前加载。状态挂在 window 上——loader 与 SDK 主体分两个脚本加载时也认得同一份队列。
 */

/** 一条预采集的错误：原始事件原样保留，回放时栈、位置、出错元素都不丢 */
export interface PrecollectedError {
  /** window 的 error 事件（含资源错误）或 unhandledrejection */
  type: 'error' | 'unhandledrejection'
  event: Event
  /** 发生时刻（Date.now()） */
  time: number
}

/** window 上的预采集状态。取走队列的那一侧（replace.ts）按同一个键读，两边共用这份形状 */
export interface PrecollectState {
  /** 已移交：之后的错误走正式通道，这里不再入队（否则同一条错误被收两次） */
  sealed: boolean
  queue: PrecollectedError[]
  /** 队列满了之后没接住的条数 */
  dropped: number
}

/** 状态在 window 上的键名 */
export const PRECOLLECT_KEY = '__Monitor__precollect__'

/** 队列上限：init 之前抛出上百条不同错误的页面极少见，留 100 条足够定位根因，超出的只计数 */
const MAX_QUEUE = 100

/**
 * 开始预采集。幂等；没有 window（SSR / Node）时不做任何事。
 * 采集层已经装配过（队列已封存）时也是 no-op——那时错误已经有人接，再挂一套只会重复入队。
 */
export function precollect(): void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  const globals = window as unknown as Record<string, PrecollectState | undefined>
  if (globals[PRECOLLECT_KEY]) return
  const state: PrecollectState = { sealed: false, queue: [], dropped: 0 }
  globals[PRECOLLECT_KEY] = state

  const push = (type: PrecollectedError['type'], event: Event): void => {
    if (state.sealed) return
    if (state.queue.length >= MAX_QUEUE) {
      state.dropped += 1
      return
    }
    state.queue.push({ type, event, time: Date.now() })
  }
  window.addEventListener(
    'error',
    (event) => push('error', event),
    true // 捕获阶段——资源错误必须在此阶段收
  )
  window.addEventListener('unhandledrejection', (event) => push('unhandledrejection', event))
}
