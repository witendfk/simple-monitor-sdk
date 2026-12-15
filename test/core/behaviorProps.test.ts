/**
 * track() 的 props 入缓冲前的归一与隔离（批 1 第 5 组 C-11）。
 *
 * props 是业务对象：读它的属性就是在跑业务的 getter。带抛错 getter 的属性曾让
 * 异常从 track() 抛回业务调用栈（监控伤宿主）。修法顺带做掉 C-12 留给本组的
 * 「入缓冲前 JSON 归一」——缓冲里存 JSON 归一后的快照：
 *  - getter 只在 track() 的调用栈里求值一次；
 *  - 业务之后改对象，不影响已入队的事件；
 *  - 体积上限按 wire 形态计量。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { MonitorClient } from '@simple-monitor/core'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k', trackSampleRate: 1 }

type BufferedEvent = { data: { behavior: { behaviorType: string; props?: unknown } } }

/** 从 BehaviorTracker 内部 sender 的缓冲读已入队的 track 事件（测试观测口） */
function bufferedTrackProps(client: MonitorClient): unknown {
  const sender = (
    client.behavior as unknown as { sender: { groups: Map<string, BufferedEvent[]> } }
  ).sender
  const track = [...sender.groups.values()]
    .flat()
    .find((p) => p.data.behavior?.behaviorType === 'track')
  return track?.data.behavior.props
}

describe('track() 的 props：抛错 getter 隔离', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('C-11 带抛错 getter 的属性被跳过，其余属性照常入队，track() 不抛', () => {
    const client = new MonitorClient()
    client.init(baseOptions)
    const hostile = {
      get token(): string {
        throw new Error('getter exploded')
      },
      ok: 'fine',
    }

    // 修复前：异常从 track() 抛回业务调用栈
    expect(() => client.track('evt', hostile)).not.toThrow()
    expect(bufferedTrackProps(client)).toEqual({ ok: 'fine' })
  })

  it('C-11 枚举键名本身抛错（Proxy ownKeys 陷阱）：整个 props 丢弃，事件照常入队', () => {
    const client = new MonitorClient()
    client.init(baseOptions)
    const hostile = new Proxy(
      {},
      {
        ownKeys(): ArrayLike<string> {
          throw new Error('ownKeys exploded')
        },
      }
    )

    expect(() => client.track('evt', hostile)).not.toThrow()
    expect(bufferedTrackProps(client)).toBeUndefined()
  })

  it('嵌套对象里的抛错 getter：整个 props 丢弃（序列化失败即整弃的既有规则），不连带丢失事件', () => {
    const client = new MonitorClient()
    client.init(baseOptions)
    const props = {
      nested: {
        get boom(): string {
          throw new Error('nested getter exploded')
        },
      },
    }

    expect(() => client.track('evt', props)).not.toThrow()
    expect(bufferedTrackProps(client)).toBeUndefined()
  })
})

describe('track() 的 props：入缓冲前 JSON 归一（快照语义）', () => {
  it('入队的是 track() 调用时刻的快照：业务之后改对象，已入队的事件不变；Date 已是 ISO 字符串', () => {
    const client = new MonitorClient()
    client.init(baseOptions)
    const order = { id: 'a1', items: [1, 2], at: new Date(0) }

    client.track('order_created', order)
    // 业务随后继续使用同一个对象
    order.items.push(3)
    order.id = 'changed'

    expect(bufferedTrackProps(client)).toEqual({
      id: 'a1',
      items: [1, 2],
      at: '1970-01-01T00:00:00.000Z',
    })
  })

  it('归一后的快照不再触发 getter：flush 时序列化缓冲里的 props 不抛', () => {
    const client = new MonitorClient()
    client.init(baseOptions)
    let armed = false
    const props = {
      get seq(): number {
        if (armed) throw new Error('getter armed after track()')
        return 1
      },
    }

    client.track('evt', props)
    armed = true
    // 入队后属性只被读过一次；此后缓冲里是普通数据
    expect(armed).toBe(true)
    expect(() => JSON.stringify(bufferedTrackProps(client))).not.toThrow()
  })
})
