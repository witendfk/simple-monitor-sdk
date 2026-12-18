# SDK 最佳实践清单（tasks/SDK-BEST-PRACTICE）

> 创建: 2026-12-15 ｜ 父文档: [CURRENT](./CURRENT.md) ｜ 修复流程: [ARCHITECTURE §7.3](../ARCHITECTURE.md)
>
> 状态说明：`[ ]` 待开始 ｜ `[~]` 进行中 ｜ `[x]` 已完成（勾销时回填实测结果）｜ `[-]` 搁置/取消
>
> **范围决定（2026-12-15）**：看板砍掉，只做 SDK，按最佳实践做满。本文是 SDK 工作的唯一清单：差距在哪、每条怎么验、按什么顺序做。
>
> **怎么用**：认领一条 → 照 §4 的脚手架写出该条的**失败用例**（§5、§6 每条都给了「输入 → 断言」）→ 修到用例转绿 → 全门禁绿 → 勾销并回填结果。

## 1. 标尺与证据等级

监控 SDK 的「最佳实践」用五条不变量衡量，不用功能清单：

| 不变量       | 含义                                                     |
| ------------ | -------------------------------------------------------- |
| 数据不丢     | init 之后发生的事件能到服务端，且不重复、不误伤          |
| 不伤宿主     | SDK 的故障不能让业务请求失败、向业务抛异常、无限占内存   |
| 口径不谎     | 采样了多少、丢了多少，数据自己说得清                     |
| 隐私默认安全 | 不配置也不泄露凭证和个人信息                             |
| 可诊断       | 数据到了之后能定位到元素、脚本、代码行，而不只是一个数字 |

每条清单项带证据等级：

- **实测**：2026-12-15 用临时用例跑出了当前行为，用例写法与 §4 一致。
- **对行**：读当前源码对应行确认，没有跑用例。
- **待确认**：结构上成立，触发条件还没有实证。

行号是 2026-12-15 的，动手前先重新定位。

## 2. 范围

**做**：SDK 十个包，加上小程序两包（§5.6）与验证 SDK 数据所需的服务端与门禁最小集（§6）。

**不做**（2026-12-15 定，2026-12-17 增补）：

| 不做                                                             | 理由                                                                                                       |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| span 级 APM tracing                                              | 是一整个产品面。现有 `traceparent` 注入已满足「和后端链路对齐」；SPA 每个视图的导航耗时不需要 Span 模型    |
| session replay                                                   | 协议占位保留。体积和隐私面都大，只有做成独立懒加载包才有意义                                               |
| profiling                                                        | 只有 Chromium 支持，还要 `Document-Policy` 响应头，SDK 单方面做不了                                        |
| frustration signals、用户反馈组件、logs 与 metrics API、远程配置 | 要么是产品功能，要么需要服务端配合                                                                         |
| Do Not Track                                                     | 主流 SDK 不默认遵循；同意机制已有 consent 门控                                                             |
| CSP 违规事件                                                     | 被拦的资源已有资源错误事件覆盖；CSP 的集中上报是服务端 `report-uri` 的事                                   |
| Scope 隔离（`withScope` 一类）                                   | 浏览器没有受控的异步上下文，只对回调内的同步代码成立；`setContext` / `setTag` 加事件级 hint 已覆盖主要场景 |
| 支付宝 / 抖音等小程序、Taro                                      | ADR-10 明确不做；wx 包留运行时适配层，真有需求时加适配器                                                   |

小程序（ADR-10）原在这张表里，2026-12-17 改为做（§5.6）；同日立项的对外能力见 §5.5。

**砍掉看板的连带**：

- CURRENT §3.1 的 P5、Phase C/D 与 §5 M8–M10 的看板部分不再执行。
- `apps/dashboard` 的未提交改动不要求再修（其中的 lint 错误不提交就不存在）。
- ADR-5、PRD §6、ARCHITECTURE §5 仍把看板写成既定范围。改 ADR 是单独的决定，改之前不动相关代码。

## 3. 已达标基线（不要重造）

对标时最容易犯的错是把已有的当成缺口。以下已核实存在：

- **传输**：指数退避带抖动（`packages/core/src/batchSender.ts:29-31,354-370`）、服从 429/503 的 `Retry-After`、beacon 按 UTF-8 字节精确拆批、IndexedDB 离线缓存与 `online` 重放、信封级 `beforeSend` 与事件级 `beforeDataReport` 双钩子。
- **隐私**：手机号/身份证/卡号/凭证按值识别的 `mask` 与 `maskDeep`；URL 出口剥 query；consent 门控。
- **性能**：自研 Core Web Vitals，与官方库的 oracle 一致性测试（ADR-6）；评分阈值与官方一致（INP 200/500、LCP 2.5/4、CLS 0.1/0.25，`packages/web-performance/src/config/scoreDefaultConfig.ts`）；导航耗时九段拆行。
- **协议**：zod schema 与 LIMITS 两端共用；分域采样；错误风暴节流（`packages/core/src/errorId.ts`）。
- **采集**：九类错误加白屏检测；十类面包屑；hash 与 history 路由监听；声明式埋点 `data-track` / `data-expose`。

## 4. 测试脚手架参考案例

写验收用例前先读这一节。以下代码都在 2026-12-15 实跑通过。

### 4.0 通用约定

- **环境**：默认是 node。要 DOM 的文件在第一行写 `// @vitest-environment jsdom`。
- **导入**：包的公开导出用别名 `@simple-monitor/core`（`vitest.config.ts` 已映射到源码）。内部件走相对路径：文件在 `test/` 根时是 `../packages/<pkg>/src/...`，在 `test/<pkg>/` 时多一级。
- **`window === globalThis`**：任何地方 `delete globalThis.fetch` 都会删掉 `window.fetch`。规则是打桩方负责还原成打桩前的值，不要 `delete`。
- **独占文件**：打原生补丁的用例（fetch、XHR、console、history）和性能编排用例各自独占一个测试文件。补丁包装绑定 init 时刻的引用；`WebVitals` 有模块级状态和永久监听。
- **假时钟**：`vi.useFakeTimers()` 配 `await vi.advanceTimersByTimeAsync(5000)`，既推时钟又冲刷微任务。
- **状态复位**：`clearDedup()`（错误去重）；`resetDefaultMonitorClient()` 加 `delete globalThis.__Monitor__init__`（门面）；`__resetInstrumentationForTest()` 与 `__resetBehaviorsForTest()`（browser 包）。
- **去重键**（`createErrorId`，会话级）：JS 类错误 = message + 顶层帧位置，手动日志 = tag + 归一后的 message。同一个文件里反复上报时，要么 tag 和消息都不同，要么每条用例后 `clearDedup()`——同一个 tag 连用第三次起会被去重，后面的用例发不出信封。
- **别用 spy 替换 `transport.send` 来验证管道里的行为**：去重、过滤、采样都在它里面，spy 掉等于没测。要看「最后发出了什么」，从 fetch 桩里读信封（错误消息在 `events[].error.message`）。
- **用例里「找一个满足条件的样本」的搜索要带上限**：实现退化时条件可能永远不成立，无界循环会让 vitest 挂死而不是报失败。
- **关标签的事件顺序**（Chrome）：`visibilitychange(hidden)` → `pagehide` → `beforeunload` → `unload`。
- **测试文件不在任何 typecheck 范围**（根 `tsconfig.json` 排除了测试），类型错误不会被门禁拦，写完至少跑一次 vitest。
- **协议加性扩展的兼容性先实测**：`events` 是按 `kind` 的判别联合，新增 kind 会被旧接收端整包拒收；`context` 或既有载荷上的可选字段会被剥掉，但信封照收。新信息放后者。动手前用改动前的 schema 跑一遍两种形状（`TransportEnvelopeSchema.safeParse`），把结果写进 SPEC。
- **`NaN` 上了 wire 就是 `null`**：数值字段写出前只收有限数（`Number.isFinite`）。接收端 schema 用 `.min(0).max(1)` 一类的范围约束，`null` 会被拒收，整包连坐。
- **读线上形态的信封**：`test/core/helpers/wire.ts`（`stubFetch()` 加 `sentEnvelopes()`；顺带关掉 `CompressionStream`，否则 body 是 gzip 不是字符串）。**内存版 IndexedDB**：`test/core/helpers/fakeIdb.ts`（`installFakeIdb()`），结果走微任务异步交付，假时钟下照常推进。
- **`BatchSender` 的缓冲要靠在途请求「卡住」才会涨到上限**：同组请求在途期间事件照样入队。验 `queue_overflow` 时让 fetch 桩挂起（返回一个手动 resolve 的 Promise），再入队到 100 条以上。
- **量体积增长的来源不要动工作区的源码**：要看注释占多少，只读现有产物（`packages/<pkg>/dist/index.mjs`，体积门禁量的就是它，不是 `index.js`）去掉注释再压；要按段比对旧版，用 `git worktree` 或 `git show` 导出到仓库外单独构建。worktree 里装依赖用 `pnpm install --frozen-lockfile --offline --ignore-scripts --filter <包>...`，走本地存储，秒级完成；量完 `git worktree remove`。「去掉注释再压」只能看个大概，不能拿来给增长归因：打包时文件头注释和行内 `//` 注释不保留，只有挂在声明上的 JSDoc 进产物（批 5 第 1 组用这个办法估出「注释约占增长的三分之一」，对新旧产物逐行 diff 后是注释 28 行、代码 279 行）。要归因就对仓库外构建的旧产物与当前产物做逐行 diff，按注释 / 空行 / 代码数行。
- **用真实错误做端到端用例时，栈帧位置要和原始文本对照，不要预设地址的形态**：vitest 下帧地址是不带协议的绝对路径（`at /Users/…/x.test.ts:12:9`），和浏览器里的 `https://` 不同。对照的办法是从 `err.stack` 文本里取出那一帧的 `url:line:column`（正则写在用例里，不依赖被测的解析器）。批 4 第 1 组就是这样抓到 C-29 的。
- **断言「没带这个字段」用 `'key' in obj`**（比 `toBeUndefined()` 严）：值为 `undefined` 的键 `in` 也是 `true`。于是实现侧要真的不留键——对象字面量里写 `...(x ? { x } : {})`，不要写 `x: maybeUndefined`。
- **`lint:ci` 的警告预算是 145 条，现值刚好用满**：新代码和用例里每个 `any` 都会让门禁红。用例里喂脏数据用 `as never` 或 `as unknown as T`；回调参数写显式类型（测试文件不过类型检查，隐式 `any` 不会被 typecheck 拦，但会被 lint 计数）。净消了警告就把 `--max-warnings` 同步下调（146 → 145 是批 5 第 1 组，`batchSender` 取 `navigator.sendBeacon` 的那处 `any` 随运行时适配的收拢消失）。
- **按 `LIMITS.xxx` 写期望值钉不住限值本身**：常量从 8 改成 9，用例跟着变绿（批 4 第 2 组变异核对里两条就是这样存活的）。限值是 SPEC §3.3 的落地数字——每加一个限值，另写一条把它钉到具体数字上（`expect(LIMITS.maxContextEntries).toBe(8)`，放在 `test/protocol/schema.test.ts`）。
- **落库的哈希 / 指纹算法要配已知答案用例**：`fingerprintHash` 原有的用例只比较「同输入同输出」。批 4 第 2 组改它旁边的代码时把 FNV 质数敲错了一位，全量 604 条全绿——指纹是错误分组的主键，参数漂了会悄悄重排全部历史分组。已知答案用独立的实现算（FNV-1a 32 的标准常量），不引用被测函数；现在钉在 `apps/server/test/normalize.test.ts`。
- **两层结构的兜底要逐层造数据**：`context.extra` 是 `{ 名字: {…} }`。服务端第一版只对整个对象做了限值，里面每个命名上下文原样通过——用例的超限数据要造在里层。
- **键数、体积这类上限放语义约束，不放 schema**：schema 里加了 `.max()` / `.refine()`，超限的信封就是整包拒收，连坐同批事件；放 LIMITS 由 SDK 截断、服务端兜底，旧版本 SDK 的超限数据照样收。
- **离场 flush 的信封不在 fetch 桩里**：页面隐藏后批量通道进入 `leaving` 状态，经 `navigator.sendBeacon` 发出（jsdom 没有这个 API，会落离线缓存）。要断言离场那批的线上形态，把 `sendBeacon` 桩在 `navigator` 上、读第二个参数。批 4 第 3 组的门面用例第一版在 fetch 桩里找，读到空。
- **信息类指标不上 wire**：page-information / device-information / network-information 没有数值主值，core 组装信封时整行跳过（信息走信封 `context`）。端到端断言别拿它们当「初始视图采到的指标」，用 FCP 这类有数值主值的。
- **立即形态的上报是单条 `IMetrics`**：`reportCallback` 收到的 `data` 是 `{ name, value, … }` 本身，批量形态才是以名字为键的对象。编排用例的归一化要兼顾两种（`toReport`），否则按名字索引读到 `undefined`。
- **事件总线对同 type 同 id 的重复订阅是拒绝，不是替换**：`registry.subscribe` 返回 `false`，第二个订阅方静默丢掉。一个模块在同一个事件上有多个关心点时，订阅一次、内部转发。
- **视图切换在微任务里完成**：门面 / 编排用例里两次导航之间要 `await` 微任务（真实页面里隔着任务边界）；要验「同一个任务里」的行为就同步连着调。
- **改了 LCP / CLS / INP 的采集器，conformance 必须跑**：`pnpm test:conformance` 是与官方库同页双跑的偏差断言；fake entry 测不出「和真实浏览器的条目对不对得上」。
- **变异核对里的「存活」先分等价变异和用例缺口**：批 4 第 3 组 3 条存活——2 条等价（`catch` 里多余的返回；只调换两次同步计算的先后，上报顺序不变），1 条是用例区分不出来（`firstVisited` 的效果被别的闭锁挡住，只有「pageshow 之前切走」才看得出）。等价的去掉多余代码，缺口的补用例。驱动脚本要把「跑用例」包在 `try/finally` 里还原源码，参数先校验再动源码：批 5 第 1 组的驱动因为一条模式漏了参数，在改坏之后、还原之前崩了，工作区里留下一处变异——当时工作区里全是没提交的工作，不能 `git checkout` 还原，只能手工改回。每轮变异核对跑完，确认源码已还原（重跑 typecheck，或看 `git diff --stat`）。
- **断言「没有 unhandled rejection」时，替身不能用 `vi.fn`**：`vi.fn` 返回的 rejected promise 不触发 `unhandledRejection`（vitest 的 mock 自己挂了处理），这样的断言永远是绿的。替身用返回 `Promise.reject` 的普通函数，并在触发之前就挂 `process.on('unhandledRejection', spy)`。批 5 第 1 组「存储写入失败不消化 reject」那条变异就是这样在用例全绿的情况下存活的，详见 §4.2。
- **事件监听器里的异常要用 window 的 `error` 事件断言**：`dispatchEvent` 不会把监听器里抛出的异常交回调用方，`expect(() => el.click()).not.toThrow()` 对「监听器向宿主页面抛了异常」永远是绿的。挂一个 `window.addEventListener('error', spy)`，断言它没被调用（jsdom 把监听器与 MutationObserver 回调里的异常都上报到这里）。批 4 第 4 组的两条「读不了的宿主 DOM」用例第一版就是这样空过的，变异核对时才看出来。
- **MutationObserver 的回调是微任务**：`await vi.advanceTimersByTimeAsync(0)` 排空。IntersectionObserver 在 jsdom 里没有，桩成「只记下被观察的元素、由用例决定何时报告相交」。要断言监听范围与 `destroy()` 之后的断开，spy `MutationObserver.prototype` 的 `observe` / `disconnect`。范例 `test/browser/exposeDynamic.test.ts`。
- **web-performance 的产物必须零运行时依赖**：对工作区包只能有 `import type`。oracle 一致性用例是拿一个静态服务器只托管这一个 dist、在页面里当原生 ES 模块加载的——多出一条运行时 import（裸模块名）它就加载失败、一直等到超时。批 4 第 4 组想把选择器抽到 utils 时踩到，改成了引擎与 browser 各留一份、用测试锁一致（`test/browser/selector.test.ts`：同一张期望表跑两份，再比对去注释后的源码）。
- **服务端的 typecheck 包含测试文件**：SDK 各包的 `tsconfig` 把测试排除在外，`apps/server` 没有。批 4 第 4 组的用例把行映射的返回值（`dwell_ms` 是数值）直接传给只收 `Record<string, string>` 的读出函数，`pnpm test`（vitest 不做类型检查）全绿，到 `pnpm --filter @simple-monitor/server typecheck` 才红。ClickHouse 以 JSONEachRow 查回时每一列都是字符串，往返用例要按这个形态喂数据。
- **改了服务端存储（或它的行映射）就要连真实 ClickHouse 跑一次等价性用例**：`apps/server/test/ch-equivalence.test.ts` 要设 `CLICKHOUSE_URL` 才跑，CI 里跳过；不连库的纯函数用例证明不了「在真库上读得回来」。本机跑法：`docker compose -p <独立项目名> up -d` 起一个全新卷（独立项目名是为了不碰已有的容器和数据卷；端口被占时用 override 文件改宿主端口），然后 `CLICKHOUSE_URL=http://localhost:8123 CLICKHOUSE_USERNAME=default CLICKHOUSE_PASSWORD=monitor pnpm exec vitest run apps/server/test/ch-equivalence.test.ts`，跑完 `docker compose -p <独立项目名> down -v`。**汇报里还有「没验证」的时候，不要把它留成遗留项再推送**——先补上，或者把它摆出来让用户决定。
- **带 `g` 标志的正则，要造「拿进来时 lastIndex 不为 0」的数据才测得出状态泄漏**：这类函数用完会把 lastIndex 恢复成调用前的值，调用前是 0 时「先归零再 test」与「直接 test」没有区别（等价变异）；两个命中帧中间夹一个不命中的帧，那次不命中也会把 lastIndex 归零、盖住泄漏。用例先自己 `test()` 一次把 lastIndex 顶上去，再把这个正则交给 SDK，并断言用完后 lastIndex 没被改动（批 5 第 2 组）。
- **SDK 与服务端同一口径的小函数各写一份、配同一组输入**：服务端不能依赖 core，定位帧的取法（`locateFrame`）两端各有一份。「已标记 / 没标记 / 非业务帧混在一起」的输入只有表驱动用例造得出来，端到端造不出来（SDK 一次性把所有帧都判定完），而回落分支的区别恰恰只在混合输入上。
- **用例全绿、变异全杀，也看不出「平行写了一份已有的实现」**：批 5 第 2 组在 `frames.ts` 里重写了一份模式数组校验和一份带 `g` 标志保护的匹配函数，两样包里都已有（`Options.bindPatternArray`、`matchesPattern`），是体积门禁超限后做逐行归因才看出来的。写校验、匹配、脱敏这类通用小函数之前先在包里搜一遍；出现第三个使用者时，把共用的小函数挪到叶子模块再引（别再造出运行时循环依赖），没有外部使用者的内部函数不进包的导出。

### 4.1 P1 纯函数（表驱动）

适用：脱敏、堆栈解析、去重键、协议校验。现有范例 `test/utils/mask.test.ts`。

```ts
// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { mask, maskDeep, setPrivacyMaskEnabled, extractErrorStack } from '@simple-monitor/utils'
import { Severity } from '@simple-monitor/types'

describe('P1 纯函数（表驱动）', () => {
  beforeEach(() => setPrivacyMaskEnabled(true))

  it.each([
    ['用户 13812345678 登录', '用户 [phone] 登录'],
    ['token=eyJhbGciOi.abc', '[credential]'],
  ])('mask(%j) === %j', (input, expected) => {
    expect(mask(input)).toBe(expected)
  })

  it('maskDeep：敏感键整值遮蔽', () => {
    expect((maskDeep({ pwd: 'hunter2' }) as Record<string, unknown>).pwd).toBe('[credential]')
  })

  it('extractErrorStack：V8 帧与 JSC 帧都解析出 url/func/line/column', () => {
    const v8 = extractErrorStack(
      {
        name: 'TypeError',
        message: 'boom',
        stack: 'TypeError: boom\n    at pay (http://x.com/app.js:42:7)',
      },
      Severity.Normal
    ) as any
    expect(v8.stack[0]).toMatchObject({
      url: 'http://x.com/app.js',
      func: 'pay',
      line: 42,
      column: 7,
    })
    const jsc = extractErrorStack(
      { name: 'TypeError', message: 'boom', stack: 'pay@http://x.com/app.js:42:7' },
      Severity.Normal
    ) as any
    expect(jsc.stack[0]).toMatchObject({
      url: 'http://x.com/app.js',
      func: 'pay',
      line: 42,
      column: 7,
    })
  })
})
```

### 4.2 P2 传输行为

