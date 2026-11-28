<script setup lang="ts">
/**
 * 笔记本编辑器（P4.20）。
 *
 * 一页 = 一串 block。每块自己编辑、自己保存（整页 PATCH 全量提交，800ms 防抖）。
 *
 * 几个刻意的取舍：
 *   · **不用富文本编辑器**：笔记里最重要的是"横竖方向、图片、录音、手写"这四样，
 *     富文本的选区间格式对它们没有帮助，反而会让导出变复杂。
 *     正文就是纯文本 + 内联方向标记（@//shu/#），所见即所得。
 *   · **整页提交**：块级增删不需要额外接口，冲突按"最后写入者胜"。
 *     个人笔记场景够用；真要做多人协作得换 CRDT，那是另一个量级的事。
 *   · **附件先上传再引用**：图片/录音先 POST 拿 assetId，块里只存 id。
 *     这样同一张图能被多个块引用，删块也不会误删文件（要单独删附件）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ApiError } from '@/api/client'
import * as nbApi from '@/api/notebooks'
import type { HandStroke, Notebook, NotebookAsset, NotebookBlock, NotebookDetail, NotebookPage } from '@/types'
import PenCanvas from '@/components/PenCanvas.vue'
import AudioRecorder from '@/components/AudioRecorder.vue'
import DirText from '@/components/DirText.vue'
import { hasDirMarkup } from '@/utils/dirMarkup'
import { assetUrl, fileToImageDataUrl, releaseAssets } from '@/utils/notebookAssets'
import T from '@/components/T.vue'

const props = defineProps<{
  notebookId: number
  /** 解锁令牌（父组件缓存，切页/切本不用重输密码） */
  unlockToken: string | null
  vip: boolean
}>()

/* 锁住的按钮只说"暂未开放" —— 前台任何页面都不出现 VIP / 会员标注 */
const lockMsg = (what: string) => `${what}暂未开放`

const emit = defineEmits<{
  (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void
  (e: 'back'): void
  (e: 'changed'): void
  (e: 'unlocked', token: string): void
}>()

/** 编辑用的块结构：字段都写成可选，模板里就不用到处收窄联合类型 */
interface DraftBlock {
  id: string
  type: 'text' | 'heading' | 'quote' | 'divider' | 'image' | 'audio' | 'hand'
  text?: string
  dir?: 'h' | 'v'
  level?: number
  assetId?: number
  caption?: string
  w?: number
  title?: string
  h?: number
  bg?: 'plain' | 'grid' | 'line'
  strokes?: HandStroke[]
}

/* ── 数据 ── */
const detail = ref<NotebookDetail | null>(null)
const pages = ref<NotebookPage[]>([])
const assets = ref<NotebookAsset[]>([])
const activePageId = ref<number | null>(null)
const blocks = ref<DraftBlock[]>([])
const pageTitle = ref('')
const loading = ref(false)
const loadError = ref('')

const saveState = ref<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>('idle')
const saveError = ref('')
let saveTimer: number | null = null
let suppressWatch = false

/* ── 附件 URL（blob 缓存） ── */
const urls = reactive<Record<number, string>>({})
async function loadUrls() {
  for (const a of assets.value) {
    if (urls[a.id]) continue
    urls[a.id] = await assetUrl(a.id, undefined, props.unlockToken ?? undefined)
  }
}

/* ── 画笔工具 ── */
const penColor = ref('#22303c')
const penSize = ref(4)
const penTool = ref<'pen' | 'eraser'>('pen')
const penOnly = ref(false)
const penBg = ref<'plain' | 'grid' | 'line'>('grid')
const PEN_COLORS = ['#22303c', '#e03131', '#1e66cc', '#2f9e44', '#f08c00']

/* ── 录音 / 上传 ── */
const recorderOpen = ref(false)
const uploading = ref(false)
const imageInput = ref<HTMLInputElement | null>(null)
const audioInput = ref<HTMLInputElement | null>(null)

/* ── 分享 / 加密 / 导出 ── */
const sideOpen = ref(false)
const shareCode = ref('')
const busy = ref(false)
const lockPassword = ref('')
const lockHint = ref('')
const unlockPassword = ref('')
const publishing = ref(false)

const notebook = computed<Notebook | null>(() => detail.value?.notebook ?? null)
const isLocked = computed(() => Boolean(notebook.value?.locked) && !detail.value?.unlocked)
const activePage = computed(() => pages.value.find((p) => p.id === activePageId.value) ?? null)

const exportFormats = [
  { id: 'pdf', label: 'PDF（打印）', note: '在打印对话框里选「另存为 PDF」' },
  { id: 'docx', label: 'Word', note: '继续在 Word / WPS 里排版' },
  { id: 'md', label: 'Markdown', note: '纯文本，能进 Obsidian / git' },
  { id: 'html', label: 'HTML', note: '单文件，双击就能看' },
  { id: 'zip', label: 'Markdown + 附件', note: '打包图片和录音' },
  { id: 'json', label: 'JSON 备份', note: '能再导回来，含附件' },
] as const

/* ── 载入 ── */
async function load(keepPage = true) {
  loading.value = true
  loadError.value = ''
  try {
    const res = await nbApi.getNotebook(props.notebookId, props.unlockToken)
    detail.value = res
    pages.value = res.pages
    assets.value = res.assets
    shareCode.value = res.notebook.shareCode
    await loadUrls()
    const target = keepPage && activePageId.value && res.pages.some((p) => p.id === activePageId.value)
      ? activePageId.value
      : res.pages[0]?.id ?? null
    selectPage(target)
  } catch (err) {
    loadError.value = err instanceof ApiError ? err.message : '笔记本加载失败'
  } finally {
    loading.value = false
  }
}

function selectPage(id: number | null) {
  if (saveState.value === 'dirty' || saveState.value === 'saving') void saveNow()
  activePageId.value = id
  const page = pages.value.find((p) => p.id === id)
  suppressWatch = true
  blocks.value = (page?.blocks ?? []).map((b) => ({ ...(b as DraftBlock) }))
  pageTitle.value = page?.title ?? ''
  saveState.value = 'idle'
  nextTick(() => {
    suppressWatch = false
    growAll()
  })
}

onMounted(() => {
  void load(false)
})

watch(
  () => props.notebookId,
  () => {
    activePageId.value = null
    void load(false)
  }
)

onBeforeUnmount(() => {
  if (saveTimer) window.clearTimeout(saveTimer)
  if (saveState.value === 'dirty') void saveNow()
  releaseAssets()
})

/* ── 自动保存 ── */
watch(
  [blocks, pageTitle],
  () => {
    if (suppressWatch) return
    saveState.value = 'dirty'
    if (saveTimer) window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => void saveNow(), 800)
  },
  { deep: true }
)

