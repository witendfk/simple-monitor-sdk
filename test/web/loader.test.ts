// @vitest-environment node
/**
 * L-05：loader 子路径的两条结构性约束。
 *
 * 1. 不拉 SDK 主体。loader 的意义就是在 SDK 主体之前加载——它一旦 import 了任何东西，
 *    业务为了「早点接住错误」反而要先把整套 SDK 拉下来。这里锁在源码层面。
 * 2. SSR / Node 下调用 precollect() 不抛。同构应用的入口代码会在服务端执行。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PRECOLLECT_KEY, precollect } from '../../packages/browser/src/precollect'

const source = (relative: string): string => readFileSync(resolve(process.cwd(), relative), 'utf8')
/** 全部静态 import / export-from 的来源（去重：值与类型分两行从同一处转出算一个） */
const importSources = (code: string): string[] =>
  Array.from(
    new Set(
      Array.from(
        code.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s*['"]([^'"]+)['"]/gm),
        (m) => m[1]
      )
    )
  )

describe('L-05：loader 子路径', () => {
  it('预采集模块零依赖：没有任何 import', () => {
    expect(importSources(source('packages/browser/src/precollect.ts'))).toEqual([])
    expect(source('packages/browser/src/precollect.ts')).not.toMatch(/\brequire\(/)
  })

  it('web/loader 只转出预采集模块，不碰 SDK 主体', () => {
    expect(importSources(source('packages/web/src/loader.ts'))).toEqual([
      '@simple-monitor/browser/precollect',
    ])
  })

  it('没有 window 时 precollect() 什么都不做、也不抛', () => {
    expect(() => precollect()).not.toThrow()
    const globals = globalThis as unknown as Record<string, unknown>
    expect(globals[PRECOLLECT_KEY]).toBeUndefined()
  })
})