适用：批量、重试、离线、离场、多 DSN。现有范例 `test/core/batchSender.test.ts`、`test/core/offlineReliability.test.ts`。

```ts
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PROTOCOL_VERSION, type TransportEnvelope } from '@simple-monitor/protocol'
import { BatchSender, EnvelopeCache, type CachedEnvelope } from '@simple-monitor/core'

const envelopeFixture = (n: number): TransportEnvelope => ({
  protocolVersion: PROTOCOL_VERSION,
  sentAt: Date.now(),
  auth: { apiKey: 'k', sdk: { name: 't', version: '0' } },
  session: { sessionId: 's', trackerId: 't' },
  context: { page: 'http://x/' },
  events: Array.from({ length: n }, () => ({
    kind: 'perf',
    metrics: [{ name: 'fps', value: 60 }],
  })),
})

/** 内存版缓存替身（模拟 IndexedDB 语义） */
class FakeCache extends EnvelopeCache {
  public items: Array<CachedEnvelope & { id: number }> = []
  private seq = 0
  async save(dsn: string, json: string): Promise<void> {
    this.items.push({ dsn, json, sentAt: Date.now(), id: ++this.seq })
  }
  async drain(): Promise<Array<CachedEnvelope & { id: number }>> {
    return this.items
  }
  async deleteById(id: number): Promise<void> {
    this.items = this.items.filter((e) => e.id !== id)
  }
}

const prevFetch = globalThis.fetch

function makeSender(fetchMock: ReturnType<typeof vi.fn>, cache?: EnvelopeCache) {
  ;(globalThis as any).fetch = fetchMock
  const sender = new BatchSender({
    buildEnvelope: (payloads) => ({
      dsn: payloads[0].dsn,
      envelope: envelopeFixture(payloads.length),
    }),
    ...(cache ? { cache } : {}),
  })
  return { sender, fetchMock }
}

describe('P2 传输行为', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    ;(globalThis as any).fetch = prevFetch
  })

  it('不足 10 条：5s 定时 flush，信封可被 JSON 解析', async () => {
    const { sender, fetchMock } = makeSender(
      vi.fn(() => Promise.resolve(new Response(null, { status: 200 })))
    )
    sender.add('http://x/report', { a: 1 })
    expect(sender.bufferedCount).toBe(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('http://x/report')
    expect(JSON.parse(init.body).events).toHaveLength(1)
  })
})
```

注入运行时适配 / 请求选项的用例（范例 `test/core/runtimeAdapter.test.ts`、`test/core/transportOptions.test.ts`，2026-12-18）踩过的坑：

- **`vi.fn` 返回的 rejected promise 不触发 `unhandledRejection`**：拿 `vi.fn().mockRejectedValue(...)` 当会失败的存储或适配，「没有 unhandled rejection」的断言是空的（变异核对时「存储写入失败不消化」那条因此存活，而对应用例是绿的）。要断言这个，替身用返回 `Promise.reject` 的普通函数，并且在触发之前就挂好 `process.on('unhandledRejection', spy)`。不挂自己的监听时，vitest 自己会对真正的 unhandled rejection 判红（退出码 1）；挂了之后就只剩自己的断言。
- **`captureMessage` 走异步管道**：调用之后事件要过几个微任务才进缓冲。派发 `pagehide` / `visibilitychange` 这类离场事件之前先等事件入缓冲（`vi.waitFor(() => expect(client.transport.bufferedCount).toBe(1))`），否则缓冲是空的，什么都不会发。直接 `sender.add()` 的用例没有这个问题。
- **去重状态是会话级的模块状态**，手动日志的去重键把数字段归一成 `{n}`：同一文件里 `adapter-429` 与 `adapter-403` 是同一个键，第二条被当成重复错误丢掉——而且这条用例单跑是绿的，只有跟在前一条后面跑才红。用例的 `beforeEach` 里 `clearDedup()`。
- **启动时的重放握着单飞锁**：模拟联网（或再次重放）之前先等一轮事件循环，否则这次重放被单飞锁挡掉。
- jsdom 没有 `navigator.sendBeacon`：`Object.defineProperty(navigator, 'sendBeacon', { value: spy, configurable: true })`。适配的 `sendBeacon` 与它必须是两个 spy，别把同一个既当适配的实现又当浏览器的桩。
- 适配挂起：`request` 返回永不 settle 的 Promise，假定时器推进 15 秒 + 1 秒宽限后看下一次尝试。

### 4.3 P3 客户端端到端

适用：init 到信封的整条链路。现有范例 `test/core/transportM2.test.ts`。

```ts
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ErrorTypes } from '@simple-monitor/types'
import { MonitorClient, clearDedup } from '@simple-monitor/core'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }
const prevFetch = globalThis.fetch

/** 打桩 fetch 并提供「已发出的信封」读取口 */
function captureEnvelopes() {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })))
  ;(globalThis as any).fetch = fetchMock
  return {
    fetchMock,
    sent: (): Array<Record<string, any>> =>
      fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body)),
  }
}

describe('P3 客户端端到端', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    clearDedup()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    ;(globalThis as any).fetch = prevFetch
  })

  it('错误 send → 5s 后出信封', async () => {
    const { sent } = captureEnvelopes()
    const client = new MonitorClient()
    client.init(baseOptions)
    await client.transport.send({
      type: ErrorTypes.LOG_ERROR,
      message: 'm',
      level: 'Low',
      url: 'http://x/',
    })
    await vi.advanceTimersByTimeAsync(5000)
    expect(sent()[0].events[0].error.message).toBe('m')
  })
})
```

### 4.4 P4 原生补丁（独占文件）

适用：fetch、XHR、console、history 包装的正确性。现有范例 `test/browser/fetchCollect.test.ts`、`test/browser/instrumentation.test.ts`。

```ts
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { ErrorTypes } from '@simple-monitor/types'
import { MonitorClient } from '@simple-monitor/core'
import { init as initBrowser, __resetInstrumentationForTest } from '../packages/browser/src/index'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

describe('P4 fetch 补丁（独占一个文件）', () => {
  const client = new MonitorClient()
  const sendSpy = vi.spyOn(client.transport, 'send').mockResolvedValue(undefined)
  const stubFetch = vi.fn()

  beforeAll(() => {
    // 顺序铁律：先 stub window.fetch，再 init
    ;(window as any).fetch = stubFetch
    initBrowser(baseOptions, client)
  })
  beforeEach(() => {
    stubFetch.mockReset()
    stubFetch.mockImplementation(() => Promise.resolve(new Response('{}')))
    client.breadcrumb.clear()
    sendSpy.mockClear()
  })
  afterEach(() => __resetInstrumentationForTest())

  it('原生 fetch 抛错 → 上报 FETCH_ERROR，异常原样抛回业务', async () => {
    stubFetch.mockReturnValueOnce(Promise.reject(new TypeError('network down')))
    await expect(window.fetch('http://api.example.com/fail')).rejects.toThrow('network down')
    await new Promise((r) => setTimeout(r, 0))
    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect((sendSpy as any).mock.calls[0][0].type).toBe(ErrorTypes.FETCH_ERROR)
  })
})
```

两个细节：

- 追踪头注入要同时打开 `enableTraceId` 和 `includeHttpUrlTraceIdRegExp`，默认都关。它们经 `client.init()` 绑定，`transport.bindOptions()` 绑不上。
- `FakeXHR` 要保存全部监听器（`test/browser/helpers/fakeXhr.ts`）：只保存最后一个的替身测不出监听器累积（C-15）。原生补丁类测试（fetch / XHR / console / history / error 监听）各占一个测试文件——包装发生在 init 时刻并绑定在原型或 window 上，一个文件只能 init 一次。

### 4.5 P5 性能编排（独占文件）

适用：指标何时报、报几次。单指标层级的范例见 `test/web-performance/vitalsReporting.test.ts`。

编排层的范例已入库：`test/web-performance/perfFlush.test.ts`（C-05 的验收用例）。SPA 软导航（批 4 第 3 组）另有两个：`test/web-performance/softNavigation.test.ts`（批量形态 + 视图边界，含重定向链与同任务内「切换 + 隐藏」）与 `test/web-performance/softNavigationImmediate.test.ts`（立即形态——上报是单条 `IMetrics`，文件里的 `toReport` 把它归一成按名字索引）。整个文件只构造一个 `WebVitals`——模块级状态加永久监听，多次构造会让后一个实例的回调被前一个实例的监听重复触发；多个场景按生命周期顺序写成一串 `it`。`requestIdleCallback` 要桩成「永不回调」，否则 jsdom 本身没有这个 API，非紧急路径也是同步的，测不出「紧急」；要观察路由切换当下的非紧急上报时反过来，桩成立即触发。

```ts
// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { WebVitals } from '../packages/web-performance/src/index'

/** 单条上报 data 是 IMetrics { name, value }；批量上报 data 是 IMetricsObj { [name]: IMetrics } */
function metricNames(data: unknown): string[] {
  const d = data as Record<string, unknown>
  return typeof d['name'] === 'string' ? [d['name']] : Object.keys(d)
}

describe('P5 性能编排（独占一个文件：模块级状态 + 永久监听，只构造一次）', () => {
  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  })

  it('关标签事件序列 → 每个指标恰好上报 1 次', () => {
    const occurrences = new Map<string, number>()
    new WebVitals({
      appId: 'app',
      version: '1.0.0',
      immediately: false, // @simple-monitor/web 的默认形态
      eventSource: { onRequest() {}, onRouteChange() {} },
      reportCallback: (reportData) => {
        for (const name of metricNames(reportData.data)) {
          occurrences.set(name, (occurrences.get(name) ?? 0) + 1)
        }
      },
    })

    const hide = () => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    hide() // Chrome 关标签顺序：visibilitychange → pagehide → beforeunload → unload
    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(new Event('beforeunload'))
    window.dispatchEvent(new Event('unload'))

    expect(occurrences.get('page-information')).toBe(1)
  })
})
```

### 4.6 P6 行为域

适用：PV、曝光、`track()`、全埋点点击。现有范例 `test/core/behaviorExplicit.test.ts`、`test/browser/behaviors.test.ts`、`test/browser/autoClick.test.ts`（点击；独占文件——页面级的 click 监听每页只装一次，全部用例共用）、`test/browser/exposeDynamic.test.ts`（曝光的动态 DOM，含 IntersectionObserver 桩）。

```ts
// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { MonitorClient } from '@simple-monitor/core'
import { setupReplace } from '../packages/browser/src/setupReplace'
import { __resetInstrumentationForTest } from '../packages/browser/src/index'
import { __resetBehaviorsForTest } from '../packages/browser/src/behaviors'

const baseOptions = { dsn: 'http://localhost/report', apikey: 'k' }

describe('P6 行为域', () => {
  beforeEach(() => {
    __resetInstrumentationForTest()
    __resetBehaviorsForTest()
  })
  afterEach(() => {
    __resetInstrumentationForTest()
    __resetBehaviorsForTest()
  })

  it('显式开启 pageView：首屏 PV 自动入队', () => {
    const client = new MonitorClient()
    client.init({ ...baseOptions, behavior: { pageView: true } } as never)
    setupReplace(client)
    expect(client.behavior.pendingCount).toBe(1)
  })
})
```

行为域的缓冲可以从 `client.behavior.sender.groups` 读（写法见 `behaviorExplicit.test.ts:56-70`；click 事件在单独的一组，键是 dsn 加后缀，读的时候把各组摊平）。

### 4.7 P7 协议契约

适用：协议加字段后两端都不丢。SDK 侧在根 `test/protocol/`，服务端侧在 `apps/server/test/normalize.test.ts`（用 `normalizeEnvelope` 断言字段保留）。

```ts
import { describe, it, expect } from 'vitest'
import { PROTOCOL_VERSION, TransportEnvelopeSchema } from '@simple-monitor/protocol'

describe('P7 协议契约', () => {
  it('未知字段被 zod strip（新字段必须进 schema 才能上 wire）', () => {
    const parsed = TransportEnvelopeSchema.parse({
      protocolVersion: PROTOCOL_VERSION,
      sentAt: 1,
      auth: { apiKey: 'k', sdk: { name: 't', version: '0' } },
      session: { sessionId: 's', trackerId: 't' },
      context: { page: '/', unknownField: 1 },
      events: [{ kind: 'error', error: { type: 'JAVASCRIPT_ERROR', message: 'boom' } }],
    })
    expect((parsed.context as Record<string, unknown>).unknownField).toBeUndefined()
  })
})
```

## 5. 清单

四批按工程依赖排序：批 1 不做，后面每个新能力都建在会重复上报、会丢数据的底座上。批 2 的预收集队列和生命周期是「不丢」的最后两块。批 3 的协议改动一次做完。批 4 全是新能力，依赖前面的底座。批 5（对外能力）与批 6（小程序）是 2026-12-17 立项的，执行顺序是批 4 → 批 5 → 批 6 → §6；批 6 依赖批 5 第一组的传输适配。

### 5.1 批 1：正确性

让已有的能力全部成立。

- [x] **C-01 数值型凭证与手机号不脱敏**（对行）
  - 位置：`packages/utils/src/mask.ts:139`
  - 问题：数值和布尔原样返回，键名遮蔽只对字符串生效。`test/utils/mask.test.ts:99-103` 把这个行为断言成了预期。
  - 修复：数值先转字符串再判定。命中敏感键整值遮蔽，命中手机号/证件号模式分类遮蔽，时间戳不受影响。
  - 验收（P1）：`maskDeep({ pwd: 123456 }).pwd === '[credential]'`；`maskDeep({ phone: 13812345678 }).phone === '[phone]'`；`maskDeep({ time: 1727568000000 }).time` 原值不变。
  - 结果（2026-12-15）：三条验收全绿。数值只遮「手机号形态」与「>=16 位整数」两类，10~15 位整数（秒/毫秒时间戳、订单号）原样保留；布尔与数组在凭证键下整值遮蔽。`mask.test.ts` 里把泄露断言成预期的两条已改：`token: 123` 改为遮蔽；`pass: false` 归入「歧义键只遮字符串」。
- [x] **C-02 凭证值遇 `@` 截断**（对行）
  - 位置：`packages/utils/src/mask.ts:33`
  - 问题：值匹配 `[\w.\-/+=]+` 不含 `@`，`password=hello@secret` 脱敏后残留 `@secret`。现有断言用 `toContain`，测不出残留。实测补充：值侧还要求键后直接跟 `=`/`:`，JSON 的 `"password":"x"` 隔着引号完全不匹配——最常见的请求体形态整体不遮。
  - 修复：放宽值的字符集；与 C-01、C-03 同批。
  - 验收（P1）：`mask('password=hello@secret') === 'password=[credential]'`；`mask('password: p@ssw0rd!') === 'password: [credential]'`；`mask('{"password":"p@ss,w0rd!"}') === '{"password":"[credential]"}'`；现有 `toContain` 断言全部改成精确相等。
  - 结果（2026-12-15）：验收全绿。验收原文写的是整段 `key=value` 替换成 `[credential]`，实现改成**遮值不遮键**——键名不是秘密，留着才看得出哪一项被遮，JSON/表单形态也不被破坏；此处验收已按实现改写。
- [x] **C-03 敏感键名与前缀覆盖窄**（对行）
  - 位置：`packages/utils/src/mask.ts:33,109`
  - 问题：值侧只认 `Bearer`、`token=`、`password=`、`pwd=`；敏感键是 9 个精确名。`apikey`、`access_token`、`api_key`、`session`、`cookie`、`Authorization: Basic` 都不遮蔽，而 `error.http.url` 按设计保留 query。
  - 验收（P1）：`maskDeep({ apikey: 'k1', access_token: 't', cookie: 'c' })` 三个值都是 `'[credential]'`；`mask('Authorization: Basic dXNlcjpwYXNz')` 不含 `dXNlcjpwYXNz`；`maskDeep({ apiKeySet: true }).apiKeySet === true`（键名精确匹配，不做子串）。
  - 结果（2026-12-15）：验收全绿。键名改为「以凭证片段结尾」匹配，同一张表驱动文本侧与 `maskDeep` 侧；`apikey / api_key / x-api-key / access_token / session / session_id / cookie / userPassword / client_secret / secret_key / private_key` 均遮蔽，`author / passengerCount / sessionStorage / tokenizer / tokenCount` 与标识键 `apiKey / apiKeySet` 不误伤。Cookie 头整行遮蔽。
  - 组级实证：攻击变体 17 条无残留，已转回归（`mask.test.ts`「攻击变体回归」）；1MB 文本 `mask` 约 6.8ms（旧 5.6ms），单次线性扫描无回溯——响应体整包先 mask 后截断，不能拖慢宿主。服务端 `ingest/normalize.ts` 复用同一套函数，两端同时生效。
  - 已知边界：凭证键下的**对象**按子键判定，不整值遮蔽——信封上下文自己的 `session` / `auth` 就是对象。所以 `{ secret: { value: 'x' } }` 里的 `value` 不会因父键被遮。
- [x] **C-04 门面丢 score 与 detail**（对行）
  - 位置：`packages/web/src/index.ts:58,63`
  - 问题：`toPerformanceReport` 只取 `value`，全指标 score 和 long-task 三档在 `@simple-monitor/web` 接入形态下全部丢失。
  - 修复：透传 `{ value, score, detail }`。先把 `toPerformanceReport` 导出供测试（纯函数）。
  - 验收（P1，配合 `@simple-monitor/core` 的 `toPerfEvent`）：输入 `{ name: 'largest-contentful-paint', value: 1234, score: 0.9, detail: { tiers: { low: 1 } } }`，`toPerfEvent` 的输出里 score 为 `0.9`，且产生 `long-task-low/mid/high` 拆行（输入换成长任务指标时）。
  - 结果（2026-12-15）：验收全绿（`test/web/perfReport.test.ts` 8 条 + `facade.test.ts` 的胶水路径 1 条）。两条实现细节与验收原文略有出入：
    - 对象型主值的指标（NT / RT / INP / ACT）保持扁平、`score` 平级并入，不包成 `{ value: obj }`——core 从顶层读 `pageLoad` / `duration` / `slowTop`，包一层会让 detail 多套一层。
    - `score` 只在是数值时才带。web-performance 对未配置评分的指标给 `null`，而 core 把整个对象当 detail，原样透传会在 wire 上留下 `"score":null`。
  - 胶水路径用例走的是真实链路（`init` → 批量 flush → `client.send`）：把转换函数临时换回旧行为它会红（`expected 560 to deeply equal { value: 560, score: … }`）。
  - 体积：`web` 1266 B / 预算 1276 B。中途试过把转换函数抽成独立模块，产物多出两行模块边界注释，超预算 3 B，于是按本条修复原话放回 `index.ts` 并导出。量体积要用门禁脚本自己的口径（Node `zlib.gzipSync`），命令行 `gzip -c` 会少算几个字节。
- [x] **C-05 性能批量上报无幂等闸门**（实测：关标签同批报 4 次）
  - 位置：`packages/web-performance/src/index.ts:117-124`
  - 问题：批量 flush 同时挂在 `beforeunload`、`unload` 和不带 `once` 的 `onHidden` 上；store 的 `clear()` 全仓零调用。每切走一次标签再报 1 次。
  - 修复：批量 flush 加 once 闸门；store 上报后清空或标记已报；批量形态下取消各指标自己的 hidden 单报。必须和 C-06 一起改，只加 once 会丢 INP 终值。
  - 验收（P5）：§4.5 的用例转绿；再加一轮 visible → hidden，`page-information` 仍是 1 次。
  - 结果（2026-12-15）：验收全绿（`test/web-performance/perfFlush.test.ts`）。实现没有用全局 once 闸门，改成**按指标记已报**：`store.set` 记为待报，flush 时 `drain()` 取走并标记已报。原因有两条——全局 once 会让首次 flush 之后才采到的指标（自定义 mark、后台加载完的 NT）永远没有下一次 flush；指标各自监听 hidden 时与 flush 的先后取决于注册顺序（INP / FPS / FCP 晚于 flush 注册），关标签时 flush 先发快照、INP 才定稿。现在批量形态的指标只向 store 登记定稿器（`addFinalizer`），flush 固定为「跑定稿器 → drain → 紧急上报」。
  - 编排层实测：关标签四事件只触发 1 次同步 flush，含 page-information / CLS / INP / RT；回到可见后晚到的 FCP 下次 hidden 只报它自己；无新增时再隐藏 3 次零上报。
