# @simple-monitor/core

Simple Monitor SDK 的核心引擎，框架无关。负责配置绑定、用户行为栈、错误去重（errorId）、数据转换、事件总线与可靠传输（BatchSender 批量信封：gzip + 退避重试 + IndexedDB 离线重放；离场期 sendBeacon；wx.request 为小程序环境的逐条通道）。被 `browser` / `vue` / `react` / `web` 等平台包依赖，业务方通常不直接使用本包。

## 安装

```bash
npm i @simple-monitor/core
```

> 该包通常作为平台包（`@simple-monitor/web` 等）的依赖被间接引入。仅在需要绕过平台适配、自行编排采集时才直接使用。

## 用法

```ts
import { initCore, log, track, time, flush, getDefaultMonitorClient } from '@simple-monitor/core'
import { Severity } from '@simple-monitor/types'

// 1. 初始化核心运行时（校验 dsn / apikey 必填，绑定全部运行时配置）；校验失败返回 false
initCore({
  dsn: 'https://up.example.com/report',
  apikey: 'your-apikey',
  maxBreadcrumbs: 20,
})

// 2. 手动上报
try {
  doSomething()
} catch (err) {
  log({ message: '处理失败', tag: 'biz', level: Severity.Error, ex: err })
}
track('signup', { plan: 'pro' })
const endCheckout = time('checkout')

// 3. 离开页面前把缓冲立即发出（路由跳转前、单测断言前）
await flush() // true = 缓冲里的事件都已被服务端确认

// 4. 要默认 client 的成员（面包屑 / 上报引擎 / 配置）从实例上取
//    ——导入本包不创建实例、不挂任何监听，实例在第一次用到时才创建
getDefaultMonitorClient().breadcrumb.getStack()
```

## API

### `initCore(options: InitOptions = {}): boolean`

初始化默认 client。校验 `dsn` / `apikey` 必填后，依次：设静默标志 → 绑定面包屑 → 绑定 logger → 绑定上报引擎 → 绑定配置 → 挂离场监听。返回 `false` 表示校验失败、未启动。平台包自己持有 `MonitorClient` 实例时直接调 `client.init(options)`；`initCore` 是默认 client 的便捷入口。

### 默认 client（`getDefaultMonitorClient()`）

- `getDefaultMonitorClient()` — 取默认 client，首次调用才创建。导入本包不创建实例、不挂任何监听（`package.json` 声明 `"sideEffects": false`，打包器可以整体摇掉没用到的部分）。
- `resetDefaultMonitorClient()` — 丢弃默认 client（测试隔离用）。
- `MonitorClient` — 组合根，一个实例 = 一套完整的监控运行时：
  - `init(options)`：校验必填项并绑定配置，重复调用幂等。`destroy()`：停止上报、清空总线/面包屑/开关、摘掉离场监听；已销毁的实例不能重新 `init`，请换新实例。
  - `send(data)`；`track(name, props?)` / `time(name)`；`captureException(err, hint?)` / `captureMessage(message, hint?)`；`setUser(user | null)` / `setTag(key, value)` / `setConsent(granted)`
  - `flush(timeout = 5000): Promise<boolean>` — 立即发出错误/性能与行为/API 两个通道的全部缓冲，不等 5 秒定时 / 10 条阈值。`true`：调用时刻缓冲里的事件都已处理完且没有发送失败（拿到 2xx，或被发送前钩子主动取消；缓冲为空也是 `true`）。`false`：网络错误 / 5xx 重试耗尽（事件已进离线缓存，下次页面加载或网络恢复时重放）、4xx 拒绝、信封组装失败，或超过 `timeout` 还没发完。超时只是不再等，在途请求与后台重试照常进行；传 `0` 一直等到发完。离线缓存里的旧信封不在这里重放。
  - 成员：`registry`（事件总线）/ `breadcrumb` / `options` / `transport` / `behavior` / `flags` / `session`。

### 数据上报（`client.transport`）

