<script setup lang="ts">
/**
 * 进入页（/main）：
 *   左边一条**竖向导航**，中间是正文；
 *   正文是横向排开的一叠面板，**只能左右翻动** ——
 *   整页不出现纵向滚动（page 根节点 overflow: hidden，正文容器 overflow-y: hidden）。
 *
 * 翻动方式（三种都支持）：
 *   · 点左侧导航：跳到对应面板
 *   · 滚轮：纵向滚动被转成横向（否则鼠标滚轮在这个页面会"没反应"）
 *   · ← / → 方向键，或正文右下角的 ‹ › 按钮
 * 面板用 scroll-snap 吸附，一屏一页。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ApiError, request } from '@/api/client'
import { fetchSecurity } from '@/api/auth'
import { searchEntries, getBook } from '@/api/wordbooks'
import { buildWordbookCsv, csvFileName, downloadCsv } from '@/utils/wordExport'
import { noteBlocks } from '@/utils/noteBlocks'
import { mnRuns as splitMnRuns, mnWords } from '@/utils/mongolian'
import { reviewKindLabel, reviewSizeText, reviewTitle } from '@/utils/review'
import WordbookModal from '@/components/WordbookModal.vue'
import ImportModal from '@/components/ImportModal.vue'
import PublishModal from '@/components/PublishModal.vue'
import ShareModal from '@/components/ShareModal.vue'
import ShareCodeDialog from '@/components/ShareCodeDialog.vue'
import PublicBooksPanel from '@/components/PublicBooksPanel.vue'
import HomeResources from '@/components/HomeResources.vue'
import GrammarPanel from '@/components/GrammarPanel.vue'
import NotebookPanel from '@/components/NotebookPanel.vue'
import SrsSettings from '@/components/SrsSettings.vue'
import TextbookPanel from '@/components/TextbookPanel.vue'
import FeedbackPanel from '@/components/FeedbackPanel.vue'
import EntertainmentPanel from '@/components/EntertainmentPanel.vue'
import SupportPanel from '@/components/SupportPanel.vue'
import { listReviews, reviewCount, decideReview, type ReviewAction } from '@/api/admin'
import StudyModal from '@/components/StudyModal.vue'
import WeakWordsModal from '@/components/WeakWordsModal.vue'
import MnText from '@/components/MnText.vue'
import AutoAvatar from '@/components/AutoAvatar.vue'
import AvatarCrop from '@/components/AvatarCrop.vue'
import BannerCrop from '@/components/BannerCrop.vue'
import NavToggleIcon from '@/components/NavToggleIcon.vue'
import WordCard from '@/components/WordCard.vue'
import { useProfileStore } from '@/stores/profile'
import { useSessionStore } from '@/stores/session'
import { useStudyStore } from '@/stores/study'
import { useUserStore } from '@/stores/user'
import { useSettingsStore, READ_PRESETS, TINTS, SKINS, SKINS_WITH_FIXED_TINT, ZH_FONTS, MN_FONTS, ZH_WEIGHTS, MN_WEIGHTS } from '@/stores/settings'
import { useWordbooksStore } from '@/stores/wordbooks'
import { useGrammarStore } from '@/stores/grammar'
import { useFeaturesStore } from '@/stores/features'
import { useWordCardStore } from '@/stores/wordcard'
import type {
  BookVisibility,
  ReviewStatus,
  WordbookEntry,
  ReviewItem,
  SecurityQuestionMeta,
} from '@/types'
import T from '@/components/T.vue'
import OcrPanel from '@/components/OcrPanel.vue'
import LangSwitch from '@/components/LangSwitch.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

/** 标准词典条目（对应 backend/src/routes/dictionary.mjs 的 toDictWord） */
interface DictWord {
  id: number
  headword: string
  phonetic: string
  /** 音标（MH_ALL 导入时单独分出来的） */
  ipa?: string
  /** 西里尔写法 */
  cyrillic?: string
  meaning: string
  pos: string
  /** 例句 / 词组（一句一条） */
  examples?: { mn: string; zh: string }[]
  tags: string[]
}

const router = useRouter()
const route = useRoute()
/** 每日任务数存在 Pinia 里（设置面板可改、学习面板读，并会和后端同步） */
const study = useStudyStore()
/** 当前登录用户（路由守卫已经保证进到这里一定是登录状态） */
const user = useUserStore()
/** 个人记录汇总 */
const profile = useProfileStore()
/** 显示类偏好（界面缩放 / 横幅高度 / 查词偏好）—— 云同步，换设备同一套 */
const settings = useSettingsStore()
/** 单词本 */
const wordbooks = useWordbooksStore()
/** 语法册（P4.10）：语法库面板 + 分享页跳转共用 */
const grammar = useGrammarStore()
/** 背单词的一轮复习 */
const session = useSessionStore()
/** 今日单词卡（只速览、不记进度，和 session 各存一份） */
const wordcard = useWordCardStore()

interface Section {
  id: string
  label: string
  en: string
}

/**
 * 全部面板的静态顺序。真正露出的那一份是下面的 sections ——
 * 「支持」要看站主有没有在后台开启会员功能：没开就整块不出现
 * （导航项、面板、页码编号一起变，不是把内容藏起来留个空页）。
 */
const ALL_SECTIONS: Section[] = [
  { id: 'study', label: '学习', en: 'STUDY' },
  { id: 'textbook', label: '教科书学习', en: 'TEXTBOOK' },
  { id: 'search', label: '查词', en: 'SEARCH' },
  { id: 'ocr', label: '识图', en: 'IMAGE' },
  { id: 'library', label: '词库', en: 'LIBRARY' },
  { id: 'grammar', label: '语法库', en: 'GRAMMAR' },
  /* 笔记本紧挨着语法库：都是"自己写东西"的地方，和「背/查」那几栏分开 */
  { id: 'notebook', label: '笔记本', en: 'NOTEBOOK' },
  { id: 'resources', label: '公共资源', en: 'RESOURCES' },
  /* 娱乐：内容还没定，先把栏目位置占住（面板里现在是空状态） */
  { id: 'entertainment', label: '娱乐', en: 'ENTERTAINMENT' },
  { id: 'feedback', label: '问题反馈', en: 'FEEDBACK' },
  /* 支持（原「赞助」）：只有后台开启了会员功能才出现 —— 见 features store */
  { id: 'support', label: '支持', en: 'SUPPORT' },
  { id: 'profile', label: '个人', en: 'PROFILE' },
  { id: 'settings', label: '设置', en: 'SETTINGS' },
]

const features = useFeaturesStore()

/** 可见面板：顺序 = 导航顺序 = track 里 <section> 的顺序（模板里三处必须一致） */
const sections = computed(() => ALL_SECTIONS.filter((s) => s.id !== 'support' || features.vip))

/** 导航项：id / 序号是静态的（切面板靠它），文案交给模板里的 <T> 渲染 ——
 *  插值成纯文本的话蒙文会按横排整形，连写全断（这里踩过一次）。 */
const navItems = computed(() => sections.value)

const active = ref(0)
/** 手机端抽屉导航：桌面隐藏，窄屏点左上角打开 */
const mobileNavOpen = ref(false)
const trackEl = ref<HTMLElement | null>(null)

const total = computed(() => sections.value.length)
const pad = (n: number) => String(n).padStart(2, '0')

/**
 * 面板编号：按 id 在 sections 里查序号，不写死数字。
 * 之前每个面板写的是 pad(1)…pad(7)，在中间插入新面板就得手动把后面全部顺延，
 * 漏一个就会出现两个相同编号 —— 现在插/删/调序都不用再管编号。
 */
const panelNo = (id: string) => sections.value.findIndex((s) => s.id === id) + 1

/**
 * 面板内部按钮要跳到**别的**面板时用（比如会员面板里的「去背单词」）。
 * 直接改 active 不够 —— 正文是横向 scroll-snap 的，得真的滚过去。
 */
function goSection(id: string) {
  const i = sections.value.findIndex((s) => s.id === id)
  if (i >= 0) scrollToPanel(i, 'smooth')
}

/**
 * 滚到第 i 个面板。
 *
 * 关键教训：**必须等 track 真的有宽度**再滚 ✗→✓。
 * 首帧时面板宽度还是 0（`flex: 0 0 100%` 还没参与布局），所有 offsetLeft 都是 0，
 * 直接滚就落回第一页 —— 这就是深链 `?panel=xxx` 失效、
 * 也让我连续三次截图看不见目标面板的根因。
 * 所以这里没宽度就下一帧重试（最多约 40 帧，够布局完成）。
 */
function scrollToPanel(i: number, behavior: ScrollBehavior = 'auto', tries = 0) {
  const track = trackEl.value
  const panel = track?.children[i] as HTMLElement | undefined
  if (!track || !panel || track.clientWidth === 0) {
    if (tries < 40) requestAnimationFrame(() => scrollToPanel(i, behavior, tries + 1))
    return
  }
  const left = panel.offsetLeft - track.offsetLeft
  if (Math.abs(track.scrollLeft - left) < 2) return
  track.scrollTo({ left, behavior })
}

const goTo = (i: number) => {
  const next = Math.max(0, Math.min(total.value - 1, i))
  active.value = next
  mobileNavOpen.value = false
  scrollToPanel(next, 'smooth')
  // 把当前面板写进地址栏（?panel=library），刷新/分享后能停在同一个面板
  const section = sections.value[next]
  if (section && route.query.panel !== section.id) {
    void router.replace({ query: { ...route.query, panel: section.id } })
  }
}

/** 用户手动拖动/滚动时，把高亮同步到最近的一页 */
const onScroll = () => {
  const track = trackEl.value
  if (!track || track.clientWidth === 0) return
  active.value = Math.max(0, Math.min(total.value - 1, Math.round(track.scrollLeft / track.clientWidth)))
}

/**
 * 正文区尺寸一变就把当前页重新对齐。
 *
 * 每页宽度是 `flex: 0 0 100%`（= 正文区宽度）。导航栏收起 / 横排会改变正文区的宽高，
 * 于是每页都变宽了，但 track.scrollLeft 还停在旧位置 —— 结果就是屏幕上卡在两页中间。
 * 所以任何让正文区尺寸变化的操作之后，都要按新的 offsetLeft 重新滚一次。
 * 用 requestAnimationFrame 等一帧：DOM 更新后布局还没算完，立刻读 offsetLeft 会拿到旧值。
 */
function realignPanel() {
  void nextTick(() => requestAnimationFrame(() => scrollToPanel(active.value)))
}

/* 导航栏收起 / 横竖切换 —— 正文留白变了 */
watch(() => [settings.navCollapsed, settings.navHorizontal], realignPanel)

/* 面板数量会变：「支持」跟着后台的会员开关出现 / 消失。
   数量一变，当前页可能越界（停在已不存在的页上），先夹回去再重新对齐 ——
   否则正文会停在两页之间的空白，看着像"卡住了"。 */
watch(total, (n) => {
  if (active.value > n - 1) active.value = Math.max(0, n - 1)
  realignPanel()
})

/* 翻到「设置」时才去取密保状态：平时不占请求，
   并且只取一次（loadSecurity 自己有幂等保护） */
watch(active, (i) => {
  if (sections.value[i]?.id === 'settings') void loadSecurity()
})

/* 地址栏的 ?panel= 变了就翻过去。
   主页「公共资源」板块、分享页的"在语法库中打开"这类跳转都是**改地址栏**，
   不是调 goTo()；没有这个 watch，页面一动不动（挂在 /main 上时尤其明显）。 */
watch(
  () => route.query.panel,
  (wanted) => {
    if (typeof wanted !== 'string') return
    const i = sections.value.findIndex((s) => s.id === wanted)
    if (i < 0 || i === active.value) return
    active.value = i
    scrollToPanel(i, 'smooth')
  }
)

/* 浏览器窗口缩放、手机横竖屏也同样会让每页宽度变化 */
let resizeTimer: ReturnType<typeof setTimeout> | undefined
const onResize = () => {
  clearTimeout(resizeTimer)
  resizeTimer = setTimeout(realignPanel, 120)
}

/** 纵向滚轮转成横向 —— 已停用：它会把整页的纵向滚动锁死（用户反馈"滚轮不好用"）。
 *  面板左右翻动改用导航、← → 方向键。保留函数以免别处引用。 */
const onWheel = () => {}

const isFullscreen = ref(false)

/** 取某个面板的 DOM（track 的直系子元素，顺序和 sections 一致） */
const panelAt = (i: number) => trackEl.value?.children[i] as HTMLElement | undefined

/** 全屏 / 退出全屏：用的是浏览器的 Fullscreen API，真的铺满屏幕 */
const toggleFullscreen = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await panelAt(active.value)?.requestFullscreen()
  } catch (err) {
    console.warn('[MainView] 全屏切换失败：', err)
  }
}

/** 全屏状态下按 ←/→：直接切到相邻面板的全屏（否则只会改背景里的页码，屏幕上看不到） */
const fullscreenGo = async (i: number) => {
  const next = Math.max(0, Math.min(total.value - 1, i))
  active.value = next
  goTo(next)
  if (document.fullscreenElement) {
    try {
      await panelAt(next)?.requestFullscreen()
    } catch (err) {
      console.warn('[MainView] 切换全屏面板失败：', err)
    }
  }
}

const onKey = (e: KeyboardEvent) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
  const delta = e.key === 'ArrowRight' ? 1 : -1
  if (document.fullscreenElement) void fullscreenGo(active.value + delta)
  else goTo(active.value + delta)
}

/** 按 Esc 退出全屏时同步图标状态 */
const onFullscreenChange = () => {
  isFullscreen.value = !!document.fullscreenElement
}

onMounted(() => {
  // 用后端返回的资料初始化每日任务量（刷新页面 / 换设备进来都是同一套值）
  study.loadFrom(user.user)
  // 用后端返回的资料初始化显示偏好（界面缩放 / 横幅高度 / 查词偏好），并应用根字号
  settings.loadFrom(user.user)
  // 详细资料草稿
  profileDraft.value = {
    displayName: user.user?.displayName ?? '',
    email: user.user?.email ?? '',
    bio: user.user?.bio ?? '',
  }
  // 拉个人记录汇总 + 单词本列表
  void profile.load()
  void wordbooks.loadBooks()
  // 取今天要复习的单词队列
  void session.load()
  // 今日单词卡：单独取一份（不复用 session，否则会打断正在背的那一轮）
  void wordcard.load(20)

  // 地址栏带了 ?book=3 就直接打开那个单词本（分享一本书的链接）
  const wantedBook = Number(route.query.book)
  if (Number.isInteger(wantedBook) && wantedBook > 0) {
    void wordbooks.open(wantedBook)
  }

  /* ?grammar=5：分享页点「在语法库中打开」时跳过来，定位到那一本。
     语法册列表由面板自己加载，这里只负责把选中的册传下去。 */
  const wantedGrammar = Number(route.query.grammar)
  if (Number.isInteger(wantedGrammar) && wantedGrammar > 0) {
    void grammar.open(wantedGrammar)
  }

  // 地址栏带了 ?q=xxx 就直接发起一次查词（分享一条查询；也方便自动化验证）
  const wantedQuery = typeof route.query.q === 'string' ? route.query.q : ''
  if (wantedQuery) {
    keyword.value = wantedQuery
    void runSearch()
  }

  // 地址栏带了 ?panel=xxx 就直接翻到那一页（刷新/分享后停在同一面板）
  const wanted = typeof route.query.panel === 'string' ? route.query.panel : ''
  const index = sections.value.findIndex((s) => s.id === wanted)
  if (index > 0) {
    active.value = index
    // 交给 scrollToPanel：它会一直等到 track 有宽度才滚（首帧宽度是 0，直接滚会落回第一页）
    scrollToPanel(index)
  }

  // 地址栏带了 ?study=1 就直接打开背单词弹窗
  // （可分享、可刷新保持，也方便自动化截图验证）
  if (route.query.study === '1') studyOpen.value = true

  window.addEventListener('keydown', onKey)
  window.addEventListener('resize', onResize)
  document.addEventListener('fullscreenchange', onFullscreenChange)
})

onBeforeUnmount(() => {
  clearTimeout(searchTimer)
  clearTimeout(resizeTimer)
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('resize', onResize)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
})

/** 设置面板里的加减：改动会节流写回后端，见 stores/study.ts */
const step = (key: 'dailyNew' | 'dailyReview', delta: number) => {
  study.step(key, delta)
}

/** 蒙古文大小步进（0.8–2.0，步长 0.05）——四舍五入到两位，避免浮点误差堆积 */
function stepMnScale(delta: number) {
  settings.set('mnScale', Math.round((settings.mnScale + delta) * 100) / 100)
}

/* ────────── 界面整体缩放 ──────────
   移交给 settings store（随账号云同步）：settings.loadFrom 会初始化并应用根字号，
   settings.set('uiScale', …) 改完自动节流写回后端。这里不再存本机 localStorage。 */

/* ── 横幅高度 / 收起 ──────────────────────────────────────────
   也移交 settings store（云同步），见下方「个人页横幅」上传逻辑。 */

/* ── 个人页横幅：上传走「设置」面板；这里只管选文件（10MB 上限）+ 宽幅裁剪 ──
   高度 / 收起状态从 settings store 读（已云同步）。原始照片≤10MB 在选文件时拦截，
   再进裁剪窗裁成宽幅，最后压到 1600px 宽上传。 */
const MAX_BANNER_FILE_BYTES = 10 * 1024 * 1024
const cropBannerFile = ref<File | null>(null)
const bannerFileEl = ref<HTMLInputElement | null>(null)
const bannerUploading = ref(false)

function pickBannerFile() {
  if (bannerUploading.value) return
  bannerFileEl.value?.click()
}

function onBannerFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // 清空，允许再次选同一个文件
  if (!file) return
  if (!file.type.startsWith('image/')) {
    showToast('err', '请选择图片文件')
    return
  }
  if (file.size > MAX_BANNER_FILE_BYTES) {
    showToast('err', '图片太大，横幅上限 10MB')
    return
  }
  cropBannerFile.value = file // 先进宽幅裁剪窗
}

async function onBannerCropDone(dataUrl: string) {
  cropBannerFile.value = null
  bannerUploading.value = true
  try {
    await user.uploadBannerFile(dataUrl)
    showToast('ok', '横幅已更新')
  } catch (err) {
    showToast('err', err instanceof ApiError ? err.message : '横幅上传失败')
  } finally {
    bannerUploading.value = false
  }
}

/** 横幅高度步进（存 settings，云同步）；调高度时自动展开 */
function stepBannerHeight(delta: number) {
  settings.set('bannerHeight', settings.bannerHeight + delta)
  settings.set('bannerCollapsed', false)
}

/* ── 页面背景：自己换整屏底图（10MB 上限、等比压到 1920px 宽） ──────────
   背景要的是原比例铺满，所以**不裁剪**，只压尺寸。图片存在 users.background，
   和头像/横幅一样是后端文件（换设备也能看到同一张）。 */
const MAX_BG_FILE_BYTES = 10 * 1024 * 1024
const BG_MAX_WIDTH = 1920
const bgFileEl = ref<HTMLInputElement | null>(null)
const bgUploading = ref(false)

function pickBackgroundFile() {
  if (bgUploading.value) return
  bgFileEl.value?.click()
}

/** 等比缩到最大宽度以内，输出 JPEG data URL */
function downscaleToWidth(file: File, maxWidth: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(objectUrl)
      const scale = Math.min(1, maxWidth / img.width)
      const w = Math.max(1, Math.round(img.width * scale))
      const h = Math.max(1, Math.round(img.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        reject(new Error('浏览器不支持 canvas'))
        return
      }
      ctx.drawImage(img, 0, 0, w, h)
      resolve(canvas.toDataURL('image/jpeg', 0.82))
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('这张图片读不出来'))
    }
    img.src = objectUrl
  })
}

async function onBackgroundFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // 清空，允许再次选同一个文件
  if (!file) return
  if (!file.type.startsWith('image/')) {
    showToast('err', '请选择图片文件')
    return
  }
  if (file.size > MAX_BG_FILE_BYTES) {
    showToast('err', '图片太大，背景上限 10MB')
    return
  }
  bgUploading.value = true
  try {
    const dataUrl = await downscaleToWidth(file, BG_MAX_WIDTH)
    await user.uploadBackgroundFile(dataUrl)
    showToast('ok', '背景已更新')
  } catch (err) {
    showToast('err', err instanceof ApiError ? err.message : '背景上传失败')
  } finally {
    bgUploading.value = false
  }
}

/** 清掉自定义背景，回到默认的淡色渐变底 */
async function removeBackground() {
  if (bgUploading.value) return
  try {
    await user.clearBackground()
    showToast('ok', '已恢复默认背景')
  } catch (err) {
    showToast('err', err instanceof ApiError ? err.message : '恢复默认背景失败')
  }
}

/** 内容底不透明度滑杆（86%–100%），改动走 settings store 节流写回后端 */
function onGlassAlphaInput(event: Event) {
  const value = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(value)) return
  settings.set('glassAlpha', value / 100)
}

/* ── 可读性：背景虚化 / 蒙版 / 底色 / 对比度 ─────────────────────
   这几个值只影响"背景够不够安静、内容底够不够实"，不改变字号和排版。
   为什么不用一个滑杆通吃：虚化、蒙版、内容不透明度解决的是三件事 ——
     虚化 → 花色糊掉，形状感留下；
     蒙版 → 整体压淡，颜色留下；
     内容底 → 字下面垫多厚的一层白。
   三个一起调才能既看见背景、又读得清字。 */
function onBlurInput(event: Event) {
  const value = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(value)) return
  settings.set('bgBlur', value)
}
function onScrimInput(event: Event) {
  const value = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(value)) return
  settings.set('bgScrim', value / 100)
}

/** 当前落在哪一档预设上（null = 自定义） */
const activePreset = computed(() => settings.matchedPreset())

/** 当前底色方案（预览块与说明文案都用它） */
const currentTint = computed(() => TINTS[settings.contentTint as keyof typeof TINTS] ?? TINTS.white)

/** 当前风格的文案（"界面风格"卡片右上角显示） */
const currentSkin = computed(() => SKINS.find((s) => s.id === settings.skin) ?? SKINS[1]!)

/** Win98 / WinXP 自带固定底色：这两套下"内容底色 / 不透明度"不生效，要如实告诉用户 */
const fixedTintSkin = computed(() => SKINS_WITH_FIXED_TINT.includes(settings.skin))

/* ── 文字格式：汉字 / 蒙古文 各一套 ────────────────────────────
   字体×2、字重×2、间距×2 都由 settings store 写进 <html> 的 CSS 变量：
   汉字在 styles/typography.css，蒙文在 styles/mongolian.css。
   蒙文那栏没有"字距"——字母是连写的，拉字距会切断连写，只保留"词距"。 */
const typeCustom = computed(() => settings.typeIsCustom())

/**
 * 这台机器装了哪些候选字体。
 * 用 FontFace(local(...)).load() 探测 —— 不能用 document.fonts.check()：
 * 它对根本不存在的家族也返回 true（实测过），会把"未安装"误报成可用。
 */
const fontProbed = ref<Record<string, boolean>>({})

function probeLocalFont(family: string): Promise<boolean> {
  if (typeof FontFace === 'undefined') return Promise.resolve(true)
  try {
    return new FontFace('mw-probe', `local("${family}")`)
      .load()
      .then(() => true)
      .catch(() => false)
  } catch {
    return Promise.resolve(false)
  }
}

onMounted(async () => {
  const families = [...ZH_FONTS, ...MN_FONTS]
    .map((f) => f.probe)
    .filter((p): p is string => Boolean(p))
  const checked = await Promise.all(
    families.map(async (family) => [family, await probeLocalFont(family)] as const)
  )
  fontProbed.value = Object.fromEntries(checked)
})

/** 没有 probe 的选项（内置白体 / 跟随风格 / 系统默认）一定可用 */
function fontUsable(f: { probe?: string }) {
  return !f.probe || fontProbed.value[f.probe] !== false
}

/** 间距滑杆：值本身就是 em / 倍数，不需要换算 */
function onZhTrackInput(event: Event) {
  const v = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(v)) settings.set('zhTrack', v)
}
function onZhLineInput(event: Event) {
  const v = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(v)) settings.set('zhLine', v)
}
function onMnTrackInput(event: Event) {
  const v = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(v)) settings.set('mnTrack', v)
}
function onMnLineInput(event: Event) {
  const v = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(v)) settings.set('mnLine', v)
}

function resetTypography() {
  settings.resetType()
  showToast('ok', '文字格式已恢复默认')
}

/** 预览块里"背景照片"的样式：有自定义背景就用真的，没有就用默认渐变 */
const previewBgStyle = computed(() => {
  const url = user.user?.background
  const base = {
    filter: `blur(${settings.bgBlur}px) saturate(1.04)`,
    transform: 'scale(1.06)',
  }
  return url ? { ...base, backgroundImage: `url(${url})` } : base
})

/** 收起 / 展开横幅（存 settings，云同步） */
function toggleBannerCollapsed() {
  settings.set('bannerCollapsed', !settings.bannerCollapsed)
}

/* ── 个人头像 ──────────────────────────────────────────────────
   头像**不自动轮转**：只在用户更换时才变，而更换受"每分钟一次"的冷却限制。
   冷却由**服务端**强制（PATCH /api/users/me 返回 429），这里的倒计时只是提示。 */
const AVATAR_COOLDOWN_MS = 60_000

/** 每秒走一格，用来算冷却剩余秒数 */
const nowTick = ref(Date.now())
let avatarTick: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  avatarTick = setInterval(() => (nowTick.value = Date.now()), 1000)
})
onBeforeUnmount(() => clearInterval(avatarTick))

const avatarCooldownLeft = computed(() => {
  const last = Date.parse(user.user?.avatarUpdatedAt ?? '')
  if (!Number.isFinite(last)) return 0
  const left = AVATAR_COOLDOWN_MS - (nowTick.value - last)
  return left > 0 ? Math.ceil(left / 1000) : 0
})

/** 没设头像时按用户名取色，保证每个用户有稳定的默认头像 */
const avatarSeed = computed(() => {
  const n = user.user?.displayName || user.user?.username || ''
  let h = 0
  for (const ch of n) h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 997
  return h
})

const avatarDraft = ref('')
watch(
  () => user.user?.avatar,
  (v) => {
    if (v !== undefined) avatarDraft.value = String(v ?? '')
  },
  { immediate: true }
)

const avatarSaving = ref(false)
const avatarMsg = ref('')

/* ── 上传头像图片 ──────────────────────────────────────────────
   先把图压到 256px 再传：一是省流量，二是 base64 会膨胀约 1.37 倍，
   不压的话大图容易撞上服务端 1MB 的请求体上限。 */
const avatarUploading = ref(false)
const avatarFileEl = ref<HTMLInputElement | null>(null)
/** 正在裁剪的文件（非空就显示裁剪窗） */
const cropFile = ref<File | null>(null)

function pickAvatarFile() {
  if (avatarCooldownLeft.value > 0 || avatarUploading.value) return
  avatarFileEl.value?.click()
}

function onAvatarFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // 清空，允许再次选同一个文件
  if (!file) return
  if (!file.type.startsWith('image/')) {
    avatarMsg.value = '请选择图片文件'
    showToast('err', avatarMsg.value)
    return
  }
  cropFile.value = file // 先进裁剪窗
}

async function onCropDone(dataUrl: string) {
  cropFile.value = null
  avatarUploading.value = true
  avatarMsg.value = ''
  try {
    await user.uploadAvatarFile(dataUrl)
    avatarDraft.value = String(user.user?.avatar ?? '')
    avatarMsg.value = '头像已上传'
    showToast('ok', '头像已上传')
  } catch (err) {
    avatarMsg.value = err instanceof ApiError ? err.message : '上传失败'
    showToast('err', avatarMsg.value)
  } finally {
    avatarUploading.value = false
  }
}

async function saveAvatar() {
  if (avatarCooldownLeft.value > 0 || avatarSaving.value) return
  avatarSaving.value = true
  avatarMsg.value = ''
  try {
    await user.patch({ avatar: avatarDraft.value.trim() })
    avatarMsg.value = '头像已更新'
    showToast('ok', '头像已更新')
  } catch (err) {
    avatarMsg.value = err instanceof ApiError ? err.message : '头像更新失败'
    showToast('err', avatarMsg.value)
  } finally {
    avatarSaving.value = false
  }
}

/** 退出登录：先让后端作废 token，再回首页 */const signOut = async () => {
  await user.logout()
  await router.push('/')
}

/* ────────── 查词面板：跨所有单词本查（词形/释义/笔记/标签） ────────── */
const keyword = ref('')
const results = ref<WordbookEntry[]>([])
/** 标准词典的命中（和"我的词库"分开显示） */
const dictResults = ref<DictWord[]>([])
/**
 * 标准词典这一路自己的错误和条数。
 * 接口 404 / 500、或后端词典数据没导入，都必须**说出来** ——
 * 以前请求失败只是把结果清空，界面上一律显示"没有匹配"，
 * 看着就是"词典功能坏了"却完全不知道为什么（部署上就是这么踩的坑）。
 */
const dictError = ref('')
const dictTotal = ref<number | null>(null)
const searching = ref(false)
const searchError = ref('')
let searchTimer: ReturnType<typeof setTimeout> | undefined

/** 查词框横排 / 竖排（竖排时像蒙文那样竖着）。
 *  竖排偏好存 settings store（云同步）；这里只引用，改动走 settings.set。 */
const searchVertical = computed(() => settings.searchVertical)

/**
 * 输入里出现蒙文（U+1800–U+18AF 是蒙文区；U+202F 是蒙文里常用的窄不换行空格）
 * 就自动切成竖排 —— 蒙文竖写才连得上字，横排会断。
 * 手动开关与自动检测取"或"：检测到蒙文就一定竖排，不让它被手动关掉。
 */
const hasMongolian = computed(() => /[\u1800-\u18AF\u202F]/.test(keyword.value))
const inputVertical = computed(() => searchVertical.value || hasMongolian.value)

/* ── 搜索范围 ──────────────────────────────────────────────────
   默认"全部"（哪儿都查）。限定范围能明显减少噪音：
   比如查一个词形，却命中某条笔记里提过一嘴的释义。
   词组 / 例句这两档搜的是 extras JSON 里的内容 —— 以前压根搜不到。 */
