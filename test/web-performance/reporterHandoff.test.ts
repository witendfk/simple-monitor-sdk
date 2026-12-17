// @vitest-environment jsdom
/**
 * 非紧急上报的空闲交接（C-31）。
 *
 * 普通上报把数据交给 requestIdleCallback，等主线程空闲再回调业务。交接期间数据只在空闲回调的
 * 闭包里——页面在回调触发之前隐藏或关闭，回调永远不会执行，这批数据就丢了。
 * SPA 软导航的视图定稿上报（D-04）正是非紧急的：路由切换之后马上关标签是常见操作。
 * 现在：待交接的上报留在上报器里，页面首次隐藏时同步送达。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import createReporter from '../../packages/web-performance/src/lib/createReporter'
import {
  beginLifecycle,
  endLifecycle,
  type Disposer,
} from '../../packages/web-performance/src/lib/lifecycle'

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
}

function hide(): void {
  setVisibility('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('createReporter：空闲交接期间页面隐藏，数据不丢', () => {
  let disposers: Disposer[]
  let idle: ReturnType<typeof vi.fn>
  let cb: ReturnType<typeof vi.fn>

  beforeEach(() => {
    disposers = beginLifecycle()
    // 空闲回调由用例决定何时触发（默认永不触发）
    idle = vi.fn(() => 1)
    vi.stubGlobal('requestIdleCallback', idle)
    setVisibility('visible')
    cb = vi.fn()
  })
  afterEach(() => {
    endLifecycle(disposers)
    vi.unstubAllGlobals()
    setVisibility('visible')
  })

  it('空闲回调还没触发就隐藏：同步送达', () => {
    const reporter = createReporter('s', 'a', 'v', cb)
    reporter({ name: 'x', value: 1 }, false)
    expect(cb).not.toHaveBeenCalled()

    hide()

    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb.mock.calls[0][0].data).toEqual({ name: 'x', value: 1 })
    expect(cb.mock.calls[0][0].sessionId).toBe('s')
  })

  it('隐藏时送达过的，之后空闲回调再触发也不重报', () => {
    const reporter = createReporter('s', 'a', 'v', cb)
    reporter({ name: 'x', value: 1 }, false)
    hide()
    expect(cb).toHaveBeenCalledTimes(1)

    const idleCallback = idle.mock.calls[0][0] as () => void
    idleCallback()
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('空闲回调先触发：正常送达，之后隐藏不重报', () => {
    const reporter = createReporter('s', 'a', 'v', cb)
    reporter({ name: 'x', value: 1 }, false)
    ;(idle.mock.calls[0][0] as () => void)()
    expect(cb).toHaveBeenCalledTimes(1)

    hide()
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('多条待交接的上报按先后顺序一次送齐；紧急上报不受影响', () => {
    const reporter = createReporter('s', 'a', 'v', cb)
    reporter({ name: 'a', value: 1 }, false)
    reporter({ name: 'b', value: 2 }, false)
    reporter({ name: 'c', value: 3 }, true)
    expect(cb.mock.calls.map((call) => call[0].data.name)).toEqual(['c'])

    hide()

    expect(cb.mock.calls.map((call) => call[0].data.name)).toEqual(['c', 'a', 'b'])
  })

  it('页面隐藏触发的回调抛错就地隔离：其余待交接的照常送达', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const seen: string[] = []
    const reporter = createReporter('s', 'a', 'v', (data: { data: { name: string } }) => {
      seen.push(data.data.name)
      if (data.data.name === 'a') throw new Error('callback exploded')
    })
    reporter({ name: 'a', value: 1 }, false)
    reporter({ name: 'b', value: 2 }, false)

    expect(() => hide()).not.toThrow()

    expect(seen).toEqual(['a', 'b'])
    expect(errorSpy).toHaveBeenCalledTimes(1)
  })

  it('实例销毁：待交接的不再送达——隐藏监听已摘掉，空闲回调再触发也只是空转（上报口已静音）', () => {
    const reporter = createReporter('s', 'a', 'v', cb)
    reporter({ name: 'x', value: 1 }, false)

    endLifecycle(disposers)
    ;(idle.mock.calls[0][0] as () => void)()
    hide()

    expect(cb).not.toHaveBeenCalled()
  })
})
