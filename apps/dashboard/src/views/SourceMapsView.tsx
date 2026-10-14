/**
 * SourceMap 管理页（P5c 定稿 UI）：工件列表 + CLI 上传命令。
 * 工件经构建后 CLI 上传（release + URL 精确/后缀匹配），错误堆栈据此符号化。
 * TTL 过期态服务端尚未实现——列表内全部工件即生效中，诚实标注。
 */
import { useEffect, useState } from 'react'
import { api, type SourcemapArtifactInfo } from '../api'

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${bytes} B`
}

function formatTime(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function SourceMapsView({ refreshKey }: { refreshKey: number }) {
  const [artifacts, setArtifacts] = useState<SourcemapArtifactInfo[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .sourcemaps()
      .then((list) => {
        if (!cancelled) {
          setArtifacts(list)
          setError(null)
        }
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message)
      })
    return () => {
      cancelled = true
    }
  }, [refreshKey])

  if (error) return <p className="error-text">加载失败：{error}</p>
  if (!artifacts) return <p className="muted">加载中…</p>

  return (
    <section>
      <div className="page-header">
        <div>
          <h1>Source Map</h1>
          <div className="desc">
            构建后 CLI 上传（release + URL 精确/后缀匹配）· 错误堆栈据此符号化
          </div>
        </div>
      </div>

      <div className="card">
        <h3 style={{ fontSize: 14, fontWeight: 600, margin: '0 0 2px' }}>工件列表</h3>
        <p className="dim" style={{ fontSize: 12, margin: '0 0 12px' }}>
          当前项目 · 按上传时间排序 · 共 {artifacts.length} 个
        </p>
        {artifacts.length === 0 ? (
          <p className="muted" style={{ padding: '18px 0', fontSize: 13 }}>
            暂无工件——发版后用下方 CLI 命令上传 Source Map，堆栈即可还原到源码行。
          </p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Release</th>
                <th>匹配 URL</th>
                <th>文件大小</th>
                <th>上传时间</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {artifacts.map((a) => (
                <tr key={`${a.release}|${a.url}`}>
                  <td>
                    <b>{a.release}</b>
                  </td>
                  <td className="msg-cell mono">{a.url}</td>
                  <td>{formatSize(a.sizeBytes)}</td>
                  <td>{formatTime(a.uploadedAt)}</td>
                  <td>
                    <span className="badge green">生效中</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={{ fontSize: 14, fontWeight: 600, margin: '0 0 10px' }}>
          上传方式（CI 构建后步骤）
        </h3>
        <div className="cli-snippet">
          <span className="dim"># 管理密钥走 x-api-key 头（不经看板会话）</span>
          <br />
          curl -X POST http://localhost:3000/api/sourcemaps \
          <br />
          &nbsp;&nbsp;-H 'x-api-key: '"$NIGHTOWL_PROJECT_SECRET" \
          <br />
          &nbsp;&nbsp;-H 'Content-Type: application/json' \
          <br />
          &nbsp;&nbsp;-d '&#123;"release":"v1.0.0","url":"app.js","map":"&lt;map JSON
          内容&gt;"&#125;'
        </div>
        <p className="dim" style={{ fontSize: 12, margin: '10px 0 0' }}>
          工件按 (release, url) 幂等覆盖；URL 支持精确命中与后缀匹配（覆盖 CDN 域名差异）。 TTL
          过期策略尚未实装，工件长期生效；独立 CLI 包在候选池，当前以 HTTP API 为准。
        </p>
      </div>
    </section>
  )
}
