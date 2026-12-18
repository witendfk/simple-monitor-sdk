# simple-monitor-sdk 技术规格说明书（SPEC）

> 版本: 1.0.0 | 日期: 2026-10-10 | 真值来源：`packages/protocol`（schema 即契约，本文是人读投影）
>
> **文档层级：[PRD](./PRD.md)（什么）→ SPEC（契约）→ [ARCHITECTURE](./ARCHITECTURE.md)（拓扑）→ [DESIGN](./DESIGN.md)（为什么）**
>
> 状态标注同 PRD：✅ 已实现并验证 ｜ 🚧 规划 ｜ ✂️ 明确不做。schema/LIMITS 与本文不符时，以 `packages/protocol` 源码为准并回改本文。

## 1. 概述与术语

| 术语                  | 含义                                                              |
| --------------------- | ----------------------------------------------------------------- |
| 信封（Envelope）      | 批量上报传输单元，一条信封含多条事件                              |
| Event（kind）         | 事件判别联合：`error` / `perf` / `replay` / `behavior` / `api`    |
| errorId               | SDK 侧去重键 hash（JS 类 = message + 顶层帧位置），防刷屏         |
| fingerprint           | 服务端 hash（type + message + 堆栈首帧 url:line:col），分析分组用 |
| sessionId / trackerId | sessionStorage 级会话 / localStorage 级设备标识                   |
| viewId                | SPA 路由级标识，采集时刻打标                                      |

## 2. SDK 行为规格

### 2.1 初始化与生命周期

- `init(options)` = 创建默认全局 `MonitorClient` 的语法糖；模块级状态全部进实例（ADR-1）。默认实例在第一次用到时才创建——导入任何包都不创建实例、不挂监听（十包均声明 `sideEffects: false`）。✅
- **同一时刻一页一 client**：页面级 instrumentation 每页只装一次，事件在发生时交给当前绑定的 client；已绑定别的 client 时再 init 告警忽略。iframe/微前端多实例不受限。✅
- `destroy()` 后同页可重新 init：原生包装不还原，解绑后直通（宿主行为不变，只是不采集）；重新 init 不重装采集器，换绑到新 client，PV 去重 / 曝光 / 停留等会话态从头开始；性能引擎销毁时摘监听、取消定时器、断开 observer，重新 init 时新建（「页面首次隐藏时间」是页面级事实，不随实例走；引擎独立使用时自带的 xhr / fetch / history 代理同理——只装一次，解绑后直通）。已销毁的 client 不能复活，重新 init 用的是新实例。✅（2026-12-16）
- **预采集（loader）**：`@simple-monitor/web/loader` 的 `precollect()` 在 init 之前只挂 `error` / `unhandledrejection` 两个页面级监听，原始事件按发生时刻入队（上限 100 条，留最早的，超出的只计数）；采集层装配时封存队列并回放——走与实时采集相同的处理（静默开关、规范化、过滤、去重），时间戳取发生时刻；超限丢弃的条数以一条面包屑随错误上报。init 之后的错误只走正式通道（队列永久封存，destroy 后也不恢复）；init 校验失败不取走队列；没有 `window` 时 no-op。✅（2026-12-16）
- `flush(timeout = 5000): Promise<boolean>`：立即发出错误/性能与行为/API 两个通道的全部缓冲，不等 5 秒定时 / 10 条阈值。`true` = 调用时刻缓冲里的事件都已处理完且没有发送失败（拿到 2xx，或被发送前钩子主动取消；缓冲为空也是 `true`）；`false` = 网络错误 / 5xx 重试耗尽（事件已进离线缓存待重放）、4xx 拒绝、信封组装失败，或超过 `timeout` 还没发完。超时只是不再等，不打断在途请求与后台重试；离线缓存里的旧信封不在这里重放；传 `0` 一直等到发完。上报后立刻调用不漏发（先等在途的 `send` 管道入队——`beforeDataReport` 允许异步）。同组请求在途时 `flush` 不并发也不放弃：等在途结束再发剩余的，在途那次的失败同样计入结果。✅
- 全链路 `send/flush/buildEnvelope/序列化` 就地 try-catch，监控自身不允许向宿主抛异常、不允许产生 unhandled rejection。✅
- **运行时适配（`runtime`，E-01）**：SDK 对宿主环境的全部依赖收在一个可注入的适配后面——发一次请求（`request`）、离场发送（`sendBeacon`）、离线信封存储（`storage`）、离场 / 恢复 / 网络恢复三个信号（`onLeaving` / `onActive` / `onOnline`）。`init({ runtime })` 注入，只在首次 init 生效（重复 init 忽略；`destroy` 后不能换）。不注入，或适配缺某个成员，该成员用浏览器实现（fetch keepalive / `navigator.sendBeacon` / IndexedDB / `pagehide`·`pageshow`·`visibilitychange` / `online`）；`runtime` 不是带 `request` 函数的对象时整项忽略并报错。适配只做两件事：把这一次请求发出去、把这封信封存起来——重试、退避、Retry-After、gzip、信封拆批、丢弃记账、重放单飞都在 SDK 里，换适配不换策略。`request` 以 reject 表示网络失败，以 `ok` + `status` 交回 HTTP 结果；适配挂起不返回时 SDK 到点（`timeoutMs` 再加 1 秒）按网络失败处理，一组不会永远等下去。适配的任何异常（抛错、reject、返回值不合约、信号订阅失败）都在 SDK 内消化，按失败走既定的重试与离线缓存，不逃逸成 uncaught error / unhandled rejection；`destroy()` 时逐个调用信号订阅返回的取消函数。不注入时现有传输行为逐条不变。✅（2026-12-18）
- **请求选项（`transportOptions`，E-02）**：`headers` 是静态对象，或每次发送前求值的函数（每个请求尝试求值一次，重试时重新取——刷新令牌用）；`withCredentials: true` 时请求带凭证（fetch `credentials: 'include'`，默认不带）。两条通道与离线重放的信封都带。`Content-Type` 归 SDK（按是否 gzip 决定），不可覆盖；请求头名不合法、值含换行、值不是字符串 / 数字 / 布尔的条目丢弃并告警；函数抛错或返回的不是对象时，这一次发送只带 SDK 请求头，照常发出。**beacon 带不了请求头**：配了请求头之后（函数也算，哪怕求值结果是空的）离场发送不再走 beacon，改走带请求头的 keepalive 请求——只发一次不重试，失败落离线缓存。✅（2026-12-18）
- SSR 安全：无 `window` 环境 init 只绑配置不装载采集器。✅

