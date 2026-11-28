<script setup lang="ts">
/**
 * 「导入本地词库」弹窗。
 *
 * 流程：选文件 → 在浏览器里解析成表格 → 自动认列（词形/转写/释义/笔记/标签）+ 可手动改
 * → 看预览（前 5 条）→ 导入到指定单词本（也可以按文件名新建一个）。
 *
 * 设计取舍：
 *   · 文件不上传，只把解析好的结构化数据整批 POST 上去（后端 /entries/import）；
 *   · 导入前一定要有预览，否则"列认错了"这种事用户根本看不出来；
 *   · 结果按"新增 / 重复 / 不合格 / 超上限"分开报，不合格的带行号 —— 用户能回去改文件。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ApiError } from '@/api/client'
import type { ImportResult } from '@/api/wordbooks'
import { useWordbooksStore } from '@/stores/wordbooks'
import {
  bookNameFromFile,
  buildEntries,
  FIELD_KEYS,
  FIELD_LABELS,
  parseWordFile,
  PRIMARY_FIELDS,
  readWordFile,
  type ColumnMap,
  type FieldKey,
  type ParsedFile,
} from '@/utils/wordImport'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const books = useWordbooksStore()

/** 一次最多导入多少条 —— 和后端 MAX_IMPORT 保持一致（消息里也要用到） */
const MAX_IMPORT = 2000

/** 前 5 个是主要字段，后面 3 个（变形/例句/词组）是可选的 */
const isPrimary = (field: FieldKey) => (PRIMARY_FIELDS as readonly string[]).includes(field)

/** 导入目标：某个单词本的 id，或 '__new__'（按文件名新建） */
const target = ref<'__new__' | number>('__new__')
const newBookName = ref('')
const fileName = ref('')
const rawText = ref('')
const parsed = ref<ParsedFile | null>(null)
const mapping = ref<ColumnMap>({
  text: -1,
  phonetic: -1,
  meaning: -1,
  note: -1,
  tags: -1,
  forms: -1,
  examples: -1,
  phrases: -1,
})
const skipDuplicates = ref(true)
const parsing = ref(false)
const importing = ref(false)
const error = ref('')
const result = ref<ImportResult | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)

const open = computed(() => books.importOpen)
const draft = computed(() =>
  parsed.value ? buildEntries(parsed.value, mapping.value) : { entries: [], emptyRows: 0 }
)
const canImport = computed(
  () =>
    !importing.value &&
    draft.value.entries.length > 0 &&
    draft.value.entries.length <= MAX_IMPORT &&
    (typeof target.value === 'number' || newBookName.value.trim() !== '')
)

watch(
  () => books.importOpen,
  (isOpen) => {
    if (!isOpen) return
    // 默认导进当前选中的本子（没有就新建），并把上一次的残留清掉
    result.value = null
    error.value = ''
    target.value = books.openBook?.id ?? books.books[0]?.id ?? '__new__'
  }
)

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && open.value) close()
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

function pickFile() {
  fileInput.value?.click()
}

/** 重新按"首行是不是表头"解析一遍（勾选框切换时用） */
function applyText(forceHeader?: boolean) {
  const p = parseWordFile(rawText.value, forceHeader)
  parsed.value = p
  mapping.value = { ...p.mapping }
}

function onHeaderToggle(event: Event) {
  applyText((event.target as HTMLInputElement).checked)
}

function onColumnChange(field: FieldKey, event: Event) {
  const value = Number((event.target as HTMLSelectElement).value)
  mapping.value = { ...mapping.value, [field]: value }
}

async function onFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // 清空，同一个文件还能再选一次
  if (!file) return

  parsing.value = true
  error.value = ''
  result.value = null
  fileName.value = file.name
  try {
    rawText.value = await readWordFile(file)
    applyText()
    // 顺手把新本子的名字填成文件名 —— 但用户自己填过就不覆盖
    // （否则刚打好的名字会被"选文件"这一步冲掉）
    if (target.value === '__new__' && newBookName.value.trim() === '') {
      newBookName.value = bookNameFromFile(file.name)
    }
  } catch (err) {
    parsed.value = null
    error.value = err instanceof Error ? err.message : '读不出这个文件'
  } finally {
    parsing.value = false
  }
}

