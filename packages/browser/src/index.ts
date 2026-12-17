/**
 * Simple Monitor SDK - Browser Platform Adapter
 *
 * 浏览器端采集：包装/监听原生 API（error / 资源 / ...），
 * 经 client 的事件总线 → transform → transportData 上报。
 *
 * 本包不直接面向业务使用，由 @simple-monitor/web 聚合包转出。
 */

import type { InitOptions } from '@simple-monitor/types'
import { logger } from '@simple-monitor/utils'
import { getDefaultMonitorClient } from '@simple-monitor/core'
import type { MonitorClient } from '@simple-monitor/core'
import { setupReplace } from './setupReplace'
import { releaseBehaviors } from './behaviors'
import { getInstrumentedClient, setInstrumentedClient } from './currentClient'

export { setupReplace } from './setupReplace'

/** 防重入标记的键名（历史导出。web 门面自己声明同值常量；browser 的 init 幂等不依赖它） */
const INIT_FLAG = '__Monitor__init__'
export { INIT_FLAG }

/**
 * 页面级 instrumentation 的生命周期：
 *
 * 原生 API 的包装与监听每个页面只装一次，装的时候不认识任何 client；事件到来时取「当前绑定的
 * client」。init 把 client 绑上去，destroy 解绑。所以：
 *  - init 失败（缺 dsn/apikey）返回 false，不绑定、不装采集器（可修正配置后重试）；
 *  - 重复 init 同一个 client：幂等（返回 true）；
 *  - 已有绑定、换 client 再 init：告警并忽略（返回 true）——一个页面同一时刻只支持一个 client，
 *    要换实例先 destroy；
 *  - destroy 之后：包装直通（宿主行为不变、不采集），可以在同一个页面重新 init，
 *    每个事件恰好进当前绑定的那一个实例。
 * 多实例并存（同页双 client）不支持——那是多实例类化的边界，如实声明而非静默错绑。
 *
 * @param options dsn 与 apikey 必填
 * @param client 目标实例，缺省为默认全局 client
 * @returns 是否已就绪（首次成功或已初始化均为 true）
 */
export function init(
  options: InitOptions = {},
  client: MonitorClient = getDefaultMonitorClient()
): boolean {
  // 非浏览器环境（SSR/Node）：无 window 可挂载，明确拒绝而非装载后崩溃
  if (typeof window === 'undefined') {
    logger.warn('browser SDK 仅支持浏览器环境（未检测到 window），init 已跳过')
    return false
  }
  const bound = getInstrumentedClient()
  if (bound) {
    if (bound !== client) {
      logger.warn(
        'browser 监控已绑定另一个 MonitorClient 实例（一个页面同一时刻只支持一个 client），本次 init 已忽略；要换实例请先 destroy()'
      )
    }
    return true
  }
  if (!client.init(options)) return false
  setupReplace(client)
  return true
}

/**
 * 停止浏览器采集并解绑当前 client。之后可以在同一个页面重新 init。
 * 原生包装保留、此后直通（不还原：包装叠层无法安全拆除，直通等价于「没有监控」）。
 * 不销毁 client 本身——那归持有者管；门面的 destroy 会一并销毁。
 */
export function destroy(): void {
  setInstrumentedClient(null)
  releaseBehaviors()
}

/** 测试专用：解除页面 instrumentation 绑定（不还原原生补丁——jsdom 每文件独立环境） */
export function __resetInstrumentationForTest(): void {
  setInstrumentedClient(null)
}

/**
 * 主动上报一条日志/错误（手动 API，对应 README 的 log）。
 * 实现位于 core（extractErrorStack + breadcrumb + transportData.send），
 * 此处转出，避免在 browser 重新声明空函数遮蔽 core 的真实现。
 */
export {
  log,
  captureException,
  captureMessage,
  setUser,
  setTag,
  setConsent,
  setContext,
  clearContext,
  addBreadcrumb,
  track,
  time,
  flush,
} from '@simple-monitor/core'
export { trackPageView } from './behaviors'