- `transport` — `TransportData` 实例，默认 client 的那份是 `getDefaultMonitorClient().transport`：
  - `send(data)` — 核心上报入口。errorId 去重 → 钩子 → 进 BatchSender（批量 / gzip / 退避 / IndexedDB 兜底）；离场期自动切 sendBeacon。途中被拦下的事件（去重 / 过滤 / 采样 / consent）逐笔记入丢弃账本。
  - `flush(): Promise<boolean>` — 立即发出全部缓冲并返回是否都被服务端确认（语义同 `client.flush`）。`beforeDataReport` 允许异步，入队可能晚于 `send()` 返回——`flush` 先等在途的 `send` 走完入队，「上报后立刻 flush」不漏发。
  - `recordDrop(kind, reason, count = 1)` — 记一笔丢弃账（见下文「丢弃账本」）。采集层在进发送管道之前拦下的事件从这里记账。
  - `bindOptions(options)` — 绑定 dsn / apikey / trackDsn / release / env 及各 hook。
  - `isSdkTransportUrl(targetUrl)` — 判断某 URL 是否为 SDK 自身上报地址（避免监听到自己的请求）。
  - `getAuthInfo()` / `getTrackerId()` — 读取认证信息。
  - `getTransportData(data)` — 组装完整的 `TransportDataType` 信封。
  - `getDeviceInfo()` — 设备信息。
  - 字段：`queue` / `errorDsn` / `trackDsn` / `apikey` 及各 hook（`beforeDataReport` / `configReportXhr` / `configReportUrl` / `configReportWxRequest` / `backTrackerId`）。
- `TransportData` — 类本身（多实例场景自己 `new`，一般用 `client.transport` 即可）。
- `BatchSender` — 批量上报引擎：`FLUSH_INTERVAL_MS`（5000）/ `MAX_BATCH_EVENTS`（10）；`flushAll(): Promise<boolean>` 同组请求在途时等它结束再发剩余的，不并发也不放弃。
- `EnvelopeCache` / `SessionManager` / `buildEnvelope` / `toErrorEvent` / `toPerfEvent` / `toPerfMetric` — 信封组装与离线缓存、会话的底层构件（自定义拼装时使用）。
- `browserRuntime` — 缺省的浏览器运行时适配；`RuntimeAdapter` / `RuntimeRequest` / `RuntimeResponse` / `RuntimeEnvelopeStore` / `TransportOptions` 的类型从这里也能拿到（定义在 `@simple-monitor/types`）。

### 运行时适配与请求选项

SDK 对宿主环境的全部依赖收在一个适配后面，`init({ runtime })` 注入，只在首次 init 生效（重复 init 忽略）。不注入就是浏览器实现 `browserRuntime`：fetch keepalive / `navigator.sendBeacon` / IndexedDB / `pagehide`·`pageshow`·`visibilitychange` / `online`。小程序、Web Worker 这类没有这套全局的环境靠它接入。

`RuntimeAdapter` 的成员，缺哪个用哪个的浏览器实现：

- `request(url, { method, headers, body, keepalive, timeoutMs, withCredentials })` — 发一次请求，返回 `{ ok, status, getHeader }`。网络失败 / 超时用 reject 表示；拿到 HTTP 响应就用 `ok` + `status` 交回 SDK 判定（429 / 503 等 Retry-After，其余 4xx 放弃，5xx 重试）。这是唯一必填的成员。
- `sendBeacon?(url, body): boolean` — 离场发送，返回是否已交给平台。
- `storage?` — 离线信封存储：`save` / `drain` / `deleteById`，可选 `onDrop`（缓存淘汰 / 过期时调用，SDK 记入丢弃账本）。SDK 自带的 `EnvelopeCache` 就是这个形状。
- `onLeaving?` / `onActive?` / `onOnline?` — 离场、恢复、网络恢复信号，各自返回取消订阅函数，`destroy()` 时逐个调用。

边界：

- 留在 SDK 里的策略：重试与退避、Retry-After、gzip、信封拆批、丢弃记账、重放单飞。换适配不换策略。
- 适配出错不逃逸：抛错、reject、返回值不合约、订阅失败都在 SDK 内消化，按失败走既定的重试与离线缓存。适配挂起不返回时 SDK 到点（`timeoutMs` + 1s）按网络失败处理，一组不会永远等下去。
- `runtime` 不是带 `request` 函数的对象时整项忽略并报错，回落浏览器实现。

`transportOptions`：