async function runImport() {
  if (!canImport.value || !parsed.value) return
  importing.value = true
  error.value = ''
  try {
    let bookId = typeof target.value === 'number' ? target.value : 0
    if (!bookId) {
      const name = newBookName.value.trim()
      const created = name ? await books.createBook(name) : null
      if (!created) {
        error.value = books.error || '新建单词本失败'
        return
      }
      bookId = created.id
    }
    const res = await books.importEntries(bookId, draft.value.entries, skipDuplicates.value)
    if (!res) {
      error.value = books.error || '导入失败'
      return
    }
    result.value = res
    await books.open(bookId) // 导完直接打开那个本子，能马上看到
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : '导入失败'
  } finally {
    importing.value = false
  }
}

function close() {
  books.closeImport()
  // 下次打开是干净的
  fileName.value = ''
  rawText.value = ''
  parsed.value = null
  result.value = null
  error.value = ''
  newBookName.value = ''
  mapping.value = { text: -1, phonetic: -1, meaning: -1, note: -1, tags: -1, forms: -1, examples: -1, phrases: -1 }
}
</script>

<template>
  <div v-if="open" class="im-mask" @click.self="close">
    <div class="im-modal" role="dialog" :aria-label="t('导入本地词库')">
      <header class="im-head">
        <div>
          <h3 class="im-title"><T>导入本地词库</T></h3>
          <p class="im-desc">
            <T>CSV / TSV / 每行一个词的 TXT（Excel 请先「另存为 CSV」）。文件只在浏览器里解析，不上传原文件。</T>
          </p>
        </div>
        <button type="button" class="im-btn im-btn--close" :aria-label="t('关闭')" @click="close">✕</button>
      </header>

      <!-- 导入结果 -->
      <section v-if="result" class="im-result">
        <p class="im-result__line">
          <T>导入完成：</T><b>新增 {{ result.added }}<T>条</T></b>
          <template v-if="result.duplicates"> · 重复跳过 {{ result.duplicates }}<T>条</T></template>
          <template v-if="result.invalid"> · 不合格 {{ result.invalid }}<T>条</T></template>
          <template v-if="result.overflow"> · 超出上限 {{ result.overflow }}<T>条</T></template>
        </p>
        <p class="im-desc">
          这个单词本现在共 {{ result.entryCount }} 条（本次提交 {{ result.total }}<T>条</T>）。
        </p>
        <ul v-if="result.errors.length" class="im-errors">
          <li v-for="item in result.errors" :key="item.row">第 {{ item.row }} 行：{{ item.message }}</li>
        </ul>
        <div class="im-actions">
          <button type="button" class="im-btn im-btn--primary" @click="close"><T>知道了</T></button>
        </div>
      </section>

      <template v-else>
        <div class="im-row">
          <span class="im-key"><T>导入到</T></span>
          <select v-model="target" class="im-input im-input--select">
            <option v-for="b in books.books" :key="b.id" :value="b.id">
              {{ b.name }}（{{ b.entryCount }} 词）
            </option>
            <option value="__new__">＋ 新建单词本</option>
          </select>
        </div>
        <div v-if="target === '__new__'" class="im-row">
          <span class="im-key"><T>本子名字</T></span>
          <input v-model="newBookName" class="im-input" maxlength="40" :placeholder="t('新单词本名字')" />
        </div>

        <div class="im-row">
          <span class="im-key"><T>文件</T></span>
          <button type="button" class="im-btn" @click="pickFile"><T>选择文件…</T></button>
          <span class="im-file">{{ fileName || '（还没选）' }}</span>
          <input
            ref="fileInput"
            type="file"
            class="im-hidden"
            accept=".csv,.tsv,.txt,text/csv,text/plain"
            @change="onFile"
          />
        </div>

        <template v-if="parsed">
          <p v-if="parsed.warnings.length" class="im-warn">{{ parsed.warnings.join('；') }}</p>

          <div class="im-row im-row--wrap">
            <label class="im-check">
              <input type="checkbox" :checked="parsed.hasHeader" @change="onHeaderToggle" />
              <T>首行是表头</T>
            </label>
            <label class="im-check">
              <input v-model="skipDuplicates" type="checkbox" />
              <T>跳过本子里已有的词形</T>
            </label>
            <span class="im-desc">
              {{ parsed.header.length }} 列 · 分隔符：{{ parsed.delimiterLabel }} · 数据 {{ parsed.rows.length }} 行
            </span>
          </div>

          <p class="im-desc">
            <T>列名认「词形 / 转写 / 释义 / 笔记 / 标签 / 变形 / 例句 / 词组」；后面三个是可选的，
            本页「词库 → 导出 CSV」出来的文件就能原样导回来。</T>
          </p>
          <div class="im-cols">
            <label
              v-for="field in FIELD_KEYS"
              :key="field"
              class="im-col"
              :class="{ 'im-col--opt': !isPrimary(field) }"
            >
              <span class="im-col__name">{{ FIELD_LABELS[field] }}{{ field === 'text' ? ' *' : '' }}</span>
              <select
                class="im-input im-input--select"
                :value="mapping[field]"
                @change="onColumnChange(field, $event)"
              >
                <option :value="-1">不用</option>
                <option v-for="(name, i) in parsed.header" :key="i" :value="i">
                  {{ name || `第 ${i + 1} 列` }}
                </option>
              </select>
            </label>
          </div>

          <p class="im-desc">
            <T>认出</T> <b>{{ draft.entries.length }}</b> <T>条词条</T>
            <template v-if="draft.emptyRows">（另有 {{ draft.emptyRows }} 行没有词形，会跳过）</template>
          </p>
          <!-- 超上限就别让他点了：后端也会拒，但在这里先说清楚更省事 -->
          <p v-if="draft.entries.length > MAX_IMPORT" class="im-warn">
            这个文件有 {{ draft.entries.length }}<T>条</T>，超过一次能导入的上限（{{ MAX_IMPORT }}<T>条</T>）——
            请把文件拆成几个再导。
          </p>
          <ul v-if="draft.entries.length" class="im-preview">
            <li v-for="(entry, i) in draft.entries.slice(0, 5)" :key="i">
              <span class="im-preview__text">{{ entry.text }}</span>
              <span v-if="entry.phonetic" class="im-preview__phon">/{{ entry.phonetic }}/</span>
              <span v-if="entry.meaning" class="im-preview__meaning">{{ entry.meaning }}</span>
              <span v-for="tag in entry.tags" :key="tag" class="im-preview__tag">#{{ tag }}</span>
            </li>
          </ul>
          <p v-if="draft.entries.length > 5" class="im-desc"><T>…… 只预览前 5 条</T></p>

          <p v-if="error" class="im-error">{{ error }}</p>
          <div class="im-actions">
            <button type="button" class="im-btn" @click="close"><T>取消</T></button>
            <button type="button" class="im-btn im-btn--primary" :disabled="!canImport" @click="runImport">
              {{ importing ? '导入中…' : `导入 ${draft.entries.length} 条` }}
            </button>
          </div>
        </template>

        <p v-else-if="error" class="im-error">{{ error }}</p>
        <p v-else class="im-desc">
          {{ parsing ? '正在读文件…' : '选一个文件，这里会先显示解析出来的样子，确认没问题再导入。' }}
        </p>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* 遮罩本身会被全局 style.css 的 [class$="-mask"] 规则接管（浅色毛玻璃），这里只保证布局 */