const SEARCH_SCOPES = [
  { id: 'all', label: '全部', hint: '词形 / 释义 / 词组 / 例句 / 笔记 / 标签' },
  { id: 'text', label: '词形', hint: '只看词形与转写' },
  { id: 'meaning', label: '释义', hint: '只看释义' },
  { id: 'phrase', label: '词组', hint: '只看词组（含译文）' },
  { id: 'example', label: '例句', hint: '只看例句（含译文与来源）' },
  { id: 'note', label: '笔记', hint: '只看笔记' },
  { id: 'tags', label: '标签', hint: '只看标签' },
] as const

type ScopeId = (typeof SEARCH_SCOPES)[number]['id']
type MatchId = 'fuzzy' | 'exact'

/** 查词范围 / 匹配方式：存 settings store（云同步），这里只做只读别名 */
const searchScope = computed<ScopeId>(() => settings.searchScope as ScopeId)
const searchMatch = computed<MatchId>(() => (settings.searchMatch === 'exact' ? 'exact' : 'fuzzy'))

/** 查询词个数（>1 时界面提示"同时包含"） */
const queryWordCount = computed(() => keyword.value.trim().split(/\s+/).filter(Boolean).length)

function setScope(id: ScopeId) {
  settings.set('searchScope', id)
  if (keyword.value.trim()) void runSearch()
}

function setMatch(id: MatchId) {
  settings.set('searchMatch', id)
  if (keyword.value.trim()) void runSearch()
}

const runSearch = async () => {
  const q = keyword.value.trim()
  if (!q) {
    results.value = []
    dictResults.value = []
    dictError.value = ''
    dictTotal.value = null
    searchError.value = ''
    return
  }
  searching.value = true
  searchError.value = ''
  dictError.value = ''
  dictTotal.value = null
  // 两路并行：自己的词库 + 标准词典（都带上范围与匹配方式）
  const [mine, dict] = await Promise.allSettled([
    searchEntries(q, 50, searchScope.value, searchMatch.value),
    request<{ items: DictWord[]; total?: number }>(
      `/words/search?q=${encodeURIComponent(q)}&scope=${searchScope.value}&match=${searchMatch.value}`
    ),
  ])
  if (mine.status === 'fulfilled') {
    results.value = mine.value.items
  } else {
    results.value = []
    searchError.value = mine.reason instanceof ApiError ? mine.reason.message : '查询自己的词库失败'
  }
  if (dict.status === 'fulfilled') {
    dictResults.value = dict.value.items
    // 一条都没命中时后端会带上库里总条数：0 就是"词典数据没导入"，不是"没匹配"
    dictTotal.value = dict.value.total ?? null
  } else {
    dictResults.value = []
    dictError.value = dict.reason instanceof ApiError ? dict.reason.message : '标准词典查询失败'
  }
  searching.value = false
}

watch(keyword, () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => void runSearch(), 300)
})

/* ────────── 词库面板：新建 / 编辑 / 删除单词本 ────────── */
const newBookName = ref('')
const newBookDesc = ref('')

const createBook = async () => {
  const name = newBookName.value.trim()
  if (!name) return
  const book = await wordbooks.createBook(name, newBookDesc.value.trim() || undefined)
  if (book) {
    newBookName.value = ''
    newBookDesc.value = ''
    // 新建完立刻在右侧选中它，直接就能加词条（否则右侧还停在上一本，容易以为没建成）
    selectBook(book.id)
  }
}

const confirmRemoveBook = async (id: number, name: string) => {
  if (!window.confirm(`删除单词本「${name}」？里面的词条会一起删掉。`)) return
  await wordbooks.removeBook(id)
}

/* ────────── 学习面板：补记今天 ────────── */
const logDraft = ref({ newCount: 0, reviewCount: 0, minutes: 0, note: '' })
const logging = ref(false)
const logMsg = ref('')

const submitLog = async () => {
  logging.value = true
  logMsg.value = ''
  const day = new Date().toISOString().slice(0, 10)
  const ok = await profile.log(day, {
    newCount: logDraft.value.newCount,
    reviewCount: logDraft.value.reviewCount,
    minutes: logDraft.value.minutes,
    note: logDraft.value.note,
  })
  logMsg.value = ok ? '已记下' : profile.error
  logging.value = false
}

/* ────────── 设置面板：详细资料 ────────── */
const profileDraft = ref({ displayName: '', email: '', bio: '' })
const savingProfile = ref(false)
const profileMsg = ref('')

const saveProfile = async () => {
  savingProfile.value = true
  profileMsg.value = ''
  try {
    await user.patch({
      displayName: profileDraft.value.displayName,
      email: profileDraft.value.email,
      bio: profileDraft.value.bio,
    })
    profileMsg.value = '已保存'
  } catch (err) {
    profileMsg.value = err instanceof ApiError ? err.message : '保存失败'
  } finally {
    savingProfile.value = false
  }
}

/* ────────── 设置面板：账号安全（密保 + 改密码，P4.12）──────────
   密保是"忘掉密码能自己捡回来"的唯一途径：答对了直接重设密码并登录。
   所以设和清都得验当前密码 —— 光拿到一台没锁屏的设备不该能改掉它。 */
const secQuestions = ref<SecurityQuestionMeta[]>([])
/** 当前密保问题文本（'' = 还没设） */
const secQuestion = ref('')
const secUpdatedAt = ref('')
const secLoading = ref(false)
const secMsg = ref('')
const secFormOn = ref(false)
const secDraft = ref({ questionId: 'hometown', custom: '', answer: '', password: '' })

const pwdDraft = ref({ current: '', next: '', confirm: '' })
const pwdSaving = ref(false)
const pwdMsg = ref('')

/** 进设置面板时才拉一次：密保问题清单 + 自己的密保状态 */
async function loadSecurity() {
  if (secLoading.value || secQuestions.value.length > 0) return
  secLoading.value = true
  try {
    const res = await fetchSecurity()
    secQuestions.value = res.questions ?? []
    secQuestion.value = res.question ?? ''
    secUpdatedAt.value = res.updatedAt ?? ''
  } catch {
    /* 拿不到只是这一块不可用，不挡整个设置面板 */
  } finally {
    secLoading.value = false
  }
}

async function saveSecurity() {
  if (!secDraft.value.answer.trim() || secDraft.value.password.length < 1) return
  secLoading.value = true
  secMsg.value = ''
  try {
    await user.saveSecurity({
      password: secDraft.value.password,
      secQuestionId: secDraft.value.questionId,
      secQuestionCustom: secDraft.value.custom.trim(),
      secAnswer: secDraft.value.answer.trim(),
    })
    const res = await fetchSecurity()
    secQuestion.value = res.question ?? ''
    secUpdatedAt.value = res.updatedAt ?? ''
    secDraft.value = { questionId: 'hometown', custom: '', answer: '', password: '' }
    secFormOn.value = false
    secMsg.value = '密保已设置 —— 忘密码时可以在登录页自己重设了'
  } catch (err) {
    secMsg.value = err instanceof ApiError ? err.message : '设置失败'
  } finally {
    secLoading.value = false
  }
}

async function dropSecurity() {
  if (!secDraft.value.password) return
  secLoading.value = true
  secMsg.value = ''
  try {
    await user.dropSecurity(secDraft.value.password)
    secQuestion.value = ''
    secDraft.value = { questionId: 'hometown', custom: '', answer: '', password: '' }
    secMsg.value = '已清除密保'
  } catch (err) {
    secMsg.value = err instanceof ApiError ? err.message : '清除失败'
  } finally {
    secLoading.value = false
  }
}

async function doChangePassword() {
  if (pwdDraft.value.next !== pwdDraft.value.confirm) {
    pwdMsg.value = '两次输入的新密码不一样'
    return
  }
  pwdSaving.value = true
  pwdMsg.value = ''
  try {
    await user.changePassword(pwdDraft.value.current, pwdDraft.value.next)
    pwdDraft.value = { current: '', next: '', confirm: '' }
    pwdMsg.value = '密码已改 —— 其它设备上的登录全部作废，需要重新登录'
  } catch (err) {
    pwdMsg.value = err instanceof ApiError ? err.message : '修改失败'
  } finally {
    pwdSaving.value = false
  }
}

/* ────────── 词库：层层递进 ────────────────────────────────────
   三级：单词本 → 词条（只给摘要）→ 词条详情（笔记 / 变形 / 例句 / 词组）。
   · 桌面：左栏本列表 + 右栏词条列表，详情是手风琴（点摘要展开）；
   · 窄屏：一次只显示一层（.lib[data-level] 控制），否则两栏上下堆叠会把
     词条区压到几十像素高 —— 这就是「词库显示不全」的根因。 */
const openEntryId = ref<number | null>(null)
const libLevel = computed(() => (wordbooks.openBook ? 'entries' : 'books'))

const toggleEntry = (id: number) => {
  openEntryId.value = openEntryId.value === id ? null : id
}

/** 在词库面板里选中/浏览某个单词本（不弹窗，右侧直接渲染词条） */
const selectBook = (id: number) => {
  libQuery.value = ''
  openEntryId.value = null
  void wordbooks.open(id)
}

/** 窄屏下从「词条层」退回「单词本层」 */
const backToBooks = () => {
  openEntryId.value = null
  libQuery.value = ''
  wordbooks.closeBook()
}

/** 打开某个单词本：切到「词库」面板并选中它（查词结果里点来源用） */
const openBook = (id: number) => {
  const idx = sections.value.findIndex((s) => s.id === 'library')
  if (idx >= 0) active.value = idx
  openEntryId.value = null
  void wordbooks.open(id)
}

/* ────────── 分享码弹窗（词库/公共资源每本书一个入口） ────────── */
const shareOpen = ref(false)
type ShareTarget = {
  id: number
  name: string
  visibility: BookVisibility
  reviewStatus: ReviewStatus
  shareCode?: string
}
const shareTarget = ref<ShareTarget | null>(null)
const openShare = (book: ShareTarget) => {
  shareTarget.value = book
  shareOpen.value = true
}

/** 输入别人的分享码（导航栏底部入口） */
const shareCodeOpen = ref(false)

/* ────────── 词库面板：右侧词条列表（本内查询 + 删除） ────────── */
const libQuery = ref('')
let libTimer: ReturnType<typeof setTimeout> | undefined
watch(libQuery, (value) => {
  const b = wordbooks.openBook
  if (!b) return
  clearTimeout(libTimer)
  libTimer = setTimeout(() => void wordbooks.open(b.id, value), 300)
})

/** 删除词条（带确认） */
const removeEntry = async (entry: { id: number; text: string }) => {
  const b = wordbooks.openBook
  if (!b) return
  if (!window.confirm(`删除「${entry.text}」？`)) return
  await wordbooks.removeEntry(b.id, entry.id)
}

/**
 * 把当前单词本导出成 CSV。
 * 单独取一次整本（limit 顶到 2000）—— 右侧那份是"本内查询"过滤过的，拿它导出会漏词。
 */
const exporting = ref(false)
const exportBook = async () => {
  const book = wordbooks.openBook
  if (!book || exporting.value) return
  exporting.value = true
  try {
    const full = await getBook(book.id, undefined, 2000)
    const { csv, rows } = buildWordbookCsv(full.entries)
    const name = csvFileName(book.name)
    downloadCsv(name, csv)
    showToast('ok', rows > 0 ? `已导出 ${rows} 条到 ${name}` : '这个本子还没有词条，已导出空表头')
  } catch (err) {
    showToast('err', err instanceof ApiError ? err.message : '导出失败')
  } finally {
    exporting.value = false
  }
}

/* ────────── 公开词本：作者侧徽章 ──────────
   可见性/审核状态直接写在单词本那一行上，点徽章就是「公开设置」的入口。
   刻意不用 emoji：全站强制了 Mongolian Baiti 字体，emoji 会退化成单色方框，
   状态靠下面的颜色区分（is-public / is-pending / is-link / is-bad）。 */
function visLabel(b: { visibility: string; reviewStatus: string }): string {
  if (b.visibility === 'hidden') return '已下架'
  if (b.visibility === 'private') return '私有'
  if (b.visibility === 'unlisted') return '链接可见'
  if (b.reviewStatus === 'pending') return '待审核'
  if (b.reviewStatus === 'approved') return '已公开'
  if (b.reviewStatus === 'rejected') return '被拒绝'
  return '公开'
}

function visTitle(b: { visibility: string; reviewStatus: string; reviewNote?: string }): string {
  if (b.visibility === 'hidden') return `已被站主下架${b.reviewNote ? `：${b.reviewNote}` : ''}（点开看公开设置）`
  if (b.visibility === 'private') return '只有你自己能看到 —— 点这里可以公开'
  if (b.visibility === 'unlisted') return '拿到链接的人能看，不进公共列表、不需要审核'
  if (b.reviewStatus === 'pending') return '已提交，等待站主审核'
  if (b.reviewStatus === 'approved') return '已公开：出现在「公共资源」里，别人可以收藏'
  if (b.reviewStatus === 'rejected') return `审核未通过${b.reviewNote ? `：${b.reviewNote}` : ''}（改完可重新提交）`
  return '点这里设置公开'
}

function visClass(b: { visibility: string; reviewStatus: string }): string {
  if (b.visibility === 'hidden' || b.reviewStatus === 'rejected') return 'is-bad'
  if (b.visibility === 'public' && b.reviewStatus === 'approved') return 'is-public'
  if (b.visibility === 'public' && b.reviewStatus === 'pending') return 'is-pending'
  if (b.visibility === 'unlisted') return 'is-link'
  return ''
}

/* ────────── 公开词本审核（只有站主看得到；后端每个接口还会再校验）────── */
const isAdmin = computed(() => user.user?.role === 'admin')
const reviewItems = ref<ReviewItem[]>([])
const reviewPending = ref(0)
const reviewLoading = ref(false)
const reviewError = ref('')

async function loadReview() {
  if (!isAdmin.value) return
  reviewLoading.value = true
  reviewError.value = ''
  try {
    const [{ items }, count] = await Promise.all([listReviews('pending'), reviewCount()])
    reviewItems.value = items
    reviewPending.value = count.pending
  } catch (err) {
    reviewError.value = err instanceof ApiError ? err.message : '拉取待审列表失败'
  } finally {
    reviewLoading.value = false
  }
}

/* 登录态/角色就绪后拉一次待审列表（站主才有） */
watch(isAdmin, (yes) => {
  if (yes) void loadReview()
}, { immediate: true })

async function decide(item: ReviewItem, action: ReviewAction) {  let note = ''
  if (action !== 'approve') {
    const input = window.prompt(
      action === 'reject' ? '拒绝原因（会显示给作者，可留空）' : '下架原因（会显示给作者，可留空）',
      ''
    )
    if (input === null) return
    note = input.trim()
  }
  try {
    await decideReview(item.book.id, action, note, item.kind)
    const verb = action === 'approve' ? '已通过' : action === 'reject' ? '已拒绝' : '已下架'
    showToast(action === 'approve' ? 'ok' : 'warn', `${verb}「${reviewTitle(item)}」`)
    await loadReview()
  } catch (err) {
    showToast('err', err instanceof ApiError ? err.message : '审核操作失败')
  }
}

/* ────────── 词典条目：详细信息 + 变形关联 ────────── */
/** 展开哪一条词典条目的详细信息 */
const dictDetailId = ref<number | null>(null)

/**
 * 交叉引用目标词形。
 * MH_ALL 里这类条目长这样：
 *   →  ᠠ ᠬᠠᠢ(本段:1c)        （见某某）
 *   ＝ ᠡᠷᠯᠢᠭ ᠬᠠᠭᠠᠨ(本段:157a) （等同于某某）
 * 箭头/等号后面的蒙文就是目标词形，可以直接查过去。
 * 但像 (本段:971c) 这种只有位置、没有词形的，跳不过去（页码索引没导入）。
 */
const refTarget = (meaning: string): string => {
  const matched = /(?:→|＝|->)\s*([\u1800-\u18AF\u202F][\u1800-\u18AF\u202F\s]*)/.exec(String(meaning ?? ''))
  return matched?.[1]?.trim() ?? ''
}

/** 只有位置、没有词形的引用（用来给出明确说明，而不是留一个点不动的按钮） */
const hasPositionRef = (meaning: string) => /本段\s*[:：]/.test(String(meaning ?? '')) && !refTarget(meaning)

/** 「变形关联」：拿词形再查一次 —— 精确/前缀匹配会把同根词、变形和词组一起带出来 */
function showFamily(word: string) {
  keyword.value = word
  void runSearch()
}

/**
 * 只保留与查询词相关的义项。
 * MH_ALL 的词条释义常是一大段多义项文本（①…②…◇…），里面夹着大量
 * **别的词**的例句和词组 —— 整段显示出来，用户会以为"搜出来都是别的词"。
 * 按义项标记切开，只留包含查询词的那些；一条都不含时才截断显示。
 */
function relevantMeaning(meaning: string, query: string): string {
  const text = String(meaning ?? '')
  const q = String(query ?? '').trim()
  if (!text || !q) return text
  const alt = q.replace(/ /g, '\u202F')
  const parts = text.split(/(?=[①-⑳]|◇)/).filter((part) => part.trim() !== '')
  const hit = parts.filter((part) => part.includes(q) || part.includes(alt))
  if (hit.length > 0) return hit.join(' ')
  return text.length > 160 ? `${text.slice(0, 160)}…` : text
}

/**
 * 把中蒙混排的文本拆成「蒙文块 / 非蒙文块」。
 * 蒙文块（例句、词组里的蒙文）要竖排显示，中文和标点保持横排 ——
 * 词典释义里就是这种混排：中文义项 + 蒙文例句 + 中文翻译。
 * 用带捕获组的 split，捕获到的蒙文段会留在结果里。
 */
/**
 * 蒙文 / 非蒙文分段 —— 切分规则只在 utils/mongolian.ts 一处实现。
 * 这里包一层只是为了保留 `{ mn, text }` 这个老数据结构（弹窗里的逐词按钮要用）；
 * 注意：**不再**往文本里插 U+200B。零宽空格会留在 textContent 里污染复制和查词，
 * 插在 NNBSP 与 ZWJ 之间还会把后缀的连写拆掉（见 mongolian.ts 文件头）。
 */
const mnRuns = (text: string) =>
  splitMnRuns(text).map((run) => ({ mn: run.mn, text: run.parts.map((p) => p.text).join('') }))

/* ────────── 把标准词典的条目收藏进自己的词本 ────────── */
const favoriteTarget = ref<number | null>(null)
const favoriteMsg = ref('')
/** 这条提示属于哪个词典条目 —— 不然一个全局 ref 会让列表里**每一张卡**都显示它 */
const favoriteMsgFor = ref<number | null>(null)

/* 操作提示浮层：收藏这种"点一下就完事"的动作，必须有明确成败反馈 */
const toast = ref<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null)
let toastTimer: ReturnType<typeof setTimeout> | undefined
function showToast(kind: 'ok' | 'warn' | 'err', text: string) {
  toast.value = { kind, text }
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toast.value = null), 3200)
}

/** 窄屏（≤720px）：词库是「一层一屏」，桌面的两栏预选在这里会把第一层跳过去 */
const narrow = ref(false)
const mqNarrow = window.matchMedia('(max-width: 720px)')
const syncNarrow = () => {
  narrow.value = mqNarrow.matches
}
syncNarrow()
mqNarrow.addEventListener('change', syncNarrow)
onBeforeUnmount(() => mqNarrow.removeEventListener('change', syncNarrow))

// 默认选中第一本；词本列表是异步来的，所以跟着它兜底
watch(
  () => wordbooks.books.length,
  () => {
    if (favoriteTarget.value === null && wordbooks.books[0]) favoriteTarget.value = wordbooks.books[0].id
    // 桌面右侧要有内容，默认打开第一本；窄屏不要 —— 否则用户永远见不到
    // 「单词本」这一层，进来就是某个本子的词条（层层递进的第一层被跳过）
    if (narrow.value) return
    if (!wordbooks.openBook && wordbooks.books[0]) void wordbooks.open(wordbooks.books[0].id)
  },
  { immediate: true }
)

async function favorite(word: DictWord) {
  const bookId = favoriteTarget.value
  if (!bookId) {
    favoriteMsg.value = '先去「词库」建一个单词本'
    showToast('warn', '先去「词库」建一个单词本')
    return
  }
  favoriteMsg.value = ''
  favoriteMsgFor.value = word.id
  const target = word.headword.trim()

  // 先查重：同一个词形只要已经在任意一本里，就不再收第二遍。
  // 用 /api/search/entries（跨全部词本），所以换本收藏也能查出来。
  try {
    const found = (await searchEntries(target)).items
    const dup = found.find((entry) => entry.text.trim() === target)
    if (dup) {
      const where = wordbooks.books.find((b) => b.id === dup.wordbookId)?.name ?? '词库'
      favoriteMsg.value = `「${target}」已经收在「${where}」里了`
      showToast('warn', favoriteMsg.value)
      return
    }
  } catch {
    // 查重失败不挡住收藏（网络抖一下不该让人收不了词）
  }

  // 词典条目 → 自己词条：音标、西里尔这些信息塞进笔记，别丢
  const noteLines = [
    word.ipa ? `音标：${word.ipa}` : '',
    word.cyrillic ? `西里尔：${word.cyrillic}` : '',
    '来源：标准词典（MH_ALL）',
  ].filter(Boolean)
  const examples = (word.examples ?? []).map((ex) => ({ mn: ex.mn, zh: ex.zh }))

  // 词典条目的 meaning 里混着例句（蒙文句 + 译文），只取前面的定义部分。
  // 例句/词组已经单独存进 examples 了 —— 再塞一遍词义里就是重复。
  const mnAt = word.meaning.search(/[\u1800-\u18AF]/)
  const pureMeaning =
    mnAt > 0
      ? word.meaning.slice(0, mnAt).trim().replace(/[：:，,；;、\s]+$/, '')
      : word.meaning.trim()

  const created = await wordbooks.addEntry(bookId, {
    text: target,
    phonetic: word.phonetic,
    meaning: (pureMeaning || word.meaning).slice(0, 300),
    note: noteLines.join('\n'),
    tags: word.pos ? [word.pos] : [],
    // 词典条目自带的例句/词组一起收进来，别只留一个光秃秃的词
    examples,
  })
  const name = wordbooks.books.find((b) => b.id === bookId)?.name ?? ''
  if (created) {
    favoriteMsg.value = `已收藏到「${name}」${examples.length ? `（含 ${examples.length} 条例句/词组）` : ''}`
    showToast('ok', favoriteMsg.value)
  } else {
    favoriteMsg.value = wordbooks.error
    showToast('err', wordbooks.error || '收藏失败')
  }
}

/* ────────── 背单词：详细信息 + 变形关联 ────────── */
/** 背单词弹窗是否打开（答题流程已整体搬进 StudyModal） */
const studyOpen = ref(false)
const detailOpen = ref(false)
/** 点某个变形后，在词库里找到的对应词条 */
const related = ref<WordbookEntry | null>(null)
const relatedMsg = ref('')

async function lookupForm(form: string) {
  detailOpen.value = true
  related.value = null
  relatedMsg.value = ''
  try {
    const found = (await searchEntries(form)).items
    if (found.length > 0) related.value = found[0] ?? null
    else relatedMsg.value = `词库里还没有单独收录「${form}」`
  } catch (err) {
    relatedMsg.value = err instanceof ApiError ? err.message : '查询失败'
  }
}

// 翻到下一张就把详情收起来，免得带着上一张的关联
watch(
  () => session.index,
  () => {
    detailOpen.value = false
    related.value = null
    relatedMsg.value = ''
  }
)

/**
 * 把蒙文句子拆成词，好让每个词都能点。
 * raw 原样显示（带标点），lookup 去掉尾随标点再查 —— 统一走 utils/mongolian。
 * 那里处理了 NNBSP+ZWJ 的后缀连接：不会把后缀拆成一个查不到的单字。
 */
const wordTokens = (text: string) => mnWords(text)

/* ────────── 全局：点页面上任意蒙文单词 → 弹窗查词 ──────────
   做法：用 caretRangeFromPoint 从点击坐标反查文本节点和偏移，
   再向左右扩到「非蒙文字符」为止，就得到光标下那个词。
   不依赖任何 data 属性，所以正文、例句、笔记、词典释义里的蒙文都能点。 */
/* U+202F（窄不换行空格）**不是词的一部分** —— 它是词间分隔（同时是"后缀连接"信号）。
   之前把它算进蒙文字符集，导致取词时跨过词边界、整句被当成一个词。
   ZWJ/ZWNJ/MVS（U+200C–U+200E）属于词内，保留。 */
const MW_CHAR = /[\u1800-\u18AF\u200C\u200D\u200E]/

const popup = ref<{ x: number; y: number; word: string } | null>(null)
const popupResult = ref<DictWord[]>([])
const popupLoading = ref(false)

/**
 * 弹窗位置：贴着鼠标点击点，但**钳制在视口内**。
 * 之前没钳制，点屏幕右侧的词时卡片被推出屏幕外、只剩一条贴在边上，
 * 看起来就像个侧边栏 —— 弹窗就得有弹窗的样子。
 */
const popupStyle = computed(() => {
  const point = popup.value
  if (!point) return {}
  const width = 336
  const height = 260
  const left = Math.max(10, Math.min(point.x + 14, window.innerWidth - width - 10))
  const top = Math.max(10, Math.min(point.y + 14, window.innerHeight - height - 10))
  return { left: `${left}px`, top: `${top}px` }
})

function wordAtPoint(x: number, y: number): string {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  let node: Node | null = null
  let offset = 0
  const range = doc.caretRangeFromPoint?.(x, y)
  if (range) {
    node = range.startContainer
    offset = range.startOffset
  } else {
    const pos = doc.caretPositionFromPoint?.(x, y)
    if (pos) {
      node = pos.offsetNode
      offset = pos.offset
    }
  }
  if (!node || node.nodeType !== Node.TEXT_NODE) return ''
  const text = node.textContent ?? ''
  let start = offset
  let end = offset
  while (start > 0 && MW_CHAR.test(text[start - 1] ?? '')) start -= 1
  while (end < text.length && MW_CHAR.test(text[end] ?? '')) end += 1
  return text
    .slice(start, end)
    .replace(/[\u202F]/g, '')
    .replace(/\u200B/g, '') // 显示层插入的断点，不是词的一部分
    .trim()
}

/** 弹窗里的查询（抽出公共部分，供"点页面单词"和"点弹窗内单词"共用） */
async function runPopupSearch(word: string) {
  popupResult.value = []
  popupLoading.value = true
  try {
    const res = await request<{ items: DictWord[] }>(
      `/words/search?q=${encodeURIComponent(word)}&limit=5`
    )
    popupResult.value = res.items
  } catch {
    popupResult.value = []
  } finally {
    popupLoading.value = false
  }
}

/**
 * 点页面上任意蒙文单词 → 弹查词窗。
 *
 * 2026-11-25：这个监听必须挂在**捕获阶段**（addEventListener 第三个参数 true）。
 * 之前挂冒泡，点在按钮上时按钮自己的 @click 会先把界面改掉 ——
 * 例如「重新取词」一点就把单词卡换成"正在取今天的词…"，
 * 等事件冒到 document 时按钮连同那串蒙文已经从 DOM 里没了，
 * caretRangeFromPoint 落到新文案上（中文），取到的词是空，查词窗就不弹。
 * 捕获阶段跑在按钮的 @click 之前，DOM 还是点击时那一份，词就能正常取到。
 */
async function lookupAtPoint(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  // 点在弹窗自己身上就不管
  if (target?.closest('.word-popup')) return
  // 背单词弹窗里**禁用**选词查词：一查就把答案漏了（拼写/填空尤其致命）
  if (target?.closest('.sm')) return
  // 单词卡：点击是「翻面」，不能再同时弹查词，否则一次点击两个反应
  if (target?.closest('.wcard')) return
  const word = wordAtPoint(event.clientX, event.clientY)
  if (!word) {
    popup.value = null
    return
  }
  popup.value = { x: event.clientX, y: event.clientY, word }
  await runPopupSearch(word)
}

/** 在弹窗里继续下钻：点弹窗内例句中的单词，就地查它（位置不变） */
async function popupLookup(word: string) {
  const current = popup.value
  popup.value = { x: current?.x ?? 200, y: current?.y ?? 200, word }
  await runPopupSearch(word)
}

/* 捕获阶段：按钮的 @click 改 UI 之前先把词取走（见 lookupAtPoint 的注释） */
onMounted(() => document.addEventListener('click', lookupAtPoint, true))
onBeforeUnmount(() => document.removeEventListener('click', lookupAtPoint, true))

const progress = computed(() => {
  const done = Math.min(study.dailyReview, 12)
  const goal = study.dailyNew + study.dailyReview || 1
  return Math.round((done / goal) * 100)
})

/* ── 时长展示（P4.18）───────────────────────────────────────────
   后端每分钟同步一次 minutes，但 seconds 才是精确值。
   不到 1 分钟时要显示秒 —— 否则"背了 40 秒"看起来像没记录。 */
function splitDuration(totalSeconds: number) {
  const s = Math.max(0, Math.round(totalSeconds || 0))
  return { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 }
}
const todayDur = computed(() =>
  splitDuration(profile.stats?.today?.seconds ?? (profile.stats?.today?.minutes ?? 0) * 60)
)
const totalDur = computed(() =>
  splitDuration(profile.stats?.totalSeconds ?? (profile.stats?.totalMinutes ?? 0) * 60)
)

/** 错词数量：会话里已经拿到过准确值就用它，否则用 stats（首次进面板时） */
const weakCount = computed(() =>
  session.weakKnown ? session.weakTotal : (profile.stats?.weakCount ?? 0)
)

/** 打开错词本弹窗 */
const weakOpen = ref(false)

/** 专项背诵：只出错词，不受每日额度限制 */
async function studyWeak() {
  weakOpen.value = false
  // 先把手头这一轮的零碎时长交上去，再换队列（load 会清空计时）
  await session.flushTime()
  await session.load(50, 'weak')
  studyOpen.value = true
}

/** 面板上的「开始背诵 / 再背一轮」 */
function openStudy() {
  // 上一轮已经结束：按按钮上的字面意思直接开新的一轮，
  // 而不是把用户丢回那张成绩单（成绩单上另有「再来一轮」）
  if (session.finished && session.answered) void session.reload()
  studyOpen.value = true
}

/** 关掉背诵弹窗：把今日时长 / 错词数刷新成后端的真实值 */
function closeStudy() {
  studyOpen.value = false
  void profile.load()
}

// 一轮结束（答完最后一张）就先刷一次，用户还停在弹窗里也能看到最新的数字
watch(
  () => session.finished,
  (done) => {
    if (done) void profile.load()
  }
)
</script>