async function saveNow() {
  const page = activePage.value
  if (!page) return
  if (saveTimer) {
    window.clearTimeout(saveTimer)
    saveTimer = null
  }
  saveState.value = 'saving'
  saveError.value = ''
  try {
    const res = await nbApi.saveNotebookPage(
      props.notebookId,
      page.id,
      { title: pageTitle.value, blocks: blocks.value as unknown as NotebookBlock[] },
      props.unlockToken
    )
    // 用服务端清洗后的结果回填（它可能丢了空块、夹紧了数值），但**不要**覆盖用户正在编辑的块顺序
    const idx = pages.value.findIndex((p) => p.id === page.id)
    if (idx >= 0) pages.value[idx] = res.page
    if (res.notebook) detail.value = detail.value ? { ...detail.value, notebook: res.notebook } : detail.value
    saveState.value = 'saved'
    emit('changed')
  } catch (err) {
    saveState.value = 'error'
    saveError.value = err instanceof ApiError ? err.message : '保存失败'
  }
}

const saveLabel = computed(() => {
  if (saveState.value === 'saving') return '保存中…'
  if (saveState.value === 'saved') return '已保存'
  if (saveState.value === 'error') return saveError.value || '保存失败'
  if (saveState.value === 'dirty') return '未保存'
  return ''
})

/* ── 块的增删改 ── */
const uid = () => Math.random().toString(36).slice(2, 10)

function addBlock(type: DraftBlock['type']) {
  const block: DraftBlock = { id: uid(), type }
  if (type === 'text' || type === 'quote') block.text = ''
  if (type === 'heading') {
    block.text = ''
    block.level = 2
  }
  if (type === 'hand') {
    block.w = 1000
    block.h = 620
    block.bg = penBg.value
    block.strokes = []
  }
  blocks.value.push(block)
  nextTick(growAll)
}

function removeBlock(id: string) {
  blocks.value = blocks.value.filter((b) => b.id !== id)
}

function moveBlock(id: string, delta: number) {
  const i = blocks.value.findIndex((b) => b.id === id)
  const j = i + delta
  if (i < 0 || j < 0 || j >= blocks.value.length) return
  const next = [...blocks.value]
  const a = next[i]
  const b = next[j]
  // 严格索引检查下 a/b 是 `T | undefined`；上面已经卡过边界，这里再守一道
  if (!a || !b) return
  next[i] = b
  next[j] = a
  blocks.value = next
}

/** 在光标处插入方向标记（text 块的工具条按钮用） */
function insertMarker(block: DraftBlock, marker: string, ev: Event) {
  // 按钮的 target 是按钮自己，textarea 得从同一个块里找
  const el = (ev.currentTarget as HTMLElement | null)?.closest('.nbe__block')?.querySelector('textarea') ?? null
  const text = block.text ?? ''
  if (!el) {
    block.text = `${text}${text && !text.endsWith('\n') ? '\n' : ''}${marker}`
    return
  }
  const start = el.selectionStart ?? text.length
  const end = el.selectionEnd ?? start
  const before = text.slice(0, start)
  const after = text.slice(end)
  const pad = before && !before.endsWith('\n') ? '\n' : ''
  block.text = `${before}${pad}${marker}` + (after ? (after.startsWith('\n') ? '' : '\n') + after : '')
  nextTick(() => {
    el.focus()
    const pos = (before + pad + marker).length
    el.setSelectionRange(pos, pos)
    grow(el)
  })
}

/** textarea 自动长高（CSS 的 field-sizing 还没全面支持） */
function grow(el: EventTarget | null) {
  const ta = el as HTMLTextAreaElement | null
  if (!ta || ta.tagName !== 'TEXTAREA') return
  ta.style.height = 'auto'
  ta.style.height = `${Math.min(1200, ta.scrollHeight + 2)}px`
}

function growAll() {
  document.querySelectorAll<HTMLTextAreaElement>('.nbe textarea').forEach(grow)
}

/* ── 图片 / 录音 ── */
async function onImagesPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length) return
  if (!props.vip) {
    emit('toast', 'warn', lockMsg('图片'))
    return
  }
  uploading.value = true
  try {
    for (const file of files) {
      const { dataUrl, width, height } = await fileToImageDataUrl(file)
      const res = await nbApi.uploadNotebookAsset(props.notebookId, {
        kind: 'image',
        dataUrl,
        name: file.name,
        width,
        height,
      })
      assets.value.push(res.asset)
      urls[res.asset.id] = await assetUrl(res.asset.id, undefined, props.unlockToken ?? undefined)
      blocks.value.push({ id: uid(), type: 'image', assetId: res.asset.id, caption: '', w: 100 })
    }
    emit('toast', 'ok', `${files.length} 张图片已插入`)
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '图片上传失败')
  } finally {
    uploading.value = false
  }
}

