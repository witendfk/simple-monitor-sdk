/**
 * 手动上报日志类型定义
 */

import type { SeverityLevel } from './Severity'
import { TNumStrObj } from './common'
import type { EventContext } from './transportData'

/**
 * 日志上报参数
 */
export interface LogTypes extends EventContext {
  /** 日志内容 */
  message: TNumStrObj
  /** 自定义标签，用于分类筛选 */
  tag?: TNumStrObj
  /** 日志级别（字符串字面量，见 SeverityLevel） */
  level?: SeverityLevel
  /** 异常对象，会提取堆栈信息 */
  ex?: Error | any
  /** 错误类型 */
  type?: string
}
