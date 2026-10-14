import { createApp } from 'vue'
import MonitorVue from '@simple-monitor/web/vue'
import './sdk' // SDK init 唯一入口（先于应用挂载，采集覆盖全生命周期）
import './app.css'
import App from './App.vue'
import { router } from './router'

createApp(App).use(router).use(MonitorVue).mount('#app')
