// @vitest-environment jsdom
/**
 * L-05：预采集的回放在采集层装配里完成，不依赖门面——直接用 browser 的 init 同样补报。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { MonitorClient } from '@simple-monitor/core'
import { init as initBrowser, destroy as destroyBrowser } from '../../packages/browser/src/index'
import { precollect } from '../../packages/browser/src/precollect'

const options = { dsn: 'http://localhost/report', apikey: 'k' }

describe('L-05：预采集回放不依赖门面', () => {
  afterEach(() => {
    destroyBrowser()
    vi.restoreAllMocks()
  })

  it('browser.init 装配采集器时回放：init 之前的错误按发生时刻上报一次', () => {
    precollect()
    const client = new MonitorClient()
    const send = vi.spyOn(client.transport, 'send').mockResolvedValue(undefined)
    window.dispatchEvent(
      new ErrorEvent('error', { error: new Error('before browser init'), message: 'before' })
    )
    expect(send).not.toHaveBeenCalled()

    expect(initBrowser(options, client)).toBe(true)
    expect(send.mock.calls.map(([data]) => data.message)).toEqual(['before browser init'])
  })
})
