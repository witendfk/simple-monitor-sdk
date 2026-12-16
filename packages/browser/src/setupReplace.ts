/**
 * 采集编排（setupReplace）
 *
 * 把 client 绑定到页面 instrumentation，分两层：
 *  - 每个 client 一次（每调一次绑一次）：设备信息、视图标识、行为域、处理器订阅。
 *    顺序固定：先订阅（注册回调），再谈采集——否则先触发的事件没有回调可分发。
 *  - 每个页面一次：原生 API 的包装与监听。装的时候不认识任何 client，事件到来时取
 *    「当前绑定的 client」（currentClient）——所以同一个页面可以先后绑定不同的 client。
 *
 * 处理器订阅用固定 id，重复调用幂等（ADR-1 / 总纲 §3.3）；init 的幂等由 browser/init 的
 * 「已绑定」判断保证。
 */

import type { MonitorClient } from '@simple-monitor/core'
import { collectDeviceInfo } from './deviceInfo'
import { setupBehaviors } from './behaviors'
import { setInstrumentedClient } from './currentClient'
import { currentViewId } from './viewId'
import {
  listenError,
  listenUnhandledRejection,
  xhrReplace,
  fetchReplace,
  consoleReplace,
  domReplace,
  historyReplace,
  resetRouteBaseline,
  replayPrecollected,
} from './replace'
import {
  handleError,
  handleResourceError,
  handleUnhandledRejection,
  handleHttp,
  handleConsoleEvent,
  handleDomEvent,
  handleHistoryEvent,
} from './handleEvents'

/** 原生包装与监听是否已经装过（每个页面一次；destroy 不卸载，解绑后它们直通） */
let installed = false

/**
 * 把 client 绑定到页面 instrumentation（当前绑定的 client 换成它）。
 */
export function setupReplace(client: MonitorClient): void {
  setInstrumentedClient(client)
  // 0. 采集设备信息（一次性写入 transport，上报信封复用）；初始化路由视图标识
  client.transport.deviceInfo = collectDeviceInfo()
  client.viewId = currentViewId()
  // 行为域采集（M7 ADR-8）：PV / 停留时长 / 曝光 / 声明式埋点 / 白屏检测
  setupBehaviors(client)

  // 1. 先订阅处理器（注册回调到事件总线）
  handleError(client)
  handleResourceError(client)
  handleUnhandledRejection(client)
  handleHttp(client)
  handleConsoleEvent(client)
  handleDomEvent(client)
  handleHistoryEvent(client)

  // 2. 原生 API 采集器：每个页面只装一次；已经装过就只复位路由基线
  if (installed) {
    resetRouteBaseline()
  } else {
    installed = true
    listenError()
    listenUnhandledRejection()
    xhrReplace()
    fetchReplace()
    consoleReplace()
    domReplace()
    historyReplace()
  }
  // 3. 预采集的错误（L-05）：采集器已就位，此刻封存队列并回放——晚于这一步的错误走正式通道。
  //    校验失败根本走不到这里（init 在装配前返回 false），队列原样留给下一次成功的 init
  replayPrecollected(client)
}