<template>
  <div
    class="main-page"
    :class="{ 'is-nav-collapsed': settings.navCollapsed, 'is-nav-horizontal': settings.navHorizontal }"
  >
    <!-- 手机：固定顶栏 + 抽屉式导航（桌面完全不出现） -->
    <header class="m-bar">
      <button type="button" class="m-bar__btn" aria-label="打开菜单" @click="mobileNavOpen = true">
        <span class="m-bar__burger" aria-hidden="true"></span>
      </button>
      <span class="m-bar__title"><T :k="sections[active]?.label ?? ''" /></span>
    </header>
    <div v-if="mobileNavOpen" class="m-scrim" @click="mobileNavOpen = false"></div>

    <!-- 左侧竖导航（可收起、可切换横排 —— 状态随账号云同步） -->
    <nav
      class="side-nav"
      :class="{
        'is-collapsed': settings.navCollapsed,
        'is-horizontal': settings.navHorizontal,
        'is-mobile-open': mobileNavOpen,
      }"
      :aria-label="t('主菜单')"
    >
      <!-- 头部：工具栏 + 用户区。模板（full.html）里这两块包在 .side-nav__head 中并排，
           蒙古文皮肤的侧栏规则全挂在 .side-nav__head 下，所以这里保持同样的包裹层级；
           中文/EN 下这层 div 只是普通容器（display:contents 由 app 样式控制，见下）。 -->
      <div class="side-nav__head">
      <!-- 收起 / 横竖切换（图标 = 导航现在的样子，箭头 = 点下去的动作） -->
      <div class="side-nav__tools">
        <button
          type="button"
          class="side-nav__tool"
          :title="settings.navCollapsed ? '展开导航栏' : '收起导航栏'"
          :aria-label="settings.navCollapsed ? '展开导航栏' : '收起导航栏'"
          :aria-pressed="settings.navCollapsed"
          @click="settings.set('navCollapsed', !settings.navCollapsed)"
        >
          <NavToggleIcon kind="collapse" :on="settings.navCollapsed" :size="16" />
        </button>
        <button
          type="button"
          class="side-nav__tool"
          :title="settings.navHorizontal ? '改成竖排（放在左侧）' : '改成横排（放在顶部）'"
          :aria-label="settings.navHorizontal ? '改成竖排（放在左侧）' : '改成横排（放在顶部）'"
          :aria-pressed="settings.navHorizontal"
          @click="settings.set('navHorizontal', !settings.navHorizontal)"
        >
          <NavToggleIcon kind="orientation" :on="settings.navHorizontal" :size="16" />
        </button>
      </div>

      <!-- 用户区块放最上面：头像/名字是"这是谁的界面"的第一眼信息 -->
      <div class="side-nav__user side-nav__user--top">
        <div class="side-nav__user-row">
          <AutoAvatar
            :name="user.user?.displayName || user.user?.username || ''"
            :value="user.user?.avatar"
            :seed="avatarSeed"
            :size="42"
          />
          <span class="side-nav__user-name">{{ user.user?.displayName || user.user?.username || '—' }}</span>
        </div>
        <button type="button" class="side-nav__logout" @click="signOut"><T>退出登录</T></button>
      </div>
      </div>

      <ul class="side-nav__list">
        <li v-for="(s, i) in navItems" :key="s.id">
          <button
            type="button"
            class="side-nav__item"
            :class="{ 'is-active': i === active }"
            :aria-current="i === active ? 'page' : undefined"
            :title="s.label"
            @click="goTo(i)"
          >
            <span class="side-nav__no">{{ pad(i + 1) }}</span>
            <span class="side-nav__label"><T :k="s.label" /></span>
            <span class="side-nav__en">{{ s.en }}</span>
          </button>
        </li>
      </ul>

      <div class="side-nav__foot">
        <button type="button" class="side-nav__code" :title="t('输入别人给的分享码')" @click="shareCodeOpen = true">
          <span aria-hidden="true">⌨</span>
          <span class="side-nav__code-text"><T>输入分享码</T></span>
        </button>
        <RouterLink to="/" class="side-nav__back"><T>← 返回</T></RouterLink>
        <span class="side-nav__hint"><T>滚轮 / ← → 翻页</T></span>
        <LangSwitch class="side-nav__lang" />
      </div>
    </nav>

    <!-- 中间正文：横向翻动 -->
    <div class="content">
      <div ref="trackEl" class="track" @scroll.passive="onScroll">
        <!-- ① 学习 -->
        <section class="panel">
          <header class="panel__head">
            <span class="panel__no">{{ pad(panelNo('study')) }}</span>
            <h2 class="panel__title"><T>学习</T></h2>
            <span class="panel__en">STUDY</span>
            <button type="button" class="panel__fs" :aria-pressed="isFullscreen" @click="toggleFullscreen">
              {{ t(isFullscreen ? '退出全屏' : '全屏') }}
            </button>
          </header>
          <!-- 结构对齐参考模板 full.html 的学习面板：.panel__body > .hr + .panel__cols(3 列)。
               只调整包裹层与类名，内部数据 / 事件 / 文案一律没动。 -->
          <div class="panel__body">
          <!-- 公共资源汇总（P5）：三类公开资源在这里报数报新，点进去是「公共资源」面板。 -->
          <HomeResources />
          <div class="panel__cols">
            <!-- 第 1 列：今天的任务 + 今日单词卡 -->
            <div class="panel__col">
              <div class="task-line">
                <p class="panel__lead"><T>今天的任务</T></p>
                <div class="stats">
                  <div class="stat">
                    <span class="stat__num">{{ study.dailyNew }}</span>
                    <span class="stat__key"><T>新词目标</T></span>
                  </div>
                  <div class="stat">
                    <span class="stat__num">{{ study.dailyReview }}</span>
                    <span class="stat__key"><T>复习目标</T></span>
                  </div>
                  <div class="stat">
                    <span class="stat__num">{{ profile.stats?.streak ?? 0 }}</span>
                    <span class="stat__key"><T>连续打卡</T></span>
                  </div>
                </div>
              </div>
              <div class="wordcard-line">
                <p class="panel__lead"><T>今日单词卡</T></p>
                <div class="wordcard">
                  <p v-if="wordcard.loading" class="panel__note"><T>正在取今天的词…</T></p>
                  <p v-else-if="wordcard.error" class="panel__note">{{ wordcard.error }}</p>
                  <template v-else-if="wordcard.current">
                    <WordCard
                      :card="wordcard.current"
                      :flipped="wordcard.flipped"
                      :index="wordcard.index"
                      :total="wordcard.total"
                      @flip="wordcard.flip()"
                      @prev="wordcard.prev()"
                      @next="wordcard.next()"
                    />
                    <p class="panel__note">
                      <T>这里只看不记 —— 翻面、前后翻都不算复习，要记进度就点「开始背诵」。</T>
                      <button type="button" class="mini-btn" :disabled="wordcard.loading" @click="void wordcard.load(20)">
                        <T>重新取词</T>
                      </button>
                    </p>
                  </template>
                  <p v-else class="panel__note">
                    <T>今天没有要背的词 —— 去「词库」加几条，或把「每日新词 / 每日复习」调大。</T>
                  </p>
                </div>
              </div>
            </div>

            <!-- 第 2 列：今日记录 + 背单词 + 个人记录（对齐模板）
                 2026-11-25：「背单词」要夹在今日记录和个人记录之间。以前是用
                 CSS grid 把它硬挪到第 2 列，和整列的流式排版打架，三块互相压住；
                 现在直接放进这一列的 DOM，「今日记录 / 背单词 / 个人记录」按同一列
                 自然竖排、间距一致，不再需要任何跨列摆放。 -->
            <div class="panel__col">
              <div class="record-line">
                <p class="panel__lead panel__lead--gap"><T>今日记录</T></p>
                <div class="record-body">
                  <ul class="lines">
                    <template v-if="profile.stats?.today">
                      <li class="line"><span><T>新词</T></span><span class="line__val">{{ profile.stats.today.newCount }}</span></li>
                      <li class="line"><span><T>复习</T></span><span class="line__val">{{ profile.stats.today.reviewCount }}</span></li>
                      <li class="line">
                        <span><T>时长</T></span>
                        <span class="line__val line__val--dur">
                          <template v-if="todayDur.h">{{ todayDur.h }}<T>小时</T></template>
                          <template v-if="todayDur.h || todayDur.m">{{ todayDur.m }}<T>分钟</T></template>
                          <template v-if="!todayDur.h && !todayDur.m">{{ todayDur.s }}<T>秒</T></template>
                        </span>
                      </li>
                      <li class="line"><span><T>备注</T></span><span class="line__val">{{ profile.stats.today.note || '—' }}</span></li>
                    </template>
                    <li v-else class="line"><span><T>今天还没记录</T></span><span class="line__val">—</span></li>
                  </ul>
                </div>
                <p v-if="logMsg || profile.loading" class="panel__note">
                  <span v-if="logMsg" class="sync sync--ok">{{ logMsg }}</span>
                  <span v-else-if="profile.loading" class="sync sync--busy"><T>读取中…</T></span>
                </p>
              </div>
              <div class="study-line">
                <p class="panel__lead panel__lead--gap"><T>背单词</T></p>
                <p class="panel__note">
                  <template v-if="session.finished && session.answered">本轮完成，作答 {{ session.submissions }} 次 ✓</template>
                  <template v-else-if="session.finished"><T>计划内的词都背完了。想多背就把「每日复习」调大，或去「词库」加词条。</T></template>
                  <template v-else><T>答题在弹窗里进行：显示答案、判分、详细信息都在那边。</T></template>
                </p>
                <button type="button" class="panel__fs" @click="openStudy">
                  {{ t(session.finished ? '再背一轮' : '开始背诵') }}
                </button>
              </div>
              <div class="personal-line">
                <p class="panel__lead panel__lead--gap"><T>个人记录</T></p>
                <ul class="lines personal-lines">
                  <li class="line"><span class="line__key"><T>累计打卡</T></span><span class="line__val">{{ profile.stats?.studyDays ?? 0 }}<T>天</T></span></li>
                  <li class="line"><span class="line__key"><T>累计新词</T></span><span class="line__val">{{ profile.stats?.totalNew ?? 0 }}</span></li>
                  <li class="line"><span class="line__key"><T>累计复习</T></span><span class="line__val">{{ profile.stats?.totalReview ?? 0 }}</span></li>
                  <li class="line">
                    <span class="line__key"><T>累计时长</T></span>
                    <span class="line__val line__val--dur">
                      <template v-if="totalDur.h">{{ totalDur.h }}<T>小时</T></template>
                      <template v-if="totalDur.h || totalDur.m">{{ totalDur.m }}<T>分钟</T></template>
                      <template v-if="!totalDur.h && !totalDur.m">{{ totalDur.s }}<T>秒</T></template>
                    </span>
                  </li>
                  <li class="line"><span class="line__key"><T>笔记</T></span><span class="line__val">{{ profile.stats?.notes ?? 0 }}<T>条</T></span></li>
                  <li class="line"><span class="line__key"><T>单词本</T></span><span class="line__val">{{ profile.stats?.books ?? 0 }}<T>本</T></span></li>
                </ul>
              </div>
              <div class="weakcard-line">
                <p class="panel__lead"><T>错词本</T></p>
                <div class="weak-card">
                  <p class="weak-card__num">{{ weakCount }}</p>
                  <p class="weak-card__key"><T>个词等着复习</T></p>
                  <p class="weak-card__note">
                    <T>答「忘了」的词自动进这里；连对 2 次自动移出。专项背诵不占每日额度。</T>
                  </p>
                  <div class="weak-card__btns">
                    <button type="button" class="mini-btn" :disabled="weakCount === 0" @click="weakOpen = true">
                      <T>查看错词本</T>
                    </button>
                    <button type="button" class="mini-btn mini-btn--primary" :disabled="weakCount === 0" @click="studyWeak">
                      <T>专项背诵</T>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <!-- 第 3 列：记忆曲线（错词本已并入第 2 列，见上面「个人记录」之后）。
                 2026-11-25：以前错词本是靠皮肤里的 grid 从这一列挪到第 2 列，
                 和第 2 列「背单词」的跨列摆放叠在一起，三块互相压住。现在三块
                 （今日记录 / 背单词 / 个人记录）连同错词本都在同一列 DOM 里自然竖排。 -->
            <div class="panel__col">
              <!-- 记忆曲线（P4.20）：会员可调参数，数据/交互原样 -->
              <div class="study-srs">
                <SrsSettings @toast="(kind, text) => showToast(kind, text)" />
              </div>
            </div>
          </div>
          </div>

        </section>

        <!-- ② 教科书学习 -->
        <section class="panel">
          <header class="panel__head">
            <span class="panel__no">{{ pad(panelNo('textbook')) }}</span>
            <h2 class="panel__title"><T>教科书学习</T></h2>
            <span class="panel__en">TEXTBOOK</span>
            <button type="button" class="panel__fs" :aria-pressed="isFullscreen" @click="toggleFullscreen">
              {{ t(isFullscreen ? '退出全屏' : '全屏') }}
            </button>
          </header>
          <!-- 教科书学习（P4.30）：本地课程框架 + 自定义导入导出，词表可一键进词本 -->
          <TextbookPanel @toast="(kind, text) => showToast(kind, text)" />
        </section>

        <!-- ③ 查词 -->
        <section class="panel">
          <header class="panel__head">
            <span class="panel__no">{{ pad(panelNo('search')) }}</span>
            <h2 class="panel__title"><T>查词</T></h2>
            <span class="panel__en">SEARCH</span>
            <button type="button" class="panel__fs" :aria-pressed="isFullscreen" @click="toggleFullscreen">
              {{ t(isFullscreen ? '退出全屏' : '全屏') }}
            </button>
          </header>
          <p class="panel__lead">
            <T>在所有单词本里查 —— 词形、释义、笔记、标签都能命中</T>
            <button
              type="button"
              class="mini-btn search-toggle"
              :disabled="hasMongolian"
              @click="settings.set('searchVertical', !settings.searchVertical)"
            >
              <template v-if="hasMongolian"><T>竖排中（检测到蒙文）</T></template>
              <template v-else-if="inputVertical"><T>横排查词框</T></template>
              <template v-else><T>竖排查词框</T></template>
            </button>
          </p>

          <!-- 搜索范围：搜哪儿 -->
          <div class="scope-row">
            <span class="scope-row__label"><T>范围</T></span>
            <button
              v-for="sc in SEARCH_SCOPES"
              :key="sc.id"
              type="button"
              class="scope-pill"
              :class="{ 'is-on': searchScope === sc.id }"
              :title="sc.hint"
              @click="setScope(sc.id)"
            ><T :k="sc.label" /></button>
          </div>

          <!-- 匹配方式：模糊（子串）/ 完全（整词） -->
          <div class="scope-row scope-row--match">
            <span class="scope-row__label"><T>匹配</T></span>
            <button
              type="button"
              class="scope-pill"
              :class="{ 'is-on': searchMatch === 'fuzzy' }"
              :title="t('子串匹配：查 bor 会命中 borong')"
              @click="setMatch('fuzzy')"
            ><T>模糊</T></button>
            <button
              type="button"
              class="scope-pill"
              :class="{ 'is-on': searchMatch === 'exact' }"
              :title="t('整词匹配：查 bor 不会命中 borong')"
              @click="setMatch('exact')"
            ><T>完全</T></button>
            <span v-if="queryWordCount > 1" class="scope-row__hint">
              {{ queryWordCount }} 个词 → 同时包含才算命中
            </span>
          </div>

          <div class="panel__search-row" :class="{ 'is-vertical': inputVertical }">
            <!-- 查词框自带方向逻辑（检测到蒙文自动竖排 + 独立开关），退出通用输入方向层 -->
            <input
              v-model="keyword"
              class="search-input"
              data-dir="off"
              :placeholder="t('输入单词 / 释义 / 笔记里的词…')"
            />
            <p v-if="searching" class="panel__note"><T>查询中…</T></p>
            <template v-else-if="keyword">
              <!-- ① 我自己的词库 -->
              <p class="panel__lead"><T>我的词库</T> <i class="panel__count">{{ results.length }}</i></p>
              <p v-if="searchError" class="panel__note">{{ searchError }}</p>
              <ul v-if="results.length" class="entries">
                <li v-for="r in results" :key="r.id" class="entry">
                  <div class="entry__top">
                    <span class="entry__text"><MnText :text="r.text" /></span>
                    <span v-if="r.phonetic" class="entry__phon">/{{ r.phonetic }}/</span>
                    <button v-if="r.wordbookName" type="button" class="entry__from" @click="openBook(r.wordbookId)">
                      {{ r.wordbookName }}
                    </button>
                  </div>
                  <p v-if="r.meaning" class="entry__meaning"><MnText :text="r.meaning" /></p>
                  <div v-if="r.note" class="note-blocks">
                    <p
                      v-for="(block, bi) in noteBlocks(r.note)"
                      :key="bi"
                      :class="block.vertical ? 'note-blocks__mn' : 'note-blocks__ht'"
                    ><MnText :text="block.text" /></p>
                  </div>
                </li>
              </ul>
              <p v-else class="panel__note"><T>自己的词库里没有匹配。</T></p>

              <!-- ② 标准词典 -->
              <p class="panel__lead panel__lead--gap"><T>标准词典</T> <i class="panel__count">{{ dictResults.length }}</i></p>
              <!-- 这一路失败了要说出来：以前只清空结果，看着像"查不到"，其实是接口坏了 -->
              <p v-if="dictError" class="panel__note">标准词典查询失败：{{ dictError }}</p>
              <ul v-if="dictResults.length" class="entries">
                <li v-for="w in dictResults" :key="'dict-' + w.id" class="entry entry--dict">
                  <div class="entry__top">
                    <span class="entry__text">{{ w.headword }}</span>
                    <span v-if="w.phonetic" class="entry__phon">/{{ w.phonetic }}/</span>
                    <span v-if="w.pos" class="entry__from entry__from--static">{{ w.pos }}</span>
                    <span class="entry__from entry__from--static"><T>词典</T></span>
                    <!-- 收藏放头部常驻：以前藏在"详细信息"里，折叠时根本看不见 -->
                    <select
                      v-if="wordbooks.books.length"
                      v-model.number="favoriteTarget"
                      class="fav-select fav-select--head"
                      :title="t('收藏到哪个词本')"
                    >
                      <option v-for="bk in wordbooks.books" :key="'fb' + bk.id" :value="bk.id">{{ bk.name }}</option>
                    </select>
                    <button type="button" class="mini-btn mini-btn--fav" @click="favorite(w)"><T>收藏</T></button>
                    <button
                      type="button"
                      class="mini-btn"
                      @click="dictDetailId = dictDetailId === w.id ? null : w.id"
                    >{{ dictDetailId === w.id ? '收起' : '详细信息' }}</button>
                  </div>
                  <p v-if="favoriteMsg && favoriteMsgFor === w.id" class="entry__line entry__line--fav">{{ favoriteMsg }}</p>
                  <p class="entry__meaning entry__meaning--runs">
                    <MnText :text="w.meaning" />
                  </p>
                  <div v-if="dictDetailId === w.id" class="entry__detail">
                    <p class="entry__line">
                      <T>词义：</T><MnText :text="w.meaning" />
                    </p>
                    <p v-if="w.ipa" class="entry__line">音标：{{ w.ipa }}</p>
                    <p v-if="w.cyrillic" class="entry__line">西里尔：{{ w.cyrillic }}</p>
                    <p class="entry__line">转写：{{ w.phonetic || '—' }}</p>

                    <!-- 例句 / 词组：一句一条；蒙文竖排，点词可查 -->
                    <div v-if="w.examples?.length" class="detail">
                      <span class="detail__label"><T>例句 / 词组</T></span>
                      <div>
                        <p v-for="(ex, i) in w.examples" :key="'de' + i" class="detail__line">
                          <span class="detail__mn detail__mn--words">
                            <button
                              v-for="(token, ti) in wordTokens(ex.mn)"
                              :key="'dex' + i + '-' + ti"
                              type="button"
                              class="word-link"
                              @click="lookupForm(token.lookup)"
                            >{{ token.raw }}</button>
                          </span>
                          <span v-if="ex.zh" class="detail__zh">{{ ex.zh }}</span>
                        </p>
                      </div>
                    </div>
                    <!-- 交叉引用：有目标词形就给一键跳转 -->
                    <div v-if="refTarget(w.meaning)" class="card__actions">
                      <button type="button" class="mini-btn" @click="showFamily(refTarget(w.meaning))">
                        跳转到「{{ refTarget(w.meaning) }}」
                      </button>
                    </div>
                    <!-- 只有原书位置的引用：说清楚，不装成能跳 -->
                    <p v-else-if="hasPositionRef(w.meaning)" class="entry__line">
                      这是指向原书位置的交叉引用（{{ w.meaning }}），导入时没有保留页码索引，暂时跳不过去。
                    </p>
                    <div class="card__actions">
                      <button type="button" class="mini-btn" @click="showFamily(w.headword)">
                        <T>查同根词 / 变形 / 词组</T>
                      </button>
                    </div>
                  </div>
                </li>
              </ul>
              <!-- 一条都没命中、而且库里是空的 → 直接点明是"没导入词典数据"，别让人以为是查法不对 -->
              <p v-else-if="!dictError" class="panel__note">
                <template v-if="dictTotal === 0">
                  <T>标准词典里没有匹配 —— 而且词典库是空的（一条数据都没有）。后端没有导入词典数据，
                  见后端启动日志的 [dict] 提示和 部署说明.md「词典数据」。</T>
                </template>
                <template v-else><T>标准词典里没有匹配。</T></template>
              </p>
            </template>
            <p v-else class="panel__note">
              <T>输入关键词开始查，结果会分成「我的词库」和「标准词典」两路。</T>
            </p>
          </div>
        </section>

        <!-- ④ 识图 -->
        <section class="panel">
          <header class="panel__head">
            <span class="panel__no">{{ pad(panelNo('ocr')) }}</span>
            <h2 class="panel__title"><T>识图</T></h2>
            <span class="panel__en">IMAGE</span>
            <button type="button" class="panel__fs" :aria-pressed="isFullscreen" @click="toggleFullscreen">
              {{ t(isFullscreen ? '退出全屏' : '全屏') }}
            </button>
          </header>
          <p class="panel__lead">
            <T>把书页或截图变成可编辑的词条：先按竖列切开，再逐列校对或交给本机引擎识别。</T>
          </p>
          <OcrPanel @toast="showToast" />
        </section>

        <!-- ⑤ 词库 -->
        <section class="panel">
          <header class="panel__head">
            <span class="panel__no">{{ pad(panelNo('library')) }}</span>
            <h2 class="panel__title"><T>词库</T></h2>
            <span class="panel__en">LIBRARY</span>
            <button type="button" class="panel__fs" :aria-pressed="isFullscreen" @click="toggleFullscreen">
              {{ t(isFullscreen ? '退出全屏' : '全屏') }}
            </button>
          </header>
          <div class="lib" :data-level="libLevel">
            <!-- 左：单词本列表 -->
            <div class="lib__books">
              <p class="panel__lead"><T>我的单词本</T></p>
              <!-- 新建 + 导入：输入框各占一行，两个动作按钮统一放在下面一排
                   （和每本书卡片底部的操作行同一套位置规则） -->
              <div class="book-create">
                <input
                  v-model="newBookName"
                  class="search-input"
                  maxlength="40"
                  :placeholder="t('新单词本名字')"
                  @keyup.enter="createBook"
                />
                <input v-model="newBookDesc" class="search-input" maxlength="200" :placeholder="t('描述（可留空）')" />
                <div class="book-actions">
                  <button
                    type="button"
                    class="mini-btn mini-btn--fav"
                    :disabled="wordbooks.busy || !newBookName.trim()"
                    @click="createBook"
                  ><T>＋ 新建</T></button>
                  <button
                    type="button"
                    class="mini-btn"
                    :title="t('批量导入：CSV / TSV / 每行一个词的 TXT，先预览再导入')"
                    @click="wordbooks.startImport()"
                  ><T>导入本地词库…</T></button>
                </div>
                <p class="book-hint"><T>导入支持 CSV / TSV / TXT，先预览再导入</T></p>
              </div>

              <p v-if="wordbooks.error" class="panel__note">{{ wordbooks.error }}</p>

              <ul v-if="wordbooks.books.length" class="books">
                <li
                  v-for="b in wordbooks.books"
                  :key="b.id"
                  class="book"
                  :class="{ 'is-active': wordbooks.openBook?.id === b.id }"
                >
                  <!-- 第一行：名字 + 描述（点它就是选中这本），状态徽章固定右上角 -->
                  <div class="book__top">
                    <button type="button" class="book__main" @click="selectBook(b.id)">
                      <span class="book__name">{{ b.name }}</span>
                      <span class="book__desc">{{ b.description || '（没有描述）' }}</span>
                    </button>
                    <button
                      type="button"
                      class="book__vis"
                      :class="visClass(b)"
                      :title="visTitle(b)"
                      @click="wordbooks.startPublish(b.id)"
                    ><T :k="visLabel(b)" /></button>
                  </div>
                  <!-- 第二行：计数（单独一行、左对齐 —— 免得它的宽度把按钮挤得忽左忽右） -->
                  <p class="book__count">{{ b.entryCount }} 词 · {{ b.noteCount }} 笔记</p>
                  <!-- 第三行：操作按钮，顺序固定（加词 / 分享 / 改名 / 删除） -->
                  <div class="book__ops">
                    <button type="button" class="mini-btn mini-btn--fav" @click="wordbooks.startAdd(b.id)"><T>＋ 加词</T></button>
                    <button
                      type="button"
                      class="mini-btn"
                      :title="t('拿分享码：别人不用登录也能看这个本子')"
                      @click="openShare(b)"
                    ><T>分享</T></button>
                    <button type="button" class="mini-btn" @click="wordbooks.startRename(b.id)"><T>改名</T></button>
                    <button
                      type="button"
                      class="mini-btn mini-btn--danger"
                      @click="confirmRemoveBook(b.id, b.name)"
                    ><T>删除</T></button>
                  </div>
                </li>
              </ul>
              <p v-else-if="wordbooks.loading" class="panel__note"><T>加载中…</T></p>
              <p v-else class="panel__note"><T>还没有单词本，在上面输入名字点「新建」。</T></p>
            </div>

            <!-- 右：选中本的词条 -->
            <div class="lib__entries">
              <template v-if="wordbooks.openBook">
                <div class="lib__head">
                  <!-- 窄屏的「上一层」：只在分层视图里出现，桌面两栏并排时不需要 -->
                  <button type="button" class="lib__back" @click="backToBooks">
                    <span aria-hidden="true">←</span><T>单词本</T>
                  </button>
                  <p class="panel__lead lib__title">{{ wordbooks.openBook.name }}</p>
                  <input v-model="libQuery" class="search-input" data-dir="off" :placeholder="t('在本子里查…')" />
                  <button
                    type="button"
                    class="mini-btn mini-btn--fav"
                    @click="wordbooks.startAdd(wordbooks.openBook.id)"
                  ><T>＋ 加词条</T></button>
                  <button
                    type="button"
                    class="mini-btn"
                    :disabled="exporting"
                    :title="t('把整本导成 CSV（Excel 能直接打开，也能再导回来）')"
                    @click="exportBook"
                  >{{ t(exporting ? '导出中…' : '导出 CSV') }}</button>
                </div>
                <p v-if="wordbooks.entriesLoading" class="panel__note"><T>加载中…</T></p>
                <p v-else-if="wordbooks.entries.length === 0" class="panel__note">
                  <T>这个本子还是空的，点「＋ 加词条」开始记。</T>
                </p>
                <ul v-else class="entries entry-grid">
                  <li
                    v-for="entry in wordbooks.entries"
                    :key="entry.id"
                    class="entry"
                    :class="{ 'is-open': openEntryId === entry.id }"
                  >
                    <div class="entry__main">
                      <!-- 第一层：词形 + 转写 + 释义。有详情的整块可点开 -->
                      <button
                        type="button"
                        class="entry__brief"
                        :aria-expanded="openEntryId === entry.id"
                        @click="toggleEntry(entry.id)"
                      >
                        <span class="entry__text"><MnText :text="entry.text" /></span>
                        <span v-if="entry.phonetic" class="entry__phon">/{{ entry.phonetic }}/</span>
                        <span v-if="entry.meaning" class="entry__meaning"><MnText :text="entry.meaning" /></span>
                      </button>
                      <!-- 箭头钉在卡片右上角：词形是竖排块，留在 flex 里会跟着基线
                           沉到卡片中下部（.entry__brief 是 baseline 对齐） -->
                      <span class="entry__chev" aria-hidden="true">⌄</span>
                      <div v-if="entry.note || entry.tags?.length" class="entry__meta">
                        <span v-if="entry.note" class="entry__badge"><T>有笔记</T></span>
                        <span v-for="tag in entry.tags" :key="tag" class="entry__tag">#{{ tag }}</span>
                      </div>

                      <!-- 第二层：完整释义 + 笔记 + 变形 / 例句 / 词组 + 编辑删除。
                           每条都可展开 —— 连「编辑 / 删除」也收进来，摘要行才干净；
                           否则每张卡都挂两个按钮，列表又回到了又长又乱的老样子。 -->
                      <div class="entry__more">
                        <!-- 摘要行里的释义按高度截断，展开后看完整版 -->
                        <div v-if="entry.meaning" class="detail detail--meaning">
                          <span class="detail__label"><T>释义</T></span>
                          <p class="entry__meaning entry__meaning--full"><MnText :text="entry.meaning" /></p>
                        </div>
                        <div v-if="entry.note" class="entry__note">
                          <p
                            v-for="(block, bi) in noteBlocks(entry.note)"
                            :key="bi"
                            :class="block.vertical ? 'entry__note--mn' : 'entry__note--ht'"
                          ><MnText :text="block.text" /></p>
                        </div>
                        <div v-if="entry.forms?.length" class="detail">
                          <span class="detail__label"><T>变形</T></span>
                          <p v-for="(f, i) in entry.forms" :key="'f' + i" class="detail__line">
                            <span class="detail__tag">{{ f.label }}</span>
                            <span class="detail__mn--words"><MnText :text="f.form" /></span>
                            <span v-if="f.note" class="detail__zh">{{ f.note }}</span>
                          </p>
                        </div>
                        <div v-if="entry.examples?.length" class="detail">
                          <span class="detail__label"><T>例句</T></span>
                          <p v-for="(ex, i) in entry.examples" :key="'e' + i" class="detail__line">
                            <span class="detail__mn--words"><MnText :text="ex.mn" /></span>
                            <span class="detail__zh">{{ ex.zh }}</span>
                            <span v-if="ex.source" class="detail__source">— {{ ex.source }}</span>
                          </p>
                        </div>
                        <div v-if="entry.phrases?.length" class="detail">
                          <span class="detail__label"><T>词组</T></span>
                          <p v-for="(p, i) in entry.phrases" :key="'p' + i" class="detail__line">
                            <span class="detail__mn--words"><MnText :text="p.text" /></span>
                            <span class="detail__zh">{{ p.zh }}</span>
                          </p>
                        </div>
                        <div class="entry__ops">
                          <button type="button" class="mini-btn" @click="wordbooks.startEdit(entry.id, wordbooks.openBook.id)"><T>编辑</T></button>
                          <button type="button" class="mini-btn" @click="removeEntry(entry)"><T>删除</T></button>
                        </div>
                      </div>
                    </div>
                  </li>
                </ul>
              </template>
              <p v-else class="panel__note lib__hint"><T>从左侧选一个单词本，这里的词条就显示在这。</T></p>
            </div>
          </div>
        </section>

        <!-- ⑥ 语法库 -->
        <section class="panel">
          <header class="panel__head">
            <span class="panel__no">{{ pad(panelNo('grammar')) }}</span>
            <h2 class="panel__title"><T>语法库</T></h2>
            <span class="panel__en">GRAMMAR</span>
            <button type="button" class="panel__fs" :aria-pressed="isFullscreen" @click="toggleFullscreen">
              {{ t(isFullscreen ? '退出全屏' : '全屏') }}
            </button>
          </header>
          <!-- 语法库：左侧语法册与分类 / 右侧条目（P4.10 起内容在数据库，可增删改 / 分享 / 收藏） -->
          <GrammarPanel @toast="(kind, text) => showToast(kind, text)" />
        </section>

        <!-- ⑦ 笔记本（P4.20）：录音本 / 有声笔记 / 手写 / 加密 / 分享 / 导出 -->
        <section class="panel">
          <header class="panel__head">
            <span class="panel__no">{{ pad(panelNo('notebook')) }}</span>
            <h2 class="panel__title"><T>笔记本</T></h2>
            <span class="panel__en">NOTEBOOK</span>
            <button type="button" class="panel__fs" :aria-pressed="isFullscreen" @click="toggleFullscreen">
              {{ t(isFullscreen ? '退出全屏' : '全屏') }}
            </button>
          </header>
          <!-- 左：我的本子（点开进编辑器）/ 右：别人公开出来的本子 -->
          <NotebookPanel @toast="(kind, text) => showToast(kind, text)" />
        </section>

        <!-- ⑧ 公共资源 -->
        <section class="panel">
          <header class="panel__head">
            <span class="panel__no">{{ pad(panelNo('resources')) }}</span>
            <h2 class="panel__title"><T>公共资源</T></h2>
            <span class="panel__en">RESOURCES</span>
            <button type="button" class="panel__fs" :aria-pressed="isFullscreen" @click="toggleFullscreen">
              {{ t(isFullscreen ? '退出全屏' : '全屏') }}
            </button>
          </header>
          <!-- 公共词本：别人公开出来、且站主审核通过的本子（可以预览 / 一键收藏成自己的） -->
          <PublicBooksPanel @toast="(kind, text) => showToast(kind, text)" />
        </section>

        <!-- ⑨ 娱乐：暂时是空状态，内容待定（组件见 EntertainmentPanel.vue） -->
        <section class="panel">
          <header class="panel__head">
            <span class="panel__no">{{ pad(panelNo('entertainment')) }}</span>
            <h2 class="panel__title"><T>娱乐</T></h2>
            <span class="panel__en">ENTERTAINMENT</span>
            <button type="button" class="panel__fs" :aria-pressed="isFullscreen" @click="toggleFullscreen">
              {{ t(isFullscreen ? '退出全屏' : '全屏') }}
            </button>
          </header>
          <EntertainmentPanel />
        </section>

        <!-- ⑩ 问题反馈 -->
        <section class="panel">
          <header class="panel__head">
            <span class="panel__no">{{ pad(panelNo('feedback')) }}</span>
            <h2 class="panel__title"><T>问题反馈</T></h2>
            <span class="panel__en">FEEDBACK</span>
            <button type="button" class="panel__fs" :aria-pressed="isFullscreen" @click="toggleFullscreen">
              {{ t(isFullscreen ? '退出全屏' : '全屏') }}
            </button>
          </header>
          <!-- 左边提、右边看自己提过的；站主会多出一栏「全部反馈」可以答复 -->
          <FeedbackPanel @toast="(kind, text) => showToast(kind, text)" />
        </section>

        <!-- ⑪ 支持（原「赞助」）：后台开启了会员功能才出现。
             会员本身（开通 / 赠送 / 名册）只在 /admin 后台管理，前台没有会员页。 -->
        <section v-if="features.vip" class="panel">
          <header class="panel__head">
            <span class="panel__no">{{ pad(panelNo('support')) }}</span>
            <h2 class="panel__title"><T>支持</T></h2>
            <span class="panel__en">SUPPORT</span>
            <button type="button" class="panel__fs" :aria-pressed="isFullscreen" @click="toggleFullscreen">
              {{ t(isFullscreen ? '退出全屏' : '全屏') }}
            </button>
          </header>
          <SupportPanel @toast="(kind, text) => showToast(kind, text)" />
        </section>

        <!-- ⑫ 个人 -->
        <section class="panel">
          <header class="panel__head">
            <span class="panel__no">{{ pad(panelNo('profile')) }}</span>
            <h2 class="panel__title"><T>个人</T></h2>
            <span class="panel__en">PROFILE</span>
            <button type="button" class="panel__fs" :aria-pressed="isFullscreen" @click="toggleFullscreen">
              {{ t(isFullscreen ? '退出全屏' : '全屏') }}
            </button>
          </header>
          <!-- 上半：横幅（高度 / 收起状态随账号云同步；上传与调节在「设置」面板） -->
          <div class="profile-split">
            <div
              class="profile-banner"
              :class="{ 'is-collapsed': settings.bannerCollapsed }"
              :style="{ height: settings.bannerCollapsed ? '0px' : settings.bannerHeight + 'px' }"
            >
              <img
                v-if="user.user?.banner"
                class="profile-banner__img"
                :src="user.user.banner"
                :alt="t('个人横幅')"
              />
              <div v-else class="profile-banner__empty"><T>还没有横幅图 —— 去「设置」里传一张当你的个人主页背景</T></div>
              <!-- 横幅右侧头像 -->
              <AutoAvatar
                v-if="!settings.bannerCollapsed"
                class="profile-banner__avatar"
                :name="user.user?.displayName || user.user?.username || ''"
                :value="user.user?.avatar"
                :seed="avatarSeed"
                :size="72"
              />
            </div>

            <div class="profile-main profile-card">
              <p class="panel__lead"><T>个人主页</T></p>
              <p class="panel__note"><T>这是你的个人空间 —— 学习足迹都在「个人记录」里。</T></p>
              <p class="panel__lead panel__lead--gap"><T>个人记录</T></p>
              <ul class="lines">
                <li class="line"><span><T>累计打卡</T></span><span class="line__val">{{ profile.stats?.studyDays ?? 0 }}<T>天</T></span></li>
                <li class="line"><span><T>累计新词</T></span><span class="line__val">{{ profile.stats?.totalNew ?? 0 }}</span></li>
                <li class="line"><span><T>累计复习</T></span><span class="line__val">{{ profile.stats?.totalReview ?? 0 }}</span></li>
                <li class="line">
                  <span><T>累计时长</T></span>
                  <span class="line__val line__val--dur">
                    <template v-if="totalDur.h">{{ totalDur.h }}<T>小时</T></template>
                    <template v-if="totalDur.h || totalDur.m">{{ totalDur.m }}<T>分钟</T></template>
                    <template v-if="!totalDur.h && !totalDur.m">{{ totalDur.s }}<T>秒</T></template>
                  </span>
                </li>
                <li class="line"><span><T>笔记</T></span><span class="line__val">{{ profile.stats?.notes ?? 0 }}<T>条</T></span></li>
                <li class="line"><span><T>单词本</T></span><span class="line__val">{{ profile.stats?.books ?? 0 }}<T>本</T></span></li>
              </ul>
            </div>
          </div>
        </section>

        <!-- ⑬ 设置 -->
        <section class="panel">
          <header class="panel__head">
            <span class="panel__no">{{ pad(panelNo('settings')) }}</span>
            <h2 class="panel__title"><T>设置</T></h2>
            <span class="panel__en">SETTINGS</span>
            <button type="button" class="panel__fs" :aria-pressed="isFullscreen" @click="toggleFullscreen">
              {{ t(isFullscreen ? '退出全屏' : '全屏') }}
            </button>
          </header>
          <div class="settings">
            <!-- 公开词本审核：只有站主（role='admin'）看得到；后端每个接口还会再校验一次 -->
            <div v-if="isAdmin" class="set-card set-card--wide">
              <p class="set-card__title">
                <T>公开内容审核</T>
                <i v-if="reviewPending > 0" class="review-badge">{{ reviewPending }}</i>
                <RouterLink to="/admin" class="set-card__go"><T>打开后台 →</T></RouterLink>
              </p>
              <p class="set-card__note">
                <T>作者点「公开」后要在这里放行 —— 通过的才会进「公共资源」给别人收藏。
                词本与语法册混在同一条待审流里，卡片右侧标了类型。拒绝/下架可以填原因，作者能看到。
                完整后台（概览 / 用户 / 全部词本）在</T><span style="font-weight: 600"><T>独立页面</T></span><T>里，点标题右侧入口。</T>
              </p>
              <p v-if="reviewError" class="review-err">{{ reviewError }}</p>
              <p v-else-if="reviewLoading" class="set-card__note"><T>加载中…</T></p>
              <p v-else-if="reviewItems.length === 0" class="set-card__note"><T>没有待审核的公开内容。</T></p>
              <ul v-else class="review-list">
                <li v-for="item in reviewItems" :key="item.kind + '-' + item.book.id" class="review-item">
                  <div class="review-item__head">
                    <span class="review-item__name">{{ reviewTitle(item) }}</span>
                    <span class="review-item__meta">
                      来自 {{ item.author.displayName }}
                      <template v-if="item.kind === 'wordbook'">
                        · {{ item.book.entryCount }} 词
                        <template v-if="!item.book.includeNotes"> <T>· 作者选择不带笔记</T></template>
                      </template>
                      <template v-else>· {{ reviewSizeText(item) }}</template>
                    </span>
                    <span class="review-item__kind">{{ reviewKindLabel(item.kind) }}</span>
                  </div>
                  <p v-if="item.book.publicDescription || item.book.description" class="review-item__desc">
                    {{ item.book.publicDescription || item.book.description }}
                  </p>
                  <ul v-if="item.kind === 'wordbook'" class="review-item__preview">
                    <li v-for="(p, i) in item.preview" :key="i">
                      <span class="review-item__text">{{ p.text }}</span>
                      <span v-if="p.phonetic" class="review-item__phon">/{{ p.phonetic }}/</span>
                      <span v-if="p.meaning" class="review-item__meaning">{{ p.meaning }}</span>
                      <span v-if="p.note" class="review-item__note">笔记：{{ p.note }}</span>
                    </li>
                  </ul>
                  <ul v-else class="review-item__preview">
                    <li v-for="(p, i) in item.preview" :key="i">
                      <span class="review-item__text">{{ p.text }}</span>
                      <span v-if="p.summary" class="review-item__meaning">{{ p.summary }}</span>
                      <span class="review-item__note">{{ p.category }}</span>
                    </li>
                  </ul>
                  <div class="review-item__ops">
                    <button type="button" class="mini-btn mini-btn--fav" @click="decide(item, 'approve')"><T>通过</T></button>
                    <button type="button" class="mini-btn" @click="decide(item, 'reject')"><T>拒绝…</T></button>
                    <button type="button" class="mini-btn" @click="decide(item, 'hide')"><T>强制下架…</T></button>
                  </div>
                </li>
              </ul>
            </div>

            <!-- 横幅设置：上传（10MB 上限 + 宽幅裁剪）、高度、收起，全部随账号云同步 -->
            <div class="set-card set-card--wide">
              <p class="set-card__title"><T>个人横幅</T></p>
              <div class="banner-setting">
            <div
              class="banner-setting__preview profile-banner"
              :class="{ 'is-collapsed': settings.bannerCollapsed }"
              :style="{ height: settings.bannerCollapsed ? '0px' : settings.bannerHeight + 'px' }"
            >
              <img v-if="user.user?.banner" class="profile-banner__img" :src="user.user.banner" :alt="t('个人横幅')" />
              <div v-else class="profile-banner__empty"><T>还没有横幅图 —— 传一张当你的个人主页背景</T></div>
              <!-- 横幅右侧头像 -->
              <AutoAvatar
                v-if="!settings.bannerCollapsed"
                class="profile-banner__avatar"
                :name="user.user?.displayName || user.user?.username || ''"
                :value="user.user?.avatar"
                :seed="avatarSeed"
                :size="72"
              />
            </div>
            <div class="banner-tools">
              <button type="button" class="mini-btn" @click="toggleBannerCollapsed">
                {{ t(settings.bannerCollapsed ? '展开横幅' : '收起横幅') }}
              </button>
              <template v-if="!settings.bannerCollapsed">
                <button type="button" class="mini-btn" :title="t('矮一点')" @click="stepBannerHeight(-20)"><T>矮</T></button>
                <span class="banner-tools__height">{{ settings.bannerHeight }}px</span>
                <button type="button" class="mini-btn" :title="t('高一点')" @click="stepBannerHeight(20)"><T>高</T></button>
              </template>
              <input
                ref="bannerFileEl"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                class="avatar-file"
                @change="onBannerFile"
              />
              <button
                type="button"
                class="mini-btn mini-btn--fav"
                :disabled="bannerUploading"
                @click="pickBannerFile"
              >{{ t(bannerUploading ? '上传中…' : user.user?.banner ? '换一张' : '上传横幅') }}</button>
            </div>
                <p class="set-card__note"><T>横幅照片上限 10MB，上传前可裁剪（宽幅）。高度与收起状态随账号云同步。</T></p>
              </div>
            </div>

            <!-- 界面风格：整体换一套外观（只动配色/圆角/边框/标题栏/字体） -->
            <div class="set-card set-card--wide skin-setting">
              <p class="set-card__title">
                <T>界面风格</T>
                <span class="skin-setting__now">{{ currentSkin.label }}</span>
              </p>

              <div class="skin-grid skin-cards">
                <button
                  v-for="s in SKINS"
                  :key="s.id"
                  type="button"
                  class="skin-card"
                  :class="{ 'is-active': settings.skin === s.id }"
                  :aria-pressed="settings.skin === s.id"
                  @click="settings.set('skin', s.id)"
                >
                  <!-- 缩略图完全用 CSS 画：一个标题栏 + 两块内容，五种配色 -->
                  <span class="skin-card__demo" :data-demo="s.id">
                    <i class="skin-card__bar"></i>
                    <i class="skin-card__body"></i>
                    <i class="skin-card__body skin-card__body--short"></i>
                  </span>
                  <b class="skin-card__name"><T :k="s.label" /></b>
                  <span class="skin-card__note"><T :k="s.note" /></span>
                </button>
              </div>

              <p class="set-card__note">
                <T>只换外观，不动排版与数据：字号、词条内容、学习进度都不受影响。
                「可读性」里的文字对比度在每套风格下都照常生效。</T>
                <template v-if="fixedTintSkin">
                  <T>当前风格用的是它自带的固定底色（Win98 银灰 / XP 米色），
                  所以「内容底色」和「内容不透明度」在这两档下不生效 —— 想换回可调底色，
                  选简约 / Aero / Win11 即可。</T>
                </template>
              </p>
            </div>

            <!-- 页面背景：整屏底图（自己换）+ 毛玻璃不透明度 -->
            <div class="set-card set-card--wide">
              <p class="set-card__title"><T>页面背景</T></p>
              <div class="bg-setting">
                <div
                  class="bg-setting__preview"
                  :style="user.user?.background ? { backgroundImage: `url(${user.user.background})` } : undefined"
                >
                  <span v-if="!user.user?.background" class="bg-setting__empty"><T>当前是默认渐变底</T></span>
                  <!-- 预览里压一块真玻璃，拖滑杆时能直接看出通透程度 -->
                  <div
                    class="bg-setting__glass"
                    :style="{ background: `rgb(255 255 255 / ${settings.glassAlpha})` }"
                  >
                    <span><T>毛玻璃效果</T></span>
                  </div>
                </div>

                <div class="banner-tools">
                  <input
                    ref="bgFileEl"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    class="avatar-file"
                    @change="onBackgroundFile"
                  />
                  <button
                    type="button"
                    class="mini-btn mini-btn--fav"
                    :disabled="bgUploading"
                    @click="pickBackgroundFile"
                  >{{ t(bgUploading ? '上传中…' : user.user?.background ? '换一张' : '上传背景') }}</button>
                  <button
                    type="button"
                    class="mini-btn"
                    :disabled="bgUploading || !user.user?.background"
                    @click="removeBackground"
                  ><T>用默认底</T></button>
                </div>

                <p class="set-card__note">
                  <T>背景照片上限 10MB，会等比压到 1920px 宽上传（不裁剪，保留原比例铺满）。
                  背景太花、字看不清，去下面的「可读性」里调虚化和蒙版 —— 那里只柔化背景，
                  不会牺牲文字的对比度。</T>
                </p>
              </div>
            </div>

            <!-- 可读性：背景柔化 + 内容底 + 文字对比度。
                 这一卡是"字永远看得清"的开关：预设一键搞定，也可以逐项微调。 -->
            <div class="set-card set-card--wide read-setting">
              <p class="set-card__title">
                <T>可读性</T>
                <span class="read-setting__badge">{{ t(activePreset ? '预设' : '自定义') }}</span>
              </p>

              <!-- 预设：三档，只是一种起点，下面还能继续微调 -->
              <div class="read-presets">
                <button
                  v-for="p in READ_PRESETS"
                  :key="p.id"
                  type="button"
                  class="read-preset"
                  :class="{ 'is-active': activePreset === p.id }"
                  :aria-pressed="activePreset === p.id"
                  @click="settings.applyPreset(p.id)"
                >
                  <b>{{ p.label }}</b>
                  <span>{{ p.note }}</span>
                </button>
              </div>

              <!-- 实时预览：真的用你的背景图 + 当前参数，所见即所得 -->
              <div class="read-preview" :data-read="settings.contrast">
                <div class="read-preview__bg" :style="previewBgStyle"></div>
                <div
                  class="read-preview__scrim"
                  :style="{ background: `rgb(${currentTint.scrim} / ${settings.bgScrim})` }"
                ></div>
                <div
                  class="read-preview__card"
                  :style="{ background: `rgb(${currentTint.tint} / ${settings.glassAlpha})` }"
                >
                  <span class="read-preview__word">ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ</span>
                  <span class="read-preview__zh"><T>蒙古文 · 词条预览</T></span>
                  <span class="read-preview__note"><T>译文、例句和笔记就长这样，调下面的滑杆它能实时变</T></span>
                </div>
              </div>

              <div class="row row--alpha">
                <span class="row__key"><T>背景虚化</T></span>
                <input
                  type="range"
                  class="alpha-slider"
                  min="0"
                  max="20"
                  step="1"
                  :value="settings.bgBlur"
                  :aria-label="t('背景虚化强度')"
                  @input="onBlurInput"
                />
                <span class="stepper__val">{{ settings.bgBlur }}px</span>
              </div>

              <div class="row row--alpha">
                <span class="row__key"><T>背景蒙版</T></span>
                <input
                  type="range"
                  class="alpha-slider"
                  min="0"
                  max="85"
                  step="5"
                  :value="Math.round(settings.bgScrim * 100)"
                  :aria-label="t('背景蒙版浓度')"
                  @input="onScrimInput"
                />
                <span class="stepper__val">{{ Math.round(settings.bgScrim * 100) }}%</span>
              </div>

              <div class="row row--alpha" :class="{ 'is-inert': fixedTintSkin }">
                <span class="row__key"><T>内容不透明度</T></span>
                <input
                  type="range"
                  class="alpha-slider"
                  min="86"
                  max="100"
                  step="2"
                  :value="Math.round(settings.glassAlpha * 100)"
                  :disabled="fixedTintSkin"
                  :aria-label="t('内容底不透明度')"
                  @input="onGlassAlphaInput"
                />
                <span class="stepper__val">{{ Math.round(settings.glassAlpha * 100) }}%</span>
              </div>

              <div class="row" :class="{ 'is-inert': fixedTintSkin }">
                <span class="row__key"><T>内容底色</T></span>
                <div class="read-tints">
                  <button
                    v-for="(t, id) in TINTS"
                    :key="id"
                    type="button"
                    class="read-tint"
                    :class="{ 'is-active': settings.contentTint === id }"
                    :aria-pressed="settings.contentTint === id"
                    :title="t.label"
                    :disabled="fixedTintSkin"
                    @click="settings.set('contentTint', id as 'white' | 'cream' | 'sky')"
                  >
                    <i :style="{ background: t.swatch }"></i>
                    {{ t.label }}
                  </button>
                </div>
              </div>

              <div class="row">
                <span class="row__key"><T>文字对比度</T></span>
                <div class="read-tints">
                  <button
                    type="button"
                    class="read-tint"
                    :class="{ 'is-active': settings.contrast === 'normal' }"
                    :aria-pressed="settings.contrast === 'normal'"
                    @click="settings.set('contrast', 'normal')"
                  ><T>标准</T></button>
                  <button
                    type="button"
                    class="read-tint"
                    :class="{ 'is-active': settings.contrast === 'strong' }"
                    :aria-pressed="settings.contrast === 'strong'"
                    @click="settings.set('contrast', 'strong')"
                  ><T>加强</T></button>
                </div>
              </div>

              <p class="set-card__note">
                <T>「背景虚化 / 蒙版」只动背景，不动文字 —— 想看清楚背景照片就调这两个，
                别去把内容不透明度拉到很低。词条区另有 95% 的硬下限，
                所以哪怕内容拉到 86%，词条里的字也不会糊到背景上。</T>
              </p>
            </div>

            <!-- 文字格式：汉字 / 蒙古文 分开调。
                 字体、字重、字距、行距（蒙文是列距）都是全局的；字号沿用
                 uiScale / mnScale，和"界面与显示"里那两个是同一套值，不另存一份。 -->
            <div class="set-card set-card--wide type-setting">
              <p class="set-card__title">
                <T>文字格式</T>
                <span class="read-setting__badge">{{ t(typeCustom ? '自定义' : '默认') }}</span>
              </p>

              <!-- 实时预览：蒙文真的竖排、汉字横排，调哪一项这里立刻变 -->
              <div class="type-preview">
                <div class="type-preview__mn"><MnText text="ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ" /></div>
                <div class="type-preview__text">
                  <p class="type-preview__zh"><T>蒙古文 · 汉字排版预览</T></p>
                  <p class="type-preview__note">
                    <T>这一行是说明文字：字重、字距、行距改的就是它。行距调大一点，
                    就能看出这两行之间松开了 —— 词条里的释义、例句也是同样的规则。</T>
                  </p>
                </div>
              </div>

              <div class="type-grid">
                <div class="type-col">
                  <p class="type-sub"><T>汉字</T></p>

              <div class="row">
                <span class="row__key"><T>字体</T></span>
                <div class="type-chips">
                  <button
                    v-for="f in ZH_FONTS"
                    :key="f.id"
                    type="button"
                    class="type-chip"
                    :class="{ 'is-active': settings.zhFont === f.id, 'is-off': !fontUsable(f) }"
                    :disabled="!fontUsable(f)"
                    :title="f.note"
                    @click="settings.set('zhFont', f.id)"
                  >
                    {{ f.label }}<i v-if="!fontUsable(f)" class="type-chip__off"><T>未安装</T></i>
                  </button>
                </div>
              </div>

              <div class="row">
                <span class="row__key"><T>字重</T></span>
                <div class="type-chips">
                  <button
                    v-for="w in ZH_WEIGHTS"
                    :key="w.value"
                    type="button"
                    class="type-chip"
                    :class="{ 'is-active': settings.zhWeight === w.value }"
                    :style="{ fontWeight: w.value }"
                    @click="settings.set('zhWeight', w.value)"
                  >{{ w.label }}</button>
                </div>
              </div>

              <div class="row">
                <span class="row__key"><T>字号</T></span>
                <div class="stepper">
                  <button type="button" :title="t('小一点')" @click="settings.set('uiScale', settings.uiScale - 0.1)">−</button>
                  <span class="stepper__val">{{ Math.round(settings.uiScale * 100) }}%</span>
                  <button type="button" :title="t('大一点')" @click="settings.set('uiScale', settings.uiScale + 0.1)">＋</button>
                </div>
                <button
                  type="button"
                  class="mini-btn"
                  :disabled="settings.uiScale === 1"
                  @click="settings.set('uiScale', 1)"
                ><T>恢复 100%</T></button>
              </div>

              <div class="row row--alpha">
                <span class="row__key"><T>字距</T></span>
                <input
                  type="range"
                  class="alpha-slider"
                  min="0"
                  max="0.12"
                  step="0.01"
                  :value="settings.zhTrack"
                  :aria-label="t('汉字字距')"
                  @input="onZhTrackInput"
                />
                <span class="stepper__val">{{ settings.zhTrack.toFixed(2) }}em</span>
              </div>

              <div class="row row--alpha">
                <span class="row__key"><T>行距</T></span>
                <input
                  type="range"
                  class="alpha-slider"
                  min="1.4"
                  max="2.2"
                  step="0.05"
                  :value="settings.zhLine"
                  :aria-label="t('汉字行距')"
                  @input="onZhLineInput"
                />
                <span class="stepper__val">{{ settings.zhLine.toFixed(2) }}</span>
              </div>

                </div>
                <div class="type-col">
                  <p class="type-sub"><T>蒙古文</T></p>

              <div class="row">
                <span class="row__key"><T>字体</T></span>
                <div class="type-chips">
                  <button
                    v-for="f in MN_FONTS"
                    :key="f.id"
                    type="button"
                    class="type-chip"
                    :class="{ 'is-active': settings.mnFont === f.id, 'is-off': !fontUsable(f) }"
                    :disabled="!fontUsable(f)"
                    :title="f.note"
                    @click="settings.set('mnFont', f.id)"
                  >
                    {{ f.label }}<i v-if="!fontUsable(f)" class="type-chip__off"><T>未安装</T></i>
                  </button>
                </div>
              </div>

              <div class="row">
                <span class="row__key"><T>字重</T></span>
                <div class="type-chips">
                  <button
                    v-for="w in MN_WEIGHTS"
                    :key="w.value"
                    type="button"
                    class="type-chip"
                    :class="{ 'is-active': settings.mnWeight === w.value }"
                    :style="{ fontWeight: w.value }"
                    @click="settings.set('mnWeight', w.value)"
                  >{{ w.label }}</button>
                </div>
              </div>

              <div class="row">
                <span class="row__key"><T>字号</T></span>
                <div class="stepper">
                  <button type="button" :title="t('蒙古文小一点')" @click="stepMnScale(-0.05)">−</button>
                  <span class="stepper__val">{{ Math.round(settings.mnScale * 100) }}%</span>
                  <button type="button" :title="t('蒙古文大一点')" @click="stepMnScale(0.05)">＋</button>
                </div>
                <button
                  type="button"
                  class="mini-btn"
                  :disabled="settings.mnScale === 1.15"
                  @click="settings.set('mnScale', 1.15)"
                ><T>恢复 115%</T></button>
              </div>

              <div class="row row--alpha">
                <span class="row__key"><T>词距</T></span>
                <input
                  type="range"
                  class="alpha-slider"
                  min="0"
                  max="0.8"
                  step="0.02"
                  :value="settings.mnTrack"
                  :aria-label="t('蒙古文词距（只作用于词与词之间，不碰词内连写）')"
                  @input="onMnTrackInput"
                />
                <span class="stepper__val">{{ settings.mnTrack.toFixed(2) }}em</span>
              </div>

              <div class="row row--alpha">
                <span class="row__key"><T>列距</T></span>
                <input
                  type="range"
                  class="alpha-slider"
                  min="1"
                  max="2.2"
                  step="0.05"
                  :value="settings.mnLine"
                  :aria-label="t('蒙古文列距')"
                  @input="onMnLineInput"
                />
                <span class="stepper__val">{{ settings.mnLine.toFixed(2) }}</span>
              </div>

                </div>
              </div>

              <div class="row">
                <span class="row__key"><T>输入方向</T></span>
                <div class="type-chips">
                  <button
                    type="button"
                    class="type-chip"
                    :class="{ 'is-active': settings.inputDir === 'h' }"
                    :title="t('输入框默认横排（汉字、拉丁文）')"
                    @click="settings.set('inputDir', 'h')"
                  ><T>横排</T></button>
                  <button
                    type="button"
                    class="type-chip"
                    :class="{ 'is-active': settings.inputDir === 'v' }"
                    :title="t('输入框默认竖排（写传统蒙古文用）')"
                    @click="settings.set('inputDir', 'v')"
                  ><T>竖排</T></button>
                </div>
                <span class="row__hint"><T>聚焦输入框时，右上角 ⇅ 可只改这一个框</T></span>
              </div>

              <div class="row row--action">
                <button
                  type="button"
                  class="mini-btn"
                  :disabled="!typeCustom"
                  @click="resetTypography"
                ><T>恢复默认格式</T></button>
                <span class="row__hint"><T>全部随账号云同步</T></span>
              </div>

              <p class="set-card__note">
                <T>汉字与蒙文是两套独立设置。蒙文是竖排的：「词距」只拉开词与词之间，
                「列距」是列与列的间隔（相当于横排的行距）—— 蒙文挤成一根柱子就调列距。</T>
                <b><T>蒙文没有字距可调</T></b><T>：字母按词首/词中/词尾自动变形并连写，
                拉开字母间距会把连写切断，所以字距锁死为 0，只开放词距。
                字号是全站等比缩放，调大后词条行也会跟着变高。
                只装了内置白体时，另外两种蒙文字体会标出「未安装」，装上字体后刷新即可用。</T>
                <b><T>输入方向</T></b><T>是输入框的默认写法：写蒙古文时要选竖排 ——
                蒙文字形按竖排设计，横排框里会挤成一条细柱、连写也接不上。
                只想让某一个框竖着写，聚焦它，点右上角的 ⇅（或按 Alt+Shift+D）；
                单独设过的框不会被这里的全局切换覆盖。</T>
              </p>
            </div>

            <div class="set-card">
              <p class="set-card__title"><T>个人资料</T></p>
          <div class="row">
            <span class="row__key"><T>头像</T></span>
            <div class="avatar-row">
              <AutoAvatar
                :name="user.user?.displayName || user.user?.username || ''"
                :value="user.user?.avatar"
                :seed="avatarSeed"
                :size="56"
              />
              <input
                v-model="avatarDraft"
                class="row__input avatar-input"
                maxlength="300"
                :placeholder="t('emoji / 单字 / 图片地址')"
                @keyup.enter="saveAvatar"
              />
              <input
                ref="avatarFileEl"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                class="avatar-file"
                @change="onAvatarFile"
              />
              <button
                type="button"
                class="mini-btn mini-btn--fav"
                :disabled="avatarUploading || avatarCooldownLeft > 0"
                @click="pickAvatarFile"
              >{{ t(avatarUploading ? '上传中…' : '上传图片') }}</button>
              <button
                type="button"
                class="mini-btn"
                :disabled="avatarSaving || avatarCooldownLeft > 0"
                @click="saveAvatar"
              >{{ avatarCooldownLeft > 0 ? `${avatarCooldownLeft}s 后可换` : avatarSaving ? '保存中…' : '保存' }}</button>
              <span v-if="avatarMsg" class="row__hint">{{ avatarMsg }}</span>
            </div>
          </div>
          <p class="set-card__note">
            <T>头像每分钟只能换一次（</T><b><T>服务端限制</T></b><T>）—— 冷却期内按钮显示剩余秒数。</T>
          </p>
          <div class="row">
            <span class="row__key"><T>用户名</T></span>
            <span class="row__val">{{ user.user?.username }}</span>
          </div>
          <div class="row">
            <span class="row__key"><T>昵称</T></span>
            <input v-model="profileDraft.displayName" class="row__input" maxlength="24" :placeholder="t('显示在导航栏里的名字')" />
          </div>
          <div class="row">
            <span class="row__key"><T>邮箱</T></span>
            <input v-model="profileDraft.email" class="row__input" maxlength="120" :placeholder="t('可留空')" />
          </div>
          <div class="row">
            <span class="row__key"><T>简介</T></span>
            <input v-model="profileDraft.bio" class="row__input" maxlength="300" :placeholder="t('一句话介绍自己的学习目标')" />
          </div>
          <div class="row row--action">
            <button type="button" class="panel__fs" :disabled="savingProfile" @click="saveProfile"><T>保存资料</T></button>
            <span v-if="profileMsg" class="sync sync--ok">{{ profileMsg }}</span>
            <span class="row__hint">注册于 {{ (user.user?.createdAt ?? '').slice(0, 10) }}</span>
          </div>
            </div>

            <div class="set-card">
              <p class="set-card__title"><T>账号安全</T></p>
              <div class="row">
                <span class="row__key"><T>密保</T></span>
                <span class="row__val">
                  <template v-if="secQuestion">{{ secQuestion }}</template>
                  <template v-else>
                    <b class="sec-warn"><T>还没设置</T></b> <T>—— 忘密码就只能找站长</T>
                  </template>
                </span>
              </div>
              <p v-if="secQuestion && secUpdatedAt" class="set-card__note">
                设置于 {{ secUpdatedAt.slice(0, 10) }}。换了答案就相当于换锁。
              </p>
              <p class="set-card__note">
                <T>密保是忘密码时自己重设的唯一途径：在登录页「忘记密码」里答对了就能直接改密码并登录。</T>
              </p>
              <div v-if="!secFormOn" class="row row--action">
                <button type="button" class="mini-btn mini-btn--fav" @click="secFormOn = true">
                  {{ t(secQuestion ? '更换密保' : '设置密保') }}
                </button>
              </div>

              <template v-if="secFormOn">
                <div class="row">
                  <span class="row__key"><T>问题</T></span>
                  <select v-model="secDraft.questionId" class="row__input sec-select">
                    <option v-for="q in secQuestions" :key="q.id" :value="q.id">{{ q.text }}</option>
                  </select>
                </div>
                <div v-if="secDraft.questionId === 'custom'" class="row">
                  <span class="row__key"><T>自己写</T></span>
                  <input
                    v-model="secDraft.custom"
                    class="row__input"
                    data-dir="off"
                    maxlength="80"
                    :placeholder="t('只有你知道答案的问题')"
                  />
                </div>
                <div class="row">
                  <span class="row__key"><T>答案</T></span>
                  <input
                    v-model="secDraft.answer"
                    class="row__input"
                    data-dir="off"
                    maxlength="120"
                    :placeholder="t('答案不区分大小写、忽略空格')"
                  />
                </div>
                <div class="row">
                  <span class="row__key"><T>当前密码</T></span>
                  <input
                    v-model="secDraft.password"
                    type="password"
                    class="row__input"
                    data-dir="off"
                    autocomplete="current-password"
                    :placeholder="t('验证是本人，才准改密保')"
                  />
                </div>
                <div class="row row--action">
                  <button
                    type="button"
                    class="mini-btn mini-btn--fav"
                    :disabled="secLoading"
                    @click="saveSecurity"
                  >
                    {{ t(secLoading ? '处理中…' : '保存密保') }}
                  </button>
                  <button
                    v-if="secQuestion"
                    type="button"
                    class="mini-btn"
                    :disabled="secLoading"
                    @click="dropSecurity"
                  >
                    <T>清除密保</T>
                  </button>
                  <button type="button" class="mini-btn" @click="secFormOn = false"><T>收起</T></button>
                </div>
              </template>
              <p v-if="secMsg" class="set-card__note">{{ secMsg }}</p>

              <p class="set-card__title set-card__title--gap"><T>改密码</T></p>
              <div class="row">
                <span class="row__key"><T>当前密码</T></span>
                <input
                  v-model="pwdDraft.current"
                  type="password"
                  class="row__input"
                  data-dir="off"
                  autocomplete="current-password"
                />
              </div>
              <div class="row">
                <span class="row__key"><T>新密码</T></span>
                <input
                  v-model="pwdDraft.next"
                  type="password"
                  class="row__input"
                  data-dir="off"
                  autocomplete="new-password"
                  :placeholder="t('至少 6 位')"
                />
              </div>
              <div class="row">
                <span class="row__key"><T>再输一次</T></span>
                <input
                  v-model="pwdDraft.confirm"
                  type="password"
                  class="row__input"
                  data-dir="off"
                  autocomplete="new-password"
                />
              </div>
              <div class="row row--action">
                <button
                  type="button"
                  class="mini-btn mini-btn--fav"
                  :disabled="pwdSaving || !pwdDraft.current || pwdDraft.next.length < 6"
                  @click="doChangePassword"
                >
                  {{ t(pwdSaving ? '处理中…' : '改密码') }}
                </button>
                <span v-if="pwdMsg" class="row__hint">{{ pwdMsg }}</span>
              </div>
              <p class="set-card__note">
                <T>改完其它设备上的登录会全部作废，需要重新登录 —— 这是为了防止别人拿到旧会话继续用。</T>
              </p>
            </div>

            <div class="set-card">
              <p class="set-card__title"><T>导航栏</T></p>
          <div class="row">
            <span class="row__key"><T>导航栏</T></span>
            <div class="plan-modes">
              <button
                type="button"
                :class="{ 'is-on': !settings.navCollapsed }"
                @click="settings.set('navCollapsed', false)"
              >
                <NavToggleIcon kind="collapse" :on="false" :size="14" />
                <span><T>展开</T></span>
              </button>
              <button
                type="button"
                :class="{ 'is-on': settings.navCollapsed }"
                @click="settings.set('navCollapsed', true)"
              >
                <NavToggleIcon kind="collapse" :on="true" :size="14" />
                <span><T>收起</T></span>
              </button>
            </div>
          </div>
          <div class="row">
            <span class="row__key"><T>排列</T></span>
            <div class="plan-modes">
              <button
                type="button"
                :class="{ 'is-on': !settings.navHorizontal }"
                @click="settings.set('navHorizontal', false)"
              >
                <NavToggleIcon kind="orientation" :on="false" :size="14" />
                <span><T>竖排（左侧）</T></span>
              </button>
              <button
                type="button"
                :class="{ 'is-on': settings.navHorizontal }"
                @click="settings.set('navHorizontal', true)"
              >
                <NavToggleIcon kind="orientation" :on="true" :size="14" />
                <span><T>横排（顶部）</T></span>
              </button>
            </div>
          </div>
              <p class="set-card__note">
                <T>收起 / 横排竖排都记在账号里，换设备还是这套。字号和字体在「文字格式」里调。</T>
              </p>
            </div>

            <div class="set-card">
              <p class="set-card__title"><T>每日任务量</T></p>
          <div class="row">
            <span class="row__key"><T>每日新词</T></span>
            <div class="stepper">
              <button type="button" @click="step('dailyNew', -5)">−</button>
              <span class="stepper__val">{{ study.dailyNew }}</span>
              <button type="button" @click="step('dailyNew', 5)">＋</button>
            </div>
          </div>
          <div class="row">
            <span class="row__key"><T>每日复习</T></span>
            <div class="stepper">
              <button type="button" @click="step('dailyReview', -5)">−</button>
              <span class="stepper__val">{{ study.dailyReview }}</span>
              <button type="button" @click="step('dailyReview', 5)">＋</button>
            </div>
          </div>
            </div>

            <div class="set-card">
              <p class="set-card__title"><T>背单词计划</T></p>
          <div class="row">
            <span class="row__key"><T>出题顺序</T></span>
            <div class="plan-modes">
              <button type="button" :class="{ 'is-on': study.orderMode === 'smart' }" @click="study.setOrder('smart')"><T>按记忆曲线</T></button>
              <button type="button" :class="{ 'is-on': study.orderMode === 'random' }" @click="study.setOrder('random')"><T>随机出现</T></button>
            </div>
          </div>
          <div class="row">
            <span class="row__key"><T>题型</T></span>
            <div class="plan-modes">
              <button type="button" :class="{ 'is-on': study.modes.includes('card') }" @click="study.toggleMode('card')"><T>复习卡</T></button>
              <button type="button" :class="{ 'is-on': study.modes.includes('choice') }" @click="study.toggleMode('choice')"><T>词义选择</T></button>
              <button type="button" :class="{ 'is-on': study.modes.includes('spell') }" @click="study.toggleMode('spell')"><T>拼写</T></button>
              <button type="button" :class="{ 'is-on': study.modes.includes('cloze') }" @click="study.toggleMode('cloze')"><T>例句填空</T></button>
            </div>
          </div>
          <div class="row">
            <span class="row__key"><T>重复背诵</T></span>
            <div class="plan-modes">
              <button type="button" :class="{ 'is-on': study.mixMastered }" @click="study.setMixMastered(!study.mixMastered)">
                {{ t(study.mixMastered ? '混入已掌握的词' : '只背计划内的词') }}
              </button>
            </div>
          </div>
          <!-- 本轮循环：答错的词排回队尾再考一遍（P4.18） -->
          <div class="row">
            <span class="row__key"><T>本轮循环</T></span>
            <div class="plan-modes">
              <button
                type="button"
                :class="{ 'is-on': study.recycleWrong }"
                @click="study.setRecycleWrong(!study.recycleWrong)"
              >
                {{ t(study.recycleWrong ? '答错的排回队尾再考' : '一轮只过一遍') }}
              </button>
            </div>
          </div>
              <p class="set-card__note">
                <T>每天背多少由「每日新词 / 每日复习」决定，</T><b><T>不按"到没到期"卡</T></b> <T>——
                记忆曲线只用来排序（最该复习的排前面）。
                「混入已掌握的词」用于重复背诵，按 1/5 以内掺进队列（间隔 ≥ 21 天的词）。</T>
              </p>
              <p class="set-card__note">
                <T>改动会写回后端（</T><code>PATCH /api/users/me</code><T>），换设备登录也是这套设置。</T>
                <span v-if="study.saving" class="sync sync--busy"><T>保存中…</T></span>
                <span v-else-if="study.dirty" class="sync"><T>待保存…</T></span>
                <span v-else class="sync sync--ok"><T>已同步</T></span>
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>

    <!-- 单词本详情弹窗（新建/编辑/笔记/本内查询都在里面） -->
    <WordbookModal />

    <!-- 导入本地词库（CSV/TXT）弹窗 -->
    <ImportModal />

    <!-- 公开设置弹窗（可见性 / 公开页信息 / 是否带笔记） -->
    <PublishModal @toast="(kind, text) => showToast(kind, text)" />

    <!-- 分享码弹窗（词库每本书的「分享」按钮） -->
    <ShareModal
      :open="shareOpen"
      :book="shareTarget"
      @close="shareOpen = false"
      @toast="(kind, text) => showToast(kind, text)"
    />

    <!-- 输入别人的分享码：导航栏底部入口，提交后直接跳 /s/:code -->
    <ShareCodeDialog :open="shareCodeOpen" @close="shareCodeOpen = false" />

    <!-- 头像裁剪窗：选完文件先裁，确认后才上传 -->
    <AvatarCrop v-if="cropFile" :file="cropFile" @done="onCropDone" @cancel="cropFile = null" />

    <!-- 横幅裁剪窗：选完文件先裁成宽幅，确认后才上传（10MB 上限在选文件时拦） -->
    <BannerCrop v-if="cropBannerFile" :file="cropBannerFile" @done="onBannerCropDone" @cancel="cropBannerFile = null" />

    <!-- 操作提示浮层：收藏成功/失败/重复都在这里给明确反馈 -->
    <div v-if="toast" class="toast" :class="'toast--' + toast.kind">{{ toast.text }}</div>

    <!-- 背单词弹窗：答题、反馈、详细信息都在里面 -->
    <StudyModal :open="studyOpen" @close="closeStudy" @lookup-form="lookupForm" />

    <!-- 错词本：实时清单 + 移出 + 专项背诵（P4.18） -->
    <WeakWordsModal
      :open="weakOpen"
      @close="weakOpen = false"
      @practice="studyWeak"
      @total="session.setWeakTotal"
    />

    <!-- 点页面上任意蒙文单词弹出的查词窗口 -->
    <!-- 点页面上任意蒙文单词弹出的查词窗口。
         @click.stop：弹窗内部的点击不要冒泡到全局监听 ——
         否则点弹窗里的词时，全局那段"点空白就关窗"的逻辑会把弹窗关掉（闪退）。 -->
    <div v-if="popup" class="word-popup" :style="popupStyle" @click.stop>
      <div class="word-popup__head">
        <span class="word-popup__word">{{ popup.word }}</span>
        <select v-if="wordbooks.books.length" v-model.number="favoriteTarget" class="fav-select">
          <option v-for="bk in wordbooks.books" :key="bk.id" :value="bk.id">{{ bk.name }}</option>
        </select>
        <button type="button" class="mini-btn" @click="popup = null">✕</button>
      </div>
      <p v-if="popupLoading" class="word-popup__line"><T>查询中…</T></p>
      <template v-else-if="popupResult.length">
        <div v-for="w in popupResult" :key="'pw' + w.id" class="word-popup__item">
          <p class="word-popup__line">
            <b>{{ w.headword }}</b>
            <span v-if="w.phonetic" class="word-popup__phon">/{{ w.phonetic }}/</span>
            <span v-if="w.pos" class="word-popup__tag">{{ w.pos }}</span>
            <button type="button" class="mini-btn word-popup__fav" @click="favorite(w)"><T>收藏</T></button>
          </p>
          <!-- 释义：只显示与查询词相关的义项；蒙文段逐词可点，就地继续下钻 -->
          <p class="word-popup__line">
            <template
              v-for="(run, ri) in mnRuns(relevantMeaning(w.meaning, popup.word))"
              :key="'pm' + w.id + '-' + ri"
            >
              <span v-if="run.mn" class="detail__mn--words">
                <button
                  v-for="(token, ti) in wordTokens(run.text)"
                  :key="'pmw' + w.id + '-' + ri + '-' + ti"
                  type="button"
                  class="word-link"
                  @click="popupLookup(token.lookup)"
                >{{ token.raw }}</button>
              </span>
              <template v-else>{{ run.text }}</template>
            </template>
          </p>
          <!-- 例句里的蒙文单词同样可点，就地往下钻 -->
          <p v-if="w.examples?.length" class="word-popup__ex">
            <T>例句：</T>
            <span class="detail__mn--words">
              <button
                v-for="(token, ti) in wordTokens(w.examples[0]?.mn ?? '')"
                :key="'pex' + w.id + '-' + ti"
                type="button"
                class="word-link"
                @click="popupLookup(token.lookup)"
              >{{ token.raw }}</button>
            </span>
            {{ w.examples[0]?.zh }}
          </p>
        </div>
      </template>
      <p v-else class="word-popup__line">词典里没有「{{ popup.word }}」</p>
      <p v-if="favoriteMsg" class="word-popup__line word-popup__favmsg">{{ favoriteMsg }}</p>
    </div>
  </div>
