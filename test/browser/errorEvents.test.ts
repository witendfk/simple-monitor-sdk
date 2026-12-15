// @vitest-environment jsdom
/**
 * 全局 error 事件 → JS 错误上报（批 1 第 4 组 C-16）——独占文件：
 * 监听器在 init 时刻绑定到 window，一个文件只能 init 一次。
 *
 * C-16：throw 的不一定是 Error。throw 'boom' / throw { code } 时 window error 事件的 error
 * 是原始值，没有 message 属性，直接交给 extractErrorStack 得到的 message 是 undefined
 * ——错误上报出来了，内容是空的。
 * unhandledrejection 的 reject 原因是同一类问题，走同一个规范化函数。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ErrorTypes, EventTypes, BreadCrumbTypes } from '@simple-monitor/types'
import { MonitorClient } from '@simple-monitor/core'
import { init as initBrowser } from '../../packages/browser/src/index'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

const client = new MonitorClient()
const sendSpy = vi.spyOn(client.transport, 'send').mockResolvedValue(undefined)
initBrowser(baseOptions, client)

describe('全局 error 事件（独占一个文件）', () => {
  beforeEach(() => {
    client.breadcrumb.clear()
    sendSpy.mockClear()
  })

  const dispatchError = (init: ErrorEventInit): unknown => {
    window.dispatchEvent(new ErrorEvent('error', init))
    expect(sendSpy).toHaveBeenCalledTimes(1)
    return sendSpy.mock.calls[0][0]
  }

  it('C-16 throw 字符串：message 是被抛出的字符串', () => {
    const sent = dispatchError({ error: 'boom', message: 'boom' }) as {
      message: string
      type: string
    }
    expect(sent.type).toBe(ErrorTypes.JAVASCRIPT_ERROR)
    expect(sent.message).toBe('boom')
  })

  it('C-16 throw 对象：message 含键名列表', () => {
    const sent = dispatchError({
      error: { code: 'E_PAY', reason: 'balance' },
      message: 'Uncaught [object Object]',
    }) as { message: string }
    expect(sent.message).toContain('code')
    expect(sent.message).toContain('reason')
    expect(sent.message).toContain('balance')
  })

  it('C-16 throw 数值 / null 以外的原始值同样不丢', () => {
    expect(
      (dispatchError({ error: 42, message: 'Uncaught 42' }) as { message: string }).message
    ).toBe('42')
  })

  it('Error 实例不受影响：name / message / 堆栈照旧', () => {
    const error = new TypeError('real failure')
    const sent = dispatchError({ error, message: 'Uncaught TypeError: real failure' }) as {
      name: string
      message: string
      stack: unknown[]
    }
    expect(sent.name).toBe('TypeError')
    expect(sent.message).toBe('real failure')
    expect(Array.isArray(sent.stack)).toBe(true)
  })

  it('跨域脚本错误（error 为 null）：沿用事件自带的 message', () => {
    const sent = dispatchError({ error: null, message: 'Script error.' }) as { message: string }
    expect(sent.message).toBe('Script error.')
  })

  it('错误同时进面包屑（回归）', () => {
    dispatchError({ error: 'boom', message: 'boom' })
    const crumb = client.breadcrumb.getStack().find((b) => b.type === BreadCrumbTypes.CODE_ERROR)
    expect(crumb).toBeDefined()
  })
})

describe('unhandledrejection 的 reject 原因规范化（与 throw 同一套规则）', () => {
  const dispatchRejection = (reason: unknown): { name?: string; message: string } => {
    client.registry.trigger(EventTypes.UNHANDLEDREJECTION, reason)
    expect(sendSpy).toHaveBeenCalledTimes(1)
    return sendSpy.mock.calls[0][0]
  }

  beforeEach(() => {
    sendSpy.mockClear()
  })

  it('reject 带 message 的对象：message 取对象自带的，不再是被 JSON 串化的整个对象', () => {
    const sent = dispatchRejection({ message: 'quota exceeded', code: 'E_Q' })
    expect(sent.type).toBe(ErrorTypes.PROMISE_ERROR)
    expect(sent.message).toBe('quota exceeded')
  })

  it('reject 字符串：补 name=unhandledrejection，message 是被拒绝的字符串（回归）', () => {
    const sent = dispatchRejection('boom')
    expect(sent.name).toBe('unhandledrejection')
    expect(sent.message).toBe('boom')
  })

  it('reject Error 实例：name / message 照旧（回归）', () => {
    const sent = dispatchRejection(new TypeError('real failure'))
    expect(sent.name).toBe('TypeError')
    expect(sent.message).toBe('real failure')
  })
})