### 2.2 采集语义

| 域                | 规则                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 状态                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| JS / Promise 错误 | `window.onerror` + `unhandledrejection`；silent 检查 → transform 规范化 → 进面包屑 → 条件发送                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | ✅                                   |
| 资源错误          | img/script/link `error`；`resourceKind` 拆分 script/image/css/media/other（localName 映射）；`silentResource` 独立开关                                                                                                                                                                                                                                                                                                                                                                                                                                           | ✅                                   |
| HTTP 异常         | 4xx/5xx/status 0 走 `FETCH_ERROR`；2xx 与业务主动取消（面包屑记 `cancelled`，Info 级）只进面包屑；`filterXhrUrlRegExp` 命中完全不监控；采样克隆体与原响应同寿命（C-24）                                                                                                                                                                                                                                                                                                                                                                                          | ✅                                   |
| 白屏              | load 后 2 秒 16 点视口采样（elementsFromPoint），命中全空判定白屏 → 独立错误事件；init 晚于 load 时从 init 起算                                                                                                                                                                                                                                                                                                                                                                                                                                                  | ✅                                   |
| PV                | **默认关闭**：init `behavior.pageView` 显式开启自动采集（首次加载 + 路由变更，同 URL 去重，首 PV 带 `referrerHost`+UTM），或 `trackPageView({attribution})` 显式调用（上报时机接入方掌握）；hash 路由（`#/…`）计入页面身份，页内锚点不算                                                                                                                                                                                                                                                                                                                         | ✅                                   |
| 停留时长          | `PAGE_DWELL`：visibilitychange 累计可见段 + 离场期 flush；hidden 期 pagehide 不计后台时间                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | ✅（含行为通道离场发送，2026-10-10） |
| 曝光              | IntersectionObserver + 停留 ≥500ms 才有效；同 selector 1s 节流；每 view 去重；动态插入的元素由 MutationObserver 登记（监听全文档的节点新增与 `data-expose` 属性变化），已登记元素记在 SDK 自己的集合里，不向宿主 DOM 写属性                                                                                                                                                                                                                                                                                                                                      | ✅（动态 DOM，2026-12-17）           |
| 声明式埋点        | `data-track`（click + form submit capture 委托）、`data-expose`（曝光）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | ✅                                   |
| 全埋点点击        | **默认关闭**：init `behavior.click` 开启后，每次点击产出一条独立的 `click` 行为事件（与点击面包屑、`data-track` 互不替代）：目标选择器（与 Vitals 归因同一规则）、标签名、可见文本（`textContent` 空白折叠 → 脱敏 → 截断 50 字符；表单控件与可编辑区域不读文本，submit / button / reset 类 input 只读标签属性）、链接目标（仅 `a` / `area`，非 http(s) 的绝对地址不取，出口策略同 PV url）。黑名单 `behavior.clickIgnoreSelectors`：目标或其祖先命中即不采，计入丢弃账本（`behavior × filter`）。采样与预算走行为通道（会话级 `trackSampleRate`、单会话 500 条） | ✅（2026-12-17）                     |
| Web Vitals        | FP/FCP/LCP/CLS/INP 自研，语义对齐官方库（oracle 偏差断言：LCP ±50ms / CLS ±0.02）；NT/RT/FPS；LongTask 三档分布（50-100/100-200/≥200ms）+ Top-N 归因                                                                                                                                                                                                                                                                                                                                                                                                             | ✅                                   |
| Vitals 归因       | LCP 的 `detail`：元素选择器、资源 URL（去 query / hash）与三个子阶段（`resourceLoadDelay` / `resourceLoadDuration` / `elementRenderDelay`，与官方库 attribution 同算法）；CLS：最大偏移元素、偏移值与时刻；INP：目标选择器与三阶段耗时（`inputDelay` / `processingTime` / `presentationDelay`）。选择器只取标签、id、class 与 `:nth-child` 路径（≤5 层、≤128 字符），不含文本内容与属性值                                                                                                                                                                        | ✅（2026-12-17）                     |
| 长帧脚本归因      | 支持 LoAF（`long-animation-frame`）时加采 `long-frame`：主值是长帧次数，`detail.top` 是按耗时降序的脚本样本（≤10 条），字段对齐 `PerformanceScriptTiming`；门面形态由 core 拆成逐脚本的 `long-frame-script` 行（§3.2）。不支持时只有 long-task 基线                                                                                                                                                                                                                                                                                                              | ✅（2026-12-17）                     |
| SPA 软导航        | 路由切换即视图边界：LCP / CLS / INP / long-task / long-frame 按视图定稿上报后从头累计；每个指标带定稿时刻的 `viewId`，门面按 `viewId` 把一批指标拆成多个性能事件。边界（Chromium 131 实测）：用户首次输入之后 Chrome 不再产生 LCP 候选；新视图的内容不比此前页面上最大的内容更大时也没有候选——这两种情况下新视图没有 LCP，不上报也不造数。触发导航的那次交互记在新视图名下（它的耗时到新视图首帧绘制为止，软导航规范也把导航起点定在这次交互）                                                                                                                   | ✅（2026-12-17）                     |
| 性能归一          | `PerfMetric.value` 一律 number；富信息放平级 detail，无法归一的跳过不造假数；score 钳制 [0,1]                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | ✅                                   |

