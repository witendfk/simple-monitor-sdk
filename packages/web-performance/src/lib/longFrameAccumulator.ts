/**
 * 长帧脚本累加器（LoAF，纯状态机，脱离浏览器可单测）
 *
 * 输入 long-animation-frame entry（duration ≥ 50ms 的长帧）。帧级计数全量：count / totalDuration /
 * totalBlocking / worst；脚本归因只留最慢的 topN 条（跨帧按脚本耗时降序）——归因样本带 URL 与函数名，
 * 全量留会让 detail 失控，而「谁最慢」看最慢的几条就够。字段对齐 PerformanceScriptTiming。
 */
import { stripUrl } from '../utils'

export const LONG_FRAME_SCRIPT_TOP_N = 10

/** PerformanceScriptTiming 上归因用得到的字段 */
export interface LongFrameScriptTiming {
  invoker?: string
  invokerType?: string
  sourceURL?: string
  sourceFunctionName?: string
  sourceCharPosition?: number
  duration: number
  forcedStyleAndLayoutDuration?: number
  pauseDuration?: number
}

/** 归因样本：脚本自身的字段 + 所在帧的起点与耗时（同一帧里的脚本可以据此聚到一起） */
export type LongFrameScriptSample = LongFrameScriptTiming & {
  frameStart: number
  frameDuration: number
}

export interface LongFrameInput {
  startTime: number
  duration: number
  blockingDuration?: number
  scripts?: Array<Partial<LongFrameScriptTiming>>
}

export interface LongFrameState {
  count: number
  totalDuration: number
  totalBlocking: number
  worst: number
  top: LongFrameScriptSample[]
}

/** 可选字段只在有值时带：空函数名、-1 的字符位置是 Chrome 的「未知」 */
function toSample(
  script: Partial<LongFrameScriptTiming>,
  duration: number,
  frameStart: number,
  frameDuration: number
): LongFrameScriptSample {
  const sample = { duration, frameStart, frameDuration } as LongFrameScriptSample
  const text = (key: 'invoker' | 'invokerType' | 'sourceURL' | 'sourceFunctionName'): void => {
    const value = script[key]
    if (typeof value === 'string' && value) {
      sample[key] = key === 'sourceURL' ? stripUrl(value) : value
    }
  }
  text('invoker')
  text('invokerType')
  text('sourceURL')
  text('sourceFunctionName')
  const num = (
    key: 'sourceCharPosition' | 'forcedStyleAndLayoutDuration' | 'pauseDuration'
  ): void => {
    const value = script[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) sample[key] = value
  }
  num('sourceCharPosition')
  num('forcedStyleAndLayoutDuration')
  num('pauseDuration')
  return sample
}

export const createLongFrameAccumulator = (topN: number = LONG_FRAME_SCRIPT_TOP_N) => {
  const state: LongFrameState = { count: 0, totalDuration: 0, totalBlocking: 0, worst: 0, top: [] }
  return {
    process(entry: LongFrameInput): void {
      const duration =
        typeof entry?.duration === 'number' && entry.duration > 0 ? entry.duration : 0
      if (duration <= 0) return
      state.count += 1
      state.totalDuration += duration
      const blocking =
        typeof entry.blockingDuration === 'number' && entry.blockingDuration > 0
          ? entry.blockingDuration
          : 0
      state.totalBlocking += blocking
      if (duration > state.worst) state.worst = duration
      for (const script of entry.scripts ?? []) {
        const d = typeof script?.duration === 'number' && script.duration > 0 ? script.duration : 0
        if (d > 0) state.top.push(toSample(script, d, entry.startTime, duration))
      }
      state.top.sort((a, b) => b.duration - a.duration)
      if (state.top.length > topN) state.top.length = topN
    },
    state,
  }
}