- [x] **C-06 hidden 终值走非紧急通道**（对行）
  - 位置：`getCLS.ts:106`、`getINP.ts:80`、`getLCP.ts:64`、`getLongTask.ts:55`（均在 `packages/web-performance/src/metrics/`）
  - 问题：终值调用 `report(metrics)` 没传 urgent，走 `requestIdleCallback`，关标签时不执行。与 `lib/createReporter.ts:13-14` 的自述矛盾。
  - 验收（单指标层级，仿 `vitalsReporting.test.ts`）：`initLCP(store, report, true)` 投递条目后触发 hidden，`report.mock.calls[0][1] === true`，CLS / INP / LongTask / FPS 同理；批量形态（`false`）指标不再调用 `report`，终值由编排层 flush 送达。
  - 结果（2026-12-15）：验收全绿。验收原文写的是 `initLCP(store, report, false)`，按 C-05 的结论改成上面这样：批量形态的指标自己不报，「紧急」的证明移到编排层（`perfFlush.test.ts` 把 `requestIdleCallback` 桩成永不回调，仍能在 hidden 事件里同步收到）。
  - 实测补充（比清单记的多一条）：立即形态下 FPS 未采满就隐藏，`report` 一次都没被调用——兜底监听是在 promise 兑现后才注册的，那时 hidden 已经过去。现在由 `initFPS` 自己监听 hidden 并同步结算。
- [x] **C-07 FCP/FP/FPS 重复补报**（对行）
  - 位置：`getFCP.ts:48-60`、`getFPS.ts:19-35`
  - 问题：立即形态采到即报，hidden 又补报一次；`reported` 在批量形态恒为 false，是死标记。
  - 验收：`initFCP(store, report, true)` 投递 paint 条目后触发 hidden，`report` 恰好 1 次。
  - 结果（2026-12-15）：验收全绿（修复前实测 2 次）。`reported` 在采到即报时置位，hidden 兜底只在「采到时页面已隐藏、rIC 不执行」的情况下补一次；批量形态完全不再监听 hidden。FP 同构同改。
- [x] **C-08 FPS 未采到记 0 入库**（对行）
  - 位置：`packages/web-performance/src/lib/calculateFps.ts:30`、`metrics/getFPS.ts:19-20`
  - 验收：`requestAnimationFrame` 桩不回调，采样完成前触发 hidden，store 里没有 `fps`。
  - 结果（2026-12-15）：验收全绿。`calculateFps.ts` 改为 `lib/createFpsSampler.ts`：一帧未采到结算结果是 `undefined`，`initFPS` 不入库；结算改成同步的 `settle()`，由 flush 的定稿器触发，保证值先于取数入库（原实现自己监听 document 的 `visibilitychange`，晚于 flush 的 window 捕获监听，赶不上）。入库至多一次。
- [x] **C-09 `fetch(Request)` 丢宿主请求头**（实测）
  - 位置：`packages/browser/src/replace.ts:216-218`
  - 问题：`new Headers(init?.headers)` 为空时整体替换 Request 的头，`Content-Type`、`Authorization` 丢失。
  - 修复：`input instanceof Request && init?.headers == null` 时回落 `input.headers`。
  - 验收（P4）：打开两个追踪开关后 `window.fetch(new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer t' } }))`，原生 fetch 收到的 `headers` 同时含 `traceparent`、`content-type`、`authorization`；init 与 Request 都带头时 init 优先。
  - 结果（2026-12-15）：验收全绿（修复前实测 `content-type` 为 null）。`fetchPatch.test.ts` 4 条：Request 自带的头保留、init 与 Request 都带时以 init 为准、没开注入时 init 原样透传、不改动业务传入的 init 对象。修复比清单写的宽一点：请求头来源按 fetch 规范取——`init.headers != null` 就用它，否则取 `Request.headers`，不做 `instanceof Request` 判断（跨 realm 的 Request 过不了 instanceof）。
- [x] **C-10 `beforePushBreadcrumb` 抛错穿透到宿主**（实测）
  - 位置：`packages/core/src/breadcrumb.ts:23-35`
  - 验收（P3）：`client.breadcrumb.beforePushBreadcrumb = () => { throw new Error('x') }` 后，`client.captureException(new Error('y'))` 不抛，且 `transport.send` 被调用。
  - 结果（2026-12-15）：验收全绿（修复前实测异常从 `captureException` 抛回业务调用栈；`sendManual` 是先推面包屑再 send，异常在前一步抛出，排在后面的 send 走不到，要上报的错误跟着丢）。钩子抛错就地隔离并记 `logger.error`，那条面包屑丢弃。选丢弃而不是推入原始面包屑：与 `beforeSend` / `beforeDataReport` / `configReportUrl` 抛错即中止是同一立场，钩子常被用来做自定义脱敏，失败时放行原始数据比丢一条面包屑更糟。钩子只对某一条抛错时，其余面包屑不受影响。
- [x] **C-11 `track()` 的 props 带抛错 getter**（实测）
  - 位置：`packages/core/src/behavior.ts:44`
  - 验收（P3）：`client.track('x', props)` 不抛。带抛错 getter 的属性跳过、其余照常，或整个 props 丢弃，二选一写进注释。
  - 结果（2026-12-15）：验收全绿（修复前实测异常从 `track()` 抛回业务）。选的是「带抛错 getter 的属性跳过、其余照常」——整弃会连带丢掉无辜字段；键名枚举自身抛错（Proxy `ownKeys` 陷阱）时整个 props 丢弃。嵌套对象里的抛错 getter 仍走原规则：序列化失败即整个 props 丢弃，事件本身不丢。
  - 顺带做掉 C-12 留下的「入缓冲前 JSON 归一」：缓冲里存体积校验那次 `JSON.stringify` 的结果 `JSON.parse` 回来的快照。getter 只在 `track()` 的调用栈里求值一次；业务之后改对象不影响已入队的事件（原来缓冲里是引用，修复前实测 `track()` 之后 `push` 进数组的新元素也一起上报了）；体积上限按 wire 形态计量。归一结果不是对象时（props 里带了 `toJSON`）同样丢弃。
- [x] **C-12 `maskDeep` 把非普通对象变成 `{}`**（对行）
  - 位置：`packages/utils/src/mask.ts:144-150`
  - 问题：Date、Map、Set、Error 的自有可枚举属性为空。`track('x', { d: new Date(0) })` 上报 `{"d":{}}`。
  - 验收（P3）：出站 `props.d === '1970-01-01T00:00:00.000Z'`。
  - 结果（2026-12-15）：验收全绿（`behaviorEnvelope.test.ts` 直接驱动出口函数）。utils 侧降级：Date → ISO 字符串、Error → `{ name, message, stack }`、Map/Set → 普通对象/数组（容量上限由后续遍历施加）、RegExp/URL → 字符串、其余（WeakMap、非法 Date、转换抛错）给 `'[unserializable]'`。core 侧 `sanitizeProps` 入缓冲前的 JSON 归一与 C-11 同一函数，放到第 5 组。
- [x] **C-13 独立形态 `reportCallback` 抛错未隔离**（对行）
  - 位置：`packages/web-performance/src/lib/createReporter.ts:39,44-49`
  - 验收：回调为 `vi.fn(() => { throw new Error('x') })`，`reporter(data, true)` 与空闲回调两条路径都不抛。
  - 结果（2026-12-15）：验收全绿（修复前实测两条路径都把 `Error` 抛给调用方）。两条路径都走 `invokeCallback`，抛错就地隔离并 `console.error`——沿用该包对环境问题的日志惯例，不静默，回调的 bug 要让人看见。
- [x] **C-14 过滤正则带 `/g` 时隔次失效**（实测：3 次漏 1 次）
  - 位置：`packages/browser/src/handleEvents.ts:142`
  - 修复：复用 `packages/core/src/transportData.ts:574-583` 的 `matchesPattern`。`core/src/options.ts:126` 的追踪正则同病。
  - 验收（P4）：`filterXhrUrlRegExp: /\/private\//g`，连发 3 次 `/private/x`，`transport.send` 0 次、面包屑 0 条。
  - 结果（2026-12-15）：验收全绿（修复前实测 3 次漏 1 次）。过滤正则与追踪正则都改走 `matchesPattern`；不命中的 URL 不被误伤。追踪那条的用例是连发 3 个命中请求都注入 `traceparent`，且上报的 `traceId` 与请求头一致（修复前第 2 个请求起不注入）。`core/src/options.ts` 为此从 `transportData.ts` 引入 `matchesPattern`（反向只有类型引用，没有运行时环）。
- [x] **C-15 XHR 每次 send 累积一个监听器**（对行）
  - 位置：`packages/browser/src/replace.ts:132`
  - 修复：改 `loadend` 加 `{ once: true }`。
  - 验收（P4）：同一个 XHR 实例连续两轮 open/send/完成，完成处理恰好 2 次。替身要保存全部监听器。
  - 结果（2026-12-15）：验收全绿（修复前实测两轮合计 3 次）。`send()` 同步抛错（`InvalidStateError` 等）时摘掉刚挂的监听器，异常原样抛回业务。替身换成保存全部监听器的 `test/browser/helpers/fakeXhr.ts`（继承 EventTarget），`instrumentation.test.ts` 与 `mask.test.ts` 共用。
  - 实测补充：`open()` 的包装原来先重置记录、再调原生 `open()`。规范规定对进行中的请求调 `open()` 等同 `abort()`，中止事件在原生 `open()` 内部同步派发，那组事件读到的是刚重置的新记录——新请求完成后不被采集。现在是先调原生 `open()` 再重置。
- [x] **C-16 `throw '字符串'` 丢 message**（实测）
  - 位置：`packages/browser/src/handleEvents.ts:30-31`、`packages/utils/src/parser.ts:66`
  - 修复：非 Error 复用 `handleEvents.ts:115-123` 的 `stringifyReason`。
  - 验收（P4）：`window.dispatchEvent(new ErrorEvent('error', { error: 'boom', message: 'boom' }))`，上报的 `message` 含 `boom`；抛出对象时 message 含键名列表。
  - 结果（2026-12-15）：验收全绿（修复前实测 `message` 是 undefined）。`handleEvents.ts` 新增 `normalizeThrown`：带字符串 `message` 的对象原样通过，其余转成 `{ name, message }`；`throw 42`、`throw null` 同样不丢，跨域脚本的 `Script error.`（`error` 为 null）沿用事件自带的 message。
  - 同一类问题多修一处：`unhandledrejection` 的 reject 原因走同一个函数。原来 `reject({ message: 'x' })` 上报的 message 是整个对象的 JSON 串，跨 realm 的 Error 被串化成 `{}`。
- [x] **C-17 load 之后 init，白屏检测与曝光永不执行**（对行）
  - 位置：`packages/browser/src/behaviors.ts:226,233`
  - 修复：init 时 `document.readyState === 'complete'` 就直接调度。
  - 验收：jsdom 里 readyState 本就是 complete。白屏检测需要一个测试可见的调度入口（spy 它被调用）；曝光见 D-06。
  - 结果（2026-12-15）：白屏那一半验收全绿（修复前实测 16 点采样 0 次）。`setupWhiteScreen` 拆成调度与检测两段：文档已 `complete` 就直接在 2 秒后检测，否则挂 `load`（`once`）。没有加测试专用入口——桩掉 `document.elementsFromPoint` 就能从外面看到检测跑没跑；此前这段逻辑没有任何测试，顺带补了 16 点全空上报 `WHITE_SCREEN` 的用例。
  - 曝光那一半实测不成立：init 晚于 load 时，init 时刻已在 DOM 里的 `data-expose` 元素照常曝光（用例在修复前就是绿的）。`setupDeclarative` 的 `load` 监听只是第二次扫描，丢了不影响 init 时已有的元素。曝光真正的问题是 init 之后动态插入的元素不再扫描，归 D-06。
- [x] **C-18 hash 路由整会话只有 1 条 PV**（实测）
  - 位置：`packages/browser/src/behaviors.ts:31,84`
  - 注意：`packages/utils/src/mask.ts:62-68` 的 `stripUrlQuery` 先在 `#` 处截断，PV url 并入 hash 后出口要把路由部分留下来。
  - 验收（P6）：`pushState('#/a')` 再 `pushState('#/b')`，`pendingCount` 为 3（首屏加两次）。
  - 结果（2026-12-15）：验收全绿（修复前实测 `pendingCount` 为 1）。PV 的页面身份并入 hash 路由：`pageUrl()` 取 `pathname + search + hash 路由`，同 URL 去重随之生效；`pushState` 与 `hashchange` 两条路径都覆盖。
  - 哪些 hash 算路由：沿用 `viewIdFromUrl` 已有的约定——只有 `#/` 开头的才算，页内锚点（`#section-2`）不算，否则文档页每点一次目录链接就多一条 PV。判定抽成 `isHashRoute`，采集、出口、视图标识三处共用；三处语义都没变，只是不会再漂移。`#!/`（旧式 hash bang）不在约定内，没动。
  - 出口：新增 `stripPageViewUrl`（保留 hash 路由，剥掉路径 query、路由自己的 query 与其后的锚点），PV 不再走会在 `#` 处截断的 `stripUrlQuery`。**服务端接入层必须一起改**：`apps/server/src/ingest/normalize.ts` 对 PV url 做了同样的二次剥离，只改客户端的话事件数对了、入库的 url 仍被削成 `/`（服务端用例修复前实测红）。成功请求 url 仍走 `stripUrlQuery`。
  - wire 形态变化（需要知道）：hash 路由页面的 PV url 从 `/` 变成 `/#/list`。服务端按 url 聚合，hash 路由的各个页面从此分开统计；非 hash 路由的页面字节不变。
- [x] **C-19 沙箱环境全量静默失败**（实测：事件连缓冲都没进，`send` 不报错）
  - 位置：`packages/core/src/session.ts:27-34,40`
  - 修复：storage getter 的求值移进 try。
  - 验收（P3）：把 `window.localStorage`、`sessionStorage` 定义成抛 `SecurityError` 的 getter，`bufferedCount` 为 1，5 秒后 fetch 1 次，信封的 `session.sessionId` 非空。
  - 结果（2026-12-15）：验收全绿（修复前实测 `bufferedCount` 为 0）。`safeStorage` 改为接收存储名、在 try 里取属性，两个私有取值方法随之删除。失败点比清单暗示的更靠前：`send` 里的 `beforePost → getAuthInfo → getTrackerId` 就会取存储，异常被 `send` 消化成一条日志，事件根本到不了缓冲。存储可用时的持久化行为不变（回归用例）。
- [x] **C-20 `disabled` 对行为域无效**（实测）
  - 位置：唯一消费点 `packages/core/src/transportData.ts:502`
  - 验收（P6）：`disabled: true` 加 `behavior: { pageView: true }`，再 `client.track('x')`，`pendingCount` 为 0。
  - 结果（2026-12-15）：验收全绿（修复前实测 `pendingCount` 为 2：首屏 PV 加 track 事件）。`BehaviorTracker` 注入 `isDisabled`（未提供视为未停用，与 `isConsentGranted` 同一写法），`sendBehavior` / `sendApi` 入口拦截；自动 PV、曝光、停留、代码埋点、成功请求明细都经过这两个入口。重新启用后恢复入队；对照用例确认同样的配置不带 `disabled` 时事件照常入队。
  - 写用例走过的弯路：浏览器层这条最初用了默认 client，而同文件前面的用例已经 `init` 过它——init 幂等，`disabled: true` 根本绑不上，那次红是假的。换独立 client 并临时去掉闸门复跑，才确认用例真的判别。
- [x] **C-21 用户主动取消请求被记成错误**（对行）
  - 位置：`packages/browser/src/replace.ts:244-258`
  - 验收（P4）：原生 fetch 以 `AbortError` 拒绝，`transport.send` 0 次。
  - 结果（2026-12-15）：验收全绿（修复前实测上报 1 条 status=0 的错误）。按 `name === 'AbortError'` 判定，不用 instanceof（跨 realm 的 DOMException 过不了）；`AbortSignal.timeout` 触发的 `TimeoutError` 仍然上报，超时是真实失败。异常原样抛回业务。
  - 设计调整：取消的请求保留一条面包屑，`message` 是 `cancelled <url>`、Info 级，不上报、不计入 API 成功明细。排查时能看到「这个请求是被业务取消的，不是失败」；完全不留在面包屑里，就只能看到请求发出去后没有下文。
  - XHR 通道同改（清单没列，实测同一类问题）：`abort()` 打 `aborted` 标记（监听每个实例只挂一次，复用的实例上不累积）；`httpTransform` 先判 `aborted` 再做 status=0 的跨域/超时推断，否则一次主动取消会被写成「超时」或「跨域限制」。进行中的请求上直接 `open()`（等同 abort）同样记为取消，新请求不被误标。
- [x] **C-22 inFlight 期间同组事件失去定时触发源**（对行）
  - 位置：`packages/core/src/batchSender.ts:107-109,161`
  - 后果：延迟，不丢。
  - 验收（P2）：首批 flush 挂起时再 add 12 条，挂起请求返回后只靠定时器就发出第二批。
  - 结果（2026-12-15）：验收绿，但**验收场景本身在修复前就是绿的**——在途期间的第一次 `add` 就会挂定时器，清单把触发源丢在哪一步写错了。真正丢触发源的是定时器在在途期间到期：那次 `flush` 是 no-op，定时器却被消耗掉，在途结束后没人再挂。用例改成「在途超过 5 秒」的形态后，修复前实测红（fetch 停在 1 次）。修法在 `flush` 的 `finally` 里：同组还有缓冲就补触发源——已满 10 条的立即发，不足的挂定时器。
  - 为什么满 10 条不等定时器：定量触发的条件仍然成立。等定时器意味着每个批次最多隔一个定时周期（5 秒）才发，突发流量下期间缓冲撞上 100 条上限、丢最老；立即发是每个请求往返发一批。
  - 后记（L-04，同日）：在途期间到期的定时器、满 10 条的定量触发，现在都由 `flush` 等在途结束来接住，`finally` 里补触发源的那一段删掉。用例随之改写，见 L-04。
- [x] **C-23 死配置清理**（对行）
  - 清单：`useImgUpload`（`transportData.ts:366` 把未脱敏的旧格式数据放进 URL，服务端只收 v1 信封）、`trackKey`（`:243`，不上 wire）、`silentHashchange`（`flags.ts:33`）、`silentWxOnUnhandledRejection` 与 `silentMiniRoute`（`types/src/options.ts:109,112`）、`packages/shared/src/constants.ts` 的 11 个零引用常量。
  - 验收：删除后全仓零引用，typecheck 绿。
  - 结果（2026-12-15）：验收全绿。清单列的全部删除，另外带走只有它们引用的三处：`imgRequest()` 方法、`AuthInfo.trackKey`、`EventTypes.HASHCHANGE`；`types` 里那份同样零引用的 `ERROR_TYPE_RE` 一并删除（CURRENT §4.2 记的是「两份正则双零引用」）。`shared` 只剩 `SDK_NAME` / `SDK_VERSION`；它的 README 原来还在描述 M1 已删的四个模块，重写为与现状一致，core README 里不存在的 `getApikey()` / `getTrackKey()` 一并去掉。
  - 读码时发现并修掉（同属口径问题）：`SDK_VERSION` 是 `'0.0.1'`（注释写「构建时替换」，从没被替换），而 `client.ts` 给行为信封硬编码了 `'0.1.0'`——同一次会话里错误/性能信封报 0.0.1、行为信封报 0.1.0，按 SDK 版本做的发版回归分析会失真。现在两条通道都取 `shared` 常量，值修正为各包 `package.json` 的 `0.1.0`；用例锁住两条通道的 `auth.sdk` 相同。
  - 没动：`types/eventTypes.ts` 的 `globalVar`（模块级开关，只有一处注释提到），不在清单内。
  - 体积：`shared` 548 → 145 B、`types` 2124 → 2011 B，限值随之收紧（见 S-05）。
