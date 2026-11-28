<script setup lang="ts">
/**
 * 「记忆曲线」设置卡（P4.20）。
 *
 * 未解锁的账号也能看到全部参数和曲线预览 —— 只是滑杆锁住、不能保存。
 * 卡片上不放 VIP / 会员角标：主页不出现这类标注。
 * 这是有意的：只写一句"会员可自定义曲线"，用户根本不知道能自定义到什么程度。
 *
 * 拖滑杆时前端自己算预览（utils/srs.ts 与后端 lib/srs.mjs 同一套公式），
 * 松手不发请求；点「保存」才写库。这样拖动不卡，也不会在库里留下中间值。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { ApiError } from '@/api/client'
import { useVipStore } from '@/stores/vip'
import type { SrsParams } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
import { describeIntervals, describeRetention, projectIntervals, retentionFactor } from '@/utils/srs'

const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()
const { t } = useI18nStore()
const vip = useVipStore()

const draft = ref<SrsParams | null>(null)
const saving = ref(false)
const showAll = ref(false)
/** 只常驻展示这 4 项，其余收在「全部参数」里 —— 11 个滑杆平铺会让人放弃 */
const PRIMARY: Array<keyof SrsParams> = ['retention', 'firstStep', 'secondStep', 'maxInterval']

const state = computed(() => vip.srs)
const fields = computed(() => state.value?.fields ?? [])
const primaryFields = computed(() => fields.value.filter((f) => PRIMARY.includes(f.key)))
const otherFields = computed(() => fields.value.filter((f) => !PRIMARY.includes(f.key)))
const isVip = computed(() => vip.isVip)
const dirty = computed(() => {
  if (!draft.value || !state.value) return false
  return JSON.stringify(draft.value) !== JSON.stringify(state.value.params)
})

const preview = computed(() => (draft.value ? projectIntervals(draft.value, 8) : null))
const goodText = computed(() => (preview.value ? describeIntervals(preview.value.good) : ''))
const factor = computed(() => (draft.value ? retentionFactor(draft.value.retention) : 1))

/** 曲线图：把"认识"的间隔画成柱状，宽度按最大值归一 */
const bars = computed(() => {
  const days = preview.value?.good ?? []
  const max = Math.max(1, ...days)
  return days.map((d, i) => ({ day: d, h: Math.max(4, Math.round((d / max) * 100)), i }))
})

function resetDraft() {
  if (state.value) draft.value = { ...state.value.params }
}

onMounted(async () => {
  /* 两件事都要：vip.load() 才是"我是不是会员"的权威来源（用户资料上的 isVip
     是登录那一刻的快照，后台刚授权的账号靠它不会更新）；loadSrs() 拿参数。 */
  await Promise.all([vip.load(true), vip.loadSrs(true)])
  resetDraft()
})

watch(
  () => state.value?.params,
  () => resetDraft()
)

function setValue(key: keyof SrsParams, value: number) {
  if (!draft.value) return
  draft.value = { ...draft.value, [key]: value }
}

function applyPreset(id: string) {
  const preset = state.value?.presets.find((p) => p.id === id)
  if (!preset) return
  draft.value = { ...preset.params }
}

async function save() {
  if (!draft.value || !isVip.value) return
  saving.value = true
  try {
    await vip.saveSrs({ params: draft.value })
    resetDraft()
    emit('toast', 'ok', '记忆曲线已保存，下一张卡就按新节奏排')
  } catch (err) {
    const msg = err instanceof ApiError ? err.message : '保存失败'
    emit('toast', 'err', msg)
  } finally {
    saving.value = false
  }
}

async function restore() {
  saving.value = true
  try {
    await vip.resetSrs()
    resetDraft()
    emit('toast', 'ok', '已恢复默认曲线')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '恢复失败')
  } finally {
    saving.value = false
  }
}

function fmt(v: number, unit: string) {
  if (unit === '%') return `${Math.round(v * 100)}%`
  if (unit === 'day') return v < 1 ? `${Math.round(v * 24)} 小时` : `${v} 天`
  return v.toFixed(2)
}
</script>

