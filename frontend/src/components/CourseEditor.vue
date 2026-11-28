<script setup lang="ts">
/**
 * 课程编辑器（P4.31）—— 左目录树 + 右表单，直接改本机那册课程对象。
 *
 * 只做"编课"这件事：
 *   · 册级元数据（标题 / 蒙文标题 / 学段 / 册序 / 说明）
 *   · 单元、课的增删与排序
 *   · 课内：正文、讲解段、字母卡、词表（逐行 + 批量粘贴）
 *
 * 三个约定：
 *   1. **id 一经生成不再改** —— 课 id 是学习进度的键，重排不能让 id 漂；
 *   2. 蒙文串在输入时过 mnNormalizeSpaces，词界统一 U+202F（和全站一致）；
 *   3. 任何改动都走 markDirty()，250ms 防抖落 localStorage；上不上云是另一个动作。
 */
import { computed, ref, watch } from 'vue'
import MnColumns from '@/components/MnColumns.vue'
import MnText from '@/components/MnText.vue'
import T from '@/components/T.vue'
import { mnNormalizeSpaces } from '@/utils/mongolian'
import { VIDEO_HINT, parseVideo, platformOf } from '@/utils/embed'
import {
  markDirty,
  newLocalId,
  type Textbook,
  type TbLetter,
  type TbLesson,
  type TbNote,
  type TbVideo,
} from '@/utils/textbookLocal'

const props = defineProps<{ book: Textbook }>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void
}>()

const STAGES = ['小学', '初中', '高中', '成人', '其他']

type Sel = { kind: 'meta' } | { kind: 'unit'; ui: number } | { kind: 'lesson'; ui: number; li: number }
const sel = ref<Sel>({ kind: 'meta' })

const activeUnit = computed(() => (sel.value.kind === 'meta' ? -1 : sel.value.ui))
const activeLesson = computed(() => (sel.value.kind === 'lesson' ? sel.value.li : -1))

const unit = computed(() => (activeUnit.value >= 0 ? props.book.units[activeUnit.value] ?? null : null))
const lesson = computed<TbLesson | null>(() => {
  if (sel.value.kind !== 'lesson') return null
  return unit.value?.lessons[sel.value.li] ?? null
})

/* 改动即保存：直接改的是 textbooks 里的对象，深度监听一次就够 */
let ready = false
watch(
  () => props.book,
  () => {
    if (!ready) {
      ready = true
      return
    }
    markDirty(props.book.id)
  },
  { deep: true }
)

/* ── 蒙文输入：失焦时归一化词界 ─────────────────────────────── */

function fixMn(event: Event) {
  const el = event.target as HTMLInputElement | HTMLTextAreaElement
  const next = mnNormalizeSpaces(el.value)
  if (next !== el.value) el.value = next
}

/* ── 单元 / 课 增删排序 ───────────────────────────────────────── */

function pickUnit(ui: number) {
  sel.value = { kind: 'unit', ui }
}
function pickLesson(ui: number, li: number) {
  sel.value = { kind: 'lesson', ui, li }
}

function addUnit() {
  props.book.units.push({
    id: newLocalId().replace('tb-', 'u-'),
    title: `第 ${props.book.units.length + 1} 单元`,
    titleMn: '',
    lessons: [],
  })
  sel.value = { kind: 'unit', ui: props.book.units.length - 1 }
}

function removeUnit(ui: number) {
  const u = props.book.units[ui]
  if (!u) return
  const n = u.lessons.length
  if (!window.confirm(`删除「${u.title}」${n ? `及其 ${n} 课` : ''}？这一步不可撤销。`)) return
  props.book.units.splice(ui, 1)
  sel.value = { kind: 'meta' }
}

function moveUnit(ui: number, dir: -1 | 1) {
  const target = ui + dir
  if (target < 0 || target >= props.book.units.length) return
  const [u] = props.book.units.splice(ui, 1)
  if (!u) return
  props.book.units.splice(target, 0, u)
  sel.value = { kind: 'unit', ui: target }
}

