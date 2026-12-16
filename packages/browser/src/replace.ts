/**
 * 采集器（replace）
 *
 * 所有「包装/监听原生 API」的同质逻辑集中在此，只负责：
 * 拿到原生事件 → 解析出数据 → client.registry 分发。
 * 不做 transform / send —— 那是 handleEvents.ts 的职责。
 *
 * 页面级 instrumentation（L-07）：包装与监听每个页面只装一次，装的时候不认识任何 client；
 * 事件到来时取「当前绑定的 client」（currentClient）。没有绑定就直通——宿主行为不变，只是不采集。
 * 所以 destroy 之后同一个页面可以换 client 重新 init，每个事件恰好进当前绑定的那一个实例。
 * replaceOld 的 __monitor_wrapped 标记防同方法被其他库重复包装。
 */

import { EventTypes, HttpTypes, BreadCrumbTypes, Severity } from '@simple-monitor/types'
import {
  on,
  replaceOld,
  getTimestamp,
  interceptStr,
  mask,
  throttle,
  htmlElementAsString,
  getLocationHref,
  logger,
} from '@simple-monitor/utils'
import type { MonitorClient } from '@simple-monitor/core'
import type { ResourceErrorTarget, MonitorHttp, MonitorXMLHttpRequest } from '@simple-monitor/types'
import { getInstrumentedClient } from './currentClient'
import { replayEnvelope } from './handleEvents'
import { PRECOLLECT_KEY, type PrecollectedError, type PrecollectState } from './precollect'

/**
 * 判断 event.target 是否为资源元素（img/script/link 等）。
 * 资源加载失败时，target 是元素本身且不含 error 信息；代码错误时 target 是 window。
 */
function isResourceTarget(target: EventTarget | null): target is HTMLElement {
  return target instanceof HTMLElement
}

/**
 * 全局 error 事件 → 分流「代码错误」与「资源错误」并分发。
 * 两者使用独立静默开关（ERROR / RESOURCE_ERROR_EVENT），互不连带。
 * `time` 只在回放预采集的错误时传（L-05）。
 */
function dispatchWindowError(client: MonitorClient, e: Event, time?: number): void {
  const target = e.target as EventTarget | null

  // 资源错误：target 是元素
  if (isResourceTarget(target)) {
    if (client.isSilent(EventTypes.RESOURCE_ERROR_EVENT)) return
    const element = target as HTMLElement
    const payload = {
      target: element,
      src: (element as HTMLImageElement).src || element.getAttribute('src') || '',
      href: element.getAttribute('href') || '',
      localName: element.localName,
    } as ResourceErrorTarget
    client.registry.trigger(
      EventTypes.RESOURCE_ERROR_EVENT,
      time === undefined ? payload : replayEnvelope(payload, time)
    )
    return
  }

  // 代码错误：走通用 error 通道
  if (client.isSilent(EventTypes.ERROR)) return
  client.registry.trigger(EventTypes.ERROR, time === undefined ? e : replayEnvelope(e, time))
}

/**
 * 监听全局 error 事件，分流「代码错误」与「资源错误」。
 */
export function listenError(): void {
  on(
    window,
    'error',
    (e: Event) => {
      const client = getInstrumentedClient()
      if (client) dispatchWindowError(client, e)
    },
    true // 捕获阶段 —— 资源错误必须在此阶段捕获
  )
}

/**
 * 封存预采集队列并取走全部条目（采集层装配时调用，每页只取得到一次）。
 * 没装过 loader 也留一份已封存的状态：此后再调 precollect() 不会重复挂监听。
 */
function takePrecollected(): { queue: PrecollectedError[]; dropped: number } {
  if (typeof window === 'undefined') return { queue: [], dropped: 0 }
  const globals = window as unknown as Record<string, PrecollectState | undefined>
  const state = globals[PRECOLLECT_KEY] ?? { sealed: true, queue: [], dropped: 0 }
  state.sealed = true
  globals[PRECOLLECT_KEY] = state
  return { queue: state.queue.splice(0), dropped: state.dropped }
}

