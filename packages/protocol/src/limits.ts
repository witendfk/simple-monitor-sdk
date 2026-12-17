/**
 * 字段截断上限（docs/SPEC.md LIMITS）。
 *
 * 约定：
 *  - 数组类上限（maxBreadcrumbs / maxStackFrames / maxEventsPerEnvelope / maxMetricsPerEvent）
 *    属于**结构约束**，写进 zod schema——超限即协议违规，接收端拒绝；
 *  - 字符串类上限（message / httpBody / breadcrumbData）属于**语义约束**，只作为常量导出，
 *    不写进 schema——超限载荷由 SDK 发送端截断、服务端 ingest 兜底截断，而不是被拒绝丢数据
 *    （旧版本 SDK / 边缘场景的超限数据比"收不到"更有价值）。
 *  - 长度单位为 UTF-16 字符数（JSON 序列化后的近似体积上限，x2 即可估算 UTF-8 字节）。
 */
export const LIMITS = {
  /** 错误 message / 日志正文单条上限 */
  message: 1024,
  /** HTTP 请求体 / 响应体单条上限 */
  httpBody: 2048,
  /** 单条面包屑 data 序列化后上限 */
  breadcrumbData: 512,
  /** 堆栈帧数上限（超出截尾，保留靠前的调用帧） */
  maxStackFrames: 50,
  /** 信封内面包屑条数上限（对齐 SDK maxBreadcrumbs 环形栈容量） */
  maxBreadcrumbs: 50,
  /** 单个 perf 事件携带的指标数上限（批量 flush 的合理上界） */
  maxMetricsPerEvent: 200,
  /** 单信封事件数上限 */
  maxEventsPerEnvelope: 100,
  /* ---- 行为域 v1.1（ADR-8）---- */
  /** behavior 埋点名 / 选择器长度上限 */
  behaviorName: 128,
  /** track props 序列化后上限（超出键数再截） */
  trackPropsBytes: 2048,
  /** track props 键数上限 */
  trackPropsKeys: 32,
  /** 单会话 behavior 事件上限（超出丢最旧，防风暴） */
  maxBehaviorPerSession: 500,
  /** 成功 api 事件默认采样（体量大头；0=关闭） */
  apiSampleRate: 0.1,
  /* ---- 信封上下文（H-02 丢弃账本）---- */
  /** context.dropped 条目数上限（事件类别 × 丢弃原因；SDK 侧账本到上限后并入 other 桶） */
  maxDropEntries: 64,
  /** 错误链（error.causes）层数上限（SDK 侧到上限截断，保留靠外的层） */
  maxErrorCauses: 5,
  /* ---- 手动上下文（D-09 / E-03）：语义约束，两端各自截断 ---- */
  /** extra 类数据的键数上限（超出截断，保留先写入的键） */
  extraKeys: 32,
  /** extra 类数据序列化后的字符数上限（超出整个丢弃） */
  extraBytes: 2048,
  /** setContext 命名上下文的个数上限（超出拒绝新项） */
  maxContextEntries: 8,
  /** 单条手动上报的事件级标签数上限 */
  maxEventTags: 20,
  /** 自定义分组键的长度上限（字符） */
  fingerprint: 128,
  /** 长帧脚本样本上限（core 拆行时截断，D-03） */
  longFrameScripts: 10,
} as const
