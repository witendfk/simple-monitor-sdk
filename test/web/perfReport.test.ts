// @vitest-environment jsdom
/**
 * 门面把 web-performance 的上报转成 core 性能事件（批 1 第 3 组 C-04）。
 *
 * 此前只取 value：全指标 score 与 long-task 三档在 @simple-monitor/web 接入形态下全部丢失
 * ——自研 CWV 的评分、长任务分档在独立形态下都有，一进门面就没了。
 * 纯函数层直接驱动转换函数，再用 core 的 toPerfEvent 与协议校验验到 wire 形状。
 */
import { describe, it, expect } from 'vitest'
import { toPerformanceReport } from '../../packages/web/src/index'
import { toPerfEvent, toPerfMetric } from '@simple-monitor/core'
import { validateEnvelope, PROTOCOL_VERSION } from '@simple-monitor/protocol'

describe('toPerformanceReport：IMetrics 的 value / score / detail 原样交给 core', () => {
  it('单条上报：数值型主值的指标带上 score 与 detail', () => {
    expect(
      toPerformanceReport({
        data: { name: 'largest-contentful-paint', value: 1234, score: 0.9, detail: { size: 800 } },
      })
    ).toEqual({
      eventType: 'performance',
      metrics: {
        'largest-contentful-paint': { value: 1234, score: 0.9, detail: { size: 800 } },
      },
    })
  })

  it('批量上报：每个指标各自带 score / detail；未配置评分的 null 不进 wire', () => {
    const report = toPerformanceReport({
      data: {
        fps: { name: 'fps', value: 60 },
        // calcScore 对未配置评分的指标返回 null
        'first-paint': { name: 'first-paint', value: 300, score: null },
        'long-task': {
          name: 'long-task',
          value: 4,
          detail: { tiers: { low: 2, mid: 1, high: 1 } },
        },
      },
    })
    expect(report!.metrics).toEqual({
      fps: { value: 60 },
      'first-paint': { value: 300 },
      'long-task': { value: 4, detail: { tiers: { low: 2, mid: 1, high: 1 } } },
    })
    const metric = toPerfMetric('first-paint', report!.metrics['first-paint'])!
    expect(metric).toEqual({ name: 'first-paint', value: 300, detail: { value: 300 } })
    expect(JSON.stringify(metric)).not.toContain('null')
  })

  it('对象型主值（INP / NT / RT）保持扁平，score 平级并入', () => {
    const report = toPerformanceReport({
      data: {
        'interaction-to-next-paint': {
          name: 'interaction-to-next-paint',
          value: { eventName: 'click', duration: 240 },
          score: 0.5,
        },
        'navigation-timing': {
          name: 'navigation-timing',
          value: { pageLoad: 1200, ttfb: 200 },
        },
      },
    })
    expect(report!.metrics).toEqual({
      'interaction-to-next-paint': { eventName: 'click', duration: 240, score: 0.5 },
      'navigation-timing': { pageLoad: 1200, ttfb: 200 },
    })
  })

  it('空输入返回 null；不是 IMetrics 的值原样透传', () => {
    expect(toPerformanceReport(null)).toBeNull()
    expect(toPerformanceReport({ data: null })).toBeNull()
    expect(toPerformanceReport({ data: 'x' })).toBeNull()
    expect(toPerformanceReport({ data: { custom: 42 } })).toEqual({
      eventType: 'performance',
      metrics: { custom: 42 },
    })
  })
})

