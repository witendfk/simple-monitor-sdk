/**
 * 性能视图（P5c 定稿 UI）：页面维度 tabs + Vitals P75 卡 + 页面性能排行。
 * 「全部页面」口径取 /api/performance 全站分位；页面口径取 /api/performance/by-page 行。
 * NT 分解 / TTFB / LongTask 三档 / LCP 趋势依赖指标结构化拆行（M8 前小切片），本轮诚实不展示。
 */
import { useEffect, useMemo, useState } from 'react'
import { api, type PagePerf, type PerfQuantiles } from '../api'

/** 官方口径阈值（毫秒 / CLS 无量纲）：良好 ≤good，需改进 ≤poor，否则差 */
const VITALS = [
  { key: 'lcpP75', label: 'LCP P75', good: 2500, poor: 4000, fmt: msToSeconds },
  { key: 'clsP75', label: 'CLS P75', good: 0.1, poor: 0.25, fmt: (v: number) => v.toFixed(2) },
  {
    key: 'inpP75',
    label: 'INP P75',
    good: 200,
    poor: 500,
    fmt: (v: number) => `${Math.round(v)}ms`,
  },
  { key: 'fcpP75', label: 'FCP P75', good: 1800, poor: 3000, fmt: msToSeconds },
] as const

function msToSeconds(v: number): string {
  return `${(v / 1000).toFixed(1)}s`
}

function grade(v: number | null, good: number, poor: number): { text: string; cls: string } {
  if (v === null) return { text: '无样本', cls: 'badge gray' }
  if (v <= good) return { text: '良好', cls: 'badge green' }
  if (v <= poor) return { text: '需改进', cls: 'badge orange' }
  return { text: '差', cls: 'badge red' }
}

