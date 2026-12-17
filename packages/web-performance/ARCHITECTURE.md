# Web Performance 采集架构

> 本文档梳理 `packages/web-performance` 的采集逻辑：整体流程、核心指标的实现原理、采集基础设施。
> **配合源码 review 阅读**——每个结论都指向对应的源码位置。读文档 → 跳到代码看实现 → 回来对照。

---

## 1. 定位与边界

这个包是一个**纯采集引擎**：

- **职责**：把浏览器零散的性能数据源，统一采集 → 封装成指标 → 通过 `reportCallback` 交给业务。
- **边界**：它**不做网络上报**（发请求是 core / 业务的事）。采集引擎通过一个回调 [`reportCallback`](src/types.ts) 把数据吐出去，自己和 transport 解耦——这样能独立测试、独立复用。

入口是 [`WebVitals`](src/index.ts) 类，业务 `new WebVitals(config)` 即开始采集；`destroy()` 停止——实例内登记的监听 / 定时器 / observer 一并释放（[lib/lifecycle.ts](src/lib/lifecycle.ts)），之后可以新建实例。

---

## 2. 整体流程

```mermaid
flowchart TD
    Cfg["new WebVitals(config)<br/>生成 sessionId + reporter + store"]编排["index.ts 构造函数编排各指标"]
    编排 -->|"构造时立即"| Env["环境信息<br/>PageInfo / NetworkInfo / DeviceInfo"]
    编排 -->|"构造时立即"| CLS["initCLS"]
    编排 -->|"构造时立即"| LCP["initLCP"]
    编排 -->|"构造时立即"| CCP["initCCP（劫持 fetch/xhr）"]
    编排 -->|"构造时立即"| RT["initResourceTiming（hidden/unload 采慢资源）"]
    编排 -->|"pageshow 事件"| Paint["initFP / initFCP"]
    编排 -->|"load 完成"| Loaded["initNavigationTiming / initINP / initFPS"]
    编排 -->|"beforeunload / unload / onHidden<br/>（immediately=false）"| Batch["flush：跑定稿器 → drain 待报指标<br/>→ 批量 report（urgent 同步）"]

    Env & CLS & LCP & CCP & RT & Paint & Loaded --> Store[("MetricsStore<br/>中央指标仓库")]
    Store --> Reporter["createReporter<br/>普通=idle回调 / 紧急=同步"]
    Reporter --> CB["业务 reportCallback"]
```

**关键点**：不同指标的采集**时机不同**（见 [index.ts](src/index.ts) 编排）：

| 时机 | 指标 | 为什么这个时机 |
|---|---|---|
| 构造立即 | CLS / LCP / CCP / 环境信息 | 这些要尽早注册 observer / 劫持，否则漏采早期事件 |
| `pageshow` | FP / FCP | 绘制发生在 pageshow 后，注册早了也没数据 |
| `load` 完成 | NavigationTiming / INP / FPS | 加载完成后才有完整的瀑布 / 交互 / 稳定帧率 |
| 卸载/隐藏 | 批量 flush + RT 快照 | `immediately=false` 时每次隐藏/卸载 flush 一次：先跑定稿器（CLS / LCP / INP / LongTask / LoAF / FPS / RT 把终值入库），再 `drain()` 取走尚未上报的指标紧急上报——按指标记已报，来回切标签不重报，之后才采到的下次照报。RT 在此时 `getEntriesByType('resource')` 快照 |
| 路由切换（SPA） | 视图级指标按视图定稿 | 路由切换即视图边界：LCP / CLS / INP / LongTask / LoAF 把**当前视图**的定稿值交出来（带上这个视图的 `viewId`），一次非紧急 report；随后各指标从头累计。引擎对事件源的路由只订阅一次，需要路由通知的指标（CCP 结束首访期）在引擎内部登记、由它转发。同一个任务里的连续路由变更（重定向链）只算一次边界 |

---

## 3. 性能数据的三个来源

所有指标都在套这三个模板，理解了来源，后面全是填空：