/**
 * 回放预采集的错误（L-05）：封存队列，把每条原始事件按发生时刻交给正式通道。
 * 与实时采集走同一套处理（静默开关、规范化、面包屑、过滤、去重），只是时间是它真正发生的时刻。
 */
export function replayPrecollected(client: MonitorClient): void {
  const { queue, dropped } = takePrecollected()
  for (const item of queue) {
    try {
      if (item.type === 'unhandledrejection') {
        const reason = (item.event as PromiseRejectionEvent).reason
        client.registry.trigger(EventTypes.UNHANDLEDREJECTION, replayEnvelope(reason, item.time))
      } else {
        dispatchWindowError(client, item.event, item.time)
      }
    } catch {
      /* 单条回放失败不影响其余，也不向宿主抛 */
    }
  }
  if (dropped > 0) {
    // logger 默认关着：丢了多少要进数据，而不只是控制台。这条面包屑随之后的错误信封上报，
    // 计数同时进丢弃账本（H-02）
    const message = `SDK 初始化之前有 ${dropped} 条错误超出预采集队列上限，未上报`
    client.breadcrumb.push({
      type: BreadCrumbTypes.CUSTOMER,
      category: client.breadcrumb.getCategory(BreadCrumbTypes.CUSTOMER),
      data: { message, dropped },
      level: Severity.Warning,
      time: getTimestamp(),
    })
    client.transport.recordDrop('error', 'queue_overflow', dropped)
    logger.warn(`[precollect] ${message}`)
  }
}

/**
 * 监听未捕获的 Promise rejection。
 */
export function listenUnhandledRejection(): void {
  on(window, 'unhandledrejection', (e: Event) => {
    const client = getInstrumentedClient()
    if (!client || client.isSilent(EventTypes.UNHANDLEDREJECTION)) return
    const reason = (e as PromiseRejectionEvent).reason
    client.registry.trigger(EventTypes.UNHANDLEDREJECTION, reason)
  })
}

/**
 * 包装 XMLHttpRequest：open 记录 method/url/traceId，send 记请求体，
 * 请求完成（readyState=4）时触发采集。
 *
 * 追踪头注入（ADR-7）：enableTraceId + includeHttpUrlTraceIdRegExp 命中时，
 * open 后注入 traceparent（字段名可配），并把同一个 traceId 记入 monitor_xhr——
 * 请求头与上报数据对齐，服务端才能串起前后端链路（修复旧版「只生成不注入」）。
 *
 * 防自循环：open 时用 isSdkTransportUrl 判定是否为上报地址，
 * 是则在 monitor_xhr.isSdkUrl 打标，完成时跳过分发。
 */
