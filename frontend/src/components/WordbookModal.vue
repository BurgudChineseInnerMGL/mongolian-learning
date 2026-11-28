<script setup lang="ts">
/**
 * 单词本详情弹窗：词条列表 + 新建/编辑/笔记/本内查询。
 *
 * 做成弹窗而不是新页面，是因为 /main 只允许左右翻动（整页没有纵向滚动），
 * 弹窗内部自己滚，不会和那条规则打架。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useWordbooksStore } from '@/stores/wordbooks'
import { setFieldDir } from '@/composables/useInputDir'
import type { WordbookEntry } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
import { mnNormalizeSpaces as mongolianSpacesFn } from '@/utils/mongolian'

/**
 * 蒙文的词间空格必须是 U+202F（窄不换行空格），普通空格会切断整形、
 * 字形显示不正常（MH_ALL 那批数据的同一个问题）。用户敲的是普通空格，
 * 所以保存时统一替换 —— 比让人记住按专门按钮可靠。
 * 规则不在这里实现：唯一出处是 utils/mongolian.ts，后端入库那一侧是
 * backend/src/lib/mnText.mjs，两边字符集必须一致。
 */
const mongolianSpaces = mongolianSpacesFn
const { t } = useI18nStore()

const books = useWordbooksStore()

const editingId = ref<number | null>(null)
const showAdd = ref(false)
const renaming = ref(false)
const draftName = ref('')
const draftDesc = ref('')

/** 新建 / 编辑共用一个表单 */
const form = ref({ text: '', phonetic: '', meaning: '', note: '', tags: '' })
/** 变形/例句/词组在表单里按「一行一条」编辑，提交时解析成数组 */
const formsText = ref('')
const examplesText = ref('')
const phrasesText = ref('')

/**
 * 字段内的分隔符 —— 刻意选生僻字符，避免和正文里的常用符号（= | ： 、）撞车：
 *   SEP_KV   U+2236 比例号，用于「变形」「词组」的键值分隔
 *   SEP_PART U+2016 双竖线，用于「例句」的三段分隔（蒙文‖中文‖来源）
 * 界面旁边有插入按钮，用户不需要自己打；解析器也兼容旧的 = | ＝ ｜。
 */
const SEP_KV = '∶'
const SEP_PART = '‖'

/** 在**光标处**插入分隔符。
 *  点按钮时用了 @mousedown.prevent，焦点不会跑到按钮上，
 *  所以 document.activeElement 仍然是那个 textarea，能直接读到 selectionStart。
 *  拿不到就退回"末尾追加"。 */
function appendSep(which: 'forms' | 'examples' | 'phrases') {
  const target = which === 'forms' ? formsText : which === 'examples' ? examplesText : phrasesText
  const sep = `${which === 'examples' ? SEP_PART : SEP_KV} `
  const el = document.activeElement
  const isTextarea = el instanceof HTMLTextAreaElement

  if (!isTextarea) {
    const current = target.value.replace(/\s+$/, '')
    target.value = `${current}${current ? ' ' : ''}${sep}`
    return
  }

  const start = el.selectionStart ?? target.value.length
  const before = target.value.slice(0, start).replace(/\s+$/, '')
  const after = target.value.slice(el.selectionEnd ?? start).replace(/^\s+/, '')
  target.value = `${before}${before ? ' ' : ''}${sep}${after}`

  // 等 Vue 写回 DOM 后再把光标放到分隔符后面
  const caret = before.length + (before ? 1 : 0) + sep.length
  setTimeout(() => {
    el.focus()
    el.setSelectionRange(caret, caret)
  }, 0)
}

/**
 * 一行一条 → 数组：
 *   变形：`标签 = 形式`     例：过去式 = ᠪᠣᠯᠤᠭᠰᠠᠨ
 *   例句：`蒙文 | 中文 | 来源` 例：ᠪᠢ ᠨᠣᠮ ᠤᠨᠳ | 我在读书 | 《蒙语入门》p.12
 *   词组：`词组 = 释义`     例：ᠨᠣᠮ ᠤᠨ ᠰᠠᠩ = 图书馆
 * 分隔符用 = 和 |，都是全角输入也不会混（全角会被当成普通字符，肉眼能看出来）。
 */
function parseLines(mode: 'forms' | 'examples' | 'phrases'): Array<Record<string, string>> {
  const source = mode === 'forms' ? formsText.value : mode === 'examples' ? examplesText.value : phrasesText.value
  // 分隔符：界面用生僻字符 ∶ ‖；同时兼容旧的 ＝ ｜ 和半角 = |
  const lines = source
    .replace(/[∶＝]/g, '=')
    .replace(/[‖｜]/g, '|')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  if (mode === 'forms') {
    return lines
      .map((line) => {
        const parts = line.split('=')
        const label = (parts[0] ?? '').trim() || '变形'
        const form = parts.slice(1).join('=').trim()
        return form ? { label, form, note: '' } : null
      })
      .filter((x) => x !== null)
  }
  if (mode === 'examples') {
    return lines
      .map((line) => {
        const parts = line.split('|').map((s) => s.trim())
        const mn = parts[0] ?? ''
        const zh = parts[1] ?? ''
        const src = parts[2] ?? ''
        return mn || zh ? { mn, zh, source: src } : null
      })
      .filter((x) => x !== null)
  }
  return lines
    .map((line) => {
      const parts = line.split('=')
      const text = (parts[0] ?? '').trim()
      const zh = parts.slice(1).join('=').trim()
      return text ? { text, zh } : null
    })
    .filter((x) => x !== null)
}
const formError = ref('')

