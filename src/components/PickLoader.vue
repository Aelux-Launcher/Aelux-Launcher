<script setup lang="ts">
/**
 * 挥镐加载动画：与启动页「正在启动游戏」同款 SVG 与节奏
 * （抬镐 350ms → 挥下 900ms → 弹性回落 900ms，落镐时迸出火星；动效样式在 theme.css）。
 *
 * 全启动器的数据加载占位统一用它（模组管理 / 资源列表 / 资源详情 / 存档 / 加载器版本列表），
 * 不再使用旋转圆环或转圈图标。
 */
withDefaults(
  defineProps<{
    /** 动画下方（紧凑模式下为右侧）的说明文字；不传只显示镐子 */
    text?: string
    /** 紧凑模式：缩小镐子并与文字横排，用于列表行 / 弹窗状态框等小空间 */
    compact?: boolean
    /** 镐子宽度（px），默认 62 与启动页一致；高度按 viewBox 比例自动换算 */
    size?: number
  }>(),
  { text: '', compact: false, size: 62 },
)
</script>

<template>
  <div class="pick-loader" :class="{ 'is-compact': compact }" role="status" aria-live="polite">
    <svg
      class="launch-pick"
      viewBox="0 0 60 47"
      aria-hidden="true"
      :style="{ width: `${size}px`, height: `${Math.round((size * 47) / 60)}px` }"
    >
      <g class="launch-pick-swing">
        <path
          d="M 963.6 858.2 410.816 305.504 C 508.116 213.304 609.204 196.8 711.104 128.6 837.11367 49.573762 879.34045 50.334062 751.5 49.5 611.3 52 471.8 96.2 353.3 182.4 309.8 155.7 252.1 161.2 214.5 198.9 176.9 236.6 171.3 294.2 198 337.7 111.8 456.3 67.6 595.8 65.1 735.9 63.315254 883.82034 65.077966 837.29308 144.2 695.488 212.4 593.588 228.888 492.4 321.088 395.2 L 873.9 948 c 0.60001 0.59999 1.6 0.6 2.2 0 l 87.5 -87.5 c 0.6 -0.7 0.6 -1.6 0 -2.3 z"
          transform="translate(11, 6) scale(0.0389)"
          stroke-width="2"
          vector-effect="non-scaling-stroke"
        />
      </g>
      <rect x="0" y="45" width="25" height="2" fill="currentColor" stroke="none" />
      <g transform="translate(7, 41) rotate(-45)">
        <path
          class="launch-spark launch-spark-l"
          d="M0,0L2,0L1,4"
          fill="currentColor"
          stroke="none"
        />
      </g>
      <g transform="translate(14, 41) rotate(45)">
        <path
          class="launch-spark launch-spark-r"
          d="M0,0L2,0L1,4"
          fill="currentColor"
          stroke="none"
        />
      </g>
    </svg>
    <span v-if="text" class="pick-loader-text">{{ text }}</span>
  </div>
</template>
