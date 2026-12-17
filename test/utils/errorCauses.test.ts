/**
 * D-01：`cause` 链（`extractErrorStack` 的 `causes`，docs/SPEC.md §3.2）。
 * 由外到内排列，深度上限 5；链上有环或读取 `cause` 抛错时取到那一层为止。
 */
import { describe, it, expect } from 'vitest'
import { Severity } from '@simple-monitor/types'
import { extractErrorStack } from '@simple-monitor/utils'

interface Cause {
  message: string
  name?: string
  stack?: unknown[]
}

const causesOf = (error: unknown): Cause[] | undefined =>
  (extractErrorStack(error, Severity.Normal) as { causes?: Cause[] } | null)?.causes

/** 造一条链：第一个参数是最外层，依次包住后面每一个（全是 Error） */
const chain = (...messages: string[]): Error => {
  let error = new Error(messages[messages.length - 1])
  for (const message of messages.slice(0, -1).reverse()) {
    error = new Error(message, { cause: error })
  }
  return error
}

describe('D-01：cause 链', () => {
  it('验收：new Error("b", { cause: new Error("a") }) 带一条 cause，有 name、message 和堆栈帧', () => {
    const causes = causesOf(chain('b', 'a'))

    expect(causes).toHaveLength(1)
    expect(causes![0].message).toBe('a')
    expect(causes![0].name).toBe('Error')
    // 内层错误的堆栈是它被构造的那条调用链（chain 里），不是外层错误被捕获的位置
    const funcs = (causes![0].stack as Array<{ func: string }>).map((f) => f.func)
    expect(funcs.slice(0, 3)).toContain('chain')
  })

  it('验收：深度上限 5——7 层的链只带最外 5 层，由外到内', () => {
    const causes = causesOf(chain('e7', 'e6', 'e5', 'e4', 'e3', 'e2', 'e1'))

    expect(causes!.map((c) => c.message)).toEqual(['e6', 'e5', 'e4', 'e3', 'e2'])
  })

  it('验收：a.cause = a 不死循环；两个错误互相成环也不死循环', () => {
    const a = new Error('a')
    a.cause = a
    // 链上第一层就是自己：等于没有 cause，不带这个字段
    expect(causesOf(a)).toBeUndefined()

    const b = new Error('b')
    b.cause = a
    a.cause = b
    expect(causesOf(a)!.map((c) => c.message)).toEqual(['b'])
  })

  it('cause 不是 Error：字符串、带 message 的对象、其他值各收一项，只有 message', () => {
    const causes = causesOf(
      new Error('outer', {
        cause: { code: 'E_PAY', message: 'balance too low' },
      })
    )
    expect(causes).toEqual([{ message: 'balance too low' }])

    expect(causesOf(new Error('outer', { cause: 'plain string' }))).toEqual([
      { message: 'plain string' },
    ])
    expect(causesOf(new Error('outer', { cause: 42 }))).toEqual([{ message: '42' }])
  })

  it('读取 cause 抛错：取到那一层为止，异常不外抛', () => {
    const hostile = new Error('hostile')
    Object.defineProperty(hostile, 'cause', {
      get() {
        throw new Error('getter boom')
      },
    })
    expect(causesOf(hostile)).toBeUndefined()

    const outer = new Error('outer', { cause: hostile })
    expect(causesOf(outer)!.map((c) => c.message)).toEqual(['hostile'])
  })

  it('没有 cause 时不带这个字段；cause 是 null / undefined 同样不带', () => {
    expect('causes' in (extractErrorStack(new Error('plain'), Severity.Normal) as object)).toBe(
      false
    )
    expect(causesOf(new Error('none', { cause: null }))).toBeUndefined()
    expect(causesOf(new Error('none', { cause: undefined }))).toBeUndefined()
  })

  it('cause 自己没有堆栈：这一项只有 message，不影响其余层', () => {
    const noStack = { message: 'no stack here' }
    const causes = causesOf(new Error('outer', { cause: new Error('mid', { cause: noStack }) }))

    expect(causes![1]).toEqual({ message: 'no stack here' })
    expect(causes![0].message).toBe('mid')
  })

  it('外层错误自己没有堆栈：不带 stack，cause 链照带', () => {
    const data = extractErrorStack(
      { name: 'Error', message: 'outer without stack', cause: chain('inner') },
      Severity.Normal
    ) as Record<string, unknown>

    expect('stack' in data).toBe(false)
    expect((data.causes as Cause[]).map((c) => c.message)).toEqual(['inner'])
  })

  it('外层堆栈一行都认不出（被改写过的 stack 文本）：降级为不带 stack，cause 链不丢', () => {
    const data = extractErrorStack(
      { name: 'Error', message: 'outer', stack: 'not a stack at all', cause: chain('inner') },
      Severity.Normal
    ) as Record<string, unknown>

    expect('stack' in data).toBe(false)
    expect(data.message).toBe('outer')
    expect((data.causes as Cause[]).map((c) => c.message)).toEqual(['inner'])
  })
})