const book = computed(() => books.openBook)
const isEditing = computed(() => editingId.value !== null)

function resetForm() {
  form.value = { text: '', phonetic: '', meaning: '', note: '', tags: '' }
  formsText.value = ''
  examplesText.value = ''
  phrasesText.value = ''
  formError.value = ''
  editingId.value = null
}

function startAdd() {
  resetForm()
  showAdd.value = true
}

function startEdit(entry: WordbookEntry) {
  editingId.value = entry.id
  showAdd.value = true
  formError.value = ''
  form.value = {
    text: entry.text,
    phonetic: entry.phonetic,
    meaning: entry.meaning,
    note: entry.note,
    tags: entry.tags.join(','),
  }
  // 反向拼回「一行一条」，否则一进编辑这三块是空的、一保存就把原数据清掉
  formsText.value = (entry.forms ?? []).map((f) => `${f.label} = ${f.form}`).join('\n')
  examplesText.value = (entry.examples ?? [])
    // 来源为空时不要留个孤零零的 " | "
    .map((ex) => [ex.mn, ex.zh, ex.source ?? ''].join(' | ').replace(/\s*\|\s*$/, ''))
    .join('\n')
  phrasesText.value = (entry.phrases ?? []).map((p) => `${p.text} = ${p.zh}`).join('\n')
}

async function submitForm() {
  const b = book.value
  if (!b) return
  if (!form.value.text.trim()) {
    formError.value = '单词不能为空'
    return
  }
  const payload = {
    text: mongolianSpaces(form.value.text.trim()),
    phonetic: form.value.phonetic.trim(),
    meaning: mongolianSpaces(form.value.meaning.trim()),
    note: mongolianSpaces(form.value.note.trim()),
    tags: form.value.tags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
    // 显式构造字面量：parseLines 返回的是宽松的 Record<string,string>[]，
    // 而 EntryInput 现在要求严格的 EntryForm/EntryExample/EntryPhrase 形状
    forms: parseLines('forms').map((f) => ({
      label: String(f.label ?? ''),
      form: mongolianSpaces(String(f.form ?? '')),
      note: String(f.note ?? ''),
    })),
    examples: parseLines('examples').map((e) => ({
      mn: mongolianSpaces(String(e.mn ?? '')),
      zh: String(e.zh ?? ''),
      source: String(e.source ?? ''),
    })),
    phrases: parseLines('phrases').map((p) => ({
      text: mongolianSpaces(String(p.text ?? '')),
      zh: String(p.zh ?? ''),
    })),
  }
  const result =
    editingId.value !== null
      ? await books.editEntry(b.id, editingId.value, payload)
      : await books.addEntry(b.id, payload)

  if (result) {
    books.closeModal()
  } else {
    formError.value = books.error
  }
}

function saveRename() {
  const b = book.value
  if (!b) return
  void books.renameBook(b.id, { name: draftName.value.trim(), description: draftDesc.value.trim() })
  books.closeModal()
}

watch(book, (value) => {
  if (!value) return
  resetForm()
  showAdd.value = false
  renaming.value = false
  draftName.value = value.name
  draftDesc.value = value.description
})

/** 弹窗开 / 关：打开时按 store 标志决定进入「改名 / 编辑 / 新增」哪种状态 */
watch(
  () => books.modalOpen,
  (open) => {
    if (!open) {
      showAdd.value = false
      renaming.value = false
      return
    }
    // 改名优先；其次编辑某条；否则新增
    if (books.renamingBook) {
      renaming.value = true
      showAdd.value = false
      if (book.value) {
        draftName.value = book.value.name
        draftDesc.value = book.value.description
      }
      return
    }
    const entryId = books.editingEntryId
    if (entryId != null) {
      const entry = books.entries.find((e) => e.id === entryId)
      if (entry) startEdit(entry)
      showAdd.value = true
    } else {
      startAdd()
      showAdd.value = true
    }
  },
  { immediate: true }
)

/* ── 笔记：蒙文竖排段 + 横排文字混排 ──────────────────────────
   约定：一行以 @mn 开头 = 这一段竖排（蒙文）；@ht 或不带标记 = 横排。
   按钮只负责在光标处另起一行插入标记，剩下交给渲染器。 */
const noteEl = ref<HTMLTextAreaElement | null>(null)

/* 笔记框的方向不再用本地 ref 记：点「插入蒙古文」时直接调 setFieldDir 改那个框的
   data-dir（输入方向层会记住），这样它和右上角的切换钮永远是同一个状态，
   不会出现"CSS 切了、钮还显示横排"的分裂。 */

