/**
 * 性能视图（S2 定稿 UI 完整版）：
 *  - 页面维度 tabs（点击切范围）+ Vitals P75 五卡（LCP/CLS/INP/FCP/TTFB，官方阈值评价）
 *  - 页面性能排行表（点行联动 tabs）
 *  - 导航耗时分解（NT 阶段占比条，结构化拆行 nt-* 查询）
 *  - LongTask 三档分布（结构化拆行 long-task-low/mid/high）
 *  - LCP 小时趋势（P50/P75/P95，performanceTrend 端点）
 */
import { useEffect, useMemo, useState } from 'react'
import { api, type PagePerf, type PerfQuantiles, type PerfTrendPoint } from '../api'
import { Chart } from '../components/Chart'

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
  { key: 'ttfbP75', label: 'TTFB P75', good: 800, poor: 1800, fmt: msToSeconds },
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

/** 导航耗时分解：细粒度拆行 → 原型六段（连接/请求响应/下载/HTML 解析/脚本执行/资源加载） */
const NT_SEGMENTS: Array<{ label: string; rows: string[] }> = [
  { label: 'DNS', rows: ['nt-dns'] },
  { label: '连接（TCP+TLS）', rows: ['nt-tcp', 'nt-ssl'] },
  { label: '请求响应（TTFB）', rows: ['ttfb'] },
  { label: 'HTML 解析', rows: ['nt-dom-parse', 'nt-defer-exec', 'nt-dcl-callback'] },
  { label: '资源加载', rows: ['nt-resource-load'] },
  { label: '下载', rows: ['nt-download'] },
]
const NT_ROW_METRICS = [...new Set(NT_SEGMENTS.flatMap((s) => s.rows))]

