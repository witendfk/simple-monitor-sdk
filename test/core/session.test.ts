// @vitest-environment jsdom
/**
 * 存储被禁用时的会话降级（批 1 第 5 组 C-19）。
 *
 * 沙箱 iframe、禁用存储的环境里，window.localStorage / sessionStorage 的 getter 本身抛
 * SecurityError——不是 getItem 抛，是取属性这一步就抛。SessionManager 原来在 safeStorage 的
 * try 之外求这个值，异常一路穿到 transport.send：事件连缓冲都没进，而 send 把异常消化成一条
 * 日志，接入方什么都看不到。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ErrorTypes } from '@simple-monitor/types'
import { MonitorClient, SessionManager } from '@simple-monitor/core'
import type { TransportEnvelope } from '@simple-monitor/protocol'

const prevFetch = globalThis.fetch
const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

/** 让 window.localStorage / sessionStorage 的 getter 抛 SecurityError；返回恢复函数 */
function denyStorage(): () => void {
  const names = ['localStorage', 'sessionStorage'] as const
  const saved = names.map((name) => Object.getOwnPropertyDescriptor(window, name))
  names.forEach((name) => {
    Object.defineProperty(window, name, {
      configurable: true,
      get(): never {
        throw new DOMException('Access is denied for this document.', 'SecurityError')
      },
    })
  })
  return () => {
    names.forEach((name, i) => {
      if (saved[i]) Object.defineProperty(window, name, saved[i]!)
      else delete (window as unknown as Record<string, unknown>)[name]
    })
  }
}

describe('SessionManager：存储 getter 抛 SecurityError', () => {
  let restore: () => void
  beforeEach(() => {
    restore = denyStorage()
  })
  afterEach(() => restore())

  it('C-19 getSessionId / getTrackerId 不抛，降级到内存且实例内稳定', () => {
    const session = new SessionManager()
    expect(() => session.getSessionId()).not.toThrow()

    const sessionId = session.getSessionId()
    expect(sessionId).toBeTruthy()
    expect(session.getSessionId()).toBe(sessionId)
    expect(session.getTrackerId()).toBeTruthy()
  })
})

describe('存储可用时照常持久化（回归）', () => {
  afterEach(() => {
    window.sessionStorage.clear()
    window.localStorage.clear()
  })

  it('会话标识写进 sessionStorage：换一个 SessionManager 实例取到同一个值', () => {
    const sessionId = new SessionManager().getSessionId()

    expect(window.sessionStorage.getItem('simple-monitor-session-id')).toBe(sessionId)
    expect(new SessionManager().getSessionId()).toBe(sessionId)
  })
})

describe('沙箱环境端到端（C-19 验收）', () => {
  it('事件照常进缓冲并发送，信封的 session.sessionId 非空', async () => {
    const restore = denyStorage()
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      () => Promise.resolve(new Response(null, { status: 200 }))
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch
    vi.useFakeTimers()
    try {
      const client = new MonitorClient()
      client.init(baseOptions)
      await client.transport.send({
        type: ErrorTypes.LOG_ERROR,
        url: 'http://x/',
        level: 'Low',
        message: 'm',
      })
      // 修复前：send 内部取 trackerId 时抛错并被消化，事件连缓冲都没进
      expect(client.transport.bufferedCount).toBe(1)

      await vi.advanceTimersByTimeAsync(5000)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const init = fetchMock.mock.calls[0][1]
      const envelope = JSON.parse(String(init?.body)) as TransportEnvelope
      expect(envelope.session.sessionId).toBeTruthy()
    } finally {
      vi.useRealTimers()
      globalThis.fetch = prevFetch
      restore()
    }
  })
})