</template>

<style scoped>
/* ── 整页：锁在视口高度，四个面板各自内部滚动、互不牵连 ─────────
   （之前放开高度，结果最长的面板把同行其它面板也撑长了） */
.main-page {
  /* 给导航栏让出的留白。写成变量，导航收起 / 横排时只改这两个值，
     正文区的宽高就自动跟着变（见下面 .is-nav-* 那几条）。 */
  --nav-gap-x: 0rem;
  --nav-gap-y: 0rem;
  display: flex;
  flex: 1;
  min-height: 0;
  gap: 1.5rem;
  height: 100%;
  overflow: hidden;
  padding-left: var(--nav-gap-x);
  padding-top: var(--nav-gap-y);
}

/* ── 左：竖导航 ───────────────────────────────────────────────── */
.side-nav {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
  flex: 0 0 15rem;
  padding: 1.5rem 1.25rem;
  background: linear-gradient(165deg, rgb(7 30 38 / 0.86), rgb(4 14 22 / 0.9));
  border: 1px solid rgb(88 204 2 / 0.28);
  clip-path: polygon(18px 0, 100% 0, 100% calc(100% - 18px), calc(100% - 18px) 100%, 0 100%, 0 18px);
}

.side-nav__brand {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding-bottom: 1rem;
  border-bottom: 1px solid rgb(88 204 2 / 0.2);
}
.side-nav__brand-cn {
  font-size: 1.25rem;
  letter-spacing: 0.2em;
  color: #3c3c3c;
  text-shadow: 0 0 12px rgb(88 204 2 / 0.6);
}
.side-nav__brand-en {
  font-size: 0.6rem;
  letter-spacing: 0.28em;
  color: rgb(158 240 226 / 0.7);
}

