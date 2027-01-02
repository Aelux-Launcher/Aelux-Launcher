/**
 * 弹窗栈：记录当前打开着的 AlxModal（按打开顺序）。
 *
 * 用途：多个弹窗叠加时（例如加载器选择弹窗上再弹确认框），按 Esc 只关闭最上层，
 * 不会把底下的弹窗一起关掉或重复触发关闭回调。
 */
const stack: symbol[] = []

export function pushModal(token: symbol) {
  removeModal(token)
  stack.push(token)
}

export function removeModal(token: symbol) {
  const i = stack.lastIndexOf(token)
  if (i >= 0) stack.splice(i, 1)
}

export function isTopModal(token: symbol): boolean {
  return stack.length > 0 && stack[stack.length - 1] === token
}
