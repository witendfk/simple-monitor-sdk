// @vitest-environment jsdom
/**
 * 隐私脱敏测试（M1 收尾批次）：mask 纯函数 + 三入口接入行为
 * （DOM innerText / console args / HTTP 请求体）+ 出口兜底（maskDeep / stripUrlQuery）
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  mask,
  maskDeep,
  stripUrlQuery,
  stripPageViewUrl,
  isHashRoute,
  setPrivacyMaskEnabled,
  htmlElementAsString,
} from '@simple-monitor/utils'
import { BreadCrumbTypes } from '@simple-monitor/types'
import { MonitorClient, handleConsole } from '@simple-monitor/core'
import { setupReplace } from '../../packages/browser/src/setupReplace'
import { FakeXHR } from '../browser/helpers/fakeXhr'

describe('mask 纯函数', () => {
  beforeEach(() => setPrivacyMaskEnabled(true))

  it('手机号遮蔽', () => {
    expect(mask('用户 13812345678 登录')).toBe('用户 [phone] 登录')
  })
  it('身份证遮蔽（含 X 结尾）', () => {
    expect(mask('证件号110101199003077578')).toBe('证件号[id]')
    expect(mask('证件号11010119900307757X')).toBe('证件号[id]')
  })
  it('银行卡等 16-19 位长号遮蔽', () => {
    expect(mask('卡号6222020200112233445')).toBe('卡号[card]')
  })
  it('凭证遮蔽（Bearer / token= / password=）：遮值不遮键，精确相等', () => {
    expect(mask('Authorization: Bearer abc.def-123')).toBe('Authorization: [credential]')
    expect(mask('token=eyJhbGciOi.')).toBe('token=[credential]')
    expect(mask('password: p@ssw0rd!')).toBe('password: [credential]')
  })
  it('C-02 凭证值里的 @ ! , : = % 不截断值（曾残留 @secret）', () => {
    expect(mask('password=hello@secret')).toBe('password=[credential]')
    expect(mask('{"password":"p@ss,w0rd!"}')).toBe('{"password":"[credential]"}')
    expect(mask('password=p%40ssw0rd&uid=42')).toBe('password=[credential]&uid=42')
  })
  it('C-03 JSON 形态与常见凭证键：引号隔开键值、apikey / access_token / session / cookie', () => {
    expect(mask('{"userPassword":"hunter2"}')).toBe('{"userPassword":"[credential]"}')
    expect(mask('{"access_token": "a.b-c_d"}')).toBe('{"access_token": "[credential]"}')
    expect(mask('apikey=abc123&x=1')).toBe('apikey=[credential]&x=1')
    expect(mask('Authorization: Basic dXNlcjpwYXNz')).toBe('Authorization: [credential]')
    expect(mask('a=1;session=deadbeef;b=2')).toBe('a=1;session=[credential];b=2')
    expect(mask('?x-api-key=k1&uid=7')).toBe('?x-api-key=[credential]&uid=7')
    expect(mask('client_secret=cs_1')).toBe('client_secret=[credential]')
    expect(mask('secret_key=sk_1')).toBe('secret_key=[credential]')
    expect(mask('{"session_id":"s-1"}')).toBe('{"session_id":"[credential]"}')
  })
  it('C-03 Cookie 头整行遮蔽（值以 ; 分隔多条）', () => {
    expect(mask('Cookie: sid=deadbeef; theme=dark')).toBe('Cookie: [credential]')
  })
  it('C-03 键名须以凭证词结尾：author / passengerCount / sessionStorage / tokenizer 不误伤', () => {
    expect(mask('author=Jane')).toBe('author=Jane')
    expect(mask('passengerCount=3')).toBe('passengerCount=3')
    expect(mask('sessionStorage=1')).toBe('sessionStorage=1')
    expect(mask('tokenizer=abc')).toBe('tokenizer=abc')
    expect(mask('type="password" name="pwd"')).toBe('type="password" name="pwd"')
    expect(mask('{"password":{"nested":1}}')).toBe('{"password":{"nested":1}}')
  })
  it('C-02 无键名的 Bearer / Basic / JWT 片段仍整体遮蔽', () => {
    expect(mask('Bearer abc.def-123')).toBe('[credential]')
    expect(mask('Basic dXNlcjpwYXNz')).toBe('[credential]')
    expect(mask('x eyJhbGciOiJIUzI1NiJ9.abc.def y')).toBe('x [credential] y')
  })
  it('幂等：已脱敏文本再遮一遍结果不变', () => {
    const once = mask('password=hello@secret&token=a.b&next=/cb')
    expect(mask(once)).toBe(once)
  })
  it('攻击变体回归：键值形态的凭证变体不留原值，且幂等', () => {
    const variants: Array<[string, string[]]> = [
      ['{"password":"p@ss\\"w0rd"}', ['p@ss', 'w0rd']],
      ["password = 'p@ss w0rd'", ['p@ss', 'w0rd']],
      ['PASSWORD: hunter2', ['hunter2']],
      ['{"a":{"b":[{"access_token":"t0ken"}]}}', ['t0ken']],
      ['https://x/cb?code=1&access_token=eyJ42.abc&state=2', ['eyJ42']],
      ['Authorization: Basic dXNlcjpwYXNz==', ['dXNlcjpwYXNz']],
      ['Authorization: Bearer abc+def/ghi==', ['abc+def']],
      ['x-api-key: k1k1k1', ['k1k1k1']],
      ['password=13812345678', ['13812345678']],
      ['token=a1 secret=b2', ['a1', 'b2']],
      ['token\t=\t"a b"', ['"a b"']],
      ['private_key=PEM123', ['PEM123']],
      ['Set-Cookie: sid=deadbeef; csrf=cafe', ['deadbeef', 'cafe']],
    ]
    for (const [input, secrets] of variants) {
      const out = mask(input)
      for (const s of secrets) expect(out, input).not.toContain(s)
      expect(mask(out), input).toBe(out)
    }
  })
  it('普通文本不受影响', () => {
    expect(mask('正常的日志内容 v1.2.3')).toBe('正常的日志内容 v1.2.3')
    // 版本号/时间戳等短数字不误伤
    expect(mask('2026-09-28 12:30:00')).toBe('2026-09-28 12:30:00')
  })
  it('开关关闭时原样返回（业务显式担责）', () => {
    setPrivacyMaskEnabled(false)
    expect(mask('13812345678')).toBe('13812345678')
    setPrivacyMaskEnabled(true)
  })
})

describe('stripUrlQuery（成功请求 URL 的出口策略）', () => {
  it('绝对 URL 剥 query 与 hash，保留 origin+pathname', () => {
    expect(stripUrlQuery('https://a.com/p?token=abc&id=1#sec')).toBe('https://a.com/p')
  })
  it('相对路径剥 query（pathname+search 形态）', () => {
    expect(stripUrlQuery('/list?page=2&q=x#top')).toBe('/list')
  })
  it('无 query/hash 原样返回；非字符串原样返回', () => {
    expect(stripUrlQuery('/detail/42')).toBe('/detail/42')
    expect(stripUrlQuery('')).toBe('')
    expect(stripUrlQuery(undefined as unknown as string)).toBe(undefined)
  })
})

describe('isHashRoute（采集 / 出口 / 视图标识共用的路由判定，C-18）', () => {
  it('带前导斜杠的 hash 才是路由', () => {
    expect(isHashRoute('#/list')).toBe(true)
    expect(isHashRoute('#/')).toBe(true)
    expect(isHashRoute('#/list?x=1')).toBe(true)
  })
  it('页内锚点与空 hash 不是路由', () => {
    expect(isHashRoute('#section-2')).toBe(false)
    expect(isHashRoute('#top')).toBe(false)
    expect(isHashRoute('')).toBe(false)
  })
})

describe('stripPageViewUrl（PV url 的出口策略：保留 hash 路由，C-18）', () => {
  it('保留 hash 路由，剥掉路径 query 与 hash 路由自己的 query', () => {
    expect(stripPageViewUrl('/app#/list?x=1')).toBe('/app#/list')
    expect(stripPageViewUrl('/app?uid=7#/list')).toBe('/app#/list')
    expect(stripPageViewUrl('https://a.com/app?uid=7#/list#top')).toBe('https://a.com/app#/list')
  })
  it('不是路由的 hash（页内锚点）不保留，与 stripUrlQuery 结果一致', () => {
    expect(stripPageViewUrl('/doc#section-2')).toBe('/doc')
    expect(stripPageViewUrl('/doc#section-2')).toBe(stripUrlQuery('/doc#section-2'))
  })
  it('没有 hash 时与 stripUrlQuery 结果相同；空串 / 非字符串原样返回', () => {
    expect(stripPageViewUrl('/list?page=2')).toBe(stripUrlQuery('/list?page=2'))
    expect(stripPageViewUrl('')).toBe('')
    expect(stripPageViewUrl(undefined as unknown as string)).toBe(undefined)
  })
})

describe('maskDeep（信封出口兜底）', () => {
  beforeEach(() => setPrivacyMaskEnabled(true))

  it('嵌套字符串遮蔽：props 里的手机号/JWT 无原值', () => {
    const out = maskDeep({
      props: { phone: '13812345678', jwt: 'Bearer eyJhbGciOiJIUzI1NiJ9.abc.def' },
    })
    const s = JSON.stringify(out)
    expect(s).not.toContain('13812345678')
    expect(s).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(s).toContain('[phone]')
    expect(s).toContain('[credential]')
  })
  it('数值/布尔原样保留（13 位时间戳不被数字串规则误伤）', () => {
    const out = maskDeep({ time: 1727568000000, ok: true, score: 0.5 }) as Record<string, unknown>
    expect(out.time).toBe(1727568000000)
    expect(out.ok).toBe(true)
    expect(out.score).toBe(0.5)
  })
  it('标识键保留：traceId / errorId / apiKey 不被数字串规则破坏', () => {
    const traceId = '1234567890abcdef1234567890abcdef'
    const out = maskDeep({
      traceId,
      apiKey: 'ak-01',
      child: { errorId: 'abc123456789012' },
    }) as Record<string, unknown>
    expect(out.traceId).toBe(traceId)
    expect(out.apiKey).toBe('ak-01')
    expect((out.child as Record<string, unknown>).errorId).toBe('abc123456789012')
  })
  it('敏感值键整值遮蔽：{ pwd } 这类无文本特征的裸值靠键名识别', () => {
    const out = maskDeep({ pwd: 'hunter2', Password: 'p@ss', note: 'keep me' }) as Record<
      string,
      unknown
    >
    expect(out.pwd).toBe('[credential]')
    expect(out.Password).toBe('[credential]')
    expect(out.note).toBe('keep me')
    // 凭证键下的数值同样整值遮蔽（C-01）
    const mixed = maskDeep({ token: 123 }) as Record<string, unknown>
    expect(mixed.token).toBe('[credential]')
  })
  it('C-01 数值形态的凭证与手机号同样遮蔽；时间戳/计数/评分不受影响', () => {
    const out = maskDeep({
      pwd: 123456,
      phone: 13812345678,
      time: 1727568000000,
      unixSeconds: 1727568000,
      orderId: 230928123456,
      score: 0.5,
      ok: true,
    }) as Record<string, unknown>
    expect(out.pwd).toBe('[credential]')
    expect(out.phone).toBe('[phone]')
    expect(out.time).toBe(1727568000000)
    expect(out.unixSeconds).toBe(1727568000)
    expect(out.orderId).toBe(230928123456)
    expect(out.score).toBe(0.5)
    expect(out.ok).toBe(true)
  })
  it('C-01 数值形态的证件号/卡号（>=16 位整数）按数字串分类遮蔽', () => {
    const out = maskDeep({ id: 110101199003077600, card: 6222020200112233e3 }) as Record<
      string,
      unknown
    >
    expect(out.id).toBe('[id]')
    expect(out.card).toBe('[card]')
  })
  it('C-01 歧义键（pass / *auth）只遮字符串：布尔与数值多是普通标记', () => {
    const out = maskDeep({ pass: false, auth: 1, isAuth: true, oauth: 'x.y' }) as Record<
      string,
      unknown
    >
    expect(out.pass).toBe(false)
    expect(out.auth).toBe(1)
    expect(out.isAuth).toBe(true)
    expect(out.oauth).toBe('[credential]')
  })
  it('C-03 敏感键按结尾匹配：apikey / api_key / access_token / session / cookie / userPassword', () => {
    const out = maskDeep({
      apikey: 'k1',
      api_key: 'k2',
      access_token: 't',
      refreshToken: 'r',
      session: 's',
      userSessionId: 'v',
      cookie: 'c',
      userPassword: 0,
      clientSecret: 'cs',
    }) as Record<string, unknown>
    for (const [k, v] of Object.entries(out)) expect(v, k).toBe('[credential]')
  })
  it('C-03 键名以凭证词结尾才算：标识键与相近键名不误伤', () => {
    const out = maskDeep({
      apiKeySet: true,
      apiKey: 'ak-01',
      sessionStart: 1760000000,
      tokenCount: 3,
      author: 'Jane',
      passenger: 'ID',
    }) as Record<string, unknown>
    expect(out.apiKeySet).toBe(true)
    expect(out.apiKey).toBe('ak-01')
    expect(out.sessionStart).toBe(1760000000)
    expect(out.tokenCount).toBe(3)
    expect(out.author).toBe('Jane')
    expect(out.passenger).toBe('ID')
  })
  it('凭证键下的数组整值遮蔽；对象按子键判定（信封上下文的 session / auth 是对象）', () => {
    const out = maskDeep({
      token: ['a', 'b'],
      session: { sessionId: 'sess-1', trackerId: 'track-1', note: '13812345678' },
      auth: { apiKey: 'ak-01', env: 'test', password: 'x' },
    }) as Record<string, unknown>
    expect(out.token).toBe('[credential]')
    expect(out.session).toEqual({ sessionId: 'sess-1', trackerId: 'track-1', note: '[phone]' })
    expect(out.auth).toEqual({ apiKey: 'ak-01', env: 'test', password: '[credential]' })
  })
  it('C-12 非普通对象不再塌成 {}：Date / Error / Map / Set / RegExp / URL 降级为可读形态', () => {
    const err = new Error('boom')
    const out = maskDeep({
      d: new Date(0),
      e: err,
      m: new Map([
        ['a', 1],
        ['phone', '13812345678'],
      ]),
      s: new Set([1, 'x']),
      r: /ab+c/gi,
      u: new URL('https://a.com/p?x=1'),
      x: new WeakMap(),
    }) as Record<string, unknown>
    expect(out.d).toBe('1970-01-01T00:00:00.000Z')
    expect(out.e).toMatchObject({ name: 'Error', message: 'boom', stack: err.stack })
    expect(out.m).toEqual({ a: 1, phone: '[phone]' })
    expect(out.s).toEqual([1, 'x'])
    expect(out.r).toBe('/ab+c/gi')
    expect(out.u).toBe('https://a.com/p?x=1')
    expect(out.x).toBe('[unserializable]')
  })
  it('C-12 奇异对象不抛错：非法 Date、toStringTag getter 抛错、转换后仍受容量上限约束', () => {
    const hostile = {
      get [Symbol.toStringTag]() {
        throw new Error('x')
      },
    }
    const big = new Map(Array.from({ length: 100 }, (_, i) => [`k${i}`, i]))
    let out: Record<string, unknown> | undefined
    expect(() => {
      out = maskDeep({ h: hostile, d: new Date('nope'), big }, { maxKeys: 3 }) as Record<
        string,
        unknown
      >
    }).not.toThrow()
    expect(out!.h).toBe('[unserializable]')
    // 非法 Date 的 toISOString 抛 RangeError，同样兜成占位符
    expect(out!.d).toBe('[unserializable]')
    expect(Object.keys(out!.big as object)).toEqual(['k0', 'k1', 'k2'])
  })
  it('幂等：已脱敏结构再走一遍结果不变（出口与入口双层调用安全）', () => {
    const once = maskDeep({ a: '13812345678', note: 'token=abc' }) as Record<string, unknown>
    const twice = maskDeep(once) as Record<string, unknown>
    expect(twice).toEqual(once)
  })
  it('先 mask 后截断：超限字符串截断到 maxString 且不漏原值', () => {
    const long = 'token=' + 'a'.repeat(5000)
    const out = maskDeep({ v: long }, { maxString: 100 }) as Record<string, string>
    expect(out.v.length).toBeLessThanOrEqual(120)
    expect(out.v).toContain('[credential]')
    expect(out.v).not.toContain('a'.repeat(5000))
  })
  it('不改变入参对象（缓冲中的载荷可复用重建信封）', () => {
    const input = { props: { phone: '13812345678' } }
    maskDeep(input)
    expect((input.props as Record<string, unknown>).phone).toBe('13812345678')
  })
  it('深度与容量上限（防超深/超宽结构拖垮出口）', () => {
    const deep = { a: { b: { c: { d: { e: '13812345678' } } } } }
    expect(JSON.stringify(maskDeep(deep, { maxDepth: 3 }))).toContain('[truncated]')
    expect(maskDeep({ arr: [1, 2, 3, 4, 5] }, { maxArray: 2 })).toEqual({ arr: [1, 2] })
  })
})

describe('入口 1：DOM 序列化 innerText 脱敏 + 截断', () => {
  it('点击元素文本中的手机号被遮蔽，长文本被截断 50 字符', () => {
    const el = document.createElement('button')
    el.id = 'pay'
    el.innerText = '确认支付 13812345678，' + '长'.repeat(80)
    const s = htmlElementAsString(el)
    expect(s).not.toContain('13812345678')
    expect(s).toContain('[phone]')
    expect(s!.length).toBeLessThan(120)
  })
})

describe('入口 2：console args 脱敏 + 截断', () => {
  it('console 打印的凭证/用户数据进面包屑前被遮蔽', () => {
    const client = new MonitorClient()
    client.breadcrumb.clear()
    handleConsole(
      { level: 'log', args: ['登录成功', { token: 'eyJhbGciOiJIUzI1Nix', phone: '13812345678' }] },
      client.breadcrumb
    )
    const crumb = client.breadcrumb.getStack().find((b) => b.type === BreadCrumbTypes.CONSOLE)
    expect(crumb).toBeDefined()
    const serialized = JSON.stringify(crumb!.data)
    expect(serialized).not.toContain('eyJhbGciOiJIUzI1Nix')
    expect(serialized).not.toContain('13812345678')
    expect(serialized).toContain('[credential]')
    expect(serialized).toContain('[phone]')
  })
})

describe('入口 3：HTTP 请求体脱敏（FakeXHR 走真实包装链）', () => {
  it('XHR 请求体中的卡号/手机号进面包屑前被遮蔽', () => {
    ;(globalThis as any).XMLHttpRequest = FakeXHR
    const client = new MonitorClient()
    client.init({ dsn: 'http://localhost/report', apikey: 'k' } as any)
    setupReplace(client)
    client.breadcrumb.clear()

    const xhr = new FakeXHR()
    xhr.open('POST', 'http://api.example.com/pay')
    // 包装后的 send 会采集 args[0] 作为 reqData（脱敏+截断后存 monitor_xhr）
    xhr.send('card=6222020200112233445&phone=13812345678')
    xhr.fire(500)

    const crumb = client.breadcrumb.getStack().find((b) => b.type === BreadCrumbTypes.XHR)
    expect(crumb).toBeDefined()
    const serialized = JSON.stringify(crumb!.data)
    expect(serialized).not.toContain('6222020200112233445')
    expect(serialized).not.toContain('13812345678')
    expect(serialized).toContain('[card]')
    expect(serialized).toContain('[phone]')
  })
})
