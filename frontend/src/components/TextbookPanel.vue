<script setup lang="ts">
/**
 * 教科书学习面板（P4.30）—— 本地优先的课程框架。
 *
 * 三态：册列表 → 单元/课文目录 → 课文详情（词表 + 竖排正文）。
 * 课程存在本机（utils/textbookLocal.ts），可导入/导出 JSON：
 *   · 导出的是自描述课程包，发给别人导入即可得到一模一样的课本；
 *   · 导入可整份替换，也可追加（同 id 覆盖）；
 *   · 每课的词表能一键复制成自己的单词本，之后背单词/错词/SRS 全走现成链路。
 *
 * 蒙文一律用 <MnText> 渲染（竖排、词界断点规则全站统一），这里不另写排版。
 */
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import CourseEditor from '@/components/CourseEditor.vue'
import CoursePublishModal from '@/components/CoursePublishModal.vue'
import CodeBlock from '@/components/CodeBlock.vue'
import LessonVideo from '@/components/LessonVideo.vue'
import MnColumns from '@/components/MnColumns.vue'
import MnText from '@/components/MnText.vue'
import T from '@/components/T.vue'
import { ApiError } from '@/api/client'
import { createBook, importEntries, type EntryInput } from '@/api/wordbooks'
import {
  addBook,
  detachCloud,
  doneCount,
  exportPackage,
  importPackage,
  lastSavedAt,
  lessonCount,
  newLocalId,
  progressOf,
  removeBook,
  restoreSeed,
  saving,
  setLastLesson,
  syncStateOf,
  textbooks,
  textbookCount,
  toggleLessonDone,
  type SyncState,
  type TbLesson,
  type Textbook,
} from '@/utils/textbookLocal'
import { useCoursesStore } from '@/stores/courses'
import { useUserStore } from '@/stores/user'

const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()
const router = useRouter()
const user = useUserStore()

type View = 'books' | 'book' | 'lesson' | 'edit'
const view = ref<View>('books')
const bookId = ref('')
const lessonId = ref('')

/** 云端课程（P4.31）：列表 + 上云/拉取/发布 */
const courses = useCoursesStore()

/** 书架筛选：全部 / 只在本机 / 已上云 / 收藏来的 */
type Filter = 'all' | 'local' | 'cloud' | 'fav'
const filter = ref<Filter>('all')
const syncing = ref<string>('')

const publishOpen = ref(false)
const publishTarget = ref<Textbook | null>(null)
/** 冲突弹窗的那一册（P3：三选一，含"两边都留"） */
const conflictBook = ref<Textbook | null>(null)

const STATE_LABEL: Record<SyncState, string> = {
  local: '仅本机',
  synced: '已同步',
  dirty: '待上云',
  remoteNewer: '云端有新版',
  conflict: '冲突',
}
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'local', label: '仅本机' },
  { key: 'cloud', label: '已上云' },
  { key: 'fav', label: '收藏的' },
]
const STATE_TONE: Record<SyncState, string> = {
  local: 'idle',
  synced: 'ok',
  dirty: 'warn',
  remoteNewer: 'info',
  conflict: 'err',
}

const filteredBooks = computed(() => {
  if (filter.value === 'local') return textbooks.filter((b) => !b.cloudId)
  if (filter.value === 'cloud') return textbooks.filter((b) => Boolean(b.cloudId))
  if (filter.value === 'fav') return textbooks.filter((b) => b.source === 'favorite')
  return [...textbooks]
})

/** 云端有、本机还没下载的册（"换台设备登录"时能看到自己的课） */
const cloudOnly = computed(() =>
  courses.mine.filter((c) => !textbooks.some((b) => b.cloudId === c.id))
)
type Tab = 'notes' | 'letters' | 'words' | 'text' | 'video' | 'code'
const tab = ref<Tab>('words')

const book = computed(() => textbooks.find((b) => b.id === bookId.value) ?? null)
const lesson = computed(() => {
  if (!book.value) return null
  for (const u of book.value.units) {
    const l = u.lessons.find((x) => x.id === lessonId.value)
    if (l) return l
  }
  return null
})
const lessonUnit = computed(() =>
  book.value?.units.find((u) => u.lessons.some((l) => l.id === lessonId.value)) ?? null
)

/** 标签页按内容有无生成：不是每课都有讲解/字母，空标签页比没有更糟 */
const tabs = computed<{ id: Tab; label: string }[]>(() => {
  const l = lesson.value
  if (!l) return []
  const out: { id: Tab; label: string }[] = []
  /* 视频放第一个：一课的入口通常就是"先看一遍" */
  if (l.videos?.length) out.push({ id: 'video', label: '视频' })
  if (l.notes?.length) out.push({ id: 'notes', label: '讲解' })
  if (l.codes?.length) out.push({ id: 'code', label: '代码' })
  if (l.letters?.length) out.push({ id: 'letters', label: '字母' })
  if (l.words.length) out.push({ id: 'words', label: '词表' })
  if (l.textMn) out.push({ id: 'text', label: '课文' })
  return out
})

/** 词位现算：字母卡上的例词里，这个字母落在词首 / 词中 / 词尾。
 *  不存数据、不猜形态 —— 编码里本来就不区分词位（字体按上下文整形），
 *  这里只是把"这个例词示范的是哪个位置"标出来。 */
function posLabel(char: string, word: string): string {
  const cs = [...word]
  if (cs[0] === char) return '词首'
  if (cs[cs.length - 1] === char) return '词尾'
  return '词中'
}

