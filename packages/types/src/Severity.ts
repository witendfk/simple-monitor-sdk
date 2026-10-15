/** 等级程度枚举 */
export enum Severity {
  Else = 'else',
  Error = 'error',
  Warning = 'warning',
  Info = 'info',
  Debug = 'debug',

  /** 上报的错误等级 */
  Low = 'low',
  Normal = 'normal',
  High = 'high',
  Critical = 'critical',
}

export const SeverityUtils = {
  fromString(level: string): Severity {
    switch (level) {
      case 'debug':
        return Severity.Debug
      case 'info':
      case 'log':
      case 'assert':
        return Severity.Info
      case 'warn':
      case 'warning':
        return Severity.Warning
      case Severity.Low:
      case Severity.Normal:
      case Severity.High:
      case Severity.Critical:
      case 'error':
        return Severity.Error
      default:
        return Severity.Else
    }
  },
}

/**
 * 业务面等级类型：与 Severity 枚举 wire 值一一对应的字符串字面量联合。
 * 公开 API（log/captureException/captureMessage 的 level）用本类型——
 * 业务零运行时枚举依赖（types 包 import type 零运行时纪律）；SDK 内部仍可用枚举。
 */
export type SeverityLevel = `${Severity}`
