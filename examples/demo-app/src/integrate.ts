/**
 * SDK 接入唯一入口 —— 真实项目里就是应用启动文件（main.ts / _app.tsx）中的一段。
 *
 * 接入点只有这里；业务代码（app.ts）不出现任何 SDK API。
 * 被采集的内容与接入参数的关系：
 *   - JS 异常 / Promise 拒绝 / 资源加载错误：自动采集（无需配置）
 *   - HTTP 请求：xhr/fetch 自动包装（5xx 与失败上报，2xx 进面包屑）
 *   - 路由切换：history 包装 → viewId / 面包屑
 *   - 性能指标：WebVitals 实例（独立消费 @simple-monitor/web-performance）
 */
import { captureException, init, log, setUser } from '@simple-monitor/web'
import { Severity } from '@simple-monitor/types'
import { WebVitals } from '@simple-monitor/web-performance'

init({
  dsn: '/report/batch', // 同源相对路径：经 vite 代理 / DEMO_TARGET 指向任意服务端
  apikey: 'demo-key',
  release: 'v0.1.0-demo',
  enableTraceId: true, // W3C traceparent 注入（链路串联演示）
})

// 性能引擎（Web Vitals + 导航耗时 + 慢资源），数据走业务自己的 reportCallback，
// 演示环境仅打印；生产环境在此接入你的上报器。
new WebVitals({
  appId: 'acme-orders',
  immediately: false,
  reportCallback: (data) => {
    console.debug('[web-vitals]', data.data?.name ?? Object.keys(data.data ?? {}))
  },
})

// ---- 手动 API 演示（S1）：真实业务形态的三个动作 ----
// 1) 模拟登录/登出：setUser 携带业务身份，随后续所有信封 context.user 上报
// 2) 上报捕获异常：业务代码 try/catch 到的异常主动交监控（自动采集覆盖不到的补位）
// 3) log 打点：自定义日志事件（LOG_ERROR 通道）
let loggedIn = false
function setupManualDemo(): void {
  const bind = (id: string, fn: () => void): void => {
    document.getElementById(id)?.addEventListener('click', fn)
  }
  bind('btn-login', () => {
    loggedIn = !loggedIn
    setUser(loggedIn ? { id: 'u-1001', username: 'demo-buyer', email: 'buyer@acme.dev' } : null)
    const btn = document.getElementById('btn-login')
    if (btn) btn.textContent = loggedIn ? '模拟登出' : '模拟登录'
  })
  bind('btn-capture', () => {
    try {
      // 真实形态：业务代码自己 catch 住的异常（自动采集看不到，需手动上报）
      const config = JSON.parse('{ "rate": "not-a-number" }') as { rate: number }
      config.rate.toFixed(2)
    } catch (err) {
      captureException(err, { tag: 'checkout-config', level: Severity.High })
    }
  })
  bind('btn-log', () => {
    log({ message: '订单列表导出完成（手动打点）', tag: 'export', level: Severity.Info })
  })
}
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupManualDemo, { once: true })
  } else {
    setupManualDemo()
  }
}
