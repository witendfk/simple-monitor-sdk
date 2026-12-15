#!/usr/bin/env node
/* eslint-env node */
/**
 * 体积门禁：各发布包的 ESM 入口（packages/<pkg>/dist/*.mjs）的 gzip 字节数 vs 限值。
 *
 * 量什么：发布产物入口本身的 gzip 体积（未压缩标识符；npm 包里的、服务端不经打包器直接加载的
 * 都是这同一份文件）。用来发现体积回归——浏览器端经业务方打包器压缩后的实际传输成本更小。
 *
 * 限值规则：限值 = 记录时的实测 + 余量，余量取「2%」与「64 B」的大者，向上取整到 16 B。
 * 余量只用来吸收 zlib 版本 / 平台之间几个字节的误差，不是留给增长的空间——超过限值 CI 判红。
 *
 * 怎么改限值：可以上调，但只能通过改 scripts/size-budget.json（或 pnpm size --update）。
 * 改动会出现在 diff 里，必须在提交说明里写明原因；体积优化后跑一次 --update 把限值降下来。
 * 不设「不许上调」的规矩：上一版就是那么写的，结果是功能增长后预算没法合理更新、
 * 门禁也没接进 CI，红了没人看见。
 *
 * 用法：pnpm build && pnpm size            校验，超限 exit 1（CI 在 build 之后执行）
 *       pnpm build && pnpm size --update   按当前产物重写 scripts/size-budget.json
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** 余量：取比例与固定字节的大者，只吸收度量误差 */
export const HEADROOM_RATIO = 0.02
export const HEADROOM_MIN_BYTES = 64
const ROUND_TO = 16

/** 限值 = 实测 + 余量，向上取整到 16 B 的倍数 */
export function computeLimit(actual) {
  const headroom = Math.max(HEADROOM_MIN_BYTES, Math.round(actual * HEADROOM_RATIO))
  return Math.ceil((actual + headroom) / ROUND_TO) * ROUND_TO
}

/**
 * 发布入口清单：packages/<pkg>/dist/*.mjs。键是 <pkg>（index 入口）或 <pkg>/<name>（子路径入口），
 * 按键排序，保证输出与预算文件稳定。
 */
export function listEntries(root) {
  const packagesDir = join(root, 'packages')
  if (!existsSync(packagesDir)) return []
  const entries = []
  for (const pkg of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue
    const distDir = join(packagesDir, pkg.name, 'dist')
    if (!existsSync(distDir)) continue
    for (const file of readdirSync(distDir)) {
      const match = /^([A-Za-z0-9_-]+)\.mjs$/.exec(file)
      if (!match) continue
      const key = match[1] === 'index' ? pkg.name : `${pkg.name}/${match[1]}`
      entries.push({ key, file: join(distDir, file) })
    }
  }
  return entries.sort((a, b) => a.key.localeCompare(b.key))
}

export function evaluate(entries, limits) {
  const rows = entries.map(({ key, file }) => {
    const actual = gzipSync(readFileSync(file)).length
    const limit = typeof limits[key] === 'number' ? limits[key] : null
    return { key, actual, limit, ok: limit !== null && actual <= limit }
  })
  const problems = []
  for (const row of rows) {
    if (row.limit === null) problems.push(`${row.key}：没有限值`)
  }
  const known = new Set(rows.map((row) => row.key))
  for (const key of Object.keys(limits)) {
    if (!known.has(key)) problems.push(`${key}：有限值但没有产物`)
  }
  return { rows, problems }
}

/** 限值表数据：写入 scripts/size-budget.json 的内容 */
export function buildBudget(rows, date) {
  return {
    updatedAt: date,
    limits: Object.fromEntries(rows.map((row) => [row.key, computeLimit(row.actual)])),
  }
}

const readLimits = (budgetFile) =>
  existsSync(budgetFile) ? (JSON.parse(readFileSync(budgetFile, 'utf8')).limits ?? {}) : {}

const pad = (n) => String(n).padStart(6)

/**
 * @param {string[]} argv 命令行参数（支持 --update）
 * @param {string} root 仓库根
 * @returns {number} 退出码
 */
export function main(argv, root) {
  const update = argv.includes('--update')
  const budgetFile = join(root, 'scripts', 'size-budget.json')
  const entries = listEntries(root)
  if (entries.length === 0) {
    console.error('体积门禁：没有任何 dist/*.mjs 产物，先 pnpm build')
    return 1
  }

  const limits = readLimits(budgetFile)
  const { rows, problems } = evaluate(entries, limits)

  if (update) {
    const budget = buildBudget(rows, new Date().toISOString().slice(0, 10))
    if (JSON.stringify(budget.limits) === JSON.stringify(limits)) {
      console.log('限值已是最新，无需改动')
      return 0
    }
    writeFileSync(budgetFile, `${JSON.stringify(budget, null, 2)}\n`)
    const raised = []
    for (const row of rows) {
      const before = limits[row.key]
      const after = budget.limits[row.key]
      if (before === after) continue
      const isNew = before === undefined
      const up = isNew || after > before
      if (up) raised.push(row.key)
      console.log(
        `${row.key.padEnd(20)} ${isNew ? '  （新增）' : pad(before)} → ${pad(after)} B  ${up ? '↑' : '↓'}`
      )
    }
    console.log(
      raised.length > 0
        ? `\n已写入 scripts/size-budget.json。上调：${raised.join('、')}——在提交说明里写明原因。`
        : '\n已写入 scripts/size-budget.json（全部下调）。'
    )
    return 0
  }

  for (const row of rows) {
    const limit = row.limit === null ? '   无' : pad(row.limit)
    console.log(
      `${row.ok ? '✓' : '✗'} ${row.key.padEnd(20)} gzip ${pad(row.actual)} B / 限值 ${limit} B`
    )
  }
  console.log(`\n合计 gzip ${rows.reduce((sum, row) => sum + row.actual, 0)} B`)

  if (problems.length > 0) {
    console.error(`\n体积门禁未通过：\n  - ${problems.join('\n  - ')}`)
    console.error('确认后用 pnpm size --update 更新限值表。')
    return 1
  }
  const over = rows.filter((row) => !row.ok)
  if (over.length > 0) {
    console.error(`\n体积门禁未通过：${over.map((row) => row.key).join('、')} 超限。二选一：`)
    console.error('  - 瘦身：去掉多余依赖 / 死代码，重跑 pnpm size')
    console.error('  - 确认增长合理：pnpm size --update 重写限值，并在提交说明里写明原因')
    return 1
  }
  console.log('体积门禁通过')
  return 0
}

const invokedAsScript =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (invokedAsScript) {
  process.exitCode = main(
    process.argv.slice(2),
    resolve(dirname(fileURLToPath(import.meta.url)), '..')
  )
}
