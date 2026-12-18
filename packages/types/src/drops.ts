/**
 * 丢弃原因的已知取值（docs/SPEC.md §3.1 `context.dropped`）。
 *
 * wire 上是开放 string，新增取值不需要升协议版本；这里是 SDK 记账时写的字面量集合。
 * 离线存储的替换实现（RuntimeEnvelopeStore.onDrop）报缓存淘汰 / 过期时要用它，
 * 而类型包不能反过来依赖 core，所以定义在这里。
 */
export type DropReason =
  | 'dedup'
  | 'sample'
  | 'filter'
  | 'consent'
  | 'budget'
  | 'queue_overflow'
  | 'cache_overflow'
  | 'offline_expired'
  | 'rejected'
  | 'serialize'