- [x] **C-24 fetch 采样的克隆体被回收时，业务未读的原响应被取消**（对行；做批 2 第 2 组时由一条偶发用例牵出，不在原清单）
  - 位置：`packages/browser/src/replace.ts` 的 `readBoundedSample`——`res.clone()` 的返回值只取了 `body.getReader()`，克隆体本身没人持有。
  - 后果：伤宿主。Node 自带的 fetch（undici）给每个 Response 的内部对象登记了 FinalizationRegistry，对象被回收时，若它登记的那条流「未上锁、未读取」就直接取消；`res.clone()` 把这个登记挂在克隆体上，指向的却是留在原响应里的那条分支。SDK 采样完就取消自己的分支，克隆体随后被回收，业务那条分支跟着被取消、源头流关闭。业务在 `await fetch()` 之后隔了别的 `await` 才读 body 时，`res.text()` / `res.json()` 报 `Body is unusable`。
  - 影响面：这条取消路径来自 undici 的实现。SDK 的 fetch 补丁只在有 `window` 时才装载，所以实际触发的是「跑在 Node 上又提供了 window」的环境（jsdom + Node 自带 fetch 的测试环境是典型）；纯 SSR 不装载补丁，不受影响。浏览器内核的 fetch 不是这套实现——这一条没有在真实浏览器里实测，不下结论。
  - 验收（P4，`test/browser/fetchSampleGc.test.ts`，独占文件）：`fetch` 返回持续推送、不 close 的流；采样链产出面包屑后强制一次 GC；业务这时才往源头流里推数据并读 body，内容完整。配套一条：原响应也被业务丢弃后，两边一起回收、流被取消（修法不泄漏）。GC 在用例里确定性触发：运行时 `v8.setFlagsFromString('--expose-gc')` 再取 `gc()`，不依赖启动参数。
  - 结果（2026-12-15）：验收红转绿（修复前连跑 3 次都是 `Invalid state: Controller is already closed`，修复后连跑 12 次全绿）。独立脚本在 Node 20.18 上脱离测试框架复现同一现象，不是测试环境的假象。修法：`WeakMap` 以原响应为键持有采样克隆体——原响应活着它就活着，两边都被丢弃时才一起回收（配套用例锁住这一点）。不走另外两条路：「取消后释放读锁」挡不住回收时的取消；「自己 tee 再包一层 Response」会换掉业务拿到的 Response 对象。
  - 牵出经过：批 2 第 2 组（L-06）让导入期不再创建默认实例，`test/browser/fetchCollect.test.ts` 的无界流用例因此改变了 GC 时机，单文件 20 次里挂 4 次；HEAD 上同样 20 次全过，所以先按「我的改动引入的回归」查，查到的是这个一直存在的缺陷。该用例现在 20/20。
  - 没动：`readBoundedSample` 取消采样分支后不释放读锁（undici 对未关闭流的克隆体 `cancel()` 不 resolve，等待会挂住采集链）。克隆体被原响应持有后，这把锁没有副作用。
  - 体积：只含本项的提交单独构建，browser 7161 → 7210 B（+49 B），仍在当时的限值 7312 内；限值随 L-04 / L-06 一并重定（见 S-05 第四次显式上调）。

- [x] **C-25 手动日志的去重键不含 message**（实测；做批 3 的 H-01 时读到同一个函数发现，不在原清单）
  - 位置：`packages/core/src/errorId.ts`（`LOG_ERROR` 分支）
  - 问题：键是 `customTag + type + name`。不带 tag 的 `captureMessage('A')`、`('B')`、`('C')` 共用一份预算：整个会话只能发出前两条，第三条起不管内容是什么都被当成重复丢掉。实测：三条不同消息，wire 上只有两条。
  - 修复：键带上归一后的 message——数字段换成 `{n}`。不归一的话，同一个日志点刷出来的动态消息（订单号、耗时各不相同）每条都有独立预算，防刷屏失效；不带 message 就是上面的缺陷。
  - 验收（P3）：不带 tag 的三条不同消息三条都上报；同一条消息刷屏只报 2 次；只差数字的三条消息只报 2 次。
  - 结果（2026-12-16）：验收全绿。用例 `test/core/logDedupKey.test.ts`（3 条，后两条是回归锁）。变异核对：键带原文不归一 1 条红；键不含 message 1 条红。
  - 第一次探针写错了：用 spy 替换了 `transport.send`，去重就在它里面，等于没测到（看到三条都「到达」）。从 fetch 桩里数信封事件才看得到。

- [x] **C-26 采样率传 `NaN` 静默停发**（实测；做批 3 的 H-03 时读到同一段代码发现，不在原清单）
  - 位置：`packages/core/src/options.ts`（`bindOptions` 的采样率收敛）
  - 问题：`Math.min(1, Math.max(0, NaN))` 还是 `NaN`。`sampleRate: NaN` 之后 perf 逐事件判定 `Math.random() < NaN` 恒假，性能上报静默停发，连日志都没有；`trackSampleRate` / `apiSampleRate` 的 `|| 0` 把 `NaN` 当成 0。修复前实测：前两者传 `NaN` 时连信封都没发出去，`flush()` 还返回 `true`。
  - 修复：`NaN` / `Infinity` 按非法值处理——保留原值并报一条错误日志（`boundRate`）。出口（信封的 `sampleRates`）再兜一道，非有限数不写。
  - 验收（P3）：`sampleRate: NaN` 下发一条性能数据，信封照常发出且带 perf 事件；`trackSampleRate: NaN` 下 `track()` 的事件照常入队；`apiSampleRate: NaN` 时生效值仍是默认的 0.1；传 0 仍然有效（全不采）。
  - 结果（2026-12-17）：验收全绿，用例在 `test/core/sampleRates.test.ts`。

- [x] **C-27 旧版 Firefox 上整条错误上报丢失**（实测；做批 4 的 D-07 写用例时发现，不在原清单；CURRENT §4.2 原记为「extractErrorStack gecko 空栈分支」）
  - 位置：`packages/utils/src/parser.ts`（Gecko 分支的 `columnNumber` 回落）
  - 问题：回落写在帧解析出来之前——往还是空数组的 `frames[0]` 上写列号，直接抛 `TypeError: Cannot set properties of undefined (setting 'column')`，整条错误丢。触发条件是 Firefox 的堆栈文本没有列号：现代 Firefox 自带列号，走不到这里，一直没暴露。修复前实测：给一条没有列号的 Gecko 堆栈加 `columnNumber`，`extractErrorStack` 抛错。
  - 修复：回落挪到帧解析出来之后，只补顶层帧；eval 帧不补（它的位置是 eval 调用点，与这个列号无关）。
  - 验收（P1）：见 D-07 的 Gecko 组。
  - 结果（2026-12-17）：验收红转绿。变异核对：回落整个去掉 / eval 帧也回落 / 非顶层帧也回落 / 不加 1，四条各自至少红一条用例。

- [x] **C-28 截断标记顶破长度上限**（实测；做批 4 的 D-01 写「出口截断同样作用于每一层」时发现，不在原清单）
  - 位置：`packages/utils/src/string.ts`（`interceptStr`）
  - 问题：截断结果是「前 N 个字符 + `:截取前N个字符`」，总长比上限多 11 个字符——message 上限 1024，线上是 1035。服务端落库前再硬截到 1024，标记被切成半句（`:截取前1024个字`）。凡是走到截断的字段都这样：message、http 正文、面包屑 data、`maskDeep` 的字符串上限、点击元素的文本。既有用例把上界写成「小于 1100」，等于默认了这一点。
  - 修复：标记改成不带数字的 `:已截断`，并且计入上限——截完之后的总长恰好等于上限，内容少留标记那么长。上限小到连「一个字符 + 标记」都放不下时只截不加标记。对外可见的变化只有标记文本；没有调用方依赖标记里的数字（全仓搜过，断言只有一处，已改）。
  - 验收（P1，`test/utils/interceptStr.test.ts`）：不超长 / 恰好等于上限原样返回；超长时总长恰好等于上限、内容是原文前缀；小上限不超长；幂等；非字符串返回空串。出口层（`test/core/envelope.test.ts`）把 message 与面包屑 data 的上界收紧到 `LIMITS` 的值。
  - 结果（2026-12-17）：验收红转绿（修复前 1024 / 512 / 50 三个上限分别是 1035 / 522 / 59）。变异核对：标记不占上限 / 等于上限也截 / 小上限边界，三条各自至少红一条用例。

- [x] **C-29 V8 没有函数名的帧被整帧丢弃**（实测；做批 4 的 D-01 用真实错误写端到端用例时发现，不在原清单）
  - 位置：`packages/utils/src/parser.ts`（`parseStackLines`）
  - 问题：V8 对没有函数名的帧不加括号——`at http://x/app.js:1:2`、`at /app/server.js:1:2`，顶层脚本和匿名回调都是这个形态。解析器的 V8 正则强制要求括号，这种帧只有地址恰好是 `http(s)://` / `file://` 时才被 WinJS 那条正则接住；绝对路径、`webpack-internal:///`、`chrome-extension://` 的没有任何分支认，整帧丢掉。丢的往往就是抛错的那一帧，服务端指纹、SDK 去重键、默认噪声忽略表（看顶层帧地址）都跟着看错帧。修复前实测：vitest 里在箭头函数中创建的错误，解析结果的第一帧是测试框架内部的文件。
  - 修复：无函数名的帧单列一条正则——`at ` 后面直接是位置，不限定协议（顺带覆盖相对路径，小程序堆栈是这个形态）。没有位置的行（`at <anonymous>`）照旧不算帧。
  - 验收（P1 表驱动 + 真实样本）：https / 绝对路径 / Windows / 相对路径 / webpack-internal / 扩展地址六种无函数名帧，函数名记 `UNKNOWN_FUNCTION`、位置照常；匿名回调里抛出的真实 V8 堆栈，第一帧与原始文本一致；从堆栈文本解析出的扩展顶层帧，默认噪声忽略表认得出（D-08 的端到端）。
  - 结果（2026-12-17）：验收红转绿。变异核对：分支去掉 / 列号丢掉 / 退回只认 http 与 file 协议，三条各自至少红 8 条用例。函数名置空那条存活，是等价变异（循环末尾本来就把空函数名归一成 `UNKNOWN_FUNCTION`）。

- [x] **C-30 信封级标签 `context.tags` 不经出口脱敏**（实测；做批 4 的 E-03 读信封基座时发现，不在原清单）
  - 位置：`packages/core/src/envelope.ts`、`packages/core/src/behaviorEnvelope.ts`（`context` 只对 `events` 做 `maskDeep`）
  - 问题：`setTag('contact', '13812345678')` 原样上线——两类信封都是 `{"contact":"13812345678","token":"raw-secret"}`。而同一个 `setTag` 落在 track 事件上的标签快照走了事件出口，是 `{ contact: '[phone]' }`：同一个值在 wire 上有两个样子，信封级那个还泄露。用户身份 `context.user` 不脱敏是对的（身份脱了就没法定位到人），标签没有这个理由。
  - 修复：共用基座（`TransportData.envelopeBase()`）对 `tags` 过 `maskDeep`，两类信封一致；空的不走过场。`context.user` 维持不脱敏，写进 SPEC §3.4 作为明确记录的例外。
  - 连带：纯数字 ≥10 位的标签值会被遮蔽（与事件里所有字符串同一套规则）。长数字标识当标签用要带字母前缀——README 写明。
  - 验收（P3）：两类信封的 `context.tags` 手机号遮蔽、凭证键下的值整值遮蔽；普通标签（版本号、9 位数字）原样；与 track 事件上的标签快照一致；`context.user` 原样。
  - 结果（2026-12-17）：验收红转绿，用例在 `test/core/setContext.test.ts`（C-30 组 4 条）。全量用例没有依赖旧行为的。

- [x] **C-31 非紧急上报的空闲交接期间页面隐藏，数据丢失**（做批 4 的 D-04 写视图定稿的上报路径时发现，不在原清单）
  - 位置：`packages/web-performance/src/lib/createReporter.ts`（普通上报把数据交给 `requestIdleCallback` 的回调闭包）
  - 问题：回调触发之前页面隐藏或关闭，回调永远不执行，这批上报就没了。此前只有立即形态的 LCP 交互定格、FCP、FPS、自定义 mark 走这条路，窗口很短（一帧左右），批量形态（门面默认）的数据都留在 store 里不受影响。D-04 的视图定稿上报是非紧急的，而「路由切换之后马上关标签」是常见操作，这条路必须有保障。
  - 修复：待交接的上报记在上报器的队列里，页面首次隐藏时同步送齐（逐条异常隔离）；实例销毁时清掉，之后不再有任何上报。
  - 验收（上报器层级）：空闲回调未触发就隐藏 → 回调同步收到；隐藏时送达过的，之后空闲回调再触发也不重报；多条按先后顺序一次送齐、紧急上报不受影响；回调抛错就地隔离；实例销毁后不再送达。
  - 结果（2026-12-17）：验收红转绿，用例 `test/web-performance/reporterHandoff.test.ts`（6 条）。变异核对 4 条全部被杀死。

### 5.2 批 2：传输与生命周期

补齐「不丢」的最后几块。

- [x] **L-01 `online` 重放双实例重复**（实测：2 条缓存发 4 次）
  - 位置：`packages/core/src/batchSender.ts:67-71`、`packages/core/src/idbCache.ts:117-130`
  - 问题：两个 `BatchSender`（`transportData.ts:111`、`behavior.ts:64`）各自监听 `online`，`drain()` 是 `getAll()` 不认领。
  - 修复：只由一个 sender 监听，或 `replay` 加单飞锁。
  - 验收（P2）：两个 sender 注入同一个 `FakeCache`，`save` 2 条后 `window.dispatchEvent(new Event('online'))`，fetch 恰好 2 次。
  - 结果（2026-12-15）：验收全绿（修复前实测 2 条缓存发 4 次）。选的是单飞锁，锁按**缓存实例**计（`WeakMap`），`replay()` 进行中再来 `online` 也不叠加。只加锁不够：两个 sender 原来各 `new EnvelopeCache()`，是两个实例指向同一个 IndexedDB，锁不住——默认缓存改成页面级共享的一个实例。各 sender 自己注入缓存的场景（测试、多实例各自一份缓存）互不阻塞，有回归用例盯着别锁得过宽。
  - 没选「只由一个 sender 监听」：那个 sender 一旦先被销毁，剩下那个就再也收不到 `online`；锁的方案里监听仍然各挂各的，谁的都行。
- [x] **L-02 多 DSN 离场合并错投**（实测：只发 1 个 beacon）
  - 位置：`packages/core/src/batchSender.ts:119-122`、`packages/core/src/transportData.ts:162`
  - 问题：`markLeaving` 把全组 flatten，`buildEnvelopeFor` 返回 `dsn: payloads[0].dsn`。
  - 验收（P2）：`vi.stubGlobal('navigator', { sendBeacon: beacon })`，向 `http://a/report`、`http://b/report` 各 add 1 条后 `markLeaving()`，beacon 2 次，URL 分别是 a 和 b。
  - 结果（2026-12-15）：验收全绿（修复前实测只发 1 个 beacon）。`markLeaving` 改为按 dsn 逐组调 `flush`——离场态的逐组分支本来就有，只是没人走。`buildEnvelope` 的契约写明「调用时载荷一定同属一个 dsn」，用例同时断言每次组装信封的载荷不含别的 dsn。同一个 dsn 的多条事件离场仍合并成一个信封（回归）。
- [x] **L-03 `destroy` 做诚实**（对行）
  - 位置：`packages/core/src/batchSender.ts:414-417`（`reset` 只清定时器和缓冲）、`packages/core/src/client.ts:221-230`
  - 问题：在途重试继续跑并落缓存；`online` 监听不移除，destroy 后仍会触发重放。与 `transportData.ts:555`、`client.ts:228` 的注释「销毁后不再有任何发送行为」不符。
  - 验收（P2/P3）：fetch 一直 500，`destroy()` 后推进 60 秒，fetch 调用次数不再增加；destroy 后 dispatch `online`，fetch 不增加。
  - 结果（2026-12-15）：验收全绿（修复前实测销毁后重试跑到耗尽、共 3 次请求）。`BatchSender` 新增 `destroy()`：置停用标志、清缓冲、摘 `online` 监听；重试循环在每个尝试点、重放循环在每条缓存前都看停用标志，销毁后不再落缓存（落了缓存等于下次页面加载还会发出去）。入队、离场、恢复活跃同样停。`TransportData` 与 `BehaviorTracker` 的 `destroy` 改调它；`reset()` 保留为「只清缓冲、不停用」，给测试用。
  - 没动的部分：`bindLifecycle` 挂的 `pagehide` / `pageshow` / `visibilitychange` 监听仍在（一页一 client 的既定声明），销毁后它们触发的 `markLeaving` / `markActive` 都是 no-op。
  - 后记（L-07，2026-12-16）：上面「没动的部分」补上了——两个通道的 `destroy` 现在摘掉自己的离场监听（`packages/core/src/lifecycle.ts` 的 `bindChannelLifecycle` 返回摘除函数）。
- [x] **L-04 补 `flush()`，门面补齐导出**（对行）
  - 位置：`packages/web/src/index.ts:21-35`
  - 问题：门面不导出 `destroy`、`flush`、`track`、`time`。`client` 上没有 `flush`。
  - 修复：`client.flush(timeout): Promise<boolean>` 包两个 sender 的 `flushAll()`；门面转出。
  - 验收（仿 `test/web/facade.test.ts`）：`import * as web from '@simple-monitor/web'`，四个名字都是函数；`flush()` 把缓冲中的事件发出并返回 `true`。
  - 结果（2026-12-15）：验收全绿（修复前实测 `client.flush is not a function`、`flushAll` 返回 `undefined`）。门面转出 `flush` / `track` / `time`；`destroy` 在 L-07。
  - 返回值的口径：`true` = 调用时刻缓冲里的事件都处理完，且没有发送失败——拿到 2xx，或被发送前钩子主动取消；缓冲为空也是 `true`。`false` = 网络错误 / 5xx 重试耗尽（事件已进离线缓存待重放）、4xx 拒绝、信封组装失败、超时。两处取舍：重试耗尽算 `false` 而不是「已尽力」的 `true`——「进了离线缓存」和「已送达」对接入方是两件事，只有 `false` 区分得出来；发送前钩子主动取消不算失败——取消是配置意图，算失败的话每次 `flush` 都是 `false`，接入方分不清是自己的钩子还是真失败。与 `onSendResult` 的口径一致（取消不触发回调）。
  - 清单没写到、修的时候一并修掉的两处：
    - 上报后立刻 `flush` 会漏发。`beforeDataReport` 允许异步，`send()` 的入队可能晚于它返回；`flush` 原来同步读缓冲，一条都发不出。现在 `TransportData` 记录在途的 `send` 管道，`flush` 先等它们入队。去掉这段等待时用例红：fetch 1 次而不是 2 次。
    - 同组请求在途时 `flush` 是 no-op。调用方问的是「都送到了吗」，得到的回答是「不知道」。现在等在途结束再把剩余的发出去，不并发也不放弃；在途那次的失败计入结果。
  - 默认超时 5000 ms：盖住完整退避阶梯（0.5 + 1 + 2 秒），请求快速失败时约 4 秒出结果。超时只是不再等，不打断在途请求与后台重试；传 `0` 一直等到发完。离线缓存里的旧信封不在这里重放。
  - 用例：`test/core/clientFlush.test.ts`（4 条）、`test/core/batchSenderLifecycle.test.ts` 的 L-04 段（5 条）、`test/web/facade.test.ts` 1 条；C-22 的两条用例按新机制改写。`test/core/manualCapabilities.test.ts` 有两条用例把 `transport.flush()` 当「等入队」的节拍器用——那正是老行为空跑的证据——改成一个宏任务。
  - 体积：core 22656 → 24178 B，见 S-05 第四次显式上调。
- [x] **L-05 预收集队列**（对行）
  - 问题：异步脚本下 init 之前的错误直接丢，没有 loader 占位。对照组实测：不装 loader，init 之前派发的错误零上报。
  - 落点与清单写的不同：子路径 `@simple-monitor/web/loader` 保留，但实现与回放都在 browser（`packages/browser/src/precollect.ts`，单独构建成 `@simple-monitor/browser/precollect`）——原生监听只发生在 browser 是本仓库的既定分层，web 那一层只转出。回放放在采集层的装配里（`setupReplace`），直接用 `@simple-monitor/browser` 的 `init` 同样补报，不依赖门面。
  - 用法是显式调用 `precollect()`，不是「导入即生效」：十包都声明了 `sideEffects: false`，纯副作用导入会被打包器摇掉。预采集模块零 import（用例锁在源码层面），要能在 SDK 主体之前加载。
  - 回放走正式通道：经同一条总线分发，载荷包一层带上发生时刻（`ReplayEnvelope`）。静默开关、`ignoreErrors` 过滤、去重都照样生效；时间戳是错误真正发生的时刻——不覆盖的话，init 之前的错误全被记成 init 那一刻。JS / Promise / 资源三条通道都覆盖。
  - 不重复采集：装配时封存队列，每页只取得到一次。封存之后 loader 的监听还在，但不再入队；没装过 loader 也留一份已封存的状态，`precollect()` 在 init 之后才被调用时不会重复挂监听。队列不随 destroy 恢复——显式停止之后再采，改变的是 destroy 的含义。
  - init 校验失败不取走队列（回放在装配里，校验失败走不到），修正配置后重新 init 照常补报。
  - 上限 100 条，留最早的（根因通常在前面），超出的只计数。丢了多少要进数据：`logger` 默认关着，所以回放后压一条面包屑（带 `dropped` 字段），随之后的错误信封上报。
  - 状态挂在 window 上（`__Monitor__precollect__`）：loader 与 SDK 主体分两个脚本加载时也认得同一份队列。没有 window 时 no-op。
  - 验收（P2）：loader 排 3 条错误（JS / Promise / 资源）后 init，全部上报且各 1 次。
  - 结果（2026-12-16）：验收全绿。用例 `test/web/precollect.test.ts`（8 条）、`test/web/loader.test.ts`（3 条）、`test/browser/precollect.test.ts`（1 条）。先只做 loader 那一半，跑出有意义的红：对照组过，其余 7 条都是「入了队、没人回放」。判别力用变异核对：移交时不封存 / 回放不覆盖时间 / 装配后不回放 / 先回放后校验 / 不留封存标记 / 队列不设上限 / 不留丢弃说明，七处各自打红对应用例。
  - 写用例踩的两个坑：① 用 spy 替换 `transport.send`，等于把过滤所在的整条管道跳过——「过滤同样生效」那条要放行真实 send，从 fetch 桩里读信封（错误消息在 `events[].error.message`）；② vitest 的 jsdom 环境把「页面上没有任何 `error` 监听」的 error 事件当成未捕获异常抛出（CI 判死）——对照组里放一个什么都不做的旁听者。
  - 文档同步：SPEC §2.1、PRD §3.8 新增「预采集」行、ARCHITECTURE §2.1 与 §2.2、web 与 browser 的 README。根 tsconfig 的 `paths` 加了 `@simple-monitor/browser/precollect`——不加的话本地靠已有的 dist 掩盖，CI 在 typecheck 阶段断。
  - 体积：browser 7646 → 8239 B，新增入口 `browser/precollect`（504 B）与 `web/loader`（131 B），见 S-05 第六次显式上调。
