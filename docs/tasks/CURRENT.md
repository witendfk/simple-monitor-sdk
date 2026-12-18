# 当前任务与进度（tasks/CURRENT）

> 最后更新: 2026-10-14（**P3 收尾验收盘通过**：真实浏览器全链路冒烟——demo 产数→登录→概览→标记已解决→PG 持久化→退出，抓到并修复 vite 代理缺 `/auth`；前情：P5a/P5b 看板暗色壳与五项 API 交付、M7.5 P2 CH 分表完成）
>
> 状态说明：`[ ]` 待开始 ｜ `[~]` 进行中 ｜ `[x]` 已完成（含验收记录）｜ `[-]` 搁置/取消。**完成任何条目：勾销 + 回填实际结果；新问题一律先写验收条件再动手**（SOP 见 [ARCHITECTURE §7.3](../ARCHITECTURE.md)）。
>
> **2026-12-15 范围决定**：看板砍掉，只做 SDK 并按最佳实践做满。SDK 工作以 [SDK-BEST-PRACTICE.md](./SDK-BEST-PRACTICE.md) 为准（差距清单，每条带验收用例与测试脚手架）。本文 §3.1 的 P5、Phase C/D 与 §5 M8–M10 的看板部分不再执行；ADR-5、PRD §6、ARCHITECTURE §5 仍把看板写成既定范围，改 ADR 是单独的决定。
>
> **2026-12-17 增补**：小程序（ADR-10）与对外能力补齐立项，执行同在 [SDK-BEST-PRACTICE.md](./SDK-BEST-PRACTICE.md)（§5.5、§5.6）；§5 的 M11 / M12 以清单为准。截至 2026-12-18 清单完成 61 / 81：批 1–4 全部完成，批 5 完成 E-01 / E-02 / E-03 / E-04（传输适配 `runtime`、请求选项 `transportOptions` 与堆栈帧的业务代码标记 `inApp` 是 2026-12-18 落地的，批 6 小程序依赖 E-01）。

## 1. 当前状态快照

| 维度         | 状态                                                                                                                                                                                                                                                                                                                                         |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 里程碑       | M0-M7 基础能力已落地；§3.3 收口（6/7）；M7.5 P1/P2/P3 完成（P3 含浏览器验收盘）；P5a/b/c 完成（性能 tabs+排行/概览密度/SourceMap 页/面包屑人话化）；**S1 手动能力完成待提交**；进行中**演示剧场**（Phase A 载体重构 → B 核心补强 → C 生产形态 → D 叙事）                                                                                     |
| 测试         | 872 passed / 11 skipped（2026-12-18，本机 Node 20；conformance 另 1 条）；CI 执行 typecheck×3 / lint / build / size / test + conformance + node14-smoke                                                                                                                                                                                      |
| 需求基线     | [PRD](../PRD.md) v1.0.0；Web 核心产品为当前交付线，AI 与小程序不阻塞首发                                                                                                                                                                                                                                                                     |
| 开放 P0      | SDK 侧 0 条（fetch 丢请求头、脱敏绕过、性能重复上报、门面丢 score 已于 2026-12-15 修复；fetch 采样的克隆体被回收时取消业务原响应 C-24 于 2026-12-15 发现并修复，影响面是 Node 自带 fetch + window 的环境）+ 服务端最小集 2 条，清单见 [SDK-BEST-PRACTICE](./SDK-BEST-PRACTICE.md)（2026-12-15 全仓评审；权限分离与隐私旁路已闭合的结论不变） |
| npm 发布     | 搁置（注册被反滥用拦截，找他人账号；流程就绪见 PUBLISH.md）                                                                                                                                                                                                                                                                                  |
| 基础设施验证 | docker 环境已立（colima）：三容器 healthy，P1 接线 + P2 分表全链路绿；k6 已实测（2k/s p95 4.8ms 达标，5k/s 延迟优化进 4.3）；2026-12-17 修掉 `init.sql` 的 DDL 语法错误（S-01），全新卷初始化通过，并在全新卷上实跑 `ch-equivalence` 6 / 6、`pg-metadata` 5 / 5                                                                              |

## 2. 已完成里程碑（M0-M7，详情见 [LEDGER.md](./LEDGER.md) 附录 B）

| 里程碑                  | 交付要点                                                                                               | 验收                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------- |
| [x] M0 契约与决策       | ADR 定稿；protocol 包（zod + LIMITS）；trackDsn 回落 + 录屏死代码清理                                  | 100 测试全绿                |
| [x] M1 SDK 核心重构     | ADR-1 类化 + ADR-3 统一拦截层；隐私脱敏三入口；TraceId；22 处问题勾销                                  | 122 测试                    |
| [x] M2 上报可靠性引擎   | BatchSender（5s/10条）+ gzip + IndexedDB 重放 + 指数退避 + 通道状态机 + 采样                           | 159 测试                    |
| [x] M3 性能引擎对齐     | ADR-6 oracle 进 CI（真实输入驱动）；viewId 贯穿；LongTask 累加器；SSR 加固                             | conformance 绿              |
| [x] M4 服务端接入与存储 | NestJS 接入 + Redis Stream + ClickHouse/Memory 双实现 + 查询 API                                       | 186 测试；⚠️ 真实联调待     |
| [x] M5 聚合/查询/看板   | SourceMap 符号化闭环 + release 元数据记录 + 自建看板 + tarball 发布验证；发版过滤/徽标仍待 M8          | 30 秒演示链路通             |
| [x] M6 告警/发布        | 告警引擎 + 规则管理视图 + PUBLISH.md；早期文档站与短篇 guide 已移除，对外指南待产品落地后补            | 199 测试；npm 实测搁置      |
| [x] M7 行为域埋点       | 协议 v1.1（kind behavior/api）+ 采集升格 + 按域采样 + 独立信封组 + 体积预算脚本 + 白屏 + LongTask 分档 | 236 测试；CI 体积门禁 2026-12-15 接入（限值表重定，见 §4.3） |

