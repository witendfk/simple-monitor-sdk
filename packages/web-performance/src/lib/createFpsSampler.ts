import { roundByFour } from '../utils'
import { onDispose } from './lifecycle'

export interface FpsSampler {
  /** 采样完成或被结算后兑现：平均帧率；一帧都没采到兑现 undefined */
  readonly result: Promise<number | undefined>
  /**
   * 立即结算已采样本并返回平均帧率（无样本 → undefined）。重复调用幂等。
   * 页面隐藏/卸载时由调用方同步触发：rAF 在后台停摆，且值必须先于批量 flush 取数入库。
   */
  settle(): number | undefined
}

/**
 * FPS 采样器：每秒结算一次帧数，采满 count 个样本后取平均。
 *
 * 三个易错点（encode 旧实现都踩过）：
 *  1. 计时必须用 performance.now()（单调高精度），不能用 Date.now()
 *     ——后者毫秒精度低，且系统时钟会因 NTP 校时回跳，可能算出负值或异常 fps。
 *  2. 后台 tab 时浏览器会暂停/节流 requestAnimationFrame，采样不再推进。
 *     采样器不自己监听 visibilitychange——结算时机交给调用方（initFPS）决定：
 *     自己监听 document 的话，会晚于编排层 flush 的 window 捕获监听执行，值赶不上取数。
 *  3. 停止条件用 >= count，避免多采一个样本（off-by-one）。
 *
 * 一帧都没采到时结算结果是 undefined 而不是 0：0 会被当成「掉帧到 0」写进库。
 *
 * @param count 采样次数（如 5 = 采 5 个「每秒帧数」取平均）
 */
const createFpsSampler = (count: number): FpsSampler => {
  let frame = 0
  let lastFrameTime = performance.now()
  const fpsQueue: number[] = []
  let timerId = 0
  let done = false
  let value: number | undefined

  const average = (): number | undefined =>
    fpsQueue.length
      ? roundByFour(fpsQueue.reduce((sum, fps) => sum + fps, 0) / fpsQueue.length, 2)
      : undefined

  let resolveResult!: (fps: number | undefined) => void
  const result = new Promise<number | undefined>((resolve) => {
    resolveResult = resolve
  })

  const settle = (): number | undefined => {
    if (done) return value
    done = true
    cancelAnimationFrame(timerId)
    value = average()
    resolveResult(value)
    return value
  }

  // 引擎实例销毁：停掉采样循环。result 不兑现——调用方（initFPS）只拿它入库上报，
  // 实例都没了，入库没有意义
  onDispose(() => {
    done = true
    cancelAnimationFrame(timerId)
  })

  const calculate = (): void => {
    if (done) return
    const now = performance.now()
    frame += 1

    if (now >= lastFrameTime + 1000) {
      fpsQueue.push(Math.round(frame / ((now - lastFrameTime) / 1000)))
      frame = 0
      lastFrameTime = now

      if (fpsQueue.length >= count) {
        settle()
        return
      }
    }
    timerId = requestAnimationFrame(calculate)
  }

  timerId = requestAnimationFrame(calculate)
  return { result, settle }
}

export default createFpsSampler
