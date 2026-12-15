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
 * SDK 版本：错误/性能信封与行为信封的 auth.sdk.version 都从这里取——两条通道必须一致，
 * 否则按 SDK 版本做的发版回归分析失真。发版时随各包 package.json 的版本同步修改。
 */
export const SDK_VERSION = '0.1.0'