async function onAudioPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!props.vip) {
    emit('toast', 'warn', lockMsg('音频'))
    return
  }
  uploading.value = true
  try {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(new Error('读不了这个文件'))
      reader.readAsDataURL(file)
    })
    // 时长要读一次元数据，拿不到就记 0（不影响播放）
    const duration = await audioDuration(dataUrl).catch(() => 0)
    const res = await nbApi.uploadNotebookAsset(props.notebookId, {
      kind: 'audio',
      dataUrl,
      name: file.name,
      duration,
    })
    assets.value.push(res.asset)
    urls[res.asset.id] = await assetUrl(res.asset.id, undefined, props.unlockToken ?? undefined)
    blocks.value.push({ id: uid(), type: 'audio', assetId: res.asset.id, title: file.name })
    emit('toast', 'ok', '音频已插入')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '音频上传失败')
  } finally {
    uploading.value = false
  }
}

function audioDuration(src: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const audio = document.createElement('audio')
    audio.preload = 'metadata'
    audio.onloadedmetadata = () => resolve(Number.isFinite(audio.duration) ? audio.duration : 0)
    audio.onerror = () => reject(new Error('bad audio'))
    audio.src = src
  })
}

async function onRecorded(payload: { blob: Blob; duration: number; mime: string }) {
  if (!props.vip) {
    emit('toast', 'warn', lockMsg('录音'))
    return
  }
  uploading.value = true
  try {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(new Error('读不了这段录音'))
      reader.readAsDataURL(payload.blob)
    })
    const res = await nbApi.uploadNotebookAsset(props.notebookId, {
      kind: 'audio',
      dataUrl,
      name: `录音 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`,
      duration: payload.duration,
    })
    assets.value.push(res.asset)
    urls[res.asset.id] = await assetUrl(res.asset.id, undefined, props.unlockToken ?? undefined)
    blocks.value.push({ id: uid(), type: 'audio', assetId: res.asset.id, title: '' })
    recorderOpen.value = false
    emit('toast', 'ok', '录音已插入')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '录音上传失败')
  } finally {
    uploading.value = false
  }
}

function assetOf(id?: number) {
  return assets.value.find((a) => a.id === id) ?? null
}

function fmtDuration(sec: number | null | undefined) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/* ── 页 ── */
async function addPage() {
  busy.value = true
  try {
    const res = await nbApi.addNotebookPage(props.notebookId)
    pages.value.push(res.page)
    if (res.notebook) detail.value = detail.value ? { ...detail.value, notebook: res.notebook } : detail.value
    selectPage(res.page.id)
    emit('changed')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '加页失败')
  } finally {
    busy.value = false
  }
}

async function removePage(page: NotebookPage) {
  if (pages.value.length <= 1) {
    emit('toast', 'warn', '至少留一页')
    return
  }
  if (!window.confirm(`删掉「${page.title || '这一页'}」？删了就找不回来了。`)) return
  busy.value = true
  try {
    await nbApi.deleteNotebookPage(props.notebookId, page.id)
    pages.value = pages.value.filter((p) => p.id !== page.id)
    selectPage(pages.value[0]?.id ?? null)
    emit('changed')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '删页失败')
  } finally {
    busy.value = false
  }
}

/* ── 加密 ── */
async function doLock() {
  if (!props.vip) return emit('toast', 'warn', lockMsg('加密'))
  if (lockPassword.value.length < 6) return emit('toast', 'warn', '密码至少 6 位')
  if (!window.confirm('密码忘了就打不开了，没有找回入口。确认继续？')) return
  busy.value = true
  try {
    const res = await nbApi.lockNotebook(props.notebookId, lockPassword.value, lockHint.value)
    lockPassword.value = ''
    emit('unlocked', res.token)
    await load()
    emit('toast', 'ok', '已加密：内容在数据库里也是密文')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '加密失败')
  } finally {
    busy.value = false
  }
}

async function doUnlock() {
  if (!unlockPassword.value) return
  busy.value = true
  try {
    const res = await nbApi.unlockNotebook(props.notebookId, unlockPassword.value)
    if (res.token) emit('unlocked', res.token)
    unlockPassword.value = ''
    await load()
    emit('toast', 'ok', '解锁了，接下来 60 分钟内不用再输')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '密码不对')
  } finally {
    busy.value = false
  }
}

async function doRemoveLock() {
  if (!unlockPassword.value) return emit('toast', 'warn', '要先输密码')
  if (!window.confirm('关掉加密后，内容会以明文存进数据库。确认？')) return
  busy.value = true
  try {
    await nbApi.removeNotebookLock(props.notebookId, unlockPassword.value)
    unlockPassword.value = ''
    await load()
    emit('toast', 'ok', '已关闭加密')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '操作失败')
  } finally {
    busy.value = false
  }
}

/* ── 分享 ── */
async function setVisibility(v: 'private' | 'unlisted' | 'public') {
  if (v !== 'private' && !props.vip) return emit('toast', 'warn', lockMsg('分享'))
  publishing.value = true
  try {
    const res = await nbApi.publishNotebook(props.notebookId, v)
    if (detail.value) detail.value.notebook = res.notebook
    shareCode.value = res.notebook.shareCode
    emit('changed')
    emit(
      'toast',
      'ok',
      v === 'public' ? '已公开：会出现在「公共笔记本」里' : v === 'unlisted' ? '已开启链接分享' : '已收回（只有自己能看到）'
    )
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '设置失败')
  } finally {
    publishing.value = false
  }
}

async function resetShare() {
  if (!window.confirm('换一个分享码？旧链接会立刻失效。')) return
  try {
    const res = await nbApi.resetNotebookShare(props.notebookId)
    shareCode.value = res.shareCode
    emit('toast', 'ok', '换好了')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '换码失败')
  }
}

const shareLink = computed(() => {
  if (!shareCode.value) return ''
  const origin = typeof window === 'undefined' ? '' : window.location.origin
  return `${origin}/n/${shareCode.value}`
})

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    emit('toast', 'ok', '复制好了')
  } catch {
    emit('toast', 'warn', '复制失败，手动选一下吧')
  }
}