function openBook(id: string) {
  bookId.value = id
  lessonId.value = ''
  view.value = 'book'
  /* 打开就顺手把云端的进度捞一次（换设备登录后能接着学） */
  const b = textbooks.find((x) => x.id === id)
  if (b?.cloudId && user.isLoggedIn) void courses.pullProgress(b).catch(() => {})
}
function openLesson(id: string) {
  lessonId.value = id
  tab.value = tabs.value[0]?.id ?? 'words'
  view.value = 'lesson'
  /* 记录"学到哪了"只服务于界面上的续学入口，不影响任何学习数据 */
  if (book.value) setLastLesson(book.value, id)
}

/** 这一课学完了吗（本机进度，跟着设备走） */
function isDone(b: Textbook, lessonId: string) {
  return progressOf(b).done.includes(lessonId)
}

function onToggleDone() {
  if (!book.value || !lesson.value) return
  toggleLessonDone(book.value, lesson.value.id)
  emit('toast', 'ok', isDone(book.value, lesson.value.id) ? '标记为学完' : '取消学完标记')
  /* 进度单独推到云端（不碰课程 revision，不会制造上云冲突） */
  if (book.value.cloudId && user.isLoggedIn) void courses.pushProgress(book.value).catch(() => {})
}
function goBooks() {
  view.value = 'books'
}
function goBook() {
  view.value = 'book'
  lessonId.value = ''
}

const savedLabel = computed(() => {
  if (saving.value) return '正在保存到本机…'
  if (!lastSavedAt.value) return '课程保存在本机'
  const sec = Math.max(0, Math.floor((Date.now() - lastSavedAt.value) / 1000))
  if (sec < 5) return '刚刚已保存到本机'
  if (sec < 60) return `${sec} 秒前已保存到本机`
  return `${Math.floor(sec / 60)} 分钟前已保存到本机`
})

/* ── 导入 / 导出 ──────────────────────────────────────────────── */

const fileInput = ref<HTMLInputElement | null>(null)
const importMode = ref<'replace' | 'append'>('replace')