- [x] **L-06 导入即有副作用**（对行）
  - 位置：`packages/core/src/index.ts:62`（导入即创建默认实例，两个 sender 和 `online` 监听在 init 前就挂上）；十个包的 `package.json` 都没有 `sideEffects`。
  - 修复：默认实例延迟到首次调用创建；十包声明 `"sideEffects": false`。
  - 验收（独立文件）：`vi.spyOn(window, 'addEventListener')` 后 `await import('@simple-monitor/web')`，没有 `online`、`pagehide`、`visibilitychange` 被注册。
  - 结果（2026-12-15）：验收全绿。修复前实测导入期挂了 5 个监听（两个 sender 各一个 `online`，行为通道三个离场监听）；对照组里 `init()` 之后这些监听才出现。
  - `core/index.ts` 不再在导入时创建默认实例；`breadcrumb` / `transportData` / `options` 三个导出常量只被测试使用，删掉；`subscribeEvent` / `triggerHandlers` / `initCore` 改为调用时取实例。8 个测试文件改为从 `getDefaultMonitorClient()` 取成员。
  - 十个包声明 `"sideEffects": false`：`test/scripts/packageSideEffects.test.ts` 锁住字段在位，并在 `packages/` 下出现新包时变红。声明属实的前提做过源码审计：十个包的模块顶层没有任何带副作用的语句。
  - core README 把那三个常量写成「单例导出」，随之失真，整节重写；同文件里早已对不上源码的几行（`initOptions` / `setSilentFlag` / `_support` / `setTraceId`）对齐到现有导出。web README 里「框架适配从主入口导入」的写法也是错的（主入口零框架依赖，走子路径），一并改。
  - 牵出 C-24（见批 1）：导入期不再建实例，测试里的 GC 时机随之改变。
- [x] **L-07 destroy 后可重新 init**（对行；清单里标的是「可选」——做了。L-03 把 `destroy` 做诚实之后，「停下来」有了入口，「重来」没有，而门面一侧连 `destroy` 都不导出）
  - 修前实测：`packages/browser/src/index.ts` 头注释明确声明不支持（原生补丁闭包持有旧实例），这是已声明的边界。门面没有 `destroy`：init 之后再调 init 被防重入标记挡住（返回 `true`、什么都不做）。browser 侧用测试复位口解绑后换 client 重新 init，得到的是「半绑定」——`error` 这类监听器再装一套（新旧两个 client 各收到一次），XHR / fetch / console / history 的原生包装仍只认第一个 client。
  - 没按清单原定的「做」走——不接 `packages/utils/src/interceptor.ts` 里的还原逻辑。两个原因。① 还原不安全：`source[name] = original` 假定包装之上没有别人；别的库或业务在我们之后包过同一个方法的话，还原会把它们的包装一起抹掉。业务在自己模块里存下的 `window.fetch` 引用也还是我们的包装，还原之后照样进一个已销毁的 client。② 还原换不来东西：包装在「没有绑定 client」时直通，对宿主等价于「没有监控」。
  - 改成的做法：原生包装与监听每页只装一次，装的时候不认识任何 client，事件到来时取当前绑定的那个（`packages/browser/src/currentClient.ts`）。`destroy` 只解绑；重新 init 时采集器不重装，换成绑定新 client，PV 去重 / 曝光 / 停留等会话态从头开始（新实例有自己的首屏 PV）。
  - 门面 `destroy()`（`packages/web/src/index.ts`）：解绑 browser 采集 → 销毁性能引擎 → 销毁门面初始化的那个 client → 重置默认实例 → 清防重入标记。没有初始化过时是 no-op。离开前想保住缓冲先 `await flush()`。
  - 性能引擎新增 `destroy()`（`packages/web-performance/src/lib/lifecycle.ts`）：实例里的监听、定时器、PerformanceObserver 一律经 `listen` / `later` / `onDispose` 登记，`destroy` 时统一撤掉，上报口静音。此前引擎没有任何拆除路径，旧实例的监听和定时器在页面上一直活着。「页面首次隐藏时间」的监听是页面级事实，不随实例销毁。
  - 两个通道的离场监听随 destroy 摘除，见 L-03 的后记。
  - 自查补的口子（门面用例盖不到）：引擎独立使用（没注入 eventSource）时，xhr / fetch / history 由引擎自己代理（`packages/web-performance/src/lib/proxyHandler.ts`）。这三个代理是同一类问题——xhr / fetch 每页只装一次、闭包里攥着第一个实例的回调（destroy 后还在喂数据给已销毁的实例，新建的实例一个请求都收不到，ACT 压根不产出）；history 的包装没有安装标记，每建一个实例叠一层。改成与 browser 同一个做法：`bindRequestHandlers` / `bindRouteHandler` 把回调登记到当前实例，代理调用时取它，没有活着的实例就直通；解绑函数走 `onDispose`。顺带去掉了这个文件里的全部 `any`，`lint:ci` 的 warning 存量 161 → 146，上限同步下调。
  - 验收（P2）：① init → destroy → init，destroy 之后的错误不进旧 client，重新 init 之后的错误进新 client 恰好一次；② 解绑期间 fetch / XHR / console / 路由 / 点击全部直通，宿主行为不变；③ init / destroy 循环不累积页面监听；④ 引擎 destroy 后 observer 全部 disconnected、旧 client 零上报，重新 init 后新实例照常上报。
  - 结果（2026-12-16）：验收全绿。用例 `test/browser/reinit.test.ts`（5 条）、`test/web/reinit.test.ts`（4 条）、`test/web-performance/reinit.test.ts`（2 条，独立形态的代理）。修复前 9 条全挂在 `destroy is not a function` 上，半绑定另有一轮实测；独立形态那 2 条先红后绿（新实例收不到请求、history 包装叠层）。判别力用变异核对：去掉「解绑采集层」6 条红，去掉「销毁性能引擎」2 条红，去掉「清防重入标记」4 条红。
  - 边界（如实声明）：同一时刻仍然一页一 client，已绑定别的 client 时再 init 告警忽略；已销毁的 `MonitorClient` 不能复活，重新 init 用的是新实例；原生包装不还原。
  - 既有用例的三处改写：`test/browser/xhrPatch.test.ts`、`fetchPatch.test.ts` 的解绑从 `afterEach` 挪到 `afterAll`（同一文件里解绑之后，后面的用例就没有绑定了）；`hashRoutePv.test.ts` 的复位口改为只清行为会话态。
  - 文档同步：SPEC §2.1、PRD「多实例」行并从「明确不做」里删掉这一条、ARCHITECTURE §2.1、`client.ts` 头注释里「原生补丁的还原由 browser 负责」这句不实的话、browser / web / core / web-performance 四个 README。`web-performance/ARCHITECTURE.md` §9 还写着「门面 init 还没集成、vue/react 还没 re-export」，整段早已失实，一并改成现状。
  - 体积：browser 7228 → 7646 B、web-performance 9673 → 10363 B、web 1286 → 1406 B、core 24178 → 24358 B，见 S-05 第五次显式上调。

### 5.3 批 3：口径

协议改动在这一批一次做完。

- [x] **H-01 去重键不看出错位置**（对行）
  - 位置：`packages/core/src/errorId.ts:33`
  - 问题：JS 错误的去重键只用 `type + name + message`。同一句报错在三个不同代码点抛出，整个会话总共只报 2 次。
  - 修复：键加规范化后的顶层帧位置（`getRealPath(url):line:column`）。
  - 验收（P1，仿 `test/core/errorId.test.ts`）：同 message 不同 `stack[0].url` 的两条数据各自能创建 2 次、第 3 次为 `null`；`/users/1/a.js` 与 `/users/2/a.js` 视为同一位置。
  - 结果（2026-12-16）：验收全绿。用例 `test/core/errorIdLocation.test.ts`（5 条，含两条回归锁：数字路径段归一后合计 2 次、没有堆栈时退回 message 级）。变异核对：去掉键里的位置，3 条红。范围是 JS / Vue / React 三类（含 `captureException`）；没有堆栈时位置部分为空串，键退回 message 级。
  - 顺带查出的同类缺陷见 C-25（手动日志的去重键不含 message）。
- [x] **H-02 丢弃计数回传**（对行）
  - 问题：去重、过滤、采样、溢出的丢弃只有 `logger.warn`，没有账本。
  - 修复：协议加性扩展 `kind: 'report'` 事件，按「事件类型 × 丢弃原因」计数，随下一个成功信封或离场 beacon 带上。原因至少五种：`dedup`、`sample`、`filter`、`queue_overflow`、`offline_expired`。
  - 验收（P3 + P7）：同一错误发 5 次，下一个信封含 `{ kind: 'error', reason: 'dedup', count: 3 }`；`TransportEnvelopeSchema.parse` 不丢该字段。
  - 结果（2026-12-17）：验收全绿。用例 `test/core/dropLedger.test.ts`（19 条）覆盖全部丢弃点，协议契约在 `test/protocol/schema.test.ts`，服务端保留在 `apps/server/test/normalize.test.ts`。
  - 没有按「新增 `kind: 'report'` 事件」做，改成了 `context.dropped`：`events` 是按 `kind` 的判别联合，旧服务端遇到不认识的 kind 会把整个信封判为非法，连同包里的错误、性能一起拒收；`context` 下不认识的字段会被剥掉，信封照收。动协议前用改动前的 schema 实测过（前者 `invalid_union_discriminator`，后者通过且真实事件保留），写进了 SPEC §3.5。
  - 账本按 client 记、两条通道与离线缓存共用一本（`packages/core/src/drops.ts`），信封组装时在 `envelopeBase()` 结账，挂在下一个组装出来的信封上——主动期 fetch、离场 beacon 都是；离场拆批只挂第一个分片。没有丢弃时不带这个字段。
  - 原因从清单写的五种扩到十种：`dedup` / `sample` / `filter` / `consent` / `budget` / `queue_overflow` / `cache_overflow` / `offline_expired` / `rejected` / `serialize`。读码时发现没有账本的丢弃点比清单列的多：行为预算到 500 条后静默停采、consent 未授予期间的拦截、服务端 4xx 拒收整批、信封序列化失败、预采集队列溢出。`disabled` / `silentXxx` / `track()` 的非法入参不记账——那是没有产生事件，不是丢数据。取值表在 SPEC §3.1。
  - 条目数是协议结构约束（`LIMITS.maxDropEntries` = 64）：常规组合最多占到 63，留一个位置给溢出桶 `{ kind: 'other', reason: 'other' }`，计数一条不少。
  - 离线缓存是页面级共享的，它的丢弃（淘汰 / 过期）只能记到一本账上：先建立的 sender 认领，destroy 后释放。同页多实例时全部记在认领的那个实例上——总数不错，归属是近似的。
  - 变异核对 58 条全部有用例打红（含 H-03 / H-06 / C-26 的）：逐个丢弃点不记账、结账不清空、通道不接账本、缓存丢弃不认领或不释放、拆批每片都带账本、条目上限不折叠、schema 去掉条数 / 负数 / 采样率范围 / 布尔约束、服务端不保留。
- [x] **H-03 采样率随数据上报**（对行）
  - 位置：`packages/protocol/src/schema.ts`（context 无采样率字段）
  - 验收（P3 + P7）：`sampleRate: 0.5, apiSampleRate: 0.1, trackSampleRate: 1`，信封 context 里的采样率字段等于这三个值，服务端 `normalizeEnvelope` 保留。字段名先写进 SPEC。
  - 结果（2026-12-17）：验收全绿。字段名是 `context.sampleRates`，键名与 init 选项同名（`sampleRate` / `apiSampleRate` / `trackSampleRate`），两类信封都带，先写进了 SPEC §3.1。用例 `test/core/sampleRates.test.ts`（8 条，含 C-26 的 4 条）。
  - 取值是 `bindOptions` 收敛后的值；出口再兜一道，非有限数不写（`NaN` 序列化成 `null`，接收端会整包拒收——schema 对 `sampleRate: null` 判拒收有用例）。
  - 做这条时发现 C-26（采样率传 `NaN` 静默停发性能），一并修了。
- [x] **H-04 session 级采样**（对行）
  - 位置：`packages/core/src/behavior.ts:35`（逐事件随机）
  - 修复：对 sessionId 做一次哈希决定整会话采不采。
  - 验收（P3）：桩住随机源，`trackSampleRate: 0.5` 下同一会话 `track()` 1000 次，要么全不采，要么采到会话上限。
  - 结果（2026-12-16）：验收全绿。用例 `test/core/sessionSampling.test.ts`（6 条）。修复前实测：标成「未采中」的会话 1000 次里采了 494 次，标成「采中」的会话 400 次里只采了 208 次。
  - 没有按验收里写的「桩住随机源」做，改成了 sessionId 的纯函数（`packages/core/src/sampling.ts`）：桶位 = hash(`域:sessionId`) 归一到 [0, 1)，小于采样率的会话整段采。不掷骰子、不存状态，页面刷新、SDK 重新 init 都不变——会话是 sessionStorage 级的、跨刷新延续，「第一次用时掷一次并记住」做不到跨刷新一致。track 与 api 各自分桶，两个采样率互不牵连。
  - 写用例时抓到自己的缺陷：直接拿现成的 `hashCode` 当桶位，对 UUID 没问题，对带前缀的顺序 id 严重偏斜（实测 2 万个 `track:sess-N` 在 0.1 下只有 4.5% 落桶；`track:1`、`track:2`… 在 0.5 下 100% 落桶；长同前缀 id 0%）。加上 murmur3 的 finalize（雪崩混合）之后，四种 id 形态在 0.5 / 0.1 下都落在 ±0.5% 内。桶位均匀性有用例锁着。
  - 范围只是行为域：perf 的 `sampleRate` 仍逐事件（SPEC 的采样规格如此），没有动。
  - 变异核对：退回逐事件随机 4 条红、不做雪崩混合 1 条红、分桶不区分域 1 条红。
  - 用例里的「找一个满足条件的会话」搜索必须带上限：写第一版时是无界循环，「分桶不区分域」那个变异让它永远找不到结果，整个 vitest 挂死。
- [x] **H-05 `sdkVersion` 恒为 `0.0.1`**（实测）
  - 位置：`packages/shared/src/constants.ts:16-18`（注释说构建期替换，没有任何替换）；`packages/core/src/client.ts:77-81` 硬编码 `'0.1.0'`。
  - 修复：构建期注入包版本。
  - 验收（P3）：主通道信封 `auth.sdk.version` 等于 `packages/core/package.json` 的 `version`；行为信封同值。
  - 结果（2026-12-16）：验收全绿，用例在 `test/core/envelopeBase.test.ts`。现状与记录时不同：源码常量已经是 `0.1.0`、两条信封同源，十包版本也都是 `0.1.0`——这条现在的问题不是值错，而是靠手工同步。做成了防漂移：`shared/tsup.config.ts` 用 `define` 把 `__SDK_VERSION__` 替换成 `shared/package.json` 的 `version`（构建后核对过产物：`SDK_VERSION = "0.1.0"`，没有残留标识符）；源码直接运行时回落到字面量，回落值与十包版本各有用例锁着。这三条锁用例在现状下就是绿的，没有「先红」。
  - 十包各自独立版本（changesets 没设 fixed 组）：「任意一个包的版本就是上报的 SDK 版本」靠用例锁住，没有改 changesets 配置——那是发包策略，单独决定。
- [x] **H-06 协议加 `handled` 与 `mechanism`**（对行）
  - 位置：`packages/core/src/external.ts:22-26`（`CaptureHint` 只有 `level` 和 `tag`）
  - 验收（P3 + P7）：`client.captureException()` 上报 `mechanism: 'manual'`、`handled: true`；window `error` 事件是 `'onerror'`、`false`；`unhandledrejection` 是 `'onunhandledrejection'`、`false`。
  - 结果（2026-12-17）：验收全绿，三个取值与清单写的一致。`mechanism` 与 `handled` 是 `ErrorPayload` 的可选字段（SPEC §3.2 有取值表）；`handled` 只收布尔，`mechanism` 是开放 string。
  - 清单没写、一并定的取值：资源加载失败是 `resource`、请求失败是 `http`，这两类不是异常，不带 `handled`；Vue 是 `vue`、React 是 `react`，`handled: false`；`captureMessage` / `log` 与 `captureException` 同属 `manual` / `true`。
  - `CaptureHint` 加了 `handled?: boolean`：接住了但只是吞掉或降级时传 `false`，缺省 `true`。
  - 用例：`test/core/errorMechanism.test.ts`（4 条）、`test/browser/errorMechanism.test.ts`（5 条，含「`filterXhrUrlRegExp` 命中的失败请求计入账本」）、`test/vue/index.test.ts` 与 `test/react/index.test.ts` 各加 1 条。
- [x] **H-07 行为信封与主信封基座不一致**（实测）
  - 位置：`packages/core/src/client.ts:77-81` 对比 `packages/core/src/transportData.ts:151-155`
  - 问题：行为域的 trackerId 不走 `backTrackerId` 钩子，`page` 不清洗，版本号另一套。
  - 修复：抽一个共享的基座函数。
  - 验收（P3）：`backTrackerId: () => 'user-42'` 时两类信封的 `session.trackerId` 都是 `'user-42'`；`page` 都经过 `sanitizePageUrl`。
  - 结果（2026-12-16）：验收全绿。用例 `test/core/envelopeBase.test.ts`（H-07 段 3 条）。基座是 `TransportData.envelopeBase()`，行为信封的上下文类型直接用它（`BehaviorEnvelopeContext = EnvelopeContext`），不再另立形状。变异核对：不走钩子 / page 不清洗 / 不带 user 与 tags，各 1 条红。
  - 修复前实测：行为信封的 `trackerId` 是会话自己的 UUID（钩子返回的 `'user-42'` 只出现在主信封）；`page` 是 `location.pathname`（`/profile`，主信封是 `http://localhost:3000/profile`）。
  - 清单没写、同根因一并修的：行为信封原来不带 `context.user` / `context.tags`——`setUser` / `setTag` 只对主信封生效，与 README「随后续全部信封上报」不符。基座共用后自然一致。
  - wire 上的变化：行为/api 信封的 `context.page` 从相对路径变成与主信封相同的绝对地址（origin + pathname）。

### 5.4 批 4：诊断力

- [x] **D-01 `cause` 链**（对行）
  - 问题：没有 `.cause` 处理，没有关联错误。
  - 验收（P1 + P3）：`new Error('b', { cause: new Error('a') })` 产出两条关联错误；深度上限 5；`a.cause = a` 不死循环。
  - 与验收的出入：不是「两条事件」，是**一条事件承载整条链**——`error.causes`，由外到内，每项 `{ message, name?, stackFrames? }`。拆成两条的话，同一个失败会被数成两个错误，去重预算也要按层重复扣。层数上限 `LIMITS.maxErrorCauses`（5，到上限保留靠外的层）。`cause` 不是 Error 时同样收一项、只有 message（字符串化）。链上有环、或读 `cause` 时抛错，取到那一层为止。
  - 提取只在 `extractErrorStack` 一处，全局处理器、框架适配器、`captureException`、`log({ ex })` 都经过它。去重键不变；服务端指纹只用外层错误。
  - 隐私：每一层的 message / name / 帧走与外层错误相同的出口脱敏与截断，服务端 `normalizeEnvelope` 再做一遍二次脱敏。
  - 结果（2026-12-17）：验收全绿。用例：`test/utils/errorCauses.test.ts`（9 条：链的形态、深度、自环与互环、非 Error、读 `cause` 抛错、无 `cause`、`cause` 无堆栈、外层无堆栈、外层堆栈认不出）、`test/core/errorCauses.test.ts`（6 条端到端，读 fetch 桩里的信封）、`test/protocol/schema.test.ts`（1 条：解析后保留，超过 5 层与缺 message 拒收）、`apps/server/test/normalize.test.ts`（1 条）、`test/browser/errorMechanism.test.ts`（1 条：`window` 错误事件带出的链）、`test/core/envelope.test.ts`（1 条：出口截层与逐层脱敏）。变异核对 18 条（提取 7 条、出口映射 5 条、服务端投影 4 条、协议 2 条）全部被杀死。
  - 用真实错误写端到端用例时抓到 C-29（无函数名的帧被解析器丢掉）与 C-28（截断标记顶破上限），一并修了。

