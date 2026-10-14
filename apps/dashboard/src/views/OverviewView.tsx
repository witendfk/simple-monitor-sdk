/**
 * 概览视图（P5c 定稿 UI 补密度）：健康度英雄卡 + 5 域卡 + 错误趋势 + 最近错误表。
 * 域卡按原型密度带副文案；API 成功率 / PV·UV 域依赖 M8 端点，本轮以
 * AJAX 异常 / 资源失败 / 影响会话等已有数据域诚实替代占位。
 */
import { useEffect, useMemo, useState } from 'react'
import { api, errorsApi, type ErrorGroup, type Overview, type TrendBucket } from '../api'
import { Chart } from '../components/Chart'

/** 错误类型 → 徽标配色（异常分析同款语义） */
function typeBadgeCls(type: string): string {
  if (type === 'HTTP_ERROR') return 'badge blue'
  if (type === 'RESOURCE_ERROR') return 'badge orange'
  if (type === 'PERF_THRESHOLD') return 'badge orange'
  if (type === 'ALERT') return 'badge gray'
  return 'badge red'
}

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime()
  if (!Number.isFinite(ms) || ms < 0) return '刚刚'
  const min = Math.floor(ms / 60_000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} 小时前`
  return `${Math.floor(h / 24)} 天前`
}

function lcpGradeText(v: number | null): { text: string; color: string } {
  if (v === null) return { text: '无样本', color: 'var(--dim)' }
  if (v <= 2500) return { text: '良好 ≤2.5s', color: 'var(--green)' }
  if (v <= 4000) return { text: '需改进 ≤4s', color: 'var(--orange)' }
  return { text: '差（>4s）', color: 'var(--red)' }
}

export function OverviewView({
  refreshKey,
  onOpen,
}: {
  refreshKey: number
  onOpen: (fingerprint: string) => void
}) {
  const [data, setData] = useState<Overview | null>(null)
  const [trend, setTrend] = useState<TrendBucket[]>([])
  const [recent, setRecent] = useState<ErrorGroup[]>([])
  const [lcp, setLcp] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .overview(60)
      .then((d) => {
        if (!cancelled) {
          setData(d)
          setError(null)
        }
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message)
      })
    errorsApi
      .trend(24)
      .then((t) => {
        if (!cancelled) setTrend(t.buckets)
      })
      .catch(() => {
        /* 趋势失败不阻塞概览 */
      })
    // 最近错误（按指纹聚合，近 24h 内最近发生优先）+ 全站 LCP P75（近 1h）
    api
      .errors(8)
      .then((groups) => {
        if (!cancelled) setRecent(groups)
      })
      .catch(() => {
        /* 最近错误失败不阻塞概览主体 */
      })
    api
      .performance('largest-contentful-paint', 60)
      .then((q) => {
        if (!cancelled) setLcp(q.p75)
      })
      .catch(() => {
        /* LCP 卡失败不阻塞概览 */
      })
    return () => {
      cancelled = true
    }
  }, [refreshKey])

  const trendOption = useMemo(() => {
    if (trend.length === 0) return null
    return {
      grid: { left: 40, right: 16, top: 16, bottom: 28 },
      xAxis: {
        type: 'category' as const,
        data: trend.map((b) => b.hour.slice(11, 16)),
        axisLabel: { color: '#71717a' },
        axisLine: { lineStyle: { color: '#27272a' } },
      },
      yAxis: {
        type: 'value' as const,
        axisLabel: { color: '#71717a' },
        splitLine: { lineStyle: { color: '#1f1f23' } },
      },
      series: [
        {
          type: 'line',
          data: trend.map((b) => b.count),
          smooth: true,
          symbol: 'circle',
          symbolSize: 5,
          itemStyle: { color: '#f87171' },
          lineStyle: { color: '#f87171', width: 2 },
          areaStyle: { color: 'rgba(248, 113, 113, 0.08)' },
        },
      ],
      tooltip: { trigger: 'axis' as const },
    }
  }, [trend])

  if (error) return <p className="error-text">加载失败：{error}（服务端起了吗？）</p>
  if (!data) return <p className="muted">加载中…</p>

  const health = data.health
  const toneText = health.tone === 'healthy' ? '健康' : health.tone === 'watch' ? '需关注' : '差'
  const toneClass =
    health.tone === 'healthy'
      ? 'badge green'
      : health.tone === 'watch'
        ? 'badge orange'
        : 'badge red'
  const toneColor =
    health.tone === 'healthy'
      ? 'var(--green)'
      : health.tone === 'watch'
        ? 'var(--orange)'
        : 'var(--red)'

  // 域卡副文案：从 topErrors（近 1h 分组）聚合各域计数
  const sumByType = (type: string): number =>
    data.topErrors.filter((t) => t.type === type).reduce((s, t) => s + t.count, 0)
  const ajaxCount = sumByType('HTTP_ERROR')
  const resourceCount = sumByType('RESOURCE_ERROR')
  const top = data.topErrors[0]
  const lcpGrade = lcpGradeText(lcp)

  return (
    <section>
      <div className="page-header">
        <div>
          <h1>概览</h1>
          <div className="desc">项目运行健康度与关键指标总览 · 10 秒自动刷新</div>
        </div>
      </div>

      {/* 健康度英雄卡 */}
      <div
        className="card"
        style={{ display: 'flex', gap: 28, alignItems: 'stretch', marginBottom: 14 }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            paddingRight: 28,
            borderRight: '1px solid var(--border-soft)',
            minWidth: 190,
          }}
        >
          <div className="dim" style={{ fontSize: 12 }}>
            项目健康度
          </div>
          <div
            style={{
              fontSize: 52,
              fontWeight: 650,
              letterSpacing: '-0.03em',
              lineHeight: 1.05,
              color: toneColor,
            }}
          >
            {health.score}
          </div>
          <div style={{ marginTop: 8 }}>
            <span className={toneClass}>● {toneText}</span>
          </div>
        </div>
        <div style={{ flex: 1 }}>
          <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>
            扣分项 TOP 3
          </div>
          {health.deductions.length === 0 ? (
            <div className="muted" style={{ marginTop: 14, fontSize: 13 }}>
              各域均无扣分
            </div>
          ) : (
            health.deductions.map((d) => (
              <div key={d.domain + d.why} className="deduct-item">
                <span
                  className={`badge ${d.domain === '错误' ? 'red' : d.domain === '性能' ? 'orange' : 'gray'}`}
                >
                  {d.domain}
                </span>
                <span className="muted">{d.why}</span>
                <span
                  style={{
                    marginLeft: 'auto',
                    color: 'var(--red)',
                    fontWeight: 600,
                    fontSize: 12.5,
                  }}
                >
                  {d.pts > 0 ? `−${d.pts}` : d.pts}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {/* 5 域卡（原型密度：主值 + 副文案；API 成功率 / PV·UV 随 M8 端点接入） */}
      <div className="stat-grid" style={{ gridTemplateColumns: 'repeat(5, 1fr)' }}>
        <div className="stat-card">
          <div className="stat-label">错误（1h）</div>
          <div
            className="stat-value"
            style={data.errorCount > 0 ? { color: 'var(--red)' } : undefined}
          >
            {data.errorCount}
          </div>
          <div className="stat-sub" style={top ? { color: 'var(--red)' } : undefined}>
            {top ? `TOP：${top.type} ×${top.count}` : '近 1 小时无错误'}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">LCP P75</div>
          <div className="stat-value">{lcp === null ? '—' : `${(lcp / 1000).toFixed(1)}s`}</div>
          <div className="stat-sub" style={{ color: lcpGrade.color }}>
            {lcpGrade.text}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">AJAX 异常</div>
          <div
            className="stat-value"
            style={ajaxCount > 0 ? { color: 'var(--orange)' } : undefined}
          >
            {ajaxCount}
          </div>
          <div className="stat-sub">
            {ajaxCount > 0 ? '近 1 小时 5xx/失败请求' : '请求全部成功'}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">资源失败</div>
          <div
            className="stat-value"
            style={resourceCount > 0 ? { color: 'var(--red)' } : undefined}
          >
            {resourceCount}
          </div>
          <div className="stat-sub">
            {resourceCount > 0 ? 'image/script/css 加载失败' : '资源加载正常'}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">影响会话</div>
          <div className="stat-value">{data.sessionCount}</div>
          <div className="stat-sub">PV·UV 域随 M8 接入</div>
        </div>
      </div>

      {trendOption && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
            <h3 style={{ fontSize: 14, fontWeight: 600, margin: '0 0 2px' }}>错误趋势</h3>
            <span className="dim" style={{ fontSize: 12 }}>
              近 24 小时 · 按小时
            </span>
          </div>
          <Chart option={trendOption} height={200} />
        </div>
      )}

      {/* 最近错误（按指纹聚合 · 点击行进入详情） */}
      <div className="card">
        <div style={{ display: 'flex', alignItems: 'baseline' }}>
          <h3 style={{ fontSize: 14, fontWeight: 600, margin: '0 0 2px' }}>最近错误</h3>
          <span className="dim" style={{ fontSize: 12, marginLeft: 12 }}>
            按指纹聚合 · 点击行进入详情
          </span>
        </div>
        {recent.length === 0 ? (
          <p className="muted" style={{ padding: '18px 0', fontSize: 13 }}>
            暂无错误——宿主应用接入 SDK 并触发异常后此处出数。
          </p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>类型</th>
                <th>内容</th>
                <th>状态</th>
                <th>次数</th>
                <th>影响会话</th>
                <th>最近发生</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((g) => (
                <tr key={g.fingerprint} className="row-click" onClick={() => onOpen(g.fingerprint)}>
                  <td>
                    <span className={typeBadgeCls(g.type)}>{g.type}</span>
                  </td>
                  <td className="msg-cell">{g.message}</td>
                  <td>
                    <span
                      className={
                        g.status === 'resolved'
                          ? 'badge green'
                          : g.status === 'ignored'
                            ? 'badge gray'
                            : 'badge gray'
                      }
                    >
                      {g.status === 'resolved'
                        ? '已解决'
                        : g.status === 'ignored'
                          ? '已忽略'
                          : 'open'}
                    </span>
                  </td>
                  <td>
                    <b>{g.count}</b>
                  </td>
                  <td>{g.affectedSessions}</td>
                  <td>{timeAgo(g.lastSeen)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  )
}