/**
 * 转写输入板。
 * 字母表不手打蒙文，直接用 Unicode 码位推算：蒙文区 U+1820 起是连续排列的，
 * 第 n 个字母 = U+1820 + n。这样不会因为手抄转写出错。
 * 顺序与 Unicode 的蒙文区一致（A E I O U OE UE EE NA ANG BA PA QA GA …）。
 */
const TRANSLIT = [
  'a', 'e', 'i', 'o', 'u', 'ö', 'ü', 'ē',
  'n', 'ng', 'b', 'p', 'q', 'g', 'm', 'l', 's', 'š',
  't', 'd', 'č', 'ǰ', 'y', 'r', 'w', 'f', 'k', 'kh',
  'ts', 'z', 'h', 'zr', 'lh', 'ži', 'či',
]
const LETTERS = TRANSLIT.map((latin, i) => ({ latin, mn: String.fromCodePoint(0x1820 + i) }))

const showTranslit = ref(false)

/** 转写板往哪个框里插：单词 or 笔记 */
const translitTarget = ref<'text' | 'note'>('text')

function insertLetter(mn: string) {
  if (translitTarget.value === 'note') form.value.note += mn
  else form.value.text += mn
}

/* ── 转写键入 → 蒙文（比字母板更接近输入法）────────────────────
   规则：
     · 按转写表最长匹配（kh / ng / ts / sh / ch 优先于单字母）
     · 字母后面可以跟 1 / 2 / 3 选字形变体，映射到 FVS：
         1 → U+180B（词首）  2 → U+180C（词中）  3 → U+180D（词尾）
       例：sain → ᠰᠠᠢᠨ ；ga2 → ᠭ᠌
     · 认不出的字符原样保留，方便你边打边看
   仍然不是完整 IME：真正的连写规则（词首/词中/词尾的自动判定）需要音节表，
   这里把"选哪个变体"交给你用数字决定。 */
const translitInput = ref('')

const translitPreview = computed(() => translitToMongolian(translitInput.value))

function translitToMongolian(input: string): string {
  const table = new Map(TRANSLIT.map((latin, i) => [latin, String.fromCodePoint(0x1820 + i)]))
  // ASCII 别名：转写表里这些音带附加符号（ǰ š č ö ü），但键盘上多半直接打 j / sh / ch / oe / ue
  const ALIAS: Record<string, string> = { j: 'ǰ', sh: 'š', ch: 'č', oe: 'ö', ue: 'ü' }
  for (const [ascii, latin] of Object.entries(ALIAS)) {
    const mn = table.get(latin)
    if (mn !== undefined && !table.has(ascii)) table.set(ascii, mn)
  }
  // 注意：候选键要从 table 取，不能从 TRANSLIT 取，否则别名不参与匹配
  const keys = [...table.keys()].sort((a, b) => b.length - a.length)
  const source = input.toLowerCase()
  const out: string[] = []
  let i = 0

  while (i < source.length) {
    const key = keys.find((k) => source.startsWith(k, i))
    if (!key) {
      const ch = source[i]
      if (ch !== undefined && /[a-z]/.test(ch)) out.push(ch)
      i += 1
      continue
    }
    let mn = table.get(key) ?? ''
    i += key.length
    const variant = source[i]
    if (variant === '1') {
      mn += '\u180B'
      i += 1
    } else if (variant === '2') {
      mn += '\u180C'
      i += 1
    } else if (variant === '3') {
      mn += '\u180D'
      i += 1
    }
    out.push(mn)
  }
  return out.join('')
}

function insertTranslit() {
  if (!translitPreview.value) return
  insertLetter(translitPreview.value)
  translitInput.value = ''
}