| 来源 | 浏览器 API | 采什么 | 典型指标 |
|---|---|---|---|
| **Navigation Timing** | `performance.getEntriesByType('navigation')` | 页面加载各阶段时间点 | DNS / TCP / TTFB / DOM 解析 |
| **PerformanceObserver** | `new PerformanceObserver(...)` | 浏览器**主动推送**的性能条目 | LCP / FCP / CLS / INP |
| **Resource Timing** | `performance.getEntriesByType('resource')` | 每个资源的加载耗时 | RT（慢资源定位） |
| **运行时计算** | `requestAnimationFrame` / `navigator` / proxy | 浏览器不直接给、要自己算 | FPS、设备信息、CCP |

**第二类（PerformanceObserver）是核心**，也是最容易抄不懂的地方。

---

## 4. PerformanceObserver 指标的通用生命周期

FCP / LCP / CLS / INP 都套这个模式。以 LCP 为例走一遍：

```mermaid
flowchart LR
    O["observe(type, buffered:true)<br/>注册监听"] --> Push["浏览器持续推送 entry"]
    Push --> H{"entryHandler<br/>前台过滤 / 业务过滤"}
    H -->|"有效"| Upd["更新内部状态<br/>（取最大 / 累加 / 记 worst）"]
    Upd --> Push
    H -->|"无效"| Push
    Term["终止信号<br/>onHidden / 用户交互 / 路由切换"] --> Final["takeRecords 清缓冲<br/>+ disconnect（路由切换时不断开）"]
    Final --> M["封装 metrics{name,value,score}"]
    M --> S["store.set（记为待报）"]
    S --> R{"immediately?"}
    R -->|"是"| R1["report<br/>（hidden 触发的走 urgent 同步，其余 idle）"]
    R -->|"否"| R2["编排层 flush<br/>drain 待报指标 → report（urgent 同步）"]
```