<template>
  <!-- srs--vip 只给蒙古文皮肤用（mongol-ui.css 6-3b）：会员态下卡片用
       CSS grid 把「标题/间隔/图表」摆第一行、「滑杆/全部参数/按钮」摆第二行，
       每个元素竖排、顶端对齐。中文/EN 下这个类没有任何样式规则，版式不变。 -->
  <div class="srs" :class="{ 'srs--vip': isVip }">
    <div class="srs__head">
      <div>
        <p class="srs__title"><T>记忆曲线</T></p>
        <p class="srs__sub">
          <template v-if="state?.custom">当前用的是你自己的参数</template>
          <template v-else>当前是默认参数（1 / 3 / ×2.5）</template>
        </p>
      </div>
      <div v-if="isVip" class="srs__presets">
        <button
          v-for="p in state?.presets ?? []"
          :key="p.id"
          type="button"
          class="srs-chip"
          :disabled="!isVip"
          :title="p.note"
          @click="applyPreset(p.id)"
        >
          {{ p.label }}
        </button>
      </div>
    </div>

    <!-- 下一轮会怎么排：一行字比十个滑杆更直观 -->
    <p class="srs__line">
      <span class="srs__line-k"><T>接下来</T></span>
      <span class="srs__line-v">{{ goodText || '—' }}</span>
      <span class="srs__line-k">· <T>保持率</T> {{ draft ? describeRetention(draft.retention) : '' }}</span>
    </p>

    <!-- 柱状图：越高越"以后再见"。
         height 给横排界面用；--h 给蒙古文竖排皮肤用（那边换成横向条形图，
         宽度 = --h，见 scripts/build-mongol-ui-css.mjs 末尾的组件修正段）。 -->
    <div class="srs__chart" aria-hidden="true">
      <div v-for="b in bars" :key="b.i" class="srs__bar" :style="{ height: `${b.h}%`, '--h': `${b.h}%` }">
        <span>{{ b.day }}</span>
      </div>
    </div>

    <div v-if="isVip" class="srs__grid">
      <label v-for="f in primaryFields" :key="f.key" class="srs__field">
        <span class="srs__label">{{ t(f.label) }}</span>
        <input
          type="range"
          :min="f.min"
          :max="f.max"
          :step="f.step"
          :value="draft?.[f.key] ?? f.min"
          :disabled="!isVip"
          @input="setValue(f.key, Number(($event.target as HTMLInputElement).value))"
        />
        <span class="srs__val">{{ fmt(draft?.[f.key] ?? f.min, f.unit) }}</span>
      </label>
    </div>

    <button v-if="isVip" type="button" class="srs__more" @click="showAll = !showAll">
      {{ showAll ? '收起参数' : `全部参数（${fields.length} 项）` }}
    </button>

    <div v-if="isVip && showAll" class="srs__grid srs__grid--all">
      <label v-for="f in otherFields" :key="f.key" class="srs__field">
        <span class="srs__label">{{ t(f.label) }}</span>
        <input
          type="range"
          :min="f.min"
          :max="f.max"
          :step="f.step"
          :value="draft?.[f.key] ?? f.min"
          :disabled="!isVip"
          @input="setValue(f.key, Number(($event.target as HTMLInputElement).value))"
        />
        <span class="srs__val">{{ fmt(draft?.[f.key] ?? f.min, f.unit) }}</span>
      </label>
      <p class="srs__note">
        「保持率」是唯一一个反直觉的参数：它按遗忘曲线换算成间隔倍数，
        现在是 ×{{ factor.toFixed(2) }}。调高 = 复习更密、忘得更少。
      </p>
    </div>

    <div v-if="isVip" class="srs__actions">
      <button type="button" class="srs-btn srs-btn--primary" :disabled="!isVip || !dirty || saving" @click="save">
        {{ saving ? '保存中…' : dirty ? '保存曲线' : '已保存' }}
      </button>
      <button type="button" class="srs-btn" :disabled="!isVip || saving" @click="restore">恢复默认</button>
    </div>

  </div>
