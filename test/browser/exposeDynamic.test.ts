// @vitest-environment jsdom
/**
 * 曝光的动态 DOM（D-06）：`data-expose` 元素在页面 load 之后才插入、属性后加、整棵子树插入，
 * 都要照常登记；登记状态记在 SDK 自己的集合里，不向宿主 DOM 写属性、不挂 SDK 自己的属性。
 * 此前只在 init 与 load 各扫描一次，并用 `data-expose-done` 属性标记已登记的元素。
 *
 * jsdom 没有 IntersectionObserver：这里的桩只记下被观察的元素，由用例决定何时报告相交。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MonitorClient } from '@simple-monitor/core'
import {
  setupBehaviors,
  releaseBehaviors,
  __resetBehaviorsForTest,
} from '../../packages/browser/src/behaviors'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

type Entry = { target: Element; isIntersecting: boolean }
type Callback = (entries: Entry[]) => void

/** IntersectionObserver 桩：每个页面一个实例（与被测代码「observer 每页只建一次」一致） */
const instances: StubIntersectionObserver[] = []
class StubIntersectionObserver {
  constructor(private readonly callback: Callback) {
    instances.push(this)
  }
  observe(el: Element): void {
    observed.push(el)
  }
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): Entry[] {
    return []
  }
}
/** 被观察过的元素（按 observe 的先后） */
let observed: Element[] = []
// 被测代码在第一次装配时创建 observer：桩必须先于任何 setup 就位
vi.stubGlobal('IntersectionObserver', StubIntersectionObserver)
const report = (target: Element, isIntersecting: boolean): void => {
  instances[0]['callback']([{ target, isIntersecting }])
}

/** MutationObserver 的回调是微任务：推进 0ms 把它排空 */
const settle = (): Promise<void> => vi.advanceTimersByTimeAsync(0)

function exposes(client: MonitorClient): Array<Record<string, unknown>> {
  const groups = (
    client.behavior as unknown as {
      sender: { groups: Map<string, Array<{ data: { behavior: unknown } }>> }
    }
  ).sender.groups
  return [...groups.values()]
    .flat()
    .map((p) => p.data.behavior as Record<string, unknown>)
    .filter((b) => b.behaviorType === 'expose')
}

function setup(): MonitorClient {
  const client = new MonitorClient()
  client.init(baseOptions)
  setupBehaviors(client)
  return client
}

function exposeElement(name: string): HTMLElement {
  const el = document.createElement('div')
  el.setAttribute('data-expose', name)
  document.body.appendChild(el)
  return el
}

const attributesOf = (el: Element): string[] => el.getAttributeNames().sort()