.side-nav__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.side-nav__item {
  width: 100%;
  display: grid;
  grid-template-columns: 2rem 1fr;
  grid-template-rows: auto auto;
  align-items: center;
  gap: 0 0.6rem;
  padding: 0.7rem 0.8rem;
  background: transparent;
  border: 1px solid transparent;
  color: rgb(200 240 235 / 0.75);
  text-align: left;
  cursor: pointer;
  transition:
    background-color 0.2s ease,
    border-color 0.2s ease,
    color 0.2s ease;
}
.side-nav__item:hover {
  background: rgb(88 204 2 / 0.08);
  border-color: rgb(88 204 2 / 0.35);
  color: #3c3c3c;
}
.side-nav__item.is-active {
  background: rgb(88 204 2 / 0.14);
  border-color: #58cc02;
  color: #3c3c3c;
  box-shadow: inset 3px 0 0 #58cc02;
}
.side-nav__no {
  grid-row: span 2;
  font-family: ui-monospace, "Consolas", monospace !important;
  font-size: 1rem;
  color: rgb(88 204 2 / 0.85);
}
.side-nav__label {
  font-size: 1rem;
  letter-spacing: 0.14em;
}
.side-nav__en {
  font-size: 0.55rem;
  letter-spacing: 0.22em;
  color: rgb(158 240 226 / 0.55);
}

.side-nav__lang {
  align-self: flex-start;
  margin-top: 0.15rem;
}

.side-nav__foot {
  margin-top: auto;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  font-size: 0.7rem;
  letter-spacing: 0.1em;
}
/* 输入分享码：和「返回」同级，但用中性色 —— 它是入口，不是当前状态 */
.side-nav__code {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0;
  border: 0;
  background: none;
  color: rgb(158 240 226 / 0.72);
  font-size: 0.7rem;
  letter-spacing: 0.1em;
  cursor: pointer;
}
.side-nav__code:hover {
  color: #58cc02;
  text-shadow: 0 0 10px rgb(88 204 2 / 0.7);
}
/* 收起导航时文字会溢出，只留图标（title 里有说明） */
.side-nav.is-collapsed .side-nav__code {
  align-self: center;
  font-size: 0.95rem;
}
.side-nav.is-collapsed .side-nav__code-text {
  display: none;
}
.side-nav__back {
  color: #58cc02;
  text-decoration: none;
}
.side-nav__back:hover {
  text-shadow: 0 0 10px rgb(88 204 2 / 0.8);
}
.side-nav__hint {
  color: rgb(158 240 226 / 0.5);
}

/* 当前用户 + 退出登录 */
.side-nav__user {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding-bottom: 0.7rem;
  margin-bottom: 0.2rem;
  border-bottom: 1px solid rgb(88 204 2 / 0.14);
}
.side-nav__user-key {
  font-size: 0.6rem;
  letter-spacing: 0.22em;
  color: rgb(158 240 226 / 0.5);
}
.side-nav__user-name {
  font-size: 0.9rem;
  letter-spacing: 0.08em;
  color: #3c3c3c;
  text-shadow: 0 0 10px rgb(88 204 2 / 0.45);
}
.side-nav__logout {
  align-self: flex-start;
  margin-top: 0.4rem;
  padding: 0.25rem 0.6rem;
  border: 1px solid rgb(88 204 2 / 0.35);
  background: transparent;
  color: #58cc02;
  font-size: 0.68rem;
  letter-spacing: 0.14em;
  cursor: pointer;
  transition: background-color 0.2s ease, border-color 0.2s ease;
}
.side-nav__logout:hover {
  background: rgb(88 204 2 / 0.16);
  border-color: #58cc02;
}

/* 设置同步状态 */
.sync {
  margin-left: 0.5rem;
  color: rgb(200 240 235 / 0.75);
}
.sync--ok {
  color: rgb(88 204 2 / 0.85);
}
.sync--busy {
  color: #ffd98a;
}

/* ── 中：正文（横向翻动） ─────────────────────────────────────── */
.content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.track {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow-x: auto;
  overflow-y: hidden; /* 只能左右 */
  scroll-snap-type: x mandatory;
  scroll-behavior: smooth;
  scrollbar-width: none; /* 翻页器已经表达了位置，滚动条就不必露出来 */
}
.track::-webkit-scrollbar {
  display: none;
}

.panel {
  flex: 0 0 100%;
  scroll-snap-align: start;
  /* 内容偏长时允许面板内部滚动：整页依然只能左右翻动，
     但至少不会有内容被裁掉看不见（窄屏尤其需要） */
  overflow-x: hidden;
  overflow-y: auto;
  padding: 2rem 2.25rem;
  background: linear-gradient(165deg, rgb(7 30 38 / 0.82), rgb(4 14 22 / 0.88));
  border: 1px solid rgb(88 204 2 / 0.22);
  clip-path: polygon(22px 0, 100% 0, 100% calc(100% - 22px), calc(100% - 22px) 100%, 0 100%, 0 22px);
}

/* 面板内两栏：宽屏并排，窄屏自动堆叠 */
.panel__cols {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr));
  gap: 1.5rem 2rem;
}
.panel__col {
  min-width: 0;
}

/* 记忆曲线卡片：压在三栏下面的整行，别和三栏挤在一起 */
.study-srs {
  margin-top: 1.35rem;
  max-width: min(100%, 46rem);
}

.panel__head {
  display: flex;
  align-items: baseline;
  gap: 0.8rem;
  padding-bottom: 1rem;
  border-bottom: 1px solid rgb(88 204 2 / 0.18);
}
.panel__no {
  font-family: ui-monospace, "Consolas", monospace !important;
  font-size: 0.9rem;
  color: rgb(88 204 2 / 0.8);
}
.panel__title {
  margin: 0;
  font-size: 1.6rem;
  letter-spacing: 0.22em;
  color: #3c3c3c;
  text-shadow: 0 0 14px rgb(88 204 2 / 0.5);
}
.panel__en {
  font-size: 0.6rem;
  letter-spacing: 0.3em;
  color: rgb(158 240 226 / 0.55);
}

/* 全屏按钮：面板右上角（margin-left:auto 顶到最右） */
.panel__fs {
  margin-left: auto;
  padding: 0.4rem 0.8rem;
  border: 1px solid rgb(88 204 2 / 0.4);
  background: rgb(88 204 2 / 0.06);
  color: #58cc02;
  font-size: 0.7rem;
  letter-spacing: 0.18em;
  cursor: pointer;
  transition:
    background-color 0.2s ease,
    border-color 0.2s ease;
}
.panel__fs:hover {
  background: rgb(88 204 2 / 0.18);
  border-color: #58cc02;
}

/* 真·全屏时：铺满屏幕、去掉切角、换成不透明底（全屏下页面背景和上下包边都不渲染了，
   半透明的话会露出黑底） */
