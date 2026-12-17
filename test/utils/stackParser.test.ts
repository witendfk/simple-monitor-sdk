/**
 * D-07：堆栈解析（`extractErrorStack`）的表驱动用例。
 *
 * 两类样本：静态 fixture 覆盖三种引擎的帧形态（每帧断言 url / func / line / column）；
 * 运行时生成的真实 V8 堆栈（同步、async、eval）核对解析结果与原始文本里的行列号一致——
 * 静态样本是我照格式手写的，真实样本用来证明这些格式确实长这样。
 *
 * JSC 的 eval 帧没有拿到可靠样本，这里没有覆盖。
 */
import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { Severity } from '@simple-monitor/types'
import { extractErrorStack } from '@simple-monitor/utils'

interface Frame {
  url: string | null
  func: string
  line: number | null
  column: number | null
}

/** 造一个带指定堆栈文本的错误对象（不经过真实 throw） */
const withStack = (stack: string, extra: Record<string, unknown> = {}): Error =>
  ({ name: 'Error', message: 'boom', stack, ...extra }) as Error

const framesOf = (error: Error): Frame[] =>
  ((extractErrorStack(error, Severity.Normal)!.stack ?? []) as Frame[]).map((f) => ({
    url: f.url,
    func: f.func,
    line: f.line,
    column: f.column,
  }))

/** 只保留解析器给出的四个字段，其余列（args 等）不在契约里 */
const expectFrames = (error: Error, expected: Frame[]): void => {
  expect(framesOf(error)).toEqual(expected)
}

describe('静态样本：V8（Chrome / Edge / Node）', () => {
  it('常规帧、构造帧、async 帧、webpack 与 file 协议', () => {
    expectFrames(
      withStack(
        [
          'Error: boom', // 消息行不是帧
          '    at render (https://app.example.com/static/app.js:412:23)',
          '    at new Widget (https://app.example.com/static/app.js:88:7)',
          '    at async load (https://app.example.com/static/app.js:1200:11)',
          '    at Object.<anonymous> (webpack-internal:///./src/main.ts:9:1)',
          '    at inner (file:///app/src/a.js:10:15)',
        ].join('\n')
      ),
      [
        { url: 'https://app.example.com/static/app.js', func: 'render', line: 412, column: 23 },
        { url: 'https://app.example.com/static/app.js', func: 'new Widget', line: 88, column: 7 },
        {
          url: 'https://app.example.com/static/app.js',
          func: 'async load',
          line: 1200,
          column: 11,
        },
        {
          url: 'webpack-internal:///./src/main.ts',
          func: 'Object.<anonymous>',
          line: 9,
          column: 1,
        },
        { url: 'file:///app/src/a.js', func: 'inner', line: 10, column: 15 },
      ]
    )
  })

  it.each([
    ['https 地址', 'https://app.example.com/static/vendor.js'],
    ['绝对路径（Node）', '/Users/me/app/server.js'],
    ['Windows 路径', 'C:\\app\\server.js'],
    ['相对路径（小程序）', 'pages/index/index.js'],
    ['webpack-internal', 'webpack-internal:///./src/a.js'],
    ['扩展地址', 'chrome-extension://abcdef/injected.js'],
  ])('匿名帧（没有函数名、没有括号）：%s——函数名记 UNKNOWN，位置照常', (_, location) => {
    expectFrames(withStack(`    at ${location}:12:34`), [
      { url: location, func: 'UNKNOWN_FUNCTION', line: 12, column: 34 },
    ])
  })

  it('没有位置的行（`at <anonymous>`）不是帧，前后帧的位置不串', () => {
    expectFrames(
      withStack(
        [
          '    at render (https://app.example.com/static/app.js:4:5)',
          '    at <anonymous>',
          '    at boot (https://app.example.com/static/boot.js:9:15)',
        ].join('\n')
      ),
      [
        { url: 'https://app.example.com/static/app.js', func: 'render', line: 4, column: 5 },
        { url: 'https://app.example.com/static/boot.js', func: 'boot', line: 9, column: 15 },
      ]
    )
  })

  it('原生帧（<anonymous>）：没有位置，url 为 null 而不是字面量 "<anonymous>"', () => {
    expectFrames(
      withStack(['    at new Promise (<anonymous>)', '    at Array.map (<anonymous>)'].join('\n')),
      [
        { url: null, func: 'new Promise', line: null, column: null },
        { url: null, func: 'Array.map', line: null, column: null },
      ]
    )
  })

  it('eval 帧：位置取 eval 调用点的文件与行列，不取 eval 内部的偏移', () => {
    expectFrames(
      withStack(
        [
          '    at insideEval (eval at <anonymous> (https://app.example.com/static/page.js:310:9), <anonymous>:1:17)',
          '    at eval (eval at <anonymous> (https://app.example.com/static/page.js:310:9), <anonymous>:1:17)',
        ].join('\n')
      ),
      [
        {
          url: 'https://app.example.com/static/page.js',
          func: 'insideEval',
          line: 310,
          column: 9,
        },
        { url: 'https://app.example.com/static/page.js', func: 'eval', line: 310, column: 9 },
      ]
    )
  })
})

