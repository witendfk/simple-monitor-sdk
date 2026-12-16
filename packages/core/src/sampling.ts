import { hashCode } from './errorId'

/**
 * 会话级采样（H-04）。
 *
 * 把 sessionId 映射到 [0, 1) 上的一个桶位，与采样率比较：桶位 < rate 的会话整段采，否则整段不采。
 * 决定是 sessionId 的纯函数——不掷骰子、不存状态，所以同一个会话的结论不会因为页面刷新、
 * SDK 重新 init、事件先后而变（会话是 sessionStorage 级的，跨刷新仍然延续）。
 *
 * 域（domain）参与分桶：track 与 api 各有自己的桶位，两个采样率互不牵连。
 */

/**
 * 雪崩混合（murmur3 的 fmix32）。
 * hashCode 是逐字符 h*31+c 的累加，高位几乎不随输入变化：直接当桶位用，带前缀的顺序 id
 * 会整段落进同一个半区（实测 /api/1、/api/2 … 在 0.5 下 100% 采中、长同前缀 id 0% 采中）。
 * 混合之后四种 id 形态在 0.5 / 0.1 下的采中比例都在 ±0.5% 内。
 */
function avalanche(hash: number): number {
  let h = hash | 0
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

/** 会话在该域的桶位，[0, 1) */
export function sessionBucket(sessionId: string, domain: string): number {
  return avalanche(hashCode(`${domain}:${sessionId}`)) / 2 ** 32
}

/** 这个会话在该域是否被采中。rate >= 1 全采、<= 0 全不采，不必再算桶位 */
export function isSessionSampled(sessionId: string, domain: string, rate: number): boolean {
  if (!(rate > 0)) return false
  if (rate >= 1) return true
  return sessionBucket(sessionId, domain) < rate
}
