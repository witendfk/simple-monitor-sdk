// @vitest-environment jsdom
/**
 * H-07：行为信封与主信封共用同一个基座——trackerId 钩子、page 清洗、版本、用户身份都只有一处口径。
 * H-05：SDK 版本只有一个来源——构建期从包版本注入，十包版本一致，用例锁住不漂。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { MonitorClient, clearDedup } from '@simple-monitor/core'
import { SDK_VERSION } from '@simple-monitor/shared'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k', trackSampleRate: 1 }

// 手动上报的去重键是会话级的（customTag + type + name + apikey）：不清理的话，同一个 tag 在
// 这个文件里用到第 3 次就被去重，后面的用例根本发不出错误信封
afterEach(() => clearDedup())

interface Envelope {
  auth: { sdk: { name: string; version: string } }
  session: { sessionId: string; trackerId: string }
  context: Record<string, unknown>
  events: Array<{ kind: string }>
}

/** 让两类信封各出一次（各带同一个用户身份与全局标签），从 fetch 桩里读出来 */
async function emit(
  options: Record<string, unknown>
): Promise<{ error: Envelope; behavior: Envelope }> {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })))
  vi.stubGlobal('fetch', fetchMock)
  const client = new MonitorClient()
  client.init(options as never)
  client.setUser({ id: 'u-1' })
  client.setTag('plan', 'pro')
  client.captureMessage('for the error envelope', { tag: 'h07' })
  client.track('for the behavior envelope')
  await expect(client.flush()).resolves.toBe(true)
  const envelopes = fetchMock.mock.calls.map(
    ([, init]) => JSON.parse((init as RequestInit).body as string) as Envelope
  )
  const error = envelopes.find((envelope) => envelope.events[0]?.kind === 'error')
  const behavior = envelopes.find((envelope) => envelope.events[0]?.kind === 'behavior')
  if (!error || !behavior) {
    throw new Error(
      '两类信封没有都发出来：' + envelopes.map((envelope) => envelope.events[0]?.kind).join(', ')
    )
  }
  return { error, behavior }
}

const pkg = (name: string): { version: string } =>
  JSON.parse(readFileSync(resolve(process.cwd(), `packages/${name}/package.json`), 'utf8'))

describe('H-07：两类信封同一个基座', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
  })

  it('backTrackerId 钩子对两类信封都生效', async () => {
    const { error, behavior } = await emit({ ...baseOptions, backTrackerId: () => 'user-42' })
    expect(error.session.trackerId).toBe('user-42')
    expect(behavior.session.trackerId).toBe('user-42')
  })

  it('page 都经过 sanitizePageUrl：同一份（origin + pathname，不带 query / hash）', async () => {
    window.history.replaceState({}, '', '/profile?token=abc#secret')
    const { error, behavior } = await emit(baseOptions)
    expect(error.context.page).toBe(window.location.origin + '/profile')
    expect(behavior.context.page).toBe(error.context.page)
  })

  it('用户身份与全局标签对两类信封一致', async () => {
    const { error, behavior } = await emit(baseOptions)
    expect(error.context.user).toEqual({ id: 'u-1' })
    expect(behavior.context.user).toEqual(error.context.user)
    expect(behavior.context.tags).toEqual(error.context.tags)
  })
})

describe('H-05：SDK 版本只有一个来源', () => {
  it('两类信封的 auth.sdk.version 同值，等于 core 包的版本', async () => {
    const { error, behavior } = await emit(baseOptions)
    expect(error.auth.sdk.version).toBe(pkg('core').version)
    expect(behavior.auth.sdk.version).toBe(error.auth.sdk.version)
  })

  it('源码常量等于 shared 包的版本（构建期注入的回落值不能漂）', () => {
    expect(SDK_VERSION).toBe(pkg('shared').version)
  })

  it('十包版本一致：任何一个包的版本都等于上报的 SDK 版本', () => {
    const packages = readdirSync(resolve(process.cwd(), 'packages'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
    expect(packages).toHaveLength(10)
    for (const name of packages) {
      expect(pkg(name).version, `${name} 的版本`).toBe(SDK_VERSION)
    }
  })
})
