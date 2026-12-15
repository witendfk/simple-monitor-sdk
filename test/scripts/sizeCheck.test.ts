/**
 * 体积门禁脚本（scripts/size-check.mjs）的用例：限值规则、入口发现、判定与 --update 重写。
 *
 * 门禁在 CI 的 build 之后执行，脚本自己的 bug 会拦住所有提交，所以它也要有用例。
 * 在临时目录里造产物，直接调 main()——走的是命令行同一条路径。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { gzipSync } from 'node:zlib'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  HEADROOM_MIN_BYTES,
  HEADROOM_RATIO,
  buildBudget,
  computeLimit,
  evaluate,
  listEntries,
  main,
} from '../../scripts/size-check.mjs'

const gzipSize = (content: string): number => gzipSync(Buffer.from(content)).length

/** 在临时目录里铺一个仓库骨架：rel 路径 → 文件内容 */
function makeRoot(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'size-check-'))
  for (const [rel, content] of Object.entries(files)) {
    const file = join(root, rel)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, content)
  }
  return root
}

const budget = (limits: Record<string, number>): string =>
  `${JSON.stringify({ updatedAt: '2026-12-15', limits }, null, 2)}\n`

const A_CONTENT = 'export const a = ' + 'x'.repeat(2000)
const B_CONTENT = 'export const b = ' + 'y'.repeat(500)

describe('computeLimit：限值 = 实测 + 余量（2% 与 64 B 取大，向上取整到 16 B）', () => {
  it.each([
    [548, 624], // 小包：固定 64 B 余量占主导 → 612 → 取整 624
    [22073, 22528], // 大包：2% = 441 B → 22514 → 取整 22528
    [0, 64],
  ])('实测 %i B → 限值 %i B', (actual, limit) => {
    expect(computeLimit(actual)).toBe(limit)
  })

  it('任何体积下都保证余量下限，且是 16 的倍数', () => {
    for (const actual of [1, 63, 64, 65, 1000, 3199, 3200, 3201, 50000]) {
      const limit = computeLimit(actual)
      expect(limit - actual).toBeGreaterThanOrEqual(HEADROOM_MIN_BYTES)
      expect(limit - actual).toBeGreaterThanOrEqual(Math.round(actual * HEADROOM_RATIO))
      expect(limit % 16).toBe(0)
    }
  })
})

describe('listEntries：发现全部 ESM 入口', () => {
  it('index 入口键为包名，子路径入口键为 包名/名字；忽略 map 与 cjs；按键排序', () => {
    const root = makeRoot({
      'packages/web/dist/vue.mjs': B_CONTENT,
      'packages/web/dist/react.mjs': B_CONTENT,
      'packages/web/dist/index.mjs': A_CONTENT,
      'packages/web/dist/index.mjs.map': '{}',
      'packages/core/dist/index.mjs': A_CONTENT,
      'packages/core/dist/index.js': A_CONTENT,
      'packages/no-dist/src/index.ts': '',
    })
    expect(listEntries(root).map((entry) => entry.key)).toEqual([
      'core',
      'web',
      'web/react',
      'web/vue',
    ])
  })
})

describe('evaluate：超限、缺限值、多余限值都要报出来', () => {
  // evaluate 要读真实文件量 gzip，所以在临时目录里造产物
  const root = makeRoot({
    'packages/a/dist/index.mjs': A_CONTENT,
    'packages/b/dist/index.mjs': B_CONTENT,
  })
  const entries = listEntries(root)
  const sizeA = gzipSize(A_CONTENT)
  const sizeB = gzipSize(B_CONTENT)

  it('限值内通过，超限不通过', () => {
    const { rows, problems } = evaluate(entries, { a: sizeA, b: 1 })
    expect(rows[0]).toMatchObject({ key: 'a', actual: sizeA, limit: sizeA, ok: true })
    expect(rows[1]).toMatchObject({ key: 'b', actual: sizeB, limit: 1, ok: false })
    expect(problems).toEqual([])
  })

  it('新入口没有限值：不通过并点名', () => {
    const { rows, problems } = evaluate(entries, { a: 1 })
    expect(problems).toEqual(['b：没有限值'])
    expect(rows[1]).toMatchObject({ limit: null, ok: false })
  })

  it('限值表里有已经不存在的入口：点名提示清理', () => {
    const { problems } = evaluate(entries, { a: 1, b: 1, gone: 1 })
    expect(problems).toEqual(['gone：有限值但没有产物'])
  })
})

