// @vitest-environment jsdom
/**
 * L-05：预收集队列——SDK init 之前发生的错误不再丢。独占文件（预采集状态挂在 window 上、
 * 门面状态是模块级的）。
 *
 * 脚本异步加载 / 懒加载时，init 之前的 JS 错误、未处理的 Promise rejection、资源加载失败没人接。
 * 业务在入口最前面调一次 precollect()（loader 子路径）：只挂 error 与 unhandledrejection 两个
 * 页面级监听、把原始事件入队；init 时封存队列，按发生时刻交给正式采集通道回放。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { BreadCrumbTypes, ErrorTypes } from '@simple-monitor/types'
import { getDefaultMonitorClient, resetDefaultMonitorClient } from '@simple-monitor/core'
import type { MonitorClient } from '@simple-monitor/core'
import { precollect } from '../../packages/web/src/loader'
import { PRECOLLECT_KEY } from '../../packages/browser/src/precollect'
import * as web from '../../packages/web/src/index'

const options = { dsn: 'http://localhost/report', apikey: 'k', performance: false }

const jsError = (message: string): void => {
  window.dispatchEvent(new ErrorEvent('error', { error: new Error(message), message }))
}
const rejection = (reason: unknown): void => {
  const event = new Event('unhandledrejection') as PromiseRejectionEvent
  Object.defineProperty(event, 'reason', { value: reason })
  window.dispatchEvent(event)
}
/** 资源加载失败：error 事件派发在元素上，window 的捕获阶段监听收得到 */
const resourceError = (src: string): void => {
  const img = document.createElement('img')
  img.src = src
  document.body.appendChild(img)
  img.dispatchEvent(new Event('error'))
}

type Sent = { type: string; message: string; name?: string; time: number }
/** 建好默认 client 并盯住它的上报入口（之后门面 init 用的就是它——回放发生在 init 内部，事后盯不上） */
const arm = (): { client: MonitorClient; sent: () => Sent[] } => {
  resetDefaultMonitorClient()
  const client = getDefaultMonitorClient()
  const send = vi.spyOn(client.transport, 'send').mockResolvedValue(undefined)
  return { client, sent: () => send.mock.calls.map(([data]) => data as Sent) }
}
const slot = (): Record<string, unknown> => window as unknown as Record<string, unknown>
const messages = (events: Sent[]): string[] => events.map((event) => event.message)

