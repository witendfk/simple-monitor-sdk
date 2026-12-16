/**
 * 页面级 instrumentation 的「当前绑定」。
 *
 * 原生 API 的包装与监听每个页面只装一次，装的时候不认识任何 client；事件到来时才到这里取
 * 当前绑定的 client。没有绑定（init 之前、destroy 之后）就直通：宿主行为不变，只是不采集。
 * 这样 destroy 之后可以在同一个页面重新 init——换实例不需要、也没有办法把包装重装一遍。
 */
import type { MonitorClient } from '@simple-monitor/core'

let current: MonitorClient | null = null

export function getInstrumentedClient(): MonitorClient | null {
  return current
}

export function setInstrumentedClient(client: MonitorClient | null): void {
  current = client
}
