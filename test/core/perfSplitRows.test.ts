/**
 * S2 性能结构化拆行：toPerfEvent 把需要分位/分布聚合的 detail 字段提为独立指标行
 * （CH perf_stats 按 metric_name 自动聚合）；原行保留（加性）。
 */
import { describe, it, expect } from 'vitest'
import { toPerfEvent } from '../../packages/core/src/envelope'

describe('toPerfEvent 结构化拆行（S2）', () => {
  it('navigation-timing 拆出 ttfb + nt-* 九段（ms），原行保留', () => {
    const event = toPerfEvent({
      'navigation-timing': {
        value: 2600,
        detail: {
          pageLoad: 2600,
          dnsLookup: 12.4,
          initialConnection: 30,
          ssl: 20,
          ttfb: 180.2,
          contentDownload: 45,
          domParse: 320,
          deferExecuteDuration: 66,
          domContentLoadedCallback: 8,
          resourceLoad: 400,
        },
      },
    })
    expect(event).toBeTruthy()
    const names = event!.metrics.map((m) => m.name)
    // 原行保留（加性）
    expect(names).toContain('navigation-timing')
    // 拆行齐全
    for (const n of [
      'ttfb',
      'nt-dns',
      'nt-tcp',
      'nt-ssl',
      'nt-download',
      'nt-dom-parse',
      'nt-defer-exec',
      'nt-dcl-callback',
      'nt-resource-load',
    ]) {
      expect(names).toContain(n)
    }
    const ttfb = event!.metrics.find((m) => m.name === 'ttfb')
    expect(ttfb?.value).toBe(180) // 四舍五入 ms
    expect(ttfb?.unit).toBe('ms')
    // 负值/非法值不产生行
    const bad = toPerfEvent({
      'navigation-timing': { value: 100, detail: { ttfb: -5, dnsLookup: 'x' } },
    })
    const badNames = bad!.metrics.map((m) => m.name)
    expect(badNames).not.toContain('ttfb')
    expect(badNames).not.toContain('nt-dns')
  })

  it('long-task 拆出三档计数（count），0 计数档不产生行', () => {
    const event = toPerfEvent({
      'long-task': {
        value: 7,
        detail: { totalDuration: 1200, worst: 312, tiers: { low: 4, mid: 2, high: 1 }, top: [] },
      },
    })
    const rows = Object.fromEntries(event!.metrics.map((m) => [m.name, m.value]))
    expect(rows['long-task-low']).toBe(4)
    expect(rows['long-task-mid']).toBe(2)
    expect(rows['long-task-high']).toBe(1)
    const zero = toPerfEvent({
      'long-task': { value: 2, detail: { tiers: { low: 2, mid: 0, high: 0 } } },
    })
    const zeroRows = zero!.metrics.map((m) => m.name)
    expect(zeroRows).toContain('long-task-low')
    expect(zeroRows).not.toContain('long-task-mid')
    expect(zeroRows).not.toContain('long-task-high')
  })

  it('其他指标不拆行（RT 等仅 avg 需求的留在 detail）', () => {
    const event = toPerfEvent({
      'resource-timing': { value: 412, detail: { slowTop: [{ duration: 412 }] } },
    })
    expect(event!.metrics).toHaveLength(1)
    expect(event!.metrics[0].name).toBe('resource-timing')
  })
})