/* ── 导出 ── */
async function exportAs(format: (typeof exportFormats)[number]['id']) {
  if (!props.vip) return emit('toast', 'warn', lockMsg('导出'))
  busy.value = true
  try {
    const { blob, filename } = await nbApi.fetchNotebookExport(props.notebookId, format, props.unlockToken)
    if (format === 'pdf') {
      // PDF 走浏览器打印：把打印版 HTML 塞进隐藏 iframe，直接唤打印对话框
      const html = await blob.text()
      printHtml(html)
      emit('toast', 'ok', '在打印对话框里把「目标」选成「另存为 PDF」')
    } else {
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 4000)
      emit('toast', 'ok', `已下载 ${filename}`)
    }
  } catch (err) {
    emit('toast', 'err', err instanceof Error ? err.message : '导出失败')
  } finally {
    busy.value = false
  }
}

function printHtml(html: string) {
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0'
  document.body.appendChild(iframe)
  iframe.onload = () => {
    try {
      iframe.contentWindow?.focus()
      iframe.contentWindow?.print()
    } catch {
      // 某些浏览器不允许 iframe 打印：退化成新标签页里打开（页面里自带打印按钮）
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
      window.open(url, '_blank')
    }
    window.setTimeout(() => iframe.remove(), 60000)
  }
  iframe.srcdoc = html
}

/* ── 导入（在父面板选文件，这里只负责写到当前本？不：导入会新建一本） ── */

/* ── 其它 ── */
function onBack() {
  if (saveState.value === 'dirty') void saveNow()
  emit('back')
}

defineExpose({ load })
</script>

