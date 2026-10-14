import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'
import type { Plugin, Connect } from 'vite'
import type { ServerResponse } from 'node:http'

// 演示应用（Vue 3 SPA 订单管理台 + 演示剧场）。
// 依赖形态与真实用户一致：package.json 声明 @simple-monitor/*（workspace 链接到包产物），
// 不用源码 alias——接入验证走真实的 node_modules 解析与双格式产物。

/** 业务内存态（重启重置；演示级） */
interface Order {
  id: string
  no: string
  item: string
  amount: number | string
  status: 'pending' | 'paid' | 'cancelled'
  createdAt: string
}
const orders: Order[] = [
  {
    id: 'o1',
    no: 'SO-20260930-001',
    item: '企业版许可证 ×2',
    amount: 3980,
    status: 'paid',
    createdAt: '2026-09-30T09:12:00Z',
  },
  {
    id: 'o2',
    no: 'SO-20260930-002',
    item: '技术支持包（季度）',
    amount: 1500,
    status: 'pending',
    createdAt: '2026-09-30T10:05:00Z',
  },
  {
    id: 'o3',
    no: 'SO-20260929-018',
    item: '定制开发 40 人时',
    amount: 12800,
    status: 'cancelled',
    createdAt: '2026-09-29T16:40:00Z',
  },
]
let seq = 3
let faultOn = false
/** 告警接收器收件箱（演示级内存态） */
const webhookInbox: Array<{ at: number; payload: string }> = []

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}
function readBody(req: Connect.IncomingMessage): Promise<string> {
  return new Promise((r) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => r(body))
  })
}

/** 业务 mock API（vite 中间件内聚，demo:full 单进程即可演示完整链路） */
function mockApi(): Plugin {
  return {
    name: 'demo-mock-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = (req.url ?? '').split('?')[0]

        if (req.method === 'POST' && url === '/__fault') {
          faultOn = JSON.parse((await readBody(req)) || '{}').on === true
          console.log(
            `[demo] 故障注入 ${faultOn ? '开启' : '关闭'}（支付 500 + 脏数据 + 商品图 404）`
          )
          return json(res, 200, { on: faultOn })
        }
        if (req.method === 'GET' && url === '/api/orders') {
          const q = new URL('http://x' + (req.url ?? '')).searchParams
          const list: unknown[] =
            faultOn && q.get('dirty') !== '0'
              ? [
                  {
                    id: 'bad',
                    no: 'SO-DIRTY-000',
                    item: '脏数据样例',
                    amount: 'not-a-number',
                    status: 'pending',
                    createdAt: new Date().toISOString(),
                  },
                  ...orders,
                ]
              : orders
          return json(res, 200, list)
        }
        if (req.method === 'POST' && url === '/api/orders') {
          const body = JSON.parse((await readBody(req)) || '{}')
          const amount = Number(body.amount)
          if (!body.item || !Number.isFinite(amount) || amount <= 0) {
            return json(res, 422, { error: '商品名与正数金额必填' })
          }
          seq += 1
          const order: Order = {
            id: `o${seq}`,
            no: `SO-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${String(seq).padStart(3, '0')}`,
            item: String(body.item),
            amount,
            status: 'pending',
            createdAt: new Date().toISOString(),
          }
          orders.unshift(order)
          return json(res, 201, order)
        }
        const pay = url.match(/^\/api\/orders\/([\w-]+)\/pay$/)
        if (pay && req.method === 'POST') {
          const order = orders.find((o) => o.id === pay[1])
          if (!order) return json(res, 404, { error: '订单不存在' })
          if (faultOn)
            return json(res, 500, { error: 'payment gateway unavailable (injected fault)' })
          order.status = 'paid'
          return json(res, 200, order)
        }
        const cancel = url.match(/^\/api\/orders\/([\w-]+)\/cancel$/)
        if (cancel && req.method === 'POST') {
          const order = orders.find((o) => o.id === cancel[1])
          if (!order) return json(res, 404, { error: '订单不存在' })
          order.status = 'cancelled'
          return json(res, 200, order)
        }
        if (req.method === 'GET' && url === '/api/customers') {
          return json(res, 200, [
            { id: 'c1', name: '华东制造集团', plan: 'enterprise', mrr: 12800, status: 'active' },
            { id: 'c2', name: '南光零售连锁', plan: 'pro', mrr: 3980, status: 'active' },
            { id: 'c3', name: '启明教育科技', plan: 'pro', mrr: 2980, status: 'trial' },
            { id: 'c4', name: '北望物流', plan: 'starter', mrr: 980, status: 'active' },
            { id: 'c5', name: '云杉设计工作室', plan: 'starter', mrr: 680, status: 'churned' },
          ])
        }
        if (req.method === 'GET' && url === '/api/reports/summary') {
          const q = new URL('http://x' + (req.url ?? '')).searchParams
          const delay = Math.min(Number(q.get('delay')) || 120, 15000)
          await new Promise((r) => setTimeout(r, delay))
          return json(res, 200, {
            generatedAt: new Date().toISOString(),
            gmv: 168420,
            orders: 431,
            refundRate: 0.021,
            topItems: [
              { item: '企业版许可证', count: 42 },
              { item: '技术支持包', count: 31 },
              { item: '定制开发', count: 8 },
            ],
          })
        }
        // 告警接收器：收 alert engine webhook → 内存队列 → 告警接收页轮询展示
        if (req.method === 'POST' && url === '/webhook-receiver') {
          const body = await readBody(req)
          webhookInbox.push({ at: Date.now(), payload: body.slice(0, 2000) })
          if (webhookInbox.length > 50) webhookInbox.shift()
          return json(res, 200, { ok: true })
        }
        if (req.method === 'GET' && url === '/webhook-receiver/messages') {
          return json(res, 200, webhookInbox)
        }
        if (url === '/img/product-banner.svg') {
          if (faultOn) {
            res.writeHead(404).end('not found')
            return
          }
          res.writeHead(200, { 'Content-Type': 'image/svg+xml' })
          res.end(
            '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="120"><rect width="100%" height="100%" rx="10" fill="#eef4fb"/><text x="50%" y="58%" text-anchor="middle" fill="#4a7dbd" font-family="sans-serif" font-size="22">Acme Order Console — 企业订单中心</text></svg>'
          )
          return
        }
        next()
      })
    },
  }
}

export default defineConfig({
  root: __dirname,
  plugins: [vue(), mockApi()],
  build: {
    rollupOptions: {
      input: {
        index: resolve(__dirname, 'index.html'),
        blank: resolve(__dirname, 'blank.html'),
      },
    },
  },
  server: {
    port: 5180,
    host: true,
    proxy: {
      // 完整链路演示：SDK dsn 用相对路径 /report/batch，代理到服务端
      // （DEMO_TARGET 可指向任意实例；断网重放场景在运行时把 dsn 切到 /blackhole）
      '/report': {
        target: process.env.DEMO_TARGET || 'http://localhost:3000',
        configure(proxy) {
          proxy.on('proxyRes', (proxyRes) => {
            if (proxyRes.statusCode !== 204) {
              let body = ''
              proxyRes.on('data', (c) => (body += c))
              proxyRes.on('end', () =>
                console.log(`[demo-proxy] ${proxyRes.statusCode} ${body.slice(0, 600)}`)
              )
            }
          })
        },
      },
    },
  },
})
