// @vitest-environment jsdom
/**
 * 全埋点点击（D-05）：`behavior.click` 开关、click 行为事件的字段与隐私规则、选择器黑名单。
 * 采样与预算不在行为类型上分叉，走 BehaviorTracker.sendBehavior 的既有链路（这里只锁一条采样）。
 *
 * 页面级监听每个页面只装一次：本文件全部用例共用同一条 click 监听，事件时刻取 boundClient。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MonitorClient } from '@simple-monitor/core'
import { setupBehaviors, __resetBehaviorsForTest } from '../../packages/browser/src/behaviors'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

type ClickPayload = Record<string, unknown>

/** 行为通道缓冲里的全部 behavior 载荷（按入队顺序） */
function buffered(client: MonitorClient): ClickPayload[] {
  const groups = (
    client.behavior as unknown as {
      sender: { groups: Map<string, Array<{ data: { behavior: ClickPayload } }>> }
    }
  ).sender.groups
  return [...groups.values()].flat().map((p) => p.data.behavior)
}

function setup(
  behavior: Record<string, unknown>,
  extra: Record<string, unknown> = {}
): MonitorClient {
  const client = new MonitorClient()
  client.init({ ...baseOptions, ...extra, behavior } as never)
  setupBehaviors(client)
  return client
}

function click(el: Element): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
}

function byId(id: string): HTMLElement {
  const el = document.getElementById(id)
  if (!el) throw new Error(`#${id} 不在文档里`)
  return el
}

