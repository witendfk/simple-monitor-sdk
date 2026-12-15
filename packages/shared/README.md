# @simple-monitor/shared

Simple Monitor SDK 的共享常量包。位于分层底层，为上层包提供 SDK 名称与版本，本身不含运行时逻辑。

## 安装

```bash
npm i @simple-monitor/shared
```

> 该包通常作为其它 `@simple-monitor/*` 包的依赖被间接引入，一般无需单独安装。

## 用法

```ts
import { SDK_NAME, SDK_VERSION } from '@simple-monitor/shared'

console.log(`${SDK_NAME} v${SDK_VERSION}`)
```

## API

只有两个常量：

- `SDK_NAME` — SDK 名称标识（`'simple-monitor'`）。
- `SDK_VERSION` — SDK 版本号。错误/性能信封与行为信封的 `auth.sdk.version` 都从这里取，发版时随各包 `package.json` 的版本同步修改。

历史上此包还导出默认配置、全局配置、设备/浏览器分类、错误消息四个模块，以及包名、全局键名、存储键名、错误解析正则等常量，全部为无引用死代码，已清理。截断上限等协议常量在 `@simple-monitor/protocol` 的 `LIMITS`。
