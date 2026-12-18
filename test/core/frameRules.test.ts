// @vitest-environment jsdom
/**
 * E-04 帧的业务代码标记与帧改写（docs/SPEC.md §3.2「stackFrames[].inApp」、§3.4 指纹分工）
 *
 * SDK 上报前给每个堆栈帧标 inApp（是不是业务代码）；去重键与服务端分组指纹都按「第一个业务帧」定位——
 * 库里抛出的错误归到调用它的业务代码上，而不是按库里创建错误的位置。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MonitorClient, Options, clearDedup, locateFrame } from '@simple-monitor/core'
import { logger } from '@simple-monitor/utils'
import { ErrorTypes, type InitOptions, type ReportDataType } from '@simple-monitor/types'
import { sentEnvelopes, stubFetch, type WireEnvelope } from './helpers/wire'

type Frame = { url: string | null; func: string; line: number; column: number }
type WireFrame = {
  url: string | null
  func: string | null
  line: number | null
  column: number | null
  inApp?: boolean
}

const frame = (url: string | null, line = 1, column = 1): Frame => ({
  url,
  func: 'f',
  line,
  column,
})

/** 一条带堆栈的 JS 错误（栈由外到内）；可选错误链 */
function jsError(stack: Frame[], message = 'e04-boom', causes?: unknown[]): ReportDataType {
  return {
    type: ErrorTypes.JAVASCRIPT_ERROR,
    name: 'TypeError',
    message,
    url: 'http://localhost/',
    level: 'normal',
    stack,
    ...(causes ? { causes } : {}),
  } as ReportDataType
}

const clients: MonitorClient[] = []

/** 发一条错误，返回 wire 上的错误事件 */
async function sent(
  data: ReportDataType,
  init: Record<string, unknown> = {}
): Promise<WireEnvelope['events'][number]> {
  const fetchMock = stubFetch()
  const client = new MonitorClient()
  clients.push(client)
  client.init({ dsn: 'http://x/report', apikey: 'k', ...init } as InitOptions)
  await client.send(data as never)
  expect(await client.flush(0)).toBe(true)
  return sentEnvelopes(fetchMock)[0].events[0]
}

/** 同一条错误连发 times 次（每次深拷贝），返回 wire 上的事件条数（去重后的数量） */
async function sendTimes(
  data: ReportDataType,
  times: number,
  init: Record<string, unknown> = {}
): Promise<number> {
  const fetchMock = stubFetch()
  const client = new MonitorClient()
  clients.push(client)
  client.init({ dsn: 'http://x/report', apikey: 'k', ...init } as InitOptions)
  for (let i = 0; i < times; i += 1) {
    await client.send(JSON.parse(JSON.stringify(data)) as never)
  }
  expect(await client.flush(0)).toBe(true)
  return sentEnvelopes(fetchMock).flatMap((envelope) => envelope.events).length
}

const inApps = (stack: WireFrame[]): Array<boolean | undefined> => stack.map((f) => f.inApp)
const urls = (stack: WireFrame[]): Array<string | null> => stack.map((f) => f.url)

beforeEach(() => {
  clearDedup()
})

