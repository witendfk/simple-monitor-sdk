// @vitest-environment jsdom
/**
 * 元素选择器：Vitals 归因（web-performance）与全埋点点击（browser）各有一份同一条规则的实现。
 * 引擎的产物零运行时依赖、可以单独加载（oracle 一致性用例就是直接加载 dist），公共实现放进哪个包
 * 都会让它多出一条 import，所以是两份拷贝而不是一处共用。这里用同一张期望表跑两份实现，
 * 并比对两份去注释后的源码——任何一边单独改动都会红。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import engineSelectorOf from '../../packages/web-performance/src/lib/selector'
import browserSelectorOf from '../../packages/browser/src/selector'

type SelectorOf = (element: unknown) => string | undefined
const implementations: Array<[string, SelectorOf]> = [
  ['web-performance（Vitals 归因）', engineSelectorOf],
  ['browser（全埋点点击）', browserSelectorOf],
]
const SOURCE_OF = {
  'web-performance（Vitals 归因）': 'packages/web-performance/src/lib/selector.ts',
  'browser（全埋点点击）': 'packages/browser/src/selector.ts',
}

function mount(
  tag: string,
  attrs: Record<string, string> = {},
  parent: HTMLElement = document.body
): HTMLElement {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  parent.appendChild(el)
  return el
}

describe.each(implementations)('selectorOf —— %s', (_name, selectorOf) => {
  it('有 id 就只取 id', () => {
    expect(selectorOf(mount('button', { id: 'buy', class: 'btn primary' }))).toBe('#buy')
  })

  it('没有 id：标签 + 最多 3 个 class；class 不让路径停下，只有 id 才停', () => {
    expect(selectorOf(mount('div', { class: 'a b c d' }))).toBe('div.a.b.c')
    const wrap = mount('div', { id: 'wrap' })
    expect(selectorOf(mount('div', { class: 'card' }, mount('section', {}, wrap)))).toBe(
      '#wrap > section:nth-child(1) > div.card'
    )
  })

  it('没有 id 与 class：带 :nth-child 的路径后缀，向上最多 5 层，到 body 为止', () => {
    let node: HTMLElement = document.body
    for (let i = 0; i < 7; i++) node = mount('div', {}, node)
    mount('span', {}, node)
    const target = mount('p', {}, node)

    const segments = String(selectorOf(target)).split(' > ')
    expect(segments).toHaveLength(5)
    expect(segments[4]).toBe('p:nth-child(2)')
    for (const segment of segments.slice(0, 4)) expect(segment).toMatch(/^div(:nth-child\(\d+\))?$/)
    expect(segments.join(' ')).not.toMatch(/body|html/)
  })

  it('总长不超过 128 字符', () => {
    expect(String(selectorOf(mount('div', { class: 'c'.repeat(300) }))).length).toBe(128)
  })

  it('不是元素、或读不出任何一段：返回 undefined', () => {
    expect(selectorOf(undefined)).toBeUndefined()
    expect(selectorOf(null)).toBeUndefined()
    expect(selectorOf({})).toBeUndefined()
    expect(selectorOf(document.createTextNode('文本'))).toBeUndefined()
    expect(selectorOf(document.body)).toBeUndefined()
    expect(selectorOf(document.documentElement)).toBeUndefined()
  })

  it('读属性时抛错：保留已经取到的路径后缀，不向外抛', () => {
    const target = mount('p', {}, mount('div', {}, document.body))
    Object.defineProperty(target, 'tagName', {
      get(): string {
        throw new Error('hostile accessor')
      },
    })
    // 连 tagName 都读不出来：没有选择器，而不是把异常抛进调用方
    expect(() => selectorOf(target)).not.toThrow()
    expect(selectorOf(target)).toBeUndefined()

    const hostileParent = mount('div', { class: 'outer' })
    const child = mount('span', {}, hostileParent)
    Object.defineProperty(hostileParent, 'tagName', {
      get(): string {
        throw new Error('hostile accessor')
      },
    })
    // 目标自己读得到、往上一级读不到：保留目标这一段
    expect(selectorOf(child)).toBe('span:nth-child(1)')
  })

  it('只取标签、id、class 与兄弟序号：不取文本内容，也不取属性值', () => {
    const el = mount('a', { class: 'link', href: 'https://x.com/?token=secret', 'data-user': 'u1' })
    el.textContent = '个人中心'
    expect(selectorOf(el)).toBe('a.link')
  })
})

describe('两份选择器实现保持一致', () => {
  it('去注释后的源码逐字相同——改了一边就得同步另一边', () => {
    const body = (name: string): string =>
      readFileSync(resolve(process.cwd(), SOURCE_OF[name]), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\s+/g, ' ')
        .trim()
    expect(body('browser（全埋点点击）')).toBe(body('web-performance（Vitals 归因）'))
  })
})
