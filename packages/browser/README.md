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
| 点击 | `click`（capture） | 默认只进面包屑；`behavior.click` 开启后另产出独立的 `click` 行为事件 |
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

## 行为域采集

行为域默认全关（采集决定权在接入方，量由接入方负责），`init` 的 `behavior` 选项显式开启。所有行为事件走独立的行为通道：`trackSampleRate` 按会话采样（同一会话整段采或整段不采）、单会话 500 条预算、consent 与 `disabled` 门控，丢弃计入丢弃账本。

| 采集 | 开关 | 产出 |
|---|---|---|
| PV | `behavior.pageView`（或手动 `trackPageView()`） | `page_view`：首次加载 + 路由变更，同 URL 去重，首 PV 带来源归因 |
| 停留时长 | `behavior.dwell` | `page_dwell`：visibilitychange 累计可见段 |
| 曝光 | 不需要开关：元素上声明 `data-expose="名称"` | `expose`：进入视口且停留 ≥500ms；同 selector 1s 节流；每 view 去重 |
| 声明式埋点 | 不需要开关：`data-track`（+ 可选 `data-track-props`） | `track`（`from: 'declarative'`）：点击与 form submit |
| 全埋点点击 | `behavior.click` | `click`：每次点击一条，见下 |

### 全埋点点击（`behavior.click`，默认关）

开启后每次点击产出一条独立的 `click` 行为事件，和点击面包屑、`data-track`、`track()` 并存、互不替代——面包屑是错误上下文，声明式与代码埋点是语义层，这里是全量层（热力图、「点了什么」这类分析的数据底座），各算各的。

| 字段 | 内容 |
|---|---|
| `selector` | 目标元素的选择器，与 Vitals 归因同一条规则：id 优先，否则标签 + class（≤3 个），再否则带 `:nth-child` 的路径后缀（≤5 层）；不含文本与属性值。同一条规则在 web-performance 里另有一份拷贝（引擎的产物零运行时依赖，不能抽公共包），两份由测试锁一致 |
| `tagName` | 目标元素标签名（小写） |
| `text` | 可见文本：`textContent` 空白折叠 → 脱敏 → 截断到 50 字符（截断标记算在内）。**不读表单控件与可编辑区域**（`input` / `textarea` / `select` / `contenteditable` 里是用户敲进去的内容）；submit / button / reset 类 `input` 只读 `value` 属性（标签，不是输入）；没有文本时不带 |
| `href` | 仅 `a` / `area`：相对地址保留 hash 路由、剥掉 query（与 PV url 同一出口策略），跨域保留 origin；`tel:` / `mailto:` / `javascript:` 这类地址不取 |

- **黑名单**：`behavior.clickIgnoreSelectors: string[]`，CSS 选择器。点击目标或其祖先命中即不采，计入丢弃账本（`behavior × filter`）。非法选择器在采集时跳过并告警。
- **读文本用 `textContent` 不用 `innerText`**：后者会强制布局，每次点击触发一次就是在伤宿主。
- **不采的边界**：事件 target 不是元素（派发在 `document` / `window` 上）时不采；读宿主 DOM 抛错时就地吞掉——全埋点不能影响点击本身。

```ts
init({
  dsn: 'https://up.example.com/report',
  apikey: 'your-apikey',
  behavior: { pageView: true, click: true, clickIgnoreSelectors: ['.user-profile', 'input[type="password"]'] },
})
```

### 曝光的动态 DOM

`data-expose` 元素不限于首屏：之后插入文档的节点（整棵子树里的全部 `data-expose`）、已有元素上后加的 `data-expose` 属性，都由 MutationObserver 登记。监听范围收窄到节点新增与这一个属性（文本更新、其他属性的变化不产生记录），`destroy()` 时断开、重新 init 时重接。登记状态记在 SDK 自己的集合里，**不向宿主 DOM 写属性**。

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
