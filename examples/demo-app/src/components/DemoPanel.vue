<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { getDefaultMonitorClient, setDebugSink } from '@simple-monitor/web'
import { SCENARIOS, type ScenarioCtx } from '../demo/scenarios'

const open = ref(false)
const logs = ref<Array<{ t: string; line: string }>>([])
const runningId = ref('')

function appendLog(line: string): void {
  const t = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  logs.value.push({ t, line })
  if (logs.value.length > 300) logs.value.shift()
}

function clearLog(): void {
  logs.value = []
}

async function run(id: string): Promise<void> {
  const scenario = SCENARIOS.find((s) => s.id === id)
  if (!scenario || runningId.value) return
  runningId.value = id
  appendLog(`▶ 场景开始：${scenario.title}`)
  const ctx: ScenarioCtx = {
    log: appendLog,
    getClient: getDefaultMonitorClient,
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  }
  try {
    appendLog(`✔ ${await scenario.run(ctx)}`)
  } catch (err) {
    appendLog(`✖ 场景失败：${String(err)}`)
  } finally {
    runningId.value = ''
  }
}

onMounted(() => {
  // SDK 决策日志 → 面板（logger debug sink；sdk.ts 以 debug:true 初始化）
  setDebugSink((line) => appendLog(line))
  appendLog('导演台就绪（SDK debug 日志已接入）')
})
</script>

<template>
  <button id="demo-fab" title="演示导演台" @click="open = !open">🎬</button>
  <aside v-show="open" id="demo-panel">
    <header class="demo-panel-head">
      <b>演示导演台</b>
      <span class="dim">场景 → 看板画面 · 决策日志可证明</span>
      <button class="demo-x" @click="open = false">✕</button>
    </header>
    <div class="demo-scenarios">
      <div v-for="s in SCENARIOS" :key="s.id" class="demo-scene">
        <div class="demo-scene-head">
          <span class="demo-act" :class="`act-${s.act}`">{{ s.act }}</span>
          <b>{{ s.title }}</b>
          <button class="demo-run" :disabled="runningId === s.id" @click="run(s.id)">
            {{ runningId === s.id ? '执行中…' : '执行' }}
          </button>
        </div>
        <div class="demo-scene-desc">{{ s.desc }}</div>
      </div>
    </div>
    <div class="demo-log-head">
      <b>SDK 决策日志</b>
      <button class="demo-x" @click="clearLog">清空</button>
    </div>
    <div class="demo-log">
      <div v-for="(l, i) in logs" :key="i" class="demo-log-line">[{{ l.t }}] {{ l.line }}</div>
    </div>
  </aside>
</template>