describe('静态样本：JSC（Safari）', () => {
  it('@ 形式、代码类型当函数名、匿名帧、[native code]', () => {
    expectFrames(
      withStack(
        [
          'render@https://app.example.com/static/app.js:412:23',
          'global code@https://app.example.com/static/app.js:9:15',
          'module code@file:///app/src/m.js:3:20',
          'decodeURI@[native code]',
          '@https://app.example.com/static/anon.js:5:9',
        ].join('\n')
      ),
      [
        { url: 'https://app.example.com/static/app.js', func: 'render', line: 412, column: 23 },
        { url: 'https://app.example.com/static/app.js', func: 'global code', line: 9, column: 15 },
        { url: 'file:///app/src/m.js', func: 'module code', line: 3, column: 20 },
        { url: null, func: 'decodeURI', line: null, column: null },
        {
          url: 'https://app.example.com/static/anon.js',
          func: 'UNKNOWN_FUNCTION',
          line: 5,
          column: 9,
        },
      ]
    )
  })
})

describe('静态样本：Gecko（Firefox）', () => {
  it('带列号的帧、匿名帧、eval 帧（没有列号）', () => {
    expectFrames(
      withStack(
        [
          'render@https://app.example.com/static/app.js:412:23',
          'asyncFunction@https://app.example.com/static/app.js:1200:11',
          '@https://app.example.com/static/anon.js:5:9',
          'run@https://app.example.com/static/boot.js line 60 > eval',
        ].join('\n')
      ),
      [
        { url: 'https://app.example.com/static/app.js', func: 'render', line: 412, column: 23 },
        {
          url: 'https://app.example.com/static/app.js',
          func: 'asyncFunction',
          line: 1200,
          column: 11,
        },
        {
          url: 'https://app.example.com/static/anon.js',
          func: 'UNKNOWN_FUNCTION',
          line: 5,
          column: 9,
        },
        { url: 'https://app.example.com/static/boot.js', func: 'run', line: 60, column: null },
      ]
    )
  })

  it('旧版 Firefox：堆栈文本里没有列号时，顶层帧的列号回落到 error.columnNumber（0 基，加 1）', () => {
    const error = withStack(
      ['inner@file:///app/src/a.js:10', 'outer@file:///app/src/a.js:5'].join('\n'),
      {
        columnNumber: 22,
      }
    )

    expectFrames(error, [
      { url: 'file:///app/src/a.js', func: 'inner', line: 10, column: 23 },
      { url: 'file:///app/src/a.js', func: 'outer', line: 5, column: null },
    ])
  })

  it('只有顶层帧补列号：更深的帧没有列号就是没有', () => {
    const error = withStack(
      ['inner@file:///app/src/a.js:10:7', 'outer@file:///app/src/a.js:5'].join('\n'),
      { columnNumber: 22 }
    )

    expectFrames(error, [
      { url: 'file:///app/src/a.js', func: 'inner', line: 10, column: 7 },
      { url: 'file:///app/src/a.js', func: 'outer', line: 5, column: null },
    ])
  })

  it('顶层帧是 eval 帧时不补列号：columnNumber 是 eval 调用点的列，与 eval 内部的位置无关', () => {
    const error = withStack(
      [
        'run@https://app.example.com/static/boot.js line 60 > eval',
        'boot@https://app.example.com/static/boot.js:5:1',
      ].join('\n'),
      { columnNumber: 22 }
    )

    expectFrames(error, [
      { url: 'https://app.example.com/static/boot.js', func: 'run', line: 60, column: null },
      { url: 'https://app.example.com/static/boot.js', func: 'boot', line: 5, column: 1 },
    ])
  })
})

