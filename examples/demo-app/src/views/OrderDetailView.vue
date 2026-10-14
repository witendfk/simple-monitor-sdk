<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { store, money, badge, refreshOrders } from '../store'

const route = useRoute()
const order = computed(() => store.orders.find((o) => o.id === route.params.id))

onMounted(() => {
  if (store.orders.length === 0) void refreshOrders()
})
</script>

<template>
  <router-link class="back" to="/">‹ 返回订单列表</router-link>
  <div class="page-head">
    <div><h1 class="mono">{{ order?.no ?? '—' }}</h1></div>
  </div>
  <div v-if="order" class="card detail-body">
    <p><b>商品：</b>{{ order.item }}</p>
    <p><b>金额：</b>{{ money(order.amount) }}</p>
    <p><b>状态：</b>{{ badge(order.status) }}</p>
    <p><b>创建时间：</b>{{ new Date(order.createdAt).toLocaleString() }}</p>
  </div>
  <p v-else class="muted">加载中或订单不存在…</p>
</template>
