import { HttpTypes } from './httpConstants'

export interface IAnyObject {
  [key: string]: any
}

export interface ResourceErrorTarget {
  src?: string
  href?: string
  localName?: string
}

export interface MonitorHttp {
  type: HttpTypes
  traceId?: string
  method?: string
  url?: string
  status?: number
  reqData?: any
  // statusText?: string
  sTime?: number
  elapsedTime?: number
  responseText?: any
  time?: number
  isSdkUrl?: boolean
  /** 业务主动取消（XHR abort() / fetch AbortError）：不是失败，只留 cancelled 面包屑、不上报。采集层内部标记，不进上报数据 */
  aborted?: boolean
  // for wx
  errMsg?: string
}

export interface MonitorXMLHttpRequest extends XMLHttpRequest {
  [key: string]: any
  monitor_xhr?: MonitorHttp
}

export interface ErrorStack {
  args: any[]
  func: string
  column: number
  line: number
  url: string
}

export interface IntegrationError {
  message: string
  name: string
  stack: ErrorStack[]
}

export type TNumStrObj = number | string | object

export interface LocalStorageValue<T = any> {
  expireTime?: number
  value: T | string
}

export interface Logger {
  log(...args: any[]): void
  warn(...args: any[]): void
  error(...args: any[]): void
}
