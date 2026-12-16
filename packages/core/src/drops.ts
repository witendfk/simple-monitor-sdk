/**
 * 丢弃账本（H-02，docs/SPEC.md §3.1 context.dropped）
 *
 * 事件已经产生、但没有进入发送缓冲或最终没有送达，按「事件类别 × 丢弃原因」累计；
 * 信封组装时结账，挂在下一个组装出来的信封上随它走。两条通道与离线缓存共用一本账。
 * 此前这些丢弃只有 logger.warn（默认还关着），甚至什么都没有——采样率一降、行为预算一耗尽，
 * 接收端看到的数据变少，却无从知道少了多少、少在哪一环。
 */
import { LIMITS, type DropEntry } from '@simple-monitor/protocol'

/** 丢弃原因（已知值；wire 上是开放 string，新增取值不需要升协议版本） */
export type DropReason =
  | 'dedup'
  | 'sample'
  | 'filter'
  | 'consent'
  | 'budget'
  | 'queue_overflow'
  | 'cache_overflow'
  | 'offline_expired'
  | 'rejected'
  | 'serialize'

const OVERFLOW_KEY = 'other:other'

export class DropLedger {
  private readonly counts = new Map<string, DropEntry>()

  /** 记一笔；count ≤ 0 不记 */
  record(kind: string, reason: DropReason, count = 1): void {
    if (!(count > 0)) return
    let key = `${kind}:${reason}`
    let entry = this.counts.get(key)
    // 条目数是协议结构约束：常规组合最多占到上限减一，留一个位置给溢出桶，结账时一定装得下
    if (
      !entry &&
      this.counts.size >= LIMITS.maxDropEntries - (this.counts.has(OVERFLOW_KEY) ? 0 : 1)
    ) {
      key = OVERFLOW_KEY
      entry = this.counts.get(key)
    }
    if (!entry) {
      entry =
        key === OVERFLOW_KEY
          ? { kind: 'other', reason: 'other', count: 0 }
          : { kind, reason, count: 0 }
      this.counts.set(key, entry)
    }
    entry.count += count
  }

  /** 结账：取走全部计数；没有丢弃时返回 undefined（wire 上不带这个字段） */
  take(): DropEntry[] | undefined {
    if (this.counts.size === 0) return undefined
    const entries = [...this.counts.values()]
    this.counts.clear()
    return entries
  }
}

/**
 * 一封已序列化的信封里按事件类别计数（离线缓存淘汰 / 过期时上账用）。
 * 解析不出事件的信封按 other 记 1 封。
 */
export function tallyEnvelopeEvents(json: string): Array<[kind: string, count: number]> {
  let events: unknown
  try {
    events = (JSON.parse(json) as { events?: unknown } | null)?.events
  } catch {
    /* 不是 JSON：按 other 记 */
  }
  if (!Array.isArray(events)) return [['other', 1]]
  const tally = new Map<string, number>()
  for (const event of events) {
    const kind =
      typeof (event as { kind?: unknown })?.kind === 'string'
        ? (event as { kind: string }).kind
        : 'other'
    tally.set(kind, (tally.get(kind) ?? 0) + 1)
  }
  return [...tally]
}
