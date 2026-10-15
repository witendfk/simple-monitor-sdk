/**
 * 场景引擎（Phase A）：每个场景 = 「问题→画面」成对设计的一次执行。
 * 场景只负责制造真实输入（真实请求/真实异常/真实 SDK 路径），
 * 输出画面在 NightOwl 看板上——面板里的决策日志负责让「没发生」也可证明。
 */
import { buildEnvelope, type MonitorClient } from '@simple-monitor/web'

export interface ScenarioCtx {
  /** 面板决策日志（同时承接 SDK debug sink 输出） */
  log: (line: string) => void
  getClient: () => MonitorClient
  wait: (ms: number) => Promise<void>
}

export interface Scenario {
  id: string
  title: string
  /** 一句话：演示什么、看板哪里看 */
  desc: string
  /** 幕次（看板画面归属） */
  act: '事故' | '定位' | '归因' | '可靠性' | '性能' | '治理'
  run: (ctx: ScenarioCtx) => Promise<string>
}

const $fault = (on: boolean): Promise<void> =>
  fetch('/__fault', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ on }),
  }).then(() => undefined)

async function seedOrder(item: string): Promise<string> {
  const res = await fetch('/api/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ item, amount: 199 }),
  })
  const order = (await res.json()) as { id: string }
  return order.id
}

/** 触发一次支付（不刷列表，风暴场景要快） */
function payRaw(id: string): Promise<number> {
  return fetch(`/api/orders/${id}/pay`, { method: 'POST' }).then((r) => r.status)
}

