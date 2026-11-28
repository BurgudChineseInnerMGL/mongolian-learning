<script setup lang="ts">
/**
 * 语法条目编辑器（P4.10）。
 *
 * 为什么用弹窗而不是在右侧列表里内联编辑：
 *   一个条目有 7 个字段（分类/标题/英文/摘要/正文/表格/例句/提示），
 *   内联会把列表撑成一张长表单，读和写混在一起。
 *
 * 两处刻意的取舍：
 *   1. 正文按**空行分段**（不是每行一段）—— 蒙文/中文长句经常手写换行，
 *      按行分会把一句话拆成好几段。
 *   2. 表格用制表符分隔的纯文本：第一行是表头，其余每行一行。
 *      表格结构简单（八格变化表），为它做一个可视化表格编辑器不值当，
 *      而制表符可以直接从 Excel / 备忘录粘进来。
 */
import { computed, ref, watch } from 'vue'
import { useGrammarStore } from '@/stores/grammar'
import { useUserStore } from '@/stores/user'
import type { GrammarExample, GrammarTable } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const store = useGrammarStore()
const user = useUserStore()
const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()

const open = computed(() => store.entryOpen)
const editing = computed(() => store.editingEntry)
const categories = computed(() => store.categories)
const book = computed(() => store.openBook)

/** 内置库只有站主能写；这里只管按钮，后端会再挡一次 */
const readOnly = computed(() => Boolean(book.value?.isSystem) && user.user?.role !== 'admin')

const draft = ref({
  category: 'other',
  title: '',
  en: '',
  summary: '',
  body: '',
  table: '',
  /** 展示方向（P4.12）：v 竖排 / h 横排。标题 / 正文 / 例句的输入框跟着它一起换方向 */
  dir: 'h' as 'h' | 'v',
})
const examples = ref<GrammarExample[]>([])
const tips = ref('')
const saving = ref(false)
const localError = ref('')

/** 表格文本 ↔ 结构：空文本 = 没有表格 */
function tableToText(table: GrammarTable | null): string {
  if (!table) return ''
  const rows = [table.head.join('\t'), ...table.rows.map((r) => r.join('\t'))]
  return rows.join('\n')
}

function textToTable(text: string): GrammarTable | null {
  const lines = text
    .split('\n')
    .map((l) => l.replace(/\r$/, ''))
    .filter((l) => l.trim() !== '')
  if (lines.length < 2) return null
  const cells = (line: string) => line.split('\t').map((c) => c.trim())
  const head = cells(lines[0] ?? '')
  if (head.filter(Boolean).length < 2) return null
  const rows = lines.slice(1).map(cells).filter((r) => r.some(Boolean))
  if (rows.length === 0) return null
  return { head, rows }
}

watch(
  () => [open.value, editing.value?.id] as const,
  () => {
    if (!open.value) return
    const e = editing.value
    localError.value = ''
    examples.value = e?.examples?.length
      ? e.examples.map((x) => ({ ...x }))
      : []
    tips.value = e?.tips?.length ? e.tips.join('\n') : ''
    draft.value = {
      category: e?.category || 'other',
      title: e?.title ?? '',
      en: e?.en ?? '',
      summary: e?.summary ?? '',
      body: e?.body?.length ? e.body.join('\n\n') : '',
      table: tableToText(e?.table ?? null),
      dir: e?.dir === 'v' ? 'v' : 'h',
    }
  },
  { immediate: true }
)

function addExample() {
  examples.value.push({ mn: '', zh: '', note: '' })
}

function removeExample(index: number) {
  examples.value.splice(index, 1)
}

function close() {
  store.closeEntry()
}

async function save() {
  if (readOnly.value) return
  const title = draft.value.title.trim()
  if (!title) {
    localError.value = '标题不能为空 —— 列表里就靠它认条目'
    return
  }
  const body = draft.value.body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)

  saving.value = true
  localError.value = ''
  const entry = await store.saveEntry({
    category: draft.value.category,
    title,
    en: draft.value.en.trim(),
    summary: draft.value.summary.trim(),
    body,
    table: textToTable(draft.value.table),
    examples: examples.value
      .map((e) => ({ mn: e.mn.trim(), zh: e.zh.trim(), note: (e.note ?? '').trim() }))
      .filter((e) => e.mn || e.zh),
    tips: tips.value
      .split('\n')
      .map((t) => t.trim())
      .filter(Boolean),
    dir: draft.value.dir,
  })
  saving.value = false
  if (entry) {
    emit('toast', 'ok', editing.value ? '条目已更新' : '条目已添加')
    close()
  } else {
    localError.value = store.error || '保存失败'
  }
}
</script>