- `headers`：静态对象，或每个请求尝试求值一次的函数（重试时重新取——刷新令牌用）。`Content-Type` 归 SDK（按是否 gzip 决定），不可覆盖；请求头名不合法、值含换行、值不是字符串 / 数字 / 布尔的条目丢弃并告警；函数抛错或返回的不是对象，这一次只带 SDK 请求头，照常发出。
- `withCredentials: true`：请求带凭证（fetch `credentials: 'include'`）。
- 两条通道与离线重放的信封都带。beacon 带不了请求头：配了请求头之后（函数也算）离场发送改走带请求头的 keepalive 请求——只发一次不重试，失败落离线缓存。

规格见 [SPEC §2.1](../../docs/SPEC.md)。

### 用户行为栈（`client.breadcrumb`）

- `breadcrumb` — `Breadcrumb` 实例，默认 client 的那份是 `getDefaultMonitorClient().breadcrumb`：
  - `push(data)` / `immediatePush(data)` — 入栈一条行为。
  - `getStack()` — 获取当前行为栈。
  - `clear()` — 清空。
  - `shift()` — 移除最早一条。
  - `getCategory(type)` — 由 `BreadCrumbTypes` 取分类。
  - `bindOptions(options)` — 绑定 `maxBreadcrumbs` / `beforePushBreadcrumb`。
- `Breadcrumb` — 类本身。

### 错误去重（`errorId`）

- `createErrorId(data, apikey)` — 基于去重键生成 errorId（用于去重，受 `maxDuplicateCount` 控制）。键的口径：JS 类错误（含框架错误、`captureException`）= type + name + message + 定位帧位置（第一个业务帧，见下面「帧的业务代码标记与改写」；url 归一后的 `path:line:column`；没有堆栈时退回 message 级）；手动日志（`log` / `captureMessage`）= tag + type + name + 归一后的 message（数字段换成占位符，同一个日志点的动态消息共用预算）。
- `clearDedup()` — 清空去重状态（内存计数 + sessionStorage；仅测试与重置场景使用）。
- `getRealPath(url)` — 规范化 URL（去 hash / 去查询），用于指纹稳定。
- `hashCode(str)` — 字符串哈希。
- `getRealPageOrigin(url)` — 页面来源规范化，用于指纹稳定。

### 丢弃账本与采样率上报

事件产生了却没有发出去，SDK 不会让它无声无息地消失：

- **丢弃账本**（`context.dropped`）：按「事件类别 × 丢弃原因」计数，随下一个组装的信封上报（主动期 fetch、离场 beacon 都是；没有丢弃时不带这个字段）。错误/性能通道、行为通道与离线缓存共用一本账，所以一笔丢弃只出现一次。原因：`dedup`（去重超限）、`sample`（采样未命中）、`filter`（默认噪声忽略表、`ignoreErrors` / `allowUrls` / `denyUrls`、`filterXhrUrlRegExp`、`beforeDataReport` 钩子否决或抛错、`configReportUrl` 取消发送）、`consent`（未授予期间被拦的行为 / 性能 / 成功请求）、`budget`（行为事件超出单会话预算）、`queue_overflow`（发送缓冲超限丢最旧）、`cache_overflow` / `offline_expired`（离线缓存淘汰 / 过期）、`rejected`（服务端 4xx 拒收整批）、`serialize`（信封组装或序列化失败）。`disabled`、`silentXxx`、`destroy()` 清掉的缓冲不记账——那是「没有产生事件」或配置意图，不是丢数据。
- **采样率上报**（`context.sampleRates`）：生效的 `sampleRate` / `apiSampleRate` / `trackSampleRate` 随每个信封上报，键名与 init 选项同名。接收端据此把「收到的量」换算回「发生的量」。
- 两者都是协议的加性扩展字段，旧服务端不认识会剥掉，信封照收。字段定义与取值表见 [docs/SPEC.md §3.1](../../docs/SPEC.md)。同页多实例共用一份离线缓存时，缓存的丢弃全部记在先建立的那个实例上——总数不错，归属是近似的。

### 默认噪声忽略表

不配置 `ignoreErrors` 也生效，只收两类公认没有诊断价值的噪声：