function insertNote(kind: 'mn' | 'ht') {
  // 输入框自己也跟着切方向 —— 否则插了 @mn 标记，打出来的字还是横的
  setFieldDir(noteEl.value, kind === 'mn' ? 'v' : 'h')
  const marker = kind === 'mn' ? '@mn ' : '@ht '
  const value = form.value.note
  const el = noteEl.value
  if (!el) {
    form.value.note = `${value.replace(/\s+$/, '')}\n${marker}`
    return
  }
  const start = el.selectionStart ?? value.length
  const before = value.slice(0, start).replace(/\s+$/, '')
  const after = value.slice(el.selectionEnd ?? start).replace(/^\s+/, '')
  form.value.note = `${before}${before ? '\n' : ''}${marker}${after}`
  const caret = before.length + (before ? 1 : 0) + marker.length
  // 等 Vue 把新值写回 DOM 后再定位光标（用 setTimeout 而不是 nextTick，避免多引一个 API）
  setTimeout(() => {
    const node = noteEl.value
    if (!node) return
    node.focus()
    node.setSelectionRange(caret, caret)
  }, 0)
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && books.modalOpen) books.closeModal()
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div v-if="books.modalOpen && book" class="wb-mask" @click.self="books.closeModal()">
    <div class="wb-modal">
      <header class="wb-head">
        <div class="wb-head__main">
          <template v-if="renaming">
            <input v-model="draftName" class="wb-input wb-input--name" maxlength="40" />
            <input v-model="draftDesc" class="wb-input" maxlength="200" :placeholder="t('描述（可留空）')" />
            <div class="wb-head__actions">
              <button type="button" class="wb-btn wb-btn--primary" @click="saveRename"><T>保存</T></button>
              <button type="button" class="wb-btn" @click="renaming = false"><T>取消</T></button>
            </div>
          </template>
          <template v-else>
            <h3 class="wb-title">{{ book.name }}</h3>
            <p class="wb-desc">{{ book.description || '（没有描述）' }}</p>
            <div class="wb-meta">
              <span>{{ book.entryCount }} 个词条</span>
              <i>/</i>
              <span>{{ book.noteCount }} 条笔记</span>
            </div>
          </template>
        </div>
        <div class="wb-head__right">
          <button v-if="!renaming" type="button" class="wb-btn" @click="renaming = true; draftName = book.name; draftDesc = book.description">
            <T>编辑本子</T>
          </button>
          <button type="button" class="wb-btn wb-btn--close" :aria-label="t('关闭')" @click="books.closeModal()">✕</button>
        </div>
      </header>

      <p v-if="books.error" class="wb-error">{{ books.error }}</p>

      <!-- 新建 / 编辑表单 -->
      <form v-if="showAdd" class="wb-form" @submit.prevent="submitForm">
        <!-- 转写输入板：点字母插进「单词」框（或切到笔记） -->
        <div v-if="showTranslit" class="wb-translit">
          <div class="wb-translit__head">
            <span><T>点字母插入到</T></span>
            <button
              type="button"
              class="wb-btn wb-btn--mini"
              :class="{ 'is-on': translitTarget === 'text' }"
              @click="translitTarget = 'text'"
            ><T>单词</T></button>
            <button
              type="button"
              class="wb-btn wb-btn--mini"
              :class="{ 'is-on': translitTarget === 'note' }"
              @click="translitTarget = 'note'"
            ><T>笔记</T></button>
            <span class="wb-translit__hint"><T>下面标的是转写读音</T></span>
          </div>

          <!-- 转写键入：打 sain 出 ᠰᠠᠢᠨ；字母后跟 1/2/3 选词首/词中/词尾变体 -->
          <div class="wb-translit__type">
            <input
              v-model="translitInput"
              class="wb-input"
              :placeholder="t('按转写键入，例如 sain / monggol / ga2')"
              @keyup.enter="insertTranslit()"
            />
            <span class="wb-translit__out" :class="{ 'is-empty': !translitPreview }">
              {{ translitPreview || '（蒙文会显示在这里）' }}
            </span>
            <button type="button" class="wb-btn wb-btn--primary" :disabled="!translitPreview" @click="insertTranslit()">
              <T>插入</T>
            </button>
          </div>

          <div class="wb-translit__grid">
            <button
              v-for="letter in LETTERS"
              :key="letter.latin"
              type="button"
              class="wb-translit__key"
              :title="letter.latin"
              @click="insertLetter(letter.mn)"
            >
              <span class="wb-translit__mn">{{ letter.mn }}</span>
              <span class="wb-translit__latin">{{ letter.latin }}</span>
            </button>
          </div>
        </div>

        <div class="wb-form__grid">
          <label class="wb-field wb-field--word">
            <span>
              <T>单词</T> <em><T>（必填 · 右下角可拖拽调大小）</T></em>
              <button type="button" class="wb-btn wb-btn--mini" @click="showTranslit = !showTranslit">
                {{ showTranslit ? '收起转写板' : '转写输入板' }}
              </button>
            </span>
            <textarea
              v-model="form.text"
              class="wb-word-input"
              data-dir-default="v"
              rows="3"
              maxlength="80"
              placeholder="ᠰᠠᠢᠨ"
            ></textarea>
          </label>
          <label class="wb-field">
            <span><T>音标 / 转写</T></span>
            <input v-model="form.phonetic" class="wb-input" maxlength="60" placeholder="sain" />
          </label>
          <label class="wb-field wb-field--wide">
            <span><T>释义</T></span>
            <input v-model="form.meaning" class="wb-input" maxlength="300" :placeholder="t('好、健康')" />
          </label>
          <div class="wb-field wb-field--wide">
            <span><T>笔记</T></span>
            <div class="wb-notetools">
              <button type="button" class="wb-btn wb-btn--mini" @click="insertNote('mn')"><T>插入蒙古文</T></button>
              <button type="button" class="wb-btn wb-btn--mini" @click="insertNote('ht')"><T>插入横板文字</T></button>
            </div>
            <textarea
              ref="noteEl"
              v-model="form.note"
              class="wb-input wb-textarea"
              maxlength="2000"
              rows="4"
              :placeholder="t('记点什么：词根、例句、易错点…')"
            ></textarea>
            <p class="wb-notehint">
              <T>「插入蒙古文」会另起一行加上</T> <code>@mn</code> <T>标记，那一段竖排显示；其余文字横排。</T>
            </p>
          </div>
          <label class="wb-field wb-field--wide">
            <span><T>标签</T> <em><T>（逗号分隔）</T></em></span>
            <input v-model="form.tags" class="wb-input" :placeholder="t('问候, 常用')" />
          </label>

          <label class="wb-field wb-field--wide">
            <span>
              <T>变形</T> <em><T>（一行一条：标签 ∶ 形式）</T></em>
              <button type="button" class="wb-btn wb-btn--mini" @mousedown.prevent @click="appendSep('forms')"><T>插入 ∶</T></button>
            </span>
            <textarea v-model="formsText" class="wb-input wb-textarea wb-vtextarea" data-dir-default="v" rows="2" :placeholder="t('过去式 ∶ ᠪᠣᠯᠤᠭᠰᠠᠨ')" />
          </label>
          <label class="wb-field wb-field--wide">
            <span>
              <T>例句</T> <em><T>（一行一条：蒙文 ‖ 中文 ‖ 来源）</T></em>
              <button type="button" class="wb-btn wb-btn--mini" @mousedown.prevent @click="appendSep('examples')"><T>插入 ‖</T></button>
            </span>
            <textarea v-model="examplesText" class="wb-input wb-textarea wb-vtextarea" data-dir-default="v" rows="3" :placeholder="t('ᠪᠢ ᠨᠣᠮ ᠤᠨᠳ ᠪᠠᠶᠢᠨ᠎ᠠ ‖ 我在读书 ‖ 《蒙语入门》p.12')" />
          </label>
          <label class="wb-field wb-field--wide">
            <span>
              <T>词组</T> <em><T>（一行一条：词组 ∶ 释义）</T></em>
              <button type="button" class="wb-btn wb-btn--mini" @mousedown.prevent @click="appendSep('phrases')"><T>插入 ∶</T></button>
            </span>
            <textarea v-model="phrasesText" class="wb-input wb-textarea wb-vtextarea" data-dir-default="v" rows="2" :placeholder="t('ᠨᠣᠮ ᠤᠨ ᠰᠠᠩ ∶ 图书馆')" />
          </label>
        </div>
        <p v-if="formError" class="wb-error">{{ formError }}</p>
        <div class="wb-form__actions">
          <button type="submit" class="wb-btn wb-btn--primary" :disabled="books.busy">
            {{ t(isEditing ? '保存修改' : '加进本子') }}
          </button>
          <button type="button" class="wb-btn" @click="showAdd = false; resetForm()"><T>取消</T></button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.wb-mask {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4.5rem 2rem 5.5rem;
  background: rgb(2 8 12 / 0.72);
  backdrop-filter: blur(3px);
}