describe('接到 core：score 与长任务三档拆行真的上了 wire', () => {
  it('LCP 的 score 到达 toPerfEvent 输出', () => {
    const report = toPerformanceReport({
      data: { name: 'largest-contentful-paint', value: 1234, score: 0.9 },
    })!
    const event = toPerfEvent(report.metrics)!
    expect(event.metrics).toHaveLength(1)
    expect(event.metrics[0]).toMatchObject({
      name: 'largest-contentful-paint',
      value: 1234,
      score: 0.9,
    })
  })

  it('INP：主值取 duration，score 与交互明细都在', () => {
    const report = toPerformanceReport({
      data: {
        name: 'interaction-to-next-paint',
        value: { eventName: 'click', targetCls: 'btn', duration: 240 },
        score: 0.5,
      },
    })!
    const event = toPerfEvent(report.metrics)!
    expect(event.metrics[0]).toMatchObject({
      name: 'interaction-to-next-paint',
      value: 240,
      score: 0.5,
      detail: { eventName: 'click', targetCls: 'btn', duration: 240 },
    })
  })

  it('long-task：总数行 + low/mid/high 三档拆行，明细进 detail', () => {
    const report = toPerformanceReport({
      data: {
        name: 'long-task',
        value: 4,
        detail: { tiers: { low: 2, mid: 1, high: 1 }, worst: 300, top: [{ duration: 300 }] },
      },
    })!
    const event = toPerfEvent(report.metrics)!
    const rows = Object.fromEntries(event.metrics.map((m) => [m.name, m.value]))
    expect(rows).toEqual({
      'long-task': 4,
      'long-task-low': 2,
      'long-task-mid': 1,
      'long-task-high': 1,
    })
    expect(event.metrics[0].detail).toMatchObject({
      detail: { tiers: { low: 2, mid: 1, high: 1 }, worst: 300 },
    })
  })

  it('批量 flush 的一次上报：全指标同在一个 perf 事件里，评分齐全，且通过协议校验', () => {
    const report = toPerformanceReport({
      data: {
        'page-information': {
          name: 'page-information',
          value: { host: 'a.com', href: 'https://a.com/' },
        },
        'device-information': { name: 'device-information', value: { deviceMemory: 8 } },
        'navigation-timing': {
          name: 'navigation-timing',
          value: { pageLoad: 1200, ttfb: 200, dnsLookup: 20 },
        },
        'first-paint': { name: 'first-paint', value: 300, score: 0.95 },
        'first-contentful-paint': { name: 'first-contentful-paint', value: 420, score: 0.9 },
        'largest-contentful-paint': { name: 'largest-contentful-paint', value: 1234, score: 0.88 },
        'cumulative-layout-shift': { name: 'cumulative-layout-shift', value: 0.05, score: 0.96 },
        'interaction-to-next-paint': {
          name: 'interaction-to-next-paint',
          value: { eventName: 'click', duration: 180 },
          score: 0.9,
        },
        fps: { name: 'fps', value: 60 },
        'long-task': {
          name: 'long-task',
          value: 4,
          detail: { tiers: { low: 2, mid: 1, high: 1 } },
        },
        'resource-timing': {
          name: 'resource-timing',
          value: { total: 12, threshold: 300, slowTop: [{ url: '/a.js', duration: 800 }] },
        },
      },
    })!
    const event = toPerfEvent(report.metrics)!
    const scores = Object.fromEntries(
      event.metrics.filter((m) => m.score !== undefined).map((m) => [m.name, m.score])
    )
    expect(scores).toEqual({
      'first-paint': 0.95,
      'first-contentful-paint': 0.9,
      'largest-contentful-paint': 0.88,
      'cumulative-layout-shift': 0.96,
      'interaction-to-next-paint': 0.9,
    })
    expect(event.metrics.map((m) => m.name)).toEqual(
      expect.arrayContaining([
        'ttfb',
        'nt-dns',
        'fps',
        'long-task',
        'long-task-low',
        'long-task-mid',
        'long-task-high',
        'resource-timing',
      ])
    )

    const result = validateEnvelope({
      protocolVersion: PROTOCOL_VERSION,
      sentAt: 1,
      auth: { apiKey: 'k', sdk: { name: 't', version: '0' } },
      session: { sessionId: 's', trackerId: 't' },
      context: { page: '/' },
      events: [event],
    })
    expect(result.success).toBe(true)
  })
})
