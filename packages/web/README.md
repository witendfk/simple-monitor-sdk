# @simple-monitor/web

门面聚合包。一个 `init()` 启用全部监控能力（错误 + 性能 + Vue/React 适配），业务方只需引入本包。

## 安装

```bash
npm i @simple-monitor/web
```

## 用法

```ts
import { init } from '@simple-monitor/web'

init({
  dsn: 'https://up.example.com/report',
  apikey: 'your-apikey',
  // 可选：
  // performance: false,      // 关闭性能采集（默认开）
  // resourceThreshold: 500,  // 慢资源阈值 ms（默认 300）
  // resourceTopN: 20,        // 慢资源 Top-N（默认 10）
})
```

自动启用：
- 错误 / HTTP / Promise / 资源 / console / 点击 / 路由（browser 8 采集器）
- 性能：FP / FCP / LCP / CLS / INP / FPS / CCP / RT（web-performance）
- 卸载可靠上报（sendBeacon 兜底）

## 异步加载：先接住 init 之前的错误（loader）

脚本异步加载 / 懒加载时，`init()` 之前的 JS 错误、未处理的 Promise rejection、资源加载失败没人接。在入口最前面调一次 `precollect()`：

```ts
import { precollect } from '@simple-monitor/web/loader'

precollect() // 只挂 error / unhandledrejection 两个监听，不上报

// …之后（可以是动态 import SDK 之后）
init({ dsn: 'https://up.example.com/report', apikey: 'your-apikey' })
// init 时把这段时间的错误按发生时刻补报上去
```

- `@simple-monitor/web/loader` 是单独入口，不拉 SDK 主体，可以比 `@simple-monitor/web` 早加载。
- 回放走与实时采集相同的处理：静默开关、`ignoreErrors` 等过滤、去重都照样生效；时间戳是错误真正发生的时刻。
- 队列上限 100 条，超出的只计数，回放后以一条面包屑随错误上报，并计入丢弃账本。
- init 之后的错误只走正式通道——loader 到此为止，`destroy()` 后也不恢复。`init` 校验失败时不取走队列，修正配置后重新 init 照常补报。没有 `window`（SSR / Node）时 `precollect()` 什么都不做。
- 必须写成显式调用：本包声明了 `sideEffects: false`，`import '@simple-monitor/web/loader'` 这种纯副作用导入会被打包器摇掉。

## 丢了多少、采了多少

SDK 不让数据无声无息地少下去。两样东西随每个信封上报，字段定义见 [SPEC §3.1](../../docs/SPEC.md)：

- **丢弃账本**（`context.dropped`）：事件产生了但没有发出去——去重超限、被过滤、采样未命中、consent 未授予、行为预算耗尽、缓冲溢出、离线缓存淘汰或过期、服务端拒收、序列化失败——按「事件类别 × 原因」计数，挂在下一个发出去的信封上。`disabled`、`silentXxx` 这类「本来就不采」的不算。
- **采样率**（`context.sampleRates`）：生效的 `sampleRate` / `apiSampleRate` / `trackSampleRate`，接收端据此把收到的量换算回发生的量。传 `NaN` / `Infinity` 是非法值：忽略这一项并报错，不会被当成 0。

## 换宿主环境与自定义请求头

两个 init 选项，规则与适配的形状见 [core README](../core/README.md)「运行时适配与请求选项」：

- `runtime`：SDK 对宿主环境的依赖——发请求、离场发送、离线存储、离场 / 恢复 / 联网信号——收在一个适配后面，不传就是浏览器实现。重试、退避、gzip、丢弃记账留在 SDK，换适配不换策略；适配的任何异常不会打进你的页面。
- `transportOptions`：`headers`（静态对象，或每次发送前求值的函数）与 `withCredentials`，两条通道与离线重放都带；`Content-Type` 归 SDK。beacon 带不了请求头，配了之后离场发送改走带请求头的 keepalive 请求。

```ts
init({
  dsn: 'https://up.example.com/report',
  apikey: 'your-apikey',
  // 每次发送前取当前令牌；重试时也会重新取
  transportOptions: { headers: () => ({ 'x-tenant': getCurrentTenant() }) },
})
```

