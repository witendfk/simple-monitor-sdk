// @vitest-environment jsdom
/**
 * C-24：fetch 采样的克隆体必须与原响应同生共死——独立文件（fetch 包装绑定本文件的第一个 client）。
 *
 * Node 的 fetch（undici）给每个 Response 的内部对象登记了 FinalizationRegistry：对象被回收时，
 * 若它登记的那条流「未上锁、未读取」就直接取消。res.clone() 把这个登记挂在克隆体上，指向的
 * 却是留在原响应里的那条分支——克隆体一旦被回收，业务还没开始读的原响应就被取消
 * （随后 res.text() 报 Body is unusable）。采样用的克隆体没人持有，下一轮 GC 就会被回收。
 *
 * 用例里确定性触发 GC：不靠启动参数，运行时打开 --expose-gc 再取 gc()。
 */
import { describe, it, expect, vi } from 'vitest'
import v8 from 'node:v8'
import vm from 'node:vm'
import { BreadCrumbTypes } from '@simple-monitor/types'
import { MonitorClient } from '@simple-monitor/core'
import { init as initBrowser } from '../../packages/browser/src/index'

/** 运行时取得 gc()。FinalizationRegistry 的回调在 GC 之后的任务里跑，所以 gc 后要让出事件循环 */
function getGc(): () => Promise<void> {
  v8.setFlagsFromString('--expose-gc')
  const gc = vm.runInNewContext('gc') as () => void
  return async () => {
    gc()
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** 持续推送、不主动 close 的文本流 */
function endlessStream(onCancel: () => void = () => undefined) {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
      c.enqueue(new TextEncoder().encode('hello-stream-'.repeat(400)))
    },
    cancel: onCancel,
  })
  return { stream, controller: () => controller }
}

describe('C-24：fetch 采样与 GC', () => {
  const client = new MonitorClient()
  vi.spyOn(client.transport, 'send').mockResolvedValue(undefined)
  const stubFetch = vi.fn()
  // 关键顺序：先 stub window.fetch，再 init（包装绑定该引用）
  Object.assign(window, { fetch: stubFetch })
  initBrowser({ dsn: 'http://localhost/report', apikey: 'k' }, client)
  const collect = getGc()

  it('验收：采样后发生 GC，业务还没开始读的原响应仍可读', async () => {
    const { stream, controller } = endlessStream()
    stubFetch.mockReturnValueOnce(Promise.resolve(new Response(stream)))
    const biz = await window.fetch('http://api.example.com/never-ending')
    await new Promise((resolve) => setTimeout(resolve, 20)) // 等采样链产出面包屑
    expect(client.breadcrumb.getStack().some((b) => b.type === BreadCrumbTypes.FETCH)).toBe(true)

    await collect()
    // 修复前：采样用的克隆 Response 此刻已无人持有，被回收时 undici 取消了业务那条分支，
    // 源头流随之关闭（Invalid state: Controller is already closed）
    controller().enqueue(new TextEncoder().encode('-more'))
    controller().close()
    await expect(biz.text()).resolves.toContain('more')
  })

  it('原响应也被业务丢弃后，两边一起回收、流被取消释放（修法不泄漏）', async () => {
    let cancelled = false
    const { stream } = endlessStream(() => {
      cancelled = true
    })
    stubFetch.mockReturnValueOnce(Promise.resolve(new Response(stream)))
    await (async () => {
      await window.fetch('http://api.example.com/dropped')
    })()
    await new Promise((resolve) => setTimeout(resolve, 20)) // 等采样链结束
    // vi.fn 的 mock.results 一直攥着返回值（那个 Promise → Response）：不清掉，原响应就没被丢弃
    stubFetch.mockClear()

    await collect()
    expect(cancelled).toBe(true)
  })
})