export function xhrReplace(): void {
  if (typeof window === 'undefined' || typeof XMLHttpRequest === 'undefined') return
  const proto = XMLHttpRequest.prototype

  replaceOld(
    proto,
    'open',
    (originalOpen) =>
      function (this: MonitorXMLHttpRequest, ...args: any[]): void {
        const method = args[0]
        const rawUrl = args[1]
        const urlStr = typeof rawUrl === 'string' ? rawUrl : String(rawUrl ?? '')
        // 先调原生 open，再重置记录：规范规定对进行中的请求调用 open() 等同 abort()，
        // 它会在原生 open 内部同步派发 abort / loadend。这组事件属于上一个请求，必须让它读到
        // 上一个 monitor_xhr；先重置的话会把新请求误标成「已取消」，新请求完成后不被采集
        originalOpen.apply(this, args)
        const client = getInstrumentedClient()
        if (!client) {
          // 没有绑定（destroy 之后）：清掉绑定期间留下的记录，send 也就不会再挂完成监听
          delete this.monitor_xhr
          return
        }
        this.monitor_xhr = {
          type: HttpTypes.XHR,
          method,
          url: urlStr,
          sTime: getTimestamp(),
          traceId: undefined as unknown as string,
          isSdkUrl: client.transport.isSdkTransportUrl(urlStr),
        }
        if (!this.monitor_xhr.isSdkUrl) {
          try {
            client.options.resolveTraceId(urlStr, (fieldName, traceId) => {
              this.setRequestHeader(fieldName, traceId)
              this.monitor_xhr!.traceId = traceId
            })
          } catch {
            /* 响应已发出等场景无法设头，忽略 */
          }
        }
      }
  )

  replaceOld(
    proto,
    'send',
    (originalSend) =>
      function (this: MonitorXMLHttpRequest, ...args: any[]): void {
        const monitorXhr = this.monitor_xhr
        if (!monitorXhr) {
          originalSend.apply(this, args)
          return
        }
        const body = args[0]
        monitorXhr.reqData = sanitizeReqData(body)

        // 完成监听触发即摘除（loadend + once）。旧实现每次 send 都挂一个 readystatechange 且从不摘除：
        // 业务复用 XHR 实例（连接池、重试封装）时监听器逐次累积，第 N 次请求会被采集 N 次
        const onLoadEnd = (): void => completeXhr(this)
        this.addEventListener('loadend', onLoadEnd, { once: true })

        // 业务主动 abort() 不是失败：打标，handler 据此只留面包屑不上报。监听每个实例只挂一次
        // （不是每次 send），复用的实例上同样不累积
        if (!this.monitor_abort_bound) {
          this.monitor_abort_bound = true
          this.addEventListener('abort', () => {
            if (this.monitor_xhr) this.monitor_xhr.aborted = true
          })
        }

        try {
          originalSend.apply(this, args)
        } catch (error) {
          // send 同步抛错（InvalidStateError 等）：摘掉刚挂的监听器，不留悬空引用到下一次请求；异常原样抛回
          this.removeEventListener('loadend', onLoadEnd)
          throw error
        }
      }
  )
}

/**
 * 安全读取响应文本：业务设置 responseType='json'|'blob'|'arraybuffer' 时
 * 访问 responseText 会抛 InvalidStateError——监控不允许向宿主抛异常（总纲 §3.2）。
 * 统一截断到 2048 字符。
 */
function safeResponseText(xhr: XMLHttpRequest): string {
  try {
    const responseType = xhr.responseType
    if (responseType === '' || responseType === 'text') {
      return interceptStr(mask(String(xhr.responseText ?? '')), 2048)
    }
    return `[${responseType}]`
  } catch {
    return ''
  }
}

/** XHR 完成时补全 status/耗时/响应体，按 isSdkUrl / 静默开关决定是否分发（aborted 标记随数据交给 handler）。 */
function completeXhr(xhr: MonitorXMLHttpRequest): void {
  try {
    const monitorXhr = xhr.monitor_xhr
    if (!monitorXhr) return
    monitorXhr.status = xhr.status
    monitorXhr.elapsedTime = getTimestamp() - (monitorXhr.sTime ?? 0)
    monitorXhr.time = monitorXhr.sTime
    monitorXhr.responseText = safeResponseText(xhr)
    if (monitorXhr.isSdkUrl) return
    // 请求发出后才 destroy 的情况：完成时没有绑定，不采集
    const client = getInstrumentedClient()
    if (!client || client.isSilent(EventTypes.XHR)) return
    client.registry.trigger(EventTypes.XHR, monitorXhr)
  } catch {
    // 采集异常不允许波及业务请求回调
  }
}

/**
 * 请求体脱敏统一出口：XHR 与 fetch 共用同一函数，
 * 防止复制漂移再次漏掉 mask（隐私纪律：HTTP body 入信封前必脱敏+截断）。
 */
function sanitizeReqData(body: unknown): string {
  return interceptStr(mask(typeof body === 'string' ? body : ''), 2048)
}