<template>
  <div class="nbe">
    <!-- 顶栏 -->
    <header class="nbe__head">
      <button type="button" class="nbe__icon" title="返回列表" @click="onBack">←</button>
      <div class="nbe__title-wrap">
        <h3 class="nbe__title">{{ notebook?.title || '笔记本' }}</h3>
        <p class="nbe__sub">
          <span v-if="notebook?.kind === 'audio'" class="nbe__kind">录音本</span>
          <span v-if="notebook?.locked" class="nbe__kind nbe__kind--lock">{{ detail?.unlocked ? '已解锁' : '已加密' }}</span>
          <span class="nbe__state" :class="`is-${saveState}`">{{ saveLabel }}</span>
        </p>
      </div>
      <button type="button" class="nbe__btn" @click="sideOpen = !sideOpen">
        {{ sideOpen ? '收起设置' : '设置 / 分享 / 导出' }}
      </button>
    </header>

    <p v-if="loadError" class="nbe__err">{{ loadError }}</p>

    <!-- 加密：没解锁就整块挡住 -->
    <section v-if="isLocked" class="nbe__gate">
      <p class="nbe__gate-title">🔒 这本笔记已加密</p>
      <p class="nbe__gate-sub">
        <template v-if="notebook?.lockHint">提示：{{ notebook.lockHint }}</template>
        <template v-else>输入密码后才能读写。密码只存在你脑子里 —— 忘了就打不开。</template>
      </p>
      <div class="nbe__row">
        <input
          v-model="unlockPassword"
          class="nbe__input"
          type="password"
          placeholder="笔记本密码"
          @keydown.enter="doUnlock"
        />
        <button type="button" class="nbe__btn nbe__btn--primary" :disabled="busy" @click="doUnlock">解锁</button>
      </div>
    </section>

    <div v-else class="nbe__body">
      <!-- 左：页列表 -->
      <aside class="nbe__pages">
        <div class="nbe__pages-head">
          <span>页（{{ pages.length }}）</span>
          <button type="button" class="nbe__mini" :disabled="busy" @click="addPage">＋ 加一页</button>
        </div>
        <ul class="nbe__page-list">
          <li
            v-for="(p, i) in pages"
            :key="p.id"
            :class="{ 'is-active': p.id === activePageId }"
            @click="selectPage(p.id)"
          >
            <span class="nbe__page-no">{{ String(i + 1).padStart(2, '0') }}</span>
            <span class="nbe__page-title">{{ p.title || '（无标题）' }}</span>
            <button type="button" class="nbe__page-del" title="删这一页" @click.stop="removePage(p)">✕</button>
          </li>
        </ul>
      </aside>

      <!-- 中：正文 -->
      <div class="nbe__main">
        <input v-model="pageTitle" class="nbe__page-input" placeholder="这一页的标题（可空）" />

        <div class="nbe__toolbar">
          <button type="button" class="nbe__tool" @click="addBlock('text')">文字</button>
          <button type="button" class="nbe__tool" @click="addBlock('heading')">小标题</button>
          <button type="button" class="nbe__tool" @click="addBlock('quote')">引用</button>
          <button type="button" class="nbe__tool" @click="addBlock('divider')">分隔线</button>
          <!-- 这几样只对已解锁的账号显示：没解锁就连按钮都不出现（不是灰掉带锁） -->
          <template v-if="vip">
            <button type="button" class="nbe__tool" :disabled="uploading" @click="imageInput?.click()">图片</button>
            <button type="button" class="nbe__tool" @click="recorderOpen = true">录音</button>
            <button type="button" class="nbe__tool" @click="addBlock('hand')">手写</button>
            <button type="button" class="nbe__tool" :disabled="uploading" @click="audioInput?.click()">音频文件</button>
          </template>
          <span v-if="uploading" class="nbe__uploading">上传中…</span>
        </div>
        <input ref="imageInput" type="file" accept="image/*" multiple hidden @change="onImagesPicked" />
        <input ref="audioInput" type="file" accept="audio/*" hidden @change="onAudioPicked" />

        <AudioRecorder
          v-if="recorderOpen"
          class="nbe__recorder"
          @recorded="onRecorded"
          @cancel="recorderOpen = false"
        />

        <!-- 块列表 -->
        <div class="nbe__blocks">
          <p v-if="blocks.length === 0" class="nbe__empty">
            用上面的按钮往里加东西。想在一段里换方向，就写 <code>@//shu/#</code> 或 <code>@//heng/#</code>。
          </p>

          <article v-for="(b, i) in blocks" :key="b.id" class="nbe__block" :class="`nbe__block--${b.type}`">
            <div class="nbe__block-bar">
              <span class="nbe__block-type">
                {{ b.type === 'text' ? '文字' : b.type === 'heading' ? '标题' : b.type === 'quote' ? '引用' : b.type === 'image' ? '图片' : b.type === 'audio' ? '录音' : b.type === 'hand' ? '手写' : '分隔线' }}
              </span>
              <span v-if="b.type === 'audio' && assetOf(b.assetId)?.duration" class="nbe__block-meta">
                {{ fmtDuration(assetOf(b.assetId)?.duration) }}
              </span>
              <span class="nbe__block-actions">
                <button type="button" :disabled="i === 0" title="上移" @click="moveBlock(b.id, -1)">↑</button>
                <button type="button" :disabled="i === blocks.length - 1" title="下移" @click="moveBlock(b.id, 1)">↓</button>
                <button type="button" title="删除这一块" @click="removeBlock(b.id)">✕</button>
              </span>
            </div>

            <!-- 文字 / 引用 -->
            <template v-if="b.type === 'text' || b.type === 'quote'">
              <textarea
                v-model="b.text"
                class="nbe__textarea"
                :class="{ 'nbe__textarea--quote': b.type === 'quote' }"
                :placeholder="b.type === 'quote' ? '引用一段话…' : '写点什么…'"
                @input="grow($event.target)"
              />
              <div class="nbe__block-tools">
                <button type="button" class="nbe__mini" @click="insertMarker(b, '@//shu/#', $event)">
                  插竖排标记
                </button>
                <button type="button" class="nbe__mini" @click="insertMarker(b, '@//heng/#', $event)">
                  插横排标记
                </button>
                <label class="nbe__dir">
                  <input
                    type="checkbox"
                    :checked="b.dir === 'v'"
                    @change="b.dir = ($event.target as HTMLInputElement).checked ? 'v' : 'h'"
                  />
                  整块竖排
                </label>
                <span v-if="hasDirMarkup(b.text)" class="nbe__marker-on">方向标记生效中</span>
              </div>
              <div v-if="hasDirMarkup(b.text)" class="nbe__preview">
                <DirText :text="b.text" :dir="b.dir === 'v' ? 'v' : 'h'" />
              </div>
            </template>

            <!-- 小标题 -->
            <template v-else-if="b.type === 'heading'">
              <input v-model="b.text" class="nbe__heading-input" placeholder="小标题" />
              <div class="nbe__block-tools">
                <label class="nbe__dir">
                  级别
                  <select v-model.number="b.level">
                    <option :value="1">1</option>
                    <option :value="2">2</option>
                    <option :value="3">3</option>
                  </select>
                </label>
              </div>
            </template>

            <!-- 图片 -->
            <template v-else-if="b.type === 'image'">
              <figure v-if="assetOf(b.assetId)" class="nbe__fig">
                <img :src="urls[assetOf(b.assetId)!.id]" :alt="b.caption || ''" :style="{ width: `${b.w ?? 100}%` }" />
              </figure>
              <p v-else class="nbe__missing">这张图片已经不在了</p>
              <input v-model="b.caption" class="nbe__caption" placeholder="图注（可空）" />
              <label class="nbe__dir">
                宽度 {{ b.w ?? 100 }}%
                <input v-model.number="b.w" type="range" min="20" max="100" step="5" />
              </label>
            </template>

            <!-- 录音 -->
            <template v-else-if="b.type === 'audio'">
              <div v-if="assetOf(b.assetId)" class="nbe__audio">
                <audio :src="urls[assetOf(b.assetId)!.id]" controls preload="metadata" />
                <input v-model="b.title" class="nbe__caption" placeholder="这段录音是什么？（可空）" />
              </div>
              <p v-else class="nbe__missing">这段录音已经不在了</p>
            </template>

            <!-- 手写 -->
            <template v-else-if="b.type === 'hand'">
              <div class="nbe__pen-tools">
                <span class="nbe__pen-swatches">
                  <button
                    v-for="c in PEN_COLORS"
                    :key="c"
                    type="button"
                    class="nbe__swatch"
                    :class="{ 'is-on': penTool === 'pen' && penColor === c }"
                    :style="{ background: c }"
                    @click="(penColor = c), (penTool = 'pen')"
                  />
                </span>
                <label class="nbe__dir">
                  粗细 {{ penSize }}
                  <input v-model.number="penSize" type="range" min="1" max="16" step="0.5" />
                </label>
                <button
                  type="button"
                  class="nbe__mini"
                  :class="{ 'is-on': penTool === 'eraser' }"
                  @click="penTool = penTool === 'eraser' ? 'pen' : 'eraser'"
                >
                  橡皮
                </button>
                <button type="button" class="nbe__mini" @click="b.strokes = (b.strokes ?? []).slice(0, -1)">撤销</button>
                <button type="button" class="nbe__mini" @click="b.strokes = []">清空</button>
                <select v-model="b.bg" class="nbe__mini">
                  <option value="grid">方格</option>
                  <option value="line">横线</option>
                  <option value="plain">空白</option>
                </select>
                <label class="nbe__dir">
                  <input v-model="penOnly" type="checkbox" />
                  只认笔
                </label>
              </div>
              <PenCanvas
                :strokes="b.strokes ?? []"
                :width="b.w || 1000"
                :height="b.h || 620"
                :color="penColor"
                :size="penSize"
                :tool="penTool"
                :bg="b.bg || 'grid'"
                :pen-only="penOnly"
                @update:strokes="b.strokes = $event"
              />
            </template>

            <hr v-else class="nbe__hr" />
          </article>
        </div>
      </div>

      <!-- 右：设置 / 分享 / 导出 -->
      <aside v-if="sideOpen" class="nbe__side">
        <!-- 分享整块只对已解锁的账号出现 -->
        <section v-if="vip" class="nbe__side-card">
          <p class="nbe__side-title">分享</p>
          <div class="nbe__vis">
            <button
              type="button"
              :class="{ 'is-on': notebook?.visibility === 'private' }"
              :disabled="publishing"
              @click="setVisibility('private')"
            >
              仅自己
            </button>
            <button
              type="button"
              :class="{ 'is-on': notebook?.visibility === 'unlisted' }"
              :disabled="publishing"
              @click="setVisibility('unlisted')"
            >
              链接可见
            </button>
            <button
              type="button"
              :class="{ 'is-on': notebook?.visibility === 'public' }"
              :disabled="publishing"
              @click="setVisibility('public')"
            >
              公开
            </button>
          </div>
          <template v-if="shareCode && notebook?.visibility !== 'private'">
            <p class="nbe__code">{{ shareCode }}</p>
            <div class="nbe__row">
              <button type="button" class="nbe__mini" @click="copy(shareLink)">复制链接</button>
              <button type="button" class="nbe__mini" @click="resetShare">换一个码</button>
            </div>
            <p class="nbe__side-note">
              <template v-if="notebook?.locked">加密的笔记本：访客要输密码才能读。</template>
              <template v-else>拿到码的人不用登录就能看，也能导出。</template>
            </p>
          </template>
        </section>

        <section v-if="vip" class="nbe__side-card">
          <p class="nbe__side-title">加密</p>
          <template v-if="!notebook?.locked">
            <p class="nbe__side-note">
              设了密码后，正文以 AES-256-GCM 密文存库。忘记密码 = 打不开，没有找回入口。
            </p>
            <input v-model="lockPassword" class="nbe__input" type="password" placeholder="设置密码（至少 6 位）" />
            <input v-model="lockHint" class="nbe__input" placeholder="提示语（会公开显示，别写密码）" />
            <button type="button" class="nbe__btn nbe__btn--primary" :disabled="!vip || busy" @click="doLock">
              加密这本
            </button>
          </template>
          <template v-else-if="detail?.unlocked">
            <p class="nbe__side-note">现在是解锁状态，60 分钟后自动重新上锁。</p>
            <input v-model="unlockPassword" class="nbe__input" type="password" placeholder="密码" />
            <button type="button" class="nbe__btn" :disabled="busy" @click="doRemoveLock">关闭加密</button>
          </template>
          <p v-else class="nbe__side-note">这本是加密的，需要先在正文区输入密码。</p>
        </section>

        <section v-if="vip" class="nbe__side-card">
          <p class="nbe__side-title">导出</p>
          <p class="nbe__side-note">
            PDF 通过浏览器打印生成（矢量字体、可选纸张）；Word / Markdown / HTML 都能继续编辑。
          </p>
          <div class="nbe__exports">
            <button
              v-for="f in exportFormats"
              :key="f.id"
              type="button"
              class="nbe__export"
              :disabled="!vip || busy"
              :title="f.note"
              @click="exportAs(f.id)"
            >
              <span class="nbe__export-label">{{ f.label }}</span>
              <span class="nbe__export-note">{{ f.note }}</span>
            </button>
          </div>
        </section>

        <section class="nbe__side-card">
          <p class="nbe__side-title">方向标记</p>
          <p class="nbe__side-note">
            <code>@//heng/#</code> 后面的内容横排，<code>@//shu/#</code> 后面的内容竖排。
            标记本身不显示，一直生效到下一个标记。
          </p>
          <p class="nbe__side-note">
            竖排是传统蒙文的方向（列从左到右）；横排段里的蒙文连写会断开，所以蒙文建议竖排。
          </p>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.nbe {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  color: #1d2b3a;
}
.nbe__head {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  padding-bottom: 0.7rem;
  border-bottom: 1px solid rgb(88 204 2 / 0.18);
}
.nbe__icon {
  font: inherit;
  font-size: 1rem;
  width: 1.9rem;
  height: 1.9rem;
  border-radius: 8px;
  border: 1px solid rgb(88 204 2 / 0.3);
  background: transparent;
  color: #1d2b3a;
  cursor: pointer;
}
.nbe__title-wrap {
  flex: 1;
  min-width: 0;
}
.nbe__title {
  margin: 0;
  font-size: 1.05rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.nbe__sub {
  margin: 0.15rem 0 0;
  display: flex;
  gap: 0.45rem;
  align-items: center;
  font-size: 0.7rem;
  color: rgb(29 43 58 / 0.65);
}
.nbe__kind {
  padding: 0.02rem 0.35rem;
  border-radius: 4px;
  border: 1px solid rgb(88 204 2 / 0.35);
  color: #3b8a04;
}
.nbe__kind--lock {
  border-color: #96690f;
  color: #96690f;
}
.nbe__state.is-saving,
.nbe__state.is-dirty {
  color: #96690f;
}
.nbe__state.is-error {
  color: #c0392b;
}
.nbe__state.is-saved {
  color: #3b8a04;
}
.nbe__btn {
  font: inherit;
  font-size: 0.76rem;
  padding: 0.35rem 0.85rem;
  border-radius: 999px;
  border: 1px solid rgb(88 204 2 / 0.4);
  background: transparent;
  color: #1d2b3a;
  cursor: pointer;
  white-space: nowrap;
}
.nbe__btn:hover:not(:disabled) {
  background: rgb(88 204 2 / 0.16);
}
.nbe__btn--primary {
  background: #58cc02;
  border-color: #4bb302;
  color: #06222b;
  font-weight: 600;
}
.nbe__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.nbe__err {
  margin: 0.6rem 0;
  font-size: 0.8rem;
  color: #c0392b;
}

/* 加密门 */
.nbe__gate {
  margin: 1.2rem auto;
  max-width: 26rem;
  padding: 1.4rem 1.3rem;
  text-align: center;
  border: 1px dashed rgb(244 208 111 / 0.5);
  border-radius: 14px;
  background: rgb(244 208 111 / 0.06);
}
.nbe__gate-title {
  margin: 0 0 0.5rem;
  font-size: 1.05rem;
}
.nbe__gate-sub {
  margin: 0 0 0.9rem;
  font-size: 0.76rem;
  line-height: 1.8;
  color: rgb(29 43 58 / 0.68);
}

/* 主体三栏 */
.nbe__body {
  display: grid;
  grid-template-columns: 9.5rem minmax(0, 1fr);
  gap: 1rem;
  min-height: 0;
  flex: 1;
  padding-top: 0.8rem;
}
.nbe__body:has(.nbe__side) {
  grid-template-columns: 9.5rem minmax(0, 1fr) 15.5rem;
}
.nbe__pages {
  min-height: 0;
  overflow: auto;
  border-right: 1px solid rgb(29 43 58 / 0.035);
  padding-right: 0.5rem;
}
.nbe__pages-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 0.72rem;
  color: rgb(29 43 58 / 0.62);
  margin-bottom: 0.4rem;
}
.nbe__page-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}
.nbe__page-list li {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.35rem 0.4rem;
  border-radius: 7px;
  font-size: 0.78rem;
  cursor: pointer;
  color: rgb(29 43 58 / 0.78);
}
.nbe__page-list li:hover {
  background: rgb(29 43 58 / 0.035);
}
.nbe__page-list li.is-active {
  background: rgb(88 204 2 / 0.16);
  color: #1d2b3a;
}
.nbe__page-no {
  font-family: ui-monospace, Consolas, monospace;
  font-size: 0.65rem;
  color: #4bb302;
}
.nbe__page-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.nbe__page-del {
  border: 0;
  background: none;
  color: rgb(29 43 58 / 0.55);
  cursor: pointer;
  font-size: 0.7rem;
}
.nbe__page-del:hover {
  color: #c0392b;
}