afterEach(() => {
  clients.splice(0).forEach((client) => client.destroy())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('E-04 缺省判定', () => {
  it('缺省表：业务帧 true；node_modules、浏览器扩展、SDK 自身的包为 false；没有 URL 的帧 false', async () => {
    const event = await sent(
      jsError([
        frame('https://x.com/src/pay.js'),
        frame('https://x.com/node_modules/.vite/deps/vendor.js'),
        frame('chrome-extension://abc/inject.js'),
        frame('moz-extension://abc/script.js'),
        frame('https://cdn.x.com/@simple-monitor/web/dist/index.mjs'),
        frame(null),
        frame('/assets/app.js'),
      ])
    )
    expect(inApps(event.error.stackFrames)).toEqual([true, false, false, false, false, false, true])
    // 没有 URL 的帧：地址照旧是 null（判定不改写它）
    expect(event.error.stackFrames[5].url).toBeNull()
  })

  it('SDK 自身按包名认，不按目录名：仓库目录里带 simple-monitor 的业务帧仍是业务代码', async () => {
    const event = await sent(jsError([frame('/simple-monitor-sdk/examples/src/pay.js')]))
    expect(inApps(event.error.stackFrames)).toEqual([true])
  })

  it('每一帧都带布尔 inApp，没有 undefined，也没有多余的键', async () => {
    const event = await sent(jsError([frame('/src/a.js'), frame('/node_modules/b.js')]))
    expect(event.error.stackFrames).toEqual([
      { url: '/src/a.js', func: 'f', line: 1, column: 1, inApp: true },
      { url: '/node_modules/b.js', func: 'f', line: 1, column: 1, inApp: false },
    ])
  })

  it('错误链每一层的帧同样判定', async () => {
    const event = await sent(
      jsError([frame('/src/outer.js')], 'e04-cause', [
        {
          message: 'inner',
          name: 'Error',
          stack: [frame('/node_modules/lib/inner.js'), frame('/src/inner.js')],
        },
      ])
    )
    expect(inApps(event.error.causes[0].stackFrames)).toEqual([false, true])
  })

  it('帧 URL 出口照旧遮蔽凭证；帧数上限照旧 50', async () => {
    const event = await sent(
      jsError(
        Array.from({ length: 60 }, (_, i) =>
          frame(i === 0 ? '/src/a.js?token=abc123def' : `/src/mod${i}.js`)
        )
      )
    )
    expect(event.error.stackFrames).toHaveLength(50)
    expect(event.error.stackFrames[0].url).not.toContain('abc123def')
    expect(event.error.stackFrames.every((f: WireFrame) => f.inApp === true)).toBe(true)
  })
})

describe('E-04 自定义规则', () => {
  it('inAppInclude 覆盖缺省：node_modules 里的自家包算业务代码', async () => {
    const event = await sent(jsError([frame('/node_modules/@acme/ui/button.js')]), {
      inAppInclude: ['@acme/ui'],
    })
    expect(inApps(event.error.stackFrames)).toEqual([true])
  })

  it('inAppExclude 覆盖缺省：自家域名下的第三方脚本不算业务代码', async () => {
    const event = await sent(jsError([frame('/vendor/jquery.min.js'), frame('/src/app.js')]), {
      inAppExclude: ['/vendor/'],
    })
    expect(inApps(event.error.stackFrames)).toEqual([false, true])
  })

  it('exclude 优先于 include', async () => {
    const event = await sent(jsError([frame('/node_modules/@acme/ui/button.js')]), {
      inAppInclude: ['@acme/ui'],
      inAppExclude: ['/node_modules/'],
    })
    expect(inApps(event.error.stackFrames)).toEqual([false])
  })

  it('带 g 标志的正则逐帧都生效；拿进来时 lastIndex 不为 0 也照样，用完不改动它', async () => {
    // 业务自己用过的 /g/ 正则：lastIndex 停在上一次命中的末尾（不先归零的话，第一帧会从中间开始匹配）
    const pattern = /\/src\/.*\.js/g
    expect(pattern.test('/src/warm-up.js')).toBe(true)
    expect(pattern.lastIndex).toBeGreaterThan(0)
    const event = await sent(
      jsError([frame('/src/a.js'), frame('/src/b.js'), frame('/lib/c.js')]),
      { inAppExclude: [pattern] }
    )
    expect(inApps(event.error.stackFrames)).toEqual([false, false, true])
    expect(pattern.lastIndex).toBe('/src/warm-up.js'.length)
  })

  it('空字符串的模式不匹配任何地址：不会把 node_modules 里的帧都变成业务代码', async () => {
    const event = await sent(jsError([frame('/node_modules/lib/a.js')]), { inAppInclude: [''] })
    expect(inApps(event.error.stackFrames)).toEqual([false])
  })
})

describe('E-04 rewriteFrames', () => {
  it('命中规则时改写帧 URL：正则带捕获组，子串整体替换', async () => {
    const event = await sent(
      jsError([frame('https://cdn.x.com/assets/app.js'), frame('https://cdn.x.com/lib/l.js')]),
      {
        rewriteFrames: [
          { match: /^https:\/\/cdn\.x\.com\/assets\/(.*)$/, replace: 'webpack://app/$1' },
          { match: 'https://cdn.x.com/', replace: '/' },
        ],
      }
    )
    expect(urls(event.error.stackFrames)).toEqual(['webpack://app/app.js', '/lib/l.js'])
  })

  it('第一条命中的生效，后面的规则不再试', async () => {
    const event = await sent(jsError([frame('/a/x.js')]), {
      rewriteFrames: [
        { match: '/a/', replace: '/A/' },
        { match: '/A/', replace: '/B/' },
      ],
    })
    expect(urls(event.error.stackFrames)).toEqual(['/A/x.js'])
  })

  it('都不命中时原样上报', async () => {
    const event = await sent(jsError([frame('/src/a.js')]), {
      rewriteFrames: [{ match: /^webpack:\/\//, replace: '' }],
    })
    expect(urls(event.error.stackFrames)).toEqual(['/src/a.js'])
  })

  it('先改写再判定：改写后进了 node_modules 的不算业务代码，改写后离开的算', async () => {
    const intoVendor = await sent(jsError([frame('/vendor/lib.js')]), {
      rewriteFrames: [{ match: '/vendor/', replace: '/node_modules/' }],
    })
    expect(inApps(intoVendor.error.stackFrames)).toEqual([false])
    const outOfVendor = await sent(jsError([frame('/node_modules/@acme/ui/b.js')]), {
      rewriteFrames: [{ match: '/node_modules/@acme/ui', replace: '/src/ui' }],
    })
    expect(inApps(outOfVendor.error.stackFrames)).toEqual([true])
  })

  it('同一条数据重复经过上报：改写不叠加（已判定的帧不再判定）', async () => {
    const fetchMock = stubFetch()
    const client = new MonitorClient()
    clients.push(client)
    client.init({
      dsn: 'http://x/report',
      apikey: 'k',
      rewriteFrames: [{ match: '/x/', replace: '/x/y/' }],
    } as InitOptions)
    const data = jsError([frame('/x/a.js')], 'e04-twice')
    await client.send(data as never)
    await client.send(data as never)
    expect(await client.flush(0)).toBe(true)
    const wire = sentEnvelopes(fetchMock).flatMap((envelope) => envelope.events)
    expect(wire.map((event) => event.error.stackFrames[0].url)).toEqual(['/x/y/a.js', '/x/y/a.js'])
  })
})

describe('E-04 绑定校验', () => {
  it('inAppInclude / inAppExclude 的元素不都是字符串或正则：整个数组忽略并告警', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const event = await sent(jsError([frame('/node_modules/@acme/ui/button.js')]), {
      inAppInclude: [42],
    })
    expect(inApps(event.error.stackFrames)).toEqual([false])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('inAppInclude'))
  })

  it('rewriteFrames 里形状不对的条目丢弃并告警，其余照常', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const event = await sent(jsError([frame('/ok/a.js'), frame('/bad/b.js')]), {
      rewriteFrames: [
        { match: '/ok/', replace: '/good/' },
        { match: '/bad/', replace: 42 },
        { match: '', replace: '/x/' },
        { replace: '/y/' },
        { match: '/bad/', replace: '/still-bad/' },
      ],
    })
    expect(urls(event.error.stackFrames)).toEqual(['/good/a.js', '/still-bad/b.js'])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('rewriteFrames'))
  })

  it('rewriteFrames 不是数组：忽略并告警', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const event = await sent(jsError([frame('/a.js')]), { rewriteFrames: '/a/' })
    expect(urls(event.error.stackFrames)).toEqual(['/a.js'])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('rewriteFrames'))
  })

  it('inAppInclude / inAppExclude 不是数组（比如直接传了字符串）：忽略并告警', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const include = await sent(jsError([frame('/node_modules/@acme/ui/button.js')]), {
      inAppInclude: '@acme/ui',
    })
    expect(inApps(include.error.stackFrames)).toEqual([false])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('inAppInclude'))

    warn.mockClear()
    const exclude = await sent(jsError([frame('/vendor/a.js'), frame('/src/b.js')]), {
      inAppExclude: '/vendor/',
    })
    expect(inApps(exclude.error.stackFrames)).toEqual([true, true])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('inAppExclude'))
  })

  it('同一套校验也管 ignoreErrors / allowUrls / denyUrls：不是数组时同样忽略并告警；没传不告警', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const options = new Options()
    options.bindOptions({
      ignoreErrors: 'ResizeObserver',
      allowUrls: null,
    } as unknown as InitOptions)
    expect(options.ignoreErrors).toEqual([])
    expect(options.allowUrls).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ignoreErrors'))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('allowUrls'))

    warn.mockClear()
    new Options().bindOptions({})
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('E-04 定位帧：去重键按第一个业务帧', () => {
  const libFrame = frame('/node_modules/axios/lib/core/Axios.js', 100, 20)

  it('库里抛出的错误按调用它的业务位置各占各的预算（同一个库位置、不同业务帧）', async () => {
    const pay = jsError([libFrame, frame('/src/pay.js', 10, 1)], 'e04-request-failed')
    const refund = jsError([libFrame, frame('/src/refund.js', 20, 2)], 'e04-request-failed')
    expect(await sendTimes(pay, 3)).toBe(2)
    // 修复前与上一条共用去重键（首帧位置相同），这里会是 0
    expect(await sendTimes(refund, 3)).toBe(2)
  })

  it('同一个业务位置仍是同一个键：第 3 次被去重', async () => {
    const pay = jsError([libFrame, frame('/src/pay.js', 10, 1)], 'e04-same-site')
    expect(await sendTimes(pay, 3)).toBe(2)
  })

  it('整条栈都不是业务代码：按首帧去重（与此前一致）', async () => {
    const allLib = jsError(
      [frame('/node_modules/a.js', 1, 1), frame('/node_modules/b.js', 2, 2)],
      'e04-all-lib'
    )
    const sameTop = jsError(
      [frame('/node_modules/a.js', 1, 1), frame('/node_modules/zzz.js', 9, 9)],
      'e04-all-lib'
    )
    expect(await sendTimes(allLib, 3)).toBe(2)
    expect(await sendTimes(sameTop, 3)).toBe(0)
  })

  it('定位帧的取法（与服务端指纹同一口径）：第一个业务帧 → 第一个没带标记的帧 → 首帧', () => {
    const app = { url: 'app', inApp: true }
    const lib = { url: 'lib', inApp: false }
    const legacy = { url: 'legacy' }
    const location = (stack: unknown): unknown => locateFrame(stack)?.url
    // 业务帧排在非业务帧后面：取业务帧
    expect(location([lib, app])).toBe('app')
    // 整条栈都不是业务代码：取首帧，分组有稳定的落点
    expect(location([lib, lib])).toBe('lib')
    // 帧都没带标记（旧版 SDK 的信封）：首帧
    expect(location([legacy, legacy])).toBe('legacy')
    // 混合时业务帧优先于没带标记的帧
    expect(location([lib, legacy, app])).toBe('app')
    expect(location([lib, legacy])).toBe('legacy')
    expect(location([])).toBeUndefined()
    expect(location(undefined)).toBeUndefined()
  })

  it('整条栈都不是业务代码时，不同的首帧仍是不同的键（不是退回 message 级）', async () => {
    const a = jsError(
      [frame('/node_modules/a.js', 1, 1), frame('/node_modules/z.js', 9, 9)],
      'e04-all-lib-distinct'
    )
    const b = jsError(
      [frame('/node_modules/b.js', 2, 2), frame('/node_modules/z.js', 9, 9)],
      'e04-all-lib-distinct'
    )
    expect(await sendTimes(a, 3)).toBe(2)
    expect(await sendTimes(b, 3)).toBe(2)
  })

  it('定位帧的路径归一照旧：数字路径段相同算同一个位置', async () => {
    const one = jsError([libFrame, frame('/users/1/pay.js', 10, 1)], 'e04-digits')
    const two = jsError([libFrame, frame('/users/2/pay.js', 10, 1)], 'e04-digits')
    expect(await sendTimes(one, 3)).toBe(2)
    expect(await sendTimes(two, 3)).toBe(0)
  })

  it('没经过判定的数据（钩子换掉的）：帧上不带 inApp', async () => {
    const event = await sent(jsError([frame('/node_modules/lib.js')]), {
      // 钩子把数据整个换成一条新的错误：它没经过判定
      beforeDataReport: (transportData: { data: unknown }) =>
        ({
          ...transportData,
          data: jsError([frame('/node_modules/lib.js')], 'e04-hooked'),
        }) as never,
    })
    expect(event.error.message).toBe('e04-hooked')
    expect('inApp' in event.error.stackFrames[0]).toBe(false)
  })
})
