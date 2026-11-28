<script setup lang="ts">
/**
 * 错词本（P4.18）。
 *
 * 展示的是**实时清单**：wordbook_entries.weak = 1 的词，不是一份静态副本。
 * 所以在这里「移出」= 改标记，下一轮背诵里也不会再被当成错词。
 *
 * 三个动作：
 *   ① 专项背诵 —— 只出错词，不受每日额度限制（关掉这个弹窗再打开背单词弹窗）
 *   ② 生成错词本 —— 把这些词拷进一本真实的单词本（source='weak'，重复点是增量更新）
 *   ③ 移出 —— 觉得自己已经会了，不想再看到它
 */
import { computed, ref, watch } from 'vue'
import { buildWeakBook, clearWeakWord, fetchWeakWords, type WeakWord } from '@/api/study'
import MnText from '@/components/MnText.vue'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'practice'): void
  /** 错词总数变了：学习面板的角标跟着更新 */
  (e: 'total', n: number): void
}>()

const items = ref<WeakWord[]>([])
const total = ref(0)
const byBook = ref<{ id: number; name: string; n: number }[]>([])
const loading = ref(false)
const error = ref('')
const keyword = ref('')
const bookFilter = ref(0)
const busyId = ref(0)
const msg = ref('')
const building = ref(false)

const shown = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return items.value.filter((w) => {
    if (bookFilter.value && w.wordbookId !== bookFilter.value) return false
    if (!q) return true
    return (
      w.text.toLowerCase().includes(q) ||
      (w.meaning ?? '').toLowerCase().includes(q) ||
      (w.note ?? '').toLowerCase().includes(q)
    )
  })
})

async function load() {
  loading.value = true
  error.value = ''
  msg.value = ''
  try {
    const res = await fetchWeakWords({ limit: 300 })
    items.value = res.items
    total.value = res.total
    byBook.value = res.byBook
    emit('total', res.total)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '取不到错词清单'
  } finally {
    loading.value = false
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) void load()
  },
  { immediate: true }
)

async function removeOne(word: WeakWord) {
  if (busyId.value) return
  busyId.value = word.id
  msg.value = ''
  try {
    const res = await clearWeakWord(word.id)
    items.value = items.value.filter((w) => w.id !== word.id)
    total.value = res.weakTotal
    emit('total', res.weakTotal)
    const bucket = byBook.value.find((b) => b.id === word.wordbookId)
    if (bucket) bucket.n -= 1
    byBook.value = byBook.value.filter((b) => b.n > 0)
    msg.value = t('已把「{name}」移出错词本', { name: word.text })
  } catch (err) {
    msg.value = err instanceof Error ? err.message : '移出失败'
  } finally {
    busyId.value = 0
  }
}

async function makeBook() {
  if (building.value) return
  building.value = true
  msg.value = ''
  try {
    const res = await buildWeakBook()
    msg.value = res.added
      ? `已${res.created ? '生成' : '更新'}「${res.bookName}」，新增 ${res.added} 条（共 ${res.total} 条）`
      : `「${res.bookName}」已经是最新的（共 ${res.total} 条）`
  } catch (err) {
    msg.value = err instanceof Error ? err.message : '生成失败'
  } finally {
    building.value = false
  }
}