function addLesson(ui: number) {
  const u = props.book.units[ui]
  if (!u) return
  const n = u.lessons.length
  u.lessons.push({
    id: newLocalId().replace('tb-', 'l-'),
    no: n + 1,
    title: `第 ${n + 1} 课`,
    titleMn: '',
    textMn: '',
    words: [],
  })
  sel.value = { kind: 'lesson', ui, li: n }
}

function removeLesson(ui: number, li: number) {
  const u = props.book.units[ui]
  const l = u?.lessons[li]
  if (!l) return
  if (!window.confirm(`删除「${l.title}」？`)) return
  u.lessons.splice(li, 1)
  sel.value = { kind: 'unit', ui }
}

function moveLesson(ui: number, li: number, dir: -1 | 1) {
  const u = props.book.units[ui]
  const target = li + dir
  if (!u || target < 0 || target >= u.lessons.length) return
  const [l] = u.lessons.splice(li, 1)
  if (!l) return
  u.lessons.splice(target, 0, l)
  sel.value = { kind: 'lesson', ui, li: target }
}

/* ── 课内：讲解 ───────────────────────────────────────────────── */

function addNote() {
  if (!lesson.value) return
  const notes = (lesson.value.notes ??= [])
  notes.push({ title: `讲解 ${notes.length + 1}`, body: [''] })
}

function removeNote(i: number) {
  lesson.value?.notes?.splice(i, 1)
}

/** 段落用空行分隔：一个 textarea 存整段，读的时候再切开 */
function noteText(n: TbNote) {
  return n.body.join('\n\n')
}
function setNoteText(n: TbNote, value: string) {
  n.body = value.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)
}

/** 样本字母：逗号 / 空格分隔 */
function charsText(n: TbNote) {
  return (n.chars ?? []).join(' ')
}
function setCharsText(n: TbNote, value: string) {
  const chars = value.split(/[\s,，]+/).map((c) => mnNormalizeSpaces(c).trim()).filter(Boolean)
  if (chars.length) n.chars = chars
  else delete n.chars
}

/* ── 课内：字母 ───────────────────────────────────────────────── */

const GROUPS = ['后元音', '前元音', '中性元音', '辅音'] as const

function addLetter() {
  if (!lesson.value) return
  const letters = (lesson.value.letters ??= [])
  letters.push({ char: '', name: '', reading: '', group: '辅音', examples: [] })
}

function removeLetter(i: number) {
  lesson.value?.letters?.splice(i, 1)
}

function addLetterExample(x: TbLetter) {
  ;(x.examples ??= []).push({ text: '', meaning: '' })
}

/* ── 课内：词表 ───────────────────────────────────────────────── */

function addWord() {
  lesson.value?.words.push({ text: '', meaning: '' })
}

function removeWord(i: number) {
  lesson.value?.words.splice(i, 1)
}

const pasteOpen = ref(false)
const pasteText = ref('')

/**
 * 批量粘贴：一行一个词，列用 Tab 或 | 分隔（词形 | 转写 | 释义 | 词性）。
 * 不做智能猜测 —— 蒙文词界的 NNBSP 长得就像空格，猜错了比不猜更难改。
 */
function applyPaste() {
  const l = lesson.value
  if (!l) return
  const rows = pasteText.value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  let added = 0
  for (const line of rows) {
    const cells = line.split(/\t|\s*\|\s*/).map((c) => c.trim())
    const text = mnNormalizeSpaces(cells[0] ?? '').trim()
    if (!text) continue
    l.words.push({ text, phonetic: cells[1] ?? '', meaning: cells[2] ?? '', pos: cells[3] ?? '' })
    added += 1
  }
  pasteText.value = ''
  pasteOpen.value = false
  emit('toast', added ? 'ok' : 'warn', added ? `已加入 ${added} 个词` : '没解析出词：一行一个，列用 Tab 或 | 分隔')
}

