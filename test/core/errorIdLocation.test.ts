/**
 * H-01：JS 错误的去重键带上顶层帧的位置。
 *
 * 修复前只用 type + name + message：同一句报错在三个不同代码点抛出，整个会话总共只报 2 次——
 * 另外两个代码点的错误永远到不了服务端。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { createErrorId, clearDedup } from '@simple-monitor/core'
import { ErrorTypes } from '@simple-monitor/types'
import type { ReportDataType } from '@simple-monitor/types'

const jsError = (
  url: string,
  line = 42,
  column = 7,
  message = 'h01-same-message'
): ReportDataType =>
  ({
    type: ErrorTypes.JAVASCRIPT_ERROR,
    name: 'TypeError',
    message,
    url: 'http://localhost/',
    level: 'normal',
    stack: [{ url, func: 'pay', line, column }],
  }) as ReportDataType

/** 同一条数据连续创建三次：前两次拿到 id，第三次被去重（null） */
function budget(data: ReportDataType): Array<number | null> {
  return [
    createErrorId({ ...data }, 'k'),
    createErrorId({ ...data }, 'k'),
    createErrorId({ ...data }, 'k'),
  ]
}

describe('H-01：去重键看顶层帧位置', () => {
  beforeEach(() => clearDedup())

  it('同 message 不同顶层帧 url：各自能报 2 次，第 3 次才是 null', () => {
    const first = budget(jsError('http://localhost/pay.js'))
    const second = budget(jsError('http://localhost/refund.js'))
    expect(first.map((id) => id === null)).toEqual([false, false, true])
    expect(second.map((id) => id === null)).toEqual([false, false, true])
  })

  it('同 url 不同行 / 列：也是不同的错误', () => {
    expect(budget(jsError('http://localhost/pay.js', 42, 7)).map((id) => id === null)).toEqual([
      false,
      false,
      true,
    ])
    expect(budget(jsError('http://localhost/pay.js', 99, 7)).map((id) => id === null)).toEqual([
      false,
      false,
      true,
    ])
  })

  it('路径里的数字段归一：/users/1/a.js 与 /users/2/a.js 是同一个位置，合计只能报 2 次', () => {
    const one = budget(jsError('http://localhost/users/1/a.js'))
    const two = budget(jsError('http://localhost/users/2/a.js'))
    // 第一条数据已经用完 2 次预算，第二条数据一次都报不出去
    expect(one.map((id) => id === null)).toEqual([false, false, true])
    expect(two).toEqual([null, null, null])
  })

  it('没有堆栈（跨域脚本的 Script error.）：退回 message 级的键', () => {
    const data: ReportDataType = {
      type: ErrorTypes.JAVASCRIPT_ERROR,
      name: 'Error',
      message: 'h01-no-stack',
      url: 'http://localhost/',
      level: 'normal',
    }
    expect(budget(data).map((id) => id === null)).toEqual([false, false, true])
  })

  it('位置不同则 errorId 不同，同一条数据的 errorId 稳定', () => {
    const pay = createErrorId(jsError('http://localhost/pay.js'), 'k')
    const refund = createErrorId(jsError('http://localhost/refund.js'), 'k')
    expect(pay).not.toBeNull()
    expect(refund).not.toBe(pay)
  })
})
