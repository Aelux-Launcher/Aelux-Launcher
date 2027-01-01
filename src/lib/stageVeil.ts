import { ref } from 'vue'

/**
 * 换页幕。
 *
 * 进入详情页（社区资源列表 → 资源详情）或从详情返回列表时，两页内容量差很大，
 * 以前是「旧页淡出 120ms、新页再淡入」：淡出那段里旧列表还挂着、被点的那一行
 * 已进入高亮态，看起来像「点了没切成功」，返回时同样。
 *
 * 现在统一改成「幕先盖住 → 换内容 → 幕退」，顺序由路由钩子保证：
 * `beforeEach` 先把幕推上去并等它完全盖上，导航完成后再由 `afterEach` 退幕。
 */
export const stageVeilOn = ref(false)

/** 幕盖上所需时间（与 theme.css 里 .alx-stage-veil 的 transition 时长一致）。 */
export const STAGE_VEIL_IN_MS = 90
/** 内容换好后稍作停留，避免幕刚盖上就退、看着像闪一下白。 */
export const STAGE_VEIL_HOLD_MS = 70