/* ── 课内：视频 / 代码（P5）────────────────────────────────────── */

const videoErr = ref<Record<number, string>>({})

function addVideo() {
  if (!lesson.value) return
  const videos = (lesson.value.videos ??= [])
  videos.push({ url: '', title: '' })
}

function removeVideo(i: number) {
  lesson.value?.videos?.splice(i, 1)
  delete videoErr.value[i]
}

/**
 * 失焦时校验并按"播放器地址"存下来。
 * 不做逐键校验 —— 输到一半的 URL 永远是不合法的，边打边报错只会让人以为坏了。
 */
function applyVideo(v: TbVideo, i: number) {
  const raw = v.url.trim()
  if (!raw) {
    delete videoErr.value[i]
    return
  }
  const hit = parseVideo(raw)
  if (hit.ok) {
    v.url = hit.url
    v.platform = hit.platform
    delete videoErr.value[i]
  } else {
    videoErr.value[i] = hit.error
  }
}

function addCode() {
  if (!lesson.value) return
  const codes = (lesson.value.codes ??= [])
  codes.push({ code: '', lang: '', title: '' })
}

function removeCode(i: number) {
  lesson.value?.codes?.splice(i, 1)
}

const wordTotal = computed(() =>
  props.book.units.reduce((n, u) => n + u.lessons.reduce((m, l) => m + l.words.length, 0), 0)
)
</script>

