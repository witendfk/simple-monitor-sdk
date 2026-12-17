// @vitest-environment jsdom
/**
 * 门面透传 behavior.click（D-05）：接入方经 @simple-monitor/web 配的开关要一路到达采集层——
 * 独立文件：门面走默认 client + 全局 init 标记，需要干净的模块状态。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { resetDefaultMonitorClient, getDefaultMonitorClient } from '@simple-monitor/core'
import { __resetInstrumentationForTest } from '../../packages/browser/src/index'
import { __resetBehaviorsForTest } from '../../packages/browser/src/behaviors'
import { init as initWeb } from '../../packages/web/src/index'

describe('门面透传 behavior.click（D-05）', () => {
  beforeEach(() => {
    resetDefaultMonitorClient()
    __resetInstrumentationForTest()
    __resetBehaviorsForTest()
    delete (globalThis as Record<string, unknown>).__Monitor__init_
    document.body.innerHTML = ''
  })
  afterEach(() => {
    document.body.innerHTML = ''
    __resetInstrumentationForTest()
    __resetBehaviorsForTest()
  })

  it('经 @simple-monitor/web 开启后，点击进默认 client 的行为缓冲，产出 click 事件', () => {
    expect(
      initWeb({
        dsn: 'http://localhost/report',
        apikey: 'k',
        performance: false,
        behavior: { click: true },
      })
    ).toBe(true)
    document.body.innerHTML = '<button id="buy">购买</button>'
    document
      .getElementById('buy')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

    const client = getDefaultMonitorClient()
    const groups = (
      client.behavior as unknown as { sender: { groups: Map<string, Array<{ data: unknown }>> } }
    ).sender.groups
    const payloads = [...groups.values()]
      .flat()
      .map((p) => (p.data as { behavior: unknown }).behavior)
    expect(client.behavior.pendingCount).toBe(1)
    expect(payloads).toEqual([
      { behaviorType: 'click', selector: '#buy', tagName: 'button', text: '购买' },
    ])
  })

  it('不配 behavior.click 时门面照常 init，点击不产出 click 事件（默认关透传到采集层）', () => {
    expect(initWeb({ dsn: 'http://localhost/report', apikey: 'k', performance: false })).toBe(true)
    document.body.innerHTML = '<button id="buy">购买</button>'
    document.getElementById('buy')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(getDefaultMonitorClient().behavior.pendingCount).toBe(0)
  })
})
