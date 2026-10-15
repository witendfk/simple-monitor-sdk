/**
 * SDK 接入唯一入口 —— 真实项目里就是应用启动文件中的一段。
 *
 * 依赖形态：package.json 声明 @simple-monitor/web（workspace 链接包产物），
 * 解析走 node_modules，与真实用户 install 后的形态一致。
 * 采集关系：
 *  - JS 异常 / Promise 拒绝 / 资源 / HTTP / 路由 / PV / 行为：自动采集
 *  - Vue 组件错误：app.use(MonitorVue)（main.ts，errorHandler 自动上报 VUE_ERROR）
 *  - 手动 API（captureException/setUser/log）：导演台场景演示
 *  - debug:true：SDK 决策日志（consent 拦截/过滤命中）输出到 console 与导演台面板
 */
import { init } from '@simple-monitor/web'

init({
  dsn: '/report/batch', // 同源相对路径：经 vite 代理 / DEMO_TARGET 指向任意服务端
  apikey: 'demo-key',
  release: 'v0.1.0-demo',
  enableTraceId: true, // W3C traceparent 注入（链路串联演示）
  debug: true, // 演示剧场：SDK 决策过程可视化
  // 行为埋点默认全关（采集决定权在接入方）：dwell 在此显式开启自动结算；
  // PV 不开自动——router.afterEach 里显式调 trackPageView()，上报时机接入方掌握（见 router.ts）
  behavior: { dwell: true },
})