- `ResizeObserver loop limit exceeded` / `ResizeObserver loop completed with undelivered notifications`——布局抖动的良性告警，浏览器自己会在下一帧重试（兼容 `Uncaught ` 前缀与结尾句号）；
- 顶层帧来自浏览器扩展的错误（`chrome-extension://`、`moz-extension://`、`safari-web-extension://` 等，以及 WebKit 的 `webkit-masked-url://`）——扩展注入的脚本在页面里抛错，不是页面的代码。只看顶层帧：扩展只出现在更深的帧里，说明是扩展调用了页面代码，照常上报。

`Script error.` 不收：那是真实的跨域脚本错误，只是信息少。

只作用于自动采集——手动上报是业务自己的决定，照旧不受影响。被拦下的计入丢弃账本（`error × filter`）。`disableDefaultIgnores: true` 关闭整张表；用户配置的 `ignoreErrors` 与它合并生效，不是替换。`isDefaultIgnored(message, topFrameUrl)` 是这张表的判定函数，从本包导出。

### 帧的业务代码标记与改写

上报的每个堆栈帧带 `inApp`（是不是业务代码），错误链每一层的帧同样带。SDK 的去重键与服务端的分组指纹按同一个定位帧算：**第一个 `inApp: true` 的帧**。库里抛出的错误（请求库、框架内部 `new Error()`）因此按调用它的业务位置去重、归组，而不是按库里创建错误的位置——修复前这类错误的首帧都在同一个库位置上，同一句报错共用一份去重预算，后面的错误到不了服务端。

判定在 `init` 之后、去重之前进行，顺序是：

1. `rewriteFrames`：按顺序试，第一条 `match` 命中的规则改写帧 URL（`match` 是子串或正则，`replace` 支持 `$1` 捕获组）。
2. URL 命中 `inAppExclude` → `false`。
3. 否则命中 `inAppInclude` → `true`。
4. 都没命中用缺省表：`node_modules/`、浏览器扩展协议（与默认噪声忽略表同一组）、SDK 自身的包名 `@simple-monitor/` → `false`，其余 → `true`。

没有 URL 的帧是 `false`。已经带 `inApp` 的帧不再判定，同一条数据重复经过上报时改写不会叠加。被 `beforeDataReport` 钩子换成新数据的错误没经过判定，帧上不带 `inApp`——服务端对这种信封按首帧算指纹。

```ts
init({
  dsn,
  apikey,
  // 自家的包放在 node_modules 里：算业务代码
  inAppInclude: ['@acme/ui'],
  // 自家域名下的第三方脚本：不算
  inAppExclude: ['/vendor/'],
  // 让上报的帧地址与上传 SourceMap 时登记的地址对上（服务端按精确或后缀匹配）
  rewriteFrames: [{ match: /^https:\/\/cdn\.example\.com\/assets\/(.*)$/, replace: 'webpack://app/$1' }],
})
```

定位帧的回落：没有 `inApp: true` 的帧时，取第一个没带标记的帧（旧版 SDK 的信封）；也没有时取首帧（整条堆栈都不是业务代码）。规则在 `init` 时校验：`inAppInclude` / `inAppExclude` 必须是字符串或正则组成的数组，不是数组（比如直接传了字符串）或元素不合规时整个忽略——与 `ignoreErrors` / `allowUrls` / `denyUrls` 是同一个校验，都有告警；空字符串的规则不匹配任何地址。`rewriteFrames` 的条目必须有非空字符串或正则的 `match` 与字符串的 `replace`，不合的丢弃，同样告警。`locateFrame` 从本包导出（服务端的指纹函数是它的同口径副本，用例拿它对表）；规则的校验与判定是内部实现，不导出。规格见 [SPEC §3.2 / §3.4](../../docs/SPEC.md)。

### 错误链

错误带 `cause` 时（`new Error('b', { cause: inner })`），整条链随同一条错误事件上报：`error.causes`，由外到内，每项 `{ message, name?, stackFrames? }`，最多 5 层（`LIMITS.maxErrorCauses`，到上限保留靠外的层）。`cause` 不是 Error 时同样收一项、只有 message。自动捕获、`captureException`、`log({ ex })` 都一样；去重键只看外层错误，每一层的 message / name / 帧都走与外层相同的出口脱敏与截断。链上有环、或读取 `cause` 时抛错，取到那一层为止。

### 数据转换（`transformData`）

- `httpTransform(data)` — 把 `MonitorHttp` 转成统一的 `ReportDataType`。
- `resourceTransform(target)` — 资源加载失败目标转 `ReportDataType`。
- `handleConsole(data)` — 处理拦截到的 console 调用。

