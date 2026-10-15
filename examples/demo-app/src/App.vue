<script setup lang="ts">
import { useRoute } from 'vue-router'
import { store } from './store'
import DemoPanel from './components/DemoPanel.vue'

const route = useRoute()
const nav = [
  { path: '/', label: '订单' },
  { path: '/customers', label: '客户' },
  { path: '/reports', label: '报表' },
  { path: '/alert-receiver', label: '告警接收' },
]
</script>

<template>
  <aside class="side">
    <div class="brand">
      <div class="brand-logo">A</div>
      <div>
        <div class="brand-name">Acme Orders</div>
        <div class="brand-sub">Order Console · Vue 3</div>
      </div>
    </div>
    <nav>
      <router-link
        v-for="n in nav"
        :key="n.path"
        :to="n.path"
        class="nav-item"
        :class="{ active: route.path === n.path }"
      >
        {{ n.label }}
      </router-link>
    </nav>
    <div class="side-foot">接入自 @simple-monitor/web</div>
  </aside>

  <main class="main">
    <div class="content">
      <router-view />
      <p class="note">
        <b>SDK 接入说明</b>——本应用以真实依赖形态接入 <code>@simple-monitor/web</code>：
        入口仅一处：应用入口 <code>main.ts</code> 的 init()，框架错误经 <code>app.use(MonitorVue)</code>
        自动上报。右下角「🎬 演示导演台」提供成对设计的场景（宕机风暴 / 断网重放 / 流量脉冲…），
        每个场景对应看板一张画面，SDK 决策日志（consent 拦截 / 过滤命中）在面板内可见。
      </p>
    </div>
  </main>

  <div v-show="store.toast" id="toast" class="show">{{ store.toast }}</div>
  <DemoPanel />
</template>