.wb-modal {
  display: flex;
  flex-direction: column;
  width: min(60rem, 100%);
  max-height: 100%;
  /* 表单加了 变形/例句/词组 之后整块会超过弹窗高度。
     之前只有词条列表（.wb-list）能滚，表单下半截就被切在外面够不到 —— 
     所以整个弹窗也要能滚。 */
  overflow-y: auto;
  padding: 1.5rem 1.75rem;
  background: linear-gradient(165deg, #08202a 0%, #04101a 100%);
  border: 1px solid rgb(88 204 2 / 0.35);
  clip-path: polygon(22px 0, 100% 0, 100% calc(100% - 22px), calc(100% - 22px) 100%, 0 100%, 0 22px);
}

.wb-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding-bottom: 1rem;
  border-bottom: 1px solid rgb(88 204 2 / 0.18);
}
.wb-head__main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.wb-head__actions {
  display: flex;
  gap: 0.5rem;
}
.wb-head__right {
  display: flex;
  gap: 0.5rem;
  flex-shrink: 0;
}
.wb-title {
  margin: 0;
  font-size: 1.4rem;
  letter-spacing: 0.16em;
  color: #3c3c3c;
  text-shadow: 0 0 14px rgb(88 204 2 / 0.5);
}
.wb-desc {
  margin: 0;
  font-size: 0.78rem;
  color: rgb(180 225 220 / 0.65);
}
.wb-meta {
  display: flex;
  gap: 0.5rem;
  font-size: 0.7rem;
  letter-spacing: 0.14em;
  color: rgb(88 204 2 / 0.8);
}
.wb-meta i {
  font-style: normal;
  color: rgb(88 204 2 / 0.4);
}

.wb-toolbar {
  display: flex;
  gap: 0.6rem;
  padding: 1rem 0 0.75rem;
}

.wb-input {
  width: 100%;
  padding: 0.6rem 0.75rem;
  border: 1px solid rgb(88 204 2 / 0.28);
  /* 原来是深底 + 深灰字（rgba(3,12,18,.75) 配 #3c3c3c），打字基本看不见 ——
     那是暗色主题的遗留。这里是浅色面板，输入框跟着用白底深字。 */
  background: rgb(255 255 255 / 0.95);
  color: #2b3946;
  font-size: 0.88rem;
  outline: none;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}
.wb-input::placeholder {
  color: #a8b6c4;
}
.wb-input:focus {
  border-color: #58cc02;
  box-shadow: 0 0 0 1px rgb(88 204 2 / 0.3), 0 0 16px rgb(88 204 2 / 0.2);
}
.wb-input--name {
  font-size: 1.1rem;
  letter-spacing: 0.1em;
}
.wb-textarea {
  resize: vertical;
  min-height: 4.5rem;
  line-height: 1.7;
}

