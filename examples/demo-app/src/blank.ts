// 白屏采样夹具：init 照常（同业务配置）但页面无内容——load+2s 视口采样全空 → WHITE_SCREEN
import { init } from '@simple-monitor/web'

init({
  dsn: '/report/batch',
  apikey: 'demo-key',
  release: 'v0.1.0-demo',
})
