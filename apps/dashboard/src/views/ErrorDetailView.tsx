/**
 * 错误详情：符号化堆栈（原始源码位置高亮）+ 面包屑时间线（按类型人话化渲染）
 *
 * 面包屑的读者想知道「用户在什么操作过程中出的错」——因此按类型提取关键字段
 * 拼成人话（点击了什么 / 哪个请求失败 / 抛了什么异常），原始 JSON 折叠保留备查；
 * 连续重复的同类 crumbs（console 噪声等）折叠为一条 ×N。
 */
import { useEffect, useState } from 'react'
import { api, errorsApi, type ErrorDetail } from '../api'

interface Crumb {
  type: string
  data?: unknown
  level?: string
  time?: number
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : null
}

/** URL → path+search（面包屑里省略 origin，页面域名人人都知道） */
function pathOf(u: unknown): string {
  if (typeof u !== 'string' || u.length === 0) return ''
  try {
    const parsed = new URL(u)
    return parsed.pathname + parsed.search
  } catch {
    return u
  }
}

/** HTML 片段 → 「<a class="x">支付</a>」→ { tag:'a', cls:'x', text:'支付' } */
function parseClickHtml(html: string): { tag: string; cls: string; text: string } {
  const tag = /^<(\w+)/.exec(html)?.[1] ?? '元素'
  const cls = /class="([^"]*)"/.exec(html)?.[1] ?? ''
  const text = html
    .replace(/<[^>]+>/g, '')
    .trim()
    .slice(0, 30)
  return { tag, cls: cls.split(/\s+/).filter(Boolean)[0] ?? '', text }
}

type Tone = 'action' | 'request' | 'error' | 'noise'

/** 按类型提取人话；无法识别的类型回落原始 JSON 截断 */
function formatCrumb(b: Crumb): { label: string; text: string; tone: Tone } {
  const d = asRecord(b.data)
  switch (b.type) {
    case 'Click': {
      // SDK 侧 data 形态两种兼容：{ category, data: '<html>' } 对象或裸 html 字符串
      const html = typeof d?.data === 'string' ? d.data : typeof b.data === 'string' ? b.data : ''
      const { tag, cls, text } = parseClickHtml(html)
      const where = cls ? `${tag}.${cls}` : tag
      return {
        label: '点击',
        text: text ? `点击「${text}」（${where}）` : `点击 ${where}`,
        tone: 'action',
      }
    }
    case 'Tap': {
      const text = typeof d?.data === 'string' ? d.data : String(b.data ?? '')
      return { label: '点击', text: `点击「${text.slice(0, 30)}」`, tone: 'action' }
    }
    case 'Fetch':
    case 'Xhr': {
      const method = String(d?.name ?? '').split('--')[1] || String(d?.name ?? 'GET')
      const req = asRecord(d?.request)
      const status = asRecord(d?.response)?.status
      const ms = Math.round(Number(d?.elapsedTime ?? 0))
      const ok = Number(status) >= 200 && Number(status) < 300
      return {
        label: '请求',
        text: `${method} ${pathOf(req?.url) || '?'} → ${status ?? '?'}（${ms}ms）`,
        tone: ok ? 'request' : 'error',
      }
    }
    case 'Console': {
      const level = String(d?.level ?? 'log')
      const args = Array.isArray(d?.args) ? (d.args as unknown[]).join(' ') : String(d?.args ?? '')
      return {
        label: '控制台',
        text: `console.${level}：${args.slice(0, 110)}`,
        tone: level === 'error' ? 'error' : 'noise',
      }
    }
    case 'Unhandledrejection':
      return {
        label: '异常',
        text: `未捕获 Promise 拒绝：${String(d?.name ?? 'Error')}（${String(d?.message ?? '').slice(0, 90)}）`,
        tone: 'error',
      }
    case 'Route': {
      const from = pathOf(d?.from) || String(d?.from ?? '?')
      const to = pathOf(d?.to) || String(d?.to ?? '?')
      return {
        label: '路由',
        text: `路由切换 ${from} → ${to}`,
        tone: 'action',
      }
    }
    case 'Resource': {
      const src = String(d?.message ?? '').replace(/^资源地址:\s*/, '')
      return {
        label: '资源',
        text: `${String(d?.name ?? '资源加载失败')}（${src.slice(0, 80)}）`,
        tone: 'error',
      }
    }
    default:
      return {
        label: b.type,
        text: (typeof b.data === 'string' ? b.data : (JSON.stringify(b.data) ?? '')).slice(0, 110),
        tone: 'request',
      }
  }
}

