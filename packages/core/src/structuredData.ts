/**
 * 业务结构化数据的快照与上限（track props、事件级 extra、setContext 的值、手动面包屑 data 共用）：
 *  - JSON 归一：getter 只在这里求值一次，之后改对象不影响已入队的数据，体积按 wire 形态计量；
 *  - 逐属性读取隔离：抛错 getter 的属性跳过——这些是业务对象，异常不能抛回业务调用栈；
 *  - 键数截断；序列化后超体积上限的整个丢弃，不截断造假；枚举或序列化本身抛错也整个丢弃。
 * label 传了才告警（track 的 props 是高频路径，静默）。
 */
import { LIMITS } from '@simple-monitor/protocol'
import { logger } from '@simple-monitor/utils'

/** extra 类数据的限值（单个对象） */
export const EXTRA_LIMITS = { keys: LIMITS.extraKeys, bytes: LIMITS.extraBytes } as const

export function snapshotRecord(
  value: unknown,
  limits: { keys: number; bytes: number },
  label?: string
): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    if (label) logger.warn(`${label} 需要是对象，已忽略`)
    return undefined
  }
  const source = value as Record<string, unknown>
  let out: Record<string, unknown>
  try {
    out = {}
    for (const key of Object.keys(source).slice(0, limits.keys)) {
      try {
        out[key] = source[key]
      } catch {
        /* 抛错 getter 的属性：跳过 */
      }
    }
  } catch {
    if (label) logger.warn(`${label} 无法读取，已忽略`)
    return undefined
  }
  let json: string | undefined
  try {
    json = JSON.stringify(out)
    if (json === undefined) throw new Error('not serializable')
    if (json.length > limits.bytes) {
      if (label) logger.warn(`${label} 序列化后超过 ${limits.bytes} 字符上限，已忽略`)
      return undefined
    }
    const plain: unknown = JSON.parse(json)
    // toJSON 之类的键会让 stringify 的结果不是对象——协议要的是对象，不是就丢弃
    return plain && typeof plain === 'object' && !Array.isArray(plain)
      ? (plain as Record<string, unknown>)
      : undefined
  } catch {
    if (label) logger.warn(`${label} 无法序列化，已忽略`)
    return undefined
  }
}

/** 事件级标签：键 ≤64、值 ≤128 字符（与 setTag 同口径），最多 maxTags 个（保留先写入的）；对象值跳过 */
export function sanitizeTags(tags: unknown, maxTags: number): Record<string, string> | undefined {
  if (!tags || typeof tags !== 'object' || Array.isArray(tags)) return undefined
  const source = tags as Record<string, unknown>
  const out: Record<string, string> = {}
  try {
    for (const key of Object.keys(source).slice(0, maxTags)) {
      const value = source[key]
      if (value !== null && typeof value === 'object') continue
      out[key.slice(0, 64)] = String(value).slice(0, 128)
    }
  } catch {
    return undefined
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** 自定义分组键：非字符串或空白视为没传；超长截断到 LIMITS.fingerprint */
export function sanitizeFingerprint(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, LIMITS.fingerprint) : undefined
}