export function PerformanceView({ refreshKey }: { refreshKey: number }) {
  const [rows, setRows] = useState<PagePerf[] | null>(null)
  const [allSite, setAllSite] = useState<Record<string, PerfQuantiles | null>>({})
  const [error, setError] = useState<string | null>(null)
  /** null = 全部页面；否则为 by-page 行的 page */
  const [scope, setScope] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .performanceByPage(24 * 60)
      .then((r) => {
        if (!cancelled) {
          setRows(r)
          setError(null)
          // 数据刷新后选中页可能已不在列表（如重启后无样本）——回落全部页面
          setScope((s) => (s && r.some((row) => row.page === s) ? s : null))
        }
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message)
      })
    return () => {
      cancelled = true
    }
  }, [refreshKey])

  // 全部页面口径：四指标全站分位（by-page 只有分页面分位，聚合 P75 必须重查全站）
  useEffect(() => {
    if (scope !== null) return
    let cancelled = false
    const metrics = [
      'largest-contentful-paint',
      'cumulative-layout-shift',
      'interaction-to-next-paint',
      'first-contentful-paint',
    ]
    Promise.all(metrics.map((m) => api.performance(m, 24 * 60).catch(() => null))).then((list) => {
      if (!cancelled) setAllSite(Object.fromEntries(metrics.map((m, i) => [m, list[i]])))
    })
    return () => {
      cancelled = true
    }
  }, [scope, refreshKey])

  const scopedRow = useMemo(
    () => (scope && rows ? (rows.find((r) => r.page === scope) ?? null) : null),
    [scope, rows]
  )

  const cardValues = useMemo<Record<string, number | null>>(() => {
    if (scopedRow) {
      return {
        lcpP75: scopedRow.lcpP75,
        clsP75: scopedRow.clsP75,
        inpP75: scopedRow.inpP75,
        fcpP75: scopedRow.fcpP75,
      }
    }
    return {
      lcpP75: allSite['largest-contentful-paint']?.p75 ?? null,
      clsP75: allSite['cumulative-layout-shift']?.p75 ?? null,
      inpP75: allSite['interaction-to-next-paint']?.p75 ?? null,
      fcpP75: allSite['first-contentful-paint']?.p75 ?? null,
    }
  }, [scopedRow, allSite])

  if (error) return <p className="error-text">加载失败：{error}</p>
  if (!rows) return <p className="muted">加载中…</p>

  const scopeCaption = scopedRow
    ? `当前范围：${scopedRow.page} · 样本 ${scopedRow.samples.toLocaleString()}`
    : `当前范围：全部页面 · ${rows.length} 个页面`

  return (
    <section>
      <div className="page-header">
        <div>
          <h1>性能</h1>
          <div className="desc">
            Web Vitals 按官方口径采集 · 按页面维度下钻 · P75 分位（近 24 小时）
          </div>
        </div>
      </div>

      {/* 页面维度选择（性能天然是页面级指标） */}
      <div className="perf-tabs-row">
        <span className="tabs">
          <span
            className={`tab-chip${scope === null ? ' active' : ''}`}
            onClick={() => setScope(null)}
          >
            全部页面
          </span>
          {rows.map((r) => (
            <span
              key={r.page}
              className={`tab-chip${scope === r.page ? ' active' : ''}`}
              onClick={() => setScope(r.page)}
            >
              {r.page || '(空页面)'}
            </span>
          ))}
        </span>
        <span className="dim" style={{ fontSize: 12 }}>
          {scopeCaption}
        </span>
      </div>

      <div className="stat-grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
        {VITALS.map((v) => {
          const value = cardValues[v.key] ?? null
          const g = grade(value, v.good, v.poor)
          return (
            <div key={v.key} className="stat-card">
              <div className="stat-label">{v.label}</div>
              <div className="stat-value">{value === null ? '—' : v.fmt(value)}</div>
              <div style={{ marginTop: 6 }}>
                <span className={g.cls}>{g.text}</span>
              </div>
            </div>
          )
        })}
      </div>

      <div className="card">
        <div style={{ display: 'flex', alignItems: 'baseline' }}>
          <h3 style={{ fontSize: 14, fontWeight: 600, margin: '0 0 2px' }}>页面性能排行</h3>
          <span className="dim" style={{ fontSize: 12, marginLeft: 12 }}>
            全站各路由 Vitals 对比 · 按样本数排序 · 点击行切换上方页面范围
          </span>
        </div>
        {rows.length === 0 ? (
          <p className="muted" style={{ padding: '18px 0', fontSize: 13 }}>
            近 24 小时暂无性能样本——宿主应用接入 WebVitals 采集后此处出数。
          </p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>页面</th>
                <th>样本数</th>
                {VITALS.map((v) => (
                  <th key={v.key}>{v.label}</th>
                ))}
                <th>评价</th>
              </tr>
            </thead>
            <tbody>
              {[...rows]
                .sort((a, b) => b.samples - a.samples)
                .map((r) => {
                  const active = scope === r.page
                  // 行级评价以 LCP（核心之核心）为准
                  const g = grade(r.lcpP75, 2500, 4000)
                  return (
                    <tr
                      key={r.page}
                      className="row-click"
                      onClick={() => setScope(active ? null : r.page)}
                    >
                      <td>
                        <b>{r.page || '(空页面)'}</b>{' '}
                        {active && <span className="badge gray">当前</span>}
                      </td>
                      <td>{r.samples.toLocaleString()}</td>
                      {VITALS.map((v) => {
                        const value = r[v.key]
                        const rowGrade = grade(value, v.good, v.poor)
                        return (
                          <td
                            key={v.key}
                            className={rowGrade.cls === 'badge red' ? 'stat-bad-text' : undefined}
                          >
                            {value === null ? '—' : v.fmt(value)}
                          </td>
                        )
                      })}
                      <td>
                        <span className={g.cls}>{g.text}</span>
                      </td>
                    </tr>
                  )
                })}
            </tbody>
          </table>
        )}
      </div>

      <p className="dim" style={{ fontSize: 12, marginTop: 12 }}>
        导航耗时分解 / TTFB / LongTask 三档 / LCP 趋势依赖指标结构化拆行与趋势端点（M8
        前小切片），随其后接入。
      </p>
    </section>
  )
}