function downloadJson() {
  const payload = exportPackage()
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  a.href = url
  a.download = `mongolian-textbook-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
  emit('toast', 'ok', `已导出 ${payload.count} 册课程`)
}

async function onFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (importMode.value === 'replace' && textbookCount.value &&
      !window.confirm('「整份替换」会清掉本机现有的课程，继续？')) return
  try {
    const text = await file.text()
    const n = importPackage(text, importMode.value)
    view.value = 'books'
    emit('toast', 'ok', `已导入 ${n} 册课程${importMode.value === 'replace' ? '（替换）' : '（追加）'}`)
  } catch (err) {
    emit('toast', 'err', err instanceof Error ? err.message : '导入失败')
  }
}

function onRestore() {
  if (!window.confirm('恢复示例课本会清掉本机现有的课程，继续？')) return
  restoreSeed()
  view.value = 'books'
  emit('toast', 'ok', '已恢复示例课本')
}

function onRemove(b: Textbook) {
  if (!window.confirm(`删除本机课程「${b.title}」？导出的文件不受影响。`)) return
  removeBook(b.id)
  emit('toast', 'ok', '已删除本机课程')
}

/* ── 加入词本 ────────────────────────────────────────────────── */

const adding = ref(false)

async function addLessonToWordbook(b: Textbook, l: TbLesson) {
  if (!user.isLoggedIn) {
    emit('toast', 'warn', '加入词本要登录')
    void router.push({ name: 'login', query: { redirect: '/main' } })
    return
  }
  if (!l.words.length) return emit('toast', 'warn', '这一课还没有词表')
  adding.value = true
  try {
    const { book } = await createBook(`${b.title} · ${l.title}`, `从教科书「${b.title}」导入的词表`)
    const entries: EntryInput[] = l.words.map((w) => ({
      text: w.text,
      phonetic: w.phonetic,
      meaning: w.meaning,
      tags: w.pos ? [w.pos] : [],
    }))
    const res = await importEntries(book.id, entries, true)
    emit('toast', 'ok', `已建词本并导入 ${res.added} 个词（重复 ${res.duplicates}）`)
  } catch (err) {
    emit('toast', 'err', err instanceof Error ? err.message : '加入词本失败')
  } finally {
    adding.value = false
  }
}

/**
 * 整册一次性成词本（P3）—— 学期末的常见需求："这本课本的词我都要背"。
 * 同一册里同一个词只进一次（不同课重复出现的词按第一次出现记），
 * 标签里带上词性和课次，之后在词库里按课筛也能用。
 */
async function addBookToWordbook(b: Textbook) {
  if (!user.isLoggedIn) {
    emit('toast', 'warn', '加入词本要登录')
    void router.push({ name: 'login', query: { redirect: '/main' } })
    return
  }
  const seen = new Set<string>()
  const entries: EntryInput[] = []
  for (const u of b.units) {
    for (const l of u.lessons) {
      for (const w of l.words) {
        const text = w.text.trim()
        if (!text || seen.has(text)) continue
        seen.add(text)
        entries.push({
          text,
          phonetic: w.phonetic,
          meaning: w.meaning,
          tags: [w.pos, l.title].filter((x): x is string => Boolean(x)),
        })
      }
    }
  }
  if (!entries.length) return emit('toast', 'warn', '这一册还没有词')
  adding.value = true
  try {
    const { book } = await createBook(`${b.title} · 全册词汇`, `从课程「${b.title}」整册导入，${entries.length} 个词`)
    const res = await importEntries(book.id, entries, true)
    emit('toast', 'ok', `已建词本「${book.name}」并导入 ${res.added} 个词（重复 ${res.duplicates}）`)
  } catch (err) {
    emit('toast', 'err', err instanceof Error ? err.message : '建词本失败')
  } finally {
    adding.value = false
  }
}

/* ── 云端：上云 / 拉取 / 冲突 / 发布（P4.31）────────────────── */
function needLogin() {
  emit('toast', 'warn', '登录后才能把课程存到云端')
  void router.push({ name: 'login', query: { redirect: '/main?panel=textbook' } })
}

async function onPush(b: Textbook) {
  if (!user.isLoggedIn) return needLogin()
  syncing.value = b.id
  try {
    const res = await courses.push(b)
    if (res.ok) emit('toast', 'ok', res.created ? '已存到云端' : '已同步到云端')
    else emit('toast', 'warn', '云端已经有新版本了，点「冲突」选一边')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '上云失败')
  } finally {
    syncing.value = ''
  }
}

async function onPull(b: Textbook) {
  if (!user.isLoggedIn) return needLogin()
  if (!window.confirm('用云端的版本覆盖本机这一册？\n\n本机上的改动会丢失（想留就先导出）。')) return
  syncing.value = b.id
  try {
    await courses.pull(b)
    lessonId.value = ''
    view.value = 'books'
    emit('toast', 'ok', '已用云端版本覆盖本机')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '拉取失败')
  } finally {
    syncing.value = ''
  }
}

async function onForcePush(b: Textbook) {
  syncing.value = b.id
  try {
    await courses.push(b) // 先把冲突信息拿到 store 里
    const ok = await courses.forcePush()
    if (ok.ok) emit('toast', 'ok', '已用本机版本覆盖云端')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '覆盖失败')
  } finally {
    syncing.value = ''
  }
}

/** 一个按钮管所有同步状态：按当前状态决定下一步做什么 */
async function onSync(b: Textbook) {
  const state = syncStateOf(b)
  if (state === 'local' || state === 'dirty') return onPush(b)
  if (state === 'synced') return emit('toast', 'ok', '已经和云端一致')
  if (state === 'remoteNewer') return onPull(b)
  /* 冲突：两边都改过，谁也不能替用户决定 —— 弹三个选项（含"两边都留"） */
  conflictBook.value = b
}

/** 冲突弹窗里选：用云端覆盖本机 */
async function conflictUseRemote() {
  const b = conflictBook.value
  conflictBook.value = null
  if (b) await onPull(b)
}

/** 冲突弹窗里选：用本机覆盖云端 */
async function conflictUseLocal() {
  const b = conflictBook.value
  conflictBook.value = null
  if (b) await onForcePush(b)
}

/** 冲突弹窗里选：两边都留（本机另存成副本，原册用云端） */
async function conflictKeepBoth() {
  const b = conflictBook.value
  conflictBook.value = null
  if (!b) return
  const copy = courses.keepBoth(b)
  if (!copy) return emit('toast', 'err', '另存失败，请先导出备份再试')
  emit('toast', 'ok', `本机那版已另存为「${copy.title}」`)
  await onPull(b)
}

/** 换设备登录：把云端有、本机没有的册拉到本机 */
async function onDownload(cloudId: number) {
  syncing.value = `cloud-${cloudId}`
  try {
    const local = await courses.download(cloudId)
    emit('toast', 'ok', `已下载到本机「${local.title}」`)
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '下载失败')
  } finally {
    syncing.value = ''
  }
}

function openPublish(b: Textbook) {
  if (!user.isLoggedIn) return needLogin()
  publishTarget.value = b
  publishOpen.value = true
}

/** 新建一册空课：给一个单元一课，省得进来一片空白无从下手 */
function onNewBook() {
  const id = newLocalId()
  addBook({
    id,
    title: '未命名课程',
    titleMn: '',
    stage: '',
    volumeNo: 1,
    description: '',
    source: 'mine',
    units: [{ id: `${id}-u1`, title: '第一单元', titleMn: '', lessons: [{ id: `${id}-l1`, no: 1, title: '第 1 课', titleMn: '', words: [] }] }],
  })
  bookId.value = id
  view.value = 'edit'
  emit('toast', 'ok', '已新建一册，标题和课文都能改')
}

function openEditor(b: Textbook) {
  bookId.value = b.id
  view.value = 'edit'
}

/** 从"云端未下载"直接打开：先下到本机再进目录 */
async function openCloudBook(cloudId: number) {
  await onDownload(cloudId)
  const local = textbooks.find((b) => b.cloudId === cloudId)
  if (local) openBook(local.id)
}

onMounted(() => {
  if (!textbookCount.value) view.value = 'books'
  if (user.isLoggedIn) void courses.load()
})

/** 自动同步开关（P3）：默认关，开了之后改动停手就推 */
function onAutoSync(ev: Event) {
  const on = (ev.target as HTMLInputElement).checked
  courses.setAutoSync(on)
  emit('toast', on ? 'ok' : 'warn', on ? '已开启自动同步：编辑停手后自动上云' : '已关闭自动同步，改完手动点「同步」')
}
</script>

<template>
  <div class="tb">
    <!-- 工具条：三态共用 -->
    <div class="tb-bar">
      <div class="tb-crumb">
        <button type="button" class="tb-crumb__link" @click="goBooks"><T>教科书</T></button>
        <template v-if="book && view !== 'books'">
          <span class="tb-crumb__sep">/</span>
          <button type="button" class="tb-crumb__link" @click="goBook">{{ book.title }}</button>
        </template>
        <template v-if="lesson && view === 'lesson'">
          <span class="tb-crumb__sep">/</span>
          <span class="tb-crumb__now">{{ lesson.title }}</span>
        </template>
      </div>
      <div class="tb-bar__acts">
        <span class="tb-bar__saved" :class="{ 'is-saving': saving }">{{ savedLabel }}</span>
        <select v-model="importMode" class="tb-select" :title="importMode === 'replace' ? '整份替换' : '追加'">
          <option value="replace"><T>整份替换</T></option>
          <option value="append"><T>追加</T></option>
        </select>
        <button type="button" class="tb-btn" @click="fileInput?.click()"><T>导入课程</T></button>
        <input ref="fileInput" type="file" accept=".json,application/json" class="tb-file" @change="onFile" />
        <button type="button" class="tb-btn" @click="downloadJson"><T>导出课程</T></button>
        <button type="button" class="tb-btn tb-btn--primary" @click="onNewBook"><T>新建课程</T></button>
        <button type="button" class="tb-btn tb-btn--ghost" @click="onRestore"><T>恢复示例</T></button>
      </div>
    </div>

    <!-- ① 册列表 -->
    <template v-if="view === 'books'">
      <div class="tb-summary">
        <span><T>共</T> {{ textbookCount }} <T>册</T> · {{ lessonCount }} <T>课</T></span>
        <span class="tb-filters">
          <button
            v-for="f in FILTERS"
            :key="f.key"
            type="button"
            class="tb-chip"
            :class="{ 'is-on': filter === f.key }"
            @click="filter = f.key"
          ><T>{{ f.label }}</T></button>
        </span>
        <span v-if="user.isLoggedIn" class="tb-quota">
          <T>云端</T> {{ courses.quota.used }}/{{ courses.quota.max }}
        </span>
        <label v-if="user.isLoggedIn" class="tb-auto" :title="'改动停手 2.5 秒就自动推上云端（默认关：边写边推会把 revision 顶飞）'">
          <input type="checkbox" :checked="courses.autoSync" @change="onAutoSync" />
          <T>自动同步</T>
        </label>
      </div>

      <div v-if="!textbookCount && !cloudOnly.length" class="tb-empty">
        <p><T>还没有课程</T></p>
        <p class="tb-empty__hint"><T>「新建课程」从零编一册，或「导入课程」载入别人的课本。</T></p>
      </div>

      <div v-else class="tb-books">
        <article v-for="b in filteredBooks" :key="b.id" class="tb-book">
          <button type="button" class="tb-book__main" @click="openBook(b.id)">
            <span class="tb-book__top">
              <span class="tb-book__stage">{{ b.stage ?? '未标学段' }}<template v-if="b.volumeNo"> · {{ b.volumeNo }}</template></span>
              <span class="tb-badge" :class="'tb-badge--' + STATE_TONE[syncStateOf(b)]">
                {{ STATE_LABEL[syncStateOf(b)] }}
              </span>
            </span>
            <span class="tb-book__title">{{ b.title }}</span>
            <span class="tb-book__mn"><MnColumns :text="b.titleMn" /></span>
            <span class="tb-book__meta">
              {{ b.units.length }} <T>单元</T> ·
              {{ b.units.reduce((n, u) => n + u.lessons.length, 0) }} <T>课</T> ·
              <T>学完</T> {{ doneCount(b) }}
              <template v-if="b.source === 'favorite'"> · <T>收藏来的</T></template>
            </span>
          </button>
          <div class="tb-book__ops">
            <button type="button" class="tb-mini" @click="openEditor(b)"><T>编辑</T></button>
            <button
              type="button"
              class="tb-mini"
              :disabled="syncing === b.id"
              :title="syncStateOf(b) === 'local' ? '存到云端（换设备也能用）' : '和云端对齐'"
              @click="onSync(b)"
            >
              {{ syncing === b.id ? '…' : syncStateOf(b) === 'local' ? '上云' : syncStateOf(b) === 'remoteNewer' ? '拉取' : syncStateOf(b) === 'conflict' ? '处理冲突' : '同步' }}
            </button>
            <button type="button" class="tb-mini" @click="openPublish(b)"><T>公开 / 分享</T></button>
            <button v-if="b.cloudId" type="button" class="tb-mini tb-mini--ghost" title="解除与云端的关联（本机这份保留）" @click="detachCloud(b.id)"><T>解绑</T></button>
            <button type="button" class="tb-mini tb-mini--danger" :title="'删除本机课程'" @click="onRemove(b)"><T>删除</T></button>
          </div>
        </article>

        <!-- 云端有、本机没下载：换设备登录时在这里 -->
        <article v-for="c in cloudOnly" :key="'cloud-' + c.id" class="tb-book tb-book--cloud">
          <div class="tb-book__main">
            <span class="tb-book__top">
              <span class="tb-book__stage">{{ c.stage || '未标学段' }}<template v-if="c.volumeNo"> · {{ c.volumeNo }}</template></span>
              <span class="tb-badge tb-badge--info">仅云端</span>
            </span>
            <span class="tb-book__title">{{ c.title }}</span>
            <span class="tb-book__mn"><MnColumns :text="c.titleMn" /></span>
            <span class="tb-book__meta">{{ c.lessonCount }} <T>课</T> · {{ c.wordCount }} <T>词</T></span>
          </div>
          <div class="tb-book__ops">
            <button type="button" class="tb-mini" :disabled="syncing === 'cloud-' + c.id" @click="openCloudBook(c.id)">
              {{ syncing === 'cloud-' + c.id ? '下载中…' : '下载到本机' }}
            </button>
          </div>
        </article>
      </div>
    </template>

    <!-- ② 单元 / 课文目录 -->
    <template v-else-if="view === 'book' && book">
      <div class="tb-dirbar">
        <span class="tb-dirbar__meta">
          {{ book.units.length }} <T>单元</T> ·
          {{ book.units.reduce((n, u) => n + u.lessons.length, 0) }} <T>课</T> ·
          <T>学完</T> {{ doneCount(book) }}
        </span>
        <span class="tb-dirbar__ops">
          <button type="button" class="tb-btn" :disabled="adding" @click="addBookToWordbook(book)">
            <T>{{ adding ? '正在建词本…' : '全册加入词本' }}</T>
          </button>
          <button type="button" class="tb-btn tb-btn--ghost" @click="openEditor(book)"><T>编辑课程</T></button>
        </span>
      </div>
      <div class="tb-dir">
        <section v-for="u in book.units" :key="u.id" class="tb-unit">
          <h3 class="tb-unit__title">
            {{ u.title }}
            <span v-if="u.titleMn" class="tb-unit__mn"><MnColumns :text="u.titleMn" /></span>
          </h3>
          <div class="tb-lessons">
            <button
              v-for="l in u.lessons"
              :key="l.id"
              type="button"
              class="tb-lesson"
              @click="openLesson(l.id)"
            >
              <span class="tb-lesson__no">{{ l.no }}</span>
              <span class="tb-lesson__title">{{ l.title }}</span>
              <span class="tb-lesson__mn"><MnColumns :text="l.titleMn" /></span>
              <span class="tb-lesson__count">
                <template v-if="isDone(book, l.id)">✓ </template>{{ l.words.length }} <T>词</T>
              </span>
            </button>
          </div>
        </section>
      </div>
    </template>

    <!-- ③ 课文详情 -->
    <template v-else-if="view === 'lesson' && book && lesson">
      <div class="tb-detail">
        <header class="tb-detail__head">
          <div>
            <h3 class="tb-detail__title">{{ lesson.title }}</h3>
            <p class="tb-detail__mn"><MnColumns :text="lesson.titleMn" /></p>
          </div>
          <div class="tb-detail__acts">
            <button type="button" class="tb-btn" @click="openEditor(book)">
              <T>编辑这一课</T>
            </button>
            <button
              type="button"
              class="tb-btn"
              :class="{ 'tb-btn--done': isDone(book, lesson.id) }"
              @click="onToggleDone"
            >
              {{ isDone(book, lesson.id) ? '已学完 ✓' : '标记学完' }}
            </button>
            <button
              type="button"
              class="tb-btn tb-btn--primary"
              :disabled="adding"
              @click="addLessonToWordbook(book, lesson)"
            >
              {{ adding ? '加入中…' : '加入词本' }}
            </button>
          </div>
        </header>

        <div class="tb-tabs">
          <button
            v-for="t in tabs"
            :key="t.id"
            type="button"
            :class="{ 'is-active': tab === t.id }"
            @click="tab = t.id"
          >
            <T :k="t.label" />
          </button>
        </div>

        <!-- 视频：地址白名单在渲染时再校验一次（这一课可能是收藏/导入来的） -->
        <div v-if="tab === 'video'" class="tb-videos">
          <p v-if="!lesson.videos?.length" class="tb-empty__hint"><T>这一课还没有视频。</T></p>
          <LessonVideo v-for="(v, i) in lesson.videos" :key="i" :video="v" />
        </div>

        <!-- 讲解：先讲清规则，再去看字母和词 -->
        <div v-else-if="tab === 'notes'" class="tb-notes">
          <section v-for="(n, i) in lesson.notes" :key="i" class="tb-note">
            <h4 class="tb-note__title">{{ n.title }}</h4>
            <p v-for="(line, j) in n.body" :key="j" class="tb-note__line"><MnText :text="line" /></p>
            <div v-if="n.chars?.length" class="tb-note__chars">
              <span v-for="(c, k) in n.chars" :key="k" class="tb-note__char"><MnText :text="c" /></span>
            </div>
          </section>
        </div>

        <!-- 代码：原样显示 + 一键复制（空格与缩进不动） -->
        <div v-else-if="tab === 'code'" class="tb-codes">
          <CodeBlock v-for="(c, i) in lesson.codes" :key="i" :block="c" />
        </div>

        <!-- 字母：原形 + 转写 + 例词，例词下面标出这个词示范的是哪个词位 -->
        <div v-else-if="tab === 'letters'" class="tb-letters">
          <!-- 这段是课程内容说明（和「讲解」里的中文叙述同类），不走界面文案表 -->
          <p class="tb-letters__hint">
            共 {{ lesson.letters?.length ?? 0 }} 个原形 ·
            词首、词中、词尾的形态由字体按上下文自动整形，这里只标出例词示范的位置。
          </p>
          <div class="tb-letters__grid">
            <article v-for="(x, i) in lesson.letters" :key="i" class="tb-letter">
              <span v-if="x.group" class="tb-letter__group">{{ x.group }}</span>
              <div class="tb-letter__head">
                <span class="tb-letter__char"><MnText :text="x.char" /></span>
                <span class="tb-letter__name">
                  <b>{{ x.name }}</b>
                  <em v-if="x.reading">{{ x.reading }}</em>
                </span>
              </div>
              <ul v-if="x.examples?.length" class="tb-letter__ex">
                <li v-for="(e, j) in x.examples" :key="j">
                  <span class="tb-letter__word"><MnText :text="e.text" /></span>
                  <span class="tb-letter__mean">{{ e.meaning }}</span>
                  <span v-if="e.phonetic" class="tb-letter__ph">{{ e.phonetic }}</span>
                  <span class="tb-letter__pos">{{ posLabel(x.char, e.text) }}</span>
                </li>
              </ul>
              <p v-if="x.note" class="tb-letter__note"><MnText :text="x.note" /></p>
            </article>
          </div>
        </div>

        <div v-else-if="tab === 'words'" class="tb-words">
          <div v-if="!lesson.words.length" class="tb-empty__hint"><T>这一课还没有词表。</T></div>
          <div v-for="(w, i) in lesson.words" :key="i" class="tb-word">
            <span class="tb-word__mn"><MnText :text="w.text" /></span>
            <span class="tb-word__info">
              <b>{{ w.meaning }}</b>
              <em v-if="w.phonetic">{{ w.phonetic }}</em>
              <span v-if="w.pos" class="tb-word__pos">{{ w.pos }}</span>
            </span>
          </div>
        </div>

        <div v-else class="tb-text">
          <p v-if="!lesson.textMn" class="tb-empty__hint"><T>这一课还没有课文正文。</T></p>
          <p v-else class="tb-text__mn"><MnText :text="lesson.textMn" /></p>
        </div>
      </div>
    </template>

    <!-- ④ 编辑（册 → 单元 → 课） -->
    <template v-else-if="view === 'edit' && book">
      <div class="tb-editbar">
        <span class="tb-bar__saved" :class="{ 'is-saving': saving }">{{ savedLabel }}</span>
        <span class="tb-editbar__ops">
          <button type="button" class="tb-btn" @click="goBook"><T>完成编辑</T></button>
          <button type="button" class="tb-btn" :disabled="syncing === book.id" @click="onSync(book)">
            {{ syncStateOf(book) === 'local' ? '存到云端' : '同步到云端' }}
          </button>
          <button type="button" class="tb-btn tb-btn--ghost" @click="openPublish(book)"><T>公开 / 分享</T></button>
        </span>
      </div>
      <CourseEditor :book="book" @toast="(kind, text) => emit('toast', kind, text)" />
    </template>

    <!-- 冲突：三选一（P3 加了"两边都留"，不再用 confirm 硬让人二选一） -->
    <div v-if="conflictBook" class="tb-cf-mask" @click.self="conflictBook = null">
      <div class="tb-cf" role="dialog" aria-modal="true">
        <header class="tb-cf__head">
          <h3 class="tb-cf__title"><T>两边都改过了</T></h3>
          <p class="tb-cf__sub">{{ conflictBook.title }}</p>
        </header>
        <p class="tb-cf__tip"><T>本机改过、云端也改过，程序不替你决定。选一个，或者两边都留着慢慢比。</T></p>
        <div class="tb-cf__ops">
          <button type="button" class="tb-btn" @click="conflictUseRemote"><T>用云端覆盖本机</T></button>
          <button type="button" class="tb-btn" @click="conflictUseLocal"><T>用本机覆盖云端</T></button>
          <button type="button" class="tb-btn tb-btn--primary" @click="conflictKeepBoth"><T>两边都留</T></button>
        </div>
        <p class="tb-cf__hint"><T>「两边都留」会把本机这版另存成一册新的，原册用云端版本。</T></p>
      </div>
    </div>

    <CoursePublishModal
      :open="publishOpen"
      :book="publishTarget"
      @close="publishOpen = false"
      @toast="(kind, text) => emit('toast', kind, text)"
    />
  </div>
</template>

<style scoped>
.tb { display: flex; flex-direction: column; gap: 0.75rem; min-height: 260px; padding: 0.5rem 0; }
.tb-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; }
.tb-crumb { display: flex; align-items: center; gap: 0.35rem; font-size: 0.8rem; color: var(--read-muted, #6b7d8f); flex-wrap: wrap; }.tb-crumb__link { background: none; border: 0; padding: 0; color: var(--read-accent, #3b8a04); cursor: pointer; font-size: inherit; }
.tb-crumb__link:hover { text-decoration: underline; }
.tb-crumb__sep { opacity: 0.5; }
.tb-crumb__now { color: var(--read-text, inherit); }
.tb-bar__acts { display: flex; align-items: center; gap: 0.35rem; flex-wrap: wrap; }
.tb-bar__saved { font-size: 0.7rem; color: #6a9c3a; white-space: nowrap; }
.tb-bar__saved.is-saving { color: #93a4b4; }
.tb-btn { border: 1px solid var(--read-line, #dbe4ee); background: var(--read-panel, #fff); color: var(--read-text, #24313d); border-radius: 8px; padding: 0.35rem 0.7rem; font-size: 0.78rem; cursor: pointer; }
.tb-btn:hover:not(:disabled) { border-color: var(--read-accent, #3b8a04); }
.tb-btn:disabled { opacity: 0.5; cursor: default; }
.tb-btn--ghost { opacity: 0.7; }
.tb-btn--primary { background: var(--read-accent, #3b8a04); border-color: var(--read-accent, #3b8a04); color: #fff; }
.tb-select { border: 1px solid var(--read-line, #dbe4ee); background: var(--read-panel, #fff); color: var(--read-text, #24313d); border-radius: 8px; padding: 0.3rem 0.4rem; font-size: 0.75rem; }
.tb-file { display: none; }
.tb-summary { font-size: 0.78rem; color: var(--read-muted, #6b7d8f); }
.tb-empty { padding: 2.5rem 1rem; text-align: center; color: var(--read-muted, #6b7d8f); }
.tb-empty__hint { font-size: 0.75rem; opacity: 0.8; }
.tb-books { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 0.75rem; }
.tb-book { position: relative; border: 1px solid var(--read-line, #dbe4ee); border-radius: 12px; overflow: hidden; background: var(--read-panel, #fff); }
.tb-book__main { display: flex; flex-direction: column; gap: 0.35rem; width: 100%; text-align: left; border: 0; background: none; padding: 0.9rem; cursor: pointer; color: var(--read-text, #24313d); }
.tb-book__main:hover { background: color-mix(in srgb, var(--read-accent, #3b8a04) 6%, transparent); }
.tb-book__stage { font-size: 0.68rem; color: var(--read-muted, #6b7d8f); }
.tb-book__title { font-size: 0.95rem; font-weight: 500; }
.tb-book__mn { font-size: 0.85rem; color: var(--read-accent, #3b8a04); line-height: 1.5; max-height: 5rem; overflow: hidden; }
.tb-book__meta { font-size: 0.72rem; color: var(--read-muted, #6b7d8f); }
.tb-book__del { position: absolute; top: 0.4rem; right: 0.4rem; border: 0; background: none; color: var(--read-muted, #9aa7b4); font-size: 1.1rem; cursor: pointer; line-height: 1; }
.tb-book__del:hover { color: #c0392b; }
.tb-dir { display: flex; flex-direction: column; gap: 1.1rem; }
.tb-unit__title { font-size: 0.9rem; font-weight: 500; margin: 0 0 0.5rem; display: flex; align-items: center; gap: 0.5rem; }
.tb-unit__mn { font-size: 0.8rem; color: var(--read-accent, #3b8a04); }
.tb-lessons { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 0.5rem; }
.tb-lesson { display: grid; grid-template-columns: auto 1fr auto; grid-template-areas: 'no title count' 'no mn mn'; gap: 0.1rem 0.5rem; text-align: left; border: 1px solid var(--read-line, #dbe4ee); border-radius: 10px; padding: 0.55rem 0.7rem; background: var(--read-panel, #fff); cursor: pointer; color: var(--read-text, #24313d); }
.tb-lesson:hover { border-color: var(--read-accent, #3b8a04); }
.tb-lesson__no { grid-area: no; font-size: 0.9rem; font-weight: 500; color: var(--read-accent, #3b8a04); align-self: center; }
.tb-lesson__title { grid-area: title; font-size: 0.82rem; }
.tb-lesson__mn { grid-area: mn; font-size: 0.72rem; color: var(--read-accent, #3b8a04); }
.tb-lesson__count { grid-area: count; font-size: 0.68rem; color: var(--read-muted, #6b7d8f); }
.tb-detail { display: flex; flex-direction: column; gap: 0.7rem; }
.tb-detail__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; }
.tb-detail__title { font-size: 1rem; font-weight: 500; margin: 0; }
.tb-detail__mn { margin: 0.3rem 0 0; font-size: 0.72rem; line-height: 1.15; color: var(--read-accent, #3b8a04); }
.tb-tabs { display: flex; gap: 0.4rem; border-bottom: 1px solid var(--read-line, #dbe4ee); }
.tb-tabs button { border: 0; background: none; padding: 0.4rem 0.8rem; cursor: pointer; color: var(--read-muted, #6b7d8f); font-size: 0.8rem; }
.tb-tabs button.is-active { color: var(--read-accent, #3b8a04); border-bottom: 2px solid var(--read-accent, #3b8a04); }
.tb-words { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 0.5rem; }
.tb-word { display: flex; align-items: center; gap: 0.7rem; border: 1px solid var(--read-line, #dbe4ee); border-radius: 10px; padding: 0.5rem 0.7rem; background: var(--read-panel, #fff); }
.tb-word__mn { font-size: 1rem; color: var(--read-accent, #3b8a04); min-width: 3rem; }
.tb-word__info { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.3rem; font-size: 0.78rem; }
.tb-word__info b { font-weight: 500; }
.tb-word__info em { font-style: normal; color: var(--read-muted, #6b7d8f); font-size: 0.7rem; }
.tb-word__pos { font-size: 0.65rem; border: 1px solid var(--read-line, #dbe4ee); border-radius: 6px; padding: 0 0.3rem; color: var(--read-muted, #6b7d8f); }
.tb-text { padding: 0.5rem 0; }
.tb-text__mn { font-size: 1.15rem; line-height: 1.7; color: var(--read-accent, #3b8a04); }

/* ── 讲解 ─────────────────────────────────────────────────────── */
.tb-notes { display: flex; flex-direction: column; gap: 0.7rem; }
/* 视频单列、限宽：16:9 的播放器铺满整个面板会把讲解挤到屏幕外 */
.tb-videos { display: flex; flex-direction: column; gap: 1rem; max-width: 46rem; }
.tb-codes { display: flex; flex-direction: column; gap: 0.7rem; }
.tb-note {
  border: 1px solid var(--read-line, #dbe4ee);
  border-radius: 10px;
  background: var(--read-panel, #fff);
  padding: 0.7rem 0.85rem;
}
.tb-note__title { margin: 0 0 0.35rem; font-size: 0.86rem; font-weight: 600; color: var(--read-text, #24313d); }
.tb-note__line { margin: 0.22rem 0; font-size: 0.8rem; line-height: 1.75; color: var(--read-text, #24313d); }
.tb-note__chars { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 0.35rem; margin-top: 0.6rem; }
.tb-note__char {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 2.1rem;
  padding: 0.3rem 0.2rem;
  border: 1px dashed var(--read-line, #dbe4ee);
  border-radius: 8px;
  font-size: 1.3rem;
  line-height: 1;
  color: var(--read-accent, #3b8a04);
}

/* ── 字母表 ───────────────────────────────────────────────────── */
.tb-letters { display: flex; flex-direction: column; gap: 0.55rem; }
.tb-letters__hint { margin: 0; font-size: 0.72rem; line-height: 1.6; color: var(--read-muted, #6b7d8f); }
.tb-letters__grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(158px, 1fr)); gap: 0.5rem; }
.tb-letter {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  border: 1px solid var(--read-line, #dbe4ee);
  border-radius: 10px;
  background: var(--read-panel, #fff);
  padding: 0.55rem 0.6rem;
}
.tb-letter__head { display: flex; align-items: flex-start; gap: 0.45rem; padding-right: 2.7rem; }
.tb-letter__char { flex: 0 0 auto; font-size: 1.7rem; line-height: 1; color: var(--read-accent, #3b8a04); }
.tb-letter__name { display: flex; flex-direction: column; gap: 0.1rem; min-width: 0; font-size: 0.78rem; }
.tb-letter__name b { font-weight: 600; line-height: 1; }
.tb-letter__name em { font-style: normal; font-size: 0.66rem; line-height: 1.4; color: var(--read-muted, #6b7d8f); }
/* 分组标签贴右上角：放进 flex 行里会把"发音说明"挤成一字一行 */
.tb-letter__group {
  position: absolute;
  top: 0.45rem;
  right: 0.45rem;
  font-size: 0.6rem;
  padding: 0 0.25rem;
  border: 1px solid var(--read-line, #dbe4ee);
  border-radius: 5px;
  color: var(--read-muted, #6b7d8f);
  white-space: nowrap;
}
.tb-letter__ex { list-style: none; margin: auto 0 0; padding: 0; display: flex; flex-direction: column; gap: 0.2rem; }
.tb-letter__ex li { display: flex; align-items: baseline; gap: 0.3rem; flex-wrap: wrap; font-size: 0.72rem; }
.tb-letter__word { font-size: 0.95rem; line-height: 1.2; color: var(--read-accent, #3b8a04); }
.tb-letter__mean { font-weight: 500; }
.tb-letter__ph { font-size: 0.64rem; color: var(--read-muted, #6b7d8f); }
.tb-letter__pos {
  font-size: 0.6rem;
  padding: 0 0.22rem;
  border-radius: 4px;
  background: color-mix(in srgb, var(--read-accent, #3b8a04) 12%, transparent);
  color: var(--read-accent, #3b8a04);
}
.tb-letter__note { margin: 0.1rem 0 0; font-size: 0.66rem; line-height: 1.5; color: var(--read-muted, #6b7d8f); }

/* ── 云端课程 / 书架（P4.31）──────────────────────────────────── */
.tb-summary { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
.tb-filters { display: flex; gap: 0.25rem; }
.tb-chip {
  border: 1px solid var(--read-line, #dbe4ee);
  background: var(--read-panel, #fff);
  color: var(--read-muted, #6b7d8f);
  border-radius: 999px;
  padding: 0.16rem 0.55rem;
  font-size: 0.7rem;
  cursor: pointer;
}
.tb-chip.is-on { color: var(--read-accent, #3b8a04); border-color: var(--read-accent, #3b8a04); }
.tb-quota { margin-left: auto; font-size: 0.68rem; color: var(--read-muted, #6b7d8f); }

.tb-book__top { display: flex; align-items: center; justify-content: space-between; gap: 0.4rem; }
.tb-badge {
  font-size: 0.6rem;
  padding: 0.06rem 0.34rem;
  border-radius: 999px;
  border: 1px solid var(--read-line, #dbe4ee);
  color: var(--read-muted, #6b7d8f);
  white-space: nowrap;
}
.tb-badge--ok { color: #2f7d32; border-color: #b7d9b8; background: #eef7ee; }
.tb-badge--warn { color: #8a6d00; border-color: #ecd9a3; background: #fdf6e3; }
.tb-badge--info { color: #1d5c9e; border-color: #b9d3ee; background: #eef5fc; }
.tb-badge--err { color: #a33a2f; border-color: #eec2bc; background: #fdeeec; }

.tb-book__ops {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
  padding: 0 0.6rem 0.6rem;
  border-top: 1px dashed var(--read-line, #dbe4ee);
  margin-top: -0.1rem;
  padding-top: 0.45rem;
}
.tb-mini {
  border: 1px solid var(--read-line, #dbe4ee);
  background: var(--read-panel, #fff);
  color: var(--read-text, #24313d);
  border-radius: 6px;
  padding: 0.16rem 0.42rem;
  font-size: 0.68rem;
  cursor: pointer;
}
.tb-mini:hover:not(:disabled) { border-color: var(--read-accent, #3b8a04); color: var(--read-accent, #3b8a04); }
.tb-mini:disabled { opacity: 0.5; cursor: default; }
.tb-mini--ghost { opacity: 0.7; }
.tb-mini--danger { color: #b4443a; }
.tb-book--cloud { border-style: dashed; }
.tb-book--cloud .tb-book__main { cursor: default; }

.tb-detail__acts { display: flex; gap: 0.3rem; flex-wrap: wrap; justify-content: flex-end; }
.tb-btn--done { border-color: var(--read-accent, #3b8a04); color: var(--read-accent, #3b8a04); }

.tb-editbar { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap; }
.tb-editbar__ops { display: flex; gap: 0.3rem; flex-wrap: wrap; }

/* 自动同步开关（P3）：和配额并排，做得像"设置"而不是主按钮 */
.tb-auto { display: inline-flex; align-items: center; gap: 0.25rem; font-size: 0.7rem; color: var(--read-muted, #6b7d8f); cursor: pointer; }
.tb-auto input { width: 0.82rem; height: 0.82rem; accent-color: var(--read-accent, #3b8a04); cursor: pointer; }

/* 冲突弹窗 */
.tb-cf-mask {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: rgb(20 32 44 / 0.32);
  backdrop-filter: blur(2px);
}
.tb-cf {
  width: min(30rem, 100%);
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding: 1.05rem 1.15rem 1.15rem;
  background: var(--read-panel, #fff);
  border-radius: 16px;
  box-shadow: 0 18px 48px rgb(24 44 68 / 0.18);
}
.tb-cf__head { display: flex; flex-direction: column; gap: 0.1rem; }
.tb-cf__title { margin: 0; font-size: 0.98rem; font-weight: 500; }
.tb-cf__sub { margin: 0; font-size: 0.74rem; color: var(--read-muted, #6b7d8f); }
.tb-cf__tip { margin: 0; font-size: 0.78rem; line-height: 1.6; }
.tb-cf__ops { display: flex; gap: 0.4rem; flex-wrap: wrap; }
.tb-cf__hint { margin: 0; font-size: 0.7rem; color: var(--read-muted, #6b7d8f); line-height: 1.55; }

/* 册目录上方的操作条（整册成词本 / 编辑课程） */
.tb-dirbar { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap; }
.tb-dirbar__meta { font-size: 0.72rem; color: var(--read-muted, #6b7d8f); }
.tb-dirbar__ops { display: flex; gap: 0.3rem; flex-wrap: wrap; }
</style>