describe('buildBudget：--update 写出的数据', () => {
  it('每个入口一条限值，按 computeLimit 计算，带日期', () => {
    const rows = [
      { key: 'a', actual: 548, limit: null, ok: false },
      { key: 'b/extra', actual: 22073, limit: null, ok: false },
    ]
    expect(buildBudget(rows, '2026-12-15')).toEqual({
      updatedAt: '2026-12-15',
      limits: { a: 624, 'b/extra': 22528 },
    })
  })
})

describe('main：命令行入口（校验 / --update）', () => {
  const logs: string[] = []
  const errors: string[] = []
  afterEach(() => {
    vi.restoreAllMocks()
    logs.length = 0
    errors.length = 0
  })
  const silent = () => {
    vi.spyOn(console, 'log').mockImplementation((msg: string) => {
      logs.push(msg)
    })
    vi.spyOn(console, 'error').mockImplementation((msg: string) => {
      errors.push(msg)
    })
  }

  const skeleton = {
    'packages/a/dist/index.mjs': A_CONTENT,
    'packages/b/dist/index.mjs': B_CONTENT,
  }
  const limitsNow = { a: gzipSize(A_CONTENT), b: gzipSize(B_CONTENT) }

  it('限值内：退出码 0，逐行列出实测与限值', () => {
    silent()
    const root = makeRoot({ ...skeleton, 'scripts/size-budget.json': budget(limitsNow) })
    expect(main([], root)).toBe(0)
    expect(logs[0]).toMatch(/^✓ a\s+gzip\s+\d+ B \/ 限值\s+\d+ B$/)
    expect(logs.join('\n')).toContain('合计 gzip')
    expect(logs.at(-1)).toContain('体积门禁通过')
  })

  it('超限：退出码 1，给出瘦身与显式上调两条路', () => {
    silent()
    const root = makeRoot({
      ...skeleton,
      'scripts/size-budget.json': budget({ ...limitsNow, b: 1 }),
    })
    expect(main([], root)).toBe(1)
    expect(errors.join('\n')).toContain('b 超限')
    expect(errors.join('\n')).toContain('pnpm size --update')
  })

  it('新入口没有限值：退出码 1', () => {
    silent()
    const root = makeRoot({ ...skeleton, 'scripts/size-budget.json': budget({ a: limitsNow.a }) })
    expect(main([], root)).toBe(1)
    expect(errors.join('\n')).toContain('b：没有限值')
  })

  it('--update：按当前产物重写限值表；再跑一次不改动文件', () => {
    silent()
    const root = makeRoot({ ...skeleton, 'scripts/size-budget.json': budget({ a: 1 }) })
    expect(main(['--update'], root)).toBe(0)
    const written = readFileSync(join(root, 'scripts', 'size-budget.json'), 'utf8')
    expect(JSON.parse(written).limits).toEqual({
      a: computeLimit(limitsNow.a),
      b: computeLimit(limitsNow.b),
    })
    expect(logs.join('\n')).toContain('已写入 scripts/size-budget.json')
    // 新增与上调都要点名：这些需要在提交说明里写原因
    expect(logs.join('\n')).toContain('↑')
    expect(logs.join('\n')).toContain('上调：a、b')

    logs.length = 0
    expect(main(['--update'], root)).toBe(0)
    expect(readFileSync(join(root, 'scripts', 'size-budget.json'), 'utf8')).toBe(written)
    expect(logs.join('\n')).toContain('限值已是最新')
    // 重写之后校验必须通过
    expect(main([], root)).toBe(0)
  })

  it('--update：只列有变化的入口，下调不要求写原因', () => {
    silent()
    const roomy = { a: limitsNow.a + 5000, b: limitsNow.b + 5000 }
    const root = makeRoot({ ...skeleton, 'scripts/size-budget.json': budget(roomy) })
    expect(main(['--update'], root)).toBe(0)
    const out = logs.join('\n')
    expect(out).toContain('↓')
    expect(out).toContain('全部下调')
    expect(out).not.toContain('↑')
  })

  it('没有任何产物：退出码 1 并提示先构建', () => {
    silent()
    expect(main([], makeRoot({}))).toBe(1)
    expect(errors.join('\n')).toContain('先 pnpm build')
  })
})