### 2.3 手动 API

| API                                                    | 语义                                                                                                                                                                                                                                                                                                                                   | 状态                             |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `log()`                                                | 分级日志上报                                                                                                                                                                                                                                                                                                                           | ✅                                |
| `track(name, props)` / `time(name)`                    | 自定义事件 / 测速；duration 非有限数/负数/超 24h 静默丢弃；props 入缓冲前做 JSON 归一（调用时刻的快照），带抛错 getter 的属性跳过                                                                                                                                                                                                      | ✅                                |
| `flush(timeout)`                                       | 立即发出两个通道的全部缓冲，返回缓冲里的事件是否都被服务端确认（语义见 §2.1）；路由跳转前、单测断言前用                                                                                                                                                                                                                                | ✅                                |
| `captureException` / `captureMessage`                  | 手动异常上报。不受 `ignoreErrors` / `allowUrls` / `denyUrls` 与默认噪声忽略表影响；`hint` 可带 `level`、`tag`、`handled`（§3.2），以及事件级上下文 `extra`（结构化数据）、`tags`（这条事件自己的标签）、`fingerprint`（自定义分组键）——上 wire 前做 JSON 快照并受限值约束（§3.3），值经出口脱敏。`log()` 同样接受这三个字段            | ✅（2026-12-17 补齐事件级上下文） |
| `addBreadcrumb({ message, category?, level?, data? })` | 手动面包屑：进用户行为栈，随下一个错误事件的 `breadcrumbs` 上报。`type` 固定为 `Customer`，`category` 缺省 `manual`，`level` 缺省 `info`；`data` 是调用时刻的快照并过出口脱敏；`beforePushBreadcrumb` 钩子与环形上限同样生效                                                                                                           | ✅（2026-12-17）                  |
| `setUser` / `setTag`                                   | 全局属性附加：随两类信封的 `context.user` / `context.tags` 上报。标签值经出口脱敏（C-30，与 track 事件上的同一份标签快照一致）；用户身份是业务主动声明的，不脱敏。值截断 128 字符                                                                                                                                                      | ✅（2026-12-17 补标签脱敏）       |
| `setContext(name, obj)` / `clearContext()`             | 命名的附加上下文：随两类信封的 `context.extra[name]` 上报。`obj` 是调用时刻的 JSON 快照，上限见 §3.3；`setContext(name, null)` 删掉一个，`clearContext()` 清掉全部（不动 `user` 与 `tags`——登出时配合 `setUser(null)`）；值经出口脱敏                                                                                                  | ✅（2026-12-17）                  |
| `ignoreErrors` / `allowUrls` / `denyUrls`              | 标准错误过滤，与默认噪声忽略表合并生效；`disableDefaultIgnores` 关闭默认表。这三个选项与 `inAppInclude` / `inAppExclude` 走同一个绑定校验（2026-12-18 起不是数组也告警）：必须是字符串或正则组成的数组，不是数组（比如直接传了字符串）或元素不合规时整个数组忽略并告警                                                                 | ✅                                |
| 默认噪声忽略表                                         | 不配置也生效：`ResizeObserver loop limit exceeded` 与 `ResizeObserver loop completed with undelivered notifications` 两类消息；顶层帧来自浏览器扩展（`*-extension://`、`webkit-masked-url://`）的错误。只作用于自动采集，手动上报不受控；被它拦下的计入丢弃账本 `filter`。`Script error.` 不在其中——那是真实的跨域脚本错误，只是信息少 | ✅                                |
| consent mode                                           | 未同意只采集错误不采集行为                                                                                                                                                                                                                                                                                                             | 🚧                                |

## 3. 协议 v1（`@simple-monitor/protocol`）

zod schema 为单一事实来源，TS 类型由 zod 推导；SDK 发送端（生产 build 摇树校验）与服务端接收端共用同一 schema，契约测试两端跑。

### 3.1 信封