export const SCENARIOS: Scenario[] = [
  {
    id: 'payment-storm',
    act: '事故',
    title: '支付网关宕机（30 秒风暴）',
    desc: '连续注入支付 500——看板「错误趋势」飙升、健康度跳水、告警规则触发 webhook（告警接收页收卡片）',
    run: async ({ log, wait }) => {
      await $fault(true)
      log('故障注入开启：支付网关 500')
      const id = await seedOrder('风暴场景测试单')
      log(`已创建订单 ${id}，开始连续支付…`)
      for (let i = 1; i <= 6; i++) {
        const status = await payRaw(id)
        log(`POST /api/orders/${id}/pay → ${status}`)
        await wait(700)
      }
      await $fault(false)
      log('故障注入关闭。看 5-10 秒后：错误趋势↑、健康度↓、告警接收页出卡片')
      return '风暴完成（6 次 500）'
    },
  },
  {
    id: 'dirty-render',
    act: '定位',
    title: '脏数据渲染崩溃',
    desc: '列表混入字符串金额 → toFixed TypeError 自动采集——看板异常分析：堆栈 + 面包屑人话叙事',
    run: async ({ log }) => {
      const { refreshOrders } = await import('../store')
      await $fault(true)
      log('故障注入开启，重新拉取列表——Vue 渲染 money(toFixed) 将抛错')
      await refreshOrders()
      await new Promise((r) => setTimeout(r, 800))
      await $fault(false)
      log('完成。看板异常分析应出现 VUE_ERROR「toFixed is not a function」（带组件名归因）')
      return '脏数据已注入并触发 Vue 渲染错误'
    },
  },
  {
    id: 'resource-404',
    act: '事故',
    title: '静态资源 404',
    desc: '横幅图拉取失败——看板异常分析出现 RESOURCE_ERROR（resource_kind=image）',
    run: async ({ log }) => {
      await $fault(true)
      const img = new Image()
      img.src = `/img/product-banner.svg?t=${Date.now()}`
      log(`GET /img/product-banner.svg → 404（img 元素触发）`)
      await new Promise((r) => setTimeout(r, 800))
      await $fault(false)
      log('完成。看板异常分析出现资源错误分组')
      return '资源 404 已触发'
    },
  },
  {
    id: 'white-screen',
    act: '事故',
    title: '白屏检测',
    desc: '新开一个真实空白页（load+2s 视口 4×4 采样全空）——看板出现 WHITE_SCREEN 分组，随后自动关闭',
    run: async ({ log, wait }) => {
      const win = window.open('/blank.html', '_blank', 'width=720,height=480')
      log('已打开 /blank.html（真实空白页，load+2s 采样）')
      await wait(6000)
      win?.close()
      log('空白页已关闭。看板异常分析出现 WHITE_SCREEN 分组')
      return '白屏页已采样并关闭'
    },
  },
  {
    id: 'slow-jank',
    act: '性能',
    title: '慢接口 + 主线程卡顿',
    desc: '3s 慢报表接口 + 300ms 主线程忙循环（LongTask）——看板性能页与 API 域出数据',
    run: async ({ log }) => {
      log('GET /api/reports/summary?delay=3000 …')
      const t0 = performance.now()
      await fetch('/api/reports/summary?delay=3000').then((r) => r.json())
      log(`慢接口返回，耗时 ${Math.round(performance.now() - t0)}ms`)
      log('制造 300ms 主线程阻塞（LongTask 采集）…')
      const start = performance.now()
      while (performance.now() - start < 300) {
        /* 故意忙等 */
      }
      log('完成。看板性能域出 long-task / api 明细')
      return '慢接口 + 卡顿完成'
    },
  },
  {
    id: 'offline-replay',
    act: '可靠性',
    title: '断网 30 秒（零丢失重放）',
    desc: 'dsn 切黑洞→期间操作全部失败入 IndexedDB→自动恢复+刷新→replay 补报，看板一条不丢——监控 SDK 的命门能力',
    run: async ({ log, getClient, wait }) => {
      const client = getClient()
      const transport = client.transport as unknown as { errorDsn: string; trackDsn: string }
      const realDsn = transport.errorDsn
      transport.errorDsn = '/blackhole'
      transport.trackDsn = '/blackhole'
      log('🔴 断网中：上报 dsn 已切黑洞，期间的操作会进入 IndexedDB 缓存')
      log('接下来 10 秒内的下单/支付都会失败入缓存——你可以继续操作页面')
      const id = await seedOrder('断网期间的操作')
      await payRaw(id)
      log(`断网期间操作：下单 ${id} + 支付（信封入 IndexedDB）`)
      await wait(8000)
      transport.errorDsn = realDsn
      transport.trackDsn = realDsn
      log('🟢 网络恢复：dsn 还原，1 秒后刷新页面触发 bindLifecycle replay')
      await wait(1000)
      location.reload()
      return '重放已触发（刷新后看板补齐）'
    },
  },
  {
    id: 'traffic-pulse',
    act: '事故',
    title: '30 秒流量脉冲（16 个模拟访客）',
    desc: '真实协议构建器（buildEnvelope）产生多 trackerId 信封——看板 UV/趋势/Top 错误立刻热闹；服务端与真实流量不可区分',
    run: async ({ log }) => {
      const errors = [
        { type: 'PROMISE_ERROR', message: 'Cannot read properties of undefined (reading cart)' },
        { type: 'JAVASCRIPT_ERROR', message: 'Uncaught TypeError: item.slice is not a function' },
        { type: 'HTTP_ERROR', message: 'internal_error /api/recommend' },
      ]
      let sent = 0
      for (let i = 0; i < 16; i++) {
        const trackerId = `pulse-${Date.now().toString(36)}-${i}`
        const events = [
          {
            kind: 'behavior' as const,
            behavior: {
              behaviorType: 'page_view' as const,
              url: ['/index.html', '/customers.html', '/reports.html'][i % 3],
              referrerHost: i % 2 ? 'www.google.com' : 'mp.weixin.qq.com',
              utmSource: i % 2 ? 'google' : 'wechat',
              utmMedium: 'cpc',
              utmCampaign: 'pulse-demo',
            },
          },
        ]
        if (i % 3 === 0) {
          const e = errors[i % errors.length]
          events.push({
            kind: 'error' as const,
            error: {
              type: e.type,
              message: e.message,
              level: 'low',
              time: Date.now(),
              page: 'http://localhost:5180/pulse',
            },
            breadcrumbs: [],
          } as never)
        }
        const envelope = buildEnvelope(
          {
            apiKey: 'demo-key',
            release: 'v0.1.0-demo',
            sdkName: 'simple-monitor',
            sdkVersion: '0.1.0',
            sessionId: `pulse-sid-${i}`,
            trackerId,
            page: 'http://localhost:5180/pulse',
            user: { id: `pulse-u-${i}` },
          },
          events
        )
        await fetch('/report/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(envelope),
        })
        sent += events.length
        await new Promise((r) => setTimeout(r, 250))
      }
      log(`脉冲完成：16 个 trackerId / ${sent} 个事件，全部经协议构建器发出`)
      return `已发送 ${sent} 个事件（16 访客）`
    },
  },
  {
    id: 'user-attrib',
    act: '归因',
    title: '登录归因（setUser）',
    desc: '设置业务身份后触发一次捕获异常——看板详情页出现「· 用户 u-1001」，影响用户可归因',
    run: async ({ log, getClient }) => {
      const client = getClient()
      client.setUser({ id: 'u-1001', username: 'demo-buyer', email: 'buyer@acme.dev' })
      log('setUser(u-1001) —— 后续全部信封携带身份')
      try {
        ;(JSON.parse('{ "rate": "x" }') as { rate: number }).rate.toFixed(2)
      } catch (err) {
        // level 直接传字符串字面量——业务面零运行时枚举依赖
        client.captureException(err, { tag: 'checkout-config', level: 'high' })
        log("captureException 已发送（TypeError / checkout-config / level:'high'）")
      }
      await new Promise((r) => setTimeout(r, 500))
      log('完成。看板该错误详情页应显示「· 用户 u-1001」')
      return '身份归因已触发'
    },
  },
  {
    id: 'consent-gate',
    act: '治理',
    title: 'Consent 拦截（行为域停采）',
    desc: '未授予 consent：埋点/行为/性能全部被 SDK 拦截（下方决策日志可见），错误域不受限——隐私合规有画面',
    run: async ({ log, getClient }) => {
      const client = getClient()
      client.options.requireConsent = true
      client.setConsent(false)
      log('consent = denied：接下来 3 次 track 与 1 次成功 API 明细应被拦截')
      client.track('add_to_cart', { sku: 'A-1' })
      client.track('checkout_click', {})
      client.track('page_share', {})
      await fetch('/api/orders').then((r) => r.json())
      await new Promise((r) => setTimeout(r, 400))
      log('↑ 上面应看到 4 条 [consent] 拦截日志；错误域不受限')
      client.setConsent(true)
      client.options.requireConsent = false
      client.track('consent_restored', {})
      log('consent = granted：恢复采集（consent_restored 已入队）')
      return 'consent 拦截/恢复完成（看决策日志）'
    },
  },
  {
    id: 'filter-noise',
    act: '治理',
    title: 'ignoreErrors 噪声过滤',
    desc: '运行时配置过滤「ResizeObserver」噪声错误——决策日志显示命中丢弃，看板不再出现该组',
    run: async ({ log, getClient }) => {
      const client = getClient()
      client.options.ignoreErrors = [...client.options.ignoreErrors, 'ResizeObserver loop']
      log('ignoreErrors += /ResizeObserver loop/ ')
      // 真实抛出（自动采集路径），会被过滤
      setTimeout(() => {
        throw new Error('ResizeObserver loop limit exceeded')
      }, 50)
      await new Promise((r) => setTimeout(r, 600))
      setTimeout(() => {
        throw new Error('真实业务错误：报表渲染失败')
      }, 50)
      await new Promise((r) => setTimeout(r, 600))
      log('↑ 应看到 1 条 [filter] 命中丢弃 + 1 条真实错误放行')
      return '过滤演示完成（噪声没进看板=能力可见）'
    },
  },
]
