/**
 * 代理 XHR / Fetch / History，供 CCP（API 完成时间）与 SPA 路由检测使用——独立使用引擎
 * （没有注入 eventSource）时的兜底；门面形态下不走这里（ADR-3：全页面只有 browser 一层补丁）。
 *
 * 包装每页只装一次，装的时候不认识任何实例；调用时取「当前绑定的回调」。没有活着的实例时直通。
 * 所以 destroy 之后包装还在，但既不喂数据给已销毁的实例，也不挡新建的实例（L-07）。
 */

type RequestHandler = (url: string) => void
type RouteHandler = (data: unknown, unused: string, url: string | URL | null | undefined) => void

/** 当前实例的回调；实例销毁时解绑（置回 null） */
let requestHandlers: { before: RequestHandler; after: RequestHandler } | null = null
let routeHandler: RouteHandler | null = null
let historyInstalled = false

/** 把 fetch 的 resource 归一化为 url 字符串：string 透传，Request 取 .url，其余空串 */
export const normalizeResource = (resource: unknown): string => {
  if (typeof resource === 'string') return resource
  if (resource && typeof (resource as { url?: unknown }).url === 'string') {
    return (resource as { url: string }).url
  }
  return ''
}

function installXhrProxy(): void {
  if (!('XMLHttpRequest' in window) || window.__monitor_xhr__) return
  // 原样转发全部参数：lib.dom 的重载里第三个参数（async）必填，按「收多少转多少」声明
  const originOpen = window.XMLHttpRequest.prototype.open as (
    this: XMLHttpRequest,
    ...args: unknown[]
  ) => void
  window.__monitor_xhr__ = true
  window.XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    isAsync?: boolean,
    username?: string | null,
    password?: string | null
  ): void {
    requestHandlers?.before(String(url))
    originOpen.call(this, method, url, isAsync, username, password)
    this.addEventListener('loadend', () => {
      requestHandlers?.after(String(url))
    })
  }
}

function installFetchProxy(): void {
  if (!('fetch' in window) || window.__monitor_fetch__) return
  const origin = window.fetch
  window.__monitor_fetch__ = true
  window.fetch = function (resource: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = normalizeResource(resource)
    requestHandlers?.before(url)
    return origin.call(window, resource, init).then(
      (response) => {
        requestHandlers?.after(url)
        return response
      },
      (err: unknown) => {
        // 失败的请求也算「结束」：否则它不进 completeQueue，ACT 会一直等它永不完成
        requestHandlers?.after(url)
        throw err
      }
    )
  }
}

function installHistoryProxy(): void {
  if (!window.history || historyInstalled) return
  const originPushState = history.pushState
  const originReplaceState = history.replaceState
  historyInstalled = true
  history.pushState = function (data: unknown, unused: string, url?: string | URL | null): void {
    routeHandler?.(data, unused, url)
    originPushState.call(history, data, unused, url)
  }
  history.replaceState = function (data: unknown, unused: string, url?: string | URL | null): void {
    routeHandler?.(data, unused, url)
    originReplaceState.call(history, data, unused, url)
  }
}

/**
 * 绑定当前实例的请求回调，并保证 xhr / fetch 代理已装（每页一次）。
 * 返回解绑函数，登记到实例的生命周期，destroy 时调用。
 */
export function bindRequestHandlers(handlers: {
  before: RequestHandler
  after: RequestHandler
}): () => void {
  requestHandlers = handlers
  installXhrProxy()
  installFetchProxy()
  return () => {
    if (requestHandlers === handlers) requestHandlers = null
  }
}

/** 同上，路由回调（history.pushState / replaceState） */
export function bindRouteHandler(handler: RouteHandler): () => void {
  routeHandler = handler
  installHistoryProxy()
  return () => {
    if (routeHandler === handler) routeHandler = null
  }
}