- [x] **D-02 Vitals 归因**（对行）
  - 位置：`packages/web-performance/src/metrics/getLCP.ts`（无元素）、`getINP.ts:72`（只有目标 class）、`getCLS.ts`
  - 验收（单指标层级，fake entry 带 `element`）：LCP 的 `detail` 有元素选择器、资源 URL 和三个子阶段；CLS 有最大偏移元素；INP 有目标选择器和三阶段耗时（输入延迟、处理、呈现延迟）。
  - 与验收的出入：归因字段对齐官方 web-vitals 的 attribution。LCP 的三个子阶段是 `resourceLoadDelay`（请求发起 − 页面激活）/ `resourceLoadDuration`（请求 → 响应结束）/ `elementRenderDelay`（响应结束 → 绘制），资源类才有，文本类前两个为 0；资源 URL 去 query / hash（与 RT 同策略）。CLS 的 `detail` 是最大窗口里最大的一次偏移（元素、偏移值、时刻），没有位移时不带。INP 的归因与数值主值 `duration` 平级（对象型主值，core 整体当 detail）：目标选择器 `target`、`inputDelay` / `processingTime` / `presentationDelay`、`startTime`；一次交互多条 entry 时取 `duration` 最大的那条。选择器只取标签、id、class（≤3 个）与 `:nth-child` 路径后缀（≤5 层、到 body 为止、≤128 字符），**不取文本内容与属性值**；读到一半抛错保留已取到的后缀。
  - 结果（2026-12-17）：验收全绿。用例 `test/web-performance/vitalsAttribution.test.ts`（20 条：LCP 10、CLS 5、INP 5，含选择器的隐私边界与 class / 长度 / 层数上限）。改了三个采集器，conformance 1/1 仍绿（与官方库同页双跑的偏差在容差内）。变异核对 24 条（选择器 6、LCP 归因 5、CLS 4、INP 5，另 4 条与 D-04 共用）全部被杀死。
- [x] **D-03 LoAF 长帧脚本归因**（对行）
  - 位置：`packages/web-performance/src/metrics/getLongTask.ts:29-30`（只透传容器级 attribution）
  - 方案：三档计数全量，最慢 Top-N 做脚本归因，不支持 LoAF 时保持 long-task 基线。
  - 验收：`supportedEntryTypes` 含 `long-animation-frame` 时注册观察器；投递带 `scripts` 的条目后产出 `long-frame-script` 指标行，字段对齐 `PerformanceScriptTiming`；不支持时不注册；条数受 LIMITS 约束。
  - 与验收的出入：不是引擎直接产 `long-frame-script` 行。引擎产一行 `long-frame`（主值 = 长帧次数，`detail` = 总时长 / 总阻塞 / worst / `top`——跨帧按脚本耗时降序的最慢 10 条脚本样本，字段对齐 `PerformanceScriptTiming` 并带所在帧的起点与耗时）；门面形态下 core 把 `top` 拆成逐脚本的 `long-frame-script` 行（主值 = 脚本耗时 ms，样本整体当 detail，到 `LIMITS.longFrameScripts` 截断）。这与 NT / long-task 的「结构化拆行」是同一机制：每个脚本样本有数值主值，服务端按指标名就能聚合；引擎的指标以名字为键，一个批次里放不下同名多行，拆行只能在 core 做。三档计数全量留在 long-task 上，LoAF 只加归因。
  - 探针（Chromium 131，Playwright 驱动本机 Chromium）：LoAF 条目的 `scripts` 字段齐全（`invoker: "BUTTON#b1.onclick"`、`invokerType`、`sourceURL`、`sourceFunctionName`、`sourceCharPosition`、`duration`、`forcedStyleAndLayoutDuration`、`pauseDuration`）；`file://` 页面上 `scripts` 为空——归因需要真实的脚本地址；只阻塞 30 ms 的点击不产生条目（帧没超过 50 ms）。
  - 结果（2026-12-17）：验收全绿。用例 `test/web-performance/longFrame.test.ts`（13 条：累加器 7、采集器 6）、`test/core/perfSplitRows.test.ts`（拆行 3 条）、`test/protocol/schema.test.ts`（两行带 unit 通过、已知指标名收录、限值钉在 SPEC 的数字上）。变异核对 19 条（累加器 8、采集器 4、core 拆行 6、限值 1）全部被杀死。
- [x] **D-04 SPA 软导航**（对行）
  - 位置：`getLCP.ts:54`（`store.has` 只取首次值）、`packages/core/src/transportData.ts:155`（perf 的 viewId 取 flush 时刻）
  - 验收（P5 + P3）：路由切换后新视图的 LCP 上报带新的 viewId；perf 事件的 viewId 等于采集时刻的视图。
  - 根因：性能指标只在页面隐藏时才从引擎交到门面，信封的 `context.viewId` 又是组装时刻取的——一个 SPA 会话的全部性能数据都记在最后一个路由名下。修复前的编排用例实测：page-information 的 viewId 是 `undefined`，LCP 终身只有首次值。
  - 做法：路由切换即视图边界。每个指标在定稿 / 采集时刻打上当时的视图（`IMetrics.viewId`；视图来源是新增的 `getViewId` 钩子，门面注入 `client.viewId`，不传则指标不带、其余行为不变）。LCP / CLS / INP / long-task / long-frame 在路由切换时把当前视图的值交出来（各带这个视图的 id）、从头累计，收齐后一次非紧急上报；其余指标在采到时打标。门面按 `viewId` 把一批指标拆成多个性能事件（`toPerformanceReports`），落在协议加性字段 `perf.viewId`（改动前的 schema 实测：字段被剥掉、信封照收）；服务端 `normalizeEnvelope` 取事件级，没带时不回落到信封级。
  - 与验收的出入 / 定下来的取舍：
    - 「路由切换后新视图的 LCP 上报带新的 viewId」只对**没有用户输入的导航**成立。Chromium 131 实测：首次输入之后 Chrome 不再产生 LCP 候选；新视图的内容不比此前页面上最大的内容更大时也没有候选。SDK 绕不开：有候选就按视图报，没有就不报、不造数，边界写进 SPEC §2.2 与两个 README。
    - 视图级指标扩到 CLS / INP / long-task / long-frame（验收只提了 LCP）：一个会话的 CLS / INP / 长任务记在最后一个路由名下同样是错的；「页面卡 → 路由 → 脚本 → 代码」这条链要求长任务 / 长帧带视图。
    - 没有位移的视图也报 CLS 0（与离场定稿的既有语义一致，均值才是诚实的）；没有交互的视图不报 INP，没有长任务 / 长帧的视图不报。
    - 触发导航的那次交互记在新视图名下：它的 event entry 要到下一次绘制之后才派发，耗时到新视图首帧绘制为止，软导航规范也把导航起点定在这次交互。
    - 同一个任务里的连续路由变更（重定向链）只算一次视图边界，否则刚结束的视图会被用 0 值再报一遍。
    - 新视图的 id 在路由回调之后的微任务里读、离场 flush 前再刷新一次：不依赖路由总线上订阅方的先后，路由切换与隐藏落在同一个任务里时也归对视图。
    - 引擎对事件源的路由**只订阅一次**、内部转发（CCP 结束首访期也走这条转发）。事件总线对同 id 的重复订阅是拒绝而不是替换，各指标自己订阅的话，后一个会被静默丢掉。
    - 视图定稿的上报是非紧急的，交接期间的数据由 C-31 保障。
  - 结果（2026-12-17）：验收全绿。用例 `test/web-performance/softNavigation.test.ts`（7 条，批量形态：按视图上报、首次输入后不造数、四个指标的视图重累计、重定向链、同任务内切换 + 隐藏、零重报、视图来源抛错隔离）、`test/web-performance/softNavigationImmediate.test.ts`（4 条，立即形态：CCP 经转发、路由只订阅一次、LCP 按视图、零重报）、`test/web-performance/ccpRouteRelay.test.ts`（1 条：首屏被导航打断后不再产出 ACT / CCP）、`test/web-performance/storeView.test.ts`（6 条：入库打标、收尾收集与异常隔离）、`test/web-performance/vitalsReporting.test.ts`（+3 条：三个指标的视图收尾单指标语义）、`test/web/perfView.test.ts`（1 条：门面端到端，读 beacon 里的信封）、`test/web/perfReport.test.ts`（+5 条：按视图拆分的纯函数）、`test/core/perfSplitRows.test.ts`（+3 条事件级 viewId）、`apps/server/test/normalize.test.ts`（+1 条）、`test/protocol/schema.test.ts`（+3 条）。本组变异核对 78 条全部被杀死（store 2、选择器 6、LCP 9、CLS 4、INP 5、long-task 1、LoAF 12、上报器 4、引擎编排 17、门面 5、core 与传输 8、协议 3、服务端 2），另有 1 条等价变异剔除。全量 739 passed / 10 skipped（本组新增 78 条）。
- [x] **D-05 全埋点点击**（对行）
  - 问题：点击只进面包屑。
  - 修复：`behavior.click` 开关，产出独立的 click 事件，带选择器和截断后的文本，支持黑名单，默认关。
  - 验收（P6）：开启后点击按钮，`pendingCount` 加 1，payload 的 `behaviorType` 是 `click`，文本过 `mask`；黑名单选择器不采。
  - 做法：协议加性新增 `behaviorType: 'click'` 分支（`selector?` / `tagName` / `text?` / `href?`）；采集在 browser 的 `behaviors.ts`，与 `data-track` 同一条 capture 监听、事件时刻看开关；采样、预算、consent 与 `disabled` 门控全部走 `BehaviorTracker.sendBehavior` 的既有链路，不另起一套。
  - 与验收的出入 / 定下来的取舍：
    - 兼容处理（验收没提）：`behavior` 是按 `behaviorType` 的判别联合，改动前的 schema 对含 click 的信封整包拒收（`invalid_union_discriminator`；与 PV 同包时 PV 一起丢，只有 v1.1 四类的对照包通过）。所以行为通道内再分一层：v1.1 四类与 api 事件同组，后加的 `behaviorType` 各自成组（`BatchSender.add` 的 `partition`，目的地址仍取组内载荷的 dsn）。旧服务端拒收的只是点击那一组，计入 `behavior × rejected`。
    - 文本规则比「截断后的文本」多三条隐私线：表单控件与可编辑区域一律不读（用户敲进去的内容不是「按钮上的字」）；submit / button / reset 类 input 只读 `value` 属性；读 `textContent` 不读 `innerText`（后者强制布局，每次点击触发一次就是在伤宿主）。先脱敏再截断，总长 50（标记算在内，与点击面包屑同一规则）。
    - 多带了 `tagName` 与 `href`（验收只提选择器和文本）：选择器 id 优先时看不出标签名；链接目标只有 `href` 属性拿得到，取法与 PV url 同一出口策略，`tel:` / `mailto:` / `javascript:` 不取，非 `a` / `area` 元素上的同名属性不读。
    - 黑名单 `behavior.clickIgnoreSelectors`：目标或其祖先命中即不采，计入丢弃账本 `behavior × filter`；非法选择器在采集时跳过并告警（绑定时没有 DOM，校验不了）。
    - 与 `data-track` 并存、不去重：声明式是语义层，这里是全量层，各算各的。按带 `data-track` 的元素跳过会让全量层变成「没声明的那一部分」，热力图与点击率就有偏。
    - 选择器没有抽到公共包：引擎的产物零运行时依赖、可以单独加载（oracle 一致性用例就是直接加载 dist），第一版把它挪到 utils 后 conformance 立刻红。改回引擎里一份、browser 里一份，`test/browser/selector.test.ts` 用同一张期望表跑两份并比对去注释后的源码（见 §4.0）。
    - 服务端最小集：`behavior_events` 是 `CREATE TABLE IF NOT EXISTS` 的定列表、没有迁移机制，不为新类型加列（存量卷会在写入时报未知列，整批行为事件卡在重试队列）——click 的 `tagName` / `text` / `href` 打包进既有的 `props` 列、读出时还原到顶层，Memory 与 CH 两种形态的明细经同一组纯函数保持同构。这条在真实 ClickHouse 上的往返是**推送之后才补验证的**（2026-12-17）：`7bbae7b` 推上去的时候只有不连库的纯函数用例，汇报里写了「没验证」，被问「可以推送了嘛」时却没把这个缺口带回来就推了。补法：修掉 S-01 的 DDL 逗号、起一个全新卷，给 `apps/server/test/ch-equivalence.test.ts` 加上 click 事件与 `props` 列的断言，在真实 ClickHouse 24.8 上 6 / 6 通过；对着真库把打包、还原、明细各改坏一次都被它抓住。
  - 结果（2026-12-17）：验收全绿。用例 `test/browser/autoClick.test.ts`（14 条：默认关、字段、脱敏与截断的先后、表单控件与可编辑区域、链接目标、读不了的目标不抛异常、黑名单与丢弃账本、与 `data-track` 并存、会话采样、选项绑定）、`test/core/behaviorPartition.test.ts`（5 条：分组的定量 / 离场 / 失败回调 / 行为通道分组 / api 不分组）、`test/web/facadeClick.test.ts`（2 条：门面透传）、`apps/server/test/behaviorClick.test.ts`（5 条，不连库）、`apps/server/test/ch-equivalence.test.ts`（推送后补：明细一致那条加了点击断言，另加一条「专属字段落在 props 列」；要设 `CLICKHOUSE_URL` 才跑）、`test/protocol/schema.test.ts`（+2 条）、`test/browser/selector.test.ts`（15 条：同一张期望表跑引擎与 browser 两份选择器，外加一条源码一致性）。本组变异核对 71 条全部被杀死：点击采集 20、分组 7、选项绑定 3、选择器 16（两份各 8）、服务端 8、协议 3、曝光 14。第一轮 4 条存活：2 条是用例区分不出来（`use` 元素上取了个归一后为空的地址；监听器里的异常 `not.toThrow` 抓不到），补了用例；2 条是等价变异（属性记录里多余的 `hasAttribute` 判断、MutationObserver 回调里多余的 `boundClient` 判断），删了代码并把「destroy 后断开监听」改成直接断言 `disconnect`。
- [x] **D-06 曝光支持动态 DOM**（对行）
  - 位置：`packages/browser/src/behaviors.ts:219-227`
  - 问题：只在 init 和 load 扫描一次，注释却写「轮询扫描」；还向宿主 DOM 写 `data-expose-done` 属性。
  - 验收（P6）：load 后动态插入 `[data-expose]` 并让 IntersectionObserver 桩报告相交，600ms 后 1 条 expose；宿主 DOM 无新增属性。
  - 做法：MutationObserver 监听整篇文档的节点新增与 `data-expose` 属性变化（`childList` + `subtree` + `attributeFilter`），新出现的元素交给 `registerExpose` 登记一次（WeakSet 去重）；停留定时器从挂在元素上的属性换成 WeakMap；`destroy()` 时断开、重新 init 时重接；`load` 事件的第二次扫描不再需要。
  - 与验收的出入 / 定下来的取舍：
    - 「宿主 DOM 无新增属性」按更严的口径做：连 SDK 自己的属性也不往元素上挂（原来有 `__exposeTimer`）。
    - 监听范围收窄到节点新增与这一个属性，回调里先按 `nodeType` 滤掉文本节点——文本更新是最常见的变更，不能让它走到后面靠抛错被拦下。
    - 监听是常开的，没有 `data-expose` 的页面也付这份开销：懒启动做不到，首屏没有、之后才插入第一个 `data-expose` 元素的页面正是这条验收要覆盖的形态，它只能靠监听发现。开销压到了「每条记录对新增节点做一次子树查询」。
    - 属性记录不分增、删、改，一律交给登记函数：它自己会去重，不必先判断属性还在不在。
  - 结果（2026-12-17）：验收全绿。用例 `test/browser/exposeDynamic.test.ts`（10 条：验收场景、宿主 DOM 无新增属性、整棵子树、属性后加、移除再插回不重复、移出视口清定时器、重复相交、监听范围、destroy 断开与重接、读不了的新增节点不抛异常）——此前曝光没有任何直接用例。变异核对 E 组 14 条全部被杀死。
- [x] **D-07 堆栈解析测试**（对行；实测 V8 与 JSC 的基本帧可解析）
  - 位置：`packages/utils/src/parser.ts`；`test/utils/` 下没有它的测试。
  - 验收（P1 表驱动）：V8（含 `async` 帧和 eval 帧）、JSC（`@` 形式、`[native code]`、eval 帧）、Gecko（含 `columnNumber` 回落）三组 fixture，每帧断言 url、func、line、column。
  - 结果（2026-12-17）：验收全绿，用例 `test/utils/stackParser.test.ts`（19 条）。两类样本：静态 fixture 覆盖 V8（常规 / 构造 / async / webpack / file 协议、无函数名帧的六种地址、原生帧、eval 帧）、JSC（`@` 形式、代码类型当函数名、匿名帧、`[native code]`）、Gecko（带列号、匿名、eval、`columnNumber` 回落）；运行时生成的真实 V8 堆栈（同步、async、eval、匿名回调）逐帧与原始文本的行列号对照——静态样本是照格式手写的，真实样本用来证明格式确实长这样。
  - 解析本身没有需要改的地方：三种引擎的常规帧与 eval 帧，修复前就对。用例抓到的是三个缺口，一并修了：C-27（回落抛错，整条错误丢）、C-29（无函数名的帧被丢）；另外 `<anonymous>`、`[native code]` 原来当成真实地址原样报上去，改成 `null`。
  - 没覆盖：JSC 的 eval 帧（没拿到可靠样本，不凭印象写 fixture）。
- [x] **D-08 默认噪声忽略表**（对行）
  - 验收（P3）：不配 `ignoreErrors` 时，`ResizeObserver loop limit exceeded` 和 `chrome-extension://` 来源的错误不上报；用户配置时与默认表合并。
  - 收什么：只有两类公认没有诊断价值的噪声——`ResizeObserver loop …` 两类消息（整条消息匹配，兼容 `Uncaught ` 前缀与结尾句号）；顶层帧来自浏览器扩展的错误（`chrome-extension` / `moz-extension` / `safari-web-extension` 等，以及 WebKit 的 `webkit-masked-url://`）。`Script error.` 不收——那是真实的跨域脚本错误，只是信息少，修法在页面（给 script 加 `crossorigin`）。
  - 怎么生效：只作用于自动采集，手动上报不受影响（业务自己决定要报的）。先于用户的 `ignoreErrors` 判定，命中计入丢弃账本（`error × filter`），接收端看得到少了多少。只看顶层帧：扩展只出现在更深的帧里，说明是扩展调用了页面代码、错在页面，照常上报。`disableDefaultIgnores: true` 关闭整张表，用户的 `ignoreErrors` 仍然生效。
  - 结果（2026-12-17）：验收全绿，用例 `test/core/defaultIgnores.test.ts`（22 条：端到端 8 条——从 fetch 桩里读信封并核对账本，`isDefaultIgnored` 表驱动 14 条）。变异核对 11 条（规则 5 条、接线 5 条、选项绑定 1 条）全部被杀死。