.im-mask {
  position: fixed;
  inset: 0;
  z-index: 56;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4.5rem 2rem 5.5rem;
}

.im-modal {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  width: min(52rem, 100%);
  max-height: 100%;
  overflow-y: auto;
  padding: 1.4rem 1.6rem;
  background: rgb(255 255 255 / calc(var(--aero-alpha, 0.9) * 0.98));
  border: 1px solid #e8eef5;
  border-radius: 22px;
  box-shadow: 0 24px 60px rgb(24 45 78 / 0.18);
}

.im-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding-bottom: 0.9rem;
  margin-bottom: 0.6rem;
  border-bottom: 1px solid #eef2f7;
}
.im-title {
  margin: 0 0 0.35rem;
  font-size: 1.25rem;
  letter-spacing: 0.12em;
  color: #24313f;
}
.im-desc {
  margin: 0.15rem 0;
  font-size: 0.78rem;
  line-height: 1.6;
  color: #6b7a8c;
}

.im-row {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  padding: 0.35rem 0;
}
.im-row--wrap {
  flex-wrap: wrap;
}
.im-key {
  flex: 0 0 5rem;
  font-size: 0.78rem;
  color: #6b7a8c;
}
.im-file {
  font-size: 0.78rem;
  color: #4b5b6b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.im-hidden {
  display: none;
}

