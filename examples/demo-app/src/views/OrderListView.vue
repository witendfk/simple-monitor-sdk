<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { store, money, badge, refreshOrders, payOrder, cancelOrder, createOrder } from '../store'

onMounted(() => void refreshOrders())

const filtered = computed(() =>
  store.orders.filter(
    (o) => !store.keyword || o.no.includes(store.keyword) || o.item.includes(store.keyword)
  )
)
const revenue = computed(() =>
  store.orders.filter((o) => o.status === 'paid').reduce((sum, o) => sum + (o.amount as number), 0)
)
const pending = computed(() => store.orders.filter((o) => o.status === 'pending').length)
const failRate = computed(() =>
  store.payTries > 0 ? ((store.payFails / store.payTries) * 100).toFixed(1) : '0.0'
)

// 运行时绑定：横幅由 vite 中间件动态伺服（404 故障场景的载体），不能让 Vue 编译成静态 asset import
const bannerSrc = '/img/product-banner.svg'
const modalOpen = ref(false)
const formItem = ref('')
const formAmount = ref('')

async function submit(): Promise<void> {
  await createOrder(formItem.value, Number(formAmount.value))
  modalOpen.value = false
  formItem.value = ''
  formAmount.value = ''
}
</script>

<template>
  <img class="banner" :src="bannerSrc" alt="Acme Order Console" data-expose="order_banner" />
  <div class="page-head">
    <div>
      <h1>订单管理</h1>
      <div class="desc">订单、支付与客户 · 数据实时更新 · Vue 3 SPA</div>
    </div>
    <div class="right">
      <span class="dim" style="font-size: 12px">故障与场景 → 右下角 🎬 导演台</span>
    </div>
  </div>

  <div class="cards">
    <div class="card metric">
      <div class="label">今日订单</div>
      <div class="value">{{ store.orders.length }}</div>
      <div class="desc">含全部状态</div>
    </div>
    <div class="card metric">
      <div class="label">营收（已支付）</div>
      <div class="value">{{ money(revenue) }}</div>
      <div class="desc">本页列表求和</div>
    </div>
    <div class="card metric">
      <div class="label">待支付</div>
      <div class="value">{{ pending }}</div>
      <div class="desc">等待用户操作</div>
    </div>
    <div class="card metric">
      <div class="label">支付失败率</div>
      <div class="value" :class="{ bad: store.payFails > 0 }">{{ failRate }}%</div>
      <div class="desc" :class="{ bad: store.payFails > 0 }">
        {{ store.payFails > 0 ? `↑ ${store.payFails}/${store.payTries} 次（注入中）` : '本会话尝试' }}
      </div>
    </div>
  </div>

  <div class="panel-table">
    <div class="toolbar">
      <input v-model="store.keyword" class="search" placeholder="搜索订单号 / 商品…" />
      <button class="btn-primary" type="button" data-track="order_create_click" @click="modalOpen = true">
        ＋ 新建订单
      </button>
    </div>
    <table>
      <thead>
        <tr><th>订单号</th><th>商品</th><th class="num">金额</th><th>状态</th><th>操作</th></tr>
      </thead>
      <tbody>
        <tr v-for="o in filtered" :key="o.id">
          <td class="mono">{{ o.no }}</td>
          <td>{{ o.item }}</td>
          <td class="num"><b>{{ money(o.amount) }}</b></td>
          <td>{{ badge(o.status) }}</td>
          <td>
            <a v-if="o.status === 'pending'" class="link" data-track="order_pay_click" @click="payOrder(o.id)">支付</a>
            <a v-if="o.status === 'pending'" class="link muted" @click="cancelOrder(o.id)">取消</a>
            <router-link class="link" :to="`/orders/${o.id}`">详情</router-link>
          </td>
        </tr>
      </tbody>
    </table>
  </div>

  <div v-show="modalOpen" class="modal-mask" @click.self="modalOpen = false">
    <div class="modal">
      <h3>新建订单</h3>
      <form data-track="order_submit" @submit.prevent="submit">
        <label for="f-item">商品名称</label>
        <input id="f-item" v-model="formItem" placeholder="如：企业版许可证 ×1" required />
        <label for="f-amount">金额（元）</label>
        <input id="f-amount" v-model="formAmount" type="number" min="1" step="0.01" placeholder="如：3980" required />
        <div class="row-end">
          <button class="btn-ghost" type="button" @click="modalOpen = false">取消</button>
          <button class="btn-primary" type="submit">创建订单</button>
        </div>
      </form>
    </div>
  </div>
</template>
