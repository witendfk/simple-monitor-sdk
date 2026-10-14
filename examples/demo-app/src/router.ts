import { createRouter, createWebHistory } from 'vue-router'
import OrderListView from './views/OrderListView.vue'
import OrderDetailView from './views/OrderDetailView.vue'
import CustomersView from './views/CustomersView.vue'
import ReportsView from './views/ReportsView.vue'
import AlertReceiverView from './views/AlertReceiverView.vue'

// history 模式：真实页面导航（SDK history 包装产生 PV / 路由面包屑 / viewId）
export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: OrderListView },
    { path: '/orders/:id', component: OrderDetailView },
    { path: '/customers', component: CustomersView },
    { path: '/reports', component: ReportsView },
    { path: '/alert-receiver', component: AlertReceiverView },
  ],
})