.panel:fullscreen {
  padding: 3rem 3.5rem;
  background: linear-gradient(165deg, #08202a 0%, #04101a 100%);
  clip-path: none;
}
.panel:-webkit-full-screen {
  padding: 3rem 3.5rem;
  background: linear-gradient(165deg, #08202a 0%, #04101a 100%);
  clip-path: none;
}
.panel:fullscreen .panel__title {
  font-size: 2.4rem;
}
.panel:fullscreen .panel__lead {
  font-size: 1.15rem;
}

.panel__lead {
  margin: 1.5rem 0 1rem;
  color: rgb(210 245 240 / 0.9);
  letter-spacing: 0.08em;
}
.panel__note {
  margin-top: 1.5rem;
  font-size: 0.78rem;
  line-height: 1.9;
  color: rgb(180 225 220 / 0.65);
}
.panel__note code {
  font-family: ui-monospace, "Consolas", monospace !important;
  color: #58cc02;
}

/* 学习面板的数字 */
.stats {
  display: flex;
  gap: 1rem;
  flex-wrap: wrap;
}
.stat {
  min-width: 7rem;
  padding: 1rem 1.25rem;
  border: 1px solid rgb(88 204 2 / 0.28);
  background: rgb(88 204 2 / 0.06);
}
.stat__num {
  display: block;
  font-family: ui-monospace, "Consolas", monospace !important;
  font-size: 2rem;
  line-height: 1.1;
  color: #3c3c3c;
  text-shadow: 0 0 16px rgb(88 204 2 / 0.7);
}
.stat__key {
  font-size: 0.7rem;
  letter-spacing: 0.2em;
  color: rgb(158 240 226 / 0.7);
}

/* ── 查词面板：输入框 + 结果 ─────────────────────────────────── */
.search-input {
  width: 100%;
  padding: 0.8rem 1rem;
  border: 1px solid rgb(88 204 2 / 0.3);
  background: rgb(4 14 22 / 0.7);
  color: #3c3c3c;
  font-size: 0.95rem;
  outline: none;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}
.search-input::placeholder {
  color: rgb(150 200 200 / 0.38);
}
.search-input:focus {
  border-color: #58cc02;
  box-shadow: 0 0 0 1px rgb(88 204 2 / 0.3), 0 0 18px rgb(88 204 2 / 0.2);
}

.entries {
  list-style: none;
  margin: 1rem 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.entry {
  padding: 0.8rem 0.9rem;
  border: 1px solid rgb(88 204 2 / 0.18);
  background: rgb(6 24 32 / 0.6);
}
.entry__top {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.entry__text {
  font-size: 1.25rem;
  color: #3c3c3c;
  text-shadow: 0 0 12px rgb(88 204 2 / 0.45);
}
.entry__phon {
  font-size: 0.78rem;
  color: rgb(158 240 226 / 0.7);
}
.entry__from {
  margin-left: auto;
  padding: 0.1rem 0.45rem;
  border: 1px solid rgb(88 204 2 / 0.35);
  background: transparent;
  color: rgb(88 204 2 / 0.85);
  font-size: 0.66rem;
  letter-spacing: 0.12em;
  cursor: pointer;
}
.entry__from:hover {
  background: rgb(88 204 2 / 0.16);
}
.entry__meaning {
  margin: 0.35rem 0 0;
  font-size: 0.85rem;
  color: rgb(210 245 240 / 0.85);
}
.entry__note {
  margin: 0.35rem 0 0;
  padding-left: 0.6rem;
  border-left: 2px solid rgb(88 204 2 / 0.35);
  font-size: 0.78rem;
  line-height: 1.75;
  color: rgb(190 235 230 / 0.8);
  white-space: pre-wrap;
}

/* ── 词库左栏：新建 + 导入 + 单词本列表（按钮位置统一）──────────────
   两条规则管住左栏所有按钮，行与行之间对齐、顺序固定：
     · 「新建 / 导入」这类动作 → 输入框下面单独一排（.book-actions）
     · 每本书的操作           → 卡片底部单独一排（.book__ops），固定 加词/改名/删除
   计数也单独占一行：它的宽度会随数字变，跟按钮同排就会把按钮顶得忽左忽右。 */
.book-create {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}
/* 列布局里不要再吃 .search-input 自带的 margin-bottom（会和 gap 叠加） */
.book-create .search-input {
  margin-bottom: 0;
}
.book-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.book-hint {
  margin: 0;
  font-size: 0.68rem;
  color: #6b7a8c;
}
.books {
  list-style: none;
  margin: 1rem 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.book {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.7rem 0.8rem;
  border: 1px solid rgb(88 204 2 / 0.18);
  background: rgb(6 24 32 / 0.6);
}
/* 第一行：名字 + 描述 | 状态徽章（固定在右上角） */
.book__top {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
}
.book__main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  border: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
  padding: 0;
}
/* 深色主题那段（后面还有一条 .panel__note,…, .book__desc { writing-mode: vertical-lr }）
   只挑了几个类名，按"谁在后面"决胜 —— 所以这里用两个类名把优先级压过去，
   不依赖书写顺序。中文竖排根本没法读：之前书名/描述是一列竖字就是这个原因。 */
.book .book__name,
.book .book__desc,
.book .book__count {
  writing-mode: horizontal-tb !important;
  text-orientation: mixed;
}
.book__name {
  font-size: 1rem;
  letter-spacing: 0.06em;
  line-height: 1.35;
  color: #3c3c3c;
  word-break: break-word;
}
.book__main:hover .book__name {
  text-shadow: 0 0 12px rgb(88 204 2 / 0.7);
}
.book__desc {
  font-size: 0.72rem;
  line-height: 1.4;
  max-height: none;
  color: rgb(180 225 220 / 0.6);
}
/* 第二行：计数（左对齐，位置固定，不和按钮抢宽度） */
.book__count {
  margin: 0;
  font-family: ui-monospace, "Consolas", monospace !important;
  font-size: 0.7rem;
  color: rgb(88 204 2 / 0.8);
}
/* 第三行：操作按钮，跟上面用一条虚线隔开 */
.book__ops {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  padding-top: 0.4rem;
  border-top: 1px dashed rgb(88 204 2 / 0.16);
}
/* 可见性/审核状态徽章：也是「公开设置」的入口（点开就能改）。
   颜色都带 !important —— 浅色主题里 `.book * { color: … !important }` 会盖掉它们。 */
.book__vis {
  flex: 0 0 auto;
  padding: 0.25rem 0.45rem;
  border: 1px solid #e5e5e5;
  border-radius: 6px;
  background: #f7fafc;
  color: #6b7a8c !important;
  font-size: 0.68rem;
  white-space: nowrap;
  cursor: pointer;
}
.book__vis:hover {
  border-color: #a5ed6e;
  color: #3f8f02 !important;
}
.book__vis.is-public {
  background: #f0fbe4;
  border-color: #a5ed6e;
  color: #3f8f02 !important;
}
.book__vis.is-pending {
  background: #fff7e6;
  border-color: #ffd591;
  color: #8a5a00 !important;
}
.book__vis.is-link {
  background: #eef4ff;
  border-color: #adc6ff;
  color: #2b4a8b !important;
}
.book__vis.is-bad {
  background: #fdecea;
  border-color: #f5b5b0;
  color: #b3261e !important;
}
/* 删除：给一点危险色，别和「改名」长得一模一样。
   用两个类名 + !important 是为了压过浅色主题里那条 `.mini-btn { … !important }`。 */
.mini-btn.mini-btn--danger {
  border-color: #f5b5b0 !important;
  color: #b3261e !important;
}
.mini-btn.mini-btn--danger:hover {
  background: #fdecea !important;
  border-color: #e08b84 !important;
}
.mini-btn {
  padding: 0.3rem 0.55rem;
  border: 1px solid rgb(88 204 2 / 0.4);
  background: transparent;
  color: #58cc02;
  font-size: 0.68rem;
  letter-spacing: 0.1em;
  cursor: pointer;
  transition: background-color 0.2s ease;
}
.mini-btn:hover {
  background: rgb(88 204 2 / 0.16);
}

/* ── 词库：左单词本列表 / 右选中本词条 ───────────────────── */
.lib {
  display: grid;
  grid-template-columns: minmax(min(100%, 15rem), 21rem) minmax(0, 1fr);
  gap: 1.2rem;
  align-items: start;
  min-height: 0;
}
.lib__books {
  min-width: 0;
}
.lib__entries {
  min-width: 0;
  border: 1px solid rgb(255 255 255 / 0.7);
  /* 浅色玻璃底：条目卡片本身是半透明白，容器再压深色就会反衬成"脏灰" */
  background: rgb(255 255 255 / calc(var(--aero-alpha, 0.9) * 0.5));
  -webkit-backdrop-filter: blur(18px) saturate(1.5);
  backdrop-filter: blur(18px) saturate(1.5);
  border-radius: 16px;
  padding: 0.9rem;
  /* 词条多时右侧自己滚：左侧单词本列表始终露在外面，不用滚回顶部再换本。
     减掉 --nav-gap-y —— 横排时导航占掉一行，这里的高度要跟着让出来。 */
  max-height: calc(62vh - var(--nav-gap-y, 0rem));
  overflow-y: auto;
}
.lib__head {
  display: flex;
  align-items: center;
  /* 窄屏时标题/查询框/两个按钮放不下就换行，别把按钮顶出面板 */
  flex-wrap: wrap;
  gap: 0.6rem;
  margin-bottom: 0.8rem;
}
.lib__title {
  margin: 0;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lib__hint {
  padding: 2rem 0;
  text-align: center;
}
.book.is-active {
  border-color: rgb(88 204 2 / 0.6);
  background: rgb(88 204 2 / 0.1);
}
.entry__badge {
  padding: 0.05rem 0.4rem;
  border: 1px solid rgb(255 217 138 / 0.5);
  color: #ffd98a;
  font-size: 0.6rem;
  letter-spacing: 0.12em;
}
.entry__tag {
  color: rgb(88 204 2 / 0.65);
  font-size: 0.68rem;
}
.entry__ops {
  display: flex;
  gap: 0.35rem;
  flex-shrink: 0;
  /* 现在它住在展开层的最底下：和上面的详情隔开一点 */
  margin-top: 0.7rem;
  padding-top: 0.6rem;
  border-top: 1px dashed rgb(88 204 2 / 0.16);
}

/* ── 词条：摘要行 → 详情（层层递进）───────────────────────────────
   第一条只给「词形 + 转写 + 释义」，笔记 / 变形 / 例句 / 词组收进第二层。
   以前全部铺开，一条词条能占半屏，一屏放不下几条 —— 这才是"显示不全"
   的另一半原因（另一半是窄屏两栏堆叠把词条区压成 38px）。 */

/* 窄屏的「← 单词本」返回键：桌面两栏并排时不需要 */
.lib__back {
  display: none;
}

.entry__brief {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.1rem 0.5rem;
  width: 100%;
  /* 右边给箭头留位置：不然长释义会钻到箭头底下 */
  padding: 0 1.1rem 0 0;
  font: inherit;
  color: inherit;
  text-align: start;
  background: transparent;
  border: 0;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
/* 释义在摘要里占满剩余宽度（否则长释义会被挤成一列窄条），
   高度由上面的 max-height 截断 */
.entry__brief .entry__meaning {
  flex: 1 1 12rem;
  min-width: 0;
}
.entry__brief:focus-visible {
  outline: 1px solid rgb(88 204 2 / 0.6);
  outline-offset: 3px;
  border-radius: 3px;
}
/* 进到摘要行里就不再要"另起一段"的上边距 */
.entry__brief .entry__meaning {
  margin: 0;
  /* 摘要只给一两句。释义里嵌了大段竖排蒙文时，不截断的话一张卡能长到
     1100px —— 一屏只剩一条，这才是"显示不全"最直观的那一半原因。
     展开层里有不截断的完整版，信息不会丢。 */
  max-height: 3.1rem;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, #000 72%, transparent 100%);
  mask-image: linear-gradient(to bottom, #000 72%, transparent 100%);
}

/* 展开层：完整释义，不截断 */
.entry__meaning--full {
  max-height: none;
  overflow: visible;
  -webkit-mask-image: none;
  mask-image: none;
}
.detail--meaning .detail__label {
  margin-bottom: 0.2rem;
}

.entry__chev {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
  font-size: 0.95rem;
  line-height: 1;
  color: rgb(88 204 2 / 0.7);
  transition: transform 0.18s ease;
  pointer-events: none;
}
.entry.is-open .entry__chev {
  transform: rotate(180deg);
}

.entry__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
  margin-top: 0.4rem;
}

.entry__more {
  display: none;
  margin-top: 0.55rem;
  padding-top: 0.55rem;
  border-top: 1px dashed rgb(88 204 2 / 0.22);
}
.entry.is-open .entry__more {
  display: block;
}

@media (max-width: 720px) {
  .lib {
    grid-template-columns: 1fr;
  }

  /* 一次只显示一层：两栏上下堆叠会把词条区压到几十像素高，
     列表只剩一条缝 —— 改成"点进本子才看词条，看完按 ← 退回"。 */
  .lib[data-level='books'] .lib__entries {
    display: none;
  }
  .lib[data-level='entries'] .lib__books {
    display: none;
  }
  /* 占了整屏就没必要再自己滚，交给面板滚，高度才是真实的。
     style.css 里 `.lib__entries > ul { flex:1 1 auto; min-height:0; overflow-y:auto }`
     是给桌面两栏写的：栏高固定，列表自己滚。分层之后这一层铺满整屏，
     再套一个内部滚动框就会出现"框里只有一小条、底下全是空白"。 */
  .lib[data-level='entries'] .lib__entries {
    max-height: none;
    overflow: visible;
  }
  /* 分层后这一层的内容要按真实高度铺开，由 .panel 统一滚；
     留着 flex:1 1 auto + min-height:0 会让它被压成一格、内容溢出到框外。 */
  .lib[data-level='entries'] {
    flex: 0 0 auto;
    min-height: auto;
  }
  .lib[data-level='entries'] .lib__entries {
    flex: 0 0 auto;
    min-height: auto;
  }
  .lib[data-level='entries'] .lib__entries > ul,
  .lib[data-level='entries'] .lib__list {
    flex: 0 0 auto;
    min-height: auto;
    max-height: none;
    overflow: visible;
  }

  .lib__back {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    flex: 0 0 auto;
    padding: 0.25rem 0.55rem;
    font-size: 0.74rem;
    color: rgb(88 204 2 / 0.9);
    background: rgb(88 204 2 / 0.08);
    border: 1px solid rgb(88 204 2 / 0.35);
    border-radius: 4px;
    cursor: pointer;
  }

  /* 手机上摘要行是一整块可点区域，给足触摸高度 */
  .entry__brief {
    padding: 0.15rem 0;
  }
  .entry__more {
    padding-bottom: 0.2rem;
  }
}

/* ── 设置面板：资料输入 ───────────────────────────────────────
   底色原来是 `rgb(3 12 18 / .7)`（深色主题遗留），而 .set-card 是浅色卡片，
   深底 + #3c3c3c 深字 = 敲进去的东西基本看不见。改成白底深字；
   皮肤层（skins.css）会用 .row__input.row__input 再盖一层，不受影响。 */
.row__input {
  flex: 1;
  min-width: 0;
  padding: 0.45rem 0.6rem;
  border: 1px solid rgb(88 204 2 / 0.28);
  background: #fff;
  color: #2b3946;
  font-size: 0.85rem;
  outline: none;
}
.row__input:focus {
  border-color: #58cc02;
  box-shadow: 0 0 12px rgb(88 204 2 / 0.25);
}
.row__input::placeholder {
  color: #b8b8b8;
}
/* 昵称/邮箱那几行的"当前值"也是浅色卡片上的浅色字，一起改成深色 */
.row__val {
  font-family: ui-monospace, "Consolas", monospace !important;
  color: #5c6b75;
}
/* 「还没设置」这类提醒字，别和正文一个颜色 */
.sec-warn {
  color: #d97706;
}
/* 卡内小标题（和 .set-card__title 同款，只是卡内再分一节时用） */
.set-card__title--gap {
  margin-top: 1rem;
}
/* 下拉：和 .row__input 同款描边，否则浏览器默认样式在浅卡上很突兀 */
select.sec-select {
  width: 100%;
  cursor: pointer;
}
.row--action {
  gap: 0.75rem;
}
.row__hint {
  margin-left: auto;
  font-size: 0.7rem;
  color: rgb(180 225 220 / 0.45);
}

/* ── 学习面板：补记今天 ─────────────────────────────────────── */
.panel__lead--gap {
  margin-top: 1.6rem;
}
.log-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.6rem;
}
.log-field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.log-field > span {
  font-size: 0.65rem;
  letter-spacing: 0.16em;
  color: rgb(158 240 226 / 0.8);
}
.log-field input {
  width: 7rem;
  padding: 0.5rem 0.6rem;
  border: 1px solid rgb(88 204 2 / 0.28);
  background: rgb(3 12 18 / 0.7);
  color: #3c3c3c;
  font-family: ui-monospace, "Consolas", monospace !important;
  font-size: 0.9rem;
  outline: none;
}
.log-field input:focus {
  border-color: #58cc02;
}
.log-field--wide {
  flex: 1;
  min-width: 12rem;
}
.log-field--wide input {
  width: 100%;
}

/* 词库面板的行 */
.lines {
  list-style: none;
  margin: 0;
  padding: 0;
}
.line {
  display: flex;
  justify-content: space-between;
  padding: 0.8rem 0.25rem;
  border-bottom: 1px dashed rgb(88 204 2 / 0.2);
  color: rgb(210 245 240 / 0.85);
  letter-spacing: 0.08em;
}
.line__val {
  font-family: ui-monospace, "Consolas", monospace !important;
  color: rgb(158 240 226 / 0.7);
}

/* 设置面板的步进器 */
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.9rem 0.25rem;
  border-bottom: 1px dashed rgb(88 204 2 / 0.2);
}
.row__key {
  color: rgb(210 245 240 / 0.9);
  letter-spacing: 0.1em;
}
.stepper {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.stepper button {
  width: 2.2rem;
  height: 2.2rem;
  border: 1px solid rgb(88 204 2 / 0.45);
  background: rgb(88 204 2 / 0.08);
  color: #58cc02;
  font-size: 1.1rem;
  line-height: 1;
  cursor: pointer;
  transition: background-color 0.2s ease, border-color 0.2s ease;
}
.stepper button:hover {
  background: rgb(88 204 2 / 0.2);
  border-color: #58cc02;
}
.stepper__val {
  min-width: 3rem;
  text-align: center;
  font-family: ui-monospace, "Consolas", monospace !important;
  font-size: 1.15rem;
  color: #3c3c3c;
}

/* 翻页器 */
.pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 1rem;
}
.pager__btn {
  width: 2.4rem;
  height: 2.4rem;
  border: 1px solid rgb(88 204 2 / 0.45);
  background: rgb(7 30 38 / 0.7);
  color: #58cc02;
  font-size: 1.2rem;
  line-height: 1;
  cursor: pointer;
  transition: background-color 0.2s ease, opacity 0.2s ease;
}
.pager__btn:hover:not(:disabled) {
  background: rgb(88 204 2 / 0.18);
}
.pager__btn:disabled {
  opacity: 0.3;
  cursor: default;
}
.pager__pos {
  font-family: ui-monospace, "Consolas", monospace !important;
  letter-spacing: 0.2em;
  color: rgb(180 225 220 / 0.8);
}
.pager__pos i {
  font-style: normal;
  color: rgb(88 204 2 / 0.5);
}

@keyframes blink {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .track {
    scroll-behavior: auto;
  }
  .fake-input__caret {
    animation: none;
  }
}

/* 窄屏：导航收窄，只留序号和中文 */
@media (max-width: 860px) {
  .main-page {
    gap: 0.75rem;
  }
  .panel__cols {
    grid-template-columns: 1fr;
  }
  .side-nav {
    flex-basis: 9rem;
    padding: 1rem 0.75rem;
  }
  .side-nav__en {
    display: none;
  }
  .side-nav__item {
    grid-template-columns: 1.5rem 1fr;
    padding: 0.55rem 0.5rem;
  }
  .panel {
    padding: 1.25rem 1.25rem;
  }
  .panel__title {
    font-size: 1.25rem;
  }
}

/* ═══════════ 竖排：贴合传统蒙文 ═══════════════════════════════
   蒙文是竖写文字 —— Unicode 里它的字形本身就是"躺着的"，
   横排会连不上、断字，所以全站的阅读性文字统一改成
   writing-mode: vertical-lr：从上到下成列、列从左到右，
   这正是传统蒙文的行文方向。
   两处例外：纯数字竖排会被旋转 90°，读起来反而费劲；
   按钮文字保持横排，和首页「进入」按钮一致。 */
.side-nav__brand-cn,
.side-nav__brand-en,
.side-nav__label,
.side-nav__en,
.side-nav__user-key,
.side-nav__user-name,
.side-nav__back,
.side-nav__hint,
.panel__note,
.stat__key,
.row__key,
.row__hint,
.book__name,
.book__desc,
.entry__text,
.entry__phon,
.entry__meaning,
.entry__note,
.log-field > span {
  writing-mode: vertical-lr;
  text-orientation: mixed;
}

/* 面板标题横排（四个板块一致）：标题 + 英文名在同一行，读起来更像栏目标题 */
.panel__head {
  align-items: baseline;
}
.panel__title {
  writing-mode: horizontal-tb;
  font-size: 1.5rem;
  letter-spacing: 0.2em;
}
.panel__en {
  writing-mode: horizontal-tb;
  max-height: none;
}
/* 小节标题也横排（和面板标题一致）：「今天的任务」「个人记录」「补记今天」「今日记录」 */
.panel__lead {
  writing-mode: horizontal-tb;
  max-height: none;
  margin: 1.2rem 0 0.7rem;
}
.panel__lead--gap {
  margin-top: 1.6rem;
}
/* 竖排里那些"上限高度"对横排标题没意义，去掉以免裁字 */
.panel__note,
.entry__note,
.book__desc {
  max-height: 11rem;
}
.side-nav__brand-en,
.side-nav__en {
  max-height: 5rem;
  overflow: hidden;
}

/* 导航项：原来是 2×2 网格，竖排后改成"数字 + 竖排标签"并排 */
.side-nav__item {
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  padding: 0.7rem 0.8rem;
}
.side-nav__no {
  flex: 0 0 auto;
  line-height: 1.6;
}
.side-nav__label {
  flex: 0 1 auto;
  font-size: 1.05rem;
  line-height: 1.15;
}
.side-nav__en {
  flex: 0 1 auto;
}

/* 输入框：竖排后"宽度"变成一列的粗细，用高度换宽度 */
.search-input,
.row__input,
.log-field input {
  writing-mode: vertical-lr;
  text-align: start;
  padding: 0.6rem 0.5rem;
}
.search-input {
  width: 3rem;
  height: 12rem;
}
.row__input {
  flex: 0 0 auto;      /* 竖排后不要再横向拉伸，宽度就是一列的粗细 */
  width: 2.6rem;
  height: 8rem;
}
.log-field input {
  width: 2.6rem;
  height: 6rem;
}
.log-field--wide input {
  width: 2.6rem;
  height: 10rem;
}

/* 数字输入框是例外：竖排会把数字旋转 90°，读起来更费劲，保持横排 */
.search-input[type='number'],
.row__input[type='number'],
.log-field input[type='number'] {
  writing-mode: horizontal-tb;
  width: 5rem;
  height: 2.6rem;
  text-align: center;
}

/* 查词面板：竖排输入框靠左成列，结果在右边 */
.panel__search-row {
  display: flex;
  align-items: flex-start;
  gap: 1.25rem;
}
.panel__search-row > .entries,
.panel__search-row > .panel__note {
  flex: 1;
  min-width: 0;
  margin-top: 0;
}

/* 补记今天：四个输入框并排，每个是一列 */
.log-row {
  align-items: flex-start;
}

/* ═══════════ 按参考图把竖排做得更合理 ═══════════════════════════
   参考那张蒙文站点的要点：**每个信息单元是一条完整的竖排文本**（从上往下读），
   多条并排时从左往右排成列，靠留白和字重拉开层次。
   上一版做成了"竖排标签 + 横排数值"的混排 —— 一条信息被劈成两截，读起来别扭。
   现在的规则：
     · 装列表的容器本身竖排 → 条目自然从左往右排成列（和参考图一致）
     · 条目内部的标签和数值 inline 接起来，成为同一条竖排文本
     · 列与列之间用竖细线分隔，替代原来的横向虚线下划线 */
.stats,
.lines {
  writing-mode: vertical-lr;
  display: block; /* 不能是 flex：竖排下 flex 主轴也会跟着转，条目会竖着堆 */
}
/* 竖排里方向是反的：inline 方向 = 从上到下，block 方向 = 从左往右。
   所以要"并排成列"必须用 block（我第一版错用了 inline-block，结果卡片竖着堆）。 */
.stat,
.line {
  display: block;
  writing-mode: inherit;
  border-bottom: 0;
  border-right: 1px dashed rgb(88 204 2 / 0.18);
  /* 竖排下高度 = inline 尺寸，默认会被容器压扁，按内容撑开 */
  inline-size: max-content;
  block-size: auto;
}
.stat > span,
.line > span {
  display: inline-block;
}
/* 列表容器给足高度，让每列能完整竖着写下来 */
.lines {
  min-height: 11rem;
}
.stat {
  border-right: 1px solid rgb(88 204 2 / 0.22);
  padding: 0.55rem 0.75rem;
  background: rgb(88 204 2 / 0.05);
  margin-left: 0.5rem; /* 竖排里 margin-left 就是"列间距" */
}
.line {
  padding: 0.2rem 0.7rem;
  font-size: 0.8rem;
  margin-left: 0.6rem;
}
.stat > span,
.line > span {
  display: inline-block; /* 标签和数值接成同一条竖排文本 */
}
.stat__num {
  font-size: 1.3rem;
}
.stat__key {
  margin-top: 0.4rem;
  font-size: 0.62rem;
  letter-spacing: 0.16em;
}
.line__val {
  margin-top: 0.45rem;
  color: rgb(88 204 2 / 0.95);
}

/* ── 导航栏固定贴在视口最左边，翻页、滚动都不会动 ─────────────── */
.side-nav {
  position: fixed;
  left: 0;
  top: 0;
  bottom: 0;
  width: 11rem;
  z-index: 20;
  overflow-y: auto;
  flex: none; /* fixed 之后 flex-basis 不再起作用 */
  border-top: 0;
  border-left: 0;
  border-bottom: 0;
  /* 左边贴屏幕，所以只切右下角 */
  clip-path: polygon(0 0, 100% 0, 100% calc(100% - 18px), calc(100% - 18px) 100%, 0 100%);
}
/* 内容整体右移，给固定导航让出位置 */
.main-page {
  --nav-gap-x: 11.75rem;
  /* 抵消 <main> 的 px-4 py-6，让框真正铺满导航右侧、直到屏幕边 */
  margin: -1.5rem -1rem;
}
@media (max-width: 860px) {
  .side-nav {
    width: 8.5rem;
  }
  .main-page {
    --nav-gap-x: 9rem;
  }
}

/* ═══════════ 面板正文恢复横排（按反馈：这一整块都要横的）═══════════
   导航、蒙文词条仍旧竖排；面板里的数据格子、记录列表、输入框全部横排。 */
.stats,
.lines {
  writing-mode: horizontal-tb;
}
.stats {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
}
.stat,
.line {
  writing-mode: horizontal-tb;
  display: block;
  inline-size: auto;
  border-right: 0;
  margin-left: 0;
}
.stat {
  min-width: 4.6rem;
  padding: 0.6rem 0.8rem;
}
.stat > span,
.line > span {
  display: block;
}
.stat__key,
.line__val {
  writing-mode: horizontal-tb;
  max-height: none;
  margin-top: 0.25rem;
}
.line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 1rem;
  width: 100%;
  padding: 0.5rem 0.15rem;
  border-bottom: 1px dashed rgb(88 204 2 / 0.18);
}
.line__val {
  flex: none;
}
.panel__note,
.log-field > span {
  writing-mode: horizontal-tb;
  max-height: none;
}
.log-field {
  flex: 1;
  min-width: 7rem;
}
.log-field input,
.row__input,
.search-input {
  writing-mode: horizontal-tb;
  width: 100%;
  height: auto;
  min-height: 0;
  padding: 0.55rem 0.7rem;
  text-align: start;
}
.search-input {
  margin-bottom: 0.75rem;
}
.panel__search-row {
  display: block;
}

/* ── 竖排查词框：竖着浮在面板左侧，结果自动绕到右边 ─────────────── */
.panel__search-row.is-vertical .search-input {
  float: left;
  writing-mode: vertical-lr;
  text-orientation: mixed;
  width: 3rem;
  height: 12rem;
  margin: 0 1rem 0.8rem 0;
  padding: 0.6rem 0.5rem;
  font-size: 1rem;
  line-height: 1.4;
}
/* 内容结束后清掉浮动，避免影响下面的板块 */
.panel__search-row.is-vertical::after {
  content: "";
  display: block;
  clear: both;
}
.search-toggle {
  margin-left: 0.6rem;
  vertical-align: middle;
}

/* ── 查词结果：中文释义/笔记必须横排（之前漏了，跟着蒙文竖了）───────── */
.entry__meaning,
.entry__note {
  writing-mode: horizontal-tb;
  max-height: none;
}

/* ── 笔记混排块（查词结果、背单词卡片共用）─────────────────────
   只有 @mn 段竖排；@ht 和不带标记的一律显式写 horizontal-tb，不靠继承 ——
   否则祖先只要是竖排，横板文字也会跟着竖（这就是之前的 bug）。 */
.note-blocks {
  display: flex;
  align-items: flex-start;
  gap: 0.9rem;
  margin-top: 0.35rem;
  padding-left: 0.6rem;
  border-left: 2px solid rgb(88 204 2 / 0.35);
}
.note-blocks__ht {
  margin: 0;
  writing-mode: horizontal-tb;
  max-height: none;
  font-size: 0.78rem;
  line-height: 1.75;
  color: rgb(190 235 230 / 0.8);
  white-space: pre-wrap;
}
.note-blocks__mn {
  margin: 0;
  writing-mode: vertical-lr;
  text-orientation: mixed;
  max-height: 9rem;
  font-size: 1.05rem;
  line-height: 1.2;
  color: #3c3c3c;
  text-shadow: 0 0 10px rgb(88 204 2 / 0.4);
}

/* ── 词典条目的详细信息 ─────────────────────────────────────── */
.entry__detail {
  margin-top: 0.5rem;
  padding-left: 0.6rem;
  border-left: 2px solid rgb(88 204 2 / 0.3);
}
.entry__line {
  margin: 0 0 0.25rem;
  font-size: 0.78rem;
  color: rgb(200 240 235 / 0.85);
}


/* 收藏行 */
.fav-row {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-wrap: wrap;
  margin-top: 0.5rem;
}
/* 卡片头部的收藏控件：紧凑一点，和"词典/详细信息"并排 */
.fav-select--head {
  max-width: 7rem;
  padding: 0.2rem 0.35rem;
  font-size: 0.72rem;
}
.mini-btn--fav {
  color: #3f8f00 !important;
  border-color: #a5ed6e !important;
}
.mini-btn--fav:hover {
  background: #e5f8d4 !important;
}
.entry__line--fav {
  margin: 0.35rem 0 0;
  color: #3f8f00 !important;
}
.fav-select {
  padding: 0.25rem 0.4rem;
  border: 1px solid rgb(88 204 2 / 0.4);
  background: rgb(3 12 18 / 0.8);
  color: #3c3c3c;
  font-size: 0.75rem;
  outline: none;
}
.entry__line code,
.entry__line b {
  color: #3c3c3c;
}

/* 界面缩放控件 */
.side-nav__scale {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  padding-bottom: 0.5rem;
  margin-bottom: 0.2rem;
  border-bottom: 1px solid rgb(88 204 2 / 0.14);
}
.side-nav__scale-key {
  font-size: 0.66rem;
  letter-spacing: 0.14em;
  color: rgb(158 240 226 / 0.7);
}
.side-nav__scale-val {
  min-width: 2.6rem;
  text-align: center;
  font-family: ui-monospace, "Consolas", monospace !important;
  font-size: 0.7rem;
  color: #3c3c3c;
}

/* 导航底部这些改成横排：当前用户 / 界面缩放 / 返回 / 操作提示。
   它们之前跟着导航一起竖排，但底部是功能性文字，横着更好认。 */
.side-nav__user-key,
.side-nav__user-name,
.side-nav__scale-key,
.side-nav__back,
.side-nav__hint {
  writing-mode: horizontal-tb;
  max-height: none;
}
/* A− / A＋ 按钮别把 ＋ 挤到第二行 */
.side-nav__scale .mini-btn {
  min-width: 2.1rem;
  white-space: nowrap;
}
.side-nav__scale {
  flex-wrap: wrap;
}

/* ── 点蒙文单词弹出的查词卡片 ───────────────────────────────────
   和全站同一套视觉：切角、青光、深色玻璃。窄卡片，贴着点击点浮着。 */
.word-popup {
  position: fixed;
  z-index: 60;
  width: 21rem;
  max-height: 17rem; /* 内容多就在卡片内滚，不撑成一条长面板 */
  overflow-y: auto;
  padding: 0.85rem 0.95rem;
  background: linear-gradient(165deg, rgb(8 32 42 / 0.98) 0%, rgb(4 16 26 / 0.99) 100%);
  border: 1px solid rgb(88 204 2 / 0.5);
  box-shadow:
    0 0 0 1px rgb(88 204 2 / 0.12),
    0 14px 40px rgb(0 0 0 / 0.6),
    0 0 26px rgb(88 204 2 / 0.25);
  clip-path: polygon(14px 0, 100% 0, 100% calc(100% - 14px), calc(100% - 14px) 100%, 0 100%, 0 14px);
  animation: pop-in 0.14s ease-out;
}
@keyframes pop-in {
  from {
    opacity: 0;
    transform: translateY(-4px) scale(0.98);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
.word-popup__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding-bottom: 0.45rem;
  margin-bottom: 0.45rem;
  border-bottom: 1px solid rgb(88 204 2 / 0.2);
}
.word-popup__word {
  writing-mode: vertical-lr;
  text-orientation: mixed;
  max-height: 6rem;
  font-size: 1.15rem;
  color: #3c3c3c;
  text-shadow: 0 0 10px rgb(88 204 2 / 0.5);
}
.word-popup__item + .word-popup__item {
  margin-top: 0.5rem;
  padding-top: 0.5rem;
  border-top: 1px dashed rgb(88 204 2 / 0.16);
}
.word-popup__line {
  margin: 0 0 0.2rem;
  font-size: 0.78rem;
  line-height: 1.6;
  color: rgb(205 240 235 / 0.88);
}
.word-popup__phon {
  color: rgb(158 240 226 / 0.8);
}
.word-popup__tag {
  margin-left: 0.35rem;
  padding: 0.02rem 0.3rem;
  border: 1px solid rgb(88 204 2 / 0.3);
  font-size: 0.62rem;
  color: rgb(88 204 2 / 0.85);
}
.word-popup__ex {
  color: rgb(170 215 210 / 0.7);
  font-size: 0.72rem;
}
/* 收藏按钮挤在词形那一行右侧 */
.word-popup__fav {
  float: right;
}
.word-popup__favmsg {
  margin-top: 0.4rem;
  padding-top: 0.4rem;
  border-top: 1px dashed rgb(88 204 2 / 0.16);
  color: rgb(88 204 2 / 0.9);
}
.word-popup__head .fav-select {
  margin-left: auto;
  max-width: 7rem;
}

/* 查词结果里的蒙文词形：显式竖排（不靠继承，也不依赖上面的竖排名单） */
.entry__text {
  writing-mode: vertical-lr;
  text-orientation: mixed;
  max-height: 7rem;
}

/* 转写是拉丁字母，必须横排 ——
   它跟在竖排的词形后面，被继承成竖排就会旋转 90°，字母全躺下。 */
.entry__phon {
  writing-mode: horizontal-tb !important;
  text-orientation: initial !important;
  max-height: none !important;
  white-space: nowrap;
}

/* 列表里的释义：蒙文竖排、中文横排。
   蒙文段由 MnText 渲染（词边界给 <wbr>，词内不拆），这里只管容器行高。 */
.entry__meaning--runs {
  line-height: 1.9;
}

/* ══════════════════════════════════════════════════════════════
   浅色主题「纸墨风」覆盖层
   纸 #ffffff ・ 卡片 #ffffff ・ 墨 #3c3c3c ・ 次文 #777777 ・ 强调 #58cc02
   去掉暗色主题的发光/半透明青边/切角 —— 那些在浅色底上全是脏边。
   写在 scoped 样式最后，靠"后者胜"覆盖前面的规则。
   ══════════════════════════════════════════════════════════════ */
.main-page,
.panel,
.track {
  background: transparent !important;
}

/* 导航 */
.side-nav {
  background: #fff !important;
  border-right: 1px solid #e5e5e5 !important;
}
.side-nav__item {
  color: #4b4b4b !important;
  border: 1px solid transparent !important;
  border-radius: 8px !important;
}
.side-nav__item:hover {
  background: #f0f0f0 !important;
}
.side-nav__item.is-active {
  background: #e5f8d4 !important;
  border-color: #a5ed6e !important;
  color: #58cc02 !important;
}
.side-nav__no,
.side-nav__en,
.side-nav__hint,
.side-nav__scale-key,
.side-nav__user-key {
  color: #afafaf !important;
}
.side-nav__label,
.side-nav__user-name {
  color: #3c3c3c !important;
}
.side-nav__back,
.side-nav__logout {
  color: #58cc02 !important;
  border-color: #a5ed6e !important;
}

/* 卡片与条目 */
.entry,
.card {
  background: #fff !important;
  border: 1px solid #e5e5e5 !important;
  border-radius: 10px !important;
  box-shadow: 0 1px 2px rgb(38 34 29 / 0.04) !important;
}
.entry__top {
  border-bottom-color: #f0f0f0 !important;
}
.entry__text {
  color: #3c3c3c !important;
  text-shadow: none !important;
}
.entry__phon,
.entry__meaning,
.entry__note,
.entry__from--static {
  color: #777777 !important;
}
.entry__meaning--runs {
  color: #4b4b4b !important;
}

/* 面板标题 */
.panel__title,
.panel__no {
  color: #3c3c3c !important;
}
.panel__title-en,
.panel__hint,
.panel__note,
.panel__count {
  color: #afafaf !important;
}
.panel__lead {
  color: #777777 !important;
}

/* 按钮：扁平 + 强调色描边 */
.mini-btn {
  background: #fff !important;
  color: #58cc02 !important;
  border: 1px solid #a5ed6e !important;
  border-radius: 6px !important;
  box-shadow: none !important;
  text-shadow: none !important;
}
.mini-btn:hover {
  background: #f0fbe5 !important;
}
.mini-btn:disabled {
  color: #cfcfcf !important;
  border-color: #e5e5e5 !important;
}

/* 输入 */
input,
textarea,
select,
.fav-select {
  background: #fff !important;
  color: #3c3c3c !important;
  border: 1px solid #e5e5e5 !important;
  border-radius: 6px !important;
  box-shadow: none !important;
}
input::placeholder,
textarea::placeholder {
  color: #cfcfcf !important;
}

.detail__mn,
.detail__mn--words,
.word-popup__word {
  color: #3c3c3c !important;
  text-shadow: none !important;
}
.detail__label {
  color: #58cc02 !important;
}
.detail__line,
.detail__zh,
.detail__source {
  color: #777777 !important;
}
.detail__tag {
  border-color: #e5e5e5 !important;
  color: #777777 !important;
}
.word-link {
  background: #f7f7f7 !important;
  color: #3c3c3c !important;
  border-color: #e5e5e5 !important;
}

/* 弹窗 */
.word-popup {
  background: #fff !important;
  border: 1px solid #e5e5e5 !important;
  border-radius: 10px !important;
  box-shadow: 0 14px 36px rgb(38 34 29 / 0.16) !important;
  clip-path: none !important;
}
.word-popup__head {
  border-bottom-color: #f0f0f0 !important;
}
.word-popup__line {
  color: #4b4b4b !important;
}
.word-popup__phon {
  color: #58cc02 !important;
}
.word-popup__tag {
  border-color: #a5ed6e !important;
  color: #58cc02 !important;
}
.word-popup__item + .word-popup__item {
  border-top-color: #f0f0f0 !important;
}
.word-popup__favmsg {
  border-top-color: #f0f0f0 !important;
  color: #58cc02 !important;
}

/* 暗色主题遗留的浅色文字（浅青、半透明白）在浅底上几乎看不见 ——
   用属性选择器兜住"名字里带 note / mn / detail 的任意元素"，不必逐个点名。 */
.entry [class*="note"],
.entry [class*="mn"],
.card [class*="note"],
.card [class*="mn"],
.panel__note,
.detail,
.detail * {
  color: #4b4b4b !important;
  text-shadow: none !important;
}
.detail__label {
  color: #58cc02 !important;
}
.detail__mn,
.detail__mn--words,
.entry [class*="mn"] {
  color: #3c3c3c !important;
}

/* ── 学习/词库/设置面板：暗色主题的浅色文字全部压回可读 ──────────
   这些面板的类名是暗色主题时期写的（.stats/.lines/.metric…），
   配上浅底就是"白字白底"。这里成片覆盖，不再逐个点名。 */
.panel,
.panel * {
  text-shadow: none !important;
}
.stats,
.lines,
.stat,
.stat *,
.line,
.line *,
.metric,
.metric *,
.rec,
.rec *,
.book,
.book *,
.setting,
.setting * {
  color: #4b4b4b !important;
}
.stats,
.lines,
.stat,
.line,
.metric,
.rec,
.book,
.setting {
  border-color: #e5e5e5 !important;
  background: transparent !important;
}
.stat b,
.stat strong,
.line b,
.line strong,
.metric b,
.rec b,
.book b,
.setting b {
  color: #3c3c3c !important;
}
.panel__stat-value,
.panel__stat-key,
.panel__stat {
  color: #3c3c3c !important;
  background: #fff !important;
  border-color: #e5e5e5 !important;
}

/* 侧栏：缩放到 150% 时不该被挤出屏幕左边 */
.side-nav {
  left: 0 !important;
  overflow: visible !important;
}

/* 背单词的选项/答案按钮：暗色主题给的是深灰底，在浅底上像贴了四块黑板 ✗ */
.panel [class*="option"],
.panel [class*="choice"],
.panel [class*="answer"],
.panel [class*="mode"],
.panel [class*="tab"] {
  background: #fff !important;
  color: #3c3c3c !important;
  border: 1px solid #e5e5e5 !important;
  border-radius: 8px !important;
  box-shadow: none !important;
}
.panel [class*="option"]:hover,
.panel [class*="choice"]:hover {
  background: #f0fbe5 !important;
  border-color: #a5ed6e !important;
}

/* 面板主操作按钮（开始背诵 / 全屏 / 保存…）：浅色主题给实心强调色。
   之前是暗色主题的淡青描边 + 淡青字，在白底上几乎看不见。 */
.panel__fs {
  background: #58cc02 !important;
  color: #fff !important;
  border: 1px solid #58cc02 !important;
  border-radius: 8px !important;
  box-shadow: none !important;
  padding: 0.42rem 0.95rem !important;
}
.panel__fs:hover {
  background: #46a302 !important;
}
.panel__fs:disabled {
  background: #f0f0f0 !important;
  color: #cfcfcf !important;
  border-color: #e5e5e5 !important;
}

/* ── 设置面板：中文标签必须横排 ──────────────────────────────
   当初做"蒙文竖排"时把 .row__key 一起列进了竖排名单，
   结果中文标签全立起来了 ✗，配上暗色主题的淡青色就等于看不见。 */
.row__key,
.row__val,
.row__hint,
.sync,
.stepper__val {
  writing-mode: horizontal-tb !important;
  max-height: none !important;
}
.row__key {
  color: #3c3c3c !important;
  font-weight: 600;
  /* 标签列原本是按竖排的宽度定的，横排后会一个字一行 —— 撑开并禁止折行 */
  min-width: 4.5rem !important;
  white-space: nowrap !important;
}
.row__val {
  color: #3c3c3c !important;
}
.stepper__val {
  color: #3c3c3c !important;
  font-weight: 600;
}
/* 计划里的选项按钮（出题顺序 / 题型 / 重复背诵）：胶囊式，选中用强调色 */
.plan-modes {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.plan-modes button {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.28rem 0.7rem;
  font-size: 0.78rem;
  color: #6b6355;
  background: #f7f7f7;
  border: 1px solid #e5e5e5;
  border-radius: 999px;
  cursor: pointer;
  writing-mode: horizontal-tb;
}
.plan-modes button:hover {
  background: #f0f0f0;
}
.plan-modes button.is-on {
  color: #58cc02;
  background: #e5f8d4;
  border-color: #a5ed6e;
  font-weight: 600;
}
.row__hint,
.sync {
  color: #afafaf !important;
  background: transparent !important;
  border-color: #e5e5e5 !important;
}
.sync--ok {
  color: #3f8f00 !important;
}
.row {
  border-bottom-color: #f0f0f0 !important;
}
.row__input {
  background: #fff !important;
  color: #3c3c3c !important;
  border: 1px solid #e5e5e5 !important;
  border-radius: 8px !important;
}
.stepper button {
  background: #fff !important;
  color: #58cc02 !important;
  border: 1px solid #e5e5e5 !important;
  border-radius: 8px !important;
}
.stepper button:hover {
  background: #f0fbe5 !important;
}
.stepper__val {
  color: #3c3c3c !important;
  font-weight: 600;
}
.panel__en {
  color: #cfcfcf !important;
}

/* 操作提示浮层：底部居中，3 秒后自动消失 */
.toast {
  position: fixed;
  left: 50%;
  bottom: 2rem;
  z-index: 90;
  transform: translateX(-50%);
  max-width: min(28rem, 90vw);
  padding: 0.6rem 1.1rem;
  font-size: 0.85rem;
  line-height: 1.5;
  border-radius: 10px;
  box-shadow: 0 10px 30px rgb(38 34 29 / 0.22);
  animation: toast-in 0.18s ease-out;
}
@keyframes toast-in {
  from {
    opacity: 0;
    transform: translate(-50%, 6px);
  }
  to {
    opacity: 1;
    transform: translate(-50%, 0);
  }
}
.toast--ok {
  color: #3f8f00;
  background: #e5f8d4;
  border: 1px solid #a5ed6e;
}
.toast--warn {
  color: #cd7900;
  background: #fff5d1;
  border: 1px solid #ffd900;
}
.toast--err {
  color: #ea2b2b;
  background: #ffdfe0;
  border: 1px solid #ffb2b2;
}

/* ── 背单词卡片 ─────────────────────────────────────────────── */
.card {
  padding: 1rem 1.1rem;
  border: 1px solid rgb(88 204 2 / 0.28);
  background: linear-gradient(165deg, rgb(6 26 34 / 0.75), rgb(4 14 22 / 0.8));
}
.card__word {
  /* 蒙文必须竖排才连得上字 */
  writing-mode: vertical-lr;
  max-height: 7rem;
  font-size: 1.8rem;
  color: #3c3c3c;
  text-shadow: 0 0 16px rgb(88 204 2 / 0.6);
}
.card__hint {
  margin: 0.4rem 0 0;
  font-size: 0.72rem;
  color: rgb(170 215 210 / 0.5);
}
.card__answer {
  margin-top: 0.6rem;
  padding-left: 0.6rem;
  border-left: 2px solid rgb(88 204 2 / 0.4);
}
.card__phon {
  margin: 0;
  font-size: 0.78rem;
  color: rgb(158 240 226 / 0.75);
}
.card__meaning {
  margin: 0.2rem 0 0;
  font-size: 1rem;
  color: #3c3c3c;
}
.card__note {
  margin: 0.3rem 0 0;
  font-size: 0.78rem;
  line-height: 1.7;
  color: rgb(190 235 230 / 0.8);
  white-space: pre-wrap;
}
.card__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 0.9rem;
}
.card__again {
  border-color: rgb(255 150 150 / 0.6) !important;
  color: #ffb3b3 !important;
}
.card__easy {
  border-color: rgb(255 217 138 / 0.6) !important;
  color: #ffd98a !important;
}

/* ── 题型系统 ───────────────────────────────────────────────── */
.card__modes {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin-bottom: 0.9rem;
  padding-bottom: 0.7rem;
  border-bottom: 1px solid rgb(88 204 2 / 0.16);
}
.card__modes button {
  padding: 0.25rem 0.6rem;
  border: 1px solid rgb(88 204 2 / 0.3);
  background: transparent;
  color: rgb(190 235 230 / 0.8);
  font-size: 0.7rem;
  letter-spacing: 0.1em;
  cursor: pointer;
}
.card__modes button:hover:not(:disabled) {
  border-color: rgb(88 204 2 / 0.7);
  color: #3c3c3c;
}
.card__modes button.is-on {
  background: rgb(88 204 2 / 0.18);
  border-color: #58cc02;
  color: #3c3c3c;
}
.card__modes button:disabled {
  opacity: 0.35;
  cursor: default;
}
.card__options {
  display: grid;
  gap: 0.45rem;
  margin-top: 0.9rem;
}
.card__option {
  padding: 0.6rem 0.8rem;
  border: 1px solid rgb(88 204 2 / 0.28);
  background: rgb(3 12 18 / 0.6);
  color: #3c3c3c;
  font-size: 0.9rem;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.card__option:hover {
  background: rgb(88 204 2 / 0.12);
  border-color: rgb(88 204 2 / 0.6);
}
.card__option.is-right {
  background: rgb(110 230 170 / 0.22);
  border-color: #6ee6aa;
  color: #d8fff0;
}
.card__option.is-wrong {
  background: rgb(255 120 120 / 0.16);
  border-color: #ff9a9a;
  color: #ffd3d3;
}
.card__meaning-big {
  margin: 0.2rem 0 0.9rem;
  font-size: 1.25rem;
  color: #3c3c3c;
}
.card__cloze {
  margin: 0.2rem 0 0.9rem;
  padding-left: 0.6rem;
  border-left: 2px solid rgb(88 204 2 / 0.4);
  font-size: 0.95rem;
  line-height: 1.9;
  color: rgb(210 245 240 / 0.9);
  white-space: pre-wrap;
}
.card__input-row {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}
.card__input {
  flex: 1;
  min-width: 0;
  padding: 0.6rem 0.75rem;
  border: 1px solid rgb(88 204 2 / 0.3);
  background: rgb(3 12 18 / 0.75);
  color: #3c3c3c;
  font-size: 1rem;
  outline: none;
}
.card__input:focus {
  border-color: #58cc02;
  box-shadow: 0 0 0 1px rgb(88 204 2 / 0.3);
}
.card__fb {
  margin: 0.8rem 0 0;
  font-size: 0.85rem;
  letter-spacing: 0.04em;
}
.card__fb--right {
  color: #6ee6aa;
}
.card__fb--wrong {
  color: #ff9a9a;
}

/* 禁用态必须看得出来 —— 「新建」在名字为空时是 disabled 的，
   原来没写这条，按钮看起来和可点的一模一样，点了没反应像是坏了 */
.panel__fs:disabled,
.mini-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

/* ══ 多邻国式按钮：厚底边 + 按下下沉 ══════════════════════════
   特征是"像一块有厚度的积木"，按下时下压 3px、底边消失 —— 手感的关键。 */
.mini-btn,
.panel__fs {
  border-radius: 12px !important;
  border-width: 2px !important;
  font-weight: 700 !important;
  transition: transform 0.08s ease, box-shadow 0.08s ease, background 0.12s ease !important;
}
.panel__fs { box-shadow: 0 3px 0 #46a302 !important; }
.mini-btn { box-shadow: 0 2px 0 #d7d7d7 !important; }
.mini-btn--fav { box-shadow: 0 2px 0 #a5ed6e !important; }
.panel__fs:active,
.mini-btn:active { transform: translateY(3px) !important; box-shadow: none !important; }
.panel__fs:disabled,
.mini-btn:disabled { box-shadow: none !important; transform: none !important; }

/* ══ 搜索范围胶囊（多邻国风：粗边 + 选中填绿）═════════════════ */
.scope-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin: 0.2rem 0 0.7rem;
}
.scope-row__label {
  font-size: 0.74rem;
  color: #afafaf;
  letter-spacing: 0.1em;
  margin-right: 0.15rem;
}
.scope-pill {
  padding: 0.26rem 0.75rem;
  font-size: 0.79rem;
  font-weight: 700;
  color: #777777;
  background: #ffffff;
  border: 2px solid #e5e5e5;
  border-radius: 999px;
  cursor: pointer;
  writing-mode: horizontal-tb;
  box-shadow: 0 2px 0 #e5e5e5;
  transition: transform 0.08s ease, box-shadow 0.08s ease, background 0.12s ease;
}
.scope-pill:hover {
  background: #f7f7f7;
}
.scope-pill.is-on {
  color: #ffffff;
  background: #58cc02;
  border-color: #58cc02;
  box-shadow: 0 2px 0 #46a302;
}
.scope-pill:active {
  transform: translateY(2px);
  box-shadow: none;
}

/* ══ 头像 ═════════════════════════════════════════════════════ */
.side-nav__user-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.avatar-row {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  flex-wrap: wrap;
}

/* ══ 导航顶部的用户区块 ═══════════════════════════════════════ */
.side-nav__user--top {
  padding: 0 0 0.8rem;
  margin-bottom: 0.9rem;
  border-bottom: 1px solid #e5e5e5;
  gap: 0.5rem;
}

/* 文件选择框本身隐藏，点「上传图片」按钮代它触发 */
.avatar-file {
  display: none;
}

/* ══════════════ Aero 毛玻璃 ══════════════════════════════════
   要点：半透明白 + backdrop-filter 模糊 + 亮边（上沿一道高光）+ 柔和外阴影。
   背景是彩色 mesh，所以玻璃后面有颜色透过来，才有 Aero 的通透感。
   不透明度统一吃 --aero-alpha（设置里可调、随账号云同步）；这里的系数
   保持各层之间的相对层次：面板 < 侧栏 < 卡片 < 数字块。 */
.panel {
  background: rgb(255 255 255 / calc(var(--aero-alpha) * 0.58)) !important;
  -webkit-backdrop-filter: blur(22px) saturate(1.6);
  backdrop-filter: blur(22px) saturate(1.6);
  border: 1px solid rgb(255 255 255 / 0.7) !important;
  border-radius: 22px !important;
  box-shadow:
    0 12px 34px rgb(31 58 95 / 0.12),
    inset 0 1px 0 rgb(255 255 255 / 0.85) !important;
}

/* 侧栏也玻璃化，但薄一点，别抢正文 */
.side-nav {
  background: rgb(255 255 255 / calc(var(--aero-alpha) * 0.47)) !important;
  -webkit-backdrop-filter: blur(20px) saturate(1.5);
  backdrop-filter: blur(20px) saturate(1.5);
  border-right: 1px solid rgb(255 255 255 / 0.6) !important;
}

/* 条目卡片：比面板再透一点，形成层次 */
.entry,
.card {
  background: rgb(255 255 255 / calc(var(--aero-alpha) * 0.64)) !important;
  -webkit-backdrop-filter: blur(14px) saturate(1.4);
  backdrop-filter: blur(14px) saturate(1.4);
  border: 1px solid rgb(255 255 255 / 0.75) !important;
  border-radius: 16px !important;
  box-shadow:
    0 6px 18px rgb(31 58 95 / 0.08),
    inset 0 1px 0 rgb(255 255 255 / 0.9) !important;
}

/* 学习面板的数字块：做出"浮在玻璃上"的层次，数字加大加粗 */
[class*="stat"] {
  background: rgb(255 255 255 / calc(var(--aero-alpha) * 0.69)) !important;
  border: 1px solid rgb(255 255 255 / 0.8) !important;
  border-radius: 18px !important;
  box-shadow: 0 4px 14px rgb(31 58 95 / 0.08), inset 0 1px 0 rgb(255 255 255 / 0.9) !important;
}
[class*="stat"] [class*="num"],
[class*="stat"] strong,
[class*="stat"] b {
  font-size: 1.55rem !important;
  font-weight: 800 !important;
  color: #4aa802 !important;
  letter-spacing: -0.02em;
}

/* 记录行：去掉硬分隔线，改成淡一点的虚线 */
[class*="line"] {
  border-color: rgb(255 255 255 / 0.8) !important;
}

/* 面板标题：细一点的字重 + 轻微字距，配玻璃更清爽 */
.panel__title {
  font-weight: 800 !important;
  letter-spacing: 0.01em;
  color: #2f3b4a !important;
}

/* ══ 个人页：上下 1:6，上半是横幅 ═════════════════════════════ */
.profile-split {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  /* 给 1:6 一个确定的高度参照（否则 flex 比例没意义） */
  min-height: 28rem;
}
.profile-banner {
  position: relative;
  flex: 1;
  min-height: 6rem;
  border-radius: 16px;
  overflow: hidden;
  background: linear-gradient(120deg, rgb(88 204 2 / 0.22), rgb(28 176 246 / 0.26));
  border: 1px solid rgb(255 255 255 / 0.75);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.8);
}
.profile-banner__img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  /* Tailwind preflight 会加 max-width:100% + height:auto，把铺满压掉 */
  max-width: none !important;
  max-height: none !important;
}
.profile-banner__empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.85rem;
  color: #5b6b7a;
}
/* 横幅右侧头像：浮在横幅右侧、竖排居中，白色描边保证在图上清晰可见 */
.profile-banner__avatar {
  position: absolute;
  right: 1.2rem;
  top: 50%;
  transform: translateY(-50%);
  z-index: 3;
  border-radius: 50%;
  outline: 3px solid #fff;
  box-shadow: 0 2px 12px rgb(0 0 0 / 0.4);
}

/* 「设置」里的横幅设置区：预览 + 工具条上下排布，宽度自适应 */
.banner-setting {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  margin-bottom: 1.6rem;
}
.set-card .banner-setting {
  margin-bottom: 0;
}

/* ── 设置里的「页面背景」区 ─────────────────────────────────
   预览框铺当前背景（没有就用默认渐变底），中间压一块真玻璃 ——
   拖不透明度滑杆时能当场看到通透程度变成什么样。 */
.bg-setting {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}
.bg-setting__preview {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 8.5rem;
  overflow: hidden;
  border: 1px solid #e5e5e5;
  border-radius: 14px;
  /* 没自定义背景时这里就是那套淡色渐变底的缩略版 */
  background-color: #f6f9fc;
  background-image:
    radial-gradient(24rem 16rem at 4% -6%, rgb(28 176 246 / 0.1), transparent 62%),
    radial-gradient(22rem 14rem at 98% 4%, rgb(88 204 2 / 0.1), transparent 64%),
    radial-gradient(20rem 12rem at 88% 104%, rgb(206 130 255 / 0.07), transparent 62%);
  background-size: cover;
  background-position: center;
  background-repeat: no-repeat;
}
.bg-setting__empty {
  font-size: 0.78rem;
  color: #6b7a8c;
}
/* 这块玻璃的不透明度由 :style 绑定 settings.glassAlpha，和整站同步 */
.bg-setting__glass {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 9rem;
  height: 3.2rem;
  border: 1px solid rgb(255 255 255 / 0.9);
  border-radius: 12px;
  box-shadow: 0 6px 18px rgb(31 58 95 / 0.12);
  font-size: 0.8rem;
  color: #2b3a4a;
  -webkit-backdrop-filter: blur(14px) saturate(1.5);
  backdrop-filter: blur(14px) saturate(1.5);
}
/* 滑杆行：滑杆自己要有一定宽度，不然看不出是"调多少" */
.row--alpha {
  gap: 0.6rem;
}
.alpha-slider {
  flex: 1 1 9rem;
  min-width: 6rem;
  max-width: 16rem;
  height: 1.1rem;
  margin: 0;
  accent-color: #58cc02;
  cursor: pointer;
}

/* ── 设置里的「界面风格」区 ──────────────────────────────────
   每个按钮里画一个迷你窗口（标题栏 + 两块内容），完全用 CSS，
   五种配色靠 [data-demo] 上的局部变量切换 —— 不额外加载图片。
   选中态用 --read-accent：这样在 Win98/WinXP 下也自动变成深蓝，
   不会出现"满屏灰色里跳一圈多邻国绿"。 */
.skin-setting__now {
  margin-left: 0.4rem;
  padding: 0.05rem 0.4rem;
  border-radius: 4px;
  background: #f1f5f9;
  color: #475569;
  font-size: 0.62rem;
  font-weight: 400;
  letter-spacing: 0.08em;
}
.skin-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(7.2rem, 1fr));
  gap: 0.65rem;
  margin: 0.55rem 0 0.2rem;
}
.skin-card {
  display: flex;
  flex-direction: column;
  gap: 0.28rem;
  padding: 0.5rem;
  text-align: left;
  background: #fff;
  border: 2px solid #e8eef5;
  border-radius: 14px;
  cursor: pointer;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.skin-card:hover {
  border-color: #cbd5e1;
}
.skin-card.is-active {
  border-color: var(--read-accent);
  /* 用 outline 而不是 box-shadow：颜色直接吃 --read-accent，
     在深蓝/Win11 蓝/墨绿几套皮肤下都自动变成一个"当前选中"的环 */
  outline: 2px solid var(--read-accent);
  outline-offset: 1px;
}
.skin-card__demo {
  display: block;
  padding: 0.32rem;
  border-radius: 8px;
  background: var(--d-bg, #eef2f7);
  /* 缩略图里的"窗口"不该有真实阴影，不然会糊成一团 */
  box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.05);
}
.skin-card__bar {
  display: block;
  height: 0.62rem;
  border-radius: var(--d-r, 3px);
  background: var(--d-bar, #cbd5e1);
}
.skin-card__body {
  display: block;
  height: 1rem;
  margin-top: 0.26rem;
  border: var(--d-border, 1px solid #e2e8f0);
  border-radius: var(--d-r, 3px);
  background: var(--d-panel, #fff);
}
.skin-card__body--short {
  width: 62%;
  height: 0.72rem;
}
.skin-card__name {
  font-size: 0.78rem;
  color: var(--read-fg);
}
.skin-card__note {
  font-size: 0.62rem;
  line-height: 1.5;
  color: var(--read-fg-3);
}
/* 当前风格接管了底色时，这两行滑杆/色卡是"存在但不起作用"的，
   压淡 + 禁止点击，比什么都不说要诚实 */
.row.is-inert {
  opacity: 0.42;
}
.row.is-inert .alpha-slider,
.row.is-inert .read-tint {
  cursor: not-allowed;
}

/* 简约：白纸 + 灰线，几乎无装饰 */
.skin-card__demo[data-demo='minimal'] {
  --d-bg: #f4f5f6;
  --d-bar: #dcdee1;
  --d-panel: #ffffff;
  --d-border: 1px solid #e2e4e7;
  --d-r: 3px;
}
/* Aero：彩色 mesh + 半透明白玻璃 + 大圆角 */
.skin-card__demo[data-demo='aero'] {
  --d-bg: linear-gradient(150deg, #e8f2fd 0%, #e6f6e9 55%, #f6ecff 100%);
  --d-bar: linear-gradient(90deg, #58cc02, #2fb1e8);
  --d-panel: rgb(255 255 255 / 0.78);
  --d-border: 1px solid #ffffff;
  --d-r: 5px;
}
/* Win11：柔和 Bloom 光 + 哑光白卡 */
.skin-card__demo[data-demo='win11'] {
  --d-bg: linear-gradient(150deg, #cfe0ff 0%, #e3dbff 52%, #d7f0ff 100%);
  --d-bar: #005fb8;
  --d-panel: rgb(252 252 252 / 0.92);
  --d-border: 1px solid rgb(0 0 0 / 0.07);
  --d-r: 2px;
}
/* Win98：青绿桌面 + 深蓝标题栏 + 银灰 2px 立体边 */
.skin-card__demo[data-demo='win98'] {
  --d-bg: #008080;
  --d-bar: linear-gradient(90deg, #000080, #1084d0);
  --d-panel: #c0c0c0;
  --d-border: 2px solid #808080;
  --d-r: 0;
}
.skin-card__demo[data-demo='win98'] .skin-card__body {
  border-color: #ffffff #808080 #808080 #ffffff;
}
/* WinXP：蓝天绿丘 + 渐变蓝标题栏 + 米色窗口 */
.skin-card__demo[data-demo='winxp'] {
  --d-bg: linear-gradient(180deg, #b6e0ff 0%, #4a9bf0 58%, #4f9c3d 58%, #3d8430 100%);
  --d-bar: linear-gradient(180deg, #0e97ff, #073fb6);
  --d-panel: #ece9d8;
  --d-border: 1px solid #aca899;
  --d-r: 3px;
}

/* ── 设置里的「可读性」区 ────────────────────────────────────
   这一卡的心跳是那块预览：真的用当前背景图 + 当前参数渲染，
   拖滑杆当场就能判断"字还看不看得清"，不用退出去看词条。 */
.read-setting__badge {
  margin-left: 0.4rem;
  padding: 0.05rem 0.4rem;
  border-radius: 999px;
  background: #eef4e8;
  color: #5b7a44;
  font-size: 0.62rem;
  font-weight: 400;
  letter-spacing: 0.08em;
}
/* "内容不透明度" 六个字比默认 5.5rem 宽，单独放宽一点，别让它折行 */
.read-setting .row__key {
  width: 6.5rem;
}
.read-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin: 0.5rem 0 0.8rem;
}
.read-preset {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 8.5rem;
  padding: 0.45rem 0.7rem;
  text-align: left;
  background: #fff;
  border: 1px solid #e5e5e5;
  border-radius: 10px;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.read-preset b {
  font-size: 0.8rem;
  color: #2b3a4a;
}
.read-preset span {
  font-size: 0.66rem;
  color: #7b8a9b;
}
.read-preset:hover {
  border-color: #a9e07a;
}
.read-preset.is-active {
  background: #f2fae9;
  border-color: #7ecb3f;
  box-shadow: inset 0 0 0 1px #7ecb3f;
}

/* 预览：背景层（可虚化）→ 蒙版层 → 内容卡片，和真实页面同构 */
.read-preview {
  position: relative;
  height: 9.5rem;
  margin-bottom: 0.9rem;
  overflow: hidden;
  border: 1px solid #e5e5e5;
  border-radius: 12px;
  /* 没有自定义背景时用默认渐变底兜着 */
  background-color: #eef4fc;
  background-image:
    radial-gradient(20rem 12rem at 8% 0%, rgb(28 176 246 / 0.22), transparent 62%),
    radial-gradient(18rem 12rem at 92% 8%, rgb(88 204 2 / 0.22), transparent 64%),
    radial-gradient(16rem 10rem at 84% 100%, rgb(206 130 255 / 0.2), transparent 62%);
  isolation: isolate;
}
.read-preview__bg,
.read-preview__scrim {
  position: absolute;
  inset: 0;
}
.read-preview__bg {
  background-size: cover;
  background-position: center;
  background-repeat: no-repeat;
}
.read-preview__card {
  position: absolute;
  inset: 1.1rem 1.4rem;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 0.15rem;
  padding: 0.8rem 1rem;
  border: 2px solid var(--read-line);
  border-radius: 10px;
  /* 文字颜色直接吃可读性变量 —— 切"加强"时预览也跟着变深 */
  color: var(--read-fg);
  box-shadow: 0 6px 18px rgb(31 58 95 / 0.1);
}
.read-preview__word {
  /* 字体 / 竖排 / 词距统一由 styles/mongolian.css 接管，这里只留预览尺寸 */
  font-size: 1.05rem;
}
.read-preview__zh {
  font-size: 0.82rem;
  color: var(--read-fg-2);
}
.read-preview__note {
  font-size: 0.7rem;
  color: var(--read-fg-3);
}

/* 底色 / 对比度：小圆点 + 文字的胶囊按钮 */
.read-tints {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.read-tint {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.25rem 0.6rem;
  font-size: 0.74rem;
  color: #4b5b6b;
  background: #fff;
  border: 1px solid #e5e5e5;
  border-radius: 999px;
  cursor: pointer;
}
.read-tint i {
  width: 0.75rem;
  height: 0.75rem;
  border: 1px solid #d5dee8;
  border-radius: 50%;
}
.read-tint.is-active {
  color: #2f7000;
  background: #f2fae9;
  border-color: #7ecb3f;
}

/* ── 设置面板：公开词本审核卡（仅站主可见）────────────────────── */
.review-badge {
  display: inline-block;
  margin-left: 0.4rem;
  padding: 0.05rem 0.4rem;
  border-radius: 999px;
  background: #ff7a45;
  color: #fff;
  font-size: 0.68rem;
  font-style: normal;
  vertical-align: middle;
}
.review-err {
  margin: 0.3rem 0;
  font-size: 0.78rem;
  color: #b3261e;
}
.review-list {
  list-style: none;
  margin: 0.4rem 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  max-height: 46vh;
  overflow-y: auto;
}
.review-item {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  padding: 0.7rem 0.8rem;
  background: #f9fbfd;
  border: 1px solid #eef2f7;
  border-radius: 12px;
}
.review-item__kind {
  flex: none;
  padding: 0.02rem 0.4rem;
  border-radius: 6px;
  background: #eef2f7;
  border: 1px solid #e2e9f0;
  font-size: 0.62rem;
  color: #5b6b7b;
  white-space: nowrap;
}
.review-item__head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.5rem;
}
.review-item__name {
  font-size: 0.92rem;
  color: #24313f;
}
.review-item__meta,
.review-item__desc {
  font-size: 0.74rem;
  color: #6b7a8c;
  margin: 0;
}
.review-item__preview {
  list-style: none;
  margin: 0.1rem 0 0;
  padding: 0 0 0 0.6rem;
  border-left: 2px solid #e8eef5;
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}
.review-item__preview li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.45rem;
  font-size: 0.78rem;
  color: #33465c;
}
.review-item__text {
  font-size: 0.9rem;
}
.review-item__phon {
  color: #58cc02;
}
.review-item__meaning {
  color: #4b5b6b;
}
.review-item__note {
  color: #8a5a00;
  font-size: 0.74rem;
}
.review-item__ops {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  padding-top: 0.3rem;
}

/* ── 设置面板：卡片式重排 ─────────────────────────────────────
   之前用 panel__cols 两栏 + .row 的 space-between，行会被拉满整块
   面板宽度，标签在最左、控件在最右，中间全是空白。改成卡片分组：
   每组一张卡，行内标签定宽、控件紧跟其后，阅读动线从上到下。 */
.settings {
  display: grid;
  /* 按可用宽度自己决定几列：宽屏 3 列、一般 2 列、窄屏 1 列。
     min(100%, 20rem) 是防溢出的写法 —— 容器比 20rem 还窄时列宽跟着缩，
     不像固定 minmax(20rem) 那样把卡片顶出面板。 */
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
  gap: 1.1rem;
  margin-top: 1.25rem;
  /* 铺满可用宽度（面板变宽/导航收起时跟着变宽），但别在超宽屏上拉成一条 */
  max-width: min(100%, 90rem);
}
.set-card {
  min-width: 0;
  /* 同一行的卡片被 grid 拉成等高，用 flex 让说明文字贴底 —— 视觉上整齐 */
  display: flex;
  flex-direction: column;
  padding: 1rem 1.2rem 1.2rem;
  background: rgb(255 255 255 / 0.72);
  border: 1px solid #e5e5e5;
}
.set-card--wide {
  grid-column: 1 / -1;
}
.set-card__title {
  margin: 0 0 0.35rem;
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.18em;
  color: #8a8a8a;
}
/* 「打开后台 →」：审核卡里指向 /admin 的快捷入口，排在标题行最右 */
.set-card__go {
  float: right;
  font-weight: 400;
  letter-spacing: normal;
  color: #58cc02;
  text-decoration: none;
}
.set-card__go:hover {
  text-decoration: underline;
}
.set-card__note {
  margin-top: auto;
  padding-top: 0.8rem;
  font-size: 0.74rem;
  line-height: 1.8;
  color: #9a9a9a;
}
.set-card__note code {
  font-family: ui-monospace, "Consolas", monospace !important;
  color: #58cc02;
}
/* 卡片内的行：标签定宽、控件靠左（覆盖 .row 的 space-between） */
.set-card .row {
  justify-content: flex-start;
  /* 卡片被压窄时控件换到下一行，不挤成一团 */
  flex-wrap: wrap;
  gap: 0.4rem 0.6rem;
  padding: 0.6rem 0;
}
.set-card .row__key {
  flex: none;
  width: 5.5rem;
}
.set-card .row__input {
  flex: 1 1 10rem;
  max-width: 22rem;
}
/* 卡片再窄（单列的小屏）标签就单独占一行，控件整行铺开 */
@media (max-width: 560px) {
  .set-card .row__key {
    width: 100%;
  }
}

/* ── 语法库（内容待填的占位区）──────────────────────────────── */
.placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.6rem;
  min-height: 14rem;
  margin-top: 1.5rem;
  border: 1px dashed #dcdcdc;
  background: rgb(255 255 255 / 0.45);
}
.placeholder__title {
  margin: 0;
  font-size: 1.05rem;
  letter-spacing: 0.24em;
  color: #58cc02;
}
.placeholder__note {
  margin: 0;
  font-size: 0.78rem;
  line-height: 1.8;
  color: #9a9a9a;
}

/* ── 导航栏：收起 / 横竖切换 ─────────────────────────────────────
   两个状态都存在后端的 settings 里（和界面缩放一样随账号云同步）。
   收起 = 只留一条窄栏靠编号认路；横排 = 整条挪到顶部。 */
.side-nav__tools {
  display: flex;
  gap: 0.3rem;
  flex: none;
}
.side-nav__tool {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
  min-width: 1.75rem;
  min-height: 1.75rem;
  padding: 0.3rem;
  border: 1px solid #e5e5e5;
  border-radius: 0.35rem;
  background: #fff;
  color: #6b6355;
  cursor: pointer;
  transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease;
}
.side-nav__tool:hover {
  background: #f0fbe5;
  border-color: #a5ed6e;
  color: #58cc02;
}
.side-nav__tool:focus-visible {
  outline: 2px solid #58cc02;
  outline-offset: 1px;
}
/* 收起后导航只剩 3.5rem，两个按钮横排放不下 —— 改成上下叠 */
.side-nav.is-collapsed .side-nav__tools {
  flex-direction: column;
  width: 100%;
}
.side-nav.is-collapsed .side-nav__tool {
  width: 100%;
  min-width: 0;
}

/* 收起：文字全隐掉，靠编号 + 头像认路 */
.side-nav.is-collapsed {
  width: 3.5rem;
  padding: 1.1rem 0.45rem;
}
.side-nav.is-collapsed .side-nav__label,
.side-nav.is-collapsed .side-nav__en,
.side-nav.is-collapsed .side-nav__user-name,
.side-nav.is-collapsed .side-nav__logout,
.side-nav.is-collapsed .side-nav__back,
.side-nav.is-collapsed .side-nav__hint {
  display: none;
}
.side-nav.is-collapsed .side-nav__user--top {
  align-items: center;
  gap: 0.35rem;
}
.side-nav.is-collapsed .side-nav__item {
  grid-template-columns: 1fr;
  justify-items: center;
  padding: 0.65rem 0;
  text-align: center;
}
.side-nav.is-collapsed .side-nav__no {
  grid-row: auto;
}
.side-nav.is-collapsed .side-nav__foot {
  align-items: center;
}

/* 横排：整条挪到顶部，菜单横向排 */
.side-nav.is-horizontal {
  flex-direction: row;
  align-items: center;
  flex-wrap: nowrap;
  gap: 0.75rem;
  top: 0;
  right: 0;
  bottom: auto;
  width: auto;
  padding: 0.6rem 1rem;
  border-right: 0;
  border-bottom: 1px solid #e5e5e5;
  clip-path: none;
  border-radius: 0;
}
.side-nav.is-horizontal .side-nav__tools {
  flex: none;
  gap: 0.3rem;
}
.side-nav.is-horizontal .side-nav__user--top {
  flex-direction: row;
  align-items: center;
  gap: 0.6rem;
  margin-bottom: 0;
  padding: 0 0.75rem 0 0;
  border-bottom: 0;
  border-right: 1px solid #e5e5e5;
}
.side-nav.is-horizontal .side-nav__list {
  flex-direction: row;
  /* 窄屏时菜单自己横向滚，导航保持一行 —— 否则换行会把正文顶下去 */
  flex-wrap: nowrap;
  overflow-x: auto;
  gap: 0.3rem;
  min-width: 0;
}
.side-nav.is-horizontal .side-nav__item {
  width: auto;
  grid-template-columns: auto auto;
  grid-template-rows: auto;
  gap: 0 0.4rem;
  padding: 0.45rem 0.7rem;
  white-space: nowrap;
}
.side-nav.is-horizontal .side-nav__no {
  grid-row: auto;
}
/* 横排时英文名太占地方，只留中文标签 */
.side-nav.is-horizontal .side-nav__en {
  display: none;
}
.side-nav.is-horizontal .side-nav__foot {
  margin-top: 0;
  margin-left: auto;
  flex-direction: row;
  align-items: center;
  gap: 0.75rem;
}
.side-nav.is-horizontal .side-nav__hint {
  display: none;
}
/* 横排 + 收起：只剩一排编号按钮 */
.side-nav.is-horizontal.is-collapsed {
  width: auto;
  padding: 0.5rem 0.75rem;
}

/* ── 正文跟着导航形态走 ────────────────────────────────────────
   只改两个变量：横向让位 --nav-gap-x、纵向让位 --nav-gap-y。
   正文区（.content / .track / .panel）全是 flex:1 + 100% 宽，
   留白一变它们的宽高就自动重算，面板内的 auto-fit 网格也会重新排。 */
.main-page.is-nav-collapsed {
  --nav-gap-x: 4.25rem;
}
.main-page.is-nav-horizontal {
  --nav-gap-x: 0rem;
  --nav-gap-y: 4rem;
}
.main-page.is-nav-horizontal.is-nav-collapsed {
  --nav-gap-x: 0rem;
  --nav-gap-y: 3rem;
}
/* 横排时导航吃掉了一行高度，正文顶部就不用再留那么多白 */
.main-page.is-nav-horizontal .panel {
  padding-top: 1.25rem;
}
@media (max-width: 860px) {
  .main-page.is-nav-collapsed {
    --nav-gap-x: 4.25rem;
  }
}
.banner-setting__preview {
  width: 100%;
  max-width: 46rem;
}
.profile-banner__btn {
  position: absolute;
  right: 0.7rem;
  bottom: 0.7rem;
  z-index: 2;
}
.profile-main {
  flex: 6;
  min-height: 0;
}

/* 横幅改成固定高度（用户可调），工具条放在横幅外面 —— 收起后也点得到 */
.profile-banner { flex: none !important; transition: height 0.18s ease; }
.profile-banner.is-collapsed { min-height: 0 !important; border-width: 0 !important; }
.banner-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.banner-tools__height {
  font-size: 0.75rem;
  color: #777777;
  min-width: 3rem;
  text-align: center;
}

/* ══ 修复：.track 的横向滚动被后续规则覆盖掉了 ══════════════════
   症状：scrollLeft 永远是 2，连手动 scrollTo 都不动 →
   说明它根本不可滚动（overflow-x 被改成了 visible）。
   深链 ?panel=xxx 失效、以及"截图总停在学习/查词交界"都是这个原因。 */
.track {
  overflow-x: auto !important;
  overflow-y: hidden !important;
  scroll-snap-type: x mandatory;
}

/* 吸附（scroll-snap-type: mandatory）会和程序化滚动打架：
   实测 scrollTo(3944) 之后被拽回 68 —— 深链就永远落不到目标面板。
   分页靠导航/方向键已经够，吸附去掉。 */
.track {
  scroll-snap-type: none !important;
}
.track > * {
  scroll-snap-align: none !important;
}

/* ══════════ 导航栏优化（依据 DOM 实测，不是凭感觉）════════════════
   实测问题：
     · .side-nav__item 高 63px × 8 项 = 715px，窗口才 820px ✗
     · .side-nav__label / __en 都是 writing-mode: vertical-lr ——
       "蒙文竖排"那轮的遗留，中文竖着难读、还把项撑高 ✗
     · .side-nav__list 不可滚动，项目多了直接溢出 ✗
   改法：中英文改横排、项高压到 ~40px、列表可滚、数字+文字一行排布。 */
.side-nav__label,
.side-nav__en {
  writing-mode: horizontal-tb !important;
  white-space: nowrap;
}
.side-nav__item {
  display: flex !important;
  flex-direction: row !important;
  align-items: center;
  gap: 0.55rem;
  padding: 0.45rem 0.7rem !important;
  min-height: 0 !important;
}
.side-nav__no {
  min-width: 1.5rem;
  font-size: 0.7rem !important;
  opacity: 0.55;
}
.side-nav__label {
  font-size: 0.95rem !important;
  line-height: 1.2;
}
.side-nav__en {
  margin-left: auto;
  font-size: 0.58rem !important;
  letter-spacing: 0.1em;
  opacity: 0.45;
}
.side-nav__list {
  overflow-y: auto !important;
  overflow-x: hidden;
  gap: 0.15rem !important;
  min-height: 0;
  /* 13 个面板在 900px 高的窗口里放不完 —— 底部淡出，提示"下面还有"，
     不然第 13 项被切一半，看起来像渲染坏了 */
  mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - 18px), transparent 100%);
  -webkit-mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - 18px), transparent 100%);
}
/* 面板从 11 个长到 13 个，列表一定会滚 —— 滚动条别用默认那条白杠，
   细一点、跟着品牌绿走，塞在导航栏里才不抢眼 */
.side-nav__list::-webkit-scrollbar {
  width: 4px;
}
.side-nav__list::-webkit-scrollbar-track {
  background: transparent;
}
.side-nav__list::-webkit-scrollbar-thumb {
  background: rgb(88 204 2 / 0.35);
  border-radius: 999px;
}
.side-nav__list::-webkit-scrollbar-thumb:hover {
  background: rgb(88 204 2 / 0.6);
}
/* 窄版导航（11rem）里"中文名 + 英文缩写"一行放不下，英文会被切掉半个字母。
   英文只是装饰（面板标题里还有），空间不够就让位。
   用容器查询跟着导航自己的宽度走 —— 导航宽窄是设置项，跟视口断点不是一回事。 */
.side-nav {
  container-type: inline-size;
}
@container (max-width: 12.5rem) {
  .side-nav__en {
    display: none !important;
  }
}
/* 标签要自己吃掉剩下的宽度：默认 flex-basis:auto 时它只按内容宽分配，
   英文面板名（Notebooks / Feedback）会被挤成 "Notebo…" */
.side-nav__label {
  flex: 1 1 auto;
  min-width: 0;
}
/* 英文界面下标签较长，字距收紧、字号降一档，并允许折成两行 ——
   宁可占两行，也别显示 "Textbook…" 这种半截词。
   0.78rem 是按实测定的：根字号是 18px（界面缩放的产物），
   再大一档 "Membership" 就刚好卡在容器宽度上，被拆成 "Membersh / ip"。

   **只管 en**：蒙文界面的导航是"两栏 + 竖排"（见 styles/i18n.css ③），
   字号和折行规则那边已经定好了，这里再压一手会把竖排列挤乱。 */
html[data-locale='en'] .side-nav__label {
  font-size: 0.78rem !important;
  letter-spacing: 0;
  white-space: normal;
  overflow-wrap: break-word;
  text-overflow: clip;
  line-height: 1.25;
}
.side-nav {
  overflow: hidden !important;
}
/* 收起：只留序号 */
.side-nav.is-collapsed .side-nav__label,
.side-nav.is-collapsed .side-nav__en,
.side-nav.is-collapsed .side-nav__user-name,
.side-nav.is-collapsed .side-nav__logout {
  display: none !important;
}
.side-nav.is-collapsed .side-nav__item {
  justify-content: center;
}
/* 横排（贴顶部）：列表横向排 */
.side-nav.is-horizontal .side-nav__list {
  flex-direction: row !important;
  overflow-x: auto !important;
  overflow-y: hidden !important;
}
.side-nav.is-horizontal .side-nav__en {
  margin-left: 0.35rem;
}

/* ══ 今日单词卡搬进"今天的任务"那一列后：列变窄，要能自适应 ══════
   列默认 min-width:auto，子元素撑不动就会溢出 ✗ —— 显式给 0 让它可收缩，
   再让卡片本体与舞台按列宽收缩。 */
.panel__col {
  min-width: 0;
}
.panel__col :deep(.wcard),
.panel__col :deep(.wcard__stage),
.panel__col :deep(.wcard__face) {
  max-width: 100%;
  box-sizing: border-box;
}
/* 第一列放了两块内容（任务卡 + 单词卡），给它多一点宽度 */
.panel__cols > .panel__col:first-child {
  flex: 1.35 1 0;
}

/* 三列等宽会把单词卡挤在 371px 里 —— 第一列（任务卡 + 单词卡）给宽一点。
   实测原来三列都是 371px，而我先写的 flex 规则没生效（说明父级不是 flex 布局），
   所以这里直接用 grid 覆盖（grid 对 flex 子项同样适用）。 */
.panel__cols {
  display: grid !important;
  grid-template-columns: 1.4fr 1fr 1fr;
  align-items: start;
}

/* 蒙古文大小（--mn-scale）的缩放规则统一在 styles/mongolian.css ——
   之前这里也写了一份，和全局那份叠乘成 1.3×1.3，同一块蒙文在
   列表和弹窗里一大一小。 */

/* ══ 设置里的「文字格式」区 ════════════════════════════════════
   分两组（汉字 / 蒙古文），每组：字体胶囊 + 字重 + 字号 + 间距。
   颜色一律用可读性变量，切皮肤 / 切对比度时会自动跟着变。 */
/* 汉字 / 蒙古文 并排：两栏各占一半，窄了就自动叠成一栏（minmax 里的 22rem 是分界） */
.type-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr));
  gap: 0 2.2rem;
}
.type-col {
  min-width: 0;
}

.type-sub {
  margin: 0.9rem 0 0;
  padding-bottom: 0.35rem;
  border-bottom: 1px dashed #e4e4e4;
  font-size: 0.68rem;
  font-weight: 700;
  letter-spacing: 0.18em;
  color: #8f8f8f;
}
.type-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.type-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.3rem 0.62rem;
  border: 1px solid #e2e2e2;
  border-radius: 8px;
  background: #fff;
  color: #5c5c5c;
  font-size: 0.74rem;
  line-height: 1.35;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}
.type-chip:hover:not(:disabled) {
  border-color: #c3d9ae;
}
.type-chip.is-active {
  border-color: var(--read-accent, #58cc02);
  background: rgb(88 204 2 / 0.1);
  color: var(--read-accent, #4c7a20);
  font-weight: 600;
}
.type-chip:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
/* 「未安装」小标：不要把整颗胶囊弄成灰色，不然像坏了 */
.type-chip__off {
  font-style: normal;
  font-size: 0.6rem;
  font-weight: 400;
  color: #a8a8a8;
}

/* 预览块：左边蒙文竖排，右边汉字 —— 和词条卡里的排法一致 */
.type-preview {
  display: flex;
  align-items: flex-start;
  gap: 1rem;
  margin: 0.6rem 0 0.2rem;
  padding: 0.8rem 1rem;
  border: 1px solid #e8e8e8;
  border-radius: 10px;
  background: rgb(255 255 255 / 0.9);
}
.type-preview__mn {
  flex: none;
  min-height: 5rem;
  padding-right: 0.9rem;
  border-right: 1px solid #ededed;
  /* 比正文大一档：样本太小就看不出字体差别，那这个预览就白做了 */
  font-size: 1.25rem;
  color: #2f2f2f;
}
.type-preview__text {
  flex: 1 1 auto;
  /* 限宽是为了让说明文字折成两行 —— 只有一行的话，"行距"滑杆在预览里看不出变化 */
  min-width: 0;
  max-width: 26rem;
  padding-top: 0.2rem;
}
.type-preview__zh {
  margin: 0 0 0.35rem;
  font-size: 1rem;
  color: #2f2f2f;
}
.type-preview__note {
  margin: 0;
  font-size: 0.72rem;
  color: #8f8f8f;
}

/* ═══════════ 手机 / 窄屏（≤760px）═══════════════════════════════
   桌面那套"固定侧栏 + 横向翻页"在手机上只剩 246px 正文，必须换形态：
   侧栏收成抽屉（登录、退出、语言切换全都还在里面），正文占满整屏。 */
.m-bar {
  display: none;
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 50;
  align-items: center;
  gap: 0.55rem;
  height: calc(3.1rem + env(safe-area-inset-top));
  padding: env(safe-area-inset-top) 0.7rem 0;
  background: rgb(var(--read-tint, 255 255 255) / 0.9);
  color: var(--read-fg, #1d2b3a);
  border-bottom: 1px solid var(--read-line, rgb(0 0 0 / 0.1));
  -webkit-backdrop-filter: blur(14px);
  backdrop-filter: blur(14px);
}

.m-bar__btn {
  display: grid;
  place-items: center;
  width: 2.4rem;
  height: 2.4rem;
  padding: 0;
  color: inherit;
  background: transparent;
  border: 0;
  border-radius: 6px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.m-bar__burger {
  position: relative;
  width: 1.15rem;
  height: 2px;
  background: currentColor;
  border-radius: 1px;
}
.m-bar__burger::before,
.m-bar__burger::after {
  content: '';
  position: absolute;
  left: 0;
  width: 1.15rem;
  height: 2px;
  background: currentColor;
  border-radius: 1px;
}
.m-bar__burger::before {
  top: -6px;
}
.m-bar__burger::after {
  top: 6px;
}

.m-bar__title {
  font-size: 0.98rem;
  font-weight: 600;
  letter-spacing: 0.06em;
}

.m-scrim {
  position: fixed;
  inset: 0;
  z-index: 55;
  background: rgb(0 0 0 / 0.45);
  -webkit-backdrop-filter: blur(2px);
  backdrop-filter: blur(2px);
}

@media (max-width: 760px) {
  .m-bar {
    display: flex;
  }

  .main-page,
  .main-page.is-nav-horizontal,
  .main-page.is-nav-collapsed,
  .main-page.is-nav-horizontal.is-nav-collapsed {
    --nav-gap-x: 0 !important;
    --nav-gap-y: calc(3.1rem + env(safe-area-inset-top)) !important;
    padding-left: 0 !important;
  }

  /* 抽屉本体：三种桌面形态（竖排 / 横排 / 收起）统统压回竖排抽屉 */
  .side-nav,
  .side-nav.is-horizontal,
  .side-nav.is-horizontal.is-collapsed,
  .side-nav.is-collapsed {
    position: fixed !important;
    top: 0 !important;
    bottom: 0 !important;
    left: 0 !important;
    right: auto !important;
    width: min(17rem, 84vw) !important;
    height: auto !important;
    display: flex !important;
    flex-direction: column !important;
    flex-wrap: nowrap !important;
    align-items: stretch !important;
    gap: 1rem !important;
    padding: max(1.1rem, env(safe-area-inset-top)) 1rem max(1.1rem, env(safe-area-inset-bottom)) !important;
    overflow-y: auto !important;
    overflow-x: hidden;
    border: 0 !important;
    border-right: 1px solid rgb(88 204 2 / 0.28) !important;
    border-radius: 0 !important;
    clip-path: none !important;
    z-index: 60;
    transform: translateX(-104%);
    transition: transform 0.22s ease;
    -webkit-overflow-scrolling: touch;
  }

  .side-nav.is-mobile-open {
    transform: none;
    box-shadow: 0 0 48px rgb(0 0 0 / 0.45);
  }

  /* 横排模式下被隐藏的英文小字 / 提示，在抽屉里恢复 */
  .side-nav .side-nav__list,
  .side-nav.is-horizontal .side-nav__list {
    display: flex !important;
    flex: 1 1 auto !important;
    flex-direction: column !important;
    flex-wrap: nowrap !important;
    gap: 0.18rem !important;
    min-height: 0;
    /* 抽屉里让列表自己滚，页脚（退出 / 分享码 / 语言）始终可见 */
    overflow-y: auto !important;
    overflow-x: hidden !important;
  }

  .side-nav .side-nav__item,
  .side-nav.is-horizontal .side-nav__item {
    display: grid !important;
    grid-template-columns: 2rem 1fr !important;
    grid-template-rows: auto auto !important;
    gap: 0 0.6rem !important;
    width: 100% !important;
    padding: 0.42rem 0.6rem !important;
    white-space: normal !important;
  }

  .side-nav .side-nav__logout {
    min-width: 4.6rem;
    /* 蒙文是竖排的，字有多长按钮就得有多高，否则会截断 */
    min-height: 3.2rem;
    padding: 0.35rem 0.6rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .side-nav .side-nav__logout {
    min-width: 4.6rem;
    /* 蒙文是竖排的，字有多长按钮就得有多高，否则会截断 */
    min-height: 3.2rem;
    padding: 0.35rem 0.6rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  /* 抽屉顶部收紧一点，11 项才放得下（否则「设置」要滚才能看到） */
  .side-nav .side-nav__user--top {
    padding-bottom: 0.55rem;
    margin-bottom: 0.15rem;
  }

  .side-nav .side-nav__foot,
  .side-nav.is-horizontal .side-nav__foot {
    font-size: 0.82rem;
    margin-top: 0;
    margin-left: 0;
    padding-top: 0.6rem;
    border-top: 1px solid rgb(88 204 2 / 0.18);
    flex-direction: column;
    align-items: flex-start;
    gap: 0.5rem;
  }

  /* 「滚轮 / ←→ 翻页」是桌面提示，手机上只会挤占空间 */
  .side-nav .side-nav__hint,
  .side-nav.is-horizontal .side-nav__hint {
    display: none !important;
  }

  /* 桌面上的收起 / 横竖切换按钮在手机上没意义 */
  .side-nav .side-nav__tools {
    display: none !important;
  }

  /* 正文：满宽、贴边，留出底部安全区 */
  .panel {
    padding: 0.95rem 0.85rem max(2rem, env(safe-area-inset-bottom)) !important;
  }

  /* 学习面板的三列在桌面被 !important 钉成 1.4fr 1fr 1fr，手机必须压回一列 */
  .panel__cols {
    grid-template-columns: 1fr !important;
    gap: 1.1rem !important;
  }

  /* 学习面板的三列在桌面被 !important 钉成 1.4fr 1fr 1fr，手机必须压回一列 */
  .panel__cols {
    grid-template-columns: 1fr !important;
    gap: 1.1rem !important;
  }

  .panel__head {
    flex-wrap: wrap;
    gap: 0.35rem 0.5rem;
  }

  .panel__title {
    font-size: 1.15rem !important;
  }

  .panel__en {
    display: none;
  }

  .panel__fs {
    margin-left: auto;
    padding: 0.25rem 0.55rem;
    font-size: 0.7rem;
  }

  .panel__lead {
    margin-top: 0.4rem;
  }

  /* 表格 / 宽内容自己横向滚，别把整页撑宽 */
  .adm-table-wrap {
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }
}

/* ══ 错词本卡片（P4.18）═══════════════════════════════════════
   放在学习面板第三栏顶部：一个数字 + 两条出口（清单 / 专项背诵）。
   底色用 --read-* 系，避免在深色皮肤下变成一块脏灰。 */
.weak-card {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.85rem 0.95rem;
  background: var(--surface-2, #fff);
  border: 1px solid var(--read-line, #eee);
  border-radius: 12px;
}
.weak-card__num {
  margin: 0;
  font-size: 2rem;
  font-weight: 700;
  line-height: 1.1;
  color: #d96b1a;
  font-variant-numeric: tabular-nums;
}
.weak-card__key {
  margin: 0;
  font-size: 0.78rem;
  color: var(--read-text-2, #6b6b6b);
}
.weak-card__note {
  margin: 0.35rem 0 0.6rem;
  font-size: 0.74rem;
  line-height: 1.7;
  color: var(--read-text-3, #9b9b9b);
}
.weak-card__btns {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.mini-btn.mini-btn--primary {
  color: #fff;
  background: #f08a2e;
  border-color: #f08a2e;
}
.mini-btn.mini-btn--primary:hover {
  background: #d9751f;
  border-color: #d9751f;
}
.mini-btn.mini-btn--primary:disabled {
  opacity: 0.5;
}
/* 时长数字用等宽数字，避免秒数跳动时整行抖 */
.line__val--dur {
  font-variant-numeric: tabular-nums;
}
</style>