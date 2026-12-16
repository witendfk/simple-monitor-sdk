/* eslint-disable @typescript-eslint/no-explicit-any -- IndexedDB 替身，只实现 EnvelopeCache 用到的子集 */
import { vi } from 'vitest'

/**
 * 内存版 IndexedDB：只实现 EnvelopeCache 用到的子集
 * （open / createObjectStore / transaction / count / add / getAll / delete / openCursor + cursor.delete）。
 * 请求结果与事务完成一律经微任务异步交付，对齐真实 IDB「结果走事件回调」的形态；
 * 回调里再发的请求算在同一笔事务里，全部完成后才触发 oncomplete。
 *
 * vitest 的假定时器不接管 queueMicrotask：假时钟下这些回调照常推进。
 */
export function installFakeIdb(): { dump: (store: string) => unknown[] } {
  const stores = new Map<string, Array<Record<string, any>>>()
  let seq = 0

  const transaction = (): any => {
    const tx: any = { oncomplete: null, onerror: null, pending: 0 }
    const request = (run: () => unknown): any => {
      tx.pending += 1
      const req: any = { result: undefined, onsuccess: null, onerror: null }
      queueMicrotask(() => {
        req.result = run()
        req.onsuccess?.()
        tx.pending -= 1
        if (tx.pending === 0) queueMicrotask(() => tx.oncomplete?.())
      })
      return req
    }
    tx.objectStore = (name: string) => {
      const rows = stores.get(name)!
      return {
        count: () => request(() => rows.length),
        add: (value: Record<string, unknown>) =>
          request(() => {
            seq += 1
            rows.push({ ...value, id: seq })
            return seq
          }),
        getAll: () => request(() => [...rows]),
        delete: (id: number) =>
          request(() => {
            const index = rows.findIndex((row) => row.id === id)
            if (index >= 0) rows.splice(index, 1)
          }),
        openCursor: () =>
          request(() =>
            rows.length > 0
              ? { value: rows[0], delete: () => request(() => void rows.shift()) }
              : null
          ),
      }
    }
    return tx
  }

  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string) => void stores.set(name, []),
    transaction,
  }

  vi.stubGlobal('indexedDB', {
    open: () => {
      const req: any = { result: undefined, onupgradeneeded: null, onsuccess: null, onerror: null }
      queueMicrotask(() => {
        req.result = db
        req.onupgradeneeded?.()
        req.onsuccess?.()
      })
      return req
    },
  })

  return { dump: (store) => [...(stores.get(store) ?? [])] }
}