.wb-btn {
  padding: 0.55rem 0.9rem;
  border: 1px solid rgb(88 204 2 / 0.4);
  background: transparent;
  color: #58cc02;
  font-size: 0.78rem;
  letter-spacing: 0.14em;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.2s ease, border-color 0.2s ease;
}
.wb-btn:hover:not(:disabled) {
  background: rgb(88 204 2 / 0.16);
  border-color: #58cc02;
}
.wb-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.wb-btn--primary {
  background: rgb(88 204 2 / 0.16);
  color: #3c3c3c;
  text-shadow: 0 0 10px rgb(88 204 2 / 0.6);
}
.wb-btn--close {
  padding: 0.55rem 0.7rem;
}
.wb-btn--mini {
  padding: 0.3rem 0.5rem;
  font-size: 0.68rem;
  letter-spacing: 0.1em;
}

.wb-error {
  margin: 0 0 0.6rem;
  padding: 0.5rem 0.7rem;
  border-left: 2px solid #ff8f8f;
  background: rgb(255 120 120 / 0.1);
  color: #ffd3d3;
  font-size: 0.78rem;
}

.wb-form {
  padding: 0.9rem 1rem;
  margin-bottom: 0.75rem;
  border: 1px solid rgb(88 204 2 / 0.22);
  background: rgb(88 204 2 / 0.05);
}
.wb-form__grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.75rem;
}
.wb-field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  min-width: 0;
}
.wb-field--wide {
  grid-column: 1 / -1;
}
.wb-field > span {
  font-size: 0.68rem;
  letter-spacing: 0.16em;
  color: rgb(158 240 226 / 0.8);
}
.wb-field em {
  font-style: normal;
  color: rgb(158 240 226 / 0.45);
}
.wb-form__actions {
  display: flex;
  gap: 0.5rem;
  margin-top: 0.9rem;
}

