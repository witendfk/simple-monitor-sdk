# 发布流程（PUBLISH）

> 前置：npm 账号 + `NPM_TOKEN`（GitHub Actions secrets）或本地 `npm login`。
> 本文是唯一发布入口文档；`changesets` 管版本与 changelog。provenance **尚未启用**（规划：CI 发布 job 落地时加 `NPM_CONFIG_PROVENANCE: true` + `id-token: write` 权限，见 docs/tasks/CURRENT.md 4.3）。

## 一、日常发布（三步）

```bash
# 1. 生成变更集（交互式选择包与 bump 类型）
pnpm changeset

# 2. 消费变更集 → 更新各包版本 + CHANGELOG（会生成/更新 lockfile，提交它）
pnpm changeset version
git add . && git commit -m "chore: version packages"

# 3. 构建 + 发布（prepublishOnly 已挂 build）
pnpm release
```

`pnpm release` = `pnpm build && pnpm -r --filter "./packages/*" publish --access public --no-git-checks`（根 package.json）。发布范围：`packages/*`（10 个 SDK 包，`private` 未设置）；**apps/* 不发布**（server/dashboard 已标 private）。

> 不用 `changeset publish` 发布：其底层走 npm publish，不解析 `workspace:*` 协议（见 §五实测结论）。

## 二、首次发布检查单

- [ ] 各包 `package.json`：`name` 带 `@simple-monitor` scope、`repository` 指向本仓库、`files` 只含 `dist`
- [ ] `pnpm build` 全绿（发布前强制构建，防发空包）
- [ ] npm 侧创建 `simple-monitor` 组织（scope 归属）
- [ ] 首版给 publish 加 next 标签观察：`pnpm -r --filter "./packages/*" publish --access public --tag next --no-git-checks`，稳定后再 latest
- [ ] CI 已配置 `NPM_TOKEN` secret（.github/workflows，release job 可选）
- [ ] `node14-smoke` job 绿（ci.yml——兼容口径的验证依据）

## 发布分层（npm 描述与兼容承诺对齐）

10 个包全量发布（依赖链所需：server 装 protocol、平台包依赖 core），但兼容承诺分三层——
npm description 已按层标注（`[internal]` 前缀 = 无独立兼容承诺）：

| 层 | 包 | 承诺 |
| --- | --- | --- |
| 主入口 | `@simple-monitor/web`（含 `web/loader` 子路径：init 之前预采集错误，转出 `browser/precollect`） | 业务唯一推荐入口：semver + CHANGELOG + 破坏性变更发版 |
| 框架适配 | `web/vue` 子路径、`@simple-monitor/vue`、`@simple-monitor/react` | 面向框架组织；peer dep 由宿主提供 |
| 独立场景 | `@simple-monitor/web-performance` | 可脱离错误采集单独接入 |
| 内部构建块 | protocol¹ / types / utils / shared / core / browser | `[internal]`：SDK 与服务端的实现细节，无独立迁移承诺；直接引用视为高级场景 |

¹ protocol 是「契约单源」例外：服务端/CLI/测试与 SDK 共享同一份 zod schema，
schema 变更走协议演进纪律（只加可选字段版本不变）。

业务面运行时纪律：公开 API 不暴露运行时枚举（等级等用字符串字面量联合，
types 包对业务仅 `import type`）。

## 兼容性口径（对外承诺）

- **`@simple-monitor/protocol` / `types` / `utils`：Node ≥ 14**——产物为 ES2020 target 的 CJS+ESM 双格式（`index.js` / `index.mjs`），无版本敏感 API（core 的 AbortSignal.timeout / CompressionStream 属浏览器包且有降级守卫）。验证依据：CI `node14-smoke` job（node:14 容器 require 三包产物 + 行为断言）。
- **浏览器包（core / browser / web / web-performance / vue / react）**：运行时是浏览器，Node 版本无意义（SSR import 有守卫不崩溃）——不做 Node 兼容承诺，浏览器矩阵见接入文档。
- **不声明 `engines` 字段**（业界主流通用包的通行做法）：避免 engine-strict 环境误伤；兼容口径以本文 + CI 冒烟为准。仓库根 `package.json` 的 `engines` 仅约束贡献者的开发环境，与发布包无关。

## 三、CI 自动发布（可选，推荐）

合入 master 时自动发布：workflow 里

```yaml
- run: pnpm release
  env:
    NPM_TOKEN: ${{ secrets.NPM_TOKEN }}
    NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
```

`changesets/action` 亦可（自动开 "Version Packages" PR）。

## 四、发布后验证

```bash
npm view @simple-monitor/web versions      # 版本存在
npm i @simple-monitor/web                  # 干净项目安装
# 15 分钟接入验证：按 README.md 快速开始跑通 init({dsn, apikey})
```

## 附：本地产物验证（不发布也能验证）

```bash
pnpm build && pnpm pack:all    # 产物统一输出到 release/*.tgz（自动清旧）
# 任意空目录里装本地产物（等价于真实发布物）：
npm i /path/to/sdk/release/simple-monitor-web-0.1.0.tgz \
      /path/to/sdk/release/simple-monitor-core-0.1.0.tgz \
      ...（其余依赖包一并列出）
```

框架适配走子路径导入（主入口零框架依赖）：

```ts
import { init } from '@simple-monitor/web'
import { MonitorVue } from '@simple-monitor/web/vue'      // Vue 项目
import { ErrorBoundary } from '@simple-monitor/web/react' // React 项目
```

## 五、当前状态（打包链路已验证，质量风险待关闭）

- [x] changesets 配置：`access: public`（scoped 包必须）/ `baseBranch: master`
- [x] 首版 changeset 已消费：全包 0.0.1 → **0.1.0** + CHANGELOG 已生成
- [x] `pnpm pack` 实测：**workspace:\* 协议在打包时解析为真实版本**（0.1.0，无残留）——
  发布脚本因此用 `pnpm -r publish`（npm publish 不解析 workspace 协议，勿改回）
- [x] 十包 repository 字段齐（provenance 前提；provenance 本身未启用）；apps/* 已标 private 不发布
- [x] 根 `release` 脚本 = `pnpm build && pnpm -r --filter "./packages/*" publish --access public --no-git-checks`
- [ ] 对外发布前分离公开上报 key 与管理权限（[docs/tasks/CURRENT.md §3.2](./docs/tasks/CURRENT.md) P0，唯一剩余发布级风险）。错误消息脱敏、离线重放丢数（2xx 确认后删除）与 Webhook SSRF 双道防护已于 2026-09-30 修复批次关闭
- [ ] npm 侧创建 `simple-monitor` 组织并登录后执行 `pnpm release`；目前尚未实际发布
- [ ] 发布前补面向使用者的接入指南；发布后由陌生人按指南完成 15 分钟接入验收