```ts
{
  protocolVersion: 1,
  sentAt: number,                     // SDK 发送时刻 ms
  auth: { apiKey, release?, env?, sdk: { name, version } },
  session: { sessionId, trackerId },
  context: { page, referrer?, viewport, viewId?, device?, user?, tags?, sampleRates?, dropped?, extra? },
  events: Event[]
}
```

错误/性能信封与行为/api 信封共用同一份基座（`TransportData.envelopeBase()`）：`auth.sdk.version` 构建期从包版本注入（十包版本由用例锁住一致）；`session.trackerId` 经 `backTrackerId` 钩子；`context.page` 经 `sanitizePageUrl`（origin + pathname，不带 query / hash）；`context.user` / `tags` 对两类信封同样生效。✅（2026-12-16）

`context.sampleRates`：生效的三个采样率，键名与 init 选项同名——`{ sampleRate, apiSampleRate, trackSampleRate }`，取值为 `bindOptions` 收敛后的 [0,1]（未配置即默认值 1 / 0.1 / 1）。两类信封都带；接收端据此把「收到的量」换算回「发生的量」。非有限数不写：`NaN` 序列化成 `null`，接收端会整包拒收。✅（2026-12-16）

`context.dropped`：丢弃账本——事件已经产生、但没有进入发送缓冲或最终没有送达，按「事件类别 × 原因」计数，`[{ kind, reason, count }]`。账本按 client 记、两条通道共用，在信封组装时刻结算：计数挂在**下一个组装出来的信封**上（主动期 fetch、离场 beacon 都是），随它走；没有丢弃时不带这个字段。离场拆批时只挂在第一个分片上，避免接收端重复累计。✅（2026-12-16）

`context.extra`：命名的附加上下文（`setContext(name, obj)`），`{ [name]: { …业务数据 } }`。两类信封都带，没有设置时不带这个字段；值在出口过 `maskDeep`（手机号 / 身份证 / 卡号 / 凭证遮蔽）。同一个出口也覆盖 `context.tags`（C-30：此前标签原样上线，而 track 事件上的同一份标签快照是脱敏的）。`context.user` 不脱敏——身份是业务主动声明的，脱了就没法用来定位到人，这是有意的例外。✅（2026-12-17）

`context.viewId` 是信封组装时刻（发送时刻）的视图，对性能数据只是兜底：性能指标要的是定稿时刻的视图，在事件级 `perf.viewId` 上（§3.2）。✅（2026-12-17）

| kind               | 含义                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------- |
| `error` / `perf`   | 主通道的错误 / 性能事件                                                                       |
| `behavior` / `api` | 行为通道的行为 / 成功请求事件                                                                 |
| `other`            | 类别无法判定（离线缓存里解析不出事件的信封），以及账本条目数到上限后新组合的并入桶            |

| reason            | 丢弃点                                                                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dedup`           | 同一去重键超过 `maxDuplicateCount`（§3.4 指纹分工）                                                                                                        |
| `sample`          | 采样未命中：perf 逐事件；behavior / api 按会话（§3.4 采样）                                                                                                |
| `filter`          | 默认噪声忽略表（§2.3）、`ignoreErrors` / `allowUrls` / `denyUrls`、`filterXhrUrlRegExp`、`beforeDataReport` 钩子否决或抛错、`configReportUrl` 钩子取消发送 |
| `consent`         | `requireConsent` 下未授予期间的行为 / 性能 / 成功请求事件                                                                                                  |
| `budget`          | 行为事件超出单会话采集预算（§3.3）                                                                                                                         |
| `queue_overflow`  | 发送缓冲超出单组上限，丢最旧                                                                                                                               |
| `cache_overflow`  | 离线缓存到 50 条上限，淘汰最旧的一封                                                                                                                       |
| `offline_expired` | 离线缓存超过 3 天过期                                                                                                                                      |
| `rejected`        | 服务端 4xx（非 429 / 503）拒收，整批丢弃                                                                                                                   |
| `serialize`       | 信封组装或序列化失败，整批丢弃                                                                                                                             |

`kind` 与 `reason` 的已知值是开放集合：schema 里是开放 string，新增取值不需要升版本。不记账的丢弃是「没有产生事件」或配置意图，不是丢数据——`disabled`、`silentXxx`、`track()` 的非法入参、`destroy()` 清掉的缓冲。

### 3.2 事件判别联合

```ts
{ kind: 'error',    error: ErrorPayload, breadcrumbs?: Breadcrumb[] }
{ kind: 'perf',     metrics: PerfMetric[], viewId?: string }
{ kind: 'replay',   rrweb: { events: unknown[] }, reason?: 'error' } // 占位，回放预留
{ kind: 'behavior', behavior: BehaviorPayload }  // v1.1 加性
{ kind: 'api',      api: { method, url, status, durationMs, slow?, traceId? } } // v1.1 加性

// BehaviorPayload =
//   { behaviorType: 'page_view', url, loadType?, referrerHost?, utmSource?, utmMedium?, utmCampaign? }
// | { behaviorType: 'page_dwell', activeMs, startTime, endTime }
// | { behaviorType: 'expose', name, selector?, dwellMs }
// | { behaviorType: 'track', name, props?, from: 'api' | 'declarative' }
// | { behaviorType: 'click', selector?, tagName, text?, href? }   // 全埋点点击（D-05），加性；发送端在行为通道内单独成组（§3.5）

