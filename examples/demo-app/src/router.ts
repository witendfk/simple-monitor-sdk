import { createRouter, createWebHistory } from 'vue-router'
import { trackPageView } from '@simple-monitor/web'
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

// —— 埋点触发点（显式调用形态）：PV 的上报时机由接入方决定 ——
// 行为埋点默认关闭，这里在每次路由确认后手动上报一次 PV；
// 首次导航带来源归因（referrer/UTM），SPA 内部路由不重复携带
let firstNavigation = true
router.afterEach(() => {
  trackPageView(firstNavigation ? { attribution: true } : {})
  firstNavigation = false
})