describe('全埋点点击（D-05）', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    __resetBehaviorsForTest()
  })
  afterEach(() => {
    document.body.innerHTML = ''
    __resetBehaviorsForTest()
  })

  it('默认关闭：不配 behavior.click 时点击不产出 click 行为事件', () => {
    const client = setup({})
    document.body.innerHTML = '<button id="buy">购买</button>'
    click(byId('buy'))
    expect(client.behavior.pendingCount).toBe(0)
    expect(client.options.behavior.click).toBe(false)
  })

  it('开启后点击按钮：缓冲 +1，behaviorType 是 click，带选择器、标签名与文本', () => {
    const client = setup({ click: true })
    document.body.innerHTML =
      '<div class="card"><button id="buy" class="btn primary">购买</button></div>'
    const before = client.behavior.pendingCount
    click(byId('buy'))
    expect(client.behavior.pendingCount).toBe(before + 1)
    expect(buffered(client).at(-1)).toEqual({
      behaviorType: 'click',
      selector: '#buy',
      tagName: 'button',
      text: '购买',
    })
  })

  it('没有 id / class 的元素：选择器是带兄弟序号的路径后缀（与 Vitals 归因同一条规则）', () => {
    const client = setup({ click: true })
    document.body.innerHTML = '<main><p>甲</p><p>乙</p></main>'
    click(document.querySelectorAll('main > p')[1])
    expect(buffered(client)[0]).toEqual({
      behaviorType: 'click',
      selector: 'main:nth-child(1) > p:nth-child(2)',
      tagName: 'p',
      text: '乙',
    })
  })

  it('文本过 mask：先遮蔽再截断，总长 50 字符（截断标记算在内，与点击面包屑同一规则）；连续空白折叠成一个空格', () => {
    const client = setup({ click: true })
    document.body.innerHTML =
      '<button id="a">联系 13800138000</button><button id="b"></button><button id="c">\n  对账\n   单\n</button>'
    byId('b').textContent = `  ${'标'.repeat(80)}\n  尾  `
    for (const id of ['a', 'b', 'c']) click(byId(id))
    expect(buffered(client).map((b) => b.text)).toEqual([
      '联系 [phone]',
      '标'.repeat(46) + ':已截断',
      '对账 单',
    ])
  })

  it('先脱敏再截断：手机号跨在截断边界上也不会漏出半截', () => {
    const client = setup({ click: true })
    document.body.innerHTML = '<button id="d"></button>'
    byId('d').textContent = `${'前'.repeat(43)}13800138000`
    click(byId('d'))
    // 43 + [phone](7) = 50：遮蔽之后正好放得下；先截断的话会留下 3 位半截号码
    expect(buffered(client)[0].text).toBe(`${'前'.repeat(43)}[phone]`)
  })

  it('没有文本的元素不带 text 字段', () => {
    const client = setup({ click: true })
    document.body.innerHTML = '<button id="icon" class="close" aria-label="关闭"></button>'
    click(byId('icon'))
    expect('text' in buffered(client)[0]).toBe(false)
  })

  it('表单控件与可编辑区域不读文本；submit / button / reset 类 input 只读标签属性', () => {
    const client = setup({ click: true })
    document.body.innerHTML = `
      <input id="name" value="张三">
      <input id="pwd" type="password" value="secret123">
      <input id="go" type="submit" value="查询">
      <textarea id="ta">用户输入的内容</textarea>
      <select id="sel"><option>选项</option></select>
      <div id="ce" contenteditable="true"><span>用户敲的字</span></div>`
    for (const id of ['name', 'pwd', 'go', 'ta', 'sel', 'ce']) click(byId(id))
    expect(buffered(client).map((b) => b.tagName)).toEqual([
      'input',
      'input',
      'input',
      'textarea',
      'select',
      'div',
    ])
    expect(buffered(client).map((b) => b.text)).toEqual([
      undefined,
      undefined,
      '查询',
      undefined,
      undefined,
      undefined,
    ])
  })

  it('链接目标：相对地址保留 hash 路由、剥掉 query；跨域保留 origin；非 http(s) 的绝对地址不取', () => {
    const client = setup({ click: true })
    document.body.innerHTML = `
      <a id="r" href="/order?token=abc#/list?x=1">订单</a>
      <a id="x" href="https://other.example.com/p?u=1">外站</a>
      <a id="tel" href="tel:13800138000">电话</a>
      <a id="mail" href="mailto:a@b.com">邮件</a>
      <a id="js" href="javascript:void(0)">伪链接</a>
      <a id="none">没有地址</a>
      <svg><use id="use" href="/assets/icons.svg#shape"></use></svg>`
    // jsdom 不实现导航：点链接会打「Not implemented: navigation」，取消默认行为
    const preventNavigation = (e: Event): void => e.preventDefault()
    document.addEventListener('click', preventNavigation)
    for (const id of ['r', 'x', 'tel', 'mail', 'js', 'none', 'use']) click(byId(id))
    document.removeEventListener('click', preventNavigation)
    expect(buffered(client).map((b) => b.href)).toEqual([
      '/order#/list',
      'https://other.example.com/p',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined, // href 只取 a / area：别的元素上的同名属性（哪怕是个像样的地址）不读
    ])
  })

  it('读不了的点击目标：不向宿主页面抛异常、不入队（全埋点不能影响点击本身）', () => {
    const client = setup({ click: true })
    document.body.innerHTML = '<button id="hostile">按钮</button>'
    Object.defineProperty(byId('hostile'), 'textContent', {
      get(): string {
        throw new Error('hostile accessor')
      },
    })
    // 监听器里的异常不会被 dispatchEvent 抛回调用方，而是上报到 window 的 error 事件
    const onWindowError = vi.fn()
    window.addEventListener('error', onWindowError)
    try {
      expect(() => click(byId('hostile'))).not.toThrow()
      expect(onWindowError).not.toHaveBeenCalled()
      expect(client.behavior.pendingCount).toBe(0)
    } finally {
      window.removeEventListener('error', onWindowError)
    }
  })

  it('黑名单：目标或其祖先命中 clickIgnoreSelectors 的点击不采并计入丢弃账本；非法选择器被忽略', () => {
    const client = setup({
      click: true,
      clickIgnoreSelectors: ['.private', 'input[type="password"]', '<<<'],
    })
    document.body.innerHTML = `
      <div class="private"><button id="p1">私密</button></div>
      <div class="public"><button id="ok">公开</button><input id="pw" type="password"></div>`
    click(byId('p1'))
    click(byId('pw'))
    click(byId('ok'))
    expect(buffered(client).map((b) => b.selector)).toEqual(['#ok'])
    expect(client.transport.envelopeBase().dropped).toEqual([
      { kind: 'behavior', reason: 'filter', count: 2 },
    ])
  })

  it('与 data-track 并存：同一次点击既产出声明式 track 事件，也产出全量 click 事件', () => {
    const client = setup({ click: true })
    document.body.innerHTML = '<button id="pay" data-track="pay_click">支付</button>'
    click(byId('pay'))
    expect(buffered(client).map((b) => b.behaviorType)).toEqual(['track', 'click'])
    expect(buffered(client)[1].selector).toBe('#pay')
  })

  it('采样走行为通道：trackSampleRate 为 0 的会话不采点击', () => {
    const client = setup({ click: true }, { trackSampleRate: 0 })
    document.body.innerHTML = '<button id="buy">购买</button>'
    click(byId('buy'))
    expect(client.behavior.pendingCount).toBe(0)
    expect(client.transport.envelopeBase().dropped).toEqual([
      { kind: 'behavior', reason: 'sample', count: 1 },
    ])
  })

  it('target 不是元素（事件派发在 document 上）：不抛错、不入队', () => {
    const client = setup({ click: true })
    expect(() => document.dispatchEvent(new MouseEvent('click'))).not.toThrow()
    expect(client.behavior.pendingCount).toBe(0)
  })

  it('选项绑定：click 只认 true；clickIgnoreSelectors 只保留非空字符串', () => {
    const client = new MonitorClient()
    client.init({
      ...baseOptions,
      behavior: { click: 'yes', clickIgnoreSelectors: ['.a', 42, { x: 1 }, ''] },
    } as never)
    expect(client.options.behavior.click).toBe(false)
    expect(client.options.behavior.clickIgnoreSelectors).toEqual(['.a'])
    // 配成了非数组：当作没配，不抛错
    const notArray = new MonitorClient()
    notArray.init({
      ...baseOptions,
      behavior: { click: true, clickIgnoreSelectors: '.a' },
    } as never)
    expect(notArray.options.behavior.click).toBe(true)
    expect(notArray.options.behavior.clickIgnoreSelectors).toEqual([])
    const on = new MonitorClient()
    on.init({ ...baseOptions, behavior: { click: true } } as never)
    expect(on.options.behavior.click).toBe(true)
    expect(on.options.behavior.clickIgnoreSelectors).toEqual([])
  })
})
