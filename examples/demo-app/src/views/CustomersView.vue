<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { fetchCustomers, type Customer } from '../store'

const customers = ref<Customer[]>([])
const keyword = ref('')

onMounted(async () => {
  customers.value = await fetchCustomers()
})

const filtered = () =>
  customers.value.filter((c) => !keyword.value || c.name.includes(keyword.value))

// 演示 MonitorVue：组件方法内抛错 → app.config.errorHandler 自动上报 VUE_ERROR（带组件名）
function boom(): never {
  throw new Error(`Vue 组件渲染错误：客户配置缺失（${customers.value.length} 条加载正常）`)
}
</script>

<template>
  <div class="page-head">
    <div>
      <h1>客户</h1>
      <div class="desc">客户列表 · 本页演示 MonitorVue 框架错误自动采集（VUE_ERROR + 组件名归因）</div>
    </div>
    <div class="right">
      <button class="btn-ghost" type="button" @click="boom">触发 Vue 组件错误</button>
    </div>
  </div>

  <div class="toolbar">
    <input v-model="keyword" class="search" placeholder="搜索客户名…" />
  </div>
  <div class="panel-table">
    <table>
      <thead>
        <tr><th>客户</th><th>套餐</th><th class="num">MRR</th><th>状态</th></tr>
      </thead>
      <tbody>
        <tr v-for="c in filtered()" :key="c.id">
          <td><b>{{ c.name }}</b></td>
          <td>{{ c.plan }}</td>
          <td class="num">¥{{ c.mrr.toLocaleString() }}</td>
          <td>{{ c.status }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
