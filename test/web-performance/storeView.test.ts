/**
 * MetricsStore 的视图打标与「只更新快照」入库（批 4 第 3 组 D-04）。
 *
 * 指标在入库那一刻打上 store 当前的视图 id——引擎独立使用（没有视图来源）时不留键。
 * pending=false：值进快照（getCurrentMetrics 能读到）但不进待报集合，给「视图结束时已经单独报过」
 * 的指标用，离场 flush 不会再把它报一遍。
 */
import { describe, it, expect } from 'vitest'
import MetricsStore from '../../packages/web-performance/src/lib/store'
import { collectViewEnds, runIsolated } from '../../packages/web-performance/src/lib/viewEnd'
import { metricsName } from '../../packages/web-performance/src/constants'

describe('MetricsStore：视图打标', () => {
  it('set 返回带上当前视图 id 的指标；没有视图来源时不留键', () => {
    const store = new MetricsStore()
    const anonymous = store.set(metricsName.FCP, { name: metricsName.FCP, value: 300 })
    expect('viewId' in anonymous).toBe(false)

    store.setViewId('/home')
    const stamped = store.set(metricsName.LCP, { name: metricsName.LCP, value: 900 })
    expect(stamped).toEqual({ name: metricsName.LCP, value: 900, viewId: '/home' })
    expect(store.getValues()[metricsName.LCP]).toEqual({
      name: metricsName.LCP,
      value: 900,
      viewId: '/home',
    })
  })

  it('setViewId 之后入库的指标带新视图；之前入库的不变', () => {
    const store = new MetricsStore()
    store.setViewId('/home')
    store.set(metricsName.FCP, { name: metricsName.FCP, value: 300 })
    store.setViewId('/list')
    store.set(metricsName.CLS, { name: metricsName.CLS, value: 0 })

    expect(store.getValues()[metricsName.FCP].viewId).toBe('/home')
    expect(store.getValues()[metricsName.CLS].viewId).toBe('/list')
  })

  it('pending=false：进快照、不进待报集合；同名的待报指标不被它顶掉', () => {
    const store = new MetricsStore()
    store.set(metricsName.FCP, { name: metricsName.FCP, value: 300 })
    // 视图结束时的中间定稿：已经单独报过
    const ended = store.set(metricsName.LCP, { name: metricsName.LCP, value: 900 }, false)

    expect(ended.viewId).toBeUndefined()
    expect('viewId' in ended).toBe(false)
    expect(store.has(metricsName.LCP)).toBe(true)
    expect(Object.keys(store.drain())).toEqual([metricsName.FCP])
    expect(store.drain()).toEqual({})
  })
})

describe('视图收尾的收集（路由切换时跑一遍各指标的收尾）', () => {
  const boom = (): never => {
    throw new Error('finalize exploded')
  }

  it('有数据的指标按名字收成一批；没有数据的（返回 undefined）不出现', () => {
    const ended = collectViewEnds([
      () => ({ name: metricsName.CLS, value: 0.2, viewId: '/search' }),
      () => undefined,
      () => ({ name: metricsName.INP, value: { duration: 300 }, viewId: '/search' }),
    ])
    expect(ended).toEqual({
      [metricsName.CLS]: { name: metricsName.CLS, value: 0.2, viewId: '/search' },
      [metricsName.INP]: { name: metricsName.INP, value: { duration: 300 }, viewId: '/search' },
    })
    expect(collectViewEnds([() => undefined])).toEqual({})
  })

  it('单个指标的收尾抛错就地隔离：其余指标照常收齐，异常不外逃（它跑在宿主的路由流程里）', () => {
    let ran = false
    const ended = collectViewEnds([
      () => ({ name: metricsName.CLS, value: 0, viewId: '/a' }),
      boom,
      () => {
        ran = true
        return { name: metricsName.LONG_TASK, value: 3, viewId: '/a' }
      },
    ])
    expect(ran).toBe(true)
    expect(Object.keys(ended).sort()).toEqual([metricsName.CLS, metricsName.LONG_TASK].sort())
  })

  it('runIsolated 按顺序返回每个回调的结果，抛错的为 undefined', () => {
    const results = runIsolated([() => 1, boom, () => 'x'])
    expect(results[0]).toBe(1)
    expect(results[1]).toBeUndefined()
    expect(results[2]).toBe('x')
  })
})
