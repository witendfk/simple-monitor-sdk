/**
 * loader 子路径：SDK 主体加载之前先把全局错误接住（L-05）。
 *
 *   import { precollect } from '@simple-monitor/web/loader'
 *   precollect() // 入口最前面；之后的 init 会把这段时间的错误按发生时刻补报上去
 *
 * 单独入口保证它不拉 SDK 主体：实现与回放都在 browser（原生监听只发生在那一层），
 * 这里只转出。写成显式调用而不是「导入即生效」——本包声明了 sideEffects: false，
 * 纯副作用导入会被打包器摇掉。
 */
export { precollect } from '@simple-monitor/browser/precollect'
export type { PrecollectedError } from '@simple-monitor/browser/precollect'