/**
 * 包装 window.fetch：记录请求信息，响应/失败时触发采集。
 * 二进制/大响应跳过 body 读取（clone().text() 会把整个 body 拉进内存）。
 */
export function fetchReplace(): void {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return

  replaceOld(
    window,
    'fetch',
    (originalFetch) =>
      function (this: unknown, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
        const call = (requestInit?: RequestInit): Promise<Response> =>
          (originalFetch as (...a: unknown[]) => Promise<Response>).apply(window, [
            input,
            requestInit,
          ])
        // 没有绑定（destroy 之后）：原样直通，连追踪头都不注入
        const client = getInstrumentedClient()
        if (!client) return call(init)

        const url = resolveFetchUrl(input)
        const sTime = getTimestamp()
        const method = resolveFetchMethod(input, init)
        // 防自循环：SDK 自身上报（BatchSender 主动期走 fetch）不再采集——
        // 与 xhr 通道的 isSdkUrl 语义对齐（§3.7：上报请求混入面包屑 + dsn
        // 不可用时的自反馈放大）
        if (client.transport.isSdkTransportUrl(url)) {
          return call(init)
        }

        // 追踪头注入（ADR-7）：复制请求头后写入，保持业务原 init 不被修改
        let traceId: string | undefined
        let requestInit = init
        try {
          client.options.resolveTraceId(url, (fieldName, tid) => {
            traceId = tid
            // 请求头来源与 fetch 规范一致：init 给了 headers 就以它为准，否则取 Request 自带的。
            // 旧实现只读 init?.headers——fetch(Request) 时它是空的，注入追踪头等于把业务设置的
            // Content-Type / Authorization 整体替换掉，带凭证的请求变成无凭证请求
            const headers = new Headers(resolveFetchHeaders(input, init))
            headers.set(fieldName, tid)
            requestInit = { ...init, headers }
          })
        } catch {
          /* Headers 不可用等极端环境：跳过注入 */
        }

        return (originalFetch as (...a: any[]) => Promise<Response>)
          .apply(window, [input, requestInit])
          .then(
            (res: Response) => {
              readResponseBody(res, (text) => {
                triggerFetch({
                  type: HttpTypes.FETCH,
                  url,
                  method,
                  status: res.status,
                  reqData: sanitizeReqData(requestInit?.body),
                  sTime,
                  elapsedTime: getTimestamp() - sTime,
                  time: sTime,
                  responseText: text,
                  traceId,
                })
              })
              return res
            },
            (err: unknown) => {
              // 业务主动取消（AbortController / signal）不是失败：带上 aborted 标记，handler 只留面包屑不上报。
              // AbortSignal.timeout 触发的 TimeoutError 不在此列——超时是真实失败
              triggerFetch({
                type: HttpTypes.FETCH,
                url,
                method,
                status: 0,
                aborted: isAbortError(err),
                reqData: sanitizeReqData(requestInit?.body),
                sTime,
                elapsedTime: getTimestamp() - sTime,
                time: sTime,
                responseText: '',
                traceId,
              })
              throw err
            }
          )
      }
  )
}

/**
 * 按需读取响应体：二进制类型 / 超大响应直接跳过（记占位标记），
 * 其余 clone 后异步读取并截断——不阻塞业务消费原响应。
 * 读取有界（§3.3 P1）：最多采样 SAMPLE_READ_MAX_BYTES 字节即断开克隆流，
 * 无 Content-Length 的大型/持续流式响应不再把整个正文读进宿主内存
 * （旧实现 clone().text() 全量读入，采集内存随正文线性增长）。
 */
const SAMPLE_READ_MAX_BYTES = 4096