// ErrorPayload: type / message / name? / level? / stackFrames?[{url,func,line,column,inApp?}] /
//   errorId?(SDK 流量去重) / componentName? / resourceKind? / mechanism? / handled? /
//   causes?[{ message, name?, stackFrames? }]（错误链，由外到内） /
//   extra?{ 业务结构化数据 } / tags?{ 事件级标签 } / fingerprint?（自定义分组键） /
//   http?: { method?, url?, status?, elapsedTime?, traceId?, reqData?, responseText? }
```

`mechanism` 标错误是怎么被捕获的，`handled` 标业务有没有处理它。已知取值：

| mechanism               | 捕获点                                        | handled                                                    |
| ----------------------- | --------------------------------------------- | ---------------------------------------------------------- |
| `manual`                | `captureException` / `captureMessage` / `log` | `true`（`captureException` 的 hint 可传 `handled: false`） |
| `onerror`               | window `error` 事件的代码错误（含预采集回放） | `false`                                                    |
| `onunhandledrejection`  | window `unhandledrejection`（含预采集回放）   | `false`                                                    |
| `resource`              | 资源加载失败                                  | 不带（不是异常）                                           |
| `http`                  | xhr / fetch 失败请求                          | 不带（不是异常）                                           |
| `vue` / `react`         | 框架错误处理器 / ErrorBoundary                | `false`                                                    |

`mechanism` 同样是开放 string。✅（2026-12-16）

`error.causes` 是错误链：捕获到的错误带 `cause` 时，沿 `cause` 链最多取 5 层（`LIMITS.maxErrorCauses`），由外到内排列，每项 `{ message, name?, stackFrames? }`。一条事件承载整条链，不拆成多条事件——拆了同一个失败会被数成多个错误，去重预算也要按层重复扣。`cause` 不是 Error 时同样收一项，只有 `message`（字符串化）。链上有环、或读取 `cause` 时抛错，取到那一层为止。✅（2026-12-17）

`stackFrames[].inApp` 标这一帧是不是业务代码（E-04），错误链每一层的帧同样带。SDK 在上报前对每个帧判定，先改写再判定：`rewriteFrames` 的规则按顺序试，第一条命中的改写帧 URL（`match` 是子串或正则，`replace` 支持 `$1` 捕获组）；然后 URL 命中 `inAppExclude` 为 `false`，否则命中 `inAppInclude` 为 `true`，都没命中用缺省表——`node_modules/`、浏览器扩展协议（与默认噪声忽略表同一组）、SDK 自身的包名 `@simple-monitor/` 为 `false`，其余为 `true`。没有 URL 的帧为 `false`。自定义的 include / exclude 优先于缺省表，exclude 又优先于 include。规则在 `init` 时校验：`inAppInclude` / `inAppExclude` 必须是 `(string | RegExp)[]`——不是数组（比如直接传了字符串）或元素不合规，整个数组忽略并告警，与 `ignoreErrors` / `allowUrls` / `denyUrls` 走同一个校验；空字符串的规则不匹配任何地址。`rewriteFrames` 的元素必须是有字符串 `replace`、`match` 是非空字符串或正则的对象，不合的条目丢弃；都有告警。不配置时只有缺省表生效。被 `beforeDataReport` 钩子换掉的数据没经过判定时，帧上不带 `inApp`。✅（2026-12-18）

`error.extra` / `error.tags` / `error.fingerprint` 是手动上报的事件级上下文（`captureException` / `captureMessage` / `log` 的入参，§2.3）：

- `extra`：结构化数据，调用时刻的 JSON 快照（带抛错 getter 的属性跳过；序列化不了或超限就整个不带，事件照发）；
- `tags`：这条事件自己的字符串标签。与信封级 `context.tags` 分开放——一个信封最多装 10 条事件，事件级标签并进去会串到别的事件上；
- `fingerprint`：业务给的自定义分组键。带上它时服务端指纹取 `hash('custom|' + fingerprint)`，不再用 type + message + 首帧位置（§3.4）；SDK 的流量去重键不变——去重管流量，指纹管分组。

三个字段的值都走出口脱敏；自动采集的事件不带它们。✅（2026-12-17）

`perf.viewId` 是这批指标定稿时刻的视图（`viewIdFromUrl` 归一后的路由，与 `context.viewId`、`error.viewId` 同一口径）。路由切换即视图边界：LCP / CLS / INP / long-task / long-frame 在切换时按视图定稿上报、从头累计，其余指标在采到时打标；门面按 `viewId` 分组，一批上报里有几个视图就有几个 `perf` 事件。引擎独立使用、没有视图来源时不带这个字段，接收端也不回落到 `context.viewId`——那是发送时刻的视图，SPA 里通常已经是最后一个路由。改动前的 schema 实测（2026-12-17）：带 `viewId` 的 `perf` 事件通过，字段被剥掉、指标保留。✅（2026-12-17）

`long-frame` 与 `long-frame-script` 是长帧脚本归因（LoAF）的两行。`long-frame` 主值是长帧次数（`unit: count`），`detail` 带 `totalDuration` / `totalBlocking` / `worst` 与 `top`——按脚本耗时降序的样本，最慢的 ≤10 条；每一项由 core 拆成一行 `long-frame-script`，主值是脚本耗时（`unit: ms`），`detail` 是 `PerformanceScriptTiming` 的归因字段（`invoker` / `invokerType` / `sourceURL` / `sourceFunctionName` / `sourceCharPosition` / `forcedStyleAndLayoutDuration`）加所在帧的 `frameStart` / `frameDuration`。`sourceURL` 去 query 与 hash（与 RT 同策略）。浏览器不支持 LoAF 时两行都不产生，long-task 基线照常。✅（2026-12-17）

### 3.3 LIMITS（结构约束进 schema，语义约束两端各自截断）

「规格值」列为规范上限；实现偏差只出现在「现状偏差」列并指向 [CURRENT §3.3](./tasks/CURRENT.md)——偏差修复勾销后须清空偏差列、必要时回改规格值，规格列保持纯规范。

字符串类上限指**截断之后的总长**：SDK 截断时加的标记（`:已截断`）算在上限里，截完的总长不超过规格值。服务端的硬截断只对旧版本 SDK 的超限数据生效，不会把标记切成半句。✅（2026-12-17，C-28）

| 字段                                                               | 规格值（LIMITS）                                                                                                                                                   | 现状偏差（→CURRENT §3.3）                                           |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| message                                                            | 1024 个 UTF-16 字符                                                                                                                                                | —                                                                   |
| stack                                                              | 32KB（SDK 目标上限）                                                                                                                                               | 服务端总量截断未覆盖（面包屑/http 已随 2026-10-10 批次对齐 LIMITS） |
| HTTP reqData/responseText                                          | 2048 个 UTF-16 字符                                                                                                                                                | —                                                                   |
| 面包屑单条                                                         | data 序列化后 512 个 UTF-16 字符，≤50 条（钳制 [1,50]）                                                                                                            | —                                                                   |
| behavior name                                                      | 128 字符                                                                                                                                                           | —                                                                   |
| trackProps                                                         | 序列化 ≤2048B 且键数 ≤32；代码埋点、声明式入口与 `data-track-props` 同规则                                                                                         | —                                                                   |
| 单会话 behavior 事件                                               | 采集预算 500 条（仅计行为事件，到限丢新）；待发送缓冲超限丢最旧                                                                                                    | —                                                                   |
| error.causes                                                       | ≤5 层（到上限截断，保留靠外的层）                                                                                                                                  | —                                                                   |
| 事件级上下文（`error.extra` / `error.tags` / `error.fingerprint`） | `extra` 键数 ≤32（超出截断，保留先写入的键）、序列化 ≤2048 字符（超出整个丢弃，不截断造假）；`tags` 单条事件 ≤20 个，键 ≤64、值 ≤128 字符；`fingerprint` ≤128 字符 | —                                                                   |
| 命名上下文（`context.extra`）                                      | 每个对象与 `extra` 同上限；个数 ≤8（超出拒绝新项并告警）                                                                                                           | —                                                                   |
| 长帧脚本样本                                                       | `long-frame.detail.top` 最慢的 ≤10 条（引擎截一次，core 拆行时按同一上限再截一次）；选择器 ≤5 层、≤128 字符                                                        | —                                                                   |
| 接入层 body                                                        | JSON 256KB（/api/sourcemaps 独立 20MB）；gzip 压缩输入 1MB、解压输出 2MB                                                                                           | —                                                                   |
| beacon 信封                                                        | >64KB 按 UTF-8 字节拆批，每个事件恰好进入一个分片                                                                                                                  | —                                                                   |
| context.dropped                                                    | ≤64 条（事件类别 × 原因；到上限后新组合并入 `other`）                                                                                                              | —                                                                   |

### 3.4 三份规格

1. **指纹分工**：SDK errorId 是流量去重的键（`maxDuplicateCount` 兜底，默认每个键 2 次）。JS 类错误（含框架错误）的键 = type + name + message + 定位帧位置（url 归一后的 `path:line:column`，数字路径段视为同一位置；没有堆栈时退回 message 级）——同一句报错在不同代码点抛出各占各的预算；手动日志的键 = tag + type + name + 归一后的 message（数字段换成占位符，同一个日志点的动态消息共用预算）。服务端 fingerprint = (type + message + 定位帧 url:line:col) hash，用于分析分组。**定位帧两层同一口径**（E-04）：取第一个 `inApp: true` 的帧；没有 `true` 的帧时取第一个没带标记的帧（旧版 SDK 的信封）；也没有时取首帧（整条堆栈都不是业务代码）。库里抛出的错误因此按调用它的业务位置归组，而不是按库里创建错误的位置。带 `inApp` 的信封第一次出现时，这类错误会从原来的分群里分出来、各成一个新的分群，是一次性的；带自定义 `fingerprint` 的不受影响。手动上报带自定义 `fingerprint` 时，服务端改取 `hash('custom|' + fingerprint)`——分组键由业务定义，SDK 的流量去重键不受影响。✅（SDK 侧键的口径，2026-12-16；自定义分组键，2026-12-17；定位帧取第一个业务帧，2026-12-18）
2. **采样**：错误 100% 不采样；perf 按 `sampleRate` 逐事件过滤；行为按 `trackSampleRate`、成功请求按 `apiSampleRate`（默认 0.1）**按会话**决定——对 sessionId 做哈希得到桶位，同一会话整段采或整段不采（页面刷新、SDK 重新 init 都不变），track 与 api 各自分桶。生效的三个采样率随每个信封的 `context.sampleRates` 上报（§3.1），采样未命中的事件计入 `context.dropped`。✅（会话级，2026-12-16）
3. **隐私目标**：默认脱敏（手机号/身份证/卡号/凭证/JWT → `[phone]` 等分类替换）+ 全字段截断；错误/性能与行为/API 信封均在出口兜底，服务端独立二次脱敏；`enablePrivacyMask` 默认开。出口兜底（`maskDeep`：标识键保留、凭证键下字符串/数值/数组整值遮蔽、时间戳区间的数值保留、先 mask 后截断、幂等）与 ingest 二次脱敏已落地（2026-10-10，PV/成功 API URL 剥 query）；声明式属性出口脱敏 + 采集端 LIMITS（键数/序列化体积）均已对齐。2026-12-15 口径修正：凭证键按「键名以凭证片段结尾」匹配（`apikey`、`access_token`、`session`、`cookie`、驼峰复合键均命中），文本侧支持 JSON 引号形态（`"password":"x"`），`@ : = % ! ,` 不再截断凭证值，Date/Map/Set/Error 出口降级为可读形态（[SDK-BEST-PRACTICE](./tasks/SDK-BEST-PRACTICE.md) C-01/02/03/12）。同日 PV url 的出口策略改为保留 hash 路由（`/app#/list` 是 SPA 的页面身份），剥掉路径 query 与路由自己的 query，页内锚点不保留；服务端 ingest 同一策略（C-18）。2026-12-17 补齐信封 `context` 的出口脱敏：`tags` 与 `extra` 过 `maskDeep`（C-30）；`user` 作为业务主动声明的身份不脱敏，是明确记录的例外。

