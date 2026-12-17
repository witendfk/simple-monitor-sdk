/**
 * 元素选择器（Vitals 归因用）：id 优先；否则是标签 + class（最多 MAX_CLASSES 个），
 * 两者都没有时带 :nth-child 的兄弟序号。向上最多取 MAX_DEPTH 层，得到一段路径后缀
 * （到 body 为止——html / body 对定位没有信息量）。
 *
 * 只取标签、id、class 与兄弟序号——不取文本内容，也不取属性值：href / data-* 里常带业务数据，
 * 归因字段默认就得是隐私安全的。总长不超过 SELECTOR_MAX_LENGTH。
 *
 * 这份实现与 `packages/browser/src/selector.ts`（全埋点点击用）是同一条规则的两份拷贝：
 * 引擎的产物零运行时依赖、可以单独加载，所以不能抽到公共包里去 import。
 * 两份的代码必须保持一致——test/browser/selector.test.ts 比对源码并跑同一张期望表。
 */
const MAX_DEPTH = 5
const MAX_CLASSES = 3
export const SELECTOR_MAX_LENGTH = 128

/** CSS 标识符转义；没有 CSS.escape 的环境（旧内核 / jsdom）退化为去掉特殊字符 */
const escapeIdent = (value: string): string =>
  typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/[^\w-]/g, '')

const selectorOf = (element: unknown): string | undefined => {
  const parts: string[] = []
  // 元素是宿主的 DOM：读属性 / 父节点抛错（被改过的访问器、已 detach 的奇怪节点）就到此为止，
  // 保留已经取到的路径后缀——选择器是附加信息，不允许影响调用它的采集
  try {
    let node: Element | null = element as Element
    for (let depth = 0; node && node.nodeType === 1 && depth < MAX_DEPTH; depth++) {
      const tag = node.tagName.toLowerCase()
      if (tag === 'body' || tag === 'html') break
      if (node.id) {
        parts.unshift(`#${escapeIdent(node.id)}`)
        break
      }
      let part = tag
      const classes = node.classList ? Array.from(node.classList).slice(0, MAX_CLASSES) : []
      if (classes.length > 0) {
        part += `.${classes.map(escapeIdent).join('.')}`
      } else if (node.parentElement) {
        part += `:nth-child(${Array.prototype.indexOf.call(node.parentElement.children, node) + 1})`
      }
      parts.unshift(part)
      node = node.parentElement
    }
  } catch {
    /* 取到哪算哪 */
  }
  return parts.length > 0 ? parts.join(' > ').slice(0, SELECTOR_MAX_LENGTH) : undefined
}

export default selectorOf