## 堆栈帧的业务代码标记

上报的每个堆栈帧带 `inApp`（是不是业务代码）。SDK 的去重键与服务端的分组指纹按同一个定位帧算——**第一个业务帧**，所以库里抛出的错误（请求库、框架内部）按调用它的业务位置去重和归组，而不是按库里创建错误的位置。不配置时用缺省表：`node_modules/`、浏览器扩展、SDK 自身的包名不算业务代码，其余都算。

```ts
init({
  dsn: 'https://up.example.com/report',
  apikey: 'your-apikey',
  inAppInclude: ['@acme/ui'], // 自家的包放在 node_modules 里：算业务代码
  inAppExclude: ['/vendor/'], // 自家域名下的第三方脚本：不算
  // 让上报的帧地址与上传 SourceMap 时登记的地址对上（服务端按精确或后缀匹配）
  rewriteFrames: [{ match: /^https:\/\/cdn\.example\.com\/assets\/(.*)$/, replace: 'webpack://app/$1' }],
})
```

判定顺序、规则校验与定位帧的回落见 [core README「帧的业务代码标记与改写」](../core/README.md)。

## 框架适配（子路径）

主入口零框架依赖，按需从子路径引入：

```ts
import { MonitorVue } from '@simple-monitor/web/vue'
import { ErrorBoundary, errorBoundaryReport } from '@simple-monitor/web/react'

// Vue3 / Vue2
app.use(MonitorVue)

// React
<ErrorBoundary><App /></ErrorBoundary>
```

## API

### `init(options: InitOptions = {}): boolean`
门面入口，幂等（防重复初始化），返回是否启动成功；已初始化过则告警并返回 `true`，要重来先 `destroy()`。内部编排 browser init + web-performance（性能走 core transport，`eventType:performance` → trackDsn、不去重）。

性能数据带路由归因：每个指标在定稿 / 采集时刻打上当时的路由（纯数字段归一后的路径，与错误的 `viewId` 同一口径），SPA 路由切换时 LCP / CLS / INP / LongTask / LoAF 按视图定稿上报。一个性能事件只装一个视图的指标，事件的 `viewId` 是 wire 上的 `perf.viewId`（[SPEC §3.2](../../docs/SPEC.md)）。浏览器对 LCP 的限制见 [web-performance README](../web-performance/README.md)「SPA 路由归因」。

行为域默认全关：PV、停留时长、全埋点点击用 `behavior: { pageView, dwell, click, clickIgnoreSelectors }` 显式开启；曝光（`data-expose`）与声明式埋点（`data-track`）在元素上声明即可，不需要开关。开关与字段规则见 [browser README](../browser/README.md)「行为域采集」。

### `destroy(): void`
停止全部监控，之后可以重新 `init`（StrictMode 的双重调用、HMR、测试隔离、运行中换配置）：

- 浏览器采集解绑：原生包装保留、此后直通（宿主行为不变，只是不采集）；
- 性能引擎销毁：摘监听、取消定时器、断开 observer，不再上报；
- 门面初始化的那个 client 销毁：缓冲丢弃、在途重试停止，之后不再有任何发送行为——离开前想保住缓冲，先 `await flush()`。

没有初始化过（或 init 校验失败）时调用是 no-op。

```ts
import { init, destroy, flush } from '@simple-monitor/web'

await flush() // 可选：把缓冲里的事件发出去
destroy()
init({ dsn: 'https://up.example.com/report', apikey: 'your-apikey', release: 'v2' }) // 同一页面重新开始，用的是新实例
```

### `precollect()`
来自 `@simple-monitor/web/loader`：init 之前先把全局错误接住，见上面「异步加载」一节。

