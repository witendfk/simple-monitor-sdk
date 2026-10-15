import { createApp } from 'vue'
import { init } from '@simple-monitor/web'
import { MonitorVue } from '@simple-monitor/web/vue' // 框架适配子路径：主入口零 vue 依赖
import './app.css'
import App from './App.vue'
import { router } from './router'

// ① 接入监控：一行 init，全部配置在这里（真实项目放应用入口，先于应用挂载）
//    - 异常/性能/API 监控：自动采集
//    - 行为埋点：默认关闭——dwell 在此显式开启；PV 不开自动，
//      由 router.afterEach 显式调 trackPageView()（见 router.ts，时机接入方掌握）
init({
  dsn: '/report/batch', // 同源相对路径：经 vite 代理 / DEMO_TARGET 指向任意服务端
  apikey: 'demo-key', // 项目公钥（上报身份；管理密钥走 x-api-key，不进前端）
  release: 'v0.1.0-demo', // 发版标识：错误关联发版 / SourceMap 符号化匹配
  enableTraceId: true, // W3C traceparent 注入（前后端链路串联）
  debug: true, // 决策日志可见（演示剧场面板承接；生产去掉）
  behavior: { dwell: true }, // 停留时长显式开启自动结算
})

// ② 框架错误采集：app.use(MonitorVue)——组件错误自动上报 VUE_ERROR（含组件名）
// ③ 路由：history 模式，PV 由 router.afterEach 显式上报（见 router.ts）
createApp(App).use(router).use(MonitorVue).mount('#app')