维护批次：2026-09-30 三轮审查（§3.7 全清零、SSRF 双道、离线重放 2xx 确认删除、监管循环、gzip 中间件）；2026-10-09 d45f919 补 resource_kind 拆分 + PV 来源归因（UTM）。

## 3. 进行中 / 下一步

### 3.1 [ ] M7.5 生产级存储架构（ADR-4 落地，设计见 [ARCHITECTURE §3.2](../ARCHITECTURE.md)）

- [ ] **演示剧场（2026-10-14 定方向；产品定位：SDK=感知端、看板=决策端、demo=载体）**
  - **总纲**：价值 = 看板能回答的问题的重要性 × 实时性 × 可信度。实施按「问题→画面」成对设计，每个场景按钮对应看板一张确定画面；叙事 = 数据治理闭环（看见→定位→归因→处置→验证恢复）。**纪律：载体投入 ≤30%，画面必须锚定工程决策**（每个画面被追问时有第二层故事+代码位置），demo UI 克制不打磨。
  - [x] **S1 SDK 手动能力**（2026-10-14，bda5d5d）：① `captureException`（Error 提堆栈/非 Error 字符串化，manual 标记不受过滤）/ `captureMessage`（LOG_ERROR 通道）/ `setUser`（信封 context.user 端到端落 CH error_events.user_id + 详情页透出，存量卷 ALTER）/ `setTag`（context.tags 线上透传，落列随 M8 维度过滤）；② 标准错误过滤 `ignoreErrors`/`allowUrls`/`denyUrls`（deny 优先于 allow；/g lastIndex 复位——P2 挂账正则污染条目顺手销）；③ consent `requireConsent`+`setConsent`（行为/性能/API 域门控，错误域不受限）；④ **P2 挂账「log() 通道静默丢失」实测销案**：LOG_ERROR 端到端落 CH。协议加性扩展 context.user/tags（版本不变，SPEC 已同步）。验收：11 条新单测（281 全绿）+ demo 实测 captureException 带 user_id=u-1001 落库、详情 API 透出。**教训**：demo 里 `import type { Severity }` 后运行时用枚举值——type-only 导入被编译擦除直接 ReferenceError（SDK 自动采集到了这个错误）
  - [x] **埋点显式化 + 全局属性补齐**（2026-10-14，ac8f2e4 + 6cfd7d2，用户定版「行为埋点默认关闭，量由接入方负责」）：① **行为埋点域默认全关**——init `behavior: { pageView, dwell }` 显式开启自动模式；手动形态 `trackPageView({attribution})` 公开 API（web 门面转出），SPA 在 router.afterEach 自主掌握上报时机；曝光/代码埋点维持声明式/显式（本就显式）；白屏属稳定性不受限。② **全局属性事件级落地**：setTag → track 事件自动快照 `tags`（协议加性扩展 + CH behavior_events.tags 列 + 行映射），M9 事件分析可直接当维度切。③ 修复：setupBehaviors/handleEvents 误调公开版 trackPageView（签名变更后走默认 client）；behaviors 模块 initialized 标志补 `__resetBehaviorsForTest` 测试口；**logger debug:true 恒无 debug 日志**（level 停在 WARN——形同虚设的真 bug，随导演台决策日志需求暴露）。验收：285 tests（+4：默认关/显式开/手动去重/tags 快照与缺省）；demo 实测 UTM 首屏 PV + 路由 PV + dwell 落 CH。**边界声明**：组件级停留/可视化圈选明确不做（剪裁线），埋点元数据管理留候选池。**接入形态教训（用户两轮纠偏）**：① 接入配置必须在应用入口可见——副作用 `import './sdk'` 把 dsn/apikey 藏起来是反模式，main.ts 顶部显式 init + 逐项注释；② **框架适配走子路径**（`@simple-monitor/web/vue`），主入口零框架依赖设计，主入口无 MonitorVue 导出——动入口前必须先核对 web 实际导出面；③ Vue 挂载根 #app 隔断 body flex 布局
  - [x] **发布架构最佳实践**（2026-10-15，e17b298，三层模型定版：业务看 web + 框架子路径 / 平台看 protocol·core / 其余内部）：① **业务面消掉运行时枚举**——types 新增 `SeverityLevel = \`\${Severity}\`` 字符串联合，log/captureException/captureMessage 的 level 改用之（业务零运行时枚举依赖，types 包 import type 零运行时纪律；enum 仅 SDK 内部，wire 值一一对应收窄安全）；② **10 包 npm description 分层标注**（主入口/框架适配/独立场景/`[internal]` 前缀=无独立兼容承诺）+ PUBLISH.md「发布分层」章（protocol 为契约单源例外）；③ demo 归因场景 showcase 字符串 level。**未做**（挂 Phase D）：shared 包死代码清理与边界定死、Vue 文档风使用指南写透「web/vue 子路径与独立包两条路径等价」
  - [x] **Phase B-S2 性能结构化拆行**（2026-10-15）：① **上报语义真 bug 全家修复**——web init 默认 `immediately:false`（批量形态），但 CLS/LCP/INP/FCP/FP/FPS/LongTask 的 hidden 终值上报全被 `if (immediately) report` 门控拦死，**性能指标在默认接入形态下永不上报**（性能页空白的完整根因，非仅 demo 未接线）。统一修为「hidden 必报一次（reported 防重）+ immediately 只控制采到即报」；getLCP 重构 capture/report 分离（原实现点击写 store 后 hidden 被 store.has 挡住）。② **结构化拆行**（core toPerfEvent 加性）：navigation-timing detail → `ttfb` + `nt-dns/tcp/ssl/download/dom-parse/defer-exec/dcl-callback/resource-load` 九段 ms 行；long-task detail 补 tiers（web-performance accumulator 已有未透出）→ `long-task-low/mid/high` 计数行；协议 KNOWN_METRIC_NAMES 同步；原行保留，RT 等仅 avg 需求的不拆（留 detail）。CH perf_stats MV 按 metric_name 自动聚合，零服务端改动。③ 新端点 `GET /api/performance/trend?metric&hours`（perf_stats MV TDigest state 跨小时 merge，按小时分位）+ by-page 补 TTFB 列（CH/Memory/PagePerf 三层）。④ 性能页完整版：5 卡（+TTFB）+ 排行含 TTFB 列 + **导航耗时分解占比条**（nt-* 行聚合六段）+ **LongTask 三档分布卡** + **LCP 小时趋势**（P50/P75/P95）。验收：拆行单测 3 条（288 全绿）；demo 实测拆行落 CH（ttfb/nt-*×2/LCP×2/CLS/FP 全出现——修复前只有 resource-timing）；看板性能页整页截图（5 卡+排行 3 页面+趋势曲线）。
  - [x] **Phase A 载体重构**（2026-10-14，66a3ce1，用户定版 **Vue 3 SPA**）：① **demo 整体重构为 Vue 3 SPA**（vue-router 四路由：订单/详情/客户/报表 + 告警接收页 + 白屏夹具 blank.html 独立入口）——**依赖形态改为真实接入**：examples/* 入 pnpm workspace，package.json 声明 `@simple-monitor/web` workspace:*，vite 源码 alias 全删（走 node_modules 双格式产物，接入验证为真）；② **web 门面补齐聚合面**：setDebugSink/getDefaultMonitorClient/buildEnvelope/MonitorClient 转出——demo 依赖只剩 `@simple-monitor/web` 一个 SDK 包（用户面一个包可达）；③ **场景引擎 + 🎬 导演台面板**（10 场景分六幕：宕机风暴/脏数据/资源404/白屏/慢与卡顿/断网重放/流量脉冲（真实 buildEnvelope 构建器）/登录归因/consent/ignoreErrors + SDK 决策日志区）替代故障开关与临时按钮；④ 告警接收页（alert engine webhook → vite 中间件收件箱 → 轮询卡片）；⑤ SDK 修复两连：**logger debug:true 恒不出 debug 日志**（bindOptions level 停在 WARN，shouldLog 恒 false——形同虚设的真 bug）；consent/过滤拦截点补 logger.debug（「没发生也可见」）。验收：四页截图走查 + consent 拦截 4 条决策日志可见 + VUE_ERROR（含 user_id=u-1001）与 captureException 落 CH 实测 + lint 基线/vue-tsc 绿。**布局教训**：Vue 挂载根 #app 会隔断原 body 直系子元素的 flex 布局（侧栏叠盖内容）——挂载根要承接布局职责
  - [ ] **Phase B 核心补强**（按画面需要排序）：S2 性能结构化拆行 + 性能页 NT/TTFB/LongTask 卡（支撑性能幕）→ M8 visits/API 页 + traceId 错误↔接口互跳（归因幕重头，里程碑内涵不变、优先级确立为演示核心画面）
  - [ ] **Phase C 生产形态**：demo prod 构建（minify+sourcemap+上传脚本）= 部署默认形态（符号化画面成立）；docker compose 全家桶（infra+server+看板+demo 静态）+ nginx；生产边界验证（覆盖默认凭证/HTTPS/限流）
  - [ ] **Phase D 叙事**：`docs/demo-script.md` 演示脚本——格式固定为「幕 → 操作 → 看板画面 → 工程决策 → 代码位置」，录屏照本宣科、追问按图索骥；含「平台观测自己」画面（k6 实测数据 + SDK 宿主开销度量——顺手销 M2 挂账「SDK 自身 long task 开销度量」）
- [x] **P1 前置：联调环境立起**（2026-10-12）：本机立起 colima（brew 安装，走系统代理 127.0.0.1:7897）；docker-compose 新增 postgres 服务与 CLICKHOUSE_PASSWORD 凭证（官方镜像 24.x 起不允许 default 空密码匿名），三容器 healthy。冒烟过程发现并修复三个真实缺陷：① init.sql `quantileTDigest(0.5,0.75,0.95)` 多 level 非法——24.8 实测 NUMBER_OF_ARGUMENTS_DOESNT_MATCH，建表失败容器退出，改 `quantilesTDigest` 家族；② CH DateTime 边界格式（写入留毫秒 / 查询传完整 ISO）→ `toClickHouseDateTime` 统一 UTC 短格式，P2 挂账「时区格式不一致」实锤销案；③ utils/types 包 exports 缺 require 条件——server 以 CJS 解析报 ERR_PACKAGE_PATH_NOT_EXPORTED，vitest 走 ESM 不暴露，补双格式导出。验收通过：POST /report/batch → 204 → Redis 消费 → CH 四 kind 落库 → /api/overview 出数带服务端指纹（Node 20 + tsx；infra 开关现状为 REDIS_URL/CLICKHOUSE_URL 在位即启用，NODE_STORAGE 一键切换仍属 M7.5 目标）。270 测试全绿
- [x] **P1 Postgres 元数据**（2026-10-12）：全量 DDL 8 表落地（docker/postgres/init.sql：users / projects 双密钥 / project_members / issues 状态机 UNIQUE(project_id,fingerprint) / alert_rules+history / releases / sourcemap_artifacts），compose 挂载 init.sql 全新安装验证；PG_URL 在位时四域切 PG 实现（IProjectStore / IAlertRuleStore / ISourcemapArtifactStore / IIssueStore 接口化，内存实现保留为零依赖形态），PROJECTS_JSON 幂等种子入库。**失败恢复设计**：ingest 时序 = PG upsertIssues（幂等，LEAST/GREATEST 无计数增量，失败抛出重试且 CH 未写无重复）→ CH saveBatch（重复计数为 P4 已知边界）→ count 对账覆写（CH 事实源，best-effort）。验收通过：docker-compose 起库后全链路回归绿（270+5 测试）；重放同信封 → PG 单行无错乱、count 与 CH 事实一致；冒烟实证 infra 全开（PG+Redis+CH）端到端含告警规则 PG 持久化。修复过程额外收获：AlertEngine 重入门闩在 async store 下静默吞调用（启动首评竞态）→ 改评估串行链排队。遗留：users/members 无运行时消费方（P3 启用）、releases 写入随 M8、NODE_STORAGE 一键切换仍属目标
- [x] **P2 CH 按 kind 分表**（2026-10-13）：DDL v2 四表（error_events 含 resource_kind 与 message 全量+message_head 冗余 / perf_events 行存 / behavior_events 含事件名·props·PV 来源 UTM·停留时长 / api_events 含 method·url·status·duration·trace_id）+ 四组物化视图（错误组 / perf_stats 含 release 维度 / pv_stats PV+trackerId UV / api_stats 计数+分位 state），替代 M4 单宽表；ClickHouseStorage 全量重写（saveBatch 按域分流写入、全部查询改读分表）。**明细完整性验收（equivalence 测试锁定）**：Memory 与 CH 经 behaviorDetailFields 同一规范映射，PV 来源/track 属性/停留时长/聚合计数/指纹对账全字段一致（CH 门控 5 测试）。**k6 实测**（生产构建）：100% 204 零丢失；2k 信封/s（=4k events/s）p95 4.8ms 达标，3k/s 起单进程事件循环饱和 p95 跳 145ms、5k/s p95 190ms——吞吐近达标、延迟待优化（限流+入队 pipeline 化 / consumer 独立进程，进 4.3）。附带修复三连：① server start 脚本路径错位（dist/src→rootDir=./src）；② server build 产物 ESM/CJS 与运行时不匹配（module=commonjs，应用单格式与发布包双格式策略区分）；③ types 包 build 脚本 `tsup && tsc` 的 tsc 无 emitDeclarationOnly，每次构建把 ESM 盖回 CJS 槽位（tsup clean+emitDeclarationOnly 修复，三包双格式产物核验归位）
- [x] **P3 权限分离**（= 下文 3.2，P0 消零；含 2026-10-14 真实浏览器收尾验收盘，见 §3.2）
- [ ] **P4 gateway 加固**：先在 SPEC 定义稳定事件 ID、作用域与重试窗口，再实现幂等和令牌桶限流；MemoryStorage 的误去重先按 §3.3 修复。验收：同信封重放不重复计数；去重标记、CH 写入和 PG 更新之间任一步失败后可安全重试；限流语义单测
- [ ] **P5 看板对齐**：**UI 已定稿**（2026-10-13，apps/dashboard/design/ 登录+20 页高保真原型，NightOwl 品牌 + reui 暗色审美——实现照原型落，不再自行发挥）。按定稿 UI 逐页盘点的**服务端 API 缺口清单**：
  - ✅ 已闭环：登录（P3 /auth/\*）· 告警规则+触发记录 · 异常分析主视图（/api/errors 分组+NEW 徽标）· 错误详情（堆栈+面包屑+请求上下文）
  - ✅ **P5b 五项 API 已交付**（2026-10-13，5ed48ef）：健康度评分（query/health.ts 确定性扣分）· 错误趋势 errorTrend · 页面维度 performanceByPage · 错误状态机（PUT status + 列表透出）· SourceMap 列表；前端已接线（概览英雄卡+趋势折线、错误状态 badge、标记已解决/忽略）
  - ✅ **P5c 前端深化已交付**（2026-10-14）：① 性能页重建——页面维度 tabs（点击切范围）+ LCP/CLS/INP/FCP P75 卡（官方阈值三级评价）+ 页面性能排行表（点行联动 tabs），全站口径走 /api/performance 分位；② 概览按原型补密度——page-header + 5 域卡（错误 TOP/LCP 评价/AJAX 异常/资源失败/影响会话带副文案）+ 最近错误表（状态徽标+点行下钻）替代 Top 错误柱图；③ SourceMap 管理页——工件列表（release/url/大小/时间/生效中）+ 真实 curl 上传命令（新增 GET /api/sourcemaps 路由 + /auth/me 透出 projectName + 顶栏项目名真实化 + badge 四色补全）；④ **面包屑人话化**（用户验收反馈驱动）：按类型提取关键字段渲染操作故事（点击「支付」（a.link）→ POST /api/orders/o4/pay → 500（1ms）→ 未捕获 Promise 拒绝），连续重复 console 噪声折叠 ×N，原始 JSON 折叠保留，AJAX 类错误的空堆栈段不再渲染。剩余：LCP 趋势/NT 分解/TTFB/LongTask 卡（等 M8 前小切片 SDK 结构化拆行）、API 成功率/PV·UV 域卡（等 M8 端点）、规划中页真实实现（M8/M9/M10）
  - ⚠️ P5 本体缺口（原 5 页的深化）：**健康度评分算法**（概览英雄卡核心，无后端）；**错误状态机 API**（PG issues 表有模型，缺 open/resolved/ignored 查询与流转端点）；**错误趋势序列**（按小时曲线端点）；**页面维度查询**（perf_events 有 page 列无查询——性能页 tabs/排行靠它）；**影响用户占比**（需总 UV 基数）；**Source Map 工件列表**查询
  - ❌ M8 页面（UI 已定稿，等 API）：API 监控（调用量/成功率/分位/接口排行/失败样本+traceId）· 页面访问（PV/UV/来源/设备/页面TOP/utm 归因视图）· 静态资源（慢TOP/失败列表）
  - ❌ M9 页面（UI 已定稿，等聚合查询）：事件分析（查询构建器：按事件/属性/页面聚合+趋势+TOP-N）· 事件详情（单事件属性分布+原始样本）· 漏斗（windowFunnel）· 留存（retention 矩阵+趋势）· 曝光
  - ❌ 新发现的底层缺口：**log() 日志未落库**（自定义打点信封通道静默丢失，P2 挂账既有——日志查询页的前置）；**AI 诊断**（M10，设计演进：apiKey 由 env-only 改表单只写不读，需同步 ADR-9/DESIGN）
  - 📋 **SDK 数据闭环审计**（2026-10-13 对照定稿 UI）：绝大部分页面字段已满足（设备分布含 netType ✓、缓存判定 transferSize ✓、AJAX 现场 http 全字段 ✓、utm 归因 ✓）。**4 项"部分满足"**——NT 阶段分解 / TTFB / LongTask 三档 / RT 阶段聚合的数据均已上报但**嵌在 perf metricDetail JSON 内**，分位与分布聚合不可直接查询：M8/M9 实施时二选一（SDK 拆独立指标行，或 CH 侧 JSONExtract）；**2 项"缺失"**——log() 通道静默丢失（见上）、captureException 未实现（异常分析"自定义"分类卡，M8 前小切片既有）
  - 验收更新：对照 design/dashboard-v1.html 逐页出数（不再是 PRD §6 的粗粒度描述）
  - 📊 **全栈评估量化**（2026-10-13 对照定稿 UI）：服务端路由 12 个，20 页看板的后端覆盖 = 就绪 4（登录/异常/详情/告警）+ 部分 4（概览/性能/事件/SourceMap 列表）+ 缺失 12（M8×3、M9×5、日志前置、AI×2、实时）；看板前端现状 892 行浅色 5 视图（零测试）vs 定稿 21 页暗色——P5+M8+M9 前端 ≈ 设计系统+壳+20 页全新构建（原型 HTML 2400 行即蓝本）；建议 P5 拆两批：P5a 设计系统 token+应用壳+登录、P5b 页面迁移

### 3.2 [x] 独立切片：服务端权限分离（既有 P0）→ **[x] 2026-10-13 完成**

**交付**：ManagementGuard 双通道管理鉴权替代 ApiKeyGuard——① dashboard 会话登录（scrypt 密码 + HMAC 签名 HttpOnly cookie 7 天，POST /auth/login·logout、GET /auth/me·session-check）② 项目密钥（x-api-key 对 secret_key_hash sha256+timingSafeEqual，SourceMap CLI/CI 非交互通道）。公开上报 key 仅用于 /report/batch 信封体。登录暴力破解防护（同账号 5 次锁 15 分钟）。配置表单化：ADMIN_ACCOUNT/ADMIN_PASSWORD/ADMIN_SESSION_SECRET env 种子+签名密钥（生产必须覆盖，README 边界）。

**dashboard**：登录态门控（App 壳 /auth/me 校验 + 401 全局事件回落登录视图）+ LoginView v2（视觉稿定稿的暗色分屏）+ 退出；管理密钥零注入构建产物（凭据只经用户输入换会话）。

**验收通过**：公开 key 打 /api/overview·告警·SourceMap 全部 401（e2e 用例锁定）；会话与项目密钥双通道全功能回归；管理凭证（admin/demo-password）e2e 覆盖。边界声明：单管理员全局视图（多成员 RBAC 剪裁线）、生产须覆盖默认凭证 + HTTPS。范围调整：用户表 email→account（看板定稿为账号密码登录）；AI apiKey 由 env-only 改表单只写不读（ADR-9 演进，待 M10 落地时同步 DESIGN）。

**收尾验收盘（2026-10-14，真实浏览器全链路冒烟）**：infra 全开（colima 三容器 + PG 元数据）+ demo 应用产数（下单/支付 500 注入/脏数据渲染 TypeError）→ CH 落库（error 53/behavior 32/api 6）→ 看板登录（错误口令负向提示+锁定警告 ✓）→ 概览出数（健康度 89 需关注，扣分项与注入故障一一对应）→ 异常分析列表三组 → 详情（堆栈直指 demo main.ts 源码行 + 面包屑）→ 标记已解决 → PG issues.status=resolved + 列表「已解决」徽标 + 刷新后保持 → 退出回落登录页。冒烟抓到并修复 1 个真实缺陷：**vite 代理缺 `/auth` 前缀**（浏览器侧登录必 404，e2e 直连 server 不经过 vite 所以未暴露）——`/auth` 已补进 dashboard vite proxy。另暴露 2 项环境/设计 wart 进挂账（§4.2）：多项目 membership 取最旧项目、server dev 脚本 tsx 装饰器编译失败。

### 3.3 [ ] PRD 对码评审修复清单（2026-10-10）

按产品目标记录实现偏差；优先级表示对隐私、数据可信度和宿主稳定性的影响，不表示当前要立即对外部署。以下每项修复后按 [ARCHITECTURE §7.3](../ARCHITECTURE.md) 复审并同步 PRD/SPEC 状态。

- [x] **P0 信封隐私出口与服务端二次防线**（2026-10-10，d34cd0f）：utils 新增 `maskDeep`（嵌套出口脱敏：标识键/数值/布尔保留防误伤、敏感键名整值遮蔽、先 mask 后截断、幂等）与 `stripUrlQuery`；行为/API 信封出口 `sanitizeEgress`（PV/成功 API URL 剥 query、埋点 props 深度脱敏）+ 主信封 `buildEnvelope` 出口 maskDeep 兜底（perf detail / error 旁路字段，error.http.url 保持「遮蔽凭证、保留 query」原设计）；ingest 二次脱敏**先于指纹**（message/堆栈帧/面包屑/http/behavior/api/perf detail 全字段，跨 SDK 版本分组稳定），面包屑 512B、http 2KB 截断对齐 LIMITS。验收通过：手机号/JWT/带 token URL 经 track、data-track-props、PV、成功 API、性能 detail 上报后，网络载荷（BatchSender/IndexedDB 缓存同吃出口产物）与两种存储均无原值；服务端直收未脱敏合法信封不落原值。新增 19 条隐私回归。遗留：服务端 stack 总量截断（SPEC §3.3 偏差列）。后记（2026-12-15）：「数值/布尔保留」「敏感键名」两条口径有漏（数值口令、数值手机号、JSON 引号形态、`@` 截断、键名覆盖窄、非普通对象塌成 `{}`），已按 [SDK-BEST-PRACTICE](./SDK-BEST-PRACTICE.md) C-01/02/03/12 修正，现行口径以 SPEC §3.4 隐私目标为准。
- [x] **P1 行为通道离场发送**（2026-10-10，11d46f7）：BehaviorTracker 构造时绑定 hidden/pagehide → markLeaving（立即 beacon 排空）、visible/pageshow → markActive，与主通道同语义，空桩 `flushLeaving()` 删除；dwell 结算改显式 countSegment——hidden 转换结算刚结束的可见段、hidden 期 pagehide 贡献 0ms（后台停留不计入）、可见期直接关闭由 pagehide 兜底。修复过程发现并纠正 settle 的 dwellHidden 标志自咬尾巴（整段可见时长被算 0）。验收通过：不足 5s 关闭时 PV/track/成功 API/达阈 dwell 各进 beacon 一次；hidden 多秒后 pagehide 零新增；恢复可见继续发送不重复结算（jsdom 假时钟场景测试）
- [x] **P1 CH 行为/API 明细完整性** → **[x] 随 M7.5 P2 分表闭环（2026-10-13）**：宽表通用列缺口由 behavior_events/api_events 明细列替代，`/api/behaviors` 与 Memory 形态经 behaviorDetailFields 同构映射 + equivalence 测试锁定一致
- [x] **P1 beacon 大信封拆批**（2026-10-10，f63b2df）：删除「每段从事件数组起点截取」的 buildLeavingJson；改为按每个事件真实 UTF-8 字节精确装箱（信封上下文开销恒定可预算），每个事件恰好进入一个分片；判长 UTF-16 length → TextEncoder UTF-8 字节；分片逐片发送逐片记录结果，仅失败片入缓存（已接受分段不重放）。验收通过：9 条 CJK 大事件（UTF-16 约 23KB / UTF-8 约 68KB，旧实现不会拆）拆 ≥2 片、合并每事件恰好一次、单片 ≤64KB；前片成功后片失败仅失败片入库
- [ ] **P1 Memory 错误去重误抑制**：`apps/server/src/storage/memory.storage.ts:14` 的永久 Set 把 SDK 允许的第二次同类错误和跨会话错误都当重试；淘汰旧事件时 Set 不回收。与 M7.5 P4 的稳定事件 ID/窗口设计合并修复。验收：两次真实发生及跨会话同类错误都计数；同一事件重放只计一次；超过 5 万事件后去重状态有界
- [x] **P1 有界解析与采样**（2026-10-10，2cbce27）：gunzip 中间件抽取为 `report/gunzip-body.middleware.ts`（main.ts 与 e2e 共用，测试跑生产同款路径）；gunzipSync 全量缓冲改流式解压 + 输出计数，解压超 2MB 毁流回 413；fetch 响应采样从 `clone().text()` 全量读改 ReadableStream 有界读（≤4096 字节即断开克隆流）。修复过程发现 undici 对未关闭流的克隆体 `cancel()` 永不 resolve，改 fire-and-forget。验收通过：~4KB 输入解压 4MB → 413；9MB 无长度头流式响应采样 ≤2048 字符且业务完整消费；无界持续流产出面包屑（旧实现 text() 永挂起）且原流可续读
- [x] **P2 行为预算与声明式 LIMITS**（2026-10-10，5517961）：单会话行为预算（500 条）只计 behavior 事件，成功 API 只受独立采样与发送缓冲自限（丢最旧）约束；声明式入口（data-track-props）与代码埋点在 `BehaviorTracker.sendBehavior` 统一对齐 LIMITS（name ≤128 / props 键数 ≤32 / 序列化 ≤2KB，超限丢 props 不整包拒绝）。验收通过：预算满额后 API 仍入队出站、第 501 条行为丢弃且不产生新信封；声明式 40 键截断到 32、超 2KB 丢 props 且事件本体保留

本清单收口情况：P0/P1/P2 共 6 项已完成，仅剩 **P1 Memory 错误去重**按设计并入 M7.5 P4（须先在 SPEC 定义稳定事件 ID 与重试窗口）。

## 4. 待办 Backlog（勾销制）

### 4.1 DoD 缺口（2026-10-10 对码核实，PRD 标 🚧）

- [ ] 手动 API：`captureException` / `captureMessage` / `setUser` / `setTag`（已定档「M8 前小切片」，PRD §8 已映射）
- [ ] 标准错误过滤：`ignoreErrors` / `allowUrls` / `denyUrls`（同上）
- [ ] consent mode：未同意只采集错误不采集行为（同上）

### 4.2 P2 挂账（按域概括；修复时逐条到源码定位，按 SOP 先写验收条件）

- **死代码/配置契约**：信封 referrer/viewport 未接线；beaconPost/xhrPost 生产零调用；core/logger.ts 整文件与 utils 15+ 死导出（silentHashchange、silentWxOnUnhandledRejection / silentMiniRoute、useImgUpload / trackKey / imgRequest、shared 零引用常量与两份 ERROR_TYPE_RE 已于 2026-12-15 清理，见 SDK-BEST-PRACTICE C-23）；utils 的 `replaceTrackable` / `restoreMethod` / `isMethodReplaced` 全仓无调用方，utils README 还写着已不存在的 `setFlag` / `getFlag`（2026-12-16 做 L-07 时发现，未动）
- **健壮性边界**：validateOption NaN 穿透（限流阈值；sampleRate 一项已随 C-26 修复）；~~extractErrorStack gecko 空栈分支~~（已随 C-27 修复，2026-12-17）；INP Map 滞留 DOM 引用；bfcache pageshow 未 once；CCP completeQueue 无界 / isIncludeArr 不计重数 / lazy 图片永不产出；Vue 非 Error 脏上报；SVG 资源误报 JS 错误（待确认）；React 无 silent 开关；collectDeviceInfo 单层 try；domReplace 节流异常隔离；自定义打点信封通道静默丢失；logger 默认 enabled=false 使 error 级全静默；面包屑 push 每次 sort O(n log n)
- **服务端**：二次截断只做一半（stack 32KB/面包屑 512B/httpBody）；RedisRateLimiter INCR/EXPIRE 非原子；error_spike 基线含观测窗口；MemoryQueue 缓冲无界；affectedSessions 乱序虚增；PROJECTS_JSON 解析失败静默回落 demo（~~CH 写入/查询时区格式不一致~~ 已随 2026-10-12 infra 冒烟实锤修复：toClickHouseDateTime）；**单管理员多项目 membership 歧义**（2026-10-14 冒烟发现：历次冒烟不同 PROJECTS_JSON 累计绑定多项目，getManagedProjectApiKey ORDER BY p.id LIMIT 1 恒取最旧项目 → 查询打到空项目，概览恒 0；临时清理残留项目行解锁，修复方向 = 种子幂等覆盖绑定 + 取「当前项目」显式化）；**server dev 脚本 tsx 启动失败**（2026-10-14：tsx 4.23 + esbuild 0.28 报 parameter decorators 未启用，tsconfig 实验装饰器在位；冒烟改走 build+node 生产形态，dev 形态待查 tsx tsconfig 发现逻辑）
- **看板/示例**：「10s 自动刷新」对 errors tab 不成立；AlertsView 表单弱校验；看板无 ErrorBoundary；看板零测试覆盖

### 4.3 遗留验证与工程项

- [x] `pnpm size` 接入 CI 构建后步骤，超限阻断（M7 遗留，2026-12-15 关闭）：门禁重建——限值从脚本里写死的「2026-09-30 基线 ×1.2、只降不增」改为 `scripts/size-budget.json`（限值 = 记录时实测 + 余量，余量取 2% 与 64 B 的大者，只吸收度量误差）；补量 `web` 的 react/vue 子路径入口；`pnpm size --update` 一条命令重写限值表。规则改为「可以上调，但只能改这个文件，改动进 diff、提交说明里写原因」——旧规则的实际结果是预算没法随功能更新，门禁也没接进 CI。用例在 `test/scripts/sizeCheck.test.ts`
- [x] `pnpm lint:ci` warning 基线与上限双降：167 → 166（2026-10-10 beacon 拆批批次净消 1 条，`--max-warnings` 同步下调 166）→ 161（2026-12-16，批 2 第 2 组：`batchSender` 内部五处内联的载荷类型收敛成一个命名别名，净消 3 条；上限同步下调 161。ci.yml 里写死数字的注释改为指向 package.json）→ 146（2026-12-16，批 2 第 2 组 L-07：`web-performance` 的 `proxyHandler.ts` 按「调用时取当前实例回调」重写，顺带去掉全部 `any`，净消 15 条；上限同步下调 146）→ 145（2026-12-18，批 5 第 1 组：`batchSender` 里取 `navigator.sendBeacon` 的那处 `any` 随运行时适配的收拢进了 `browserRuntime`，净消 1 条；上限同步下调 145）
- [x] 发包兼容性口径（2026-10-13）：**Node ≥14（protocol/types/utils）**，engines 不声明（业界主流通用包通行做法，避免 engine-strict 误伤），口径写进 PUBLISH.md「兼容性口径」节；CI 新增 `node14-smoke` job（node:14 容器 require 三包产物 + maskDeep/信封校验断言）作为验证背书。依据审计：全部 10 包 tsup target ES2020，无版本敏感 API（core 的新 API 均有特性检测降级）。仓库文档不提商用厂商名
- [ ] k6 压测：接入层吞吐已实测（2026-10-13，生产构建）——2k 信封/s（=4k events/s）p95 4.8ms 达标；3k/s 起单进程事件循环饱和（p95 145ms→5k/s 190ms，零丢失）。**达标路径**：限流 INCR + XADD pipeline 化、consumer 独立进程/副本部署、zod 校验预算 profile；验收口径 5k events/s p95<50ms 待上述优化后复测（脚本 `apps/server/k6/report.js`）
- [ ] 真实 IndexedDB 断网→恢复 e2e（M2 遗留）
- [ ] SDK 自身 long task 开销度量（M2 遗留）
- [ ] page_dwell 在真实浏览器的 hidden/pagehide 端到端复核（随 §3.3 行为离场发送修复）
- [ ] provenance 发布签名（PUBLISH.md：CI 发布 job 加 `NPM_CONFIG_PROVENANCE` + `id-token: write`）
- [ ] 浏览器矩阵 CI、codecov、playground
- [ ] 产品落地后补面向使用者的接入指南；npm 真实发布 + 陌生人 15 分钟接入实测（[-] 搁置：注册被拦，流程就绪等账号）
- [ ] rrweb 回放实装（[-] 预留延后：协议占位保留，待回放需求明确）

## 5. 路线图（M8-M12）

| 里程碑                                                                      | 范围                                                                                                                                                                                                                                                           | 验收标准                                                                                                                                         |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| [ ] **M8 看板横切与访问域**（3 周）                                         | 时间范围 + 维度过滤横切全部查询端点（SQL 全参数化）；issue 趋势 + 受影响会话数（uniqExact）；`/api/visits`、`/api/requests`；看板访问/API 视图 + 全局时间/过滤栏。先确定采样率传递方式，必要时做协议加性扩展                                                   | 维度过滤防注入审计；UV 按 trackerId、会话数按 sessionId；成功量经采样率校正且显示估算口径；PV/UV 与成功率视图出数                                |
| [ ] **M9 埋点分析域**（3 周）                                               | 事件浏览器（事件名聚合/最近样本/属性 Top-N 近似）；漏斗（`windowFunnel`：事件序列 + 窗口期）；N 日留存（`retention()`，按 trackerId）；看板三视图                                                                                                              | 漏斗/留存以 demo 数据出图；10 万行明细查询 <1s                                                                                                   |
| [ ] **M10 AI 诊断报告**（2 周，仅依赖 M5 资产，可并行穿插）                 | ADR-9：provider 抽象（OpenAI 兼容 env 可配）+ 上下文组装 + POST diagnose / GET diagnosis + IDiagnosisStore（内存先行）+ 看板诊断区 + 护栏（缓存/限流/截断/注入隔离/无 key 501）                                                                                | demo 错误一键出诊断且 evidence 可核对到堆栈帧；输出 schema 契约测试；项目级启用和外发字段最小化经隐私审查；无 key 全链路回归不破；注入用例不越权 |
| [ ] **M11 小程序原生包**（~3 周，待排期，可与 M8 并行；权限分离 P0 不让位） | ADR-10：`packages/wx`——错误（App.onError 等）/ HTTP（覆写 wx.request）/ PV + scene 来源归因 / 停留时长 / 曝光 / track / 传输（App.onHide 离场 flush + wx storage 重放）/ wx.getPerformance 映射；遗留 wx 通道与类型转正，P2 挂账中 wx 静默开关条目随本切片处理 | demo 小程序全事件类型出数；契约测试两端跑；接入文档含 request 合法域名配置与基础库门槛                                                           |
| [ ] **M12 uniapp 适配层**（~2 周，依赖 M11）                                | ADR-10：`packages/uniapp`——Vue 插件（app.use）+ 页面级 mixin + 框架错误钩子；仅小程序编译目标，H5 目标引导用 web SDK                                                                                                                                           | uniapp demo（mp-weixin）全链路出数；与原生包行为语义一致（同一协议契约测试）                                                                     |

裁剪序与不可砍下限见 [DESIGN §3](../DESIGN.md)。

## 6. 候选池（未圈优先级，不进路线图承诺）

对标沉淀的服务端可取清单（SDK 侧借鉴已随 M7 全部落地）：通知渠道 provider 抽象（钉钉/企微/Slack/邮件）、HLL 影响用户估算、metric_minute 分钟预聚合、SSE realtime、sourcemap 独立 api-key、维度过滤 SQL 构建器、9 分类错误码体系。圈定优先级后修订 [PRD §7](../PRD.md) 候选演进池再立项。
