/**
 * 服务端 API 客户端 + 响应类型（与 apps/server 查询接口一一对应）
 */
const BASE = '/api'
/**
 * 看板访问身份（M7.5 P3 权限分离）：服务端会话 cookie（HttpOnly，登录后自动携带）。
 * 管理密钥不进构建产物——凭据只存在于用户输入 → /auth/login 换取会话。
 * 401 统一抛 AuthRequiredError，App 壳捕获后展示登录视图。
 */
export class AuthRequiredError extends Error {
  constructor() {
    super('authentication required')
    this.name = 'AuthRequiredError'
  }
}

function handleAuth(res: Response): Response {
  if (res.status === 401) {
    // 全局广播：会话过期/未登录——App 壳监听后回落登录视图（视图层无需各自处理）
    window.dispatchEvent(new CustomEvent('sm:auth-lost'))
    throw new AuthRequiredError()
  }
  return res
}

export const authApi = {
  login: async (account: string, password: string): Promise<void> => {
    const res = await fetch('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account, password }),
    })
    if (!res.ok) throw new Error('账号或密码错误')
  },
  logout: (): Promise<void> => fetch('/auth/logout', { method: 'POST' }).then(() => undefined),
  me: async (): Promise<{ account: string; apikey: string; projectName: string | null }> => {
    const res = await fetch(`${BASE.replace('/api', '')}/auth/me`).then(handleAuth)
    return (await res.json()) as { account: string; apikey: string; projectName: string | null }
  },
}

export interface ErrorGroup {
  fingerprint: string
  type: string
  message: string
  count: number
  affectedSessions: number
  firstSeen: string
  lastSeen: string
  releases: string[]
  firstSeenRelease?: string
  isNewInRelease?: boolean
  /** 状态机（P5b）：PG issues 透出；未知指纹视为 open */
  status?: 'open' | 'resolved' | 'ignored'
}

export interface Overview {
  since: string
  until: string
  totalEvents: number
  errorCount: number
  perfCount: number
  sessionCount: number
  topErrors: Array<{ fingerprint: string; type: string; message: string; count: number }>
  health: {
    score: number
    tone: 'healthy' | 'watch' | 'poor'
    deductions: Array<{ domain: string; why: string; pts: number }>
  }
}

export interface TrendBucket {
  hour: string
  count: number
}

export interface PagePerf {
  page: string
  samples: number
  lcpP75: number | null
  clsP75: number | null
  inpP75: number | null
  fcpP75: number | null
  ttfbP75: number | null
}

export interface PerfTrendPoint {
  hour: string
  count: number
  p50: number | null
  p75: number | null
  p95: number | null
}

export interface PerfQuantiles {
  metric: string
  count: number
  p50: number | null
  p75: number | null
  p95: number | null
}

export interface SymbolicatedFrame {
  url?: string | null
  func?: string | null
  line?: number | null
  column?: number | null
  original?: {
    source: string
    line: number | null
    column: number | null
    name?: string | null
  } | null
}

export interface ErrorDetail {
  kind: 'error'
  type: string
  apikey: string
  release?: string
  sessionId: string
  /** 业务用户身份（setUser，S1） */
  userId?: string
  page: string
  viewId?: string
  device: Record<string, string>
  error?: {
    message: string
    name?: string
    level?: string
    fingerprint: string
    componentName?: string
    stackFrames: Array<{
      url?: string | null
      func?: string | null
      line?: number | null
      column?: number | null
    }>
    http?: { method?: string; url?: string; status?: number; elapsedTime?: number }
  }
  breadcrumbs?: Array<{ type: string; data?: unknown; level?: string; time?: number }>
  symbolicatedStack?: SymbolicatedFrame[]
}

async function getJson<T>(path: string): Promise<T> {
  const res = handleAuth(await fetch(`${BASE}${path}`, { credentials: 'include' }))
  if (!res.ok) throw new Error(`GET ${path} → ${res.status}`)
  return (await res.json()) as T
}

export interface AlertRule {
  id: string
  apikey: string
  type: 'error_spike' | 'perf_threshold'
  name: string
  webhookUrl: string
  cooldownMinutes: number
  enabled: boolean
  config: Record<string, unknown>
}

export interface AlertFire {
  id: string
  ruleId: string
  ruleName: string
  apikey: string
  firedAt: string
  message: string
  context: Record<string, unknown>
}

export const alertApi = {
  list: () => getJson<AlertRule[]>('/alert-rules'),
  create: (rule: Omit<AlertRule, 'id'>) =>
    fetch(`${BASE}/alert-rules`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rule),
    })
      .then(handleAuth)
      .then(async (res) => {
        if (!res.ok) throw new Error(`create failed: ${res.status}`)
        return (await res.json()) as AlertRule
      }),
  remove: (id: string) =>
    fetch(`${BASE}/alert-rules/${id}`, {
      method: 'DELETE',
      credentials: 'include',
    })
      .then(handleAuth)
      .then((res) => {
        if (!res.ok) throw new Error(`delete failed: ${res.status}`)
      }),
  fires: (limit = 50) => getJson<AlertFire[]>(`/alert-fires?limit=${limit}`),
}

export const errorsApi = {
  /** 状态流转（P5b 状态机） */
  setStatus: async (
    fingerprint: string,
    status: 'open' | 'resolved' | 'ignored'
  ): Promise<void> => {
    const res = await fetch(`${BASE}/errors/${fingerprint}/status`, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    })
    handleAuth(res)
    if (!res.ok) throw new Error(`setStatus failed: ${res.status}`)
  },
  trend: (hours = 24) =>
    getJson<{ hours: number; buckets: TrendBucket[] }>(`/errors/trend?hours=${hours}`),
}

export const api = {
  overview: (sinceMinutes: number) => getJson<Overview>(`/overview?sinceMinutes=${sinceMinutes}`),
  performanceByPage: (sinceMinutes: number) =>
    getJson<PagePerf[]>(`/performance/by-page?sinceMinutes=${sinceMinutes}`),
  errors: (limit = 50, release?: string) =>
    getJson<ErrorGroup[]>(
      `/errors?limit=${limit}${release ? `&release=${encodeURIComponent(release)}` : ''}`
    ),
  errorDetail: (fingerprint: string) =>
    getJson<ErrorDetail>(`/errors/${encodeURIComponent(fingerprint)}`),
  performance: (metric: string, sinceMinutes: number) =>
    getJson<PerfQuantiles>(
      `/performance?metric=${encodeURIComponent(metric)}&sinceMinutes=${sinceMinutes}`
    ),
  performanceTrend: (metric: string, hours = 24) =>
    getJson<PerfTrendPoint[]>(
      `/performance/trend?metric=${encodeURIComponent(metric)}&hours=${hours}`
    ),
  sourcemaps: (release?: string) =>
    getJson<SourcemapArtifactInfo[]>(
      `/sourcemaps${release ? `?release=${encodeURIComponent(release)}` : ''}`
    ),
}

/** SourceMap 工件（列表形态：不含 map 本体） */
export interface SourcemapArtifactInfo {
  release: string
  url: string
  sizeBytes: number
  uploadedAt: number
}