五步里**非显而易见的决策**（这些是照抄学不到的，详见 [§5 基础设施](#5-采集基础设施lib)）：

1. `buffered: true`——脚本可能在加载后期才执行，开它才能拿到"observer 创建前已发生"的条目。
2. `firstHiddenTime` 过滤——后台标签页加载时浏览器节流，测得的值是假的，只采前台事件。
3. 终止时 `takeRecords()` + `disconnect()`——把缓冲区里还没回调的条目一次性取出来，防止丢数据。
4. `onHidden` 当终止点——LCP/CLS/INP 是持续型指标，没有自然完成时刻，用"页面隐藏"兜底。
   批量形态下指标**不自己监听** hidden，而是把定稿登记到 store（`addFinalizer`），由编排层 flush 先于取数统一执行：
   各自监听的话，与 flush 的先后取决于注册顺序（INP/FPS/FCP 晚于 flush 注册），关标签时 flush 先发快照、指标才定稿，终值随 rIC 一起丢。

---

## 5. 采集基础设施（lib/）

| 模块 | 作用 | 关键点 |
|---|---|---|
| [observe.ts](src/lib/observe.ts) | 封装 PerformanceObserver 注册 | 先查 `supportedEntryTypes`，开 `buffered: true` |
| [getFirstHiddenTime.ts](src/lib/getFirstHiddenTime.ts) | 记录页面首次变隐藏的时刻 | 用 getter 动态返回（初始 `Infinity`，隐藏后更新） |
| [onHidden.ts](src/lib/onHidden.ts) | 统一的"页面隐藏"监听 | 同时听 `visibilitychange` + `pagehide`（兼容） |
| [store.ts](src/lib/store.ts) | 指标中央仓库（Map）+ 批量 flush 的两件事 + 视图打标 | `set/get/has/getValues`；`addFinalizer/runFinalizers`（终值定稿，先于取数）；`drain`（取走待报指标并标记已报，批量上报用它而不是 `getValues()`）。`set` 在入库那一刻打上 store 当前的视图 id（`setViewId`，路由切换时更新；没有视图来源时不留键），`set(key, value, false)` 只更新快照、不进待报集合（视图结束时已经单独报过的指标） |
| [createReporter.ts](src/lib/createReporter.ts) | 把指标封装成 IReportData 交给业务 | **普通**走 `requestIdleCallback`（不阻塞主线程）；**紧急**(unload) 同步回调（否则页面销毁回调永不触发，数据全丢）。空闲交接期间的数据记在待交接队列里：页面首次隐藏时同步送齐，实例销毁时清掉 |
| [viewEnd.ts](src/lib/viewEnd.ts) | 路由切换时的视图收尾 | `collectViewEnds` 跑一遍视图级指标登记的收尾函数，把有数据的指标收成一批；`runIsolated` 保证单个收尾抛错就地隔离——它跑在宿主的路由流程里 |
| [selector.ts](src/lib/selector.ts) | Vitals 归因用的元素选择器 | id 优先，否则标签 + class（≤3 个），再否则 `:nth-child` 路径后缀（≤5 层、到 body 为止）；不取文本内容与属性值。全埋点点击（`packages/browser/src/selector.ts`）用同一条规则的另一份拷贝——本包的产物零运行时依赖、可以单独加载，所以不抽公共包；两份由 `test/browser/selector.test.ts` 锁一致 |
| [proxyHandler.ts](src/lib/proxyHandler.ts) | 劫持 fetch / xhr / history | CCP 用；fetch 的 resource 归一化为 url string（`normalizeResource`） |

---

## 6. 核心指标实现详解

每个指标讲：**定义 → 数据源 → 关键实现 → 终止/上报 → 坑**。

### 6.1 FP / FCP（首次绘制 / 首次内容绘制）

- **定义**：浏览器画出第一个像素 / 第一个 DOM 内容的时刻。
- **数据源**：`observe('paint')`（不支持时降级 `performance.getEntriesByName`）。
- **关键实现**：过滤 `entry.name === 'first-paint'` / `'first-contentful-paint'`，再用 `firstHiddenTime` 只采前台。
- **终止**：paint 是一次性事件，拿到即 `disconnect`。
- **代码**：[getFP.ts](src/metrics/getFP.ts) / [getFCP.ts](src/metrics/getFCP.ts)

### 6.2 LCP（最大内容绘制）

- **定义**：用户首次交互前，视口内最大元素（图/文本）的渲染时间。
- **数据源**：`observe('largest-contentful-paint')`。
- **关键实现**：每次推送都更新 `lcp.value`（浏览器只推"当前最大"），只接受前台事件。
- **终止**：`onHidden` **或** `click`/`keydown`（用户首次交互即定格——这是 LCP 定义的一部分）。
- **归因**（`detail`，与官方 web-vitals 的 attribution 同算法）：元素选择器（[selector.ts](src/lib/selector.ts)：id 优先，否则标签 + class（≤3 个），再否则 `:nth-child` 路径后缀（≤5 层、到 body 为止），不取文本内容与属性值）、资源 URL（去 query / hash）与三个子阶段——`resourceLoadDelay`（请求发起 − 页面激活）、`resourceLoadDuration`（请求 → 响应结束）、`elementRenderDelay`（响应结束 → 绘制）。文本类 LCP 没有资源阶段：前两个为 0。
- **SPA**：路由切换即视图边界——当前视图的候选定稿上报（带这个视图的 `viewId`），新视图重新开始采。
- **边界**（Chromium 131 实测）：用户首次输入之后 Chrome 不再产生 LCP 候选，新视图的内容不比此前页面上最大的内容更大时也没有候选。所以「新视图一个 LCP」只对没有输入的导航成立；其余情况新视图没有 LCP，不上报也不造数。
- **坑**：页面秒卸载 / 后台加载时可能没采到 entry，旧实现用 `{}` 初始化 → `startTime` 为 `undefined` → **上报 NaN**。现已改 `undefined` 初始 + guard（[getLCP.ts](src/metrics/getLCP.ts)）。旧实现还用 `store.has` 终身只取首次值——SPA 的第二个视图起 LCP 永远是第一个视图的。

### 6.3 CLS（累积布局偏移）—— session-window 算法

- **定义**：页面生命周期内最严重的一次"布局不稳定期"。
- **数据源**：`observe('layout-shift')`，排除 `hadRecentInput`（用户输入引起的位移是预期行为）。
- **关键实现（session-window）**：
  - 两次位移间隔 **<1s** 且窗口跨度 **<5s** → 归入同一窗口（累加）。
  - 否则开新窗口。
  - **CLS = 所有窗口里累计值最大的那个**（不是全生命周期累加）。
- **终止**：`onHidden`；SPA 路由切换时按视图定稿上报，累加器从头开始（新视图的 CLS 不带上一个视图的位移）。
- **归因**（`detail`）：最大窗口里最大的一次偏移——元素选择器、偏移值与发生时刻。没有位移时不带归因键。
- **坑**：encode 旧实现是全量累加——页面停留越久 CLS 越大（无界计数器），两次无关抖动被叠加。2021 官方改为 session-window。实现抽成纯状态机 `createClsAccumulator`（[getCLS.ts](src/metrics/getCLS.ts)），单测在 [cls.test.ts](../../test/web-performance/cls.test.ts)。

### 6.4 INP（交互到下一帧）

- **定义**：页面生命周期内用户交互（点击/按键/触摸）的"输入→下一帧绘制"全链路延迟。
- **数据源**：`observe('event')`，用 `interactionId` 过滤出真正的交互。
- **关键实现**：按 `interactionId` 聚合（一次交互的多条 event entry 取组内最大 duration），
  终值计算在 `lib/computeINP.ts`：交互数 ≤ 50 取 worst，> 50 取 P98（对齐官方 web-vitals，
  过滤 GC/IO 系统抖动噪声）。纯函数实现，脱离浏览器可单测。
- **终止**：`onHidden`；SPA 路由切换时按视图定稿上报，交互从头累计。触发导航的那次交互记在新视图名下——它的 event entry 要到下一次绘制之后才派发，耗时到新视图首帧绘制为止，软导航规范也把导航起点定在这次交互。
- **归因**（与数值主值 `duration` 平级）：被选中的那次交互的事件名、目标选择器、`targetCls`，以及三阶段耗时 `inputDelay` / `processingTime` / `presentationDelay` 与发生时刻 `startTime`。一次交互有多条 entry 时取 `duration` 最大的那条。
- **历坑**：encode 旧实现取全局 worst 且不按 interactionId 聚合——长会话被尾部噪声带偏。
  现已对齐官方（聚合 + P98）；本节早期版本描述的「有意保留 worst 简化」已过时。
- **背景**：INP 于 2024-03-12 取代 FID 成为 Core Web Vital。FID 只测首次输入，INP 覆盖所有交互。
- **代码**：[getINP.ts](src/metrics/getINP.ts)

### 6.5 LongTask 与 LoAF（长任务 / 长帧脚本归因）

- **LongTask**：`observe('longtask')`，主值是长任务次数，`detail` 带总时长 / worst / 三档计数（50-100 / 100-200 / ≥200ms）/ Top-N 样本。`longtask` 条目只有容器级 `attribution`，回答不了「哪段脚本」。
- **LoAF**（`long-animation-frame`，D-03）：条目的 `scripts` 字段对齐 `PerformanceScriptTiming`（`invoker` / `invokerType` / `sourceURL` / `sourceFunctionName` / `sourceCharPosition` / `duration` / `forcedStyleAndLayoutDuration` / `pauseDuration`）。主值是长帧次数，`detail` 带总时长 / 总阻塞 / worst 与 `top`——跨帧按脚本耗时降序的最慢 10 条样本，每条带上所在帧的起点与耗时。门面形态下 core 把 `top` 拆成逐脚本的 `long-frame-script` 行。
- **分工**：三档计数全量留在 long-task 上（基线不变），LoAF 只加脚本归因；浏览器不支持 LoAF 时什么都不装。
- **SPA**：两者都在路由切换时按视图定稿后从头累计。
- **边界**：归因需要真实的脚本地址——`file://` 页面或内联脚本上 `scripts` 可能为空；帧没超过 50ms 没有条目。
- **代码**：[getLongTask.ts](src/metrics/getLongTask.ts) / [getLongFrame.ts](src/metrics/getLongFrame.ts)，累加器 [longTaskAccumulator.ts](src/lib/longTaskAccumulator.ts) / [longFrameAccumulator.ts](src/lib/longFrameAccumulator.ts)。

### 6.6 FPS（帧率）—— 运行时计算

- **定义**：浏览器每秒重绘的帧数。
- **数据源**：`requestAnimationFrame` 计数（不是 PerformanceObserver）。
- **关键实现**：每满 1s 结算一次 `frame / 实际秒数`，采 `logFpsCount` 次取平均。
- **坑（均已修）**：
  - 计时必须用 `performance.now()`（单调高精度），旧用 `Date.now()` 有时钟跳变风险。
  - 后台 tab 时 rAF 被暂停 → 采不满样本 → Promise 永久 pending。现由 `initFPS` 在隐藏时同步结算：采样器自己不监听 `visibilitychange`，否则会晚于编排层 flush 的 window 捕获监听，值赶不上取数。
  - 一帧都没采到时结算结果是 `undefined`，不记 0——0 会被当成「掉帧到 0」写进库。
  - 停止条件 `>= count`（修了 off-by-one）。
- **代码**：[createFpsSampler.ts](src/lib/createFpsSampler.ts)

### 6.7 CCP（自定义内容绘制）—— 业务可用首屏

这不是标准 Web Vital，是自定义指标：浏览器说"内容画出来了"(FCP/LCP)，但业务数据没回来——**用户真正能用的那一刻**是何时？

派生两个指标：
- **ACT**（api-complete-time）：关键远程 API 全部完成的时刻。
- **CCP**：`max(ACT 完成, 首屏图片加载完成)`。

> 资源流（RL）已从此处剥离，独立为 RT 指标（见 [§6.9](#69-rtresource-timing--慢资源定位)）——resource timing 是通用诊断能力，不属于自定义首屏。

```mermaid
flowchart TD
    PX["proxyXhr / proxyFetch<br/>劫持每个请求"] --> Before["before: remotePath → remoteQueue"]
    PX --> After["after(loadend): → completeQueue"]
    After --> Check{"关键 API 全完成?<br/>isIncludeArr(queue, complete)"}
    Check -->|"是"| ACT["记 ACT = performance.now()"]
    ACT --> Img["computeCCP<br/>等所有未加载完的 img load/error"]
    Img --> CCPv["CCP = max(ACT, 图片完成)"]
    ACT & CCPv --> Rep["reportMetrics<br/>（unload / hidden / pageChange / 30s 兜底）<br/>urgent 同步"]
```

- **机制**：[proxyHandler](src/lib/proxyHandler.ts) 劫持 fetch/xhr，每个请求 before 入 `remoteQueue`、after 入 `completeQueue`；队列匹配后记 ACT，再等首屏 `<img>` 全部 load → CCP。
- **apiConfig**：可配置每个路由要等哪些 API；不配则等所有请求。
- **坑（部分已修）**：
  - ✅ fetch 的 resource 是 Request 对象时归一化为 url（`normalizeResource`），否则 `getApiPath` 崩。
  - ✅ fetch reject 也调 afterHandler（失败请求也算结束，否则 ACT 永远等不到）。
  - ✅ reportMetrics 用 urgent 同步上报（卸载不丢）。
  - ✅ `remoteQueue`/`isDone`/`reportLock` 是 `initCCP` 内的局部状态（旧实现是模块级单例，多实例互串）。
  - ✅ 路由通知经引擎转发（引擎对事件源只订阅一次，`initCCP` 把「结束首访期并上报」登记进去）；独立使用、没有事件源时走自己的 history 监听。
- **代码**：[getCCP.ts](src/metrics/getCCP.ts)

### 6.8 Navigation Timing（加载瀑布）

- **定义**：页面加载各阶段的耗时分解。
- **数据源**：`observe('navigation')` → 降级 `getEntriesByType('navigation')` → 降级 `performance.timing`。
- **关键实现**：把相邻时间点相减得到各阶段（见 [getNavigationTiming.ts](src/metrics/getNavigationTiming.ts) 顶部注释的瀑布公式）：
  ```
  dnsLookup      = domainLookupEnd   - domainLookupStart
  ttfb           = responseStart     - requestStart
  contentDownload= responseEnd       - responseStart
  domParse       = domInteractive    - responseEnd
  pageLoad       = loadEventStart    - fetchStart
  ...（共 11 个阶段）
  ```

### 6.9 RT（Resource Timing）—— 慢资源定位

- **定义**：定位加载期哪些资源文件慢、各自慢在哪个阶段（不是标准 Web Vital，是诊断能力，回答"是什么慢"的第一块拼图）。
- **数据源**：`performance.getEntriesByType('resource')`（每个资源自带 DNS/连接/TTFB/下载时间点）。
- **判定**：单个资源 `duration >= resourceThreshold`（默认 300ms，**可配**）即视为慢，进入 `slowTop`。不依赖 DNS/网络判定——DNS 是 NavigationTiming 页面级独立采（[§6.8](#68-navigation-timing加载瀑布)），网络仅作快照上下文。
- **数据结构**：每个慢资源带 `stages`（dnsLookup/connection/ssl/ttfb/download 拆解，**跨域无 TAO 时为 null**）、`transferSize`、`initiatorType`、`url`（脱敏去 query/hash）+ 会话 `network` 快照。
- **采集时机**：`hidden/unload` 时 `getEntriesByType('resource')` 快照（entry 累积不清，一次性覆盖整会话），筛 Top-N。立即形态 urgent 同步上报；批量形态入 store，由编排层 flush 取走。
- **跨域处理**：无 `Timing-Allow-Origin` 时阶段时间点全为 0，`stages=null` 只留可信的 `duration`（避免把"拿不到"误读为"很快"）。
- **配置**：`resourceThreshold`（默认 300）、`resourceTopN`（默认 10）。
- **边界**：`downlink`/`effectiveType` 是浏览器对整体下行的估算，network 快照只作参考、不参与判定。
- **代码**：[getResourceTiming.ts](src/metrics/getResourceTiming.ts)，单测在 [getResourceTiming.test.ts](src/getResourceTiming.test.ts)。

---

## 7. 上报时机

两种策略（由 `config.immediately` 控制）：

| 策略 | 行为 | 适用 |
|---|---|---|
| `immediately=true` | 每个指标采到就 report（走 idle 回调）；hidden 才定稿的指标（CLS / LCP / INP / LongTask / LoAF / FPS / RT）在隐藏时 **urgent 同步**上报终值，各报一次。路由切换时视图级指标（CLS / LCP / INP / LongTask / LoAF）按视图定稿，一次非紧急 report | 实时观察 |
| `immediately=false` | 攒在 store。每次隐藏/卸载 flush 一次：跑定稿器 → `drain()` 取走尚未上报的指标 → 批量 report（urgent 同步）。按指标记已报：来回切标签不重报，首次 flush 之后才采到的（自定义 mark、后台加载完的 NT）下次照报。路由切换时视图级指标同样按视图定稿、一次非紧急 report（不进待报集合） | 省请求（默认） |

**卸载上报必须 `urgent`**（同步）：`requestIdleCallback` 在页面销毁后不执行，批量数据会整批丢失。见 [createReporter.ts](src/lib/createReporter.ts) 的 urgent 分流。

**非紧急上报的交接不能只在回调闭包里**：路由切换时视图级指标的定稿上报是非紧急的（走 idle 回调，不拖慢宿主的路由流程），而路由切换之后马上关标签是常见操作。上报器把已交给空闲回调、尚未送达的上报记在待交接队列里，页面首次隐藏时同步送齐；实例销毁时清掉（之后不再有任何上报）。只靠闭包的话，回调触发之前页面一隐藏，这批数据就没了。

**SPA 软导航的视图边界**：每个指标在定稿 / 采集时刻打上当时的路由视图（`IMetrics.viewId`，视图来源由接入方经 `getViewId` 提供；不提供则不留键）。LCP / CLS / INP / LongTask / LoAF 在路由切换时把当前视图的值交出来、从头累计，收齐后一次非紧急 report；其余指标（NT / FCP / FPS / RT / 环境信息 / 自定义 mark）在采到时打标，离场 flush 取走。于是一次离场 flush 的待报集合里可能混着几个视图的指标——按 `viewId` 分组是集成方的事（门面按它拆成多个性能事件，见 §9）。新视图的 id 在路由回调之后的微任务里读取：路由总线上的订阅方可能还没把 viewId 更新过去，不能依赖订阅顺序。

为什么批量形态的指标不各自监听 hidden：它们与编排层 flush 的先后取决于注册顺序（INP / FPS / FCP 在 `afterLoad` / `setTimeout` 里才注册，晚于 flush 的监听）。关标签时 flush 先发快照、INP 才定稿，终值再走 rIC 就整个丢掉。现在终值定稿统一登记在 store 上，flush 保证「先定稿、后取数」。

### reportCallback 的传输要求（集成契约）

urgent 同步回调只保证「数据同步交到 reportCallback」，**不负责把请求发出去**。卸载时丢不丢数据，取决于集成方在 reportCallback 里用什么 transport：

- ❌ 裸 `fetch` / `XMLHttpRequest`：异步请求，页面卸载时来不及发出 → 丢数据
- ✅ beacon-aware transport（如 core 的 `transportData.send`）：core 已监听 `pagehide` / `visibilitychange`，unload 时自动切 `navigator.sendBeacon`（浏览器保证发出）

所以 web-performance **不自己实现 beacon**（会重复 core、打破"采集引擎不耦合网络"的边界）。集成时把 reportCallback 接到 core.send：

```ts
new WebVitals({
  reportCallback: (data) => coreTransport.send(data), // 走 core 的 beacon-aware send
  immediately: false,
})
```

> 脱离 core 独立使用时，reportCallback 在卸载时机务必用 `navigator.sendBeacon`，否则 unload 数据丢失。

reportCallback 抛错时两条路径（urgent 同步、rIC 空闲）都就地隔离并 `console.error`：它们的调用方分别是页面离场监听器和浏览器的空闲回调，异常逃逸出去就是宿主的 uncaught error。

---

## 8. 关键设计决策与已知边界

| 决策 | 理由 |
|---|---|
| 采集引擎不耦合网络 | 只通过 reportCallback 吐数据，可独立测试/复用 |
| `reportCallback` 走 idle | 监控 SDK 不能拖慢被监控页面 |
| 空闲交接记队列、隐藏时同步送齐 | 交接期间数据只在回调闭包里的话，回调触发前页面隐藏就丢了（路由切换后马上关标签是常见操作） |
| 路由切换即视图边界 | 指标只在页面隐藏时才交出去、信封的 viewId 又是组装时刻取的——一个 SPA 会话的全部性能数据会记在最后一个路由名下。视图级指标按视图定稿、定稿时刻打标 |
| 引擎对事件源的路由只订阅一次 | 事件总线对同 id 的重复订阅是拒绝不是替换；各指标自己订阅的话，多一个订阅方就有一个被静默丢掉。需要路由通知的指标在引擎内部登记、由它转发 |
| 归因选择器不取文本与属性值 | href / data-* 里常带业务数据，归因字段默认就得是隐私安全的；只取标签、id、class、兄弟序号 |
| LoAF 只留最慢的脚本样本 | 帧级计数全量，脚本归因带 URL 与函数名，全量留会让 detail 失控；「谁最慢」看最慢的几条就够 |
| 卸载走 urgent 同步 | idle 在页面销毁后不执行，会丢数据 |
| CLS 用 session-window | 对齐 2021 官方定义，旧累加是无界计数器 |
| INP 聚合 + P98 | 已对齐官方 web-vitals 语义 |
| 实例资源经 lifecycle 登记 | 监听 / 定时器 / observer 归属「最近一次开始构造的实例」，`destroy()` 一次释放；同一时刻只支持一个活着的实例（门面同一时刻只建一个）。独立形态自带的 xhr / fetch / history 代理每页只装一次、不还原，调用时取当前实例的回调，没有活着的实例就直通（[lib/proxyHandler.ts](src/lib/proxyHandler.ts)） |
| RT 从 CCP 剥离独立 | resource timing 是通用诊断能力，不属于自定义首屏 |
| RT 阈值可配 | "多慢算慢"无官方规范，业务自定（默认 300ms） |

**卸载可靠性 = 集成契约，不是采集引擎的活**：urgent 同步回调只保证数据同步交到 reportCallback；真正发出请求的可靠性取决于集成方接的 transport。core 已有 `sendBeacon`（unload 自动切换），把 reportCallback 接 `core.send` 即可靠——web-performance 不重复实现 beacon，保住"不耦合网络"的边界。详见 §7「reportCallback 的传输要求」。

---

## 9. 门面集成与应用层定位

web-performance 是**端侧采集层**的独立引擎，不直接给业务方。业务方通过**应用层门面**（`@simple-monitor/web`）消费它——这是 SDK 分层架构（基础层 utils/types → 核心层 core → 端侧采集层 → 门面聚合层 web）的既定设计。

### 门面暴露能力的两种模式

门面集中导出所有能力，但按能力形态分两种暴露方式：

| 模式 | 能力 | 门面怎么做 | 业务方怎么用 |
|---|---|---|---|
| **配置驱动**（自动采集） | browser（错误/HTTP）、**web-performance** | 进 `init({...})`，门面内部启动采集器 | `init({ performance: true })` |
| **API 导出**（框架专属） | vue（插件）、react（组件/函数） | 门面 `re-export` API | `app.use(MonitorVue)` / `<ErrorBoundary>` |

**web-performance 属配置驱动**——业务方不该直接 `new WebVitals`，而是 `init({ performance: true })`，由门面 init 内部启动；门面 `destroy()` 时销毁：

```ts
// packages/web/src/index.ts 内部
initBrowser(options, client) // 错误/HTTP/面包屑
engine = new WebVitals({
  // 性能（配置驱动）
  eventSource: client 的事件总线, // 只订阅，不打补丁（ADR-3）；路由只订阅一次
  getViewId: () => client.viewId, // 视图来源：指标在定稿 / 采集时刻打上路由视图
  reportCallback: (reportData) => {
    // 一批指标可能来自几个视图（SPA 路由切换之后）：按 viewId 拆成几个性能事件
    for (const perf of toPerformanceReports(reportData)) client.send(perf)
  }, // 接 core 的 beacon-aware send
  resourceThreshold: options.resourceThreshold,
  resourceTopN: options.resourceTopN,
})

destroy() {
  // 停止全部监控，之后可重新 init
  解绑 browser 采集 → engine.destroy() → client.destroy()
}
```

vue/react 则属 **API 导出**——走子路径 `@simple-monitor/web/vue` / `@simple-monitor/web/react`，业务方 `import` 后接入框架（`app.use()` / 包裹组件），init 没法替业务方做这步。

### 现状

- web 门面 `init` 已集成 web-performance：`performance` 默认开，`performance: false` 关闭；性能数据经 `toPerformanceReports` 按视图拆分后转成 core 的 `PerformanceReportData`（事件级 `viewId`），走 `client.send`。
- vue / react 适配经子路径转出，主入口零框架依赖。
- 门面 `destroy()` 会销毁引擎实例；门面同一时刻只持有一个引擎，重新 init 时新建。

> 即：采集引擎（采集逻辑 + reportCallback 契约 + 单测）与它接进门面的部分都已落地；引擎自身不做网络上报、不耦合框架，这两条边界不变。