/**
 * 采样的克隆体必须与原响应同生共死。
 * Node 的 fetch（undici）给每个 Response 的内部对象登记了 FinalizationRegistry：对象被回收时，
 * 若它登记的那条流「未上锁、未读取」就直接取消。res.clone() 把这个登记挂在克隆体上，指向的
 * 却是留在原响应里的那条分支——克隆体被回收，业务还没开始读的原响应就被取消（随后读会报
 * Body is unusable）。克隆体没人持有的话下一轮 GC 就会被回收，所以以原响应为键持有它：
 * 原响应活着它就活着，两边都被丢弃时才一起回收、流照常释放。
 */
const sampleClones = new WeakMap<Response, Response>()

/** 取一个与原响应同寿命的采样克隆体 */
function cloneForSample(res: Response): Response {
  const clone = res.clone()
  sampleClones.set(res, clone)
  return clone
}

async function readBoundedSample(res: Response, consume: (text: string) => void): Promise<void> {
  const reader = cloneForSample(res).body?.getReader?.()
  if (!reader) {
    // 无 body 流可读的极端环境：退化全量读（此时不存在可增长的流）
    consume(interceptStr(mask(await cloneForSample(res).text()), 2048))
    return
  }
  const decoder = new TextDecoder('utf-8')
  let sample = ''
  let read = 0
  while (read < SAMPLE_READ_MAX_BYTES && sample.length < 2048) {
    const { done, value } = await reader.read()
    if (done) break
    read += value.byteLength
    sample += decoder.decode(value, { stream: true })
  }
  // 立即断开克隆流；业务对原响应的消费不受 clone 取消影响。
  // 不 await：undici 对未关闭流的克隆体 cancel() 永不 resolve，等待会挂起整条采集链
  try {
    void reader.cancel().catch(() => {
      /* 流已关闭的竞态 */
    })
  } catch {
    /* reader 不可用 */
  }
  consume(interceptStr(mask(sample), 2048))
}

function readResponseBody(res: Response, consume: (text: string) => void): void {
  try {
    const contentType = res.headers.get('content-type') || ''
    const contentLength = Number(res.headers.get('content-length') || 0)
    const isBinary =
      /^(image|video|audio|font)\//.test(contentType) ||
      contentType.includes('octet-stream') ||
      contentType.includes('event-stream') // SSE：克隆读会缓冲整条流，跳过
    if (isBinary || (contentLength > 0 && contentLength > 512 * 1024)) {
      consume('[skipped:binary-or-large]')
      return
    }
    void readBoundedSample(res, consume).catch(() => {
      /* body 已被业务消费/流错误：放弃采集 */
    })
  } catch {
    /* headers 不可用等极端环境 */
  }
}

function resolveFetchUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return (input as Request).url || ''
}

function resolveFetchMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) return String(init.method)
  if (typeof input !== 'string' && !(input instanceof URL) && input.method) {
    return input.method
  }
  return 'GET'
}

/**
 * fetch(input, init) 实际使用的请求头来源（规范语义：init.headers 存在则整体替换 Request 自带的，
 * 否则继承）。字符串 / URL 入参没有自带请求头，返回 undefined。
 */
function resolveFetchHeaders(
  input: RequestInfo | URL,
  init?: RequestInit
): HeadersInit | undefined {
  if (init?.headers != null) return init.headers
  const request = input as Partial<Request> | undefined
  return request && typeof request === 'object' && request.headers ? request.headers : undefined
}

/** 按 name 判断而不是 instanceof：跨 realm（iframe）的 DOMException 过不了 instanceof */
function isAbortError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError'
}

function triggerFetch(data: MonitorHttp): void {
  // 请求发出后才 destroy 的情况：没有绑定，不采集
  const client = getInstrumentedClient()
  if (!client || client.isSilent(EventTypes.FETCH)) return
  client.registry.trigger(EventTypes.FETCH, data)
}

/**
 * 包装 console.log/info/warn/error/debug：每次调用先分发到面包屑，
 * 再执行原方法（保证业务日志正常输出）。
 * 受 silentConsole 控制（handler 侧检查）；是否真正写入面包屑由 handleConsole 决定。
 */