.nbe__main {
  min-width: 0;
  min-height: 0;
  overflow: auto;
  padding-right: 0.4rem;
}
.nbe__page-input {
  width: 100%;
  font: inherit;
  font-size: 1.05rem;
  padding: 0.3rem 0;
  border: 0;
  border-bottom: 1px dashed rgb(29 43 58 / 0.12);
  background: transparent;
  color: #1d2b3a;
  outline: none;
  margin-bottom: 0.6rem;
}
.nbe__page-input:focus {
  border-bottom-color: rgb(88 204 2 / 0.6);
}
.nbe__toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin-bottom: 0.7rem;
}
.nbe__tool {
  font: inherit;
  font-size: 0.74rem;
  padding: 0.25rem 0.65rem;
  border-radius: 999px;
  border: 1px solid rgb(88 204 2 / 0.25);
  background: rgb(29 43 58 / 0.035);
  color: #1d2b3a;
  cursor: pointer;
}
.nbe__tool:hover:not(:disabled) {
  background: rgb(88 204 2 / 0.16);
}
.nbe__tool:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.nbe__uploading {
  font-size: 0.72rem;
  color: #96690f;
  align-self: center;
}
.nbe__recorder {
  margin-bottom: 0.7rem;
}

.nbe__blocks {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  padding-bottom: 2rem;
}
.nbe__empty {
  margin: 1rem 0;
  padding: 1rem;
  font-size: 0.8rem;
  line-height: 1.9;
  color: rgb(29 43 58 / 0.62);
  border: 1px dashed rgb(29 43 58 / 0.12);
  border-radius: 10px;
}
.nbe__empty code {
  color: #3b8a04;
}
.nbe__block {
  position: relative;
  padding: 0.55rem 0.7rem 0.6rem;
  border: 1px solid rgb(29 43 58 / 0.035);
  border-radius: 10px;
  background: rgb(29 43 58 / 0.035);
}
.nbe__block:hover {
  border-color: rgb(88 204 2 / 0.3);
}
.nbe__block-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.66rem;
  color: rgb(29 43 58 / 0.55);
  margin-bottom: 0.25rem;
}
.nbe__block-type {
  letter-spacing: 0.08em;
}
.nbe__block-meta {
  font-variant-numeric: tabular-nums;
  color: rgb(29 43 58 / 0.65);
}
.nbe__block-actions {
  margin-left: auto;
  display: flex;
  gap: 0.15rem;
  opacity: 0;
  transition: opacity 0.12s;
}
.nbe__block:hover .nbe__block-actions,
.nbe__block:focus-within .nbe__block-actions {
  opacity: 1;
}
.nbe__block-actions button {
  font: inherit;
  font-size: 0.7rem;
  width: 1.35rem;
  height: 1.35rem;
  border-radius: 5px;
  border: 1px solid rgb(29 43 58 / 0.12);
  background: transparent;
  color: rgb(29 43 58 / 0.72);
  cursor: pointer;
}
.nbe__block-actions button:disabled {
  opacity: 0.3;
  cursor: default;
}
.nbe__textarea {
  width: 100%;
  min-height: 2.2rem;
  resize: none;
  font: inherit;
  font-size: 0.95rem;
  line-height: 1.9;
  padding: 0.35rem 0.45rem;
  border: 1px solid transparent;
  border-radius: 7px;
  background: #f5f8fa;
  color: #1d2b3a;
  outline: none;
  overflow: hidden;
}
.nbe__textarea:focus {
  border-color: rgb(88 204 2 / 0.45);
}
.nbe__textarea--quote {
  border-left: 3px solid rgb(207 227 187 / 0.5);
  color: #1d2b3a;
  font-style: italic;
}
.nbe__block-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
  margin-top: 0.3rem;
  font-size: 0.68rem;
  color: rgb(29 43 58 / 0.62);
}
.nbe__mini {
  font: inherit;
  font-size: 0.68rem;
  padding: 0.12rem 0.5rem;
  border-radius: 999px;
  border: 1px solid rgb(29 43 58 / 0.12);
  background: transparent;
  color: rgb(29 43 58 / 0.78);
  cursor: pointer;
}
.nbe__mini:hover {
  background: rgb(88 204 2 / 0.16);
}
.nbe__mini.is-on {
  background: rgb(88 204 2 / 0.25);
  border-color: #58cc02;
  color: #1d2b3a;
}
.nbe__dir {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.68rem;
  color: rgb(29 43 58 / 0.65);
}
.nbe__dir input[type='range'] {
  width: 5rem;
  accent-color: #58cc02;
}
.nbe__dir select {
  font: inherit;
  font-size: 0.68rem;
  background: #f5f8fa;
  color: #1d2b3a;
  border: 1px solid rgb(29 43 58 / 0.12);
  border-radius: 5px;
}
.nbe__marker-on {
  color: #3b8a04;
}
.nbe__preview {
  margin-top: 0.4rem;
  padding: 0.5rem 0.6rem;
  border-radius: 8px;
  background: rgb(88 204 2 / 0.07);
  border: 1px dashed rgb(88 204 2 / 0.3);
  font-size: 0.9rem;
  overflow-x: auto;
}
.nbe__heading-input {
  width: 100%;
  font: inherit;
  font-size: 1.02rem;
  font-weight: 600;
  padding: 0.25rem 0.4rem;
  border: 1px solid transparent;
  border-radius: 6px;
  background: #f5f8fa;
  color: #1d2b3a;
  outline: none;
}
.nbe__heading-input:focus {
  border-color: rgb(88 204 2 / 0.45);
}
.nbe__fig {
  margin: 0.2rem 0 0.35rem;
}
.nbe__fig img {
  display: block;
  max-width: 100%;
  border-radius: 8px;
  border: 1px solid rgb(29 43 58 / 0.12);
}
.nbe__caption {
  width: 100%;
  font: inherit;
  font-size: 0.78rem;
  padding: 0.2rem 0.4rem;
  border: 0;
  border-bottom: 1px dashed rgb(29 43 58 / 0.12);
  background: transparent;
  color: rgb(29 43 58 / 0.82);
  outline: none;
}
.nbe__audio {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.nbe__audio audio {
  width: 100%;
  height: 34px;
}
.nbe__missing {
  margin: 0.2rem 0;
  font-size: 0.76rem;
  color: #c0392b;
}
.nbe__pen-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
  margin-bottom: 0.4rem;
}
.nbe__pen-swatches {
  display: flex;
  gap: 0.25rem;
}
.nbe__swatch {
  width: 1.1rem;
  height: 1.1rem;
  border-radius: 50%;
  border: 2px solid transparent;
  cursor: pointer;
}
.nbe__swatch.is-on {
  border-color: #3b8a04;
  box-shadow: 0 0 0 2px rgb(88 204 2 / 0.25);
}
.nbe__hr {
  border: 0;
  border-top: 1px dashed rgb(29 43 58 / 0.12);
  margin: 0.35rem 0;
}