describe('曝光的动态 DOM（D-06）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    observed = []
    document.body.innerHTML = ''
    __resetBehaviorsForTest()
  })
  afterEach(() => {
    document.body.innerHTML = ''
    __resetBehaviorsForTest()
    vi.useRealTimers()
  })

  it('验收：load 之后动态插入 [data-expose]，桩报告相交，600ms 后 1 条曝光', async () => {
    const client = setup()
    window.dispatchEvent(new Event('load')) // 页面已经 load 过：此后的元素全靠动态登记
    const el = exposeElement('banner')
    await settle()
    expect(observed).toEqual([el])

    report(el, true)
    await vi.advanceTimersByTimeAsync(499)
    expect(exposes(client)).toHaveLength(0) // 停留不满 500ms 不算曝光
    await vi.advanceTimersByTimeAsync(101)
    expect(exposes(client)).toEqual([
      { behaviorType: 'expose', name: 'banner', selector: '[data-expose="banner"]', dwellMs: 500 },
    ])
  })

  it('宿主 DOM 无新增属性：init 时已在的元素与之后插入的元素都只有自己的 data-expose', async () => {
    const initial = document.createElement('div')
    initial.setAttribute('data-expose', 'hero')
    document.body.appendChild(initial)
    const client = setup()
    const dynamic = exposeElement('banner')
    report(initial, true)
    report(dynamic, true)
    await vi.advanceTimersByTimeAsync(600)

    expect(exposes(client).map((b) => b.name)).toEqual(['hero', 'banner'])
    expect(attributesOf(initial)).toEqual(['data-expose'])
    expect(attributesOf(dynamic)).toEqual(['data-expose'])
    // 停留定时器也不能挂在元素上
    expect(Object.keys(initial).filter((k) => k.startsWith('__'))).toEqual([])
    expect(Object.keys(dynamic).filter((k) => k.startsWith('__'))).toEqual([])
  })

  it('整棵子树插入：子树里每个 data-expose 元素各登记一次', async () => {
    setup()
    document.body.innerHTML =
      '<section><div data-expose="x"></div><ul><li data-expose="y"></li><li data-expose="z"></li></ul></section>'
    await settle()
    expect(observed).toEqual([
      document.querySelector('[data-expose="x"]'),
      document.querySelector('[data-expose="y"]'),
      document.querySelector('[data-expose="z"]'),
    ])
  })

  it('属性后加：已经在文档里的元素之后才被加上 data-expose，也要登记；移除属性不算', async () => {
    setup()
    const el = document.createElement('div')
    document.body.appendChild(el)
    el.setAttribute('title', '普通提示') // 别的属性变化与曝光无关
    await settle()
    expect(observed).toEqual([])
    el.setAttribute('data-expose', 'late')
    await settle()
    expect(observed).toEqual([el])
    el.removeAttribute('data-expose')
    el.setAttribute('data-expose', 'late') // 移除再加：同一个元素不重复登记
    await settle()
    expect(observed).toEqual([el])
  })

  it('同一个元素移除再插回：不重复登记，同一视图内也只曝光一次', async () => {
    const client = setup()
    const el = exposeElement('card')
    await settle()
    report(el, true)
    await vi.advanceTimersByTimeAsync(500)
    el.remove()
    await settle()
    document.body.appendChild(el)
    await settle()
    expect(observed).toEqual([el])
    report(el, true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(exposes(client)).toHaveLength(1)
  })

  it('元素在 500ms 内移出视口：停留定时器被清掉，不产生曝光', async () => {
    const client = setup()
    const el = exposeElement('banner')
    await settle()
    report(el, true)
    await vi.advanceTimersByTimeAsync(300)
    report(el, false)
    await vi.advanceTimersByTimeAsync(400)
    expect(exposes(client)).toHaveLength(0)
  })

  it('相交重复报告后再移出视口：早先的停留定时器也清掉，不产生曝光', async () => {
    const client = setup()
    const el = exposeElement('banner')
    await settle()
    report(el, true)
    await vi.advanceTimersByTimeAsync(100)
    report(el, true)
    await vi.advanceTimersByTimeAsync(100)
    report(el, false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(exposes(client)).toHaveLength(0)
  })

  it('监听范围收窄到节点新增与 data-expose 属性：其他属性、文本变化不产生记录', () => {
    const observe = vi.spyOn(MutationObserver.prototype, 'observe')
    setup()
    expect(observe).toHaveBeenCalledWith(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-expose'],
    })
    observe.mockRestore()
  })

  it('destroy 之后不再登记、监听断开；重新 init 后重接并恢复', async () => {
    const observe = vi.spyOn(MutationObserver.prototype, 'observe')
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
    setup()
    expect(observe).toHaveBeenCalledTimes(1)
    releaseBehaviors()
    // 断开是为了 destroy 之后不再有监听开销：文档再怎么变，也不该再进回调
    expect(disconnect).toHaveBeenCalledTimes(1)
    const afterDestroy = exposeElement('gone')
    await settle()
    expect(observed).toEqual([])
    expect(afterDestroy.isConnected).toBe(true) // 元素确实进了文档，只是没有登记

    setup()
    expect(observe).toHaveBeenCalledTimes(2)
    const back = exposeElement('back')
    await settle()
    // destroy 期间进文档的元素由重新 init 时的首屏扫描补登记
    expect(observed).toEqual([afterDestroy, back])
    observe.mockRestore()
    disconnect.mockRestore()
  })

  it('新增节点读不了（matches 抛错）：登记就地吞掉，不向宿主页面抛异常，同批的后续节点照常登记', async () => {
    const onWindowError = vi.fn()
    window.addEventListener('error', onWindowError)
    try {
      setup()
      const hostile = exposeElement('hostile')
      Object.defineProperty(hostile, 'matches', {
        get(): never {
          throw new Error('hostile accessor')
        },
      })
      await settle()
      expect(onWindowError).not.toHaveBeenCalled()
      expect(observed).toEqual([])

      const normal = exposeElement('normal')
      await settle()
      expect(onWindowError).not.toHaveBeenCalled()
      expect(observed).toEqual([normal])
    } finally {
      window.removeEventListener('error', onWindowError)
    }
  })
})