<template>
  <div v-if="open" class="ge-mask" @click.self="close">
    <div class="ge-modal" role="dialog" :aria-label="t('编辑语法条目')">
      <header class="ge-head">
        <div>
          <h3 class="ge-title">{{ t(editing ? '编辑语法条目' : '新增语法条目') }}</h3>
          <p class="ge-sub">
            {{ book?.name || '—' }}
            <span v-if="readOnly" class="ge-badge"><T>内置库只读</T></span>
          </p>
        </div>
        <button type="button" class="ge-close" :aria-label="t('关闭')" @click="close">✕</button>
      </header>

      <div class="ge-body">
        <div class="ge-row ge-row--2">
          <label class="ge-field">
            <span class="ge-label"><T>分类</T></span>
            <select v-model="draft.category" class="ge-input" :disabled="readOnly">
              <option v-for="c in categories" :key="c.id" :value="c.id">{{ c.label }}</option>
            </select>
          </label>
          <label class="ge-field">
            <span class="ge-label"><T>英文名（可选）</T></span>
            <input v-model="draft.en" class="ge-input" maxlength="60" placeholder="GENITIVE" :disabled="readOnly" />
          </label>
        </div>

        <!-- 展示方向：决定这条在列表里是竖着读还是横着读，
             同时把标题 / 正文 / 例句的输入框一起换成同方向 —— 传统蒙文要在竖排框里打才成形 -->
        <div class="ge-field">
          <span class="ge-label"><T>展示方向</T></span>
          <div class="ge-dirs">
            <button
              type="button"
              class="ge-dir"
              :class="{ 'is-on': draft.dir === 'h' }"
              :disabled="readOnly"
              @click="draft.dir = 'h'"
            >
              <T>⇉ 横排</T>
            </button>
            <button
              type="button"
              class="ge-dir"
              :class="{ 'is-on': draft.dir === 'v' }"
              :disabled="readOnly"
              @click="draft.dir = 'v'"
            >
              <T>⇅ 竖排</T>
            </button>
            <span class="ge-dir__hint">
              {{ draft.dir === 'v' ? '正文与例句按竖列排、向右翻，写传统蒙文用这个' : '普通横排，中文为主时用这个' }}
            </span>
          </div>
        </div>

        <label class="ge-field">
          <span class="ge-label"><T>标题</T></span>
          <input
            v-model="draft.title"
            class="ge-input"
            maxlength="80"
            :placeholder="t('例：属格 -ын / -ийн')"
            :data-dir-default="draft.dir"
            :disabled="readOnly"
          />
        </label>

        <label class="ge-field">
          <span class="ge-label"><T>一句话摘要</T></span>
          <textarea
            v-model="draft.summary"
            class="ge-input ge-textarea ge-textarea--sm"
            maxlength="300"
            rows="2"
            :placeholder="t('列表里标题下面那行小字')"
            :disabled="readOnly"
          />
        </label>

        <label class="ge-field">
          <span class="ge-label"><T>正文</T> <i><T>空行分段</T></i></span>
          <textarea
            v-model="draft.body"
            class="ge-input ge-textarea"
            rows="7"
            placeholder="规则说明。&#10;&#10;换一段就空一行 —— 不要把一句话手动拆成多段。"
            :data-dir-default="draft.dir"
            :disabled="readOnly"
          />
        </label>

        <label class="ge-field">
          <span class="ge-label"><T>表格</T> <i><T>制表符分隔，第一行表头；留空则没有表格</T></i></span>
          <textarea
            v-model="draft.table"
            class="ge-input ge-textarea ge-textarea--mono"
            rows="4"
            placeholder="词尾	后缀&#10;辅音	-ын&#10;元音	-ийн"
            :disabled="readOnly"
          />
        </label>

        <div class="ge-field">
          <span class="ge-label"><T>例句</T> <i><T>蒙文 / 中文 / 说明</T></i></span>
          <div v-for="(ex, i) in examples" :key="i" class="ge-ex">
            <input
              v-model="ex.mn"
              class="ge-input"
              :data-dir-default="draft.dir"
              :placeholder="t('蒙文（传统蒙古文或西里尔）')"
              :disabled="readOnly"
            />
            <input v-model="ex.zh" class="ge-input" :placeholder="t('中文')" :disabled="readOnly" />
            <input v-model="ex.note" class="ge-input" :placeholder="t('说明（可选）')" :disabled="readOnly" />
            <button type="button" class="ge-del" :disabled="readOnly" @click="removeExample(i)"><T>删除</T></button>
          </div>
          <button type="button" class="ge-add" :disabled="readOnly" @click="addExample"><T>＋ 加一条例句</T></button>
        </div>

        <label class="ge-field">
          <span class="ge-label"><T>注意</T> <i><T>一行一条</T></i></span>
          <textarea
            v-model="tips"
            class="ge-input ge-textarea ge-textarea--sm"
            rows="3"
            :placeholder="t('容易踩的坑，会高亮显示')"
            :disabled="readOnly"
          />
        </label>

        <p v-if="localError" class="ge-error">{{ localError }}</p>
      </div>

      <footer class="ge-foot">
        <button type="button" class="ge-btn" @click="close"><T>取消</T></button>
        <button type="button" class="ge-btn ge-btn--primary" :disabled="saving || readOnly" @click="save">
          {{ t(saving ? '保存中…' : '保存') }}
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.ge-mask {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1.5rem;
  background: rgb(16 24 32 / 0.42);
  -webkit-backdrop-filter: blur(3px);
  backdrop-filter: blur(3px);
}
.ge-modal {
  display: flex;
  flex-direction: column;
  width: min(46rem, 100%);
  max-height: min(88vh, 54rem);
  border: 1px solid var(--brand-accent-lift, #a5ed6e);
  border-radius: 16px;
  background: #fff;
  box-shadow: 0 22px 60px rgb(20 40 60 / 0.24);
  overflow: hidden;
}
.ge-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.9rem 1.1rem 0.7rem;
  border-bottom: 1px dashed #e2ecdb;
}
.ge-title {
  margin: 0;
  font-size: 1rem;
  letter-spacing: 0.06em;
  color: #24313f;
}
.ge-sub {
  margin: 0.2rem 0 0;
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.72rem;
  color: #7f8f9f;
}
.ge-badge {
  padding: 0.05rem 0.4rem;
  border-radius: 999px;
  background: #f1f6fb;
  border: 1px solid #e2e9f0;
  font-size: 0.64rem;
  color: #6b7a8c;
}
.ge-close {
  flex: none;
  width: 1.6rem;
  height: 1.6rem;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #8a99a8;
  cursor: pointer;
}
.ge-close:hover {
  background: #f1f6fb;
  color: #33465c;
}
.ge-body {
  padding: 0.9rem 1.1rem;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}
