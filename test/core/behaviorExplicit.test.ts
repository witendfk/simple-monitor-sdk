/**
 * 行为埋点显式化（默认关闭）+ 全局属性事件级 tags：
 *  - 不开启 behavior 配置：init 不自动产生 PV/dwell（采集决定权在接入方）
 *  - 显式开启：自动 PV/dwell 照常
 *  - 手动形态：trackPageView() 不受 behavior 开关限制
 *  - setTag 全局属性 → track 事件级 tags 快照（分析维度）
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MonitorClient } from '../../packages/core/src/client'
import { getDefaultMonitorClient } from '../../packages/core/src/global'
import { trackPageView, __resetInstrumentationForTest } from '../../packages/browser/src/index'
import { setupReplace } from '../../packages/browser/src/setupReplace'
import { __resetBehaviorsForTest } from '../../packages/browser/src/behaviors'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

describe('行为埋点显式化（默认关闭）', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    __resetInstrumentationForTest()
    __resetBehaviorsForTest()
  })
  afterEach(() => {
    __resetInstrumentationForTest()
    __resetBehaviorsForTest()
  })

  it('默认关闭：init 不带 behavior 时，PV/dwell 不自动产生', () => {
    const client = new MonitorClient()
    client.init(baseOptions as never)
    setupReplace(client)
    // 自动路径不触发：无任何 PV/dwell 入队
    expect(client.behavior.pendingCount).toBe(0)
    expect(client.options.behavior.pageView).toBe(false)
    expect(client.options.behavior.dwell).toBe(false)
  })

  it('显式开启：behavior.pageView 时首屏 PV 自动产生；手动 trackPageView 不受开关限制', () => {
    // 公开 trackPageView() 绑默认 client——测试直接以默认实例为被测对象
    const client = getDefaultMonitorClient()
    client.init({ ...baseOptions, behavior: { pageView: true } } as never)
    setupReplace(client)
    expect(client.behavior.pendingCount).toBe(1) // 首屏 PV 自动

    // 关闭后手动调用仍生效（去重：同 URL 不重复）
    client.options.behavior.pageView = false
    trackPageView()
    expect(client.behavior.pendingCount).toBe(1) // 同 URL 去重
    window.history.pushState({}, '', '/other-page')
    trackPageView()
    expect(client.behavior.pendingCount).toBe(2) // 新 URL → 手动 PV 入队
  })

  it('C-20 disabled 对行为域同样生效：自动 PV 与 track() 都不入队', () => {
    // 独立 client：默认实例已被前面的用例 init 过，再 init 是幂等 no-op，disabled 会绑不上
    const client = new MonitorClient()
    client.init({ ...baseOptions, disabled: true, behavior: { pageView: true } } as never)
    setupReplace(client)
    client.track('x')

    // 修复前：disabled 只在错误/性能通道消费，首屏 PV 与 track 事件照常入队
    expect(client.behavior.pendingCount).toBe(0)
  })

  it('C-20 对照：同样的配置不带 disabled，首屏 PV 与 track 事件照常入队（上一条不是空过）', () => {
    const client = new MonitorClient()
    client.init({ ...baseOptions, behavior: { pageView: true } } as never)
    setupReplace(client)
    client.track('x')

    expect(client.behavior.pendingCount).toBeGreaterThan(0)
  })

  it('全局属性：setTag 后 track 事件自动快照 tags（事件级维度）', () => {
    const client = new MonitorClient()
    client.init({ ...baseOptions, trackSampleRate: 1 } as never)
    client.setTag('plan', 'pro')
    client.setTag('exp', 'checkout-v2')
    client.track('submit_order', { price: 99 })

    // 从 BehaviorTracker 内部 sender 缓冲校验（测试观测口）
    const sender = (
      client.behavior as unknown as {
        sender: { groups: Map<string, Array<{ data: { behavior: { tags?: unknown } } }>> }
      }
    ).sender
    const payloads = [...sender.groups.values()].flat()
    const trackPayload = payloads.find((p) => p.data.behavior?.behaviorType === 'track') as
      | { data: { behavior: { tags?: Record<string, string>; props?: unknown } } }
      | undefined
    expect(trackPayload).toBeTruthy()
    expect(trackPayload!.data.behavior.tags).toEqual({ plan: 'pro', exp: 'checkout-v2' })
  })

  it('无 tags 时不写 tags 字段（协议字段缺省）', () => {
    const client = new MonitorClient()
    client.init({ ...baseOptions, trackSampleRate: 1 } as never)
    client.track('plain_event')
    const sender = (
      client.behavior as unknown as {
        sender: { groups: Map<string, Array<{ data: { behavior: { tags?: unknown } } }>> }
      }
    ).sender
    const payloads = [...sender.groups.values()].flat()
    const trackPayload = payloads.find((p) => p.data.behavior?.behaviorType === 'track') as
      | { data: { behavior: { tags?: unknown } } }
      | undefined
    expect(trackPayload!.data.behavior.tags).toBeUndefined()
  })
})