export function PerformanceView({ refreshKey }: { refreshKey: number }) {
  const [rows, setRows] = useState<PagePerf[] | null>(null)
  const [allSite, setAllSite] = useState<Record<string, PerfQuantiles | null>>({})
  const [ntRows, setNtRows] = useState<Record<string, PerfQuantiles | null>>({})
  const [ltRows, setLtRows] = useState<Record<string, PerfQuantiles | null>>({})
  const [ltTotal, setLtTotal] = useState<number | null>(null)
  const [lcpTrend, setLcpTrend] = useState<PerfTrendPoint[]>([])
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

  // 全部页面口径：Vitals + TTFB 全站分位
  useEffect(() => {
    if (scope !== null) return
    let cancelled = false
    const metrics = [
      'largest-contentful-paint',
      'cumulative-layout-shift',
      'interaction-to-next-paint',
      'first-contentful-paint',
      'ttfb',
    ]
    Promise.all(metrics.map((m) => api.performance(m, 24 * 60).catch(() => null))).then((list) => {
      if (!cancelled) setAllSite(Object.fromEntries(metrics.map((m, i) => [m, list[i]])))
    })
    return () => {
      cancelled = true
    }
  }, [scope, refreshKey])

  // 导航分解 + LongTask 三档（结构化拆行查询，全站口径）
  useEffect(() => {
    let cancelled = false
    Promise.all(NT_ROW_METRICS.map((m) => api.performance(m, 24 * 60).catch(() => null))).then(
      (list) => {
        if (!cancelled) setNtRows(Object.fromEntries(NT_ROW_METRICS.map((m, i) => [m, list[i]])))
      }
    )
    Promise.all(
      ['long-task-low', 'long-task-mid', 'long-task-high'].map((m) =>
        api.performance(m, 24 * 60).catch(() => null)
      )
    ).then((list) => {
      if (cancelled) return
      const entries: Array<[string, PerfQuantiles | null]> = [
        'long-task-low',
        'long-task-mid',
        'long-task-high',
      ].map((m, i) => [m, list[i]])
      setLtRows(Object.fromEntries(entries))
      const total =
        (entries[0][1]?.count ?? 0) + (entries[1][1]?.count ?? 0) + (entries[2][1]?.count ?? 0)
      setLtTotal(total > 0 ? total : null)
    })
    api
      .performanceTrend('largest-contentful-paint', 24)
      .then((t) => {
        if (!cancelled) setLcpTrend(t)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [refreshKey])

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
        ttfbP75: scopedRow.ttfbP75,
      }
    }
    return {
      lcpP75: allSite['largest-contentful-paint']?.p75 ?? null,
      clsP75: allSite['cumulative-layout-shift']?.p75 ?? null,
      inpP75: allSite['interaction-to-next-paint']?.p75 ?? null,
      fcpP75: allSite['first-contentful-paint']?.p75 ?? null,
      ttfbP75: allSite['ttfb']?.p75 ?? null,
    }
  }, [scopedRow, allSite])

  /** 导航分解段：各段 P75 合计（细粒度行求和），按占比渲染 */
  const ntSegments = useMemo(() => {
    const seg = NT_SEGMENTS.map((s) => ({
      label: s.label,
      ms: s.rows.reduce((sum, r) => sum + (ntRows[r]?.p75 ?? 0), 0),
    })).filter((s) => s.ms > 0)
    const total = seg.reduce((sum, s) => sum + s.ms, 0)
    return { seg, total }
  }, [ntRows])

  const lcpTrendOption = useMemo(() => {
    if (lcpTrend.length === 0) return null
    const fmt = (v: number | null): number => (v === null ? 0 : Math.round(v))
    return {
      grid: { left: 48, right: 16, top: 30, bottom: 28 },
      legend: { data: ['P50', 'P75', 'P95'], textStyle: { color: '#a1a1aa' }, top: 0 },
      xAxis: {
        type: 'category' as const,
        data: lcpTrend.map((b) => b.hour.slice(11, 16)),
        axisLabel: { color: '#71717a' },
        axisLine: { lineStyle: { color: '#27272a' } },
      },
      yAxis: {
        type: 'value' as const,
        name: 'ms',
        nameTextStyle: { color: '#71717a' },
        axisLabel: { color: '#71717a' },
        splitLine: { lineStyle: { color: '#1f1f23' } },
      },
      series: [
        {
          name: 'P50',
          type: 'line',
          data: lcpTrend.map((b) => fmt(b.p50)),
          smooth: true,
          showSymbol: false,
          lineStyle: { color: '#52525b', width: 1.5 },
          itemStyle: { color: '#52525b' },
        },
        {
          name: 'P75',
          type: 'line',
          data: lcpTrend.map((b) => fmt(b.p75)),
          smooth: true,
          symbol: 'circle',
          symbolSize: 5,
          lineStyle: { color: '#60a5fa', width: 2 },
          itemStyle: { color: '#60a5fa' },
        },
        {
          name: 'P95',
          type: 'line',
          data: lcpTrend.map((b) => fmt(b.p95)),
          smooth: true,
          showSymbol: false,
          lineStyle: { color: '#fbbf24', width: 1.5 },
          itemStyle: { color: '#fbbf24' },
        },
      ],
      tooltip: { trigger: 'axis' as const },
    }
  }, [lcpTrend])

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

      {/* 页面维度选择 */}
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

      <div className="stat-grid" style={{ gridTemplateColumns: 'repeat(5, 1fr)' }}>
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

      {/* 页面性能排行 */}
      <div className="card" style={{ marginBottom: 14 }}>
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
                        const value = r[v.key] as number | null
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

      {/* LCP 趋势 */}
      <div className="card" style={{ marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
          <h3 style={{ fontSize: 14, fontWeight: 600, margin: '0 0 2px' }}>LCP 趋势</h3>
          <span className="dim" style={{ fontSize: 12 }}>
            近 24 小时 · 按小时分位
          </span>
        </div>
        {lcpTrendOption ? (
          <Chart option={lcpTrendOption} height={220} />
        ) : (
          <p className="muted" style={{ padding: '14px 0', fontSize: 13 }}>
            暂无趋势样本——LCP 采集产生数据后按小时出分位曲线。
          </p>
        )}
      </div>

      <div className="row-2col">
        {/* 导航耗时分解 */}
        <div className="card">
          <h3 style={{ fontSize: 14, fontWeight: 600, margin: '0 0 2px' }}>导航耗时分解</h3>
          <p className="dim" style={{ fontSize: 12, margin: '0 0 12px' }}>
            Navigation Timing 各阶段 P75 · 阶段条按占比
          </p>
          {ntSegments.total > 0 ? (
            <>
              <div className="nt-bar">
                {ntSegments.seg.map((s, i) => (
                  <div
                    key={s.label}
                    className={`nt-seg nt-seg-${i}`}
                    style={{ flex: s.ms }}
                    title={`${s.label}：${Math.round(s.ms)}ms`}
                  >
                    {s.ms / ntSegments.total > 0.12
                      ? `${Math.round((s.ms / ntSegments.total) * 100)}%`
                      : ''}
                  </div>
                ))}
              </div>
              <div className="nt-legend">
                {ntSegments.seg.map((s, i) => (
                  <span key={s.label} className="nt-legend-item">
                    <span className={`nt-swatch nt-seg-${i}`} />
                    {s.label} {Math.round(s.ms)}ms
                  </span>
                ))}
              </div>
            </>
          ) : (
            <p className="muted" style={{ padding: '12px 0', fontSize: 13 }}>
              暂无导航时序样本——页面加载后此处出各阶段分解。
            </p>
          )}
        </div>

        {/* LongTask 三档分布 */}
        <div className="card">
          <h3 style={{ fontSize: 14, fontWeight: 600, margin: '0 0 2px' }}>LongTask 分布</h3>
          <p className="dim" style={{ fontSize: 12, margin: '0 0 12px' }}>
            近 24h 长任务三档分布（50-100 / 100-200 / ≥200ms）
          </p>
          {ltTotal ? (
            <>
              <div className="nt-bar">
                {(['long-task-low', 'long-task-mid', 'long-task-high'] as const).map((k, i) => {
                  const count = ltRows[k]?.count ?? 0
                  const pct = Math.round((count / ltTotal) * 100)
                  return (
                    <div
                      key={k}
                      className={`nt-seg lt-seg-${i}`}
                      style={{ flex: Math.max(count, 0.001) }}
                      title={`${['50-100ms', '100-200ms', '≥200ms'][i]}：${count} 个（${pct}%）`}
                    >
                      {pct}%
                    </div>
                  )
                })}
              </div>
              <div className="nt-legend">
                <span className="nt-legend-item">
                  <span className="nt-swatch lt-seg-0" />
                  50-100ms ×{ltRows['long-task-low']?.count ?? 0}
                </span>
                <span className="nt-legend-item">
                  <span className="nt-swatch lt-seg-1" />
                  100-200ms ×{ltRows['long-task-mid']?.count ?? 0}
                </span>
                <span className="nt-legend-item">
                  <span className="nt-swatch lt-seg-2" />
                  ≥200ms ×{ltRows['long-task-high']?.count ?? 0}
                </span>
                <span className="nt-legend-item dim">总任务 {ltTotal}</span>
              </div>
            </>
          ) : (
            <p className="muted" style={{ padding: '12px 0', fontSize: 13 }}>
              暂无长任务——主线程阻塞 ≥50ms 后此处出三档分布。
            </p>
          )}
        </div>
      </div>
    </section>
  )
}
