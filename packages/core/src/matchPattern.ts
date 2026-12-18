/**
 * 单值匹配：字符串子串或正则。带 /g 标志的正则 test() 会推进 lastIndex，跨事件共享会漏匹配
 * （P2 挂账既有条目）：匹配前归零，用完恢复成调用前的值（不动调用方的状态）。
 */
export function matchesPattern(value: string, pattern: string | RegExp): boolean {
  if (typeof pattern === 'string') return value.includes(pattern)
  const prev = pattern.lastIndex
  pattern.lastIndex = 0
  try {
    return pattern.test(value)
  } finally {
    pattern.lastIndex = prev
  }
}