/** 面包屑 → 折叠连续重复项（识别键 = 类型 + 人话文本） */
function foldCrumbs(
  crumbs: Crumb[]
): Array<{ crumb: Crumb; label: string; text: string; tone: Tone; count: number }> {
  const out: Array<{ crumb: Crumb; label: string; text: string; tone: Tone; count: number }> = []
  for (const b of crumbs) {
    const { label, text, tone } = formatCrumb(b)
    const last = out[out.length - 1]
    if (last && last.text === text && last.crumb.type === b.type) {
      last.count += 1
    } else {
      out.push({ crumb: b, label, text, tone, count: 1 })
    }
  }
  return out
}

export function ErrorDetailView({
  fingerprint,
  onBack,
}: {
  fingerprint: string
  onBack: () => void
}) {
  const [detail, setDetail] = useState<ErrorDetail | null>(null)
  const [statusNote, setStatusNote] = useState('')
  const setStatus = (status: 'resolved' | 'ignored'): void => {
    errorsApi
      .setStatus(fingerprint, status)
      .then(() => setStatusNote(`已标记${status === 'resolved' ? '已解决' : '已忽略'}`))
      .catch(() => setStatusNote('标记失败（PG 未接线或会话过期）'))
  }
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .errorDetail(fingerprint)
      .then(setDetail)
      .catch((e: Error) => setError(e.message))
  }, [fingerprint])

  if (error) return <p className="error-text">加载失败：{error}</p>
  if (!detail) return <p>加载中…</p>

  const frames =
    detail.symbolicatedStack ??
    (detail.error?.stackFrames ?? []).map((f) => ({ ...f, original: null as null }))

  return (
    <section>
      <button className="button" onClick={onBack}>
        ← 返回列表
      </button>
      <button className="button" onClick={() => setStatus('resolved')}>
        标记已解决
      </button>
      <button className="button" onClick={() => setStatus('ignored')}>
        忽略
      </button>
      {statusNote && (
        <span className="muted" style={{ marginLeft: 10, fontSize: 12.5 }}>
          {statusNote}
        </span>
      )}
      <h3>
        <code>{detail.type}</code>
        {detail.error?.componentName && (
          <span className="muted"> @{detail.error.componentName}</span>
        )}
      </h3>
      <p className="mono error-text">{detail.error?.message}</p>
      <p className="muted">
        页面 {detail.page || '—'}
        {detail.viewId && ` · 视图 ${detail.viewId}`}
        {detail.release && ` · 发版 ${detail.release}`}
        {detail.userId && ` · 用户 ${detail.userId}`}
        {` · 会话 ${detail.sessionId.slice(0, 8)}`}
      </p>

      {/* AJAX 类错误没有 JS 堆栈——空段不渲染标题，避免「空堆栈」困惑 */}
      {frames.length > 0 && (
        <>
          <h4>堆栈{detail.symbolicatedStack?.some((f) => f.original) && '（已符号化 ✅）'}</h4>
          <ol className="stack-list">
            {frames.map((f, i) => (
              <li key={i} className="stack-frame">
                <div className="mono">
                  {f.func ?? '(anonymous)'} @ {f.url ?? '?'}:{f.line ?? '?'}:{f.column ?? '?'}
                </div>
                {f.original && (
                  <div className="mono original-frame">
                    ↳ {f.original.source}:{f.original.line ?? '?'}:{f.original.column ?? '?'}
                    {f.original.name && ` (${f.original.name})`}
                  </div>
                )}
              </li>
            ))}
          </ol>
        </>
      )}

      <h4>面包屑（出错前行为）</h4>
      {(detail.breadcrumbs?.length ?? 0) === 0 && <p className="muted">无</p>}
      <ul className="crumb-list">
        {foldCrumbs((detail.breadcrumbs ?? []) as Crumb[]).map(
          ({ crumb, label, text, tone, count }, i) => (
            <li key={i} className={`crumb-${tone}`}>
              <span className="t">
                {crumb.time ? new Date(crumb.time).toLocaleTimeString() : '—'}
              </span>
              <span className="crumb-chip">{label}</span>
              <span className="crumb-text">{text}</span>
              {count > 1 && <span className="badge gray crumb-count">×{count}</span>}
              <details className="crumb-raw">
                <summary>原始</summary>
                <pre className="mono">
                  {JSON.stringify(
                    {
                      type: crumb.type,
                      level: crumb.level,
                      ...(asRecord(crumb.data) ?? { data: crumb.data }),
                    },
                    null,
                    2
                  )}
                </pre>
              </details>
            </li>
          )
        )}
      </ul>
    </section>
  )
}
