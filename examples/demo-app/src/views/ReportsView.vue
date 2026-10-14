<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { fetchReport, type ReportSummary } from '../store'

const summary = ref<ReportSummary | null>(null)
const loading = ref(false)
const elapsed = ref(0)

async function load(delayMs = 120): Promise<void> {
  loading.value = true
  const t0 = performance.now()
  try {
    summary.value = await fetchReport(delayMs)
  } finally {
    elapsed.value = Math.round(performance.now() - t0)
    loading.value = false
  }
}
onMounted(() => void load())
</script>

<template>
  <div class="page-head">
    <div>
      <h1>报表</h1>
      <div class="desc">经营摘要 · 慢接口/卡顿场景走本页接口（看板 API 域与性能域出数据）</div>
    </div>
    <div class="right">
      <button class="btn-ghost" type="button" :disabled="loading" @click="load(3000)">
        拉取慢报表（3s）
      </button>
    </div>
  </div>

  <p v-if="loading" class="muted">加载中…（真实耗时 {{ elapsed }}ms）</p>
  <div v-if="summary" class="cards">
    <div class="card metric">
      <div class="label">GMV</div>
      <div class="value">¥{{ summary.gmv.toLocaleString() }}</div>
      <div class="desc">本月累计</div>
    </div>
    <div class="card metric">
      <div class="label">订单量</div>
      <div class="value">{{ summary.orders }}</div>
      <div class="desc">含退款</div>
    </div>
    <div class="card metric">
      <div class="label">退款率</div>
      <div class="value">{{ (summary.refundRate * 100).toFixed(1) }}%</div>
      <div class="desc">近 30 天</div>
    </div>
    <div class="card metric">
      <div class="label">热卖 TOP</div>
      <div class="value">{{ summary.topItems[0]?.item ?? '—' }}</div>
      <div class="desc">×{{ summary.topItems[0]?.count ?? 0 }}</div>
    </div>
  </div>
</template>
