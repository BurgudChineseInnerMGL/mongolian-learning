<script setup lang="ts">
/**
 * 头像显示。
 *
 * 注意：**不做自动轮转** —— 头像只在用户更换时才变，
 * 而更换受"每分钟一次"的冷却限制（服务端强制，见 PATCH /api/users/me）。
 *
 * 取值三种形态：
 *   · 图片地址（http/https 开头）→ 显示图片
 *   · 短字符串（emoji / 单字 / 首字母）→ 取色板里的颜色 + 这个字符
 *   · 空 → 用名字首字 + 按 seed 取色（保证"总有头像"）
 */
import { computed } from 'vue'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const props = withDefaults(
  defineProps<{
    name?: string
    /** 用户设置的头像值（emoji / 单字 / 图片地址） */
    value?: string | null
    /** 直径（px） */
    size?: number
    /** 没设头像时，按它取色（用它做稳定起点） */
    seed?: number
  }>(),
  { name: '', value: null, size: 56, seed: 0 }
)

/** 12 款配色 + 图案（都按"亮底 + 高对比字"配过） */
const PALETTE = [
  { from: '#58cc02', to: '#89e219', ink: '#ffffff', pattern: 'ring' },
  { from: '#1cb0f6', to: '#6bd7ff', ink: '#ffffff', pattern: 'dots' },
  { from: '#ce82ff', to: '#e0aaff', ink: '#ffffff', pattern: 'stripe' },
  { from: '#ff9600', to: '#ffc266', ink: '#ffffff', pattern: 'ring' },
  { from: '#ff4b4b', to: '#ff8a8a', ink: '#ffffff', pattern: 'stripe' },
  { from: '#2ec4b6', to: '#7ee0d6', ink: '#ffffff', pattern: 'dots' },
  { from: '#ffc800', to: '#ffe066', ink: '#7a5c00', pattern: 'ring' },
  { from: '#4f46e5', to: '#8b85f0', ink: '#ffffff', pattern: 'dots' },
  { from: '#2b6e8f', to: '#5fa8c9', ink: '#ffffff', pattern: 'stripe' },
  { from: '#e91e8c', to: '#f56ab5', ink: '#ffffff', pattern: 'ring' },
  { from: '#00a86b', to: '#4fd6a0', ink: '#ffffff', pattern: 'dots' },
  { from: '#7c4dff', to: '#b39dff', ink: '#ffffff', pattern: 'stripe' },
] as const

const raw = computed(() => String(props.value ?? '').trim())
/**
 * 图片判定：不能只认 http(s) ✗ —— 上传后服务端存的是**相对路径**
 * `/api/avatars/u1-…png`，只认 http 的话上传完就显示不出图片了（这是踩过的坑）。
 * 所以：http(s) / 以 / 开头 / data:image，三种都当图片。
 */
const isImage = computed(() => /^(https?:\/\/|\/|data:image\/)/i.test(raw.value))

const style = computed(() => PALETTE[Math.abs(props.seed) % PALETTE.length]!)

/** 显示用字符：优先用户设置；没设就用名字里第一个蒙文字符，再退到第一个字符 */
const initial = computed(() => {
  if (raw.value && !isImage.value) return [...raw.value][0] ?? '?'
  const n = (props.name ?? '').trim()
  if (!n) return '?'
  const mn = [...n].find((c) => c >= '\u1800' && c <= '\u18AF')
  return mn ?? [...n][0] ?? '?'
})
</script>

<template>
  <span
    class="auto-avatar"
    :class="isImage ? 'auto-avatar--img' : 'auto-avatar--' + style.pattern"
    :style="{
      width: size + 'px',
      height: size + 'px',
      background: isImage ? '#f0f0f0' : `linear-gradient(135deg, ${style.from}, ${style.to})`,
      color: style.ink,
      fontSize: Math.round(size * 0.42) + 'px',
    }"
  >
    <img v-if="isImage" :src="raw" :alt="t('头像')" class="auto-avatar__img" />
    <span v-else class="auto-avatar__ink">{{ initial }}</span>
  </span>
</template>

<style scoped>
.auto-avatar {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  border-radius: 50%;
  overflow: hidden;
  font-weight: 700;
  line-height: 1;
  user-select: none;
  box-shadow: 0 2px 0 rgb(0 0 0 / 0.08);
}
.auto-avatar__ink {
  position: relative;
  z-index: 1;
  text-shadow: 0 1px 2px rgb(0 0 0 / 0.15);
}
.auto-avatar--img {
  border: 2px solid #e5e5e5;
}
.auto-avatar__img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
/* 图案一：内圈 */
.auto-avatar--ring::after {
  content: '';
  position: absolute;
  inset: 16%;
  border: 2px solid rgb(255 255 255 / 0.55);
  border-radius: 50%;
}
/* 图案二：点阵 */
.auto-avatar--dots::after {
  content: '';
  position: absolute;
  inset: 0;
  background-image: radial-gradient(rgb(255 255 255 / 0.5) 1.5px, transparent 1.6px);
  background-size: 9px 9px;
  opacity: 0.55;
}
/* 图案三：斜条 */
.auto-avatar--stripe::after {
  content: '';
  position: absolute;
  inset: 0;
  background: repeating-linear-gradient(
    -45deg,
    rgb(255 255 255 / 0.32) 0 4px,
    transparent 4px 9px
  );
}
</style>