</template>

<style scoped>
.srs {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  padding: 0.9rem 1rem;
  background: rgb(29 43 58 / 0.035);
  border: 1px solid rgb(88 204 2 / 0.22);
  border-radius: 12px;
}
.srs__head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.5rem;
}
.srs__title {
  margin: 0;
  font-size: 0.95rem;
  color: #1d2b3a;
  display: flex;
  align-items: center;
  gap: 0.4rem;
}
.srs__sub {
  margin: 0.25rem 0 0;
  font-size: 0.72rem;
  color: rgb(29 43 58 / 0.65);
}
.srs__presets {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.srs-chip {
  font: inherit;
  font-size: 0.72rem;
  padding: 0.2rem 0.6rem;
  border-radius: 999px;
  border: 1px solid rgb(88 204 2 / 0.35);
  background: transparent;
  color: #1d2b3a;
  cursor: pointer;
}
.srs-chip:hover:not(:disabled) {
  background: rgb(88 204 2 / 0.16);
}
.srs-chip:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.srs__line {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  align-items: baseline;
  font-size: 0.78rem;
  color: rgb(29 43 58 / 0.82);
}
.srs__line-k {
  color: rgb(29 43 58 / 0.62);
}
.srs__line-v {
  color: #3b8a04;
  font-variant-numeric: tabular-nums;
}
.srs__chart {
  display: flex;
  align-items: flex-end;
  gap: 4px;
  height: 54px;
  padding: 0 2px;
  border-bottom: 1px solid rgb(88 204 2 / 0.18);
}
.srs__bar {
  flex: 1;
  min-width: 8px;
  background: linear-gradient(180deg, rgb(88 204 2 / 0.85), rgb(88 204 2 / 0.25));
  border-radius: 3px 3px 0 0;
  position: relative;
  transition: height 0.15s ease;
}
.srs__bar span {
  position: absolute;
  left: 50%;
  bottom: -1.1rem;
  transform: translateX(-50%);
  font-size: 0.56rem;
  color: rgb(29 43 58 / 0.6);
  font-variant-numeric: tabular-nums;
}
.srs__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: 0.5rem 1rem;
  margin-top: 0.9rem;
}
.srs__grid--all {
  margin-top: 0.2rem;
  padding-top: 0.5rem;
  border-top: 1px dashed rgb(88 204 2 / 0.2);
}
.srs__field {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 0.1rem 0.5rem;
  font-size: 0.76rem;
  color: rgb(29 43 58 / 0.82);
}
.srs__label {
  grid-column: 1;
}
.srs__val {
  grid-column: 2;
  color: #3b8a04;
  font-variant-numeric: tabular-nums;
}
.srs__field input[type='range'] {
  grid-column: 1 / -1;
  width: 100%;
  accent-color: #58cc02;
  height: 16px;
}
.srs__note {
  grid-column: 1 / -1;
  margin: 0.2rem 0 0;
  font-size: 0.7rem;
  line-height: 1.7;
  color: rgb(29 43 58 / 0.62);
}
.srs__more {
  align-self: flex-start;
  font: inherit;
  font-size: 0.72rem;
  color: rgb(29 43 58 / 0.8);
  background: none;
  border: 0;
  padding: 0;
  cursor: pointer;
  text-decoration: underline dotted;
}
.srs__actions {
  display: flex;
  gap: 0.5rem;
}
.srs-btn {
  font: inherit;
  font-size: 0.78rem;
  padding: 0.35rem 0.9rem;
  border-radius: 999px;
  border: 1px solid rgb(88 204 2 / 0.4);
  background: transparent;
  color: #1d2b3a;
  cursor: pointer;
}
.srs-btn--primary {
  background: #58cc02;
  border-color: #4bb302;
  color: #06222b;
  font-weight: 600;
}
.srs-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
