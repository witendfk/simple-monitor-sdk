/**
 * 十个包的 package.json 都声明 "sideEffects": false（批 2 第 2 组 L-06）。
 *
 * 声明本身不会自己守住：这里锁住字段在位。声明是否属实——导入期确实没有副作用——
 * 由 test/web/importSideEffects.test.ts 从行为上验证。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

const PACKAGES = [
  'protocol',
  'types',
  'shared',
  'utils',
  'core',
  'browser',
  'web-performance',
  'web',
  'react',
  'vue',
]

describe('发布包声明 sideEffects: false', () => {
  it.each(PACKAGES)('@simple-monitor/%s', (pkg) => {
    const manifest = JSON.parse(
      readFileSync(join(process.cwd(), 'packages', pkg, 'package.json'), 'utf8')
    ) as Record<string, unknown>
    expect(manifest.sideEffects).toBe(false)
  })

  it('清单覆盖 packages/ 下的全部包（新加包时这里会红，提醒补声明）', () => {
    const dirs = readdirSync(join(process.cwd(), 'packages'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
    expect([...PACKAGES].sort()).toEqual(dirs.sort())
  })
})