describe('真实样本：运行时的 V8 堆栈', () => {
  const self = fileURLToPath(import.meta.url)

  /** 从原始堆栈文本里取出函数名为 name 的那一帧的 url:line:column（不依赖被测的解析器） */
  const rawLocation = (
    stack: string,
    name: string
  ): { url: string; line: number; column: number } => {
    const line = stack.split('\n').find((l) => l.includes(`at ${name} (`))
    if (!line) throw new Error(`原始堆栈里没有 ${name} 帧：\n${stack}`)
    const m = line.match(/\((.+?):(\d+):(\d+)\)$/)
    if (!m) throw new Error(`解析不了原始帧：${line}`)
    return { url: m[1], line: Number(m[2]), column: Number(m[3]) }
  }

  it('同步调用：每帧的函数名与 url:line:column 都对得上原始文本', () => {
    function thrower(): never {
      throw new Error('real sync')
    }
    function wrapper(): never {
      thrower()
    }
    let caught: Error | undefined
    try {
      wrapper()
    } catch (e) {
      caught = e as Error
    }
    const frames = framesOf(caught!)
    expect(frames[0]).toMatchObject({ func: 'thrower', ...rawLocation(caught!.stack!, 'thrower') })
    expect(frames[1]).toMatchObject({ func: 'wrapper', ...rawLocation(caught!.stack!, 'wrapper') })
    expect(frames[0].url).toBe(self)
  })

  it('匿名回调：帧不带括号（`at <位置>`），这一帧不丢，位置对得上原始文本', () => {
    // 箭头函数没有函数名，V8 把它所在的位置直接写在 at 后面（顶层脚本也是这个形态）
    const caught = [0].map(() => new Error('bare frame'))[0]
    const rawLine = caught.stack!.split('\n')[1]
    if (/[()]/.test(rawLine)) throw new Error(`这一帧带了括号，不是无函数名的形态：${rawLine}`)
    const m = rawLine.match(/^\s*at (\S.*?):(\d+):(\d+)$/)
    if (!m) throw new Error(`无函数名帧的格式和预期不同：${rawLine}`)

    expect(framesOf(caught)[0]).toEqual({
      url: m[1],
      func: 'UNKNOWN_FUNCTION',
      line: Number(m[2]),
      column: Number(m[3]),
    })
    expect(framesOf(caught)[0].url).toBe(self)
  })

  it('async 帧：函数名与位置对得上原始文本', async () => {
    async function asyncThrower(): Promise<void> {
      await Promise.resolve()
      throw new Error('real async')
    }
    async function asyncWrapper(): Promise<void> {
      await asyncThrower()
    }
    const caught = (await asyncWrapper().catch((e: Error) => e)) as Error
    const frames = framesOf(caught)
    expect(frames[0]).toMatchObject({
      func: 'asyncThrower',
      ...rawLocation(caught.stack!, 'asyncThrower'),
    })
    expect(frames[1].func).toContain('asyncWrapper')
    expect(frames[1]).toMatchObject(rawLocation(caught.stack!, 'asyncWrapper'))
  })

  it('eval 帧：url 是 eval 调用点所在的文件，行列是调用点的行列', () => {
    let caught: Error | undefined
    try {
      eval('function insideEval() { throw new Error("real eval") }\ninsideEval()')
    } catch (e) {
      caught = e as Error
    }
    // 原始帧形如：at insideEval (eval at <anonymous> (file:///…:L:C), <anonymous>:1:N)
    const rawLine = caught!.stack!.split('\n').find((l) => l.includes('at insideEval ('))
    const callSite = rawLine!.match(
      /\(eval at <anonymous> \((.+?):(\d+):(\d+)\), <anonymous>:\d+:\d+\)/
    )
    if (!callSite) throw new Error(`eval 帧的格式和预期不同：${rawLine}`)
    const frames = framesOf(caught!)
    expect(frames[0]).toEqual({
      url: callSite[1],
      func: 'insideEval',
      line: Number(callSite[2]),
      column: Number(callSite[3]),
    })
    expect(frames[0].url).toBe(self)
  })
})
