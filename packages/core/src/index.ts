/**
 * Simple Monitor SDK - Core Module（M1 门面）
 *
 * 面向两类消费者：
 *  1. 平台包（browser/vue/react/web）：优先持有 MonitorClient 实例传递；
 *     不传时回落默认 client（getDefaultMonitorClient）。
 *  2. 默认 client 便捷入口：`log` / `captureException` / `track` / `flush` / `subscribeEvent` /
 *     `triggerHandlers` / `initCore` 都在调用时才取默认 client。导入本包不创建实例、不挂任何监听
 *     （package.json 声明了 sideEffects: false，打包器可以整体摇掉没用到的部分）。
 *     要拿默认 client 的成员，用 `getDefaultMonitorClient().transport` 之类的取法。
 */

import type { InitOptions } from '@simple-monitor/types'
import { getDefaultMonitorClient } from './global'

// ---- 数据转换（纯函数） ----
export {
  httpTransform,
  resourceTransform,
  handleConsole,
  CROSS_ORIGIN_THRESHOLD,
} from './transformData'

// ---- 核心类（ADR-1：状态随实例走） ----
export { MonitorClient } from './client'
export { HandlerRegistry } from './subscribe'
export type { ReplaceHandler, ReplaceCallback } from './subscribe'
export { SilentFlags } from './flags'
export { Breadcrumb } from './breadcrumb'
export { Options, createTraceParent } from './options'
export { TransportData } from './transportData'
export type { TransportDeps } from './transportData'

// ---- 纯函数工具 ----
export { createErrorId, clearDedup, getRealPath, getRealPageOrigin, hashCode } from './errorId'
export { isDefaultIgnored, DEFAULT_IGNORE_ERRORS, DEFAULT_IGNORE_URLS } from './defaultIgnores'
// 帧的业务代码标记（E-04）：定位帧——去重键与服务端指纹同一口径；规则的校验与判定是内部实现，不导出
export { locateFrame, type FrameRules } from './frames'

// ---- M2 可靠性引擎 ----
export { BatchSender, FLUSH_INTERVAL_MS, MAX_BATCH_EVENTS, type EnvelopeStore } from './batchSender'
export { EnvelopeCache } from './idbCache'
export type { CachedEnvelope } from './idbCache'
export { SessionManager } from './session'
export { toErrorEvent, toPerfEvent, toPerfMetric, buildEnvelope } from './envelope'
// 运行时适配与请求选项（E-01 / E-02）：缺省的浏览器实现；适配的形状定义在 types 包，这里转出方便自建
export { browserRuntime } from './runtime'
export type {
  RuntimeAdapter,
  RuntimeRequest,
  RuntimeResponse,
  RuntimeEnvelopeStore,
  TransportOptions,
} from '@simple-monitor/types'

// ---- 全局与日志 ----
export { getDefaultMonitorClient, resetDefaultMonitorClient, silentConsoleScope } from './global'
export { logger } from '@simple-monitor/utils'

// ---- 手动上报 ----
export { log, logToClient, track, time, flush } from './external'
export {
  captureException,
  captureMessage,
  captureExceptionToClient,
  captureMessageToClient,
  setUser,
  setTag,
  setConsent,
  setContext,
  clearContext,
  addBreadcrumb,
  addBreadcrumbToClient,
  type CaptureHint,
  type ManualBreadcrumb,
} from './external'
export { matchesPattern } from './matchPattern'

// ============ 默认 client 便捷入口（单例语义收敛到这里，调用时取实例） ============

/**
 * 订阅默认 client 的事件总线。
 * 新代码请使用 `client.registry.subscribe({ type, callback, id })`（显式 id 幂等）。
 */
export function subscribeEvent(handler: import('./subscribe').ReplaceHandler): boolean {
  return getDefaultMonitorClient().registry.subscribe(handler)
}

/** 触发默认 client 总线上的某类事件 */
export function triggerHandlers(type: string, data: any): void {
  getDefaultMonitorClient().registry.trigger(type, data)
}

/**
 * 初始化默认 client。
 * 返回 false 表示校验失败（缺 dsn/apikey），调用方应跳过后续采集器装载。
 */
export function initCore(options: InitOptions = {}): boolean {
  return getDefaultMonitorClient().init(options)
}
