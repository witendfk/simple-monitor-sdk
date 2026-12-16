// @vitest-environment jsdom
/**
 * 导入即无副作用（批 2 第 2 组 L-06）——独立文件：
 * 验证的是模块求值那一刻的行为，被测包只能在本文件里动态 import。
 *
 * 原来导入 @simple-monitor/core 就会创建默认 client（为了给几个兼容导出绑定对象），
 * 两个发送器的 online 监听和行为通道的离场监听在 init 之前全挂上了。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'

const WATCHED = ['online', 'pagehide', 'pageshow', 'visibilitychange', 'beforeunload', 'unload']

/** spy 窗口内注册过的、与本项相关的全局监听类型 */
function watchedRegistrations(
  onWindow: ReturnType<typeof vi.spyOn>,
  onDocument: ReturnType<typeof vi.spyOn>
): string[] {
  return [...onWindow.mock.calls, ...onDocument.mock.calls]
    .map(([type]) => type as string)
    .filter((type) => WATCHED.includes(type))
}

describe('导入期没有全局监听', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('L-06 验收：导入 @simple-monitor/web 不注册 online / pagehide / visibilitychange', async () => {
    const onWindow = vi.spyOn(window, 'addEventListener')
    const onDocument = vi.spyOn(document, 'addEventListener')

    await import('../../packages/web/src/index')

    expect(watchedRegistrations(onWindow, onDocument)).toEqual([])
  })

  it('对照组：init 之后这些监听才出现（证明 spy 确实看得到注册）', async () => {
    const web = await import('../../packages/web/src/index')
    const onWindow = vi.spyOn(window, 'addEventListener')
    const onDocument = vi.spyOn(document, 'addEventListener')

    expect(web.init({ dsn: 'http://localhost/report', apikey: 'k', performance: false })).toBe(true)

    expect(watchedRegistrations(onWindow, onDocument)).toEqual(
      expect.arrayContaining(['online', 'pagehide', 'visibilitychange'])
    )
  })
})
