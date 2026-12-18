# Simple Monitor SDK

> 轻量级、模块化的前端监控 SDK（浏览器 + Vue + React）

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

## 简介

Simple Monitor SDK 是一个轻量级、模块化的前端监控方案，提供**错误追踪**、**性能监控**、**用户行为（面包屑）**与**框架错误捕获**。门面包 `@simple-monitor/web` 一个 `init()` 启用全部能力。

### 特性

- **🐛 错误追踪** — JS 异常 / Promise / HTTP（xhr+fetch）/ 资源加载错误，自动捕获 + 去重
- **📊 性能监控** — Web Vitals（FP/FCP/LCP/CLS/INP）+ FPS + 加载瀑布 + **RT 慢资源定位**
- **🔖 用户行为** — 面包屑（HTTP / 点击 / 路由 / console），随错误上报
- **🧩 框架适配** — Vue（Vue2/Vue3 双兼容）/ React（开箱即用 ErrorBoundary）
- **⚡ 离场发送** — 页面卸载自动切 `sendBeacon`；浏览器拒绝或网络失败时仍可能丢失数据
- **📦 模块化** — 分层（基础/核心/端侧/门面），可按需引入子包

## 快速开始

### 安装

```bash
npm i @simple-monitor/web
# 或 yarn add / pnpm add @simple-monitor/web
```

### 基础用法（一个 init 启用全部）

```ts
import { init } from '@simple-monitor/web'

init({
  dsn: 'https://up.example.com/report',
  apikey: 'your-apikey',
})
```

自动启用：错误 / HTTP / Promise / 资源采集 + 性能采集 + 卸载 sendBeacon。

### 按需引入（只装你要的，不拉全量）

SDK 分层模块化，可只装需要的子包，不必引入门面：

**只做性能采集**（不拉 vue / react / browser）：

```ts
import { WebVitals } from '@simple-monitor/web-performance'  // 独立引擎，仅依赖 types/utils

new WebVitals({
  reportCallback: (data) => {
    // 性能指标交给你，自己发到服务（卸载务必用 sendBeacon 防丢）
    navigator.sendBeacon('/your-perf-endpoint', JSON.stringify(data))
  },
  resourceThreshold: 300,  // 慢资源阈值 ms
})
```

| 场景 | 装哪个 | 说明 |
|---|---|---|
| 全部能力 | `@simple-monitor/web` | 门面，一个 `init()` |
| 只性能 | `@simple-monitor/web-performance` | 独立引擎，`reportCallback` 自己接 |
| 只错误采集 | `@simple-monitor/browser` | 浏览器 8 采集器 |
| 只框架错误 | `@simple-monitor/vue` / `@simple-monitor/react` | 配合 core |
| SDK 异步加载 | `@simple-monitor/web` 的 `web/loader` 子路径 | 先 `precollect()` 接住 init 之前的错误 |

> 门面 `web` = 方便（全量一个 init）；单独子包 = 按需（体积小、自己编排）。详见各 `packages/*/README.md`。

### 框架错误捕获

```ts
import { MonitorVue } from '@simple-monitor/web/vue'
import { ErrorBoundary } from '@simple-monitor/web/react'

// Vue（Vue3 / Vue2 通用）
app.use(MonitorVue)

// React
<ErrorBoundary fallback={<div>出错了</div>}>
  <App />
</ErrorBoundary>
```

### 异步加载：先接住 init 之前的错误

脚本异步加载 / 懒加载时，`init()` 之前的错误没人接。在入口最前面调一次 `precollect()`——单独入口，不拉 SDK 主体：

```ts
import { precollect } from '@simple-monitor/web/loader'

precollect() // 只挂 error / unhandledrejection，不上报

// …SDK 加载之后
init({ dsn, apikey }) // 这段时间的错误按发生时刻补报
```

详见 [`packages/web/README.md`](./packages/web/README.md)。

## 采集的能力

### 错误追踪（自动）

| 类型 | 触发 | 上报 |
|---|---|---|
| JS 异常 | `window.onerror` | `JAVASCRIPT_ERROR` |
| Promise | `unhandledrejection` | `PROMISE_ERROR` |
| HTTP | xhr / fetch 包装 | `FETCH_ERROR`（5xx / status 0；2xx 只进面包屑） |
| 资源 | img/script/link `error` | `RESOURCE_ERROR` |

同错误自动去重（`maxDuplicateCount`，默认 2 次）：JS 错误按「message + 出错位置」算同一个错误，手动日志按「tag + message」算。SDK 自身上报地址在 XHR/fetch 双通道均被识别并跳过（防自循环）。

事件产生了却没有发出去的（去重超限、被过滤、采样未命中、离线缓存淘汰、服务端拒收等）按「事件类别 × 原因」计数，随下一个信封上报；生效的三个采样率随每个信封上报。每条错误带 `mechanism`（怎么被捕获的）与 `handled`（业务有没有处理它）。字段定义见 [SPEC §3](./docs/SPEC.md)。