### 配置管理（`client.options`）

- `options` — `Options` 实例，默认 client 的那份是 `getDefaultMonitorClient().options`；持有 traceId / 过滤正则 / 节流 / 各 hook 等运行时配置（`configReportWxRequest` 为 wx 环境上报通道遗留配置）。
- `Options` — 类本身，`bindOptions(options)` 逐项校验并绑定。
- `options.resolveTraceId(httpUrl, callback)` — 请求命中追踪正则时回调（headerName, traceId），用于注入追踪头；`createTraceParent()` 产出 W3C `traceparent` 格式的值。

### 事件总线（`subscribe`）

- `subscribeEvent(handler)` — 订阅默认 client 的事件总线（返回是否订阅成功）。
- `triggerHandlers(type, data)` — 触发默认 client 总线上某类事件的所有处理器。
- `HandlerRegistry` — 总线类（`subscribe` / `trigger` / `clear`）；`ReplaceHandler` / `ReplaceCallback` — 处理器结构与回调类型。

### 作用域

- `silentConsoleScope(callback)` — 在静默 console 作用域内执行回调（SDK 自己打的日志不进面包屑）。实现位于 `@simple-monitor/utils`，此处转出。

### 手动上报（`external`）

以下入口都在**调用时**才取默认 client（导入本包不创建实例）：

- `log({ message, tag?, level?, ex?, type?, extra?, tags?, fingerprint? })` — 手动上报日志。Error 对象会自动提取堆栈（带 `cause` 的错误连同整条 cause 链，见「错误链」）；同时写入用户行为栈。
- `captureException(err, hint?)` / `captureMessage(message, hint?)` — 手动捕获异常 / 上报消息；`hint.level` 缺省 `warning`，`hint.tag` 进 `customTag`。手动捕获不受 `ignoreErrors` / `allowUrls` / `denyUrls` 过滤，也不受默认噪声忽略表影响。手动上报的错误带 `mechanism: 'manual'`、`handled: true`——接住了但只是吞掉 / 降级时传 `hint.handled: false`，接收端才分得清「已处理的记录」和「漏出去的异常」。自动捕获的取值：window `error` 是 `onerror`、`unhandledrejection` 是 `onunhandledrejection`（均 `handled: false`）；资源加载失败是 `resource`、请求失败是 `http`（不是异常，不带 `handled`）；框架错误处理器是 `vue` / `react`（`handled: false`）。`hint` 还可以带事件级上下文（`log` 的入参同样接受）：`extra`（结构化数据）、`tags`（这条事件自己的标签）、`fingerprint`（自定义分组键），规则见「事件级上下文」。
- `addBreadcrumb({ message, category?, level?, data? })` — 手动面包屑（也可以用 `client.addBreadcrumb`）：进用户行为栈，随下一个错误事件的 `breadcrumbs` 上报。`type` 固定为 `Customer`，`category` 缺省 `manual`，`level` 缺省 `info`；`data` 是调用时刻的 JSON 快照（上限与 `extra` 相同，序列化不了就不带）。`beforePushBreadcrumb` 钩子与环形上限同样生效。
- `setContext(name, obj)` / `clearContext()` — 命名的附加上下文（也可以用 `client.setContext` / `client.clearContext`），见「事件级上下文」。
- `track(name, props?)` — 代码埋点（`name` ≤128 字符，`props` 键数 ≤32、序列化 ≤2KB，超限丢弃）。
- `time(name)` — 代码测速，返回 `end` 函数，调用时上报 `track` 事件（`props.durationMs`）。
- `flush(timeout?)` — 立即发出缓冲，返回是否都被服务端确认（语义同 `client.flush`）。
- `setUser(user | null)` / `setTag(key, value)` / `setConsent(granted)` — 用户身份 / 自由标签 / consent 授予状态。标签值经出口脱敏（手机号、长数字串、凭证键下的值会被遮蔽——`setTag('contact', '138…')` 上线是 `[phone]`；长数字标识请带上字母前缀）；用户身份是业务主动声明的，不脱敏。
- 带 `ToClient` 后缀的同名函数（`logToClient` / `captureExceptionToClient` / `captureMessageToClient` / `addBreadcrumbToClient`）接收显式的 `client` 参数，多实例场景用。

