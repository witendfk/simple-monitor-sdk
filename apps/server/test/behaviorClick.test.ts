/**
 * click 行为事件的服务端最小集（D-05）：ingest 归一，以及两种存储形态的明细往返一致。
 *
 * behavior_events 是 CREATE TABLE IF NOT EXISTS 的定列表、没有迁移机制——click 的专属字段
 * （text / tagName / href）在 CH 形态打包进既有的 props 列、读出时还原到顶层，不加列。
 * 这里不连 ClickHouse：对「归一事件 → 行」「行 → 明细」两个纯函数断言，
 * 并和 Memory 形态的明细函数逐字段对比。
 */
import { describe, it, expect } from 'vitest'
import { PROTOCOL_VERSION, type TransportEnvelope } from '@simple-monitor/protocol'
import { normalizeEnvelope } from '../src/ingest/normalize'
import { behaviorDetailFields } from '../src/storage/event-storage'
import { behaviorEventToRow, behaviorRowToDetail } from '../src/storage/clickhouse.storage'
import { toClickHouseDateTime } from '../src/storage/clickhouse-datetime'

const SENT_AT = Date.UTC(2026, 11, 17, 10, 0, 0)

function envelopeWith(behavior: Record<string, unknown>): TransportEnvelope {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sentAt: SENT_AT,
    auth: { apiKey: 'k1', release: 'v1', env: 'test', sdk: { name: 'web', version: '0.0.1' } },
    session: { sessionId: 's1', trackerId: 't1' },
    context: { page: '/shop' },
    events: [{ kind: 'behavior', behavior }] as TransportEnvelope['events'],
  }
}

function normalized(behavior: Record<string, unknown>) {
  const result = normalizeEnvelope(envelopeWith(behavior))
  expect(result.rejected).toBe(0)
  expect(result.events).toHaveLength(1)
  return result.events[0]
}

/** Memory 形态 recentBehaviors 的每行输出（memory.storage.ts 的映射） */
function memoryDetail(event: ReturnType<typeof normalized>): Record<string, unknown> {
  return {
    behaviorType: event.type,
    type: event.type,
    ts: event.ts.toISOString(),
    sessionId: event.sessionId,
    page: event.page,
    ...behaviorDetailFields((event.behavior ?? {}) as Record<string, unknown>),
  }
}

const CLICK = {
  behaviorType: 'click',
  selector: '#buy',
  tagName: 'button',
  text: '联系 [phone]',
  href: '/order#/list',
}

/** ClickHouse 以 JSONEachRow 查回时每一列都是字符串：往返用例按这个形态喂给读出函数 */
const queried = (row: ReturnType<typeof behaviorEventToRow>): Record<string, string> =>
  Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value)]))

describe('click 行为事件的服务端最小集（D-05）', () => {
  it('ingest：归一为 kind behavior / type click，专属字段保留', () => {
    const event = normalized(CLICK)
    expect(event.kind).toBe('behavior')
    expect(event.type).toBe('click')
    expect(event.behavior).toEqual(CLICK)
  })

  it('Memory 明细：selector / text / tagName / href 都在顶层', () => {
    const event = normalized(CLICK)
    expect(behaviorDetailFields(event.behavior as Record<string, unknown>)).toEqual({
      selector: '#buy',
      tagName: 'button',
      text: '联系 [phone]',
      href: '/order#/list',
    })
  })

  it('CH 行：不新增列，专属字段打包进 props 列；selector 落同名列', () => {
    const event = normalized(CLICK)
    const row = behaviorEventToRow(event, toClickHouseDateTime(event.ts))
    expect(Object.keys(row)).toEqual([
      'ts',
      'apikey',
      'release',
      'env',
      'sdkName',
      'sdkVersion',
      'sessionId',
      'trackerId',
      'page',
      'viewId',
      'device',
      'behavior_type',
      'name',
      'props',
      'tags',
      'url',
      'load_type',
      'referrer_host',
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'selector',
      'dwell_ms',
      'from_source',
    ])
    expect(row.behavior_type).toBe('click')
    expect(row.selector).toBe('#buy')
    expect(JSON.parse(row.props)).toEqual({
      tagName: 'button',
      text: '联系 [phone]',
      href: '/order#/list',
    })
  })

  it('CH 往返：行读回的明细与 Memory 形态逐字段一致', () => {
    const event = normalized(CLICK)
    const row = behaviorEventToRow(event, toClickHouseDateTime(event.ts))
    expect(behaviorRowToDetail(queried(row))).toEqual(memoryDetail(event))
    expect(behaviorRowToDetail(queried(row))).toMatchObject({
      behaviorType: 'click',
      selector: '#buy',
      tagName: 'button',
      text: '联系 [phone]',
      href: '/order#/list',
    })
  })

  it('CH 往返：没有任何专属字段的 click 不带 props；v1.1 四类的行与明细不变', () => {
    const bare = normalized({ behaviorType: 'click', selector: '#x', tagName: '' })
    const bareRow = behaviorEventToRow(bare, toClickHouseDateTime(bare.ts))
    expect(bareRow.props).toBe('')
    expect(behaviorRowToDetail(queried(bareRow))).toEqual(memoryDetail(bare))
    expect(behaviorRowToDetail(queried(bareRow))).toMatchObject({ selector: '#x' })

    const track = normalized({
      behaviorType: 'track',
      name: 'submit_order',
      props: { text: '这是埋点属性里的 text', plan: 'pro' },
      from: 'api',
    })
    const trackRow = behaviorEventToRow(track, toClickHouseDateTime(track.ts))
    // track 的 props 列仍是埋点属性，不会被当成 click 的专属字段还原
    expect(JSON.parse(trackRow.props)).toEqual({ text: '这是埋点属性里的 text', plan: 'pro' })
    const detail = behaviorRowToDetail(queried(trackRow))
    expect(detail).toEqual(memoryDetail(track))
    expect(detail['tagName']).toBeUndefined()
    expect((detail['props'] as Record<string, unknown>)['text']).toBe('这是埋点属性里的 text')
  })
})
