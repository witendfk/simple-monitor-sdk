<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

interface WebhookHit {
  at: number
  payload: string
}
const hits = ref<WebhookHit[]>([])
let timer: ReturnType<typeof setInterval> | undefined

async function poll(): Promise<void> {
  hits.value = await fetch('/webhook-receiver/messages').then((r) => r.json())
}

onMounted(() => {
  void poll()
  timer = setInterval(() => void poll(), 2000)
})
onUnmounted(() => clearInterval(timer))
</script>

<template>
  <div class="page-head">
    <div>
      <h1>告警接收</h1>
      <div class="desc">
        NightOwl 告警规则的 webhook 指向本页（/webhook-receiver）——宕机风暴触发 error_spike 后，告警卡片在这里实时出现
      </div>
    </div>
  </div>

  <p v-if="hits.length === 0" class="muted" style="padding: 24px 0">
    还没有收到告警——到导演台执行「支付网关宕机」场景，并确认告警规则页已建 error_spike 规则（webhook 填 http://localhost:5180/webhook-receiver）。
  </p>
  <div v-for="(h, i) in [...hits].reverse()" :key="h.at + '-' + i" class="card alert-card">
    <div class="alert-head">
      <b>🔔 告警触发</b>
      <span class="dim">{{ new Date(h.at).toLocaleTimeString() }}</span>
    </div>
    <pre class="alert-payload mono">{{ h.payload }}</pre>
  </div>
</template>
