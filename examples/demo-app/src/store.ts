/**
 * 业务 store（组合式 reactive）：订单/客户/报表数据 + 操作。
 * 保持业务形态——SDK 不出现在业务代码里（采集全自动），脏数据 bug 真实存在。
 */
import { reactive } from 'vue'

export interface Order {
  id: string
  no: string
  item: string
  amount: number | string // 故障注入时可能为字符串（脏数据）
  status: 'pending' | 'paid' | 'cancelled'
  createdAt: string
}

export interface Customer {
  id: string
  name: string
  plan: string
  mrr: number
  status: string
}

export interface ReportSummary {
  generatedAt: string
  gmv: number
  orders: number
  refundRate: number
  topItems: Array<{ item: string; count: number }>
}

export const store = reactive({
  orders: [] as Order[],
  keyword: '',
  payTries: 0,
  payFails: 0,
  toast: '',
})

/** 金额格式化依赖数值方法——脏数据字符串在此抛 TypeError（真实 bug 形态，交给 SDK 采集） */
export function money(n: number | string): string {
  return `¥${(n as number).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`
}

export function badge(status: Order['status']): string {
  const map = {
    paid: ['已支付', 'b-paid'],
    pending: ['待支付', 'b-pending'],
    cancelled: ['已取消', 'b-cancel'],
  } as const
  return map[status][0]
}

let toastTimer: ReturnType<typeof setTimeout> | undefined
export function showToast(message: string): void {
  store.toast = message
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (store.toast = ''), 3200)
}

export async function refreshOrders(): Promise<void> {
  const res = await fetch('/api/orders')
  store.orders = (await res.json()) as Order[]
}

export async function payOrder(id: string): Promise<void> {
  store.payTries += 1
  try {
    const res = await fetch(`/api/orders/${id}/pay`, { method: 'POST' })
    if (!res.ok) {
      store.payFails += 1
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      showToast(`支付失败：${body.error ?? res.status}`)
    }
  } catch {
    store.payFails += 1
    showToast('支付失败：网络异常')
  }
  await refreshOrders()
}

export async function cancelOrder(id: string): Promise<void> {
  await fetch(`/api/orders/${id}/cancel`, { method: 'POST' })
  await refreshOrders()
}

export async function createOrder(item: string, amount: number): Promise<void> {
  const res = await fetch('/api/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ item, amount }),
  })
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    showToast(body.error ?? `创建失败 ${res.status}`)
    return
  }
  showToast('订单已创建')
  await refreshOrders()
}

export async function fetchCustomers(): Promise<Customer[]> {
  return (await fetch('/api/customers').then((r) => r.json())) as Customer[]
}

export async function fetchReport(delayMs = 120): Promise<ReportSummary> {
  return (await fetch(`/api/reports/summary?delay=${delayMs}`).then((r) =>
    r.json()
  )) as ReportSummary
}