.ge-row--2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.7rem;
}
.ge-field {
  display: flex;
  flex-direction: column;
  gap: 0.28rem;
  min-width: 0;
}
.ge-label {
  font-size: 0.7rem;
  letter-spacing: 0.08em;
  color: #6b7a8c;
}
.ge-label i {
  font-style: normal;
  letter-spacing: 0;
  color: #a8b6c4;
}
.ge-input {
  width: 100%;
  box-sizing: border-box;
  padding: 0.42rem 0.6rem;
  border: 1px solid #e2e9f0;
  border-radius: 9px;
  background: #fff;
  color: #33465c;
  font-size: 0.82rem;
  font-family: inherit;
  line-height: 1.6;
  outline: none;
}
.ge-input:focus {
  border-color: var(--brand-accent, #58cc02);
  box-shadow: 0 0 0 2px rgb(88 204 2 / 0.14);
}
.ge-input:disabled {
  background: #f7f9fb;
  color: #8a99a8;
}
.ge-textarea {
  resize: vertical;
  min-height: 4rem;
}
.ge-textarea--sm {
  min-height: 2.6rem;
}
.ge-textarea--mono {
  font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
  font-size: 0.76rem;
}
/* 方向选择：两颗钮 + 一句说明，说明跟着选择变（把后果说清楚） */
.ge-dirs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}
.ge-dir {
  padding: 0.32rem 0.65rem;
  border: 1px solid #e2e9f0;
  border-radius: 8px;
  background: #fff;
  color: #6b7a8c;
  font-size: 0.76rem;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}
.ge-dir:hover:not(:disabled) {
  border-color: var(--brand-accent-line, #dbe9c9);
}
.ge-dir.is-on {
  border-color: var(--brand-accent, #58cc02);
  background: var(--brand-accent-soft, #f0fbe4);
  color: var(--brand-accent-ink, #3f8f02);
}
.ge-dir:disabled {
  opacity: 0.55;
  cursor: default;
}
.ge-dir__hint {
  font-size: 0.7rem;
  color: #a8b6c4;
}

.ge-ex {
  display: grid;
  grid-template-columns: 1.5fr 1fr 0.9fr auto;
  gap: 0.35rem;
  margin-bottom: 0.35rem;
}
.ge-del,
.ge-add {
  border: 1px solid #e2e9f0;
  border-radius: 8px;
  background: #fff;
  color: #8a5a00;
  font-size: 0.72rem;
  padding: 0.32rem 0.55rem;
  cursor: pointer;
}
.ge-add {
  align-self: flex-start;
  color: var(--brand-accent-ink, #3f8f02);
  border-color: var(--brand-accent-line, #dbe9c9);
}
.ge-del:hover {
  background: #fff7e8;
}
.ge-add:hover {
  background: var(--brand-accent-soft, #f4f9ef);
}
.ge-error {
  margin: 0;
  padding: 0.4rem 0.6rem;
  border-radius: 8px;
  background: #fff1f0;
  color: #b3261e;
  font-size: 0.76rem;
}
.ge-foot {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  padding: 0.7rem 1.1rem 0.9rem;
  border-top: 1px solid #f1f5f8;
}
.ge-btn {
  padding: 0.42rem 0.9rem;
  border: 1px solid #e2e9f0;
  border-radius: 9px;
  background: #fff;
  color: #4b5b6b;
  font-size: 0.78rem;
  cursor: pointer;
}
.ge-btn--primary {
  border-color: var(--brand-accent, #58cc02);
  background: var(--brand-accent, #58cc02);
  color: #fff;
}
.ge-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
@media (max-width: 720px) {
  .ge-row--2 {
    grid-template-columns: 1fr;
  }
  .ge-ex {
    grid-template-columns: 1fr 1fr;
  }
}
</style>