- [x] **D-09 手动上报的上下文与手动面包屑**（对行）
  - 位置：`packages/core/src/external.ts:22-26`
  - 修复：`CaptureHint` 加 `extra`、`tags`、`fingerprint`；新增 `client.addBreadcrumb()` 并从门面转出。
  - 验收（P3）：`client.captureException(err, { extra: { orderId: 1 }, tags: { plan: 'pro' } })` 的对应字段出现在信封里；`addBreadcrumb` 的条目出现在下一个错误事件的 `breadcrumbs`。
  - 定下来的形态（与验收草图的出入）：
    - 事件级上下文三个字段都落在**事件**上：`error.extra`（结构化数据）、`error.tags`（事件级标签）、`error.fingerprint`（自定义分组键）。`tags` 不并入信封级 `context.tags`——一个信封最多装 10 条事件，并进去会串到别的事件上。
    - `log()` 与 `captureException` / `captureMessage` 接受同一组字段。
    - `fingerprint` 只管服务端分组（`hash('custom|' + fingerprint)`，脱敏后的原值留在 `customFingerprint`）；SDK 的流量去重键不变——去重管流量，指纹管分组。
  - 入口做 JSON 快照与限值（`core/structuredData.ts`，与 track 的 props 共用一套规则，原先 `behavior.ts` 里的 `sanitizeProps` 挪到这里）：键数 ≤32 截断；序列化 >2048 字符整个不带、事件照发并告警；抛错 getter 的属性跳过。出口（`toErrorEvent`）再走一遍，盖住 `beforeDataReport` 钩子改过的数据。键数与体积是语义约束，不进 schema——超限的信封照收、两端各自截断；进了 schema 就是整包拒收，连坐同批事件。
  - 手动面包屑：`addBreadcrumb({ message, category?, level?, data? })`，wire 上是 `{ type: 'Customer', category（缺省 manual）, data: { …, message }, level（缺省 info） }`；`data` 与 `extra` 同上限；`beforePushBreadcrumb` 钩子与环形上限照常生效。core / browser / web 三层都转出，另有 `client.addBreadcrumb`。
  - 服务端：`normalizeEnvelope` 保留 `error.extra` / `tags`（二次脱敏 + 兜底截断），自定义指纹改写 `fingerprint` 并留下 `customFingerprint`。
  - 结果（2026-12-17）：验收全绿。用例 `test/core/manualContext.test.ts`（28 条，读的都是 fetch 桩里的信封）、协议 3 条（解析后保留、形状不对拒收、键数不进 schema）、服务端 4 条（保留并二次脱敏、兜底截断、自定义分组键、指纹算法的已知答案）。本组变异核对合计 61 条全部被杀死，构成见 E-03。顺带修了 C-30，S-03 随本条收口。

### 5.5 批 5：对外能力

业界成熟的浏览器监控 SDK 的公开 API 面里有、这里没有的能力（2026-12-17 对照源码核过；「对行」是读码确认没有，「待确认」是结构上成立、触发条件没有实证）。按工程依赖排：E-01 / E-02 是传输层，小程序（§5.6）与 Web Worker（E-09）都依赖它。哪些补、哪些不补按五条不变量判定，不做的及理由在 §2。

- [x] **E-01 可注入的传输适配**（对行）
  - 位置：`packages/core/src/batchSender.ts`（直接调全局 `fetch`、`navigator.sendBeacon`、`CompressionStream`）、`packages/core/src/idbCache.ts`（直接用 `indexedDB`）、`packages/core/src/lifecycle.ts`（直接监听 `window`）；`MonitorClient` 没有注入口。ARCHITECTURE §2.1 写的「transport/storage 皆可替换」目前只在 `BatchSender` 的构造参数里成立，业务侧到不了。
  - 修复：定义运行时适配接口（发请求、离场发送、存储、离场 / 恢复信号），`init` 可注入；缺省是现在的浏览器实现。
  - 验收（P2）：注入一个记录调用的适配，信封经它发出、不再调全局 `fetch`；不注入时现有传输用例全部不变；注入的适配抛错不逃逸。
  - 定下来的形态：适配 `RuntimeAdapter` 定义在类型包（`packages/types/src/runtime.ts`，`InitOptions` 要引用它）。`request(url, { method, headers, body, keepalive, timeoutMs, withCredentials }) → { ok, status, getHeader }` 是唯一必填的成员；`sendBeacon` / `storage` / `onLeaving` / `onActive` / `onOnline` 缺哪个用哪个的浏览器实现（`packages/core/src/runtime.ts` 的 `browserRuntime`，就是此前散在 `batchSender.ts` 与 `lifecycle.ts` 里的全局调用）。注入口只有 `init({ runtime })` 一个，首次 init 生效。与清单草图的出入：① 请求合约停在「一次请求」这一层，重试不交给适配——适配只负责把这一次发出去、把这一封存起来，重试 / 退避 / Retry-After / gzip / 拆批 / 丢弃记账 / 重放单飞都留在 `BatchSender`；② SDK 自己给每次请求设停等上限（`timeoutMs` 加 1 秒宽限），适配挂起不返回时按网络失败处理，照常重试、落缓存；③ `DropReason` 从 core 挪到类型包（注入的存储报缓存淘汰 / 过期要用它），core 原处转出，调用方不用改导入；④ 两条通道在构造时就用缺省适配绑好信号（直接构造 `BatchSender` / `BehaviorTracker` 的既有用例因此一条没改），init 注入适配时换绑——换绑先摘掉缺省适配的订阅，否则同一份存储会被新老两个联网信号各重放一遍。
  - 结果（2026-12-18）：验收全绿。用例 `test/core/runtimeAdapter.test.ts`（28 条）；现有传输用例一条没改、全量全绿。与 E-02 合计变异核对 65 条，杀死 64，等价存活 1（重试耗尽落库时不消化存储的 reject：拒绝会被上一层 flush 的 catch 接住，对外结果一样）。其中 6 条第一轮存活，都是用例缺口，补齐后才被杀死：缺省实现自己读 Retry-After、给请求设超时中断（走注入适配的用例测不到缺省实现）、重放大信封不带 keepalive、存储写入失败的 reject（用例原本没有牙，见 §4.2）；另两条属于 E-02，记在下面。
- [x] **E-02 自定义请求头与请求选项**（对行）
  - 位置：`packages/core/src/batchSender.ts`（请求头只有 `Content-Type`）；信封级钩子 `configReportUrl` 只能改地址。
  - 修复：`transportOptions`——静态请求头、每次发送前求值的请求头函数、`withCredentials`。
  - 验收（P3）：配置 `headers: { 'x-tenant': 'a' }` 后 fetch 桩收到该请求头；函数形态每次发送时求值；beacon 通道带不了请求头，文档写明。
  - 定下来的形态：`transportOptions: { headers?: 对象 | () => 对象, withCredentials?: boolean }`，绑定时校验（不是对象、`headers` 既不是对象也不是函数——整项忽略并各告警一次），静态请求头绑定时清洗一次，函数形态每个请求尝试求值一次（重试时重新取，刷新令牌用），结果当场清洗。`Content-Type` 归 SDK 不可覆盖；请求头名不合法、值含换行、值不是字符串 / 数字 / 布尔的条目丢弃并告警（发送时刻的告警只报一次）；函数抛错或返回的不是对象，这一次只带 SDK 请求头、照常发出。两条通道与离线重放都带。与清单草图的出入：「beacon 带不了请求头」没有停在文档写明——配了请求头之后离场发送改走带请求头的 keepalive 请求（只发一次不重试，失败落离线缓存）。理由：不带请求头的 beacon 到了要鉴权的网关只会被拒，那时数据是整段丢掉的，比离场请求偶尔发不出去更糟。请求头是函数时哪怕求值结果是空对象也不走 beacon（事先不知道结果）。
  - 结果（2026-12-18）：验收全绿。用例 `test/core/transportOptions.test.ts`（21 条）。变异核对与 E-01 合计，见上；第一轮存活的 2 条是函数返回的请求头不清洗、数组当请求头对象。
- [x] **E-03 全局附加上下文 `setContext`**（对行；与 D-09 同组做，协议改的是同一处）
  - 位置：`packages/core/src/client.ts`（只有 `setUser` / `setTag`）。
  - 修复：`setContext(name, obj)` / `clearContext()`，随信封 `context.extra` 上报（值级脱敏、体积上限；字段名先写进 SPEC）。
  - 验收（P3 + P7）：`setContext('checkout', { step: 2 })` 后两类信封的 `context.extra.checkout` 等于 `{ step: 2 }`；`clearContext` 后不带；含手机号的值被遮蔽；服务端 `normalizeEnvelope` 保留。
  - 定下来的形态：`context.extra` 是 `{ [name]: {…} }`，两类信封共用基座所以都带；`obj` 是调用时刻的 JSON 快照（与事件级 `extra` 同上限：键数 ≤32、序列化 ≤2048 字符）。命名上下文最多 8 个，超出拒绝新项并告警，替换已有的名字不受限——个数上限卡的是内存和每个信封多带的体积，不该惩罚更新。`setContext(name, null)` 删掉一个；`clearContext()` 清空全部，不动 `user` 与 `tags`（登出时配合 `setUser(null)`）。上下文属于 client 实例。字段名先写进 SPEC §3.1 / §3.3；用改动前的 schema 实测过：新字段被剥掉、信封通过。
  - 服务端：`context.extra` 逐个名字过兜底（键数 / 体积 / 二次脱敏）后留在归一化结果里。第一版只兜了外层对象，里面每个命名上下文没受限，用例抓到后改的。
  - 结果（2026-12-17）：验收全绿。用例 `test/core/setContext.test.ts`（22 条：E-03 18 条、C-30 4 条）、协议 1 条（schema 保留 + 限值钉在 SPEC 的数字上）、服务端 2 条。本组（与 D-09 合计）变异核对 61 条全部被杀死：快照规则 9、手动入口 11、`setContext` 9、信封基座 3、事件出口 6、行为信封 1、track props 2、限值常量 3、协议 schema 4、服务端 13。其中 2 条（限值常量 8 → 9、20 → 25）第一轮存活：用例按 `LIMITS.xxx` 写期望值，常量一改期望跟着改——补了一条把五个限值钉到 SPEC 数字的用例后才被杀死。
- [x] **E-04 帧的业务代码标记与帧改写**（对行）
  - 位置：`packages/core/src/envelope.ts`（`toStackFrames`）；服务端 `computeFingerprint` 取首帧，不看它是不是业务代码。
  - 修复：`stackFrames[].inApp`（按 `inAppInclude` / `inAppExclude` 判定，缺省排除 `node_modules`、浏览器扩展、SDK 自身）；`rewriteFrames` 入参（按规则改写帧 URL，配合 SourceMap 匹配）。
  - 验收（P1 + P7）：`node_modules` 里的一帧 `inApp: false`、业务帧 `true`；自定义规则覆盖缺省；改写规则命中后帧 URL 是改写后的值；schema 解析后保留。服务端指纹改取第一个 `inApp` 帧，放进 §6 跟进。
  - 定下来的形态：`stackFrames[].inApp` 是可选布尔（协议加性字段；字段先写进 SPEC §3.2，并用改动前的 schema 实测过——外层帧与错误链的帧都带 `inApp` 的信封整包通过、字段被剥掉，记在 §3.5）。判定不在组装信封时做，而在上报前、去重之前（`TransportData.beforePost`）：先按 `rewriteFrames` 改写地址，再依次看 `inAppExclude`（false）、`inAppInclude`（true），都没命中用缺省表——`node_modules/`、浏览器扩展协议（与默认噪声忽略表同一组）、SDK 自身的包名 `@simple-monitor/` 为 false，其余 true；没有 URL 的帧 false。错误链每一层的帧同样判定。与清单草图的出入：① 「SDK 自身」按包名 `@simple-monitor/` 认，不按 `simple-monitor` 认——仓库目录名里带这几个字的业务代码（比如本仓库的目录）会被误判；② 去重键不只服务端改，SDK 的 errorId 也改按定位帧（第一个业务帧）——两层本来就该是同一口径，而且修复前库里抛出的错误在 SDK 侧有同样的问题：首帧都在同一个库位置，同一句报错共用一份去重预算，后面的错误到不了服务端；③ 服务端指纹没有放进 §6，本组一起改了（`apps/server/src/ingest/normalize.ts` 的 `locateFrame`，与 SDK 各写一份）。定位帧的回落两层一致：没有 true 的帧取第一个没带标记的帧（旧版 SDK 的信封），也没有时取首帧。带 `inApp` 的信封第一次出现时，库里抛出的错误会从原来的分群里分出来，是一次性的（SPEC §3.4）。已判定的帧不再判定（重复上报时改写不叠加）；被 `beforeDataReport` 钩子换成新数据的错误没经过判定，帧上不带 `inApp`，服务端按首帧算。
  - 结果（2026-12-18）：验收全绿。用例 `test/core/frameRules.test.ts`（27 条）、协议 1 条、服务端 3 条（`apps/server/test/normalize.test.ts`）；H-01 的去重键用例一条没改（没带标记的帧仍是首帧）。协议那条用例写在 schema 改动之后，没能看到它红——旧行为由对旧产物的探针体现。变异核对 40 条：39 条被杀死，1 条等价（去掉 `frameRules` 字段的缺省值——帧判定只在 `apikey` 绑定之后才执行，选项绑定与它紧挨着同步完成，缺省值在真实控制流里走不到；留着它是因为非可选字段得有初值）。其中 2 条第一轮存活，是用例数据不够狠：带 `g` 标志的正则那条要造「业务用过的正则、lastIndex 不为 0」（调用前是 0 时去掉显式归零是等价变异，见 §4.0），服务端「回落到没标记的帧」那条要造「非业务帧与没标记的帧混在一起」的数据。
  - 体积门禁超限后的归因（2026-12-18）：core 比上一版多 1192 B gzip，其中 `frames.ts` 模块本身 736 B、三条改写规则的告警 84 B，其余是接入点（信封带 `inApp`、选项绑定、上报前调用、导出）与模块顺序变化。逐行看下来发现三处重复实现，提交前收掉了：`frames.ts` 平行写了一份模式数组校验与一份带 `g` 标志保护的匹配函数（见 §4.0）；`compileFrameRules` / `classifyFrames` / `applyFrameRules` 没有外部使用者却导出了。现在 `matchesPattern` 在 `matchPattern.ts`，transportData / options / frames 三处共用；`inAppInclude` / `inAppExclude` 复用 `bindPatternArray`，顺带让 `ignoreErrors` / `allowUrls` / `denyUrls` 在「不是数组」时也告警（此前静默忽略，用例先红后绿）；包的导出只剩 `locateFrame`。增长是功能本身，限值按规则上调（protocol +88 B，其中 76 B 是字段上的一行注释）。
- [ ] **E-05 会话空闲超时可配**（对行）
  - 位置：`packages/core/src/session.ts`（会话 id 存 sessionStorage、没有过期：会话就是标签页的生命周期）。
  - 修复：`sessionIdleTimeout`（缺省 30 分钟，`0` 关闭）。取 sessionId 时更新活动时刻，超过阈值换新 id；trackerId 不变。
  - 验收（P2）：假时钟下 29 分钟不发事件、再发仍是同一个会话；31 分钟后换新；`0` 时永不换；存储不可用时的内存会话同样生效。
  - 连带：会话级采样（H-04）按 sessionId 分桶，换会话后重新分桶——写一条用例锁住「同一会话内判定不变」。
- [ ] **E-06 自定义性能标记**（对行；新能力）
  - 问题：业务自己的 `performance.mark` / `measure` 不会上报，只有代码测速 `time()`。
  - 修复：`customMarks: { prefix }` 开关——带该前缀的 `measure` 作为 perf 指标行上报（名称去掉前缀）；未开启时不注册任何监听。
  - 验收（P5）：开启后 `performance.measure('app:hydrate', …)` 产出一行 `custom-hydrate` 的 perf 指标；不带前缀的不报；未开启不报；同一条 measure 只报一次。
- [ ] **E-07 `console.error` 可选转为错误事件**（对行；新能力）
  - 位置：`packages/browser/src/handleEvents.ts`（console 只进面包屑）。
  - 修复：`captureConsoleErrors`（缺省关）。开启后 `console.error` 产一条 `LOG_ERROR`，`mechanism: 'console'`，走手动日志同一个去重键口径（防刷屏）。
  - 验收（P4，独占文件）：开启后 `console.error('boom')` 发一条 `LOG_ERROR`；`silentConsole` 时仍不报；缺省不报；刷屏 100 次不超过去重阈值。
- [ ] **E-08 `dsn` 格式校验**（对行）
  - 位置：`packages/core/src/transportData.ts`（`bindOptions` 只校验是不是字符串）。
  - 修复：`init` 时用 `new URL(dsn, location.href)` 校验；不合法记错误日志并返回 `false`，不装载采集器。接受绝对 http(s) 地址与根相对路径。
  - 验收（P3）：`'not a url'`、`'http://'` 返回 `false` 且不发任何请求；`'/report'`、`'https://x.com/report'` 照常。
- [ ] **E-09 Web Worker 内的错误**（待确认；依赖 E-01）
  - 问题：Worker 全局作用域没有 `window` / `document`，现有的错误捕获、传输、离场监听都挂不上。
  - 做法：先做可行性探针——`error` / `unhandledrejection` 事件、`fetch`、IndexedDB 在 Worker 里的可用性，没有 `sendBeacon` 和 `pagehide` 时离场靠什么触发。可行再做独立入口；不可行就把边界写进 README。
- [ ] **E-10 页面崩溃检测**（待确认）
  - 问题：渲染进程崩溃后页面直接消失，SDK 来不及上报，下一次加载也不知道上次是崩溃。
  - 做法：先做可行性探针——bfcache 恢复、被浏览器丢弃的后台标签页会不会误报。可行再做（崩溃后的下一次加载补报一条 `mechanism: 'crash'`）；误报压不住就不做，把结论记在这里。
- [ ] **E-11 微前端下的归属**（待确认）
  - 问题：页面级采集每页只装一次、同一时刻一页一 client。子应用各自 `init` 时后者被忽略，事件全部记在先 `init` 的那个项目下；子应用沙箱里的全局错误到不到得了真实 `window` 没有实证。
  - 做法：先在主流微前端框架里实测（全局错误能否捕获、路由事件是否可见）。能捕获就只补「多项目归属」的文档说明；捕获不到再做按路由归属的多实例。

### 5.6 批 6：小程序

ADR-10 两步走：`packages/wx` 原生微信包打底，`packages/uniapp` 适配层叠加（只服务小程序编译目标）。2026-12-17 立项，依赖 E-01——`wx.request` 没有流式压缩，小程序里没有 `fetch`、`sendBeacon`，离场靠 `App.onHide`。

仓库里没有过小程序实现：`packages/wx-miniprogram` 是一个 8 行的占位包，2026-06-22 的提交 `192e4d8` 连同配置删除。core 里留着的是骨架——`isWxMiniEnv`、`getCurrentRoute`、`TransportData.wxPost`（发旧的逐条格式，服务端只收 v1 信封，接不通）、`configReportWxRequest`、`WxSilentEventTypes`。协议只加一个可选字段（PV 的 `scene`），服务端不用动。

验证深度如实声明：CI 无真机，用模拟 wx API 的单测加协议契约测试，真机冒烟由用户来做。下面的条目是新能力；里面的 wx API 形态是按对官方文档的了解写的，动手前逐项对照官方文档核对。

- [ ] **W-01 包骨架与运行时适配**（新能力）
  - 内容：`packages/wx`（`@simple-monitor/wx`）；运行时适配层实现 E-01 的接口（`wx.request` 批量、`wx.setStorageSync` 缓存、`App.onHide` / `onShow` 当离场 / 恢复）；`init(options)` 包装 `App()`，拿不到 `App` 时返回 `false`。
  - 验收（P2，模拟 wx API）：`init` 后发一条错误，`wx.request` 桩收到 v1 信封且过 `TransportEnvelopeSchema`；`onHide` 触发后缓冲立即发出；缓存重放确认 2xx 才删。
- [ ] **W-02 错误捕获**（新能力）
  - 内容：`App.onError`、`wx.onUnhandledRejection`、`App.onPageNotFound`、页面与组件的 `onError`；`silentWxOnError` 等既有开关生效；`mechanism` 取值 `appOnError` / `onunhandledrejection` / `pageNotFound`。
  - 验收（P2）：四种来源各产一条 error 事件，`mechanism` 与 `handled: false` 正确；保留宿主原有的 `onError` 回调；页面栈里有页面时 `url` 是当前页面路径。
- [ ] **W-03 HTTP 监控**（新能力）
  - 内容：覆写 `wx.request`；`statusCode >= 400` 或失败进 `error.http`，成功进 `kind api`；`filterXhrUrlRegExp`、超时判定沿用 web 的口径。
  - 验收（P2）：500 产一条 `HTTP_ERROR` 且 `mechanism: 'http'`；200 产一条 api 事件（受 `apiSampleRate`）；SDK 自身的上报地址被跳过；业务的 `success` / `fail` / `complete` 回调照常执行。
- [ ] **W-04 PV 与来源归因**（新能力）
  - 内容：启动与页面 `onShow` 产 `page_view`；`wx.getLaunchOptionsSync()` 的 `path` / `query` / `scene` / `referrerInfo.appId` 作为归因，`scene` 是协议加性字段（先写进 SPEC）。
  - 验收（P3 + P7）：冷启动产一条 PV，`url` 是 `pages/index/index`，带 `scene: 1001`；页面切换各产一条；同页面重复 `onShow` 去重；schema 解析后 `scene` 保留。