describe('L-05：预收集队列', () => {
  beforeEach(() => {
    web.destroy()
    resetDefaultMonitorClient()
    delete slot()[PRECOLLECT_KEY] // 每条用例都从「没装过 loader」开始
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })
  afterEach(() => {
    web.destroy()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('对照组：不装 loader，init 之前的错误直接丢', () => {
    // vitest 把「页面上没有任何 error 监听」的 error 事件当成未捕获异常。放一个什么都不做的
    // 旁听者——相当于页面上另有库在监听；它不是 loader，什么都不做
    const bystander = (): void => {}
    window.addEventListener('error', bystander)
    try {
      const { sent } = arm()
      jsError('before init, no loader')
      expect(web.init(options)).toBe(true)
      expect(sent()).toEqual([])
    } finally {
      window.removeEventListener('error', bystander)
    }
  })

  it('验收：loader 排 3 条错误（JS / Promise / 资源）后 init，全部上报且各 1 次', () => {
    precollect()
    const { sent } = arm()
    jsError('boom before init')
    rejection(new Error('rejected before init'))
    resourceError('/missing.png')
    expect(sent()).toEqual([]) // init 之前只是入队：还没有 client，不上报

    expect(web.init(options)).toBe(true)
    const events = sent()
    expect(events.map((event) => [event.type, event.message])).toEqual([
      [ErrorTypes.JAVASCRIPT_ERROR, 'boom before init'],
      [ErrorTypes.PROMISE_ERROR, 'rejected before init'],
      [ErrorTypes.RESOURCE_ERROR, expect.stringContaining('/missing.png')],
    ])
    expect(events[2].name).toContain('加载失败')
  })

  it('回放用的是错误发生的时刻，不是 init 的时刻（JS / Promise / 资源三条通道）', () => {
    precollect()
    const { sent } = arm()
    const now = vi.spyOn(Date, 'now')
    now.mockReturnValue(1000)
    jsError('early')
    now.mockReturnValue(2000)
    rejection(new Error('early rejection'))
    now.mockReturnValue(3000)
    resourceError('/early-missing.png')
    now.mockReturnValue(9000)
    expect(web.init(options)).toBe(true)
    expect(sent().map((event) => event.time)).toEqual([1000, 2000, 3000])
    // 对照：init 之后的错误照旧取处理时刻
    jsError('late')
    expect(sent()[3].time).toBe(9000)
  })

  it('init 之后的错误只走正式通道：不被 loader 再收一次，destroy 后重新 init 也不补发', () => {
    precollect()
    const first = arm()
    jsError('before')
    expect(web.init(options)).toBe(true)
    jsError('after')
    rejection(new Error('after rejection'))
    expect(messages(first.sent())).toEqual(['before', 'after', 'after rejection'])

    // 封存没做的话，init 之后的错误还在往队列里进；重新 init 再取一次，就变成重复上报
    web.destroy()
    const second = arm()
    expect(web.init(options)).toBe(true)
    expect(messages(first.sent())).toEqual(['before', 'after', 'after rejection']) // 旧 client：销毁后零上报
    expect(second.sent()).toEqual([]) // 新 client：init 之后的错误不会被补发一遍
  })

  it('回放走正式通道：init 配的过滤同样生效', async () => {
    // 这条要放行真实的 send——过滤就在它里面，spy 掉就看不到
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })))
    vi.stubGlobal('fetch', fetchMock)
    precollect()
    jsError('ignored before init')
    jsError('kept before init')
    expect(web.init({ ...options, ignoreErrors: [/ignored before init/] })).toBe(true)
    await expect(web.flush()).resolves.toBe(true)
    const reported = fetchMock.mock.calls.flatMap(([, init]) =>
      (
        JSON.parse((init as RequestInit).body as string).events as Array<{
          error?: { message?: string }
        }>
      ).map((event) => event.error?.message)
    )
    expect(reported).toEqual(['kept before init'])
  })

  it('队列有上限：超出的只计数，回放后留一条面包屑说明丢了多少，并记入丢弃账本', () => {
    precollect()
    const { client, sent } = arm()
    const recordDrop = vi.spyOn(client.transport, 'recordDrop')
    for (let i = 0; i < 105; i++) jsError(`storm ${i}`)
    expect(web.init(options)).toBe(true)
    expect(sent()).toHaveLength(100)
    expect(sent()[99].message).toBe('storm 99') // 留最早的：根因通常在前面

    const notice = client.breadcrumb
      .getStack()
      .find((crumb) => crumb.type === BreadCrumbTypes.CUSTOMER)
    expect(notice?.data).toMatchObject({ dropped: 5 })
    // 账本（H-02）：面包屑只有出错误信封时才带得出去，账本随下一个组装的信封走
    expect(recordDrop).toHaveBeenCalledWith('error', 'queue_overflow', 5)
  })

  it('init 校验失败不取走队列：修正配置后重新 init，照常回放一次', () => {
    precollect()
    const { sent } = arm()
    jsError('kept across a failed init')
    expect(web.init({})).toBe(false)
    expect(sent()).toEqual([])
    expect(web.init(options)).toBe(true)
    expect(messages(sent())).toEqual(['kept across a failed init'])
  })

  it('loader 在 init 之后才被调用：不挂监听、不入队，之后的错误照常只报一次', () => {
    const { sent } = arm()
    expect(web.init(options)).toBe(true)
    const on = vi.spyOn(window, 'addEventListener')
    precollect()
    expect(on).not.toHaveBeenCalled()
    jsError('after a late precollect')
    expect(messages(sent())).toEqual(['after a late precollect'])
  })
})