### `flush(timeout = 5000): Promise<boolean>`
立即发出错误/性能与行为/API 两个通道的全部缓冲，不等 5 秒定时 / 10 条阈值——路由跳转前、单测断言前用。`true`：缓冲里的事件都已被服务端确认（拿到 2xx，或被发送前钩子主动取消；缓冲为空也是 `true`）。`false`：网络错误 / 5xx 重试耗尽（事件已进离线缓存，下次页面加载或网络恢复时重放）、4xx 拒绝、信封组装失败，或超过 `timeout` 还没发完。超时只是不再等，在途请求与后台重试照常进行。

### `track(name, props?)` / `time(name)`
代码埋点 / 代码测速（转出 core 实现，落在默认 client 上）。`time(name)` 返回 `end` 函数，调用时上报一条带 `props.durationMs` 的 track 事件。

### `log(data)` / `captureException(err, hint?)` / `captureMessage(message, hint?)`
手动上报（转出 core 实现）。手动捕获不受 `ignoreErrors` / `allowUrls` / `denyUrls` 过滤，也不受默认噪声忽略表影响。手动上报的错误带 `mechanism: 'manual'`、`handled: true`；接住了但没真正处理时传 `hint.handled: false`。三个入口都可以带事件级上下文——`extra`（结构化数据）、`tags`（这条事件自己的标签）、`fingerprint`（自定义分组键），落在 `error.extra` / `error.tags` / `error.fingerprint`；入参是调用时刻的 JSON 快照，上限与规则见 [core README「事件级上下文」](../core/README.md)。

```ts
captureException(err, {
  extra: { orderId: order.id, step: 'confirm' },
  tags: { plan: 'pro', channel: 'app' },
  fingerprint: 'checkout-confirm-failed',
})
```

### `addBreadcrumb({ message, category?, level?, data? })`
手动面包屑（转出 core 实现）：进用户行为栈，随下一个错误事件的 `breadcrumbs` 上报。`category` 缺省 `manual`，`level` 缺省 `info`；`data` 是调用时刻的快照并过出口脱敏。

### `setContext(name, obj)` / `clearContext()`
命名的附加上下文（转出 core 实现）：随之后两类信封的 `context.extra[name]` 上报。`obj` 是调用时刻的 JSON 快照（键数 ≤32、序列化 ≤2048 字符），值经出口脱敏；最多 8 个命名上下文；`setContext(name, null)` 删掉一个，`clearContext()` 清空全部（不动 `user` 与 `tags`）。

### `setUser(user | null)` / `setTag(key, value)` / `setConsent(granted)` / `trackPageView(options?)`
用户身份、自由标签、consent 授予状态；`trackPageView` 是手动形态的 PV 上报。标签值经出口脱敏（长数字串会被遮蔽，长数字标识请带上字母前缀）；用户身份是业务主动声明的，不脱敏。

### `getDefaultMonitorClient()`
取默认 client（手动 API 都落在它上面），可进一步拿到 `client.transport` / `client.breadcrumb` 等成员。

> 引入本包没有副作用：不创建默认实例、不挂任何监听，`init()` 之后才开始采集。

### `toPerformanceReports(reportData: unknown): PerformanceReportData[]`
把 web-performance 的上报（单个 `IMetrics` 或批量 `IMetricsObj`）按视图拆成 core 的性能上报数据：数值型指标是 `{ value, score?, detail? }`，对象型的（NavigationTiming / RT / INP / ACT）保持扁平；指标自带的 `viewId` 落在事件级，几个视图就拆成几份，没有视图来源的合成一份不带 `viewId` 的。`init` 内部用它；自行编排 `WebVitals` 并接自定义传输、要保留路由归因时用它。

### `toPerformanceReport(reportData: unknown): PerformanceReportData | null`
同上的不区分视图的出口：一批指标并成一份、不带 `viewId`。保留给只需要指标值的接入方。

### `log(data)`
手动上报日志（转出 core 实现）。

### `MonitorVue` / `ErrorBoundary` / `errorBoundaryReport`
框架适配 API，来自子路径 `@simple-monitor/web/vue` / `@simple-monitor/web/react`（打包产物分别是 `@simple-monitor/vue` / `@simple-monitor/react`）。

## 依赖

聚合 `@simple-monitor/browser` · `core` · `web-performance` · `vue` · `react`。