- [ ] **W-05 停留与曝光**（新能力）
  - 内容：页面 `onShow` / `onHide` 的可见时长进 `page_dwell`（后台时间不计）；`wx.createIntersectionObserver` 曝光，选择器与停留阈值沿用 web 的 `data-expose` 约定。
  - 验收（P6）：`onShow` → 假时钟 5 秒 → `onHide` 产一条 `activeMs: 5000`；切后台的时间不计；相交 600ms 产一条 `expose`，未到阈值不产；同一选择器每个页面只产一条。
- [ ] **W-06 埋点**（新能力）
  - 内容：`track()` / `time()` 原样可用（走 core）；声明式埋点用组件 `behavior` 包装器，不往宿主的 WXML / dataset 写标记。
  - 验收（P6）：`track('pay', { amount: 1 })` 产一条 `behaviorType: 'track'`；LIMITS 与 web 一致（name / props 键数 / 序列化体积）。
- [ ] **W-07 性能**（新能力）
  - 内容：`wx.getPerformance()` 的 `appLaunch` / `firstRender` / `route` 映射成 perf 指标行；不支持时静默跳过，不造假数。
  - 验收（P5）：模拟 `getPerformance` 返回三条 entry，产三行 perf 指标；基础库不支持时不产任何 perf 事件、不抛错。
- [ ] **W-08 隐私与口径对齐**（新能力）
  - 内容：web 侧已落地的出口脱敏、丢弃账本、采样率上报、行为预算在 wx 通道同样生效（都在 core，这里是接线核对）。
  - 验收（P7）：wx 信封的 `context.sampleRates` / `dropped` 与 web 同形；`page_view` 的 `query` 里的凭证被遮蔽。
- [ ] **W-09 uniapp 适配层**（新能力；依赖 W-01 至 W-08）
  - 内容：`packages/uniapp`——Vue 插件（`app.use`）接 `app.config.errorHandler` 与 `onUnhandledRejection`，页面级 mixin 取 `onShow` / `onHide`；运行时层复用 wx 包。
  - 验收（P6）：用 Vue 的 `createApp` 加插件，`errorHandler` 捕到的错误上报为 `mechanism: 'vue'`；mixin 的 `onShow` / `onHide` 产 PV 与停留；不重复上报。
- [ ] **W-10 收尾**（对行）
  - 内容：下线 `TransportData.wxPost` 与 `configReportWxRequest`（发旧格式，接不通）；`isWxMiniEnv` 分支改走信封通道；接入文档写 `request` 合法域名与基础库门槛；体积门禁补两个入口。
  - 验收：全仓没有把旧逐条格式发出去的路径；`pnpm size` 覆盖 `wx` 与 `uniapp` 入口；README 的接入示例在模拟环境里跑通。

## 6. 服务端与门禁最小集

只保留验证 SDK 数据所需的几项。

- [x] **S-01 ClickHouse DDL 语法错误**（对行）
  - 位置：`docker/clickhouse/init.sql:131`（类型与 COMMENT 之间多了逗号，全新卷初始化失败）
  - 验收：全新卷 `docker compose up`，三容器 healthy。
  - 结果（2026-12-17）：验收通过。先复现——用带错的 init.sql 起全新卷，ClickHouse 初始化时 `DB::Exception: Syntax error`（`behavior_events` 表的 `behavior_type` 行），容器退出。去掉那个逗号后，用独立的 compose 项目名（`-p sm-verify`，不碰已有的容器和数据卷）起全新卷，三容器 5 秒内 healthy；本机 5432 被别的项目占用，postgres 的宿主端口用 override 文件映射到 15432（容器内不变）。随后在这个全新卷上实跑了 `ch-equivalence`（6 / 6）与 `pg-metadata`（5 / 5），验证完 `down -v` 清掉。
- [ ] **S-02 PG 批量 upsert 同批同指纹抛错，整信封进死信**（对行，依据 PostgreSQL 文档语义，未实机执行）
  - 位置：`apps/server/src/storage/pg/pg-issue.store.ts:21-33`、`apps/server/src/ingest/ingest.service.ts:46-47`
  - 修复：入参先按指纹折叠。
  - 验收（`apps/server/test/pg-metadata.test.ts`）：`upsertIssues(KEY, [fp × 3])` 不抛，只剩 1 行，`first_seen` 取最小。
- [x] **S-03 协议新字段的承运**（对行）
  - 验收（`apps/server/test/normalize.test.ts`）：`normalizeEnvelope` 保留 H-02、H-03、H-06、D-09 新增的字段。
  - 结果（2026-12-17）：`normalizeEnvelope` 保留 H-02 / H-03 / H-06 / D-01 / D-09 / E-03 的全部新字段——`error.mechanism` / `handled` / `causes` / `extra` / `tags` 落到归一化事件上，自定义分组键改写 `fingerprint` 并留下 `customFingerprint`，`context.sampleRates` / `dropped` / `extra` 留在归一化结果里；没带时不留键。落库列未扩展（归一化只到事件投影这一层，落库归存储层）。用例在 `apps/server/test/normalize.test.ts`（「协议加性扩展的保留」一组）。
- [ ] **S-04 CI 加 ClickHouse 与 Postgres 容器**（对行）
  - 位置：`.github/workflows/ci.yml` 无 services；`apps/server/test/ch-equivalence.test.ts:111`、`pg-metadata.test.ts:19` 是 `skipIf(!URL)`。
  - 验收：CI 日志里两组各 5 条用例执行而不是 skipped；等价性用例扩到 `visitsReport`、`apiMonitorReport`、`traceLookup`、`errorDetail`。
- [x] **S-05 体积门禁**（实测：core 22073 B，预算 21446 B）
  - 位置：`.github/workflows/ci.yml` 无 size 步骤；`scripts/size-check.mjs:9` 的注释说 CI 会执行。
  - 验收：`pnpm size` 退出码 0；CI 有该步骤；注释与事实一致。
  - 结果（2026-12-15）：三条验收全绿。门禁整个重建，不只重定基线：
    - 旧规则「只降不增、不许上调」的实际结果是功能增长后预算没法合理更新，门禁又从没接进 CI（2026-10-09 那次提交的说明写了「CI build 后执行」，但 `ci.yml` 里一直没有这一步），红了没人看见。改成业界通行做法：限值可以上调，但只能通过改 `scripts/size-budget.json`（或 `pnpm size --update`），改动进 diff、提交说明里写原因。
    - 限值改紧：记录时实测 + 余量，余量取 2% 与 64 B 的大者，只吸收 zlib / 平台间几个字节的误差。旧的 20% 余量在 core 上能悄悄涨 4 KB 不报警。
    - 补量 `web` 的 `react.mjs` / `vue.mjs` 子路径入口（此前无人管）；共 12 个入口。
    - CI 在 build 之后执行 `pnpm size`；失败消息给出瘦身与显式上调两条路。
  - 量纲没动（发布产物入口的 gzip 字节），所有历史数字仍可比。
  - 脚本有用例（`test/scripts/sizeCheck.test.ts`，15 条）：它进了 CI，自己的 bug 会拦住所有提交。写用例时抓到一个缺陷——`packages` 目录不存在时脚本直接抛 ENOENT。
  - 现行限值见 `scripts/size-budget.json`（重定时合计 57138 B，12 入口；之后的上调见下面各条，现值以 `pnpm size` 输出为准）。未做的后续：core 是最大的包，值得单独看一轮有没有可瘦的依赖或死代码——这是优化工作，不属于门禁本身。
  - 第一次显式上调（批 1 第 4 组）：browser 实测 6878 → 7101 B（+223 B；取消留痕、fetch 请求头来源、抛出值规范化都是必要代码，可合并的重复已合并），限值 7024 → 7248，按脚本自己的余量规则算。
  - 更正（批 1 第 5 组）：第 4 组曾在这里写「protocol（16 B）与 web（48 B）的限值比现行实测偏松，合计 64 B」，那是心算余量规则得出的错结论。用脚本的 `computeLimit` 复算，两条的现限值正是规则对当前实测给出的值，并没有偏松。限值该不该动，一律以 `computeLimit` 的输出为准。
  - 随 C-23 收紧（批 1 第 5 组，只降不升）：`shared` 624 → 224（实测 145 B）、`types` 2192 → 2080（实测 2011 B）、`core` 22528 → 22496（实测 22043 B）。`web-performance` 实测涨 41 B（reportCallback 抛错隔离），仍在现限值内，限值不动。
  - 第二次显式上调（批 1 第 6 组）：browser 7248 → 7312（实测 7161 B）、utils 7456 → 7584（实测 7425 B），均按 `computeLimit` 计算。增长来自本组的路由判定、PV url 出口策略、白屏调度。门禁当时是绿的，但两个包的余量掉到 87 B / 31 B，低于规则设计的噪声范围，不回调的话下次 CI 差几十字节就会误报。
  - 第三次显式上调（批 2 第 1 组）：core 22496 → 23120（实测 22656 B），按 `computeLimit` 计算。增长 602 B 全在 `batchSender.ts` 一段（用 HEAD 版本的实际构建逐段比对过），对应 L-01 / L-03 新增的 38 行生命周期代码；产物未压缩标识符，每行约 16 B。逐处停用检查各守一个尝试点，可省的只有两三处防御性冗余（约 30 B），没有为此动刀。
  - 第四次显式上调（批 2 第 2 组）：core 23120 → 24672（实测 24178 B）、browser 7312 → 7376（实测 7228 B，含 C-24 的 +49 B）、web 1344 → 1360（实测 1286 B），均按 `computeLimit` 计算。browser 与 web 的门禁当时是绿的，但余量（84 B / 58 B）低于规则设计的噪声范围，一并回调。同一遍核对里 `web-performance` 也对齐了规则：9840 → 9872（实测 9673 B 没变；批 1 第 5 组时实测涨了 41 B、限值没动，余量 167 B 低于规则余量 193 B）。12 个入口的限值现在都等于 `computeLimit` 对当前实测的输出。
  - core 这次涨 1522 B，查清了构成：用 HEAD 版本的实际构建逐段比对，变动都在本次改动的文件里（client / batchSender / transportData / behavior / external / index），其余段不变。**构建产物不剥离注释**——`dist/index.mjs` 里能直接搜到源码的文档注释；把当前产物里的注释去掉再压，core 是 24178 → 16376 B，注释占 32%（7802 B）。这次新增的是公共 API `flush` 的文档注释，加上把发送结果贯通四层的代码；两者各占多少没有单独量（要再构建一次 HEAD 版本），按改动行各自压缩量估算，注释约占四分之三。中途把增长归因给「`async` 被降级成生成器」，把新写的 `async` 改成 Promise 链后体积没变——target 是 es2020，`async` 原生输出，那次是误判。
  - 第五次显式上调（批 2 第 2 组，L-07）：browser 7376 → 7808（实测 7646 B）、web-performance 9872 → 10576（实测 10363 B）、web 1360 → 1472（实测 1406 B）、core 24672 → 24848（实测 24358 B），均按 `computeLimit` 计算。browser / web / web-performance 超限；core 的门禁是绿的，但余量 314 B 低于规则余量 487 B，一并重定。增长对应 destroy / 重新 init 的代码：browser 的「事件到来时取当前绑定 client」与行为会话态复位、web-performance 的生命周期登记、`destroy` 与独立形态代理的换绑、web 的 `destroy`、core 两个通道的离场监听摘除。这次没有像第四次那样逐段比对（要再构建一次 HEAD 版本），按改动文件归属。
  - 第六次显式上调（批 2 第 3 组，L-05）：browser 7808 → 8416（实测 8239 B）；新增两个入口 `browser/precollect`（实测 504 B，限值 576）、`web/loader`（实测 131 B，限值 208），均按 `computeLimit` 计算。browser 涨的 593 B 是预采集的回放：error 事件分流的复用、队列的封存与回放、三条错误通道认回放信封并覆盖时间戳。预采集模块本身没有进主入口——只有键名常量被引用，函数被摇掉了。两个新入口的体积大头是注释（预采集模块零依赖，逻辑只有几十行）。
  - 第七次显式上调（批 3 第 1 组）：core 24848 → 25312（实测 24804 B），按 `computeLimit` 计算。门禁当时是绿的，但余量 44 B 低于规则余量 496 B，一并重定。增长来自两类信封共用的基座、会话级采样（分桶与雪崩混合）、去重键的两个辅助函数。`shared` 实测 145 → 153 B（版本常量的回落判断），限值不动。
  - 第八次显式上调（批 3 第 2 组）：core 25312 → 27712（实测 27158 B）、protocol 3808 → 4272（实测 4176 B）、browser 8416 → 8496（实测 8325 B）；react 912 → 944、vue 752 → 784、web/react 928 → 944、web/vue 768 → 784（实测未变，是前几组涨的，门禁当时是绿的没回调，这次按 `computeLimit` 一并对齐）。core 与 protocol 超限。增长对应丢弃账本（账本类、各丢弃点的记账、通道与缓存的接线）、采样率上报、错误来源标记；protocol 是两个 schema 与两个可选字段。这次没有按段比对旧版构建（量旧版要检出旧源码；这种办法已经不用，见 §4.0），只读现有产物量了注释占比：core 32% → 33%，和 2026-12-15 的记录持平，增长不是注释撑大的；protocol 的产物里注释占 56%。
  - 第九次显式上调（批 4 第 1 组）：core 27712 → 28272（实测 27716 B）、protocol 4272 → 4400（实测 4311 B）、utils 7584 → 8224（实测 8057 B），均按 `computeLimit` 计算。三个包都超限。这次按 §4.0 的办法在仓库外用 `git worktree` 构建了 HEAD 版本，新旧产物逐包对比（同一压缩方法）：带注释 utils 7425 → 8057（+632）、core 27158 → 27716（+558）、protocol 4176 → 4311（+135）；去掉注释后 utils +565、core +413、protocol +39——**增长大头是代码，不是注释**（与第八次不同：这次注释只涨 67 / 145 / 96 B）。去注释后的产物 diff 核过，新增的就是本组的代码：utils 净增 82 行（cause 链提取、无函数名帧、伪地址归一、列号回落、截断标记），core 新增 35 行（默认忽略表与判定、`causes` 出口映射、过滤入口、选项绑定），没有重复代码或多余依赖混入。utils 涨幅 8.5%——cause 链与堆栈解析两项都在这个包里。
  - 第十次显式上调（批 4 第 2 组）：core 28272 → 30144（实测 29546 B）、protocol 4400 → 4704（实测 4597 B）超限；browser 8496 → 8528（实测 8346 B）、web 1472 → 1504（实测 1434 B）门禁是绿的，但余量 150 / 38 B 低于规则余量 167 / 64 B，一并按 `computeLimit` 重定。归因同样在仓库外用 `git worktree` 构建 HEAD 版本对比。压缩注释后的最终增长：core +1830（代码 +1168、注释 +662），protocol +286（代码 +66、注释 +220）。**这次的大头是注释**，与第九次相反：第一版 core +1945 / protocol +449 里注释占 777 / 383——schema 与 limits 的字段说明、core 新模块的多行文档注释；把与 SPEC 重复的解释删掉后省了 278 B。代码部分核过去注释后的产物 diff：新增的就是事件级上下文的快照与限值、手动面包屑、`setContext`、基座脱敏；track props 的归一挪进了共用模块（净增约 100 行）。另量了一项：本组 7 条中文告警文案在产物里是 `\uXXXX` 转义，占约 225 B（core 增量的 12%）——保留，与既有的用户可见提示（`setTag` / `track`）是同一种写法，为省一百多字节改文案风格不值当。browser / web 的 +21 / +28 B 是三个新转出。
  - 第十一次显式上调（批 4 第 3 组）：protocol 4704 → 4800（实测 4699 B）、web 1504 → 1696（实测 1632 B）、web-performance 10576 → 13072（实测 12803 B）超限；core 30144 → 30304（实测 29703 B）门禁是绿的，但余量 441 B 低于规则余量 594 B，一并按 `computeLimit` 重定。归因同样在仓库外用 `git worktree` 构建 HEAD 版本逐包对比。压缩注释后的最终增长：web-performance +2440（代码 +2118、注释 +322），protocol +102（代码 +29、注释 +73），web +198（代码 +185、注释 +13）。protocol 与 web 的第一版是 +213 / +350，注释占 182 / 164——字段说明与门面转换函数的多行文档注释进了产物，把与 SPEC 重复的解释删掉后省了 111 / 152 B。web-performance 的大头是代码：LoAF 的累加器与采集器、归因选择器、四个指标的归因与视图收尾、上报器的待交接队列、路由的转发；去注释后的产物 1238 → 1517 行（净增 279 行），新增的标识符全是本组的（`selectorOf` / `lcpAttribution`、`createLongFrameAccumulator` / `toSample` / `initLongFrame`、`inFlight`、`setViewId` / `readViewId` / `relayRoute` / `switching`、`collectViewEnds` / `runIsolated`，以及各采集器重整出来的 `feed` / `snapshot` / `finalize`），没有重复代码或多余依赖混入。
  - 第十二次显式上调（批 4 第 4 组）：browser 8528 → 9936（实测 9740 B）、protocol 4800 → 4864（实测 4768 B）超限；core 30304 → 30608（实测 30005 B）门禁是绿的，但余量 299 B 低于规则余量 600 B，一并按 `computeLimit` 重定；web-performance 13072 → 13056（实测 12787 B）随最终产物回调。归因同样在仓库外用 `git worktree` 构建 HEAD 版本逐包对比。最终增长：browser +1394（代码 +1377、注释 +17）——点击采集（黑名单判定、文本与链接目标的取法）和 MutationObserver 的登记约 +1000，选择器在 browser 里的那份拷贝约 +390；core +302（代码 +214、注释 +88：分组与选项绑定）；protocol 第一版 +287 里注释占 263，把与 SPEC 重复的字段说明压掉后是 +69（代码 +23、注释 +46）。去注释后的产物 diff 核过，browser 与 core 的新增全是本组的代码，没有重复代码或多余依赖混入。utils 中途接过选择器（+396），发现它让引擎的产物多出一条运行时 import 后改了回去，最终与 HEAD 持平（实测 8057 B，限值没动）。
  - 第十三次显式上调（批 5 第 1 组）：core 30608 → 33872（实测 33197 B）超限，按 `computeLimit` 计算；其余 13 个入口限值不变、余量都够。归因同样在仓库外用 `git worktree` 构建 HEAD 版本，新旧 `dist/index.mjs` 逐行对比：净增 309 行，其中代码 279 行、注释 28 行、空行 2 行——九成是代码（运行时适配层与各成员的回落、每次请求的停等上限、离场改走带请求头的请求、请求头的校验与清洗）。中间用「粗略剥注释再压缩」的办法估过一次「注释约占增长的三分之一」，是错的：打包时文件头注释与行内注释不保留，只有挂在声明上的 JSDoc 进产物，新代码带进产物的注释只有 28 行。增长对应 E-01 / E-02 的能力本身，没有可瘦的依赖或死代码，故上调。
  - 待看的死代码（L-07 核对时发现，未动，归上面的瘦身后续）：`packages/utils/src/interceptor.ts` 的 `replaceTrackable` / `restoreMethod` / `isMethodReplaced` 全仓没有调用方；`packages/utils/README.md` 还写着 `setFlag` / `getFlag`，这两个函数已经不存在。
  - 未做（独立决定，会改变全部包的度量基准）：产物剥离注释。量纲是「用户下载的字节」，注释不该计入；怎么剥（构建期压空白 / 后处理 / 是否顺带压缩标识符）有取舍，产物的可读性会受影响。做的话 12 个入口的限值要整体重定，单独成一个提交。
- [ ] **S-06 LICENSE 文件缺失**（对行）
  - 位置：`README.md:164` 链向不存在的 `LICENSE`。
  - 验收：仓库根有 MIT 的 `LICENSE`。

## 7. 进度

| 批次                              | 条数 | 完成 |
| --------------------------------- | ---- | ---- |
| 批 1 正确性                       | 31   | 31   |
| 批 2 传输与生命周期               | 7    | 7    |
| 批 3 口径                         | 7    | 7    |
| 批 4 诊断力                       | 9    | 9    |
| 服务端与门禁最小集                | 6    | 3    |
| 批 5 对外能力                     | 11   | 4    |
| 批 6 小程序                       | 10   | 0    |

合计 81 条，完成 61 条。C-26 做于批 3 第 2 组，记在批 1；C-27 / C-28 / C-29 做于批 4 第 1 组、C-30 做于批 4 第 2 组、C-31 做于批 4 第 3 组，都记在批 1；E-03 与 D-09 同组做，E-01 / E-02 是批 5 第 1 组（2026-12-18）、E-04 是批 5 第 2 组（2026-12-18），都记在批 5。批 4 至此全部完成，批 5 完成 4 / 11。