/* 列表：弹窗内部自己滚 */
.wb-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: 0.25rem;
}
.wb-empty {
  margin: 1.5rem 0;
  text-align: center;
  color: rgb(170 215 210 / 0.55);
  font-size: 0.82rem;
}
.wb-items {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.wb-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.8rem 0.9rem;
  border: 1px solid rgb(88 204 2 / 0.18);
  background: rgb(6 24 32 / 0.6);
}
.wb-item__main {
  min-width: 0;
}
.wb-item__top {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.wb-item__text {
  font-size: 1.25rem;
  color: #3c3c3c;
  text-shadow: 0 0 12px rgb(88 204 2 / 0.45);
}
.wb-item__phon {
  font-size: 0.78rem;
  color: rgb(158 240 226 / 0.7);
}
.wb-item__badge {
  padding: 0.05rem 0.4rem;
  border: 1px solid rgb(255 217 138 / 0.5);
  color: #ffd98a;
  font-size: 0.6rem;
  letter-spacing: 0.12em;
}
.wb-item__tag {
  color: rgb(88 204 2 / 0.65);
  font-size: 0.68rem;
}
.wb-item__meaning {
  margin: 0.35rem 0 0;
  font-size: 0.85rem;
  color: rgb(210 245 240 / 0.85);
}
.wb-item__note {
  margin: 0.35rem 0 0;
  padding-left: 0.6rem;
  border-left: 2px solid rgb(88 204 2 / 0.35);
  font-size: 0.78rem;
  line-height: 1.75;
  color: rgb(190 235 230 / 0.8);
  white-space: pre-wrap;
}
.wb-item__ops {
  display: flex;
  gap: 0.35rem;
  flex-shrink: 0;
}

@media (max-width: 860px) {
  .wb-mask {
    padding: 3.5rem 0.75rem 4.5rem;
  }
  .wb-modal {
    padding: 1rem;
  }
  .wb-form__grid {
    grid-template-columns: 1fr;
  }
  .wb-item {
    flex-direction: column;
  }
}

/* ═══════════ 竖排：贴合传统蒙文 ═══════════════════════════════
   词条本身是蒙文，必须竖排才能正确成字；标签、状态、说明文字一并竖过来，
   数字和按钮文字保持横排（和首页「进入」按钮一致）。 */
.wb-title,
.wb-desc,
.wb-meta,
.wb-empty,
.wb-field > span,
.wb-item__text,
.wb-item__meaning,
.wb-item__note {
  writing-mode: vertical-lr;
  text-orientation: mixed;
}
.wb-title {
  max-height: 9rem;
}
.wb-desc,
.wb-item__note,
.wb-item__meaning {
  max-height: 11rem;
}
.wb-meta {
  max-height: 7rem;
}

/* 输入框的方向和尺寸**不在这里定** —— 由输入方向层（styles/inputs.css）
   按 data-dir 统一接管，这样一个框就能单独切横竖。
   这里只保留"竖排时文字从顶开始写"这类和方向无关的对齐。 */
.wb-input,
.wb-textarea {
  text-align: start;
}

/* 字段：标签在左、输入框在右，都是竖排 */
.wb-field {
  flex-direction: row;
  align-items: flex-start;
  gap: 0.6rem;
}
.wb-field > span {
  flex: 0 0 auto;
}
.wb-toolbar {
  align-items: flex-start;
}
.wb-head__main,
.wb-head__right {
  writing-mode: horizontal-tb; /* 头部整体仍是横排容器，内部元素各自竖排 */
}

/* 标题/描述/计数并排成三列 —— 竖着堆叠会把词条列表挤出可视区 */
.wb-head__main {
  flex-direction: row;
  align-items: flex-start;
  gap: 1.5rem;
}
.wb-title {
  max-height: 9rem;
}
.wb-desc {
  max-height: 6rem;
}
.wb-meta {
  max-height: 6rem;
}
.wb-head {
  gap: 1.5rem;
}

/* ═══════════ 只有"输入蒙古文的框"竖排，其余一律横排 ═══════════
   蒙文竖写才连得上字；标题、描述、计数、说明、其它输入框全部横排。
   这些规则写在最后，靠顺序覆盖前面的竖排设置。 */
.wb-title,
.wb-desc,
.wb-meta,
.wb-empty,
.wb-field > span,
.wb-item__meaning,
.wb-item__note {
  writing-mode: horizontal-tb;
  max-height: none;
}
.wb-field {
  flex-direction: column;
  align-items: stretch;
  gap: 0.3rem;
}
.wb-field > span {
  flex: none;
}
/* 默认尺寸给横排用：竖排时由输入方向层的 --dir-h 覆盖（带 !important）。
   writing-mode 不写 —— 那个由 data-dir 决定，写了就会和切换钮抢。 */
.wb-input,
.wb-textarea {
  width: 100%;
  height: auto;
  min-height: 0;
  padding: 0.6rem 0.75rem;
  text-align: start;
}

/* 变形 / 例句 / 词组 三个框：和「单词」一样竖排 —— 这三块填的就是蒙文，
   不再分横竖。右下角同样能拖拽调大小。 */
.wb-vtextarea {
  /* 竖排/尺寸由 data-dir 决定（模板里给了 data-dir-default="v"） */
  max-width: 100%;
  resize: both;
  font-size: 1rem;
  line-height: 1.4;
}

/* 唯一的竖排：列表里的蒙文词条 */
.wb-item__text {
  writing-mode: vertical-lr;
  text-orientation: mixed;
  max-height: none;
}

/* 蒙文输入框：竖排 + 右下角可拖拽调大小 */
.wb-word-input {
  /* 方向和尺寸由输入方向层接管（模板里 data-dir-default="v"）；
     这里只声明"这是个词，一列就够"，高度仍走 --dir-h */
  --dir-w: 4.6rem;
  resize: both;
  overflow: auto;
  padding: 0.6rem 0.5rem;
  text-align: start;
  border: 1px solid rgb(88 204 2 / 0.45);
  background: rgb(255 255 255 / 0.95);
  color: #1f2c39;
  font-size: 1.5rem;
  line-height: 1.1;
  outline: none;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}
.wb-word-input:focus {
  border-color: #58cc02;
  box-shadow: 0 0 0 1px rgb(88 204 2 / 0.3), 0 0 16px rgb(88 204 2 / 0.2);
}
.wb-word-input::placeholder {
  color: rgb(150 200 200 / 0.35);
  font-size: 1rem;
}

/* ── 笔记混排：横排文字 + 竖排蒙文段并排 ─────────────────────── */
.wb-notetools {
  display: flex;
  gap: 0.4rem;
  margin-bottom: 0.4rem;
}

/* ── 转写输入板 ─────────────────────────────────────────────── */
.wb-translit {
  margin-bottom: 1rem;
  padding: 0.75rem 0.85rem;
  border: 1px solid rgb(88 204 2 / 0.28);
  background: rgb(88 204 2 / 0.05);
}
.wb-translit__head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.6rem;
  font-size: 0.72rem;
  color: rgb(180 225 220 / 0.75);
}
.wb-translit__hint {
  margin-left: auto;
  font-size: 0.66rem;
  color: rgb(170 215 210 / 0.5);
}
.wb-btn--mini.is-on {
  background: rgb(88 204 2 / 0.2);
  border-color: #58cc02;
  color: #3c3c3c;
}
.wb-translit__grid {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}

