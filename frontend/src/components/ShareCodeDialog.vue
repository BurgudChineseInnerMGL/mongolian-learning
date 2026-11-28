<script setup lang="ts">
/**
 * 「输入分享码」弹窗（登录后从导航栏打开）。
 *
 * 码是 8 位、大小写不敏感、通常带着连字符传过来（ABCD-EFGH）。
 * 输入时统一清洗成大写并自动分组 —— 让"我打的"和"屏幕上显示的"长得一样，
 * 用户才敢确认自己没抄错。
 *
 * 不合法（缺位 / 混进了 0 1 I L O）时就地提示，不提交：直接跳过去再让人看
 * 一页 404 更难受。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { groupCode, isValidCode, normalizeCode } from '@/composables/useShareCode'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const router = useRouter()
const inputEl = ref<HTMLInputElement | null>(null)
const raw = ref('')
const error = ref('')

const display = computed(() => groupCode(raw.value))
const ready = computed(() => isValidCode(raw.value))

/** 定位到"码里不会出现的字符"，给一句具体的提醒比"格式不对"有用得多 */
function check(input: string) {
  if (!input) return ''
  if (/[01ILO]/.test(input)) return '码里不会出现 0、1、I、L、O（这几个容易看错），检查一下'
  if (input.length < 8) return `还差 ${8 - input.length} 位`
  return ''
}

function onInput(event: Event) {
  const el = event.target as HTMLInputElement
  raw.value = normalizeCode(el.value)
  error.value = check(raw.value)
  // 分组后字符数变了，光标会跳到奇怪的位置 —— 统一收到末尾
  void nextTick(() => {
    el.value = display.value
    el.setSelectionRange(el.value.length, el.value.length)
  })
}

function submit() {
  if (!ready.value) {
    error.value = '分享码是 8 位，再核对一下'
    inputEl.value?.focus()
    return
  }
  router.push({ name: 'share', params: { code: raw.value } })
  emit('close')
}

watch(
  () => props.open,
  (open) => {
    if (!open) return
    raw.value = ''
    error.value = ''
    void nextTick(() => inputEl.value?.focus())
  }
)
</script>

<template>
  <div v-if="open" class="scd-mask" @click.self="emit('close')">
    <div class="scd" role="dialog" :aria-label="t('输入分享码')">
      <header class="scd-head">
        <div>
          <h3 class="scd-title"><T>输入分享码</T></h3>
          <p class="scd-sub"><T>朋友发你的 8 位码，不分大小写</T></p>
        </div>
        <button type="button" class="scd-close" :aria-label="t('关闭')" @click="emit('close')">✕</button>
      </header>

      <input
        ref="inputEl"
        class="scd-input"
        :class="{ 'is-bad': !!error }"
        :value="display"
        data-dir="off"
        placeholder="ABCD-EFGH"
        inputmode="text"
        autocomplete="off"
        autocapitalize="characters"
        spellcheck="false"
        maxlength="9"
        @input="onInput"
        @keydown.enter="submit"
      />

      <p v-if="error" class="scd-hint scd-hint--bad">{{ error }}</p>
      <p v-else class="scd-hint"><T>码里只有数字 2–9 和字母，没有 0 / 1 / I / L / O</T></p>

      <div class="scd-actions">
        <button type="button" class="scd-btn" @click="emit('close')"><T>取消</T></button>
        <button type="button" class="scd-btn scd-btn--primary" :disabled="!ready" @click="submit"><T>打开</T></button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 遮罩由全局 style.css 的 [class$="-mask"] 接管 */
.scd-mask {
  position: fixed;
  inset: 0;
  z-index: 58;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4rem 1.5rem;
}
.scd {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  width: min(24rem, 100%);
  padding: 1.2rem 1.35rem;
  /* 用户可能自定义了花哨的页面背景 —— 弹窗必须够实，否则小字全糊在花底上 */
  background: rgb(255 255 255 / 0.975);
  border: 2px solid #e8eef5;
  border-radius: 20px;
  box-shadow: 0 24px 60px rgb(24 45 78 / 0.22);
}
.scd-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
}
.scd-title {
  margin: 0 0 0.2rem;
  font-size: 1.05rem;
  letter-spacing: 0.08em;
  color: #24313f;
}
.scd-sub {
  margin: 0;
  font-size: 0.73rem;
  color: #7b8a98;
}
.scd-close {
  flex: none;
  width: 1.8rem;
  height: 1.8rem;
  border: 1px solid #e5e5e5;
  border-radius: 9px;
  background: #fff;
  color: #8a99a8;
  cursor: pointer;
}
.scd-close:hover {
  color: #b3261e;
  border-color: #f3c9c5;
}
/* 输入框本身就是"码牌"：等宽 + 大字距，和分享弹窗里看到的形状一致 */
.scd-input {
  width: 100%;
  padding: 0.85rem 0.8rem;
  border: 1px dashed #cfe3d3;
  border-radius: 12px;
  background: #fbfff7;
  color: #2f7d02;
  font-family: ui-monospace, "Consolas", "SF Mono", "Menlo", monospace;
  font-size: 1.55rem;
  font-weight: 700;
  letter-spacing: 0.2em;
  text-align: center;
  outline: none;
  transition:
    border-color 0.2s ease,
    background 0.2s ease;
}
.scd-input::placeholder {
  color: #a3b3c2;
  letter-spacing: 0.16em;
  font-weight: 400;
}
.scd-input:focus {
  border-color: var(--brand-accent, #58cc02);
  background: #fff;
}
.scd-input.is-bad {
  border-color: #f0b6b0;
  background: #fff9f8;
  color: #b3261e;
}
.scd-hint {
  margin: 0;
  font-size: 0.72rem;
  line-height: 1.6;
  color: #6b7a8c;
}
.scd-hint--bad {
  color: #b3261e;
}
.scd-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  padding-top: 0.5rem;
  border-top: 1px solid #eef2f7;
}
.scd-btn {
  padding: 0.5rem 1.1rem;
  border: 1px solid #a5ed6e;
  border-radius: 9px;
  background: #fff;
  color: var(--brand-accent, #58cc02);
  font-size: 0.79rem;
  letter-spacing: 0.06em;
  cursor: pointer;
}
.scd-btn:hover:not(:disabled) {
  background: #f0fbe5;
}
.scd-btn--primary {
  background: var(--brand-accent, #58cc02);
  border-color: var(--brand-accent, #58cc02);
  color: #fff;
}
.scd-btn--primary:hover:not(:disabled) {
  background: #4bb302;
}
.scd-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