.im-input {
  padding: 0.5rem 0.7rem;
  border: 1px solid #e5e5e5;
  border-radius: 8px;
  background: #fff;
  color: #3c3c3c;
  font-size: 0.84rem;
  outline: none;
}
.im-input--select {
  min-width: 12rem;
  max-width: 100%;
}
.im-input:focus {
  border-color: #58cc02;
  box-shadow: 0 0 0 2px rgb(88 204 2 / 0.18);
}

.im-btn {
  padding: 0.5rem 0.9rem;
  border: 1px solid #a5ed6e;
  border-radius: 8px;
  background: #fff;
  color: #58cc02;
  font-size: 0.8rem;
  letter-spacing: 0.08em;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.15s ease;
}
.im-btn:hover:not(:disabled) {
  background: #f0fbe5;
}
.im-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.im-btn--primary {
  background: #58cc02;
  border-color: #58cc02;
  color: #fff;
}
.im-btn--primary:hover:not(:disabled) {
  background: #4bb302;
}
.im-btn--close {
  border-color: #e5e5e5;
  color: #6b7a8c;
}

.im-check {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.78rem;
  color: #4b5b6b;
  cursor: pointer;
}

.im-cols {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
  padding: 0.5rem 0 0.2rem;
}
.im-col {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.im-col__name {
  font-size: 0.72rem;
  letter-spacing: 0.08em;
  color: #6b7a8c;
}
/* 可选列（变形/例句/词组）：淡淡一条竖线隔开，一眼看出前 5 个才是主要的 */
.im-col--opt {
  padding-left: 0.7rem;
  border-left: 1px dashed #e2e8f0;
}

.im-preview {
  margin: 0.2rem 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.im-preview li {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding: 0.4rem 0.6rem;
  background: #f7fafc;
  border: 1px solid #eef2f7;
  border-radius: 10px;
  font-size: 0.82rem;
  color: #3c3c3c;
}
.im-preview__text {
  font-size: 0.95rem;
}
.im-preview__phon {
  color: #58cc02;
}
.im-preview__meaning {
  color: #4b5b6b;
}
.im-preview__tag {
  font-size: 0.7rem;
  color: #58cc02;
}

.im-warn {
  margin: 0.2rem 0;
  font-size: 0.76rem;
  color: #b26a00;
}
.im-error {
  margin: 0.4rem 0 0;
  font-size: 0.78rem;
  color: #c0392b;
}
.im-result__line {
  margin: 0.3rem 0;
  font-size: 0.9rem;
  color: #24313f;
}
.im-errors {
  margin: 0.3rem 0 0;
  padding-left: 1.1rem;
  max-height: 11rem;
  overflow-y: auto;
  font-size: 0.76rem;
  line-height: 1.7;
  color: #6b7a8c;
}
.im-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.6rem;
  padding-top: 0.9rem;
  margin-top: 0.6rem;
  border-top: 1px solid #eef2f7;
}
</style>
