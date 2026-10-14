/**
 * 手动上报标记（S1）：captureException/captureMessage 等业务主动上报的事件
 * 不受标准错误过滤（ignoreErrors/allowUrls/denyUrls）约束——过滤器的语义是
 * 「抑制自动采集的噪声」，业务显式调用的上报是明确意图，一律放行。
 * WeakSet 标记不进 wire（协议字段零改动）。
 */
const manualPayloads = new WeakSet<object>()

export function markManualCapture(data: object): void {
  manualPayloads.add(data)
}

export function isManualCapture(data: unknown): boolean {
  return data !== null && typeof data === 'object' && manualPayloads.has(data)
}
