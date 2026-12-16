import { describe, it, expect, vi, afterEach } from 'vitest'
import { getDefaultMonitorClient, MonitorClient } from '@simple-monitor/core'

// 默认 client 的成员要在导入之后取：导入 @simple-monitor/core 不再创建实例（L-06）
const { transport: transportData, options } = getDefaultMonitorClient()

describe('disabled 配置', () => {
  afterEach(() => {
    options.disabled = false
    vi.restoreAllMocks()
  })

  it('disabled=true 时 send 在最前面拦截，不触达任何上报通道', async () => {
    options.disabled = true
    // 即便 dsn 已配置，disabled 也应在 dsn 判断之前拦截
    transportData.bindOptions({ dsn: 'http://localhost/report', apikey: 'k' })

    const xhrSpy = vi.spyOn(transportData, 'xhrPost').mockImplementation(() => undefined)
    const addSpy = vi
      .spyOn(
        (transportData as unknown as { sender: { add: (d: string, x: unknown) => void } }).sender,
        'add'
      )
      .mockImplementation(() => undefined)

    await transportData.send({ type: 'LOG_ERROR', url: 'x', level: 'Low', message: 'm' } as any)

    // 旧通道与批量信封通道都不触达
    expect(xhrSpy).not.toHaveBeenCalled()
    expect(addSpy).not.toHaveBeenCalled()
  })

  it('disabled 默认 false', () => {
    expect(options.disabled).toBe(false)
  })
})

describe('disabled 对行为域同样生效（C-20）', () => {
  const apiDetail = { method: 'GET', url: 'http://a/x', status: 200, durationMs: 5, slow: false }

  it('disabled: true 时 track() 不入队', () => {
    const client = new MonitorClient()
    client.init({ dsn: 'http://localhost/report', apikey: 'k', disabled: true, trackSampleRate: 1 })
    client.track('x', { a: 1 })
    // 修复前：disabled 只在错误/性能通道消费，行为域照常入队、照常发送
    expect(client.behavior.pendingCount).toBe(0)
  })

  it('disabled: true 时成功请求明细（sendApi）同样不入队', () => {
    const client = new MonitorClient()
    client.init({ dsn: 'http://localhost/report', apikey: 'k', disabled: true, apiSampleRate: 1 })
    client.behavior.sendApi(apiDetail)
    expect(client.behavior.pendingCount).toBe(0)
  })

  it('重新启用后行为域恢复入队', () => {
    const client = new MonitorClient()
    client.init({ dsn: 'http://localhost/report', apikey: 'k', disabled: true, trackSampleRate: 1 })
    client.track('off')
    client.options.disabled = false
    client.track('on')

    expect(client.behavior.pendingCount).toBe(1)
  })
})