<template>
  <div class="ed">
    <!-- 左：目录树 -->
    <aside class="ed-tree">
      <button type="button" class="ed-tree__book" :class="{ 'is-on': sel.kind === 'meta' }" @click="sel = { kind: 'meta' }">
        <span class="ed-tree__book-title"><T>册信息</T></span>
        <span class="ed-tree__book-meta">{{ book.units.length }} <T>单元</T> · {{ wordTotal }} <T>词</T></span>
      </button>

      <div v-for="(u, ui) in book.units" :key="u.id" class="ed-tree__unit">
        <div class="ed-tree__row" :class="{ 'is-on': sel.kind === 'unit' && activeUnit === ui }">
          <button type="button" class="ed-tree__name" @click="pickUnit(ui)">
            <span class="ed-tree__no">{{ ui + 1 }}</span>
            <span class="ed-tree__text">{{ u.title }}</span>
          </button>
          <span class="ed-tree__ops">
            <button type="button" title="上移" @click.stop="moveUnit(ui, -1)">↑</button>
            <button type="button" title="下移" @click.stop="moveUnit(ui, 1)">↓</button>
            <button type="button" title="删除单元" @click.stop="removeUnit(ui)">×</button>
          </span>
        </div>

        <div class="ed-tree__lessons">
          <div
            v-for="(l, li) in u.lessons"
            :key="l.id"
            class="ed-tree__lesson"
            :class="{ 'is-on': sel.kind === 'lesson' && activeUnit === ui && activeLesson === li }"
          >
            <button type="button" class="ed-tree__name" @click="pickLesson(ui, li)">
              <span class="ed-tree__no">{{ l.no }}</span>
              <span class="ed-tree__text">{{ l.title }}</span>
              <span class="ed-tree__n">{{ l.words.length }}</span>
            </button>
            <span class="ed-tree__ops">
              <button type="button" title="上移" @click.stop="moveLesson(ui, li, -1)">↑</button>
              <button type="button" title="下移" @click.stop="moveLesson(ui, li, 1)">↓</button>
              <button type="button" title="删除这一课" @click.stop="removeLesson(ui, li)">×</button>
            </span>
          </div>
          <button type="button" class="ed-tree__add" @click="addLesson(ui)"><T>＋ 加一课</T></button>
        </div>
      </div>

      <button type="button" class="ed-tree__add ed-tree__add--unit" @click="addUnit"><T>＋ 加单元</T></button>
    </aside>

    <!-- 右：编辑区 -->
    <section class="ed-main">
      <!-- 册信息 -->
      <template v-if="sel.kind === 'meta'">
        <h3 class="ed-h"><T>册信息</T></h3>
        <label class="ed-f">
          <span><T>标题</T></span>
          <input v-model="book.title" data-dir="off" maxlength="80" />
        </label>
        <label class="ed-f">
          <span><T>蒙文标题</T></span>
          <textarea
            :value="book.titleMn"
            data-dir="off"
            rows="2"
            @input="(e) => (book.titleMn = (e.target as HTMLTextAreaElement).value)"
            @blur="fixMn"
          />
          <em v-if="book.titleMn" class="ed-preview"><MnColumns :text="book.titleMn" /></em>
        </label>
        <div class="ed-row">
          <label class="ed-f ed-f--sm">
            <span><T>学段</T></span>
            <select v-model="book.stage">
              <option value=""><T>未标</T></option>
              <option v-for="s in STAGES" :key="s" :value="s">{{ s }}</option>
            </select>
          </label>
          <label class="ed-f ed-f--sm">
            <span><T>册序</T></span>
            <input v-model.number="book.volumeNo" type="number" min="1" max="99" data-dir="off" />
          </label>
        </div>
        <label class="ed-f">
          <span><T>说明</T></span>
          <textarea v-model="book.description" data-dir="off" rows="3" maxlength="400" />
        </label>
        <p class="ed-hint"><T>目录在左侧编辑；课内的讲解、字母、词表在选中某一课后编辑。</T></p>
      </template>

      <!-- 单元 -->
      <template v-else-if="sel.kind === 'unit' && unit">
        <h3 class="ed-h"><T>单元</T> {{ activeUnit + 1 }}</h3>
        <label class="ed-f">
          <span><T>标题</T></span>
          <input v-model="unit.title" data-dir="off" maxlength="80" />
        </label>
        <label class="ed-f">
          <span><T>蒙文标题</T></span>
          <textarea
            :value="unit.titleMn"
            data-dir="off"
            rows="2"
            @input="(e) => (unit!.titleMn = (e.target as HTMLTextAreaElement).value)"
            @blur="fixMn"
          />
          <em v-if="unit.titleMn" class="ed-preview"><MnColumns :text="unit.titleMn" /></em>
        </label>
        <p class="ed-hint">
          <T>这一单元有</T> {{ unit.lessons.length }} <T>课；在左侧点某一课就能编讲解、字母和词表。</T>
        </p>
      </template>

      <!-- 课 -->
      <template v-else-if="sel.kind === 'lesson' && lesson">
        <h3 class="ed-h"><T>课</T> {{ lesson.no }}</h3>
        <div class="ed-row">
          <label class="ed-f ed-f--sm">
            <span><T>序号</T></span>
            <input v-model.number="lesson.no" type="number" min="0" max="9999" data-dir="off" />
          </label>
          <label class="ed-f">
            <span><T>中文标题</T></span>
            <input v-model="lesson.title" data-dir="off" maxlength="120" />
          </label>
        </div>
        <label class="ed-f">
          <span><T>蒙文标题</T></span>
          <textarea
            :value="lesson.titleMn"
            data-dir="off"
            rows="2"
            @input="(e) => (lesson!.titleMn = (e.target as HTMLTextAreaElement).value)"
            @blur="fixMn"
          />
          <em v-if="lesson.titleMn" class="ed-preview"><MnColumns :text="lesson.titleMn" /></em>
        </label>
        <label class="ed-f">
          <span><T>课文正文</T></span>
          <textarea
            :value="lesson.textMn"
            data-dir="off"
            rows="3"
            @input="(e) => (lesson!.textMn = (e.target as HTMLTextAreaElement).value)"
            @blur="fixMn"
          />
          <em v-if="lesson.textMn" class="ed-preview ed-preview--text"><MnText :text="lesson.textMn" /></em>
        </label>

        <!-- 讲解 -->
        <div class="ed-block">
          <header class="ed-block__head">
            <b><T>讲解</T></b>
            <button type="button" class="ed-btn" @click="addNote"><T>＋ 加一段</T></button>
          </header>
          <p v-if="!lesson.notes?.length" class="ed-hint"><T>还没有讲解；这一课只看正文和词表。</T></p>
          <div v-for="(n, i) in lesson.notes" :key="i" class="ed-note">
            <div class="ed-row">
              <label class="ed-f">
                <span><T>小标题</T></span>
                <input v-model="n.title" data-dir="off" maxlength="120" />
              </label>
              <label class="ed-f ed-f--sm">
                <span><T>样本字母</T></span>
                <input :value="charsText(n)" data-dir="off" placeholder="ᠠ ᠡ" @change="(e) => setCharsText(n, (e.target as HTMLInputElement).value)" />
              </label>
              <button type="button" class="ed-btn ed-btn--danger" @click="removeNote(i)"><T>删除</T></button>
            </div>
            <label class="ed-f">
              <span><T>正文（空行分段）</T></span>
              <textarea
                :value="noteText(n)"
                data-dir="off"
                rows="4"
                @input="(e) => setNoteText(n, (e.target as HTMLTextAreaElement).value)"
                @blur="fixMn"
              />
            </label>
          </div>
        </div>

        <!-- 视频（P5）：只存播放器地址。贴视频页链接或整段 iframe 都认，
             存之前先换成播放器地址 —— 库里不留任何 HTML。 -->
        <div class="ed-block">
          <header class="ed-block__head">
            <b><T>视频</T> {{ lesson.videos?.length ?? 0 }}</b>
            <button type="button" class="ed-btn" @click="addVideo"><T>＋ 加视频</T></button>
          </header>
          <p class="ed-hint">{{ VIDEO_HINT }}</p>
          <p v-if="!lesson.videos?.length" class="ed-hint"><T>还没有视频；这一课就只显示图文。</T></p>
          <div v-for="(v, i) in lesson.videos" :key="i" class="ed-media">
            <div class="ed-row">
              <label class="ed-f">
                <span><T>视频地址</T></span>
                <input
                  v-model="v.url"
                  data-dir="off"
                  placeholder="https://player.bilibili.com/… ／ 或整段 iframe 代码"
                  @change="applyVideo(v, i)"
                />
              </label>
              <label class="ed-f ed-f--sm">
                <span><T>标题</T></span>
                <input v-model="v.title" data-dir="off" maxlength="120" />
              </label>
              <button type="button" class="ed-btn ed-btn--danger" @click="removeVideo(i)"><T>删除</T></button>
            </div>
            <p v-if="videoErr[i]" class="ed-hint ed-hint--bad">{{ videoErr[i] }}</p>
            <p v-else-if="v.url && platformOf(v.url)" class="ed-hint">
              <T>平台</T>：{{ platformOf(v.url) }} · <T>保存后读者能看到播放器</T>
            </p>
          </div>
        </div>

        <!-- 代码（P5）：原样保存、原样显示，不参与蒙文空格归一 -->
        <div class="ed-block">
          <header class="ed-block__head">
            <b><T>代码</T> {{ lesson.codes?.length ?? 0 }}</b>
            <button type="button" class="ed-btn" @click="addCode"><T>＋ 加一段</T></button>
          </header>
          <p class="ed-hint">
            <T>代码里的空格与缩进是语法的一部分，存和显示都不会改；也不做蒙文空格归一。</T>
          </p>
          <p v-if="!lesson.codes?.length" class="ed-hint"><T>还没有代码块。</T></p>
          <div v-for="(c, i) in lesson.codes" :key="i" class="ed-note">
            <div class="ed-row">
              <label class="ed-f">
                <span><T>小标题</T></span>
                <input v-model="c.title" data-dir="off" maxlength="120" />
              </label>
              <label class="ed-f ed-f--sm">
                <span><T>语言</T></span>
                <input v-model="c.lang" data-dir="off" maxlength="20" placeholder="js / sql / bash" />
              </label>
              <button type="button" class="ed-btn ed-btn--danger" @click="removeCode(i)"><T>删除</T></button>
            </div>
            <label class="ed-f">
              <span><T>代码</T></span>
              <textarea v-model="c.code" class="ed-code" data-dir="off" rows="6" spellcheck="false" />
            </label>
          </div>
        </div>

        <!-- 字母 -->
        <div class="ed-block">
          <header class="ed-block__head">
            <b><T>字母</T></b>
            <button type="button" class="ed-btn" @click="addLetter"><T>＋ 加一个</T></button>
          </header>
          <p v-if="!lesson.letters?.length" class="ed-hint">
            <T>没有字母表就不显示「字母」标签页；词首/词中/词尾由字体整形，不用填。</T>
          </p>
          <div v-for="(x, i) in lesson.letters" :key="i" class="ed-letter">
            <input v-model="x.char" class="ed-letter__char" data-dir="off" maxlength="8" placeholder="ᠠ" @blur="fixMn" />
            <input v-model="x.name" data-dir="off" maxlength="20" placeholder="a" />
            <input v-model="x.reading" data-dir="off" maxlength="40" placeholder="汉语近似音" />
            <select v-model="x.group">
              <option v-for="g in GROUPS" :key="g" :value="g">{{ g }}</option>
            </select>
            <button type="button" class="ed-btn" @click="addLetterExample(x)"><T>＋例词</T></button>
            <button type="button" class="ed-btn ed-btn--danger" @click="removeLetter(i)">×</button>
            <div v-if="x.examples?.length" class="ed-letter__ex">
              <div v-for="(e, j) in x.examples" :key="j" class="ed-letter__exrow">
                <input v-model="e.text" data-dir="off" placeholder="例词" @blur="fixMn" />
                <input v-model="e.meaning" data-dir="off" placeholder="释义" />
                <button type="button" class="ed-btn ed-btn--danger" @click="x.examples!.splice(j, 1)">×</button>
              </div>
            </div>
            <p v-if="x.examples?.[0]?.text" class="ed-hint">
              <T>示范位置</T>：
              {{ [...x.examples[0].text][0] === x.char ? '词首' : [...x.examples[0].text].at(-1) === x.char ? '词尾' : '词中' }}
            </p>
          </div>
        </div>

        <!-- 词表 -->
        <div class="ed-block">
          <header class="ed-block__head">
            <b><T>词表</T> {{ lesson.words.length }}</b>
            <span class="ed-block__ops">
              <button type="button" class="ed-btn" @click="pasteOpen = !pasteOpen"><T>批量粘贴</T></button>
              <button type="button" class="ed-btn" @click="addWord"><T>＋ 加一行</T></button>
            </span>
          </header>

          <div v-if="pasteOpen" class="ed-paste">
            <textarea
              v-model="pasteText"
              data-dir="off"
              rows="5"
              placeholder="一行一个词：词形 | 转写 | 释义 | 词性（列用 Tab 或 | 分隔，后三列可省）"
            />
            <button type="button" class="ed-btn ed-btn--primary" @click="applyPaste"><T>加入词表</T></button>
          </div>

          <p v-if="!lesson.words.length" class="ed-hint"><T>这一课还没有词。</T></p>
          <div v-else class="ed-words">
            <div class="ed-words__head">
              <span><T>词形</T></span><span><T>转写</T></span><span><T>释义</T></span><span><T>词性</T></span><span></span>
            </div>
            <div v-for="(w, i) in lesson.words" :key="i" class="ed-words__row">
              <input v-model="w.text" data-dir="off" maxlength="60" @blur="fixMn" />
              <input v-model="w.phonetic" data-dir="off" maxlength="80" />
              <input v-model="w.meaning" data-dir="off" maxlength="120" />
              <input v-model="w.pos" data-dir="off" maxlength="20" />
              <button type="button" class="ed-btn ed-btn--danger" @click="removeWord(i)">×</button>
            </div>
          </div>
        </div>
      </template>

      <p v-else class="ed-hint"><T>左侧选一个单元或一课开始编辑。</T></p>
    </section>
  </div>