function startPractice() {
  emit('practice')
  emit('close')
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="wk-mask" @click.self="emit('close')">
      <section class="wk" role="dialog" aria-modal="true">
        <header class="wk__head">
          <div class="wk__title">
            <span class="wk__title-cn"><T>错词本</T></span>
            <span class="wk__count">{{ total }} <T>个词</T></span>
          </div>
          <button type="button" class="wk__x" :title="t('关闭')" @click="emit('close')">✕</button>
        </header>

        <div class="wk__body">
          <p class="wk__lead">
            <T>答「忘了」的词会自动进这里；再连对 2 次就自动移出。专项背诵不占每日额度。</T>
          </p>

          <div class="wk__bar">
            <input v-model="keyword" class="wk__search" data-dir="off" :placeholder="t('在错词里查…')" />
            <button type="button" class="wk-btn wk-btn--primary" :disabled="total === 0" @click="startPractice">
              <T>开始专项背诵</T>
            </button>
            <button type="button" class="wk-btn" :disabled="total === 0 || building" @click="makeBook">
              {{ t(building ? '生成中…' : '生成错词本') }}
            </button>
          </div>

          <div v-if="byBook.length > 1" class="wk__chips">
            <button
              type="button"
              class="wk-chip"
              :class="{ 'is-on': bookFilter === 0 }"
              @click="bookFilter = 0"
            ><T>全部</T> {{ total }}</button>
            <button
              v-for="b in byBook"
              :key="b.id"
              type="button"
              class="wk-chip"
              :class="{ 'is-on': bookFilter === b.id }"
              @click="bookFilter = b.id"
            >{{ b.name }} {{ b.n }}</button>
          </div>

          <p v-if="error" class="wk__note">{{ error }}</p>
          <p v-else-if="loading" class="wk__note"><T>读取中…</T></p>
          <p v-else-if="items.length === 0" class="wk__note">
            <T>还没有错词 —— 在背单词里答错的词会自动收进来。</T>
          </p>
          <p v-else-if="shown.length === 0" class="wk__note"><T>没有匹配的错词。</T></p>
          <p v-if="msg" class="wk__note wk__note--ok">{{ msg }}</p>

          <ul v-if="shown.length" class="wk__list">
            <li v-for="w in shown" :key="w.id" class="wk-item">
              <div class="wk-item__main">
                <span class="wk-item__text"><MnText :text="w.text" /></span>
                <p v-if="w.meaning" class="wk-item__meaning">{{ w.meaning }}</p>
              </div>
              <div class="wk-item__side">
                <span class="wk-item__badge" :title="t('累计答错次数')">×{{ w.lapses }}</span>
                <button
                  type="button"
                  class="wk-btn wk-btn--mini"
                  :disabled="busyId === w.id"
                  @click="removeOne(w)"
                ><T>移出</T></button>
              </div>
            </li>
          </ul>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.wk-mask {
  position: fixed;
  inset: 0;
  z-index: 82;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2vh 1rem;
  background: rgb(38 34 29 / 0.42);
  backdrop-filter: blur(2px);
}
.wk {
  display: flex;
  flex-direction: column;
  width: min(46rem, 100%);
  max-height: 90vh;
  background: #fffdf9;
  border: 1px solid #e5e5e5;
  border-radius: 14px;
  box-shadow: 0 24px 60px rgb(38 34 29 / 0.24);
  overflow: hidden;
}
.wk__head {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 0.85rem 1.1rem;
  border-bottom: 1px solid #f0f0f0;
  background: #f7f7f7;
}
.wk__title {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
}
.wk__title-cn {
  font-size: 1.05rem;
  font-weight: 600;
  color: #3c3c3c;
  letter-spacing: 0.06em;
}
.wk__count {
  font-size: 0.78rem;
  color: #9b9b9b;
}
.wk__x {
  margin-left: auto;
  width: 1.9rem;
  height: 1.9rem;
  border: 1px solid #e5e5e5;
  border-radius: 8px;
  background: #fff;
  color: #777;
  cursor: pointer;
  font-size: 0.9rem;
  line-height: 1;
}
.wk__x:hover {
  background: #f0f0f0;
  color: #3c3c3c;
}
.wk__body {
  padding: 1rem 1.2rem 1.3rem;
  overflow-y: auto;
}
.wk__lead {
  margin: 0 0 0.8rem;
  font-size: 0.8rem;
  line-height: 1.7;
  color: #8a8a8a;
}
.wk__bar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-bottom: 0.7rem;
}
.wk__search {
  flex: 1 1 12rem;
  padding: 0.45rem 0.7rem;
  font-size: 0.85rem;
  color: #3c3c3c;
  background: #fff;
  border: 1px solid #e5e5e5;
  border-radius: 8px;
}
.wk__search:focus {
  outline: none;
  border-color: #58cc02;
}
.wk__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin-bottom: 0.8rem;
}
.wk-chip {
  padding: 0.25rem 0.6rem;
  font-size: 0.74rem;
  color: #6b6355;
  background: #f7f7f7;
  border: 1px solid #e5e5e5;
  border-radius: 999px;
  cursor: pointer;
}
.wk-chip.is-on {
  color: #3f8f00;
  background: #e5f8d4;
  border-color: #a5ed6e;
  font-weight: 600;
}
.wk__note {
  margin: 0.4rem 0;
  font-size: 0.8rem;
  color: #9b9b9b;
}
.wk__note--ok {
  color: #3f8f00;
}
.wk__list {
  margin: 0.6rem 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.wk-item {
  display: flex;
  align-items: center;
  gap: 0.8rem;
  padding: 0.6rem 0.8rem;
  background: #fff;
  border: 1px solid #eee;
  border-radius: 10px;
}
.wk-item__main {
  min-width: 0;
  flex: 1;
  /* 蒙文竖排块和释义并排：词在左、释义在右，比上下堆叠更像词条 */
  display: flex;
  align-items: center;
  gap: 0.9rem;
}
.wk-item__text {
  display: inline-block;
  flex: none;
  font-size: 1.05rem;
  color: #2b3946;
  max-height: 6rem;
}
.wk-item__meaning {
  margin: 0;
  min-width: 0;
  font-size: 0.8rem;
  line-height: 1.6;
  color: #6b6b6b;
}
.wk-item__side {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex: none;
}
.wk-item__badge {
  padding: 0.05rem 0.4rem;
  font-size: 0.74rem;
  font-weight: 600;
  color: #b23c3c;
  background: #ffe9e9;
  border: 1px solid #ffc9c9;
  border-radius: 999px;
}
.wk-btn {
  padding: 0.4rem 0.9rem;
  font-size: 0.8rem;
  font-weight: 600;
  color: #58cc02;
  background: #fff;
  border: 2px solid #a5ed6e;
  border-radius: 10px;
  cursor: pointer;
}
.wk-btn:hover {
  background: #f0fbe5;
}
.wk-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.wk-btn--primary {
  color: #fff;
  background: #58cc02;
  border-color: #58cc02;
}
.wk-btn--primary:hover {
  background: #46a302;
}
.wk-btn--mini {
  padding: 0.2rem 0.55rem;
  font-size: 0.72rem;
  border-width: 1px;
}
@media (max-width: 640px) {
  .wk__bar {
    flex-direction: column;
  }
  .wk-item {
    align-items: flex-start;
  }
}
</style>
