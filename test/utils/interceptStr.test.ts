/**
 * C-28：截断标记计入长度上限。
 *
 * 原实现是「前 N 个字符 + 标记」：LIMITS.message = 1024 的错误在线上有 1035 个字符，
 * 服务端落库前再硬截一次，标记被切成半句。这里断言的是「截完之后的总长不超过上限」。
 */
import { describe, it, expect } from 'vitest'
import { interceptStr } from '@simple-monitor/utils'

const MARK = ':已截断'

describe('interceptStr：截断后的总长不超过上限（C-28）', () => {
  it.each([
    ['不超长', 'abc', 5],
    ['恰好等于上限', 'abcde', 5],
  ])('%s：原样返回、不带标记', (_, text, limit) => {
    expect(interceptStr(text, limit)).toBe(text)
  })

  it.each([
    [1024, 'LIMITS.message'],
    [512, 'LIMITS.breadcrumbData'],
    [50, '元素文本（面包屑点击）'],
  ])('超长时总长恰好等于上限 %i（%s），内容是原文前缀', (limit) => {
    const out = interceptStr('x'.repeat(limit + 500), limit)
    expect(out.length).toBe(limit)
    expect(out.endsWith(MARK)).toBe(true)
    expect(out.slice(0, -MARK.length)).toBe('x'.repeat(limit - MARK.length))
  })

  it('上限小到放不下标记：只截不加标记，也不会超长', () => {
    expect(interceptStr('abcdef', MARK.length)).toBe('abcd')
    expect(interceptStr('abcdef', 1)).toBe('a')
  })

  it('上限刚好放下一个字符加标记', () => {
    expect(interceptStr('abcdef', MARK.length + 1)).toBe(`a${MARK}`)
  })

  it('幂等：截过一次的再截一次不变（出口兜底 maskDeep 之后还会再走一遍）', () => {
    const once = interceptStr('y'.repeat(3000), 1024)
    expect(interceptStr(once, 1024)).toBe(once)
  })

  it('非字符串输入返回空串（既有行为）', () => {
    expect(interceptStr(123 as unknown as string, 10)).toBe('')
    expect(interceptStr(null as unknown as string, 10)).toBe('')
  })
})