export function consoleReplace(): void {
  if (typeof console === 'undefined' || !console) return
  const levels = ['log', 'info', 'warn', 'error', 'debug']
  levels.forEach((level) => {
    replaceOld(
      console,
      level,
      (original) =>
        function (...args: unknown[]): void {
          const client = getInstrumentedClient()
          if (client) client.registry.trigger(EventTypes.CONSOLE, { level, args })
          if (typeof original === 'function') {
            original.apply(console, args)
          }
        }
    )
  })
}

/**
 * DOM 点击采集：节流后把目标节点序列化为字符串 → 面包屑（还原用户操作链）。
 * 节流间隔取 options.throttleDelayTime（默认 200ms，与配置默认值一致），是 client 的配置——
 * 按 client 各建一个节流函数，随 client 回收。
 */
export function domReplace(): void {
  if (typeof document === 'undefined') return
  const throttled = new WeakMap<MonitorClient, (e: Event) => void>()
  const handler = (e: Event): void => {
    const client = getInstrumentedClient()
    if (!client) return
    let fn = throttled.get(client)
    if (!fn) {
      fn = throttle((evt: Event): void => {
        const current = getInstrumentedClient()
        if (!current || current.isSilent(EventTypes.DOM)) return
        const html = htmlElementAsString(evt.target as HTMLElement)
        if (html) {
          current.registry.trigger(EventTypes.DOM, { category: 'click', data: html })
        }
      }, client.options.throttleDelayTime)
      throttled.set(client, fn)
    }
    fn(e)
  }
  on(document, 'click', handler, true)
}

/**
 * 路由采集：重写 history.pushState/replaceState + 监听 hashchange/popstate，
 * 统一触发 onRouteChange 钩子并写入面包屑。
 */
let lastHref = ''

/** 绑定 client 时复位路由基线：此后第一次路由变化的 from 是绑定当时的地址 */
export function resetRouteBaseline(): void {
  lastHref = getLocationHref()
}

export function historyReplace(): void {
  if (typeof window === 'undefined' || typeof window.history === 'undefined') return
  resetRouteBaseline()

  const wrap = (method: 'pushState' | 'replaceState'): void => {
    replaceOld(
      history,
      method,
      (original) =>
        function (...args: any[]): void {
          const url = args[2]
          original.apply(history, args)
          triggerRoute(url)
        }
    )
  }
  wrap('pushState')
  wrap('replaceState')

  on(window, 'hashchange', (e) => {
    const ev = e as HashChangeEvent
    // 不传 from：与 pushState/popstate 统一走 lastHref 去重——修复
    // 「pushState(#/b) 已触发 HISTORY 且 lastHref 已更新，随后的 hashchange
    // 再以 oldURL 触发一次」的双面包屑（vue-router hash 模式必现，§3.7）
    triggerRoute(ev.newURL)
  })
  on(window, 'popstate', () => {
    triggerRoute(getLocationHref())
  })
}

/** 规范化目标地址（补全相对路径），去重相同路由，再按静默开关决定是否分发。 */
function triggerRoute(to?: string | null, from?: string | null): void {
  const fromUrl = from || lastHref
  let toUrl = to || getLocationHref()
  if (toUrl && !/^https?:\/\//.test(toUrl)) {
    try {
      toUrl = new URL(toUrl, getLocationHref()).href
    } catch {
      /* 解析失败保持原值 */
    }
  }
  const client = getInstrumentedClient()
  if (fromUrl === toUrl || !client) {
    // 没有绑定（destroy 之后）也照常更新基线：下一次路由的去重与 from 都以真实地址为准
    lastHref = toUrl
    return
  }
  lastHref = toUrl
  if (client.isSilent(EventTypes.HISTORY)) return
  client.registry.trigger(EventTypes.HISTORY, { from: fromUrl, to: toUrl })
}