### 3.5 版本演进纪律

- `PROTOCOL_VERSION` 当前为 1；**加性演进**（只增字段/kind，不破坏既有结构），v1.1 行为域扩展未升版本。
- **`stackFrames[].inApp`（E-04，2026-12-18）**：帧上的可选布尔，没有新增 kind、没有新增必填字段。用改动前的 schema 实测：外层帧与错误链的帧都带 `inApp` 的信封整包通过，字段被剥掉；旧端按首帧位置算指纹，行为与此前一致。不升协议版本。
- **旧服务端兼容**：behavior/api 事件固定走独立信封组（不经 dsn 回落与 error 信封合并）；旧端拒绝该组时直接丢弃，不会连带错误/性能主通道。行为组内再分一层：v1.1 就有的四类（`page_view` / `page_dwell` / `expose` / `track`）与 api 事件同组，后加的 `behaviorType` 各自成组——`behavior` 是按 `behaviorType` 的判别联合，旧服务端遇到不认识的值同样整包拒收（2026-12-17 用改动前的 schema 实测：`click` 与 PV 同包时两者一起被拒，`invalid_union_discriminator`；只有 v1.1 四类的对照包通过）。分开后旧端只丢点击信封，计入 `context.dropped` 的 `behavior × rejected`。当前发送端没有按 4xx 内容剔除 kind 后重试的逻辑。
- **服务端存储不随新 `behaviorType` 加列**：`behavior_events` 是 `CREATE TABLE IF NOT EXISTS` 的定列表、没有迁移机制，加列会让存量卷在写入时报未知列、整批行为事件卡在重试队列。click 的专属字段（`text` / `tagName` / `href`）由 CH 存储打包进已有的 `props` 列、读出时还原到顶层，与 Memory 形态输出同构；`selector` 落既有的同名列。
- 当前 CH `kind` 列是 `LowCardinality(String)`，新增 kind 无需改枚举；将来若改为 Enum，迁移须先扩展允许值。
- **新信息放 `context` 的可选字段或既有载荷的可选字段，不新增事件 `kind`**：`events` 是按 `kind` 的判别联合，旧服务端遇到不认识的 kind 会把整个信封判为非法，连同包里的错误、性能一起拒收；`context` 下不认识的字段会被剥掉，信封照收（2026-12-16 用改动前的 schema 实测：前者 `invalid_union_discriminator`，后者通过且真实事件保留）。丢弃计数因此是 `context.dropped` 而不是一个 `report` 事件。