</template>

<style scoped>
.ed {
  display: grid;
  grid-template-columns: minmax(10rem, 15rem) minmax(0, 1fr);
  gap: 1rem;
  align-items: start;
  min-height: 320px;
}
@media (max-width: 720px) {
  .ed { grid-template-columns: 1fr; }
}

/* 左树 */
.ed-tree { display: flex; flex-direction: column; gap: 0.2rem; min-width: 0; }
.ed-tree__book,
.ed-tree__unit { border: 1px solid var(--read-line, #dbe4ee); border-radius: 10px; background: var(--read-panel, #fff); }
.ed-tree__book { display: flex; flex-direction: column; gap: 0.15rem; padding: 0.5rem 0.6rem; text-align: left; cursor: pointer; border-style: dashed; }
.ed-tree__book.is-on { border-color: var(--read-accent, #3b8a04); border-style: solid; }
.ed-tree__book-title { font-size: 0.82rem; font-weight: 500; }
.ed-tree__book-meta { font-size: 0.68rem; color: var(--read-muted, #6b7d8f); }
.ed-tree__unit { padding: 0.25rem; }
.ed-tree__row { display: flex; align-items: center; gap: 0.2rem; border-radius: 7px; }
.ed-tree__row.is-on { background: color-mix(in srgb, var(--read-accent, #3b8a04) 10%, transparent); }
.ed-tree__lesson { display: flex; align-items: center; gap: 0.2rem; margin-left: 0.8rem; border-radius: 7px; }
.ed-tree__lesson.is-on { background: color-mix(in srgb, var(--read-accent, #3b8a04) 10%, transparent); }
.ed-tree__name { flex: 1; display: flex; align-items: center; gap: 0.3rem; min-width: 0; border: 0; background: none; padding: 0.28rem 0.3rem; text-align: left; cursor: pointer; color: var(--read-text, #24313d); font-size: 0.78rem; }
.ed-tree__no { flex: 0 0 auto; font-size: 0.66rem; color: var(--read-accent, #3b8a04); min-width: 0.9rem; }
.ed-tree__text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ed-tree__n { margin-left: auto; font-size: 0.62rem; color: var(--read-muted, #6b7d8f); }
.ed-tree__ops { display: flex; gap: 0.1rem; padding-right: 0.2rem; opacity: 0.45; }
.ed-tree__row:hover .ed-tree__ops,
.ed-tree__lesson:hover .ed-tree__ops { opacity: 1; }
.ed-tree__ops button { border: 0; background: none; cursor: pointer; font-size: 0.72rem; line-height: 1; color: var(--read-muted, #6b7d8f); padding: 0.15rem; }
.ed-tree__ops button:hover { color: var(--read-accent, #3b8a04); }
.ed-tree__lessons { display: flex; flex-direction: column; gap: 0.1rem; }
.ed-tree__add { width: 100%; border: 1px dashed var(--read-line, #dbe4ee); border-radius: 8px; background: none; padding: 0.3rem; font-size: 0.72rem; color: var(--read-muted, #6b7d8f); cursor: pointer; margin-top: 0.15rem; }
.ed-tree__add:hover { color: var(--read-accent, #3b8a04); border-color: var(--read-accent, #3b8a04); }
.ed-tree__add--unit { margin-top: 0.4rem; }

/* 右表单 */
.ed-main { display: flex; flex-direction: column; gap: 0.55rem; min-width: 0; }
.ed-h { margin: 0; font-size: 0.88rem; font-weight: 500; }
.ed-row { display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: flex-end; }
.ed-f { display: flex; flex-direction: column; gap: 0.2rem; font-size: 0.72rem; color: var(--read-muted, #6b7d8f); flex: 1; min-width: 0; }
.ed-f--sm { flex: 0 0 7rem; }
.ed-f input,
.ed-f select,
.ed-f textarea,
.ed-letter input,
.ed-letter select,
.ed-words__row input,
.ed-paste textarea {
  border: 1px solid var(--read-line, #dbe4ee);
  background: var(--read-panel, #fff);
  color: var(--read-text, #24313d);
  border-radius: 7px;
  padding: 0.32rem 0.45rem;
  font-size: 0.78rem;
  font-family: inherit;
  width: 100%;
  box-sizing: border-box;
}
.ed-f textarea { resize: vertical; line-height: 1.5; }
.ed-preview { display: block; margin-top: 0.25rem; font-size: 0.78rem; color: var(--read-accent, #3b8a04); }
.ed-preview--text { font-size: 1rem; line-height: 1.6; }
.ed-hint { margin: 0; font-size: 0.72rem; line-height: 1.6; color: var(--read-muted, #6b7d8f); }
.ed-btn { border: 1px solid var(--read-line, #dbe4ee); background: var(--read-panel, #fff); color: var(--read-text, #24313d); border-radius: 7px; padding: 0.25rem 0.55rem; font-size: 0.72rem; cursor: pointer; white-space: nowrap; }
.ed-btn:hover { border-color: var(--read-accent, #3b8a04); }
.ed-btn--primary { background: var(--read-accent, #3b8a04); border-color: var(--read-accent, #3b8a04); color: #fff; }
.ed-btn--danger { color: #b4443a; }

.ed-block { border-top: 1px solid var(--read-line, #dbe4ee); padding-top: 0.5rem; display: flex; flex-direction: column; gap: 0.45rem; }
.ed-block__head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; font-size: 0.8rem; }
.ed-block__ops { display: flex; gap: 0.3rem; }
.ed-note { border: 1px solid var(--read-line, #dbe4ee); border-radius: 9px; padding: 0.5rem; display: flex; flex-direction: column; gap: 0.35rem; }
.ed-letter { display: grid; grid-template-columns: 3.2rem 4.5rem 6rem 6rem auto auto; gap: 0.3rem; align-items: center; border: 1px solid var(--read-line, #dbe4ee); border-radius: 9px; padding: 0.4rem; }
.ed-letter__char { font-size: 1.1rem; text-align: center; }
.ed-letter__ex { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 0.25rem; }
.ed-letter__exrow { display: grid; grid-template-columns: 1fr 1fr auto; gap: 0.3rem; }
.ed-paste { display: flex; flex-direction: column; gap: 0.35rem; align-items: flex-start; }
.ed-paste textarea { font-family: inherit; resize: vertical; }
.ed-media { display: flex; flex-direction: column; gap: 0.25rem; border: 1px solid var(--read-line, #dbe4ee); border-radius: 9px; padding: 0.45rem; }
.ed-hint--bad { color: #b4443a; }
.ed-code { font-family: 'JetBrains Mono', 'Cascadia Code', Consolas, 'Courier New', monospace; font-size: 0.75rem; line-height: 1.6; tab-size: 2; }
.ed-words { display: flex; flex-direction: column; gap: 0.2rem; }
.ed-words__head,
.ed-words__row { display: grid; grid-template-columns: 1.3fr 1fr 1.3fr 0.7fr auto; gap: 0.28rem; align-items: center; }
.ed-words__head { font-size: 0.66rem; color: var(--read-muted, #6b7d8f); padding: 0 0.2rem; }
</style>