### 性能监控（默认开）

| 指标 | 说明 |
|---|---|
| FP / FCP | 首次绘制 / 首次内容绘制 |
| LCP | 最大内容绘制 |
| CLS | 累积布局偏移（session-window 算法，对齐 2021 官方） |
| INP | 交互到下一帧（取代已废弃的 FID） |
| FPS | 帧率 |
| CCP | 自定义首屏（业务可用时刻：关键 API + 图片完成） |
| RT | **慢资源定位**（duration ≥ 阈值 + 阶段拆解 + 跨域处理） |
| NavigationTiming | 加载瀑布（DNS / TCP / SSL / TTFB / DOM） |

性能数据走统一 core transport（`eventType:performance`），卸载时尝试 sendBeacon。离线缓存重放确认服务端 2xx 才删除、失败保留待重试（缓存上限 50 条/3 天过期兜底）。

### 用户行为（面包屑，自动）

HTTP / 点击 / 路由 / console 自动入栈，随错误一起上报，便于还原出错现场。

## 配置选项

| 选项 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `dsn` | `string` | *必需* | 错误上报地址 |
| `apikey` | `string` | — | 错误上报鉴权 key |
| `trackDsn` | `string` | — | 埋点/性能上报地址（性能走此） |
| `performance` | `boolean` | `true` | 性能采集开关 |
| `resourceThreshold` | `number` | `300` | 慢资源判定阈值（ms） |
| `resourceTopN` | `number` | `10` | 慢资源 Top-N |
| `maxBreadcrumbs` | `number` | — | 面包屑最大条数 |
| `maxDuplicateCount` | `number` | `2` | 同错误去重阈值 |
| `sampleRate` | `number` | `1` | 性能采样率 0~1（逐事件）；传 `NaN` / `Infinity` 视为非法，忽略并报错 |
| `trackSampleRate` | `number` | `1` | 行为域采样率（按会话） |
| `apiSampleRate` | `number` | `0.1` | 成功请求明细采样率（按会话） |
| `silentXxx` | `boolean` | — | 静默各类采集（`silentError`/`silentXhr`/`silentFetch`/`silentConsole`/`silentDom`/`silentHistory`/`silentUnhandledrejection`/`silentVue`） |
| `disabled` | `boolean` | `false` | 完全关闭上报（采集器仍装载） |
| `transportOptions` | `{ headers?, withCredentials? }` | — | 自定义请求头（对象，或每次发送前求值的函数）与跨域凭证；beacon 带不了请求头，配了之后离场发送改走 keepalive 请求 |
| `runtime` | `RuntimeAdapter` | 浏览器实现 | 替换 SDK 对宿主环境的依赖（发请求 / 离场发送 / 离线存储 / 生命周期信号），小程序、Web Worker 这类没有 `window` 全套全局的环境用；见 [core README](./packages/core/README.md) |
| `rewriteFrames` / `inAppInclude` / `inAppExclude` | — | 缺省表 | 堆栈每一帧带 `inApp`（是不是业务代码），SDK 去重与服务端分组都按第一个业务帧定位；`rewriteFrames` 改写帧地址以对上 SourceMap；见 [core README](./packages/core/README.md) |

完整类型见 `@simple-monitor/types` 的 `InitOptions`。高级 hook（`beforeDataReport`/`configReportXhr`/`backTrackerId` 等）见各子包 README。

## 包结构（分层架构）

```
基础层   types / utils / shared          类型 / 工具 / 共享常量
核心层   core                             transport / breadcrumb / errorId / 事件总线（框架无关）
端侧采集 browser / web-performance       浏览器采集 / 性能采集
         vue / react                     框架错误捕获
门面层   web                              聚合 init（业务入口）
```

各子包说明见 `packages/*/README.md`：

- [`@simple-monitor/web`](./packages/web) — 门面，业务入口
- [`@simple-monitor/browser`](./packages/browser) — 浏览器采集
- [`@simple-monitor/web-performance`](./packages/web-performance) — 性能采集（[架构文档](./packages/web-performance/ARCHITECTURE.md)）
- [`@simple-monitor/vue`](./packages/vue) / [`@simple-monitor/react`](./packages/react) — 框架适配
- [`@simple-monitor/core`](./packages/core) — 核心引擎

## 开发

```bash
pnpm install       # 安装（Node >= 16, pnpm >= 8）
pnpm build         # 构建所有包（ESM + CJS）
pnpm test          # 单元测试（vitest）
pnpm typecheck     # 类型检查
```

> 文档体系：[PRD](./docs/PRD.md)（需求）→ [SPEC](./docs/SPEC.md)（契约）→ [ARCHITECTURE](./docs/ARCHITECTURE.md)（架构）→ [DESIGN](./docs/DESIGN.md)（ADR 决策）→ [CURRENT](./docs/tasks/CURRENT.md)（进度与待办）；历史问题台账见 [LEDGER](./docs/tasks/LEDGER.md)。

## License

[MIT](./LICENSE)
