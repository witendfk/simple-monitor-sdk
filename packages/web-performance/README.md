# @simple-monitor/web-performance

Web 性能采集引擎（独立）。采集 Web Vitals（FP/FCP/LCP/CLS/INP/FPS/CCP/NavigationTiming）+ LongTask / LoAF + RT 慢资源定位，通过 `reportCallback` 把数据交给业务或 core transport。

## 安装

```bash
npm i @simple-monitor/web-performance
```

> 通常通过门面包 `@simple-monitor/web` 的 init 自动集成，不单独使用。

## 用法

```ts
import { WebVitals } from '@simple-monitor/web-performance'

const engine = new WebVitals({
  reportCallback: (reportData) => {
    // reportData: { sessionId, appId, version, data: IMetrics, timestamp }
    console.log(reportData)
  },
  immediately: false,       // false: 隐藏/卸载时批量上报（每次只报尚未上报的指标）；true: 采到即报
  resourceThreshold: 300,   // 慢资源阈值 ms
  resourceTopN: 10,
})

// 要停止时：
engine.destroy() // 摘监听、取消定时器、断开 observer；此后不再上报。重新采集就 new 一个新实例
```

### SPA 路由归因

引擎自己不打路由补丁。要按视图归因，把路由事件源和当前视图的取值器交给它：

```ts
const engine = new WebVitals({
  // …
  eventSource: {
    onRequest(complete) {
      /* 每个业务请求结束时回调一次 url */
    },
    onRoute(cb) {
      /* pushState / replaceState / hashchange / popstate 归一后回调 cb；引擎只订阅一次 */
    },
  },
  getViewId: () => currentRoute, // 指标在定稿 / 采集时刻打上它的返回值（IMetrics.viewId）
})
```

路由切换即视图边界：LCP / CLS / INP / LongTask / LoAF 把当前视图的定稿值交出来（带这个视图的 `viewId`），再从头累计；其余指标在采到时打标。一次上报里可能混着几个视图的指标，接入方按 `viewId` 分组（门面的 `toPerformanceReports` 就是这么做的）。不传 `getViewId` 时指标不带 `viewId`，其余行为不变。

**边界**（Chromium 131 实测）：用户首次输入之后 Chrome 不再产生 LCP 候选；新视图的内容不比此前页面上最大的内容更大时也没有候选。所以「新视图一个 LCP」只对没有输入的导航成立，其余情况新视图没有 LCP——不上报，也不造数。

## 采集的指标

| 指标 | 说明 |
|---|---|
| FP / FCP | 首次绘制 / 首次内容绘制 |
| LCP | 最大内容绘制（交互/隐藏定格）。`detail`：元素选择器、资源 URL（去 query / hash）、三个子阶段 `resourceLoadDelay` / `resourceLoadDuration` / `elementRenderDelay` |
| CLS | 累积布局偏移（session-window 算法，对齐 2021 官方）。`detail`：最大窗口里最大的一次偏移——元素选择器、偏移值、时刻 |
| INP | 交互到下一帧（≤50 取最大 / >50 取 P98）。归因字段与 `duration` 平级：事件名、目标选择器、`inputDelay` / `processingTime` / `presentationDelay` |
| LongTask | 长任务次数；`detail`：总时长 / worst / 三档计数（50-100 / 100-200 / ≥200ms）/ Top-N |
| LoAF | 长帧脚本归因（`long-animation-frame`，浏览器不支持时不采）。主值是长帧次数；`detail.top` 是最慢的 10 条脚本样本，字段对齐 `PerformanceScriptTiming`（`invoker` / `sourceURL` / `sourceFunctionName` / `sourceCharPosition` / `duration` …） |
| FPS | 帧率（rAF 采样） |
| CCP | 自定义内容绘制（业务首屏：关键 API + 图片完成） |
| RT | 慢资源定位（duration ≥ 阈值 + 阶段拆解 + 跨域处理） |
| NavigationTiming | 加载瀑布（DNS / TCP / SSL / TTFB / DOM） |

归因用的元素选择器只取标签、id、class 与 `:nth-child` 路径（≤5 层、≤128 字符），不取文本内容与属性值。LoAF 的脚本归因需要真实的脚本地址：`file://` 页面或内联脚本上 `scripts` 可能为空；帧没超过 50ms 没有条目。

## 架构

详见 [ARCHITECTURE.md](./ARCHITECTURE.md) —— 整体流程图 + 各指标实现原理 + 采集基础设施 + 门面集成契约。

## 集成契约（重要）

`reportCallback` 必须接 **beacon-aware transport**（如 core `transportData.send`），否则卸载时丢数据。门面包 `@simple-monitor/web` 已正确集成（性能走统一 core transport）。非紧急上报走空闲回调，回调触发之前页面隐藏时由引擎同步送达一次（数据不丢）；实例销毁后不再有任何上报。

## API

### `WebVitals`
采集类，构造即开始采集。`destroy()` 停止采集：实例内登记的监听、定时器、PerformanceObserver 随实例释放（见 [`lib/lifecycle.ts`](./src/lib/lifecycle.ts)），此后不再上报；要重新采集就新建实例。「页面首次隐藏时间」是页面级事实，它的监听不随实例销毁。独立使用（不注入 `eventSource`）时引擎自带 xhr / fetch / history 代理：同样每页只装一次、不还原，`destroy()` 后直通。

构造选项里与路由归因有关的两个：`eventSource`（请求 / 路由事件源）与 `getViewId`（当前视图的取值器；取值抛错按「没有视图」处理）。

### `customContentfulPaint(): void`
触发自定义首屏事件（SPA 适配）。

### `setStartMark(name) / setEndMark(name) / clearMark(name)`
自定义性能打点（mark / measure）。

### `getCurrentMetrics(): IMetricsObj`
获取当前所有已采集指标（含已上报的；批量上报内部用 `drain()` 只取未报的）。接入了视图来源时每个指标带 `viewId`。