## 4. HTTP API 契约

### 4.1 数据接入

`POST /report/batch` ✅

- 请求体 `auth.apiKey` 为上报身份；`/report/batch` 不要求 `x-api-key` 请求头（sendBeacon 无法附加自定义头）。普通请求使用 `Content-Type: application/json`，sendBeacon 使用 `text/plain`；gzip 请求使用 `Content-Type: application/gzip`，服务端据此解压。接入方经 `transportOptions.headers` 配的请求头随普通请求与离线重放发出；配了之后离场发送不走 sendBeacon（§2.1）。
- 处理链：body 解析 → zod 校验（protocol schema）→ 信封 apikey 鉴权 → 按信封限流 → 入队 → `204`（只确认入队，不确认落库）。
- 错误响应：400 校验失败（整包拒绝）｜403 未注册 apikey｜413 超 body 上限｜429 限流（带 `Retry-After`）。
- 幂等：当前没有正确的服务端事件级幂等；SDK errorId 用于客户端流量去重，fingerprint 用于错误分组。Memory 存储现按 `apikey+errorId` 永久去重，会误删跨会话及 SDK 允许的合法重复错误，不能作为重试幂等。M7.5 P4 须先定义稳定的事件 ID 与去重窗口，再实现重放去重。

### 4.2 查询 API（`/api/*` 经 ManagementGuard：会话 cookie 或项目密钥 `x-api-key`，公开上报 key 不再通行——M7.5 P3）

