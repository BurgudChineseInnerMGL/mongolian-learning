<script setup lang="ts">
/**
 * 导航栏两个状态切换按钮的图标（纯线条，颜色跟着按钮的 currentColor 走）。
 *
 * 设计意图：一眼看出「导航现在什么样」+「点下去会怎样」，不用读文字。
 *
 *   collapse    收起 / 展开
 *               实心块 = 导航栏当前占多宽（宽 = 展开，窄 = 收起）
 *               箭头   = 点下去的动作方向（朝左 = 收起，朝右 = 展开）
 *
 *   orientation 竖排 / 横排
 *               实心块 = 导航栏当前在哪儿（竖条贴左 = 竖排，横条贴顶 = 横排）
 *               分隔线跟着块走，画出「整块界面被切成两半」的位置
 */
const props = withDefaults(
  defineProps<{
    kind: 'collapse' | 'orientation'
    /** collapse 传「是否已收起」；orientation 传「是否横排」 */
    on: boolean
    /** 边长（px），默认 16 */
    size?: number
  }>(),
  { size: 16 }
)
</script>

<template>
  <svg
    class="nav-toggle-icon"
    :width="props.size"
    :height="props.size"
    viewBox="0 0 20 16"
    fill="none"
    aria-hidden="true"
    focusable="false"
  >
    <!-- 整个界面的外框 -->
    <rect
      x="1.6"
      y="2.1"
      width="16.8"
      height="11.8"
      rx="2.2"
      stroke="currentColor"
      stroke-width="1.2"
      opacity="0.75"
    />

    <!-- ① 收起 / 展开 -->
    <template v-if="props.kind === 'collapse'">
      <!-- 导航栏本体：展开时宽、收起时窄 -->
      <rect
        :x="3.1"
        :y="3.6"
        :width="props.on ? 3 : 5"
        height="8.8"
        rx="1.3"
        fill="currentColor"
      />
      <!-- 栏与正文的分界 -->
      <line
        :x1="props.on ? 6.8 : 8.8"
        y1="2.4"
        :x2="props.on ? 6.8 : 8.8"
        y2="13.6"
        stroke="currentColor"
        stroke-width="1.1"
        opacity="0.5"
      />
      <!-- 展开中 → 箭头朝左（点它收起） -->
      <path
        v-if="!props.on"
        d="M14.6 8h-4.1m0 0 2.3-2.2m-2.3 2.2 2.3 2.2"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <!-- 已收起 → 箭头朝右（点它展开） -->
      <path
        v-else
        d="M8.6 8h4.1m0 0-2.3-2.2m2.3 2.2-2.3 2.2"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </template>

    <!-- ② 竖排 / 横排 -->
    <template v-else>
      <!-- 竖排：实心块贴左；横排：实心块贴顶 -->
      <rect
        v-if="!props.on"
        x="3.1"
        y="3.6"
        width="5"
        height="8.8"
        rx="1.3"
        fill="currentColor"
      />
      <rect
        v-else
        x="3.1"
        y="3.6"
        width="13.8"
        height="4.2"
        rx="1.3"
        fill="currentColor"
      />
      <!-- 分界：竖排是竖线在左，横排是横线在顶 -->
      <line
        v-if="!props.on"
        x1="8.8"
        y1="2.4"
        x2="8.8"
        y2="13.6"
        stroke="currentColor"
        stroke-width="1.1"
        opacity="0.5"
      />
      <line
        v-else
        x1="1.9"
        y1="8.6"
        x2="18.1"
        y2="8.6"
        stroke="currentColor"
        stroke-width="1.1"
        opacity="0.5"
      />
    </template>
  </svg>
</template>

<style scoped>
.nav-toggle-icon {
  display: block;
}
</style>