### 事件级上下文

手动上报可以给**这一条事件**带上下文，三类入口（`captureException` / `captureMessage` / `log`）的入参一致：

| 字段          | 落在哪                     | 规则                                                                                                                                                                                      |                                                                 |
| ------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `extra`       | `error.extra`              | 结构化数据。调用时刻的 JSON 快照：键数 ≤32、序列化 ≤2048 字符（`LIMITS.extraKeys` / `extraBytes`），超键数截断，超体积或序列化不了就整个不带（事件照发）并告警；带抛错 getter 的属性跳过  |                                                                 |
| `tags`        | `error.tags`               | 这条事件自己的标签：键 ≤64、值 ≤128 字符，单条事件最多 20 个。与信封级 `context.tags` 分开放——一个信封最多装 10 条事件，并进去会串到别的事件上                                            |                                                                 |
| `fingerprint` | `error.fingerprint`        | 自定义分组键（≤128 字符，空白视为没传）。带上它时服务端指纹取 `hash('custom                                                                                                               | ' + fingerprint)`；SDK 的流量去重键不变——去重管流量，指纹管分组 |

三个字段的值都走出口脱敏（`fingerprint` 除外，它按标识键处理；服务端会对它二次脱敏）。自动采集的事件不带它们。

`setContext(name, obj)` 是另一层：它给**随后的全部信封**附加命名的上下文（`context.extra[name]`，错误 / 性能信封与行为 / api 信封都带），适合「当前处于结算流程」这类跨事件的状态。规则与 `extra` 相同，另有：命名上下文最多 8 个（`LIMITS.maxContextEntries`，超出拒绝新项并告警，替换已有的名字不受限）；`setContext(name, null)` 删掉一个；`clearContext()` 清空全部，不动 `user` 与 `tags`（登出时配合 `setUser(null)`）。上下文属于 client 实例。

### 日志（`logger`）

- `Logger` — 日志接口类型（`@simple-monitor/utils` 提供实现）。

## 数据流

```
原始事件 → transformData 转换 → transportData.send
  → 过滤 / consent / 采样（被拦下的记账）→ errorId 去重（超限的记账）
  → 组装协议 v1 信封（采样率与丢弃账本在这里落信封）
  → BatchSender（批量 / gzip / 退避重试 / IndexedDB 离线兜底；离场 sendBeacon）→ 服务端
```

## 依赖

- `@simple-monitor/types` · `@simple-monitor/shared` · `@simple-monitor/utils` · `@simple-monitor/protocol`

## 可靠性与隐私边界（2026-09-30 复审，同日修复后更新）

- 离场使用 `sendBeacon` 尽力发送，不能保证送达；IndexedDB 缓存重放已改为**确认服务端 2xx 才删除**对应信封，网络失败/非 2xx 保留待下轮（`src/idbCache.ts` drain/deleteById、`src/batchSender.ts` replay）——堆积由上限 50 条（丢最老）与 3 天过期兜底，不会无限增长；被淘汰和过期的信封按里面的事件计数，进丢弃账本。错误/性能通道与行为通道共用一份缓存，重放按页面单飞，`online` 不会让同一条缓存发两遍。
- 离场时按 dsn 逐组投递（多个上报地址各发各的 beacon）；`destroy()` 之后不再有任何发送行为：在途重试停止、不落缓存、`online` 不再触发重放，`pagehide` / `pageshow` / `visibilitychange` 离场监听一并摘除。
- `flush()` 的结果是「缓冲里的事件是否都被服务端确认」，不是「请求发过了」：重试耗尽后事件进了离线缓存，对 `flush` 来说仍是 `false`。同组请求在途时 `flush` 不并发、也不放弃——等在途结束再把期间新入队的一并发出去，在途那次的失败同样计入结果。
- 导入本包没有副作用：不创建默认实例、不挂任何监听（十包均声明 `"sideEffects": false`，由 `test/web/importSideEffects.test.ts` 从行为上验证）。
- 错误事件的 `message`/`name`/堆栈帧 URL/HTTP 文本已在信封出口统一脱敏（先 mask 后按协议上限截断，`src/envelope.ts`）。

开放风险与验收条件见 [docs/tasks/CURRENT.md](../../docs/tasks/CURRENT.md)。
