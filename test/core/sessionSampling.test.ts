/**
 * H-04：行为域的采样是会话级的——同一个会话要么整段采、要么整段不采。
 *
 * 修复前是逐事件随机：trackSampleRate 0.5 时每个事件各掷一次，同一个用户的行为被砍掉一半，
 * 漏斗、路径这类需要连续性的分析全部失真（A 采了、B 没采，看起来像流失）。
 */
import { describe, it, expect, vi } from 'vitest'
import { MonitorClient } from '@simple-monitor/core'
import { sessionBucket } from '../../packages/core/src/sampling'
import { LIMITS } from '@simple-monitor/protocol'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

/** 找第一个满足条件的会话 id。搜索有上限：条件不可能成立时（实现退化了）明确失败，而不是挂死 */
function findSession(predicate: (id: string) => boolean, what: string): string {
  for (let i = 0; i < 100_000; i++) {
    const id = `sess-${i}`
    if (predicate(id)) return id
  }
  throw new Error(`前 10 万个会话里没找到「${what}」`)
}

/** 固定会话 id 的 client，track() count 次，返回它（预算用量从 behaviorBudgetUsed 读） */
function clientWithSession(
  sessionId: string,
  options: Record<string, unknown> = {}
): MonitorClient {
  const client = new MonitorClient()
  client.init({ ...baseOptions, ...options } as never)
  vi.spyOn(client.session, 'getSessionId').mockReturnValue(sessionId)
  return client
}

const sampledIn = (): string =>
  findSession((id) => sessionBucket(id, 'track') < 0.5, 'track 采中的会话')
const sampledOut = (): string =>
  findSession((id) => sessionBucket(id, 'track') >= 0.5, 'track 未采中的会话')

describe('H-04：会话级采样', () => {
  it('采中的会话：不到上限时逐条都采（修复前 400 条只会采到约 200 条）', () => {
    const client = clientWithSession(sampledIn(), { trackSampleRate: 0.5 })
    for (let i = 0; i < 400; i++) client.track(`evt-${i}`)
    expect(client.behavior.behaviorBudgetUsed).toBe(400)
  })

  it('未采中的会话：track() 1000 次，一条都不采', () => {
    const client = clientWithSession(sampledOut(), { trackSampleRate: 0.5 })
    for (let i = 0; i < 1000; i++) client.track(`evt-${i}`)
    expect(client.behavior.behaviorBudgetUsed).toBe(0)
  })

  it('采中的会话：track() 1000 次，采到会话上限为止', () => {
    const client = clientWithSession(sampledIn(), { trackSampleRate: 0.5 })
    for (let i = 0; i < 1000; i++) client.track(`evt-${i}`)
    expect(client.behavior.behaviorBudgetUsed).toBe(LIMITS.maxBehaviorPerSession)
  })

  it('决定是 sessionId 的函数：换一个 client 实例、换一批事件，同一个会话结论不变', () => {
    const sampledInId = sampledIn()
    const first = clientWithSession(sampledInId, { trackSampleRate: 0.5 })
    first.track('a')
    expect(first.behavior.behaviorBudgetUsed).toBe(1)
    const again = clientWithSession(sampledInId, { trackSampleRate: 0.5 })
    again.track('b')
    expect(again.behavior.behaviorBudgetUsed).toBe(1)

    const out = clientWithSession(sampledOut(), { trackSampleRate: 0.5 })
    out.track('a')
    out.track('b')
    expect(out.behavior.behaviorBudgetUsed).toBe(0)
  })

  it('track 与 api 两个域各自分桶：存在 track 采中而 api 未采中的会话', () => {
    const id = findSession(
      (id) => sessionBucket(id, 'track') < 0.5 && sessionBucket(id, 'api') >= 0.5,
      'track 采中而 api 未采中的会话'
    )
    const client = clientWithSession(id, { trackSampleRate: 0.5, apiSampleRate: 0.5 })
    client.track('sampled')
    client.behavior.sendApi({
      method: 'GET',
      url: '/api/list',
      status: 200,
      durationMs: 5,
      slow: false,
    })
    expect(client.behavior.behaviorBudgetUsed).toBe(1)
    expect(client.behavior.pendingCount).toBe(1) // 只有那条 track；api 明细没进缓冲
  })

  it('桶位近似均匀：1 万个会话在 0.5 下采中 45%~55%，在 0.1 下 7%~13%', () => {
    const buckets = Array.from({ length: 10_000 }, (_, i) => sessionBucket(`bucket-${i}`, 'track'))
    const ratio = (rate: number): number =>
      buckets.filter((bucket) => bucket < rate).length / buckets.length
    expect(ratio(0.5)).toBeGreaterThan(0.45)
    expect(ratio(0.5)).toBeLessThan(0.55)
    expect(ratio(0.1)).toBeGreaterThan(0.07)
    expect(ratio(0.1)).toBeLessThan(0.13)
    // 桶位只依赖 sessionId：同一个 id 反复算结果一致
    expect(sessionBucket('bucket-7', 'track')).toBe(sessionBucket('bucket-7', 'track'))
  })
})
