/**
 * SDK 常量
 *
 * 只放有引用的 SDK 标识。截断上限等协议常量在 @simple-monitor/protocol 的 LIMITS。
 *
 * @module constants
 */

/** SDK 名称：错误/性能信封与行为信封的 auth.sdk.name 都从这里取 */
export const SDK_NAME = 'simple-monitor'

/**
 * 构建期注入的本包版本：tsup.config.ts 的 define 把它替换成 package.json 里 version 的字面量。
 * 只存在于构建产物；源码直接运行（测试、workspace 源码映射）时没有定义。
 */
declare const __SDK_VERSION__: string | undefined

/**
 * SDK 版本：错误/性能信封与行为信封的 auth.sdk.version 都从这里取——两条通道必须一致，
 * 否则按 SDK 版本做的发版回归分析失真。
 * 构建期从本包 package.json 的 version 注入，不手工维护。十包版本由用例锁住一致
 * （test/core/envelopeBase.test.ts），所以「任意一个包的版本」就是上报的 SDK 版本；
 * 下面的回落值与包版本不一致时，同一条用例也会红。
 */
export const SDK_VERSION: string = typeof __SDK_VERSION__ === 'string' ? __SDK_VERSION__ : '0.1.0'
