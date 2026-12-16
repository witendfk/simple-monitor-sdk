import { describe, it, expect, beforeEach, vi } from 'vitest'
import { getDefaultMonitorClient, Breadcrumb, MonitorClient } from '@simple-monitor/core'
import { BreadCrumbTypes } from '@simple-monitor/types'
import type { BreadcrumbPushData } from '@simple-monitor/types'

// 默认 client 的成员要在导入之后取：导入 @simple-monitor/core 不再创建实例（L-06）
const { breadcrumb } = getDefaultMonitorClient()

function crumb(data: unknown, time?: number): BreadcrumbPushData {
  return {
    type: BreadCrumbTypes.CLICK,
    category: 'user',
    data,
    level: 'Info',
    time,
  } as BreadcrumbPushData
}

describe('Breadcrumb', () => {
  beforeEach(() => {
    breadcrumb.clear()
    breadcrumb.maxBreadcrumbs = 10
    ;(breadcrumb as { beforePushBreadcrumb: unknown }).beforePushBreadcrumb = null
  })

  it('push 存入栈', () => {
    breadcrumb.push(crumb('a'))
    expect(breadcrumb.getStack().length).toBe(1)
  })

  it('超过 maxBreadcrumbs 时丢弃最早记录（环形缓冲）', () => {
    breadcrumb.maxBreadcrumbs = 3
    for (let i = 0; i < 5; i++) breadcrumb.push(crumb(i, i))

    const stack = breadcrumb.getStack()
    expect(stack.length).toBe(3)
    // 最早的 i=0,1 被丢弃，保留 i=2,3,4
    expect(stack[0].data).toBe(2)
    expect(stack[2].data).toBe(4)
  })

  it('clear 清空栈', () => {
    breadcrumb.push(crumb('a'))
    breadcrumb.clear()
    expect(breadcrumb.getStack().length).toBe(0)
  })

  it('bindOptions 钳制 maxBreadcrumbs 到 [1, 协议上限 50]（防信封被服务端整批拒收）', () => {
    breadcrumb.bindOptions({ maxBreadcrumbs: 100 })
    expect(breadcrumb.maxBreadcrumbs).toBe(50)
    breadcrumb.bindOptions({ maxBreadcrumbs: 0 })
    expect(breadcrumb.maxBreadcrumbs).toBe(1)
  })

  it('未提供 time 时自动填充时间戳', () => {
    breadcrumb.push(crumb('a'))
    expect(typeof breadcrumb.getStack()[0].time).toBe('number')
  })

  it('按 time 升序排序', () => {
    breadcrumb.maxBreadcrumbs = 10
    breadcrumb.push(crumb('late', 30))
    breadcrumb.push(crumb('early', 10))
    breadcrumb.push(crumb('mid', 20))

    const times = breadcrumb.getStack().map((b) => b.time)
    expect(times).toEqual([10, 20, 30])
  })

  it('beforePushBreadcrumb 返回 falsy 时取消 push', () => {
    ;(breadcrumb as { beforePushBreadcrumb: unknown }).beforePushBreadcrumb = () => null
    breadcrumb.push(crumb('a'))
    expect(breadcrumb.getStack().length).toBe(0)
  })
})

describe('beforePushBreadcrumb 抛错隔离（C-10）', () => {
  it('钩子抛错不逃逸到业务调用栈；错误事件照常进上报缓冲，抛错的那条面包屑丢弃', () => {
    const client = new MonitorClient()
    client.init({ dsn: 'http://localhost/report', apikey: 'k' })
    client.breadcrumb.beforePushBreadcrumb = () => {
      throw new Error('hook exploded')
    }
    const sendSpy = vi.spyOn(client.transport, 'send')

    // 修复前：面包屑钩子的异常从 captureException 抛回业务，且排在后面的 send 永远走不到
    expect(() => client.captureException(new Error('y'))).not.toThrow()
    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(client.breadcrumb.getStack()).toHaveLength(0)
  })

  it('钩子只对某一条抛错：只丢那一条，其余面包屑照常入栈', () => {
    const bc = new Breadcrumb()
    bc.beforePushBreadcrumb = (_bc: unknown, hint: BreadcrumbPushData) => {
      if (hint.data === 'bad') throw new Error('x')
      return hint
    }

    expect(() => bc.push(crumb('ok-1'))).not.toThrow()
    expect(() => bc.push(crumb('bad'))).not.toThrow()
    expect(() => bc.push(crumb('ok-2'))).not.toThrow()
    expect(bc.getStack().map((b) => b.data)).toEqual(['ok-1', 'ok-2'])
  })
})
