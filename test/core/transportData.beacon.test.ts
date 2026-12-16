import { describe, it, expect, vi, afterEach } from 'vitest'
import { getDefaultMonitorClient } from '@simple-monitor/core'

// 默认 client 的成员要在导入之后取：导入 @simple-monitor/core 不再创建实例（L-06）
const { transport: transportData } = getDefaultMonitorClient()

describe('beaconPost (sendBeacon 通道)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('sendBeacon 可用且返回 true → 走 beacon，不走 xhr', () => {
    const beacon = vi.fn(() => true)
    vi.stubGlobal('navigator', { sendBeacon: beacon })
    const xhrSpy = vi.spyOn(transportData, 'xhrPost').mockImplementation(() => undefined)

    transportData.beaconPost({ authInfo: {} } as any, 'http://x/report')

    expect(beacon).toHaveBeenCalledWith('http://x/report', expect.any(String))
    expect(xhrSpy).not.toHaveBeenCalled()
  })

  it('sendBeacon 返回 false → 降级 xhrPost', () => {
    const beacon = vi.fn(() => false)
    vi.stubGlobal('navigator', { sendBeacon: beacon })
    const xhrSpy = vi.spyOn(transportData, 'xhrPost').mockImplementation(() => undefined)

    transportData.beaconPost({ authInfo: {} } as any, 'http://x/report')

    expect(xhrSpy).toHaveBeenCalled()
  })

  it('sendBeacon 不可用 → 降级 xhrPost', () => {
    vi.stubGlobal('navigator', {})
    const xhrSpy = vi.spyOn(transportData, 'xhrPost').mockImplementation(() => undefined)

    transportData.beaconPost({ authInfo: {} } as any, 'http://x/report')

    expect(xhrSpy).toHaveBeenCalled()
  })
})
