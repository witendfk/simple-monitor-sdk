/**
 * 会话与用户标识（M2，总纲 §4.1 前置字段）
 *
 * - sessionId：sessionStorage 级，关标签页失效——会话分析的主键；
 * - trackerId：localStorage 级，跨会话稳定——用户级聚合的维度。
 *
 * 存储不可用（隐私模式/SSR/测试 node 环境）逐级降级到内存，
 * 语义退化为「进程内会话」，不抛错不阻断上报。
 */
import { generateUUID, getGlobal } from '@simple-monitor/utils'

const SESSION_KEY = 'simple-monitor-session-id'
const TRACKER_KEY = 'simple-monitor-tracker-id'

type StorageKind = 'localStorage' | 'sessionStorage'

/**
 * 取存储对象并执行读写，任何一步抛错都降级。
 * 沙箱 iframe、禁用存储的环境里，window.localStorage 这个 getter 本身就抛 SecurityError
 * ——不是 getItem 抛，是取属性这一步抛。所以取值必须在 try 里：原来它作为实参在 try 之外求值，
 * 异常一路穿到 transport.send（事件连缓冲都没进，而 send 把异常消化成一条日志，接入方看不到）。
 */
function safeStorage(kind: StorageKind, fn: (s: Storage) => void): void {
  try {
    const storage = getGlobal<any>()[kind]
    if (storage) fn(storage)
  } catch {
    /* 隐私模式 / 禁用 cookie / 沙箱：降级到内存 */
  }
}

export class SessionManager {
  private memorySessionId: string | null = null
  private memoryTrackerId: string | null = null

  /** 会话标识：sessionStorage → 内存降级 */
  getSessionId(): string {
    let id: string | null = null
    safeStorage('sessionStorage', (s) => {
      id = s.getItem(SESSION_KEY)
      if (!id) {
        id = generateUUID()
        s.setItem(SESSION_KEY, id)
      }
    })
    if (id) return id
    if (!this.memorySessionId) this.memorySessionId = generateUUID()
    return this.memorySessionId
  }

  /** 用户标识：localStorage → 内存降级（原 transportData.getDefaultTrackerId 逻辑迁移） */
  getTrackerId(): string {
    let id: string | null = null
    safeStorage('localStorage', (s) => {
      id = s.getItem(TRACKER_KEY)
      if (!id) {
        id = generateUUID()
        s.setItem(TRACKER_KEY, id)
      }
    })
    if (id) return id
    if (!this.memoryTrackerId) this.memoryTrackerId = generateUUID()
    return this.memoryTrackerId
  }
}