/* 转写键入行 */
.wb-translit__type {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.7rem;
}
.wb-translit__type .wb-input {
  flex: 1;
  min-width: 0;
}
.wb-translit__out {
  min-width: 8rem;
  padding: 0.45rem 0.6rem;
  border: 1px dashed rgb(88 204 2 / 0.35);
  font-size: 1.2rem;
  color: #3c3c3c;
  white-space: nowrap;
}
.wb-translit__out.is-empty {
  font-size: 0.7rem;
  color: rgb(170 215 210 / 0.45);
}
.wb-translit__key {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.1rem;
  min-width: 2.4rem;
  padding: 0.3rem 0.35rem;
  border: 1px solid rgb(88 204 2 / 0.25);
  background: rgb(3 12 18 / 0.7);
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.wb-translit__key:hover {
  background: rgb(88 204 2 / 0.16);
  border-color: #58cc02;
}
.wb-translit__mn {
  font-size: 1.15rem;
  line-height: 1.2;
  color: #3c3c3c;
}
.wb-translit__latin {
  font-family: ui-monospace, "Consolas", monospace !important;
  font-size: 0.6rem;
  color: rgb(88 204 2 / 0.8);
}
.wb-notehint {
  margin: 0.4rem 0 0;
  font-size: 0.68rem;
  color: rgb(170 215 210 / 0.55);
}
.wb-notehint code {
  font-family: ui-monospace, "Consolas", monospace !important;
  color: #58cc02;
}

/* 笔记框的竖排不再写在这里：insertNote('mn') 直接调 setFieldDir 改那个框的
   方向（会被记住），否则 CSS 硬切会和右上角的切换钮打架。 */
.wb-note {
  display: flex;
  align-items: flex-start;
  gap: 0.9rem;
  margin-top: 0.35rem;
  padding-left: 0.6rem;
  border-left: 2px solid rgb(88 204 2 / 0.35);
}
.wb-note__ht {
  margin: 0;
  font-size: 0.78rem;
  line-height: 1.75;
  color: rgb(190 235 230 / 0.8);
  white-space: pre-wrap;
}
.wb-note__mn {
  margin: 0;
  writing-mode: vertical-lr;
  text-orientation: mixed;
  max-height: 9rem;
  font-size: 1.05rem;
  line-height: 1.2;
  color: #3c3c3c;
  text-shadow: 0 0 10px rgb(88 204 2 / 0.4);
}

/* ═══════════ 手机：词本弹窗压成一列 ═══════════════════════════
   头部原来是三列并排（标题 / 描述 / 计数），390px 下被压成 42px 宽，
   中文只能一个字一行，看起来像竖排。手机上改成上下堆叠。 */
@media (max-width: 760px) {
  .wb-head {
    flex-direction: column;
    align-items: stretch;
    gap: 0.5rem;
  }

  .wb-head__main {
    flex-direction: column;
    gap: 0.3rem;
  }

  .wb-title {
    max-height: none;
    font-size: 1.05rem;
  }

  .wb-head__right {
    align-self: flex-end;
  }

  .wb-field {
    flex-direction: column;
    align-items: stretch;
    gap: 0.3rem;
  }

  .wb-field > span {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.3rem;
  }

  /* 单词框是竖排输入（蒙文要连写），手机给满宽、降低高度：
     原来 12rem 宽 × 13rem 高，在 390px 屏上是一条 145px 宽的白柱子。
     选择器要压过 inputs.css 的 .dir-input[data-dir='v']，所以带上 .wb-modal */
  .wb-modal textarea.dir-input[data-dir='v'],
  .wb-modal .wb-word-input {
    width: 100% !important;
    height: 7.5rem !important;
    min-height: 7.5rem !important;
    resize: none;
  }

  /* 字段标签原来用浅绿固定色，在浅色皮肤上几乎看不见 */
  .wb-field > span {
    color: var(--read-fg-2, #42556a);
  }

  .wb-form__actions {
    flex-wrap: wrap;
    gap: 0.4rem;
  }

  .wb-form__actions > * {
    flex: 1 1 auto;
  }
}

/* ═══════════ 手机：词本弹窗压成一列 ═══════════════════════════
   头部原来是三列并排（标题 / 描述 / 计数），390px 下被压成 42px 宽，
   中文只能一个字一行，看起来像竖排。手机上改成上下堆叠。 */
@media (max-width: 760px) {
  .wb-head {
    flex-direction: column;
    align-items: stretch;
    gap: 0.5rem;
  }

  .wb-head__main {
    flex-direction: column;
    gap: 0.3rem;
  }

  .wb-title {
    max-height: none;
    font-size: 1.05rem;
  }

  .wb-head__right {
    align-self: flex-end;
  }

  .wb-field {
    flex-direction: column;
    align-items: stretch;
    gap: 0.3rem;
  }

  .wb-field > span {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.3rem;
  }

  /* 单词框是竖排输入（蒙文要连写），手机给满宽、降低高度：
     原来 12rem 宽 × 13rem 高，在 390px 屏上是一条 145px 宽的白柱子。
     选择器要压过 inputs.css 的 .dir-input[data-dir='v']，所以带上 .wb-modal */
  .wb-modal textarea.dir-input[data-dir='v'],
  .wb-modal .wb-word-input {
    width: 100% !important;
    height: 7.5rem !important;
    min-height: 7.5rem !important;
    resize: none;
  }

  /* 字段标签原来用浅绿固定色，在浅色皮肤上几乎看不见 */
  .wb-field > span {
    color: var(--read-fg-2, #42556a);
  }

  .wb-form__actions {
    flex-wrap: wrap;
    gap: 0.4rem;
  }

  .wb-form__actions > * {
    flex: 1 1 auto;
  }
}
</style>
