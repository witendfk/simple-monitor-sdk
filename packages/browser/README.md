# @simple-monitor/browser

浏览器端采集适配。包装/监听原生 API，经 core 事件总线 → transform → transportData 上报。

## 安装

```bash
npm i @simple-monitor/browser
```

> 本包不直接面向业务，由门面包 `@simple-monitor/web` 聚合转出。仅当需要绕过门面、自行编排采集时直接使用。

## 用法

```ts
import { init } from '@simple-monitor/browser'  // 或 from '@simple-monitor/web'

init({
  dsn: 'https://up.example.com/report',
  apikey: 'your-apikey',
})
```

内部：`client.init(options)`（校验 + 绑定配置）→ `setupReplace(client)`（订阅处理器 + 绑定页面采集器）。

## 采集的事件

| 类型 | 触发 | 上报 |
|---|---|---|
| JS 异常 | `window.onerror` | `JAVASCRIPT_ERROR` |
| 资源错误 | img/script/link `error`（捕获阶段） | `RESOURCE_ERROR` |
| Promise | `unhandledrejection` | `PROMISE_ERROR` |
| HTTP | xhr / fetch 包装 | `FETCH_ERROR`（4xx / 5xx / status 0；2xx 与业务主动取消只进面包屑，取消的记为 `cancelled`） |
| console | `console.{log,warn,error}` | 只进面包屑 |
| 点击 | `click`（capture） | 只进面包屑 |
| 路由 | hashchange / popstate / pushState / replaceState | 只进面包屑 + `onRouteChange` 钩子 |

特性：
- **防自循环**：SDK 自身的 `/report` 被 `isSdkTransportUrl` 拦截
- **只装一次**：原生包装与监听每页只装一次，重复 init 不叠层；事件在发生时交给当前绑定的 client
- **可停止、可重来**：`destroy()` 解绑后包装直通（宿主行为不变），同一页面可以重新 init
- **init 之前的错误可补报**：`precollect()` 只挂 `error` / `unhandledrejection` 入队；`init` 装配采集器时封存队列，按发生时刻回放到正式通道（静默开关、过滤、去重照样生效）。队列上限 100 条，超出的条数以一条面包屑随错误上报，并计入丢弃账本
- **错误带来源标记**：全局处理器捕获的带 `mechanism`——window `error` 是 `onerror`、`unhandledrejection` 是 `onunhandledrejection`（两者 `handled: false`），资源加载失败是 `resource`、请求失败是 `http`（不是异常，不带 `handled`）。`filterXhrUrlRegExp` 命中的失败请求不监控，但计入丢弃账本（`error × filter`）
- **钩子 try-catch**：单点失败不阻断主链路
- **采样不伤原响应**：响应体采样用的克隆体与原响应同寿命。Node 自带的 fetch（undici）会在克隆体被回收时取消原响应里那条分支，业务晚读的响应会因此失效（C-24）；以原响应为键持有克隆体后不再发生，原响应被丢弃时两边一起回收
- **silentXxx 开关**：`silentError` / `silentXhr` / `silentFetch` / `silentConsole` / `silentDom` / `silentHistory` / `silentUnhandledrejection`

## API

### `init(options: InitOptions = {}, client = getDefaultMonitorClient()): boolean`
浏览器采集入口（`client.init` + `setupReplace`）。返回 `false` 表示校验失败、未装载任何采集器（可修正配置后重试）。已绑定别的 client 时告警忽略（同一时刻一页一 client，要换实例先 `destroy()`）。

### `destroy(): void`
停止浏览器采集并解绑当前 client。原生包装不还原，此后直通（宿主行为不变，只是不采集）；之后可以在同一个页面重新 `init`——采集器不重装，换绑到新的 client。不销毁 client 本身：要连缓冲、在途重试一起停，调 `client.destroy()`；门面 `@simple-monitor/web` 的 `destroy()` 两样都做。

### `setupReplace(client)`
装载全部原生采集器（一般由 `init` 调用，不需手动）。

### `precollect()`
来自子路径 `@simple-monitor/browser/precollect`——零依赖的单独入口，要能在 SDK 主体之前加载。幂等；没有 `window` 时不做任何事；采集器已装配过之后再调也是 no-op。一般经门面 `@simple-monitor/web/loader` 使用。

### `log(data)` / `captureException` / `captureMessage` / `track` / `time` / `flush` / `setUser` / `setTag` / `setConsent`
手动上报（转出 core 实现，落在默认 client 上）；`flush(timeout?)` 把两个通道的缓冲立即发出并返回是否都被服务端确认。

### `trackPageView(options?)`
手动形态的 PV 上报（`options.attribution` 为 `true` 时带归因信息）。

## 依赖

`@simple-monitor/core` · `types` · `utils` · `shared`