/* 右栏 */
.nbe__side {
  min-height: 0;
  overflow: auto;
  border-left: 1px solid rgb(29 43 58 / 0.035);
  padding-left: 0.7rem;
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}
.nbe__side-card {
  padding: 0.65rem 0.7rem;
  border: 1px solid rgb(29 43 58 / 0.12);
  border-radius: 10px;
  background: rgb(29 43 58 / 0.035);
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.nbe__side-title {
  margin: 0;
  font-size: 0.78rem;
  letter-spacing: 0.06em;
  color: #1d2b3a;
}
.nbe__side-note {
  margin: 0;
  font-size: 0.68rem;
  line-height: 1.8;
  color: rgb(29 43 58 / 0.62);
}
.nbe__side-note code {
  color: #3b8a04;
}
.nbe__vis {
  display: flex;
  gap: 0.25rem;
}
.nbe__vis button {
  flex: 1;
  font: inherit;
  font-size: 0.68rem;
  padding: 0.25rem 0.2rem;
  border-radius: 6px;
  border: 1px solid rgb(29 43 58 / 0.12);
  background: transparent;
  color: rgb(29 43 58 / 0.72);
  cursor: pointer;
}
.nbe__vis button.is-on {
  background: rgb(88 204 2 / 0.2);
  border-color: rgb(88 204 2 / 0.5);
  color: #1d2b3a;
}
.nbe__code {
  margin: 0;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 0.82rem;
  letter-spacing: 0.1em;
  color: #96690f;
}
.nbe__row {
  display: flex;
  gap: 0.4rem;
  flex-wrap: wrap;
}
.nbe__input {
  font: inherit;
  font-size: 0.78rem;
  padding: 0.35rem 0.5rem;
  border-radius: 7px;
  border: 1px solid rgb(88 204 2 / 0.25);
  background: #f5f8fa;
  color: #1d2b3a;
  outline: none;
  width: 100%;
}
.nbe__input:focus {
  border-color: #58cc02;
}
.nbe__exports {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.nbe__export {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.05rem;
  text-align: left;
  font: inherit;
  padding: 0.35rem 0.5rem;
  border-radius: 8px;
  border: 1px solid rgb(29 43 58 / 0.12);
  background: transparent;
  color: #1d2b3a;
  cursor: pointer;
}
.nbe__export:hover:not(:disabled) {
  background: rgb(88 204 2 / 0.14);
  border-color: rgb(88 204 2 / 0.4);
}
.nbe__export:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.nbe__export-label {
  font-size: 0.76rem;
}
.nbe__export-note {
  font-size: 0.62rem;
  color: rgb(29 43 58 / 0.6);
}

@media (max-width: 900px) {
  .nbe__body,
  .nbe__body:has(.nbe__side) {
    grid-template-columns: minmax(0, 1fr);
  }
  .nbe__pages {
    border-right: 0;
    border-bottom: 1px solid rgb(29 43 58 / 0.035);
    padding: 0 0 0.5rem;
    max-height: 7rem;
  }
  .nbe__side {
    border-left: 0;
    border-top: 1px solid rgb(29 43 58 / 0.035);
    padding: 0.6rem 0 0;
  }
}
</style>
