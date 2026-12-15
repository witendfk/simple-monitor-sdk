/**
 * XHR 替身：继承 EventTarget，保存**全部**监听器（once 语义由 EventTarget 原生提供）。
 * 只保存最后一个监听器的替身测不出监听器累积（C-15）。
 */
export class FakeXHR extends EventTarget {
  readyState = 0
  status = 0
  responseText = ''
  responseType = ''
  withCredentials = false
  headers: Record<string, string> = {}
  method = ''
  url = ''
  /** 置位后下一次 send() 同步抛错（模拟 InvalidStateError），抛完自动复位 */
  sendError: Error | null = null
  /** 有请求在进行中：send 置位，完成 / 取消时清除 */
  private inFlight = false

  open(method: string, url: string): void {
    // 规范：对进行中的请求调用 open() 等同 abort()，同步派发 abort 与 loadend——
    // 这发生在原生 open 内部，早于包装在原生 open 返回之后的任何状态重置
    if (this.inFlight) this.terminate(new Event('abort'))
    this.method = method
    this.url = url
    this.readyState = 1
  }

  setRequestHeader(k: string, v: string): void {
    this.headers[k] = v
  }

  send(_body?: Document | XMLHttpRequestBodyInit | null): void {
    if (this.sendError) {
      const error = this.sendError
      this.sendError = null
      throw error
    }
    this.inFlight = true
  }

  /** 模拟请求完成：readystatechange（宿主自己的监听器）在前，loadend（SDK 的完成监听）在后 */
  fire(status = 500, responseText = ''): void {
    this.readyState = 4
    this.status = status
    this.responseText = responseText
    this.dispatchEvent(new Event('readystatechange'))
    this.terminate(new Event('load'))
  }

  /** 模拟业务 abort()：没有进行中的请求时什么都不做（与真实浏览器一致） */
  abort(): void {
    if (!this.inFlight) return
    this.readyState = 0
    this.status = 0
    this.terminate(new Event('abort'))
  }

  /** 请求终止：先派发起因事件（abort / load），再派发 loadend */
  private terminate(cause: Event): void {
    this.inFlight = false
    this.dispatchEvent(cause)
    this.dispatchEvent(new Event('loadend'))
  }
}