| 端点                                               | 内容                                                                                      | 状态                    |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------- |
| `GET /api/overview`                                | 概览统计                                                                                  | ✅                      |
| `GET /api/errors`                                  | 错误分组列表（当前支持 `limit`、`sinceMinutes`；`release` 过滤与 `isNewInRelease` 🚧 M8） | ✅ 基础列表             |
| `GET /api/errors/:fingerprint`                     | 详情 + 样本 + symbolicatedStack                                                           | ✅                      |
| `GET /api/performance`                             | 性能分位（`metric`、`sinceMinutes`）                                                      | ✅                      |
| `GET /api/behaviors`                               | 行为事件查询；Memory 返回行为属性，当前 CH 仅返回类型/时间/会话/页面                      | ✅ 端点；🚧 CH 明细对齐 |
| `GET /api/visits` `/api/requests` `/api/resources` | 访问域 / 请求域 / 慢资源                                                                  | 🚧 M8                   |
| 全端点横切                                         | 时间范围（from/to）+ 维度过滤（release/env/page/device/viewId），SQL 全参数化             | 🚧 M8                   |

### 4.3 SourceMap 与告警

- `POST /api/sourcemaps`：map 内容 fail-fast 校验，独立 20MB body 上限；配套 `bin/sourcemap-cli`（零依赖，CI 构建后步骤可用）。✅
- 告警规则 CRUD + 触发记录 API（/api/alerts/\*），规则归属项目隔离。✅

## 5. 服务端处理规则

| 项                | 规格                                                                                                                                                                            | 状态                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| 限流              | 1000 信封/min/项目（Redis `INCR key:{minute}` EXPIRE 60）；Memory 实现兜底                                                                                                      | ✅                      |
| 队列              | Redis Stream `XADD MAXLEN ~ 100000`（达到上限丢最老）；XREADGROUP 批量 100 → 处理 → XACK；失败重试 3 次 → 死信流 `report:dead`；未被裁剪的 pending 消息可重投                   | ✅ ⚠️ 真实 Redis 联调待 |
| 崩溃自愈          | 消费循环为监管循环（supervisedLoop），内层意外终止退避重启                                                                                                                      | ✅                      |
| 去重              | SDK errorId 抑制客户端重复上报；服务端 fingerprint 只做分组，重复消费会重复计数；事件级幂等 🚧 M7.5 P4                                                                          | 🚧                      |
| ingest            | 目标：字段白名单 → 二次脱敏 → 全字段截断 → kind 归一 → fingerprint。现状：schema 校验、字段投影、二次脱敏（mask + URL 剥 query，脱敏先于指纹）与 fingerprint 已实现；面包屑 512B、http 2KB 截断对齐 LIMITS，stack 总量 32KB 截断未覆盖 | ✅ 二次脱敏兜底；🚧 stack 总量截断 |
| 告警公式          | error_spike：近 15min 错误数 > max(20, 前 6h 均值×3)；perf_threshold：如 LCP P75 > 4000ms 持续 2 桶；minCount 低流量兜底                                                        | ✅                      |
| 告警防轰炸        | webhook 投递后 15min 冷却；投递失败不进冷却，下轮重试；fetch 5s 超时                                                                                                            | ✅                      |
| webhook SSRF 防护 | 双道：字面值 `net.BlockList`（私网/保留/环回段）+ 发送前 DNS 解析复核 + 重定向逐跳复核（`redirect: 'manual'`，≤3 跳）；残余 TOCTOU 窗口已在 server README 声明                  | ✅                      |
| 权限模型          | ManagementGuard 双通道（M7.5 P3）：dashboard 会话 cookie（HMAC 签名 7 天）或项目密钥（SourceMap CLI/CI，sha256 校验）；公开上报 key 仅用于 /report/batch 信封体 | ✅ P3 交付（公网部署仍须 HTTPS + 覆盖默认管理员/会话密钥） |

## 6. 已知边界声明

- fetch 自循环：XHR/fetch 双通道均识别 SDK 自身上报地址并跳过。✅
- 慢查询/物化视图仅 ClickHouse 形态有效；Memory 形态为简化实现。当前两种形态的行为/API 明细及错误重复计数尚不等价，修复任务见 CURRENT。
- fetch 响应采样对无 `Content-Length` 的文本响应有界读取（最多采 4096 字节即断开克隆流，出样截断 2048 字符），采集内存不随正文持续增长；业务对原响应的读取不受影响。
- 第三方 Cookie / 跨子域 trackerId 合并：未做。
- 其余开放风险与待办见 [tasks/CURRENT.md](./tasks/CURRENT.md)。
