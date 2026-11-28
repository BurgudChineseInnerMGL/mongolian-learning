<script setup lang="ts">
import { useRoute } from 'vue-router'
/**
 * 站主后台（/admin）。
 *
 * 和以前"设置面板里那张审核卡"的区别：那张卡只能看待审、宽度被设置面板卡着；
 * 这里是独立的完整后台，四个板块 —— 概览 / 公开词本审核 / 用户管理 / 词本管理。
 *
 * 权限两道：
 *   1. 路由守卫 meta.requiresAdmin（router/index.ts）—— 非站主进不来；
 *   2. 后端每个 handler 里 requireAdmin —— 前端藏入口只是 UX，不是权限。
 *   所以这里即使哪天路由漏了，接口照样 403。
 *
 * 数据一次拉一个板块（切 tab 才拉对应的），避免一进页面就并发打五个接口。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { ApiError } from '@/api/client'
import {
  adminListBooks,
  adminListGrammarBooks,
  adminListUsers,
  adminNotebookDelete,
  adminNotebookDetail,
  adminNotebooks,
  adminNotebookUnpublish,
  adminOverview,
  adminSponsors,
  decideReview,
  listReviews,
  reviewCount,
  type AdminNotebookPageMeta,
  type AdminNotebookRow,
  type AdminNotebookStats,
  type ReviewAction,
  type ReviewFilter,
} from '@/api/admin'
import {
  createVipCodes,
  disableVipCode,
  grantVip,
  grantVipTo,
  listVipCodes,
  listVipUsers,
  revokeVip,
  type VipCodeRow,
  type VipRosterStats,
  type VipUserRow,
} from '@/api/vip'
import { adminFeedback, replyFeedback, setFeedbackStatus } from '@/api/feedback'
import { adminLiveReports, decideLiveReport, type LiveReport } from '@/api/live'
import { addThanks, deleteThanks, fetchSupport, updateSupport, updateThanks } from '@/api/support'
import AutoAvatar from '@/components/AutoAvatar.vue'
import { useUserStore } from '@/stores/user'
import { useFeaturesStore } from '@/stores/features'
import type {
  AdminBook,
  AdminGrammarBook,
  BookVisibility,
  AdminOverview,
  AdminUser,
  FeedbackItem,
  FeedbackKind,
  FeedbackStatus,
  ReviewItem,
  ReviewStatus,
  Sponsor,
  SupportInfo,
  Wordbook,
} from '@/types'
import T from '@/components/T.vue'
import LangSwitch from '@/components/LangSwitch.vue'
import AdminI18n from '@/components/AdminI18n.vue'
import AdminAudit from '@/components/AdminAudit.vue'
import AdminCopy from '@/components/AdminCopy.vue'
import AdminCourse from '@/components/AdminCourse.vue'
import { reviewKindLabel, reviewSizeText, reviewTitle } from '@/utils/review'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

type SectionKey =
  | 'overview'
  | 'reviews'
  | 'feedback'
  | 'live'
  | 'support'
  | 'users'
  | 'vip'
  | 'books'
  | 'notebooks'
  | 'grammar'
  | 'courses'
  | 'i18n'
  | 'copy'
  | 'audit'

const SECTIONS: { key: SectionKey; label: string; en: string }[] = [
  { key: 'overview', label: '概览', en: 'OVERVIEW' },
  { key: 'reviews', label: '内容审核', en: 'REVIEWS' },
  { key: 'feedback', label: '问题反馈', en: 'FEEDBACK' },
  { key: 'live', label: '直播举报', en: 'LIVE REPORTS' },
  { key: 'support', label: '支持', en: 'SUPPORT' },
  { key: 'users', label: '用户管理', en: 'USERS' },
  { key: 'vip', label: '会员管理', en: 'VIP' },
  { key: 'books', label: '词本管理', en: 'BOOKS' },
  { key: 'notebooks', label: '笔记本管理', en: 'NOTEBOOKS' },
  { key: 'grammar', label: '语法册', en: 'GRAMMAR' },
  { key: 'courses', label: '课程', en: 'COURSES' },
  { key: 'i18n', label: '界面文案', en: 'I18N' },
  { key: 'copy', label: '文案投稿', en: 'COPY' },
  { key: 'audit', label: '日志与存档', en: 'AUDIT' },
]

const user = useUserStore()
/** 深链：/admin?tab=live 这类入口来自全站演示页，站主点卡片直接落对应板块 */
const route = useRoute()
const wantedTab = String(route.query.tab ?? '') as SectionKey
const tab = ref<SectionKey>(SECTIONS.some((s) => s.key === wantedTab) ? wantedTab : 'overview')

/* ── 操作提示浮层（和 MainView 同款：点一下就完事的动作必须有反馈）── */
const toast = ref<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null)
let toastTimer: ReturnType<typeof setTimeout> | undefined
function showToast(kind: 'ok' | 'warn' | 'err', text: string) {
  toast.value = { kind, text }
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toast.value = null), 3200)
}
function fail(err: unknown, fallback: string) {
  showToast('err', err instanceof ApiError ? err.message : fallback)
}

/* ── 统一的日期显示 ────────────────────────────────────────────── */
function fmtDate(iso: string | null) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function fmtDateTime(iso: string | null) {
  if (!iso) return '—'
  const day = fmtDate(iso)
  if (day === '—') return '—'
  const d = new Date(iso)
  return `${day} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
/** "3 天前" 这种相对说法 —— 比绝对时间更容易判断活跃度 */
function fmtAgo(iso: string | null) {
  if (!iso) return '从未登录'
  const ms = Date.now() - new Date(iso).getTime()
  if (!Number.isFinite(ms) || ms < 0) return '刚刚'
  const min = Math.floor(ms / 60_000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr} 小时前`
  const day = Math.floor(hr / 24)
  if (day < 30) return `${day} 天前`
  return fmtDate(iso)
}

/* ══════════════ 板块一：概览 ═══════════════════════════════════ */
const overview = ref<AdminOverview | null>(null)
const overviewLoading = ref(false)

async function loadOverview() {
  overviewLoading.value = true
  try {
    const data = await adminOverview()
    overview.value = data
    fbOpenCount.value = data.feedback.open
  } catch (err) {
    fail(err, '拉取概览数据失败')
  } finally {
    overviewLoading.value = false
  }
}

/** 概览顶部那排大数字（一次性的静态清单，跟着 overview 走） */
const statCards = computed(() => {
  const o = overview.value
  if (!o) return []
  return [
    { label: '注册用户', value: o.users.total, hint: `站主 ${o.users.admins} 人 · 近 7 天新增 ${o.users.newWeek}`, tone: 'blue' },
    { label: '单词本', value: o.books.total, hint: `公开中 ${o.books.public} · 私有 ${o.books.private}`, tone: 'purple' },
    { label: '词条总数', value: o.entries, hint: `人均 ${o.users.total ? Math.round(o.entries / o.users.total) : 0} 条`, tone: 'green' },
    { label: '待审核', value: o.books.pending + o.grammar.pending, hint: `词本 ${o.books.pending} · 语法册 ${o.grammar.pending}`, tone: o.books.pending + o.grammar.pending > 0 ? 'warn' : 'gray' },
    { label: '待处理反馈', value: o.feedback.open, hint: `共 ${o.feedback.total} 条 · 已答复 ${o.feedback.replied}`, tone: o.feedback.open > 0 ? 'warn' : 'gray' },
    { label: '今日学习人数', value: o.studyToday.learners, hint: `新学 ${o.studyToday.newCount} · 复习 ${o.studyToday.reviewCount}`, tone: 'cyan' },
    { label: '会员', value: o.vip.active, hint: `7 天内到期 ${o.vip.expiring} · 可用码 ${o.vip.codes} 张`, tone: o.vip.expiring > 0 ? 'warn' : 'purple' },
    { label: '笔记本', value: o.notebooks.total, hint: `${o.notebooks.pages} 页 · 加密 ${o.notebooks.locked} · 已分享 ${o.notebooks.shared}`, tone: 'cyan' },
    { label: '收藏总数', value: o.favorites, hint: '别人把公共词本存成自己的次数', tone: 'gray' },
  ] as { label: string; value: number; hint: string; tone: string }[]
})

/**
 * 最近 7 天的柱子。后端只返回"有学习记录"的那几天，
 * 所以这里补齐成连续 7 天，缺的填 0 —— 否则柱子数量会飘，看着像数据丢了。
 */
const trendRows = computed(() => {
  const map = new Map((overview.value?.trend ?? []).map((t) => [t.day, t]))
  const rows: { day: string; label: string; learners: number; total: number }[] = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date()
    d.setDate(d.getDate() - i)
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const hit = map.get(day)
    const learners = hit?.learners ?? 0
    rows.push({
      day,
      label: `${d.getMonth() + 1}/${d.getDate()}`,
      learners,
      total: (hit?.newCount ?? 0) + (hit?.reviewCount ?? 0),
    })
  }
  return rows
})
const trendMax = computed(() => Math.max(1, ...trendRows.value.map((r) => r.total)))

/* ══════════════ 板块二：公开词本审核 ═══════════════════════════ */
const REVIEW_TABS: { key: ReviewFilter; label: string }[] = [
  { key: 'pending', label: '待审核' },
  { key: 'approved', label: '已通过' },
  { key: 'rejected', label: '已拒绝' },
  { key: 'all', label: '全部非私有' },
]
const reviewTab = ref<ReviewFilter>('pending')
const reviewItems = ref<ReviewItem[]>([])
const reviewPendingCount = ref(0)
const reviewLoading = ref(false)

async function loadReviews(silent = false) {
  if (!silent) reviewLoading.value = true
  try {
    const [{ items }, count] = await Promise.all([listReviews(reviewTab.value), reviewCount()])
    reviewItems.value = items
    reviewPendingCount.value = count.pending
  } catch (err) {
    fail(err, '拉取审核列表失败')
  } finally {
    reviewLoading.value = false
  }
}

/** 拒绝 / 下架要填原因（作者看得到），所以先弹个小窗，不像"通过"那样一键生效 */
const noteDialog = ref<{ item: ReviewItem; action: ReviewAction } | null>(null)
const noteText = ref('')

function openNote(item: ReviewItem, action: ReviewAction) {
  noteDialog.value = { item, action }
  noteText.value = ''
}
function closeNote() {
  noteDialog.value = null
  noteText.value = ''
}
const noteDialogTitle = computed(() => (noteDialog.value?.action === 'reject' ? '拒绝公开申请' : '强制下架'))
/** 下架的原因最好写清楚（作者要据此改），拒绝则允许留空（会退回到默认提示） */
const noteRequired = computed(() => noteDialog.value?.action === 'hide')

async function submitNote() {
  const target = noteDialog.value
  if (!target) return
  const text = noteText.value.trim()
  if (noteRequired.value && !text) {
    showToast('warn', '强制下架需要写明原因，作者要据此修改')
    return
  }
  try {
    await decideReview(target.item.book.id, target.action, text || undefined, target.item.kind)
    closeNote()
    await loadReviews(true)
    await refreshPending()
    showToast('ok', target.action === 'reject' ? '已拒绝，作者能看到原因' : '已强制下架')
  } catch (err) {
    fail(err, '操作失败')
  }
}

/** 「通过」是直接生效的，但要给一次确认 —— 错了就得再走一遍下架 */
async function approve(item: ReviewItem) {
  try {
    await decideReview(item.book.id, 'approve', undefined, item.kind)
    await loadReviews(true)
    await refreshPending()
    showToast('ok', `已通过：${reviewTitle(item)}`)
  } catch (err) {
    fail(err, '通过失败')
  }
}
async function refreshPending() {
  try {
    reviewPendingCount.value = (await reviewCount()).pending
  } catch {
    // 红点数量失败不影响列表本身，静默即可
  }
}
/* ══════════════ 板块三：用户管理 ═══════════════════════════════ */
const users = ref<AdminUser[]>([])
const usersLoading = ref(false)
const userQuery = ref('')
const userRoleFilter = ref<'' | 'user' | 'admin'>('')
/** 唯一站长的用户名 —— 后端和角色一起返回，界面据此标"站长（唯一）" */
const ownerName = ref('')

/** 老后端不带 owner 字段时退回看 role，别把站长显示成普通用户 */
const isOwnerRow = (u: AdminUser) => (ownerName.value ? u.username === ownerName.value : u.role === 'admin')

async function loadUsers() {
  usersLoading.value = true
  try {
    const res = await adminListUsers({ q: userQuery.value.trim(), role: userRoleFilter.value, limit: 200 })
    users.value = res.items
    ownerName.value = res.owner ?? ''
  } catch (err) {
    fail(err, '拉取用户列表失败')
  } finally {
    usersLoading.value = false
  }
}

/* ══════════════ 板块三·五：会员管理（P4.26）════════════════════
   名册（谁、到哪天、从哪来）+ 发码 + 赠送 + 收回，都在这一页。
   以前这些只在前台的「会员」面板里露出半截，站长要发码还得切到前台。 */
/* 会员功能总闸：关着的时候前台连「支持」入口都不出现（会员/支持只在后台管）。
   开关存服务端（/api/features），改完所有客户端立刻一致。 */
const features = useFeaturesStore()
const featureBusy = ref(false)

async function toggleVipFeature(e: Event) {
  const on = (e.target as HTMLInputElement).checked
  featureBusy.value = true
  try {
    const next = await features.setVip(on)
    showToast('ok', next ? '会员功能已开启 —— 前台出现「支持」入口' : '会员功能已关闭 —— 前台不再显示「支持」')
  } catch (err) {
    fail(err, '改开关失败')
    // 失败时把复选框拨回去（它已经被用户点过，状态得跟真实值一致）
    ;(e.target as HTMLInputElement).checked = features.vip
  } finally {
    featureBusy.value = false
  }
}

const vipLoading = ref(false)
const vipQuery = ref('')
const vipState = ref<'' | 'active' | 'expired' | 'free'>('')
const vipRows = ref<VipUserRow[]>([])
const vipStats = ref<VipRosterStats | null>(null)
const vipCodes = ref<VipCodeRow[]>([])
const vipBusyId = ref<number | null>(null)

/** 直接加会员：用户名 + 天数（走 grant，和"发码让人自己兑"是两条路） */
const grantName = ref('')
const grantDays = ref(30)

/** 生成兑换码 */
const codeDays = ref(30)
const codeCount = ref(1)
const codeMaxUses = ref(1)
const codeNote = ref('')
const codeBusy = ref(false)
const newCodes = ref<string[]>([])

async function loadVipRoster() {
  vipLoading.value = true
  try {
    const [roster, codes] = await Promise.all([
      listVipUsers({ q: vipQuery.value.trim(), state: vipState.value, limit: 200 }),
      listVipCodes(),
    ])
    vipRows.value = roster.items
    vipStats.value = roster.stats
    vipCodes.value = codes.codes
  } catch (err) {
    fail(err, '拉取会员数据失败')
  } finally {
    vipLoading.value = false
  }
}

const vipCards = computed(() => {
  const s = vipStats.value
  return [
    { label: '有效会员', value: s?.active ?? 0, hint: `7 天内到期 ${s?.expiring ?? 0} 人`, tone: 'green' },
    { label: '已过期', value: s?.expired ?? 0, hint: '到期没续，可以发码召回', tone: 'warn' },
    { label: '可用兑换码', value: s?.activeCodes ?? 0, hint: `还能开 ${s?.unusedCodeUses ?? 0} 次`, tone: 'blue' },
    { label: '从未开通', value: s?.free ?? 0, hint: '注册了但没开过会员', tone: 'gray' },
  ] as { label: string; value: number; hint: string; tone: string }[]
})

async function submitGrant() {
  const name = grantName.value.trim()
  if (!name) {
    showToast('warn', '要写用户名（不是昵称）')
    return
  }
  if (!window.confirm(`给「${name}」直接加 ${grantDays.value} 天会员？`)) return
  try {
    await grantVip(name, grantDays.value)
    grantName.value = ''
    await loadVipRoster()
    showToast('ok', `已给 ${name} 加 ${grantDays.value} 天`)
  } catch (err) {
    fail(err, '赠送失败')
  }
}

/** 名册里的一键授权：不用输用户名，直接用这一行的人；天数取上面的下拉（默认 30） */
async function doGrant(row: VipUserRow) {
  const days = grantDays.value
  const verb = row.active ? '续' : '开通'
  if (!window.confirm(`给「${row.displayName}」${verb} ${days} 天会员？`)) return
  vipBusyId.value = row.id
  try {
    await grantVipTo(row.id, days)
    await loadVipRoster()
    showToast('ok', `已给 ${row.displayName} ${verb} ${days} 天`)
  } catch (err) {
    fail(err, '授权失败')
  } finally {
    vipBusyId.value = null
  }
}

async function doRevoke(row: VipUserRow) {
  if (!window.confirm(`收回「${row.displayName}」的会员？到期时间会被清空（还剩 ${row.daysLeft} 天）。`)) return
  vipBusyId.value = row.id
  try {
    const res = await revokeVip(row.id)
    await loadVipRoster()
    showToast('ok', res.removedDays > 0 ? `已收回 ${res.removedDays} 天` : '已收回（本来就已过期）')
  } catch (err) {
    fail(err, '收回失败')
  } finally {
    vipBusyId.value = null
  }
}

async function submitCodes() {
  codeBusy.value = true
  try {
    const res = await createVipCodes({
      days: codeDays.value,
      count: codeCount.value,
      maxUses: codeMaxUses.value,
      note: codeNote.value.trim() || undefined,
    })
    newCodes.value = res.codes
    codeNote.value = ''
    await loadVipRoster()
    showToast('ok', `生成了 ${res.codes.length} 个兑换码`)
  } catch (err) {
    fail(err, '生成兑换码失败')
  } finally {
    codeBusy.value = false
  }
}

async function doDisableCode(code: string) {
  if (!window.confirm(`作废 ${code}？已经兑换出去的天数不受影响，只是这个码不能再用了。`)) return
  try {
    await disableVipCode(code)
    await loadVipRoster()
    showToast('ok', '已作废')
  } catch (err) {
    fail(err, '作废失败')
  }
}

function vipStateLabel(r: VipUserRow) {
  if (!r.active) return r.vipUntil ? '已过期' : '非会员'
  return r.daysLeft <= 7 ? '快到期' : '会员'
}
function vipStateTone(r: VipUserRow) {
  if (!r.active) return r.vipUntil ? 'bad' : 'muted'
  return r.daysLeft <= 7 ? 'warn' : 'good'
}

/* ══════════════ 板块三·六：笔记本管理（P4.26）═══════════════════
   只做三件事：看（名册 + 元信息）、撤下公开、删。
   加密本的正文站长也读不到 —— 服务端没有密码/密钥，详情里只有页数与附件。 */
const nbLoading = ref(false)
const nbQuery = ref('')
const nbKind = ref<'' | 'note' | 'audio'>('')
const nbLocked = ref<'' | '1' | '0'>('')
const nbVis = ref<'' | 'private' | 'unlisted' | 'public'>('')
const nbRows = ref<AdminNotebookRow[]>([])
const nbStats = ref<AdminNotebookStats | null>(null)
const nbBusyId = ref<number | null>(null)
const nbDetailLoading = ref(false)
const nbDetail = ref<{
  notebook: AdminNotebookRow['notebook']
  author: AdminNotebookRow['author']
  pages: AdminNotebookPageMeta[]
  assets: { id: number; kind: string; name: string; mime: string; size: number; duration: number | null }[]
} | null>(null)

async function loadNotebooks() {
  nbLoading.value = true
  try {
    const res = await adminNotebooks({
      q: nbQuery.value.trim(),
      kind: nbKind.value,
      locked: nbLocked.value,
      visibility: nbVis.value,
      limit: 200,
    })
    nbRows.value = res.items
    nbStats.value = res.stats
  } catch (err) {
    fail(err, '拉取笔记本失败')
  } finally {
    nbLoading.value = false
  }
}

async function openNotebook(row: AdminNotebookRow) {
  nbDetailLoading.value = true
  nbDetail.value = {
    notebook: row.notebook,
    author: row.author,
    pages: [],
    assets: [],
  }
  try {
    nbDetail.value = await adminNotebookDetail(row.notebook.id)
  } catch (err) {
    fail(err, '读详情失败')
    nbDetail.value = null
  } finally {
    nbDetailLoading.value = false
  }
}
function closeNotebook() {
  nbDetail.value = null
}

async function doUnpublish(row: AdminNotebookRow) {
  const title = row.notebook.publicTitle || row.notebook.title
  if (!window.confirm(`把「${title}」改回私有？分享链接会立刻失效。`)) return
  nbBusyId.value = row.notebook.id
  try {
    await adminNotebookUnpublish(row.notebook.id)
    await loadNotebooks()
    showToast('ok', '已撤下公开')
  } catch (err) {
    fail(err, '撤下失败')
  } finally {
    nbBusyId.value = null
  }
}

async function doDeleteNotebook(row: AdminNotebookRow) {
  const title = row.notebook.title
  if (
    !window.confirm(
      `强制删除「${title}」？\n\n这会连同 ${row.notebook.pageCount} 页正文和 ${row.notebook.assetCount} 个附件一起物理删除，没有回收站。`
    )
  ) {
    return
  }
  nbBusyId.value = row.notebook.id
  try {
    await adminNotebookDelete(row.notebook.id)
    if (nbDetail.value?.notebook.id === row.notebook.id) nbDetail.value = null
    await loadNotebooks()
    showToast('ok', '已删除')
  } catch (err) {
    fail(err, '删除失败')
  } finally {
    nbBusyId.value = null
  }
}

function nbVisLabel(nb: AdminNotebookRow['notebook']) {
  if (nb.visibility === 'public') return '公开'
  if (nb.visibility === 'unlisted') return '链接可见'
  return '私有'
}
function nbVisTone(nb: AdminNotebookRow['notebook']) {
  if (nb.visibility === 'public') return 'good'
  if (nb.visibility === 'unlisted') return 'info'
  return 'muted'
}
/** 字节数转人话：后台表格里 12345678 这种数字没人愿意数位数 */
function fmtBytes(n: number) {
  if (!n) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/* ══════════════ 板块四：词本管理 ═══════════════════════════════ */
const books = ref<AdminBook[]>([])
const booksLoading = ref(false)
const bookQuery = ref('')
const bookVisibility = ref<'' | 'private' | 'unlisted' | 'public' | 'hidden'>('')
const bookReview = ref<'' | 'none' | 'pending' | 'approved' | 'rejected'>('')

async function loadBooks() {
  booksLoading.value = true
  try {
    const res = await adminListBooks({
      q: bookQuery.value.trim(),
      visibility: bookVisibility.value,
      review: bookReview.value,
      limit: 200,
    })
    books.value = res.items
  } catch (err) {
    fail(err, '拉取词本列表失败')
  } finally {
    booksLoading.value = false
  }
}

/* ══════════════ 板块五：问题反馈（P4.12 搬到后台）══════════════ */
const FB_KIND_LABEL: Record<FeedbackKind, string> = {
  bug: '故障',
  feature: '功能建议',
  content: '内容问题',
  other: '其他',
}
const FB_TABS: { key: FeedbackStatus | ''; label: string }[] = [
  { key: 'open', label: '待处理' },
  { key: 'replied', label: '已答复' },
  { key: 'closed', label: '已关闭' },
  { key: '', label: '全部' },
]
const fbTab = ref<FeedbackStatus | ''>('open')
const fbKind = ref<'' | FeedbackKind>('')
const fbItems = ref<FeedbackItem[]>([])
const fbCounts = ref<{ open: number; replied: number; closed: number }>({ open: 0, replied: 0, closed: 0 })
const fbLoading = ref(false)
const fbBusyId = ref<number | null>(null)
/** 导航红点：和待审数量分开算，两者互不影响 */
const fbOpenCount = ref(0)
const fbQuery = ref('')

async function loadFeedback() {
  fbLoading.value = true
  try {
    const res = await adminFeedback({
      status: fbTab.value || undefined,
      kind: fbKind.value || undefined,
      q: fbQuery.value.trim() || undefined,
    })
    fbItems.value = res.items
    fbCounts.value = res.counts
    fbOpenCount.value = res.counts.open
  } catch (err) {
    fail(err, '拉取反馈列表失败')
  } finally {
    fbLoading.value = false
  }
}

/** 答复弹窗：一条反馈只有一段答复，所以按"改写"处理，预填已有内容 */
const replyDialog = ref<FeedbackItem | null>(null)
const replyText = ref('')

function openReply(item: FeedbackItem) {
  replyDialog.value = item
  replyText.value = item.reply
}
function closeReply() {
  replyDialog.value = null
  replyText.value = ''
}

async function submitReply() {
  const target = replyDialog.value
  if (!target) return
  const text = replyText.value.trim()
  if (!text) {
    showToast('warn', '答复不能为空')
    return
  }
  try {
    await replyFeedback(target.id, text)
    closeReply()
    await loadFeedback()
    showToast('ok', '已答复，用户在「我提过的」里能看到')
  } catch (err) {
    fail(err, '答复失败')
  }
}

/** 关闭 / 重新打开。关错了可以再打开，所以不用二次确认 */
async function toggleFeedbackStatus(item: FeedbackItem) {
  const next: FeedbackStatus = item.status === 'closed' ? 'open' : 'closed'
  fbBusyId.value = item.id
  try {
    await setFeedbackStatus(item.id, next)
    await loadFeedback()
    showToast('ok', next === 'closed' ? '已关闭这条反馈' : '已重新打开')
  } catch (err) {
    fail(err, '修改状态失败')
  } finally {
    fbBusyId.value = null
  }
}

/* ══════════════ 直播举报：低俗 / 诈骗 / 引战 ══════════════ */
const LIVE_REASON: Record<LiveReport['reason'], string> = {
  vulgar: '低俗',
  fraud: '诈骗',
  flame: '引战',
}
const liveReportTabs = ['open', 'handled', 'dismissed'] as const
const liveReportTab = ref<'open' | 'handled' | 'dismissed'>('open')
const liveReports = ref<LiveReport[]>([])
const liveReportLoading = ref(false)

async function loadLiveReports() {
  liveReportLoading.value = true
  try {
    liveReports.value = (await adminLiveReports(liveReportTab.value)).reports
  } catch (err) {
    fail(err, '拉取直播举报失败')
  } finally {
    liveReportLoading.value = false
  }
}

async function decideReport(item: LiveReport, status: 'handled' | 'dismissed') {
  try {
    await decideLiveReport(item.id, status)
    await loadLiveReports()
    showToast('ok', status === 'handled' ? '已标为处理' : '已忽略这条举报')
  } catch (err) {
    fail(err, '处理失败')
  }
}

watch(liveReportTab, () => void loadLiveReports())

/* ══════════════ 板块六：支持页（文案 / 收款码 / 鸣谢）══════════ */
const MAX_QR_BYTES = 400 * 1024
const QR_FIELDS: { key: 'wechatQr' | 'alipayQr'; label: string }[] = [
  { key: 'wechatQr', label: '微信收款码' },
  { key: 'alipayQr', label: '支付宝收款码' },
]
const supportForm = ref<SupportInfo | null>(null)
const supportLoading = ref(false)
const supportSaving = ref(false)
const thanks = ref<Sponsor[]>([])
const thanksHidden = ref(0)
const newThanks = ref({ name: '', amount: '', note: '' })
const thanksBusyId = ref<number | null>(null)

async function loadSupport() {
  supportLoading.value = true
  try {
    /* 文案走公开接口（它本来就会返回完整 info），鸣谢走后台接口 ——
       公开那个只给 visible = 1，藏起来的那几条在这里看不到 */
    const [pub, all] = await Promise.all([fetchSupport(), adminSponsors()])
    supportForm.value = { ...pub.info }
    thanks.value = all.items
    thanksHidden.value = all.hiddenCount
  } catch (err) {
    fail(err, '拉取支持页配置失败')
  } finally {
    supportLoading.value = false
  }
}

async function saveSupport() {
  const form = supportForm.value
  if (!form) return
  supportSaving.value = true
  try {
    const res = await updateSupport(form)
    supportForm.value = { ...res.info }
    showToast('ok', '已保存，前台「支持」页立刻生效')
  } catch (err) {
    fail(err, '保存失败')
  } finally {
    supportSaving.value = false
  }
}

/** 收款码在本地上传后转 data URL 随 PATCH 一起送，不走单独的上传接口 */
function pickQr(key: 'wechatQr' | 'alipayQr', input: HTMLInputElement) {
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (file.size > MAX_QR_BYTES) {
    showToast('warn', '图片超过 400KB，请先压缩再传')
    return
  }
  const reader = new FileReader()
  reader.onload = () => {
    if (supportForm.value) supportForm.value[key] = String(reader.result ?? '')
  }
  reader.onerror = () => showToast('err', '读取图片失败，换一张试试')
  reader.readAsDataURL(file)
}

function clearQr(key: 'wechatQr' | 'alipayQr') {
  if (supportForm.value) supportForm.value[key] = ''
}

async function addOneThanks() {
  const name = newThanks.value.name.trim()
  if (!name) {
    showToast('warn', '至少填个名字')
    return
  }
  try {
    await addThanks({
      name,
      amount: newThanks.value.amount.trim() || undefined,
      note: newThanks.value.note.trim() || undefined,
    })
    newThanks.value = { name: '', amount: '', note: '' }
    await loadSupport()
    showToast('ok', '已加入鸣谢名单')
  } catch (err) {
    fail(err, '添加失败')
  }
}

async function toggleThanks(s: Sponsor) {
  thanksBusyId.value = s.id
  try {
    await updateThanks(s.id, { visible: !s.visible })
    await loadSupport()
    showToast('ok', s.visible ? '已隐藏（前台不再显示）' : '已恢复显示')
  } catch (err) {
    fail(err, '修改失败')
  } finally {
    thanksBusyId.value = null
  }
}

async function removeThanks(s: Sponsor) {
  if (!window.confirm(`删除鸣谢「${s.name}」？删了不能恢复。`)) return
  thanksBusyId.value = s.id
  try {
    await deleteThanks(s.id)
    await loadSupport()
    showToast('ok', '已删除')
  } catch (err) {
    fail(err, '删除失败')
  } finally {
    thanksBusyId.value = null
  }
}

/* ══════════════ 板块七：语法册（全部，含内置库）════════════════ */
const gbooks = ref<AdminGrammarBook[]>([])
const gLoading = ref(false)
const gQuery = ref('')
const gVisibility = ref<'' | 'private' | 'unlisted' | 'public' | 'hidden'>('')
const gReview = ref<'' | 'none' | 'pending' | 'approved' | 'rejected'>('')

async function loadGrammarBooks() {
  gLoading.value = true
  try {
    const res = await adminListGrammarBooks({
      q: gQuery.value.trim(),
      visibility: gVisibility.value,
      review: gReview.value,
      limit: 200,
    })
    gbooks.value = res.items
  } catch (err) {
    fail(err, '拉取语法册列表失败')
  } finally {
    gLoading.value = false
  }
}

/** 下架语法册：和审核板块同一套动作（hide），原因会写到 book.reviewNote */
const gHideDialog = ref<AdminGrammarBook | null>(null)
const gHideNote = ref('')

function openGrammarHide(row: AdminGrammarBook) {
  gHideDialog.value = row
  gHideNote.value = ''
}
function closeGrammarHide() {
  gHideDialog.value = null
  gHideNote.value = ''
}

async function submitGrammarHide() {
  const target = gHideDialog.value
  if (!target) return
  const note = gHideNote.value.trim()
  if (!note) {
    showToast('warn', '下架要写明原因，作者看不到原因就只会反复重提')
    return
  }
  try {
    await decideReview(target.book.id, 'hide', note, 'grammar')
    closeGrammarHide()
    await loadGrammarBooks()
    await refreshPending()
    showToast('ok', `已下架：${target.book.name}`)
  } catch (err) {
    fail(err, '下架失败')
  }
}

/* ── 可见性 / 审核状态 → 徽章（和前台「词库」面板保持同一套说法）── */
function visLabel(b: { visibility: BookVisibility; reviewStatus: ReviewStatus }): string {
  if (b.visibility === 'hidden') return '已下架'
  if (b.visibility === 'private') return '私有'
  if (b.visibility === 'unlisted') return '链接可见'
  if (b.reviewStatus === 'pending') return '待审核'
  if (b.reviewStatus === 'approved') return '已公开'
  if (b.reviewStatus === 'rejected') return '被拒绝'
  return '私有'
}
function visTone(b: { visibility: BookVisibility; reviewStatus: ReviewStatus }): string {
  if (b.visibility === 'hidden' || b.reviewStatus === 'rejected') return 'bad'
  if (b.visibility === 'public' && b.reviewStatus === 'approved') return 'good'
  if (b.visibility === 'public' && b.reviewStatus === 'pending') return 'warn'
  if (b.visibility === 'unlisted') return 'info'
  return 'muted'
}

/** 切到某个板块时才拉它的数据（首屏只跑概览一个接口） */
const loadedOnce = new Set<SectionKey>()
watch(
  tab,
  async (key) => {
    if (loadedOnce.has(key)) return
    loadedOnce.add(key)
    if (key === 'reviews') await loadReviews()
    else if (key === 'feedback') await loadFeedback()
    else if (key === 'live') await loadLiveReports()
    else if (key === 'support') await loadSupport()
    else if (key === 'users') await loadUsers()
    else if (key === 'vip') {
      /* 进会员板块先刷一次开关：别的管理员可能刚改过 */
      await features.load(true)
      await loadVipRoster()
    }
    else if (key === 'books') await loadBooks()
    else if (key === 'notebooks') await loadNotebooks()
    else if (key === 'grammar') await loadGrammarBooks()
  },
  { immediate: true }
)

watch(reviewTab, () => void loadReviews())
watch(fbTab, () => void loadFeedback())

onMounted(async () => {
  await loadOverview()
  /* 概览里带了反馈的 open 数 —— 首屏就能给导航点红点，不用等进反馈板块 */
  if (overview.value) fbOpenCount.value = overview.value.feedback.open
})

const nfmt = (n: number) => n.toLocaleString('zh-CN')
</script>

<template>
  <div class="adm">
    <!-- 左侧：板块导航（和 /main 那条竖排导航同一套视觉：当前项绿底 + 左侧绿条） -->
    <aside class="adm-nav">
      <RouterLink to="/main" class="adm-nav__back"><T>← 回到主界面</T></RouterLink>

      <div class="adm-nav__me">
        <AutoAvatar
          :name="user.user?.displayName || user.user?.username || ''"
          :value="user.user?.avatar"
          :seed="user.user?.id ?? 0"
          :size="40"
        />
        <span class="adm-nav__me-text">
          <b>{{ user.user?.displayName }}</b>
          <i><T>站主</T></i>
        </span>
      </div>

      <nav class="adm-nav__list">
        <button
          v-for="s in SECTIONS"
          :key="s.key"
          type="button"
          class="adm-nav__item"
          :class="{ 'is-active': tab === s.key }"
          @click="tab = s.key"
        >
          <span class="adm-nav__zh"><T :k="s.label" /></span>
          <span class="adm-nav__en">{{ s.en }}</span>
          <!-- 红点：待审内容 / 待处理反馈，两处语义不同所以各算各的 -->
          <i v-if="s.key === 'reviews' && reviewPendingCount > 0" class="adm-badge">{{ reviewPendingCount }}</i>
          <i v-else-if="s.key === 'feedback' && fbOpenCount > 0" class="adm-badge">{{ fbOpenCount }}</i>
        </button>
      </nav>

      <LangSwitch class="adm-nav__lang" />

      <p class="adm-nav__note">
        <T>后台的每个操作都会立刻生效，看不到合适的「取消」按钮时就说明它不可逆。</T>
      </p>
    </aside>

    <!-- 右侧：当前板块 -->
    <section class="adm-main">
      <!-- ① 概览 ───────────────────────────────────────────── -->
      <template v-if="tab === 'overview'">
        <header class="adm-head">
          <h2 class="adm-head__title"><T>概览</T></h2>
          <span class="adm-head__en">OVERVIEW</span>
          <button type="button" class="adm-btn adm-btn--ghost" :disabled="overviewLoading" @click="loadOverview">
            {{ t(overviewLoading ? '刷新中…' : '刷新') }}
          </button>
        </header>

        <div v-if="overviewLoading && !overview" class="adm-empty"><T>正在加载…</T></div>
        <template v-else-if="overview">
          <div class="adm-stats">
            <div v-for="c in statCards" :key="c.label" class="adm-stat" :class="'adm-stat--' + c.tone">
              <p class="adm-stat__label">{{ c.label }}</p>
              <p class="adm-stat__value">{{ nfmt(c.value) }}</p>
              <p class="adm-stat__hint">{{ c.hint }}</p>
            </div>
          </div>

          <!-- 最近 7 天学习量：柱高按最大值归一，没有数据就显示一根 0 高度的柱子 -->
          <div class="adm-trend">
            <div class="adm-trend__head">
              <h3 class="adm-sub"><T>最近 7 天学习人次</T></h3>
              <span class="adm-trend__legend">
                <i class="adm-dot adm-dot--cyan"></i><T>学习人次</T>
                <i class="adm-dot adm-dot--green"></i><T>新学 + 复习</T>
              </span>
            </div>
            <div class="adm-bars">
              <div v-for="r in trendRows" :key="r.day" class="adm-bar">
                <div class="adm-bar__slot">
                  <span
                    class="adm-bar__fill adm-bar__fill--cyan"
                    :style="{ height: Math.round((r.learners / Math.max(trendMax, 1)) * 100) + '%' }"
                    :title="`${r.day} 学习人次 ${r.learners}`"
                  ></span>
                  <span
                    class="adm-bar__fill adm-bar__fill--green"
                    :style="{ height: Math.round((r.total / trendMax) * 100) + '%' }"
                    :title="`${r.day} 新学+复习 ${r.total}`"
                  ></span>
                </div>
                <span class="adm-bar__label">{{ r.label }}</span>
              </div>
            </div>
          </div>

          <!-- 快捷入口：待审数量直接跳到审核板块 -->
          <div class="adm-quick">
            <button type="button" class="adm-quick__card" @click="tab = 'reviews'">
              <b><T>公开词本审核</T></b>
              <span v-if="overview.books.pending > 0">
                有 {{ overview.books.pending }} 本等着放行
              </span>
              <span v-else><T>目前没有待审</T></span>
            </button>
            <button type="button" class="adm-quick__card" @click="tab = 'feedback'">
              <b><T>问题反馈</T></b>
              <span v-if="overview.feedback.open > 0">
                有 {{ overview.feedback.open }} 条没回
              </span>
              <span v-else><T>没有待处理的反馈</T></span>
            </button>
            <button type="button" class="adm-quick__card" @click="tab = 'users'">
              <b><T>用户管理</T></b>
              <span>共 {{ overview.users.total }} 人 · {{ overview.users.admins }} 位站主</span>
            </button>
            <button type="button" class="adm-quick__card" @click="tab = 'vip'">
              <b><T>会员管理</T></b>
              <span>有效 {{ overview.vip.active }} 人 · 可用码 {{ overview.vip.codes }} 张</span>
            </button>
            <button type="button" class="adm-quick__card" @click="tab = 'notebooks'">
              <b><T>笔记本管理</T></b>
              <span>共 {{ overview.notebooks.total }} 本 · 加密 {{ overview.notebooks.locked }} 本</span>
            </button>
            <button type="button" class="adm-quick__card" @click="tab = 'books'">
              <b><T>词本管理</T></b>
              <span>共 {{ overview.books.total }}<T>本</T> · 含私有的</span>
            </button>
            <button type="button" class="adm-quick__card" @click="tab = 'grammar'">
              <b><T>语法册</T></b>
              <span>共 {{ overview.grammar.total }}<T>本</T> · 内置 {{ overview.grammar.system }}<T>本</T></span>
            </button>
          </div>
        </template>
      </template>

      <!-- ② 公开词本审核 ───────────────────────────────────── -->
      <template v-else-if="tab === 'reviews'">
        <header class="adm-head">
          <h2 class="adm-head__title"><T>公开内容审核</T></h2>
          <span class="adm-head__en">REVIEWS</span>
          <button type="button" class="adm-btn adm-btn--ghost" :disabled="reviewLoading" @click="loadReviews()">
            {{ t(reviewLoading ? '刷新中…' : '刷新') }}
          </button>
        </header>

        <p class="adm-lead">
          <T>作者点「公开」后要在这里放行，通过的才会进「公共资源」给别人收藏。
          词本与语法册合并成一条待审流（卡片上标了类型），拒绝与强制下架可以填原因，
          作者在对应面板的徽章里能看到。</T>
        </p>

        <div class="adm-tabs">
          <button
            v-for="t in REVIEW_TABS"
            :key="t.key"
            type="button"
            class="adm-tab"
            :class="{ 'is-active': reviewTab === t.key }"
            @click="reviewTab = t.key"
          >
            {{ t.label }}
            <i v-if="t.key === 'pending' && reviewPendingCount > 0" class="adm-badge adm-badge--inline">
              {{ reviewPendingCount }}
            </i>
          </button>
        </div>

        <div v-if="reviewLoading" class="adm-empty"><T>加载中…</T></div>
        <p v-else-if="reviewItems.length === 0" class="adm-empty"><T>这个分类下没有词本。</T></p>
        <ul v-else class="adm-review">
          <li v-for="item in reviewItems" :key="item.kind + '-' + item.book.id" class="adm-review__item">
            <div class="adm-review__head">
              <AutoAvatar :name="item.author.displayName" :value="item.author.avatar" :seed="item.author.id" :size="36" />
              <div class="adm-review__who">
                <b class="adm-review__name">{{ reviewTitle(item) }}</b>
                <span class="adm-review__meta">
                  来自 {{ item.author.displayName }}（@{{ item.author.username }}）
                  <template v-if="item.kind === 'wordbook'">
                    · {{ item.book.entryCount }} 词 · {{ item.book.noteCount }} 条笔记
                    <template v-if="!item.book.includeNotes"> <T>· 作者选择不带笔记</T></template>
                  </template>
                  <template v-else>· {{ reviewSizeText(item) }}</template>
                </span>
                <span class="adm-kind">{{ reviewKindLabel(item.kind) }}</span>
              </div>
              <span class="adm-tag" :class="'adm-tag--' + visTone(item.book)">{{ visLabel(item.book) }}</span>
            </div>

            <p v-if="item.book.publicDescription || item.book.description" class="adm-review__desc">
              {{ item.book.publicDescription || item.book.description }}
            </p>

            <ul v-if="item.kind === 'wordbook'" class="adm-preview">
              <li v-for="(p, i) in item.preview" :key="i">
                <span class="adm-preview__text">{{ p.text }}</span>
                <span v-if="p.phonetic" class="adm-preview__phon">/{{ p.phonetic }}/</span>
                <span v-if="p.meaning" class="adm-preview__meaning">{{ p.meaning }}</span>
                <span v-if="p.note" class="adm-preview__note">笔记：{{ p.note }}</span>
              </li>
            </ul>
            <ul v-else class="adm-preview">
              <li v-for="(p, i) in item.preview" :key="i">
                <span class="adm-preview__text">{{ p.text }}</span>
                <span v-if="p.summary" class="adm-preview__meaning">{{ p.summary }}</span>
                <span class="adm-preview__note">{{ p.category }}</span>
              </li>
            </ul>
            <p v-if="item.preview.length === 0" class="adm-preview__empty">
              （{{ item.kind === 'grammar' ? '这本语法册' : '这本词本' }}没有内容，按规则不该被提交公开）
            </p>

            <p v-if="item.book.reviewNote" class="adm-review__reason">
              上次的处理意见：{{ item.book.reviewNote }}
            </p>
            <p class="adm-review__time">
              提交时间 {{ fmtDateTime(item.book.updatedAt) }}
              <template v-if="item.book.publishedAt"> · 过审于 {{ fmtDateTime(item.book.publishedAt) }}</template>
            </p>

            <div class="adm-review__ops">
              <button type="button" class="adm-btn adm-btn--primary" @click="approve(item)"><T>通过</T></button>
              <button type="button" class="adm-btn adm-btn--danger" @click="openNote(item, 'reject')"><T>拒绝…</T></button>
              <button type="button" class="adm-btn adm-btn--danger" @click="openNote(item, 'hide')"><T>强制下架…</T></button>
            </div>
          </li>
        </ul>
      </template>

      <!-- ③ 问题反馈 ───────────────────────────────────────── -->
      <template v-else-if="tab === 'feedback'">
        <header class="adm-head">
          <h2 class="adm-head__title"><T>问题反馈</T></h2>
          <span class="adm-head__en">FEEDBACK</span>
          <button type="button" class="adm-btn adm-btn--ghost" :disabled="fbLoading" @click="loadFeedback">
            {{ t(fbLoading ? '刷新中…' : '刷新') }}
          </button>
        </header>

        <p class="adm-lead">
          <T>用户在「反馈」面板提交的东西都落在这里。一条反馈只有一段答复（不做工单线程），
          回完自动置为</T><b><T>已答复</T></b><T>；处理完可以关闭，误关的还能再打开。
          想细问就照对方留的联系方式找人。</T>
        </p>

        <div class="adm-tabs">
          <button
            v-for="t in FB_TABS"
            :key="t.key || 'all'"
            type="button"
            class="adm-tab"
            :class="{ 'is-active': fbTab === t.key }"
            @click="fbTab = t.key"
          >
            {{ t.label }}
            <i v-if="t.key === 'open' && fbCounts.open > 0" class="adm-badge adm-badge--inline">
              {{ fbCounts.open }}
            </i>
          </button>
        </div>

        <div class="adm-filters">
          <input
            v-model="fbQuery"
            class="adm-input"
            data-dir="off"
            type="search"
            :placeholder="t('搜标题、正文或用户名')"
            @keyup.enter="loadFeedback"
          />
          <select v-model="fbKind" class="adm-select" @change="loadFeedback">
            <option value="">全部类型</option>
            <option v-for="(label, key) in FB_KIND_LABEL" :key="key" :value="key">{{ label }}</option>
          </select>
          <button type="button" class="adm-btn adm-btn--primary" @click="loadFeedback"><T>搜索</T></button>
        </div>

        <div v-if="fbLoading" class="adm-empty"><T>加载中…</T></div>
        <p v-else-if="fbItems.length === 0" class="adm-empty"><T>这个分类下没有反馈。</T></p>
        <ul v-else class="adm-review">
          <li v-for="f in fbItems" :key="f.id" class="adm-review__item">
            <div class="adm-review__head">
              <AutoAvatar
                v-if="f.author"
                :name="f.author.displayName"
                :value="f.author.avatar"
                :seed="f.author.id"
                :size="36"
              />
              <div class="adm-review__who">
                <b class="adm-review__name">{{ f.title }}</b>
                <span class="adm-review__meta">
                  <template v-if="f.author">来自 {{ f.author.displayName }}（@{{ f.author.username }}）· </template>
                  <template v-else><T>来自已注销用户 ·</T> </template>
                  {{ fmtDateTime(f.createdAt) }}
                  <template v-if="f.page"> · 页面 {{ f.page }}</template>
                </span>
                <span class="adm-kind">{{ FB_KIND_LABEL[f.kind] }}</span>
              </div>
              <span
                class="adm-tag"
                :class="
                  f.status === 'open' ? 'adm-tag--warn' : f.status === 'replied' ? 'adm-tag--good' : 'adm-tag--muted'
                "
              >
                {{ f.status === 'open' ? '待处理' : f.status === 'replied' ? '已答复' : '已关闭' }}
              </span>
            </div>

            <p class="adm-fb__body">{{ f.body }}</p>
            <p v-if="f.contact" class="adm-fb__contact">联系方式：{{ f.contact }}</p>
            <p v-if="f.reply" class="adm-fb__reply">
              <b><T>我的答复</T></b>
              <span>{{ f.reply }}</span>
              <i>{{ fmtDateTime(f.repliedAt) }}</i>
            </p>

            <div class="adm-review__ops">
              <button type="button" class="adm-btn adm-btn--primary" @click="openReply(f)">
                {{ f.reply ? '改答复…' : '答复…' }}
              </button>
              <button
                type="button"
                class="adm-btn"
                :disabled="fbBusyId === f.id"
                @click="toggleFeedbackStatus(f)"
              >
                {{ f.status === 'closed' ? '重新打开' : '关闭' }}
              </button>
            </div>
          </li>
        </ul>
      </template>

      <!-- 直播举报 ─────────────────────────────────────────── -->
      <template v-else-if="tab === 'live'">
        <header class="adm-head">
          <h2 class="adm-head__title"><T>直播举报</T></h2>
          <span class="adm-head__en">LIVE REPORTS</span>
          <button type="button" class="adm-btn adm-btn--ghost" :disabled="liveReportLoading" @click="loadLiveReports">
            {{ t(liveReportLoading ? '刷新中…' : '刷新') }}
          </button>
        </header>

        <p class="adm-lead">
          <T>观众对弹幕、评论和直播间的举报都落在这里。理由只有三类：低俗、诈骗、引战；
          举报会记举报人，但对外永远只显示「匿名」。</T>
        </p>

        <div class="adm-tabs">
          <button
            v-for="s in liveReportTabs"
            :key="s"
            type="button"
            class="adm-tab"
            :class="{ 'is-on': liveReportTab === s }"
            @click="liveReportTab = s"
          >
            {{ t({ open: '待处理', handled: '已处理', dismissed: '已忽略' }[s]) }}
          </button>
        </div>

        <p v-if="liveReportLoading && !liveReports.length" class="adm-empty"><T>加载中…</T></p>
        <p v-else-if="!liveReports.length" class="adm-empty"><T>这个分类下没有举报。</T></p>
        <div v-else class="adm-table-wrap">
          <table class="adm-table">
            <thead>
              <tr>
                <th>ID</th><th><T>频道</T></th><th><T>理由</T></th><th><T>对象</T></th>
                <th><T>举报人</T></th><th><T>说明</T></th><th><T>时间</T></th><th><T>操作</T></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in liveReports" :key="r.id">
                <td>#{{ r.id }}</td>
                <td>{{ r.channel }}</td>
                <td>{{ LIVE_REASON[r.reason] }}</td>
                <td>{{ r.target_type }} {{ r.target_id ? `#${r.target_id}` : '' }}</td>
                <td>{{ r.reporter || '—' }}</td>
                <td>{{ r.detail || '—' }}</td>
                <td>{{ r.created_at.slice(0, 16).replace('T', ' ') }}</td>
                <td>
                  <template v-if="r.status === 'open'">
                    <button type="button" class="adm-btn adm-btn--small" @click="decideReport(r, 'handled')">
                      <T>已处理</T>
                    </button>
                    <button type="button" class="adm-btn adm-btn--ghost adm-btn--small" @click="decideReport(r, 'dismissed')">
                      <T>忽略</T>
                    </button>
                  </template>
                  <span v-else>{{ r.handler || '—' }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- ④ 支持页（原「赞助专区」）───────────────────────────── -->
      <template v-else-if="tab === 'support'">
        <header class="adm-head">
          <h2 class="adm-head__title"><T>支持页</T></h2>
          <span class="adm-head__en">SUPPORT</span>
          <button type="button" class="adm-btn adm-btn--ghost" :disabled="supportLoading" @click="loadSupport">
            {{ t(supportLoading ? '刷新中…' : '刷新') }}
          </button>
        </header>

        <p class="adm-lead">
          <T>前台那个「支持」页的全部内容都在这里维护：文案、两张收款码、鸣谢名单。
          这里</T><b><T>不接支付</T></b> <T>—— 码是静态图，钱直接进你自己的微信/支付宝，站里不碰账。</T>
        </p>

        <div v-if="supportLoading && !supportForm" class="adm-empty"><T>加载中…</T></div>
        <template v-else-if="supportForm">
          <div class="adm-card">
            <h3 class="adm-sub"><T>文案</T></h3>
            <label class="adm-field">
              <span class="adm-field__label"><T>开场说明</T></span>
              <textarea v-model="supportForm.intro" class="adm-textarea" rows="3" maxlength="600"></textarea>
            </label>
            <label class="adm-field">
              <span class="adm-field__label"><T>补充说明（不影响功能那句）</T></span>
              <textarea v-model="supportForm.note" class="adm-textarea" rows="2" maxlength="600"></textarea>
            </label>
            <label class="adm-field">
              <span class="adm-field__label"><T>页脚感谢</T></span>
              <input v-model="supportForm.footnote" class="adm-input" type="text" maxlength="600" />
            </label>
            <div class="adm-form-grid">
              <label class="adm-field">
                <span class="adm-field__label"><T>外部支持页链接（可留空）</T></span>
                <input v-model="supportForm.link" class="adm-input" data-dir="off" type="text" placeholder="https://…" />
              </label>
              <label class="adm-field">
                <span class="adm-field__label"><T>链接按钮文字</T></span>
                <input v-model="supportForm.linkLabel" class="adm-input" type="text" maxlength="40" />
              </label>
            </div>
          </div>

          <div class="adm-card">
            <h3 class="adm-sub"><T>收款码</T></h3>
            <p class="adm-hint"><T>只收图片（≤ 400KB），上传后存成 data URL，跟「保存」一起提交。</T></p>
            <div class="adm-qr-grid">
              <div v-for="q in QR_FIELDS" :key="q.key" class="adm-qr">
                <p class="adm-field__label">{{ q.label }}</p>
                <div v-if="supportForm[q.key]" class="adm-qr__box">
                  <img :src="supportForm[q.key]" :alt="q.label" />
                </div>
                <p v-else class="adm-qr__empty"><T>还没配</T></p>
                <div class="adm-qr__ops">
                  <label class="adm-btn adm-btn--small">
                    <T>选图片</T>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      hidden
                      @change="(e) => pickQr(q.key, e.target as HTMLInputElement)"
                    />
                  </label>
                  <button
                    v-if="supportForm[q.key]"
                    type="button"
                    class="adm-btn adm-btn--small adm-btn--danger"
                    @click="clearQr(q.key)"
                  >
                    <T>清空</T>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div class="adm-card">
            <h3 class="adm-sub">
              <T>鸣谢名单</T>
              <span class="adm-hint">
                共 {{ thanks.length }}<T>条</T><template v-if="thanksHidden > 0"> · 隐藏 {{ thanksHidden }}<T>条</T></template>
              </span>
            </h3>

            <div class="adm-filters">
              <input v-model="newThanks.name" class="adm-input" type="text" maxlength="40" :placeholder="t('名字 / 昵称')" />
              <input v-model="newThanks.amount" class="adm-input adm-input--short" data-dir="off" type="text" maxlength="20" :placeholder="t('金额（可空）')" />
              <input v-model="newThanks.note" class="adm-input" type="text" maxlength="120" :placeholder="t('备注（可空）')" />
              <button type="button" class="adm-btn adm-btn--primary" @click="addOneThanks"><T>加一条</T></button>
            </div>

            <p v-if="thanks.length === 0" class="adm-empty"><T>名单还是空的，加第一条吧。</T></p>
            <div v-else class="adm-table-wrap">
              <table class="adm-table">
                <thead>
                  <tr>
                    <th><T>名字</T></th>
                    <th><T>金额</T></th>
                    <th><T>备注</T></th>
                    <th><T>前台</T></th>
                    <th><T>时间</T></th>
                    <th><T>操作</T></th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="s in thanks" :key="s.id">
                    <td><b class="adm-book-name">{{ s.name }}</b></td>
                    <td>{{ s.amount || '—' }}</td>
                    <td>{{ s.note || '—' }}</td>
                    <td>
                      <span class="adm-tag" :class="s.visible ? 'adm-tag--good' : 'adm-tag--muted'">
                        {{ s.visible ? '显示中' : '已隐藏' }}
                      </span>
                    </td>
                    <td>{{ fmtDate(s.createdAt) }}</td>
                    <td class="adm-ops-cell">
                      <button
                        type="button"
                        class="adm-btn adm-btn--small"
                        :disabled="thanksBusyId === s.id"
                        @click="toggleThanks(s)"
                      >
                        {{ s.visible ? '隐藏' : '恢复' }}
                      </button>
                      <button
                        type="button"
                        class="adm-btn adm-btn--small adm-btn--danger"
                        :disabled="thanksBusyId === s.id"
                        @click="removeThanks(s)"
                      >
                        <T>删除</T>
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="adm-save-bar">
            <span class="adm-hint"><T>保存后前台立刻生效；鸣谢名单是即时生效的，不用点保存。</T></span>
            <button type="button" class="adm-btn adm-btn--primary" :disabled="supportSaving" @click="saveSupport">
              {{ supportSaving ? '保存中…' : '保存文案与收款码' }}
            </button>
          </div>
        </template>
      </template>

      <!-- ⑤ 用户管理 ───────────────────────────────────────── -->
      <template v-else-if="tab === 'users'">
        <header class="adm-head">
          <h2 class="adm-head__title"><T>用户管理</T></h2>
          <span class="adm-head__en">USERS</span>
          <button type="button" class="adm-btn adm-btn--ghost" :disabled="usersLoading" @click="loadUsers">
            {{ t(usersLoading ? '刷新中…' : '刷新') }}
          </button>
        </header>

        <div class="adm-filters">
          <input
            v-model="userQuery"
            class="adm-input"
            data-dir="off"
            type="search"
            :placeholder="t('按用户名或昵称搜索')"
            @keyup.enter="loadUsers"
          />
          <select v-model="userRoleFilter" class="adm-select" @change="loadUsers">
            <option value="">全部角色</option>
            <option value="admin">仅站主</option>
            <option value="user">仅普通用户</option>
          </select>
          <button type="button" class="adm-btn adm-btn--primary" @click="loadUsers"><T>搜索</T></button>
        </div>

        <!-- 一句话说清"唯一站长"：拆成多段 <T> 的话译文会碎，这里给整句 + {name} 占位 -->
        <p class="adm-lead">
          <T
            k="这里不显示邮箱（后台够用即可，少一处泄漏面）。本站为唯一站长模式，站长为 {name}；其余账号固定是普通用户 —— 角色不能在界面移交，也不存在第二个站长。"
            :v="{ name: ownerName || '—' }"
          />
        </p>

        <div v-if="usersLoading" class="adm-empty"><T>加载中…</T></div>
        <p v-else-if="users.length === 0" class="adm-empty"><T>没有匹配的用户。</T></p>
        <div v-else class="adm-table-wrap">
          <table class="adm-table">
            <thead>
              <tr>
                <th><T>用户</T></th>
                <th><T>角色</T></th>
                <th class="is-num"><T>单词本</T></th>
                <th class="is-num"><T>词条</T></th>
                <th><T>最近登录</T></th>
                <th><T>注册时间</T></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="u in users" :key="u.id">
                <td>
                  <div class="adm-cell-user">
                    <AutoAvatar :name="u.displayName" :value="u.avatar" :seed="u.id" :size="32" />
                    <span class="adm-cell-user__text">
                      <b>{{ u.displayName }}</b>
                      <i>@{{ u.username }}</i>
                    </span>
                  </div>
                </td>
                <td>
                  <span class="adm-tag" :class="isOwnerRow(u) ? 'adm-tag--good' : 'adm-tag--muted'">
                    {{ isOwnerRow(u) ? t('唯一站长') : t('普通用户') }}
                  </span>
                </td>
                <td class="is-num">{{ u.bookCount }}</td>
                <td class="is-num">{{ nfmt(u.entryCount) }}</td>
                <td>{{ fmtAgo(u.lastLoginAt) }}</td>
                <td>{{ fmtDate(u.createdAt) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- ⑥ 词本管理 ───────────────────────────────────────── -->
      <template v-else-if="tab === 'books'">
        <header class="adm-head">
          <h2 class="adm-head__title"><T>词本管理</T></h2>
          <span class="adm-head__en">BOOKS</span>
          <button type="button" class="adm-btn adm-btn--ghost" :disabled="booksLoading" @click="loadBooks">
            {{ t(booksLoading ? '刷新中…' : '刷新') }}
          </button>
        </header>

        <div class="adm-filters">
          <input
            v-model="bookQuery"
            class="adm-input"
            data-dir="off"
            type="search"
            :placeholder="t('按书名、公开标题或作者搜索')"
            @keyup.enter="loadBooks"
          />
          <select v-model="bookVisibility" class="adm-select" @change="loadBooks">
            <option value="">全部可见性</option>
            <option value="private">私有</option>
            <option value="unlisted">链接可见</option>
            <option value="public">已申请公开</option>
            <option value="hidden">已下架</option>
          </select>
          <select v-model="bookReview" class="adm-select" @change="loadBooks">
            <option value="">全部审核状态</option>
            <option value="pending">待审核</option>
            <option value="approved">已通过</option>
            <option value="rejected">已拒绝</option>
            <option value="none">未申请</option>
          </select>
          <button type="button" class="adm-btn adm-btn--primary" @click="loadBooks"><T>搜索</T></button>
        </div>

        <p class="adm-lead">
          <T>全站词本通看（含私有的），只读不删 —— 需要下架请到「公开词本审核」里操作，
          那样作者能看到原因。</T>
        </p>

        <div v-if="booksLoading" class="adm-empty"><T>加载中…</T></div>
        <p v-else-if="books.length === 0" class="adm-empty"><T>没有匹配的词本。</T></p>
        <div v-else class="adm-table-wrap">
          <table class="adm-table">
            <thead>
              <tr>
                <th><T>词本</T></th>
                <th><T>作者</T></th>
                <th><T>状态</T></th>
                <th class="is-num"><T>词条</T></th>
                <th class="is-num"><T>笔记</T></th>
                <th class="is-num"><T>收藏</T></th>
                <th><T>更新时间</T></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in books" :key="row.book.id">
                <td>
                  <b class="adm-book-name">{{ row.book.publicTitle || row.book.name }}</b>
                  <span v-if="row.book.publicTitle && row.book.publicTitle !== row.book.name" class="adm-book-sub">
                    原名：{{ row.book.name }}
                  </span>
                </td>
                <td>
                  <div class="adm-cell-user">
                    <AutoAvatar :name="row.author.displayName" :value="row.author.avatar" :seed="row.author.id" :size="28" />
                    <span class="adm-cell-user__text">
                      <b>{{ row.author.displayName }}</b>
                      <i>@{{ row.author.username }}</i>
                    </span>
                  </div>
                </td>
                <td>
                  <span class="adm-tag" :class="'adm-tag--' + visTone(row.book)">{{ visLabel(row.book) }}</span>
                </td>
                <td class="is-num">{{ row.book.entryCount }}</td>
                <td class="is-num">{{ row.noteCount }}</td>
                <td class="is-num">{{ row.book.favoriteCount }}</td>
                <td>{{ fmtDateTime(row.book.updatedAt) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- ⑤b 会员管理（P4.26）──────────────────────────────── -->
      <template v-else-if="tab === 'vip'">
        <header class="adm-head">
          <h2 class="adm-head__title"><T>会员管理</T></h2>
          <span class="adm-head__en">MEMBERSHIP</span>
          <button type="button" class="adm-btn adm-btn--ghost" :disabled="vipLoading" @click="loadVipRoster">
            {{ t(vipLoading ? '刷新中…' : '刷新') }}
          </button>
        </header>

        <!-- 会员功能总闸：关 → 前台完全不提会员（导航里也没有「支持」）；开 → 出现「支持」入口 -->
        <div class="adm-card">
          <div class="adm-switch">
            <div class="adm-switch__text">
              <h3 class="adm-sub"><T>会员功能</T></h3>
              <p class="adm-hint">
                <T>关着的时候前台完全不提会员：导航里没有「支持」，设置里的会员提示也不显示。开启后才出现「支持」入口。</T>
              </p>
            </div>
            <label class="adm-switch__ctrl">
              <input
                type="checkbox"
                :checked="features.vip"
                :disabled="featureBusy"
                @change="toggleVipFeature"
              />
              <span>{{ t(featureBusy ? '保存中…' : features.vip ? '已开启' : '未开启') }}</span>
            </label>
          </div>
        </div>

        <div class="adm-stats">
          <div v-for="c in vipCards" :key="c.label" class="adm-stat" :class="'adm-stat--' + c.tone">
            <p class="adm-stat__label">{{ c.label }}</p>
            <p class="adm-stat__value">{{ nfmt(c.value) }}</p>
            <p class="adm-stat__hint">{{ c.hint }}</p>
          </div>
        </div>

        <div class="adm-filters">
          <input
            v-model="vipQuery"
            class="adm-input"
            data-dir="off"
            type="search"
            :placeholder="t('按用户名或昵称搜索')"
            @keyup.enter="loadVipRoster"
          />
          <select v-model="vipState" class="adm-select" @change="loadVipRoster">
            <option value="">全部状态</option>
            <option value="active">有效会员</option>
            <option value="expired">已过期</option>
            <option value="free">非会员</option>
          </select>
          <button type="button" class="adm-btn adm-btn--ghost" @click="loadVipRoster"><T>搜索</T></button>

          <!-- 直接加会员：不用发码，适合"有人支持了，我手动加" -->
          <input
            v-model="grantName"
            class="adm-input"
            data-dir="off"
            :placeholder="t('用户名，直接加会员')"
            @keyup.enter="submitGrant"
          />
          <select v-model.number="grantDays" class="adm-select">
            <option :value="7">7 天</option>
            <option :value="30">30 天</option>
            <option :value="90">90 天</option>
            <option :value="180">180 天</option>
            <option :value="365">365 天</option>
          </select>
          <button type="button" class="adm-btn adm-btn--primary" @click="submitGrant"><T>赠送</T></button>
        </div>

        <p class="adm-lead">
          <T>会员不止一个数字：这里有每个人的到期时间与来源（兑换码 / 直接赠送）。收回会立刻清空到期时间，
          流水里记一笔负天数，方便事后对账。表格每行右边可以直接点「授权 / 续 N 天」——
          天数取上面那个下拉，不用再输用户名；授权后对方刷新页面就能用会员功能。</T>
        </p>

        <div v-if="vipLoading && vipRows.length === 0" class="adm-empty"><T>加载中…</T></div>
        <p v-else-if="vipRows.length === 0" class="adm-empty"><T>没有匹配的会员。</T></p>
        <div v-else class="adm-table-wrap">
          <table class="adm-table">
            <thead>
              <tr>
                <th><T>用户</T></th>
                <th><T>状态</T></th>
                <th><T>到期</T></th>
                <th class="is-num"><T>剩余天数</T></th>
                <th><T>来源</T></th>
                <th class="is-num"><T>流水</T></th>
                <th><T>操作</T></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="u in vipRows" :key="u.id">
                <td>
                  <div class="adm-cell-user">
                    <AutoAvatar :name="u.displayName" :value="u.avatar" :seed="u.id" :size="28" />
                    <span class="adm-cell-user__text">
                      <b>{{ u.displayName }}</b>
                      <i>@{{ u.username }}</i>
                    </span>
                  </div>
                </td>
                <td>
                  <span class="adm-tag" :class="'adm-tag--' + vipStateTone(u)">{{ t(vipStateLabel(u)) }}</span>
                </td>
                <td>{{ fmtDate(u.vipUntil) }}</td>
                <td class="is-num">{{ u.active ? u.daysLeft : '—' }}</td>
                <td class="adm-nb-source" :title="u.source">{{ u.source || '—' }}</td>
                <td class="is-num">{{ u.logCount }}</td>
                <td>
                  <span class="adm-row-actions">
                    <!-- 一键授权：直接给这一行的人开通 / 续期，天数沿用上面的下拉 -->
                    <button
                      type="button"
                      class="adm-btn adm-btn--small adm-btn--primary"
                      :disabled="vipBusyId === u.id"
                      @click="doGrant(u)"
                    >
                      {{ t(vipBusyId === u.id ? '处理中…' : `${u.active ? '续' : '授权'} ${grantDays} 天`) }}
                    </button>
                    <button
                      type="button"
                      class="adm-btn adm-btn--small adm-btn--danger"
                      :disabled="!u.active || vipBusyId === u.id"
                      @click="doRevoke(u)"
                    >
                      {{ t(vipBusyId === u.id ? '处理中…' : '收回') }}
                    </button>
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- 兑换码：生成 / 作废。刚生成的那批单独列出来，方便一次复制 -->
        <h3 class="adm-sub adm-sub--gap"><T>兑换码</T></h3>
        <div class="adm-filters">
          <select v-model.number="codeDays" class="adm-select">
            <option :value="7">7 天</option>
            <option :value="30">30 天</option>
            <option :value="90">90 天</option>
            <option :value="180">180 天</option>
            <option :value="365">365 天</option>
          </select>
          <input v-model.number="codeCount" class="adm-input adm-input--num" type="number" min="1" max="200" :placeholder="t('数量')" />
          <input v-model.number="codeMaxUses" class="adm-input adm-input--num" type="number" min="1" max="1000" :placeholder="t('每码可用')" />
          <input v-model="codeNote" class="adm-input" data-dir="off" :placeholder="t('备注（谁支持的，方便对账）')" />
          <button type="button" class="adm-btn adm-btn--primary" :disabled="codeBusy" @click="submitCodes">
            {{ t(codeBusy ? '生成中…' : '生成兑换码') }}
          </button>
        </div>

        <pre v-if="newCodes.length" class="adm-codes-fresh">{{ newCodes.join('\n') }}</pre>

        <p v-if="vipCodes.length === 0" class="adm-empty"><T>还没有生成过兑换码。</T></p>
        <div v-else class="adm-table-wrap">
          <table class="adm-table">
            <thead>
              <tr>
                <th><T>兑换码</T></th>
                <th class="is-num"><T>天数</T></th>
                <th class="is-num"><T>用量</T></th>
                <th><T>备注</T></th>
                <th><T>状态</T></th>
                <th><T>创建时间</T></th>
                <th><T>操作</T></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="c in vipCodes" :key="c.code">
                <td><code class="adm-code">{{ c.display }}</code></td>
                <td class="is-num">{{ c.days }}</td>
                <td class="is-num">{{ c.usedCount }} / {{ c.maxUses }}</td>
                <td class="adm-nb-source" :title="c.note">{{ c.note || '—' }}</td>
                <td>
                  <span class="adm-tag" :class="c.disabled ? 'adm-tag--muted' : c.usedCount >= c.maxUses ? 'adm-tag--warn' : 'adm-tag--good'">
                    {{ t(c.disabled ? '已作废' : c.usedCount >= c.maxUses ? '已用完' : '可用') }}
                  </span>
                </td>
                <td>{{ fmtDate(c.createdAt) }}</td>
                <td>
                  <button
                    type="button"
                    class="adm-btn adm-btn--small"
                    :disabled="c.disabled"
                    @click="doDisableCode(c.display)"
                  >
                    <T>作废</T>
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- ⑤c 笔记本管理（P4.26）────────────────────────────── -->
      <template v-else-if="tab === 'notebooks'">
        <header class="adm-head">
          <h2 class="adm-head__title"><T>笔记本管理</T></h2>
          <span class="adm-head__en">NOTEBOOKS</span>
          <button type="button" class="adm-btn adm-btn--ghost" :disabled="nbLoading" @click="loadNotebooks">
            {{ t(nbLoading ? '刷新中…' : '刷新') }}
          </button>
        </header>

        <div class="adm-stats">
          <div class="adm-stat adm-stat--blue">
            <p class="adm-stat__label"><T>笔记本</T></p>
            <p class="adm-stat__value">{{ nfmt(nbStats?.total ?? 0) }}</p>
            <p class="adm-stat__hint">共 {{ nfmt(nbStats?.pages ?? 0) }} 页 · 录音本 {{ nbStats?.audio ?? 0 }} 本</p>
          </div>
          <div class="adm-stat adm-stat--purple">
            <p class="adm-stat__label"><T>已分享</T></p>
            <p class="adm-stat__value">{{ nfmt(nbStats?.shared ?? 0) }}</p>
            <p class="adm-stat__hint">公开或链接可见（不含私有）</p>
          </div>
          <div class="adm-stat adm-stat--warn">
            <p class="adm-stat__label"><T>加密</T></p>
            <p class="adm-stat__value">{{ nfmt(nbStats?.locked ?? 0) }}</p>
            <p class="adm-stat__hint">正文连站长也读不到</p>
          </div>
          <div class="adm-stat adm-stat--cyan">
            <p class="adm-stat__label"><T>附件占用</T></p>
            <p class="adm-stat__value">{{ fmtBytes(nbStats?.bytes ?? 0) }}</p>
            <p class="adm-stat__hint">{{ nfmt(nbStats?.assets ?? 0) }} 个图片 / 录音</p>
          </div>
        </div>

        <div class="adm-filters">
          <input
            v-model="nbQuery"
            class="adm-input"
            data-dir="off"
            type="search"
            :placeholder="t('按标题、公开标题或作者搜索')"
            @keyup.enter="loadNotebooks"
          />
          <select v-model="nbKind" class="adm-select" @change="loadNotebooks">
            <option value="">全部类型</option>
            <option value="note">笔记</option>
            <option value="audio">录音本</option>
          </select>
          <select v-model="nbLocked" class="adm-select" @change="loadNotebooks">
            <option value="">加密与不加密</option>
            <option value="1">只看加密</option>
            <option value="0">只看未加密</option>
          </select>
          <select v-model="nbVis" class="adm-select" @change="loadNotebooks">
            <option value="">全部可见性</option>
            <option value="private">私有</option>
            <option value="unlisted">链接可见</option>
            <option value="public">公开</option>
          </select>
          <button type="button" class="adm-btn adm-btn--ghost" @click="loadNotebooks"><T>搜索</T></button>
        </div>

        <p class="adm-lead">
          <T>全站笔记本通看（含私有的），能撤下公开、能强制删除。加密本的正文谁都读不到 ——
          服务端没存密码，这是设计。</T>
        </p>

        <div v-if="nbLoading && nbRows.length === 0" class="adm-empty"><T>加载中…</T></div>
        <p v-else-if="nbRows.length === 0" class="adm-empty"><T>没有匹配的笔记本。</T></p>
        <div v-else class="adm-table-wrap">
          <table class="adm-table">
            <thead>
              <tr>
                <th><T>笔记本</T></th>
                <th><T>作者</T></th>
                <th><T>状态</T></th>
                <th class="is-num"><T>页</T></th>
                <th class="is-num"><T>附件</T></th>
                <th class="is-num"><T>占用</T></th>
                <th><T>更新时间</T></th>
                <th><T>操作</T></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in nbRows" :key="row.notebook.id">
                <td>
                  <b class="adm-book-name">{{ row.notebook.publicTitle || row.notebook.title }}</b>
                  <span class="adm-book-sub">
                    {{ row.notebook.kind === 'audio' ? '录音本' : '笔记' }} · #{{ row.notebook.id }}
                    <template v-if="row.notebook.locked"> · 🔒 已加密</template>
                  </span>
                </td>
                <td>
                  <div class="adm-cell-user">
                    <AutoAvatar
                      :name="row.author.displayName"
                      :value="row.author.avatar"
                      :seed="row.author.id"
                      :size="28"
                    />
                    <span class="adm-cell-user__text">
                      <b>{{ row.author.displayName }}</b>
                      <i>@{{ row.author.username }}</i>
                    </span>
                  </div>
                </td>
                <td>
                  <span class="adm-tag" :class="'adm-tag--' + nbVisTone(row.notebook)">{{ t(nbVisLabel(row.notebook)) }}</span>
                </td>
                <td class="is-num">{{ row.notebook.pageCount }}</td>
                <td class="is-num">{{ row.notebook.assetCount }}</td>
                <td class="is-num">{{ fmtBytes(row.bytes) }}</td>
                <td>{{ fmtDateTime(row.notebook.updatedAt) }}</td>
                <td class="adm-ops">
                  <button type="button" class="adm-btn adm-btn--small" @click="openNotebook(row)"><T>详情</T></button>
                  <button
                    type="button"
                    class="adm-btn adm-btn--small"
                    :disabled="row.notebook.visibility === 'private' || nbBusyId === row.notebook.id"
                    @click="doUnpublish(row)"
                  >
                    <T>撤下</T>
                  </button>
                  <button
                    type="button"
                    class="adm-btn adm-btn--small adm-btn--danger"
                    :disabled="nbBusyId === row.notebook.id"
                    @click="doDeleteNotebook(row)"
                  >
                    <T>删除</T>
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- 详情：页标题 + 块数 + 附件元信息。加密时这些也是空的，界面上直说 -->
        <div v-if="nbDetail" class="adm-mask" @click.self="closeNotebook">
          <div class="adm-modal adm-modal--wide">
            <h3 class="adm-modal__title">{{ nbDetail.notebook.title }}</h3>
            <p class="adm-modal__lead">
              {{ nbDetail.author.displayName }}（@{{ nbDetail.author.username }}） · {{ nbDetail.notebook.pageCount }} 页 ·
              {{ nbDetail.notebook.assetCount }} 个附件 · 浏览 {{ nbDetail.notebook.viewCount }} 次
            </p>
            <p class="adm-modal__note">
              <template v-if="nbDetail.notebook.locked">
                这本已经加密：页标题和正文都在密文里，站长也读不到。想核对内容只能让作者给密码。
              </template>
              <template v-else>
                只读预览，改不了正文 —— 站长的权限到「撤下 / 删除」为止。
              </template>
            </p>

            <div v-if="nbDetailLoading" class="adm-empty"><T>读取中…</T></div>
            <template v-else>
              <ul class="adm-nb-pages">
                <li v-for="p in nbDetail.pages" :key="p.id">
                  <b>{{ p.title || (p.encrypted ? '（已加密）' : '未命名页') }}</b>
                  <span>{{ p.blockCount === null ? '块数不可见' : p.blockCount + ' 块' }}</span>
                </li>
                <li v-if="nbDetail.pages.length === 0" class="adm-nb-pages__empty"><T>还没有页</T></li>
              </ul>
              <div v-if="nbDetail.assets.length" class="adm-nb-assets">
                <span v-for="a in nbDetail.assets" :key="a.id" class="adm-nb-asset">
                  {{ a.kind === 'audio' ? '🎙' : '🖼' }} {{ a.name }} · {{ fmtBytes(a.size) }}
                </span>
              </div>
            </template>

            <div class="adm-modal__ops">
              <button type="button" class="adm-btn adm-btn--ghost" @click="closeNotebook"><T>关闭</T></button>
            </div>
          </div>
        </div>
      </template>

      <!-- ⑦ 语法册（全部，含内置库）─────────────────────────── -->
      <!-- 课程总览（P4.31）：审核走「内容审核」，这里只看全站 + 下架 -->
      <template v-else-if="tab === 'courses'">
        <header class="adm-head">
          <h2 class="adm-head__title"><T>课程</T></h2>
          <span class="adm-head__en">COURSES</span>
        </header>
        <p class="adm-lead">
          <T>全站课程（含官方课）。公开申请在「内容审核」里处理；这里用于查看状态和强制下架。</T>
        </p>
        <AdminCourse @toast="(kind, text) => showToast(kind, text)" />
      </template>

      <template v-else-if="tab === 'grammar'">
        <header class="adm-head">
          <h2 class="adm-head__title"><T>语法册</T></h2>
          <span class="adm-head__en">GRAMMAR</span>
          <button type="button" class="adm-btn adm-btn--ghost" :disabled="gLoading" @click="loadGrammarBooks">
            {{ t(gLoading ? '刷新中…' : '刷新') }}
          </button>
        </header>

        <div class="adm-filters">
          <input
            v-model="gQuery"
            class="adm-input"
            data-dir="off"
            type="search"
            :placeholder="t('按语法册名、公开标题或作者搜索')"
            @keyup.enter="loadGrammarBooks"
          />
          <select v-model="gVisibility" class="adm-select" @change="loadGrammarBooks">
            <option value="">全部可见性</option>
            <option value="private">私有</option>
            <option value="unlisted">链接可见</option>
            <option value="public">已申请公开</option>
            <option value="hidden">已下架</option>
          </select>
          <select v-model="gReview" class="adm-select" @change="loadGrammarBooks">
            <option value="">全部审核状态</option>
            <option value="pending">待审核</option>
            <option value="approved">已通过</option>
            <option value="rejected">已拒绝</option>
            <option value="none">未申请</option>
          </select>
          <button type="button" class="adm-btn adm-btn--primary" @click="loadGrammarBooks"><T>搜索</T></button>
        </div>

        <p class="adm-lead">
          <T>全站语法册通看，</T><b><T>含内置语法库</T></b><T>（它不可下架、也不能删）。放行公开申请请去「内容审核」，
          那里可以看内容预览；这里只做全站盘点，发现内容有问题时可以直接下架并写原因。</T>
        </p>

        <div v-if="gLoading" class="adm-empty"><T>加载中…</T></div>
        <p v-else-if="gbooks.length === 0" class="adm-empty"><T>没有匹配的语法册。</T></p>
        <div v-else class="adm-table-wrap">
          <table class="adm-table">
            <thead>
              <tr>
                <th><T>语法册</T></th>
                <th><T>作者</T></th>
                <th><T>状态</T></th>
                <th class="is-num"><T>条目</T></th>
                <th class="is-num"><T>收藏</T></th>
                <th><T>更新时间</T></th>
                <th><T>操作</T></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in gbooks" :key="row.book.id">
                <td>
                  <b class="adm-book-name">{{ row.book.publicTitle || row.book.name }}</b>
                  <span v-if="row.book.publicTitle && row.book.publicTitle !== row.book.name" class="adm-book-sub">
                    原名：{{ row.book.name }}
                  </span>
                  <span v-if="row.book.isSystem" class="adm-kind"><T>内置</T></span>
                </td>
                <td>
                  <div v-if="row.author.id > 0" class="adm-cell-user">
                    <AutoAvatar
                      :name="row.author.displayName"
                      :value="row.author.avatar"
                      :seed="row.author.id"
                      :size="28"
                    />
                    <span class="adm-cell-user__text">
                      <b>{{ row.author.displayName }}</b>
                      <i>@{{ row.author.username }}</i>
                    </span>
                  </div>
                  <span v-else class="adm-hint"><T>内置语法库</T></span>
                </td>
                <td>
                  <span class="adm-tag" :class="'adm-tag--' + visTone(row.book)">{{ visLabel(row.book) }}</span>
                </td>
                <td class="is-num">{{ row.book.entryCount }}</td>
                <td class="is-num">{{ row.book.favoriteCount }}</td>
                <td>{{ fmtDateTime(row.book.updatedAt) }}</td>
                <td class="adm-ops-cell">
                  <button
                    v-if="!row.book.isSystem && row.book.visibility !== 'hidden'"
                    type="button"
                    class="adm-btn adm-btn--small adm-btn--danger"
                    @click="openGrammarHide(row)"
                  >
                    <T>下架…</T>
                  </button>
                  <span v-else class="adm-hint">—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- ⑨ 日志与存档（P4.28）──────────────────────────────── -->
      <template v-else-if="tab === 'audit'">
        <header class="adm-head">
          <h2 class="adm-head__title"><T>日志与存档</T></h2>
          <span class="adm-head__en">AUDIT</span>
        </header>
        <p class="adm-lead">
          <T>系统自动记录账号、操作时间、操作类型、源 IP、目标地址、访问端口与客户端标识；投稿原文与审核记录单独存档。</T>
          <T>全部记录留存不少于 6 个月，只允许追加 —— 日志带哈希链，改过一行就能被校验出来。</T>
        </p>
        <AdminAudit @toast="showToast" />
      </template>

      <!-- ⑨ 文案投稿（P4.29）：译者交上来的整份蒙文改动 ────────── -->
      <template v-else-if="tab === 'copy'">
        <header class="adm-head">
          <h2 class="adm-head__title"><T>文案投稿</T></h2>
          <span class="adm-head__en">COPY</span>
        </header>
        <p class="adm-lead">
          <T>用户在「页面蒙文校对」里改完可以直接投稿。这里逐条对照：现在是什么、他改成了什么。</T>
          <T>采纳会立刻写进线上文案（整份、一次性，不能只挑几条）；驳回要写理由，对方能看到。</T>
        </p>
        <AdminCopy @toast="showToast" />
      </template>

      <!-- ⑧ 界面文案（P4.13）────────────────────────────────── -->
      <template v-else>
        <header class="adm-head">
          <h2 class="adm-head__title"><T>界面文案</T></h2>
          <span class="adm-head__en">I18N</span>
        </header>
        <p class="adm-lead">
          <T>全站界面文案的中英蒙对照表。中文原文就是键，改不了；英文/蒙文留空时前台退回显示中文。</T>
          <T>蒙文一律竖排（从上到下成列、列从左到右），每行右侧的预览就是前台用的同一套渲染。</T>
        </p>
        <AdminI18n @toast="showToast" />
      </template>
    </section>

    <!-- 反馈答复弹窗 -->
    <div v-if="replyDialog" class="adm-mask" @click.self="closeReply">
      <div class="adm-modal">
        <h3 class="adm-modal__title">{{ replyDialog.reply ? '修改答复' : '答复反馈' }}</h3>
        <p class="adm-modal__lead">
          「{{ replyDialog.title }}」
          <template v-if="replyDialog.author">，来自 {{ replyDialog.author.displayName }}</template>
        </p>
        <p class="adm-modal__note">
          <T>答复会直接显示在对方的「反馈」面板里。一条反馈只有这一段答复，再改会覆盖上一次的。</T>
        </p>
        <textarea
          v-model="replyText"
          class="adm-textarea"
          rows="5"
          maxlength="2000"
          :placeholder="t('例：这个问题我记下了，下个版本一起修；先按 F5 强制刷新看看')"
        ></textarea>
        <p class="adm-modal__count">{{ replyText.length }} / 2000</p>
        <div class="adm-modal__ops">
          <button type="button" class="adm-btn adm-btn--ghost" @click="closeReply"><T>取消</T></button>
          <button type="button" class="adm-btn adm-btn--primary" @click="submitReply"><T>发送答复</T></button>
        </div>
      </div>
    </div>

    <!-- 语法册下架弹窗 -->
    <div v-if="gHideDialog" class="adm-mask" @click.self="closeGrammarHide">
      <div class="adm-modal">
        <h3 class="adm-modal__title"><T>下架语法册</T></h3>
        <p class="adm-modal__lead">
          对象是「{{ gHideDialog.book.publicTitle || gHideDialog.book.name }}」
          <template v-if="gHideDialog.author.id > 0">，来自 {{ gHideDialog.author.displayName }}</template>
        </p>
        <p class="adm-modal__note">
          <T>下架后它会从「公共语法册」里消失，已收藏的人保留副本。原因会写进这本册子的审核备注，
          作者在「我的语法册」能看到 —— 不写原因等于让作者自己猜。</T>
        </p>
        <textarea
          v-model="gHideNote"
          class="adm-textarea"
          rows="4"
          maxlength="200"
          :placeholder="t('例：例句有拼写错误，请核对后重新申请公开')"
        ></textarea>
        <p class="adm-modal__count">{{ gHideNote.length }} / 200</p>
        <div class="adm-modal__ops">
          <button type="button" class="adm-btn adm-btn--ghost" @click="closeGrammarHide"><T>取消</T></button>
          <button type="button" class="adm-btn adm-btn--danger" @click="submitGrammarHide"><T>确认下架</T></button>
        </div>
      </div>
    </div>

    <!-- 拒绝 / 下架的原因弹窗 -->
    <div v-if="noteDialog" class="adm-mask" @click.self="closeNote">
      <div class="adm-modal">
        <h3 class="adm-modal__title">{{ noteDialogTitle }}</h3>
        <p class="adm-modal__lead">
          对象是「{{ reviewTitle(noteDialog.item) }}」，
          来自 {{ noteDialog.item.author.displayName }}。
        </p>
        <p class="adm-modal__note">
          这段话会显示在作者的词库面板上（点状态徽章就能看到）。
          {{ noteRequired ? '强制下架必须写明原因。' : '留空则只显示「未通过」，作者需要自己猜。' }}
        </p>
        <textarea
          v-model="noteText"
          class="adm-textarea"
          rows="4"
          maxlength="200"
          :placeholder="noteRequired ? '例：部分释义有误，请核对后重新提交' : '例：内容与现有公共词本重复'"
        ></textarea>
        <p class="adm-modal__count">{{ noteText.length }} / 200</p>
        <div class="adm-modal__ops">
          <button type="button" class="adm-btn adm-btn--ghost" @click="closeNote"><T>取消</T></button>
          <button type="button" class="adm-btn adm-btn--danger" @click="submitNote"><T>确认</T></button>
        </div>
      </div>
    </div>

    <!-- 操作反馈 -->
    <Transition name="adm-toast">
      <div v-if="toast" class="adm-toast" :class="'adm-toast--' + toast.kind">{{ toast.text }}</div>
    </Transition>
  </div>
</template>

<style scoped>
/* 布局：左边固定宽导航，右边独占剩余空间、内部自己滚。
   App.vue 的 main 是 h-screen + overflow-hidden，所以这里用 height:100% 撑满即可。 */
.adm {
  display: flex;
  gap: 1rem;
  height: 100%;
  min-height: 0;
}

/* ── 左侧导航 ─────────────────────────────────────────────── */
.adm-nav {
  flex: none;
  width: 13.5rem;
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  padding: 1rem 0.9rem;
  background: rgb(255 255 255 / 0.9);
  border: 2px solid #e8eef5;
  border-radius: 22px;
  box-shadow: 0 8px 26px rgb(31 58 95 / 0.07);
  min-height: 0;
  overflow-y: auto;
}
.adm-nav__back {
  flex: none;
  font-size: 0.8rem;
  color: #6b7a8c;
  text-decoration: none;
  padding: 0.25rem 0;
}
.adm-nav__back:hover {
  color: #3f8f02;
}
.adm-nav__me {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.6rem 0.5rem;
  background: #f6f9fc;
  border: 1px solid #e8eef5;
  border-radius: 14px;
}
.adm-nav__me-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.35;
}
.adm-nav__me-text b {
  font-size: 0.85rem;
  color: #24313f;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.adm-nav__me-text i {
  font-style: normal;
  font-size: 0.68rem;
  color: #3f8f02;
  letter-spacing: 0.08em;
}
.adm-nav__list {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.adm-nav__item {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.05rem;
  padding: 0.55rem 0.7rem;
  border: 2px solid transparent;
  border-radius: 14px;
  background: transparent;
  cursor: pointer;
  text-align: left;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.adm-nav__item:hover {
  background: #f4f8fc;
}
.adm-nav__item.is-active {
  background: #f0fbe4;
  border-color: #b6ea86;
}
.adm-nav__zh {
  font-size: 0.88rem;
  color: #33465c;
}
.adm-nav__item.is-active .adm-nav__zh {
  color: #3f8f02;
}
.adm-nav__en {
  font-size: 0.62rem;
  letter-spacing: 0.14em;
  color: #93a2b3;
}
.adm-nav__lang {
  align-self: flex-start;
  margin: 0.2rem 0 0.1rem;
}

.adm-nav__note {
  margin-top: auto;
  font-size: 0.7rem;
  line-height: 1.6;
  color: #93a2b3;
}
/* 待审红点 */
.adm-badge {
  position: absolute;
  top: 0.35rem;
  right: 0.45rem;
  min-width: 1.1rem;
  padding: 0 0.3rem;
  border-radius: 999px;
  background: #ff7a45;
  color: #fff;
  font-size: 0.66rem;
  font-style: normal;
  line-height: 1.1rem;
  text-align: center;
}
.adm-badge--inline {
  position: static;
  margin-left: 0.3rem;
  vertical-align: middle;
}

/* ── 右侧内容区 ───────────────────────────────────────────── */
.adm-main {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  padding: 1.1rem 1.3rem 1.3rem;
  background: rgb(255 255 255 / 0.9);
  border: 2px solid #e8eef5;
  border-radius: 22px;
  box-shadow: 0 8px 26px rgb(31 58 95 / 0.07);
  overflow-y: auto;
}
.adm-head {
  display: flex;
  align-items: baseline;
  gap: 0.6rem;
  flex-wrap: wrap;
}
.adm-head__title {
  margin: 0;
  font-size: 1.15rem;
  color: #24313f;
}
.adm-head__en {
  font-size: 0.68rem;
  letter-spacing: 0.16em;
  color: #93a2b3;
}
.adm-head > .adm-btn {
  margin-left: auto;
}
.adm-sub {
  margin: 0;
  font-size: 0.92rem;
  color: #24313f;
}
.adm-lead {
  margin: 0;
  font-size: 0.78rem;
  line-height: 1.7;
  color: #6b7a8c;
}
.adm-lead b {
  color: #4b5b6b;
}
.adm-empty {
  padding: 2rem 0;
  text-align: center;
  font-size: 0.82rem;
  color: #93a2b3;
}

/* ── 按钮 ─────────────────────────────────────────────────── */
.adm-btn {
  padding: 0.42rem 0.85rem;
  border: 2px solid #dfe6ee;
  border-radius: 12px;
  background: #fff;
  color: #4b5b6b;
  font-size: 0.78rem;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, transform 0.08s ease;
}
.adm-btn:hover:not(:disabled) {
  border-color: #c9d6e3;
  background: #f6f9fc;
}
/* 禁用态要看得出来：原来只是不能点，样子和可点的一模一样
   （「收回」对非会员、刷新按钮加载中，都靠这个区分） */
.adm-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}
.adm-btn:active:not(:disabled) {
  transform: translateY(2px);
}
.adm-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.adm-btn--primary {
  background: #58cc02;
  border-color: #58cc02;
  color: #fff;
  box-shadow: 0 2px 0 #46a302;
}
.adm-btn--primary:hover:not(:disabled) {
  background: #63d90a;
  border-color: #63d90a;
}
.adm-btn--danger {
  color: #b3261e;
  border-color: #f0c2be;
}
.adm-btn--danger:hover:not(:disabled) {
  background: #fdf3f2;
  border-color: #e39a94;
}
.adm-btn--ghost {
  color: #6b7a8c;
}
.adm-btn--small {
  padding: 0.28rem 0.6rem;
  font-size: 0.72rem;
  border-radius: 10px;
}

/* 表格里的「授权 / 收回」并排，窄屏换行不挤成一坨 */
.adm-row-actions {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}

/* ── 概览：数字卡 ─────────────────────────────────────────── */
.adm-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
  gap: 0.8rem;
}
.adm-stat {
  padding: 0.85rem 1rem;
  background: #f6f9fc;
  border: 1px solid #e8eef5;
  border-left: 4px solid #c9d6e3;
  border-radius: 14px;
}
.adm-stat__label {
  margin: 0;
  font-size: 0.74rem;
  color: #6b7a8c;
}
.adm-stat__value {
  margin: 0.15rem 0 0.2rem;
  font-size: 1.55rem;
  line-height: 1.1;
  color: #24313f;
}
.adm-stat__hint {
  margin: 0;
  font-size: 0.7rem;
  color: #93a2b3;
}
.adm-stat--blue { border-left-color: #1cb0f6; }
.adm-stat--purple { border-left-color: #ce82ff; }
.adm-stat--green { border-left-color: #58cc02; }
.adm-stat--cyan { border-left-color: #2ec4b6; }
.adm-stat--warn { border-left-color: #ff9600; }
.adm-stat--gray { border-left-color: #c9d6e3; }

/* ── 概览：趋势柱 ─────────────────────────────────────────── */
.adm-trend {
  padding: 0.9rem 1rem 1rem;
  background: #f6f9fc;
  border: 1px solid #e8eef5;
  border-radius: 16px;
}
.adm-trend__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
  margin-bottom: 0.8rem;
}
.adm-trend__legend {
  font-size: 0.68rem;
  color: #93a2b3;
}
.adm-dot {
  display: inline-block;
  width: 0.5rem;
  height: 0.5rem;
  margin: 0 0.25rem 0 0.7rem;
  border-radius: 2px;
  vertical-align: middle;
}
.adm-dot--cyan { background: #1cb0f6; }
.adm-dot--green { background: #58cc02; }
.adm-bars {
  display: flex;
  align-items: flex-end;
  gap: 0.6rem;
  height: 9rem;
}
.adm-bar {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  height: 100%;
}
/* 柱槽占满剩余高度，柱子贴在底部往上长 */
.adm-bar__slot {
  flex: 1 1 auto;
  width: 100%;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: 3px;
  min-height: 0;
}
.adm-bar__fill {
  width: 38%;
  min-height: 2px;
  border-radius: 4px 4px 0 0;
  transition: height 0.25s ease;
}
.adm-bar__fill--cyan { background: #1cb0f6; }
.adm-bar__fill--green { background: #58cc02; }
.adm-bar__label {
  flex: none;
  padding-top: 0.35rem;
  font-size: 0.66rem;
  color: #93a2b3;
}

/* ── 概览：快捷入口 ───────────────────────────────────────── */
.adm-quick {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: 0.8rem;
}
.adm-quick__card {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding: 0.8rem 0.9rem;
  background: #fff;
  border: 2px solid #e8eef5;
  border-radius: 14px;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.adm-quick__card:hover {
  border-color: #b6ea86;
  background: #f8fdef;
}
.adm-quick__card b {
  font-size: 0.85rem;
  color: #24313f;
}
.adm-quick__card span {
  font-size: 0.72rem;
  color: #6b7a8c;
}

/* ── 审核板块 ─────────────────────────────────────────────── */
.adm-tabs {
  display: flex;
  gap: 0.4rem;
  flex-wrap: wrap;
}
.adm-tab {
  padding: 0.38rem 0.8rem;
  border: 2px solid #e8eef5;
  border-radius: 999px;
  background: #fff;
  color: #6b7a8c;
  font-size: 0.78rem;
  cursor: pointer;
}
.adm-tab:hover {
  background: #f6f9fc;
}
.adm-tab.is-active {
  background: #f0fbe4;
  border-color: #b6ea86;
  color: #3f8f02;
}
.adm-review {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
}
.adm-review__item {
  padding: 0.9rem 1rem;
  background: #f6f9fc;
  border: 1px solid #e8eef5;
  border-radius: 16px;
}
.adm-review__head {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  flex-wrap: wrap;
}
.adm-review__who {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.45;
}
.adm-review__name {
  font-size: 0.94rem;
  color: #24313f;
}
.adm-kind {
  flex: none;
  padding: 0.02rem 0.4rem;
  border-radius: 6px;
  background: #eef2f7;
  border: 1px solid #e2e9f0;
  font-size: 0.62rem;
  color: #5b6b7b;
  white-space: nowrap;
}
.adm-review__meta {
  font-size: 0.72rem;
  color: #6b7a8c;
}
.adm-review__head > .adm-tag {
  margin-left: auto;
}
.adm-review__desc {
  margin: 0.4rem 0 0;
  font-size: 0.78rem;
  color: #6b7a8c;
}
.adm-preview {
  list-style: none;
  margin: 0.5rem 0 0;
  padding: 0 0 0 0.7rem;
  border-left: 2px solid #dfe6ee;
  display: flex;
  flex-direction: column;
  gap: 0.22rem;
}
.adm-preview li {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.45rem;
  font-size: 0.78rem;
  color: #33465c;
}
.adm-preview__text {
  font-size: 0.9rem;
}
.adm-preview__phon {
  color: #3f8f02;
}
.adm-preview__meaning {
  color: #4b5b6b;
}
.adm-preview__note {
  color: #8a5a00;
  font-size: 0.72rem;
}
.adm-preview__empty {
  margin: 0.4rem 0 0;
  font-size: 0.74rem;
  color: #93a2b3;
}
.adm-review__reason {
  margin: 0.5rem 0 0;
  padding: 0.4rem 0.6rem;
  background: #fdf3f2;
  border: 1px solid #f0c2be;
  border-radius: 10px;
  font-size: 0.74rem;
  color: #b3261e;
}
.adm-review__time {
  margin: 0.45rem 0 0;
  font-size: 0.7rem;
  color: #93a2b3;
}
.adm-review__ops {
  display: flex;
  gap: 0.45rem;
  flex-wrap: wrap;
  padding-top: 0.6rem;
}

/* ── 筛选栏 / 表格（用户与词本共用）───────────────────────── */
.adm-filters {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.adm-input,
.adm-select {
  padding: 0.42rem 0.7rem;
  border: 2px solid #dfe6ee;
  border-radius: 12px;
  background: #fff;
  color: #33465c;
  font-size: 0.78rem;
}
.adm-input {
  flex: 1 1 14rem;
  min-width: 0;
}
.adm-input:focus,
.adm-select:focus {
  outline: none;
  border-color: #b6ea86;
}
.adm-table-wrap {
  overflow-x: auto;
  border: 1px solid #e8eef5;
  border-radius: 14px;
}

/* .adm-main 是"flex 列 + overflow-y:auto"。flex 子项默认可压缩，
   内容一多表格就被挤成一条、自己长出滚动条（会员页两张表更明显）。
   禁掉压缩，滚动统一交给 .adm-main 一层。 */
.adm-main > * {
  flex-shrink: 0;
}
.adm-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.8rem;
}
.adm-table th,
.adm-table td {
  padding: 0.6rem 0.75rem;
  text-align: left;
  border-bottom: 1px solid #eef2f7;
  white-space: nowrap;
}
.adm-table th {
  position: sticky;
  top: 0;
  background: #f6f9fc;
  color: #6b7a8c;
  font-weight: 400;
  font-size: 0.72rem;
}
.adm-table tbody tr:last-child td {
  border-bottom: 0;
}
.adm-table tbody tr:hover {
  background: #f8fbfe;
}
.adm-table .is-num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.adm-cell-user {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.adm-cell-user__text {
  display: flex;
  flex-direction: column;
  line-height: 1.35;
  min-width: 0;
}
.adm-cell-user__text b {
  font-size: 0.8rem;
  color: #24313f;
}
.adm-cell-user__text i {
  font-style: normal;
  font-size: 0.68rem;
  color: #93a2b3;
}
.adm-book-name {
  display: block;
  font-size: 0.82rem;
  color: #24313f;
  max-width: 18rem;
  overflow: hidden;
  text-overflow: ellipsis;
}
.adm-book-sub {
  display: block;
  font-size: 0.68rem;
  color: #93a2b3;
}

/* ── 表单卡（支持板块：文案 / 收款码 / 鸣谢）─────────────── */
.adm-card {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding: 0.9rem 1rem 1rem;
  background: #f6f9fc;
  border: 1px solid #e8eef5;
  border-radius: 16px;
}
/* 功能开关：左边说明、右边拨动，窄屏自动换行 */
.adm-switch {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.8rem;
}
.adm-switch__text {
  flex: 1 1 18rem;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}
.adm-switch__text .adm-sub {
  margin: 0;
}
.adm-switch__ctrl {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.35rem 0.7rem;
  background: #fff;
  border: 1px solid #dbe6f2;
  border-radius: 999px;
  font-size: 0.78rem;
  color: #3c3c3c;
  cursor: pointer;
  white-space: nowrap;
}
.adm-switch__ctrl input {
  width: 1rem;
  height: 1rem;
  accent-color: #58cc02;
  cursor: pointer;
}
.adm-switch__ctrl input:disabled {
  cursor: progress;
}
.adm-field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  min-width: 0;
}
/* .adm-input 自带 flex: 1 1 14rem（给横向筛选栏用的），
   放进纵向的 .adm-field 会沿高度方向拉伸 —— 单行输入框被撑成一整块。这里收回弹性 */
.adm-field .adm-input {
  flex: none;
  width: 100%;
}
.adm-field__label {
  margin: 0;
  font-size: 0.72rem;
  color: #6b7a8c;
}
.adm-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: 0.65rem;
}
.adm-hint {
  font-size: 0.7rem;
  font-weight: 400;
  color: #93a2b3;
}
.adm-input--short {
  flex: 0 0 8rem;
}
.adm-qr-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
  gap: 0.8rem;
}
.adm-qr {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.7rem;
  background: #fff;
  border: 1px solid #e8eef5;
  border-radius: 14px;
}
.adm-qr__box {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 9rem;
  background: #f6f9fc;
  border: 1px dashed #dfe6ee;
  border-radius: 10px;
  overflow: hidden;
}
.adm-qr__box img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
.adm-qr__empty {
  margin: 0;
  height: 9rem;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #f6f9fc;
  border: 1px dashed #dfe6ee;
  border-radius: 10px;
  font-size: 0.74rem;
  color: #93a2b3;
}
.adm-qr__ops {
  display: flex;
  gap: 0.4rem;
  flex-wrap: wrap;
}
/* label 当按钮用（内置 file input 被 hidden），得自己摆正 */
.adm-qr__ops .adm-btn {
  display: inline-flex;
  align-items: center;
}
.adm-save-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.8rem;
  flex-wrap: wrap;
  padding-top: 0.2rem;
}
.adm-ops-cell {
  display: flex;
  gap: 0.35rem;
  align-items: center;
}

/* ── 反馈卡片 ─────────────────────────────────────────────── */
.adm-fb__body {
  margin: 0.55rem 0 0;
  font-size: 0.82rem;
  line-height: 1.75;
  color: #33465c;
  white-space: pre-wrap;
  word-break: break-word;
}
.adm-fb__contact {
  margin: 0.4rem 0 0;
  font-size: 0.72rem;
  color: #6b7a8c;
}
.adm-fb__reply {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  margin: 0.55rem 0 0;
  padding: 0.5rem 0.7rem;
  background: #f0fbe4;
  border: 1px solid #b6ea86;
  border-radius: 10px;
  font-size: 0.78rem;
  color: #33465c;
  white-space: pre-wrap;
  word-break: break-word;
}
.adm-fb__reply b {
  font-size: 0.7rem;
  color: #3f8f02;
}
.adm-fb__reply i {
  font-style: normal;
  font-size: 0.68rem;
  color: #7f9a6a;
}

/* ── 状态徽章（和前台「词库」面板同一套配色）────────────── */
.adm-tag {
  flex: none;
  padding: 0.1rem 0.5rem;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 0.7rem;
  white-space: nowrap;
}
.adm-tag--good {
  background: #f0fbe4;
  border-color: #b6ea86;
  color: #3f8f02;
}
.adm-tag--warn {
  background: #fff7e6;
  border-color: #ffd98a;
  color: #8a5a00;
}
.adm-tag--bad {
  background: #fdf3f2;
  border-color: #f0c2be;
  color: #b3261e;
}
.adm-tag--info {
  background: #eef6fe;
  border-color: #bcdcf8;
  color: #1a6ba8;
}
.adm-tag--muted {
  background: #f2f5f8;
  border-color: #e2e8ef;
  color: #6b7a8c;
}

/* ── 弹窗（沿用全局 [class$="-mask"] 的毛玻璃遮罩）────────── */
.adm-mask {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1.5rem;
  /* 原来只有定位、没有底色，弹窗浮在内容上像"贴纸"；
     加一层浅灰蓝把背后的表格压下去，弹窗才有层级 */
  background: rgb(24 45 78 / 0.28);
  backdrop-filter: blur(2px);
}
.adm-modal {
  width: min(30rem, 100%);
  padding: 1.2rem 1.3rem 1.3rem;
  background: rgb(255 255 255 / 0.98);
  border: 1px solid rgb(255 255 255 / 0.9);
  border-radius: 20px;
  box-shadow: 0 24px 60px rgb(24 45 78 / 0.18);
}
.adm-modal__title {
  margin: 0;
  font-size: 1rem;
  color: #24313f;
}
.adm-modal__lead {
  margin: 0.5rem 0 0;
  font-size: 0.8rem;
  color: #4b5b6b;
}
.adm-modal__note {
  margin: 0.4rem 0 0.6rem;
  font-size: 0.72rem;
  line-height: 1.7;
  color: #93a2b3;
}
.adm-textarea {
  width: 100%;
  padding: 0.6rem 0.7rem;
  border: 2px solid #dfe6ee;
  border-radius: 12px;
  background: #fff;
  color: #33465c;
  font-size: 0.8rem;
  line-height: 1.6;
  resize: vertical;
  box-sizing: border-box;
}
.adm-textarea:focus {
  outline: none;
  border-color: #b6ea86;
}
.adm-modal__count {
  margin: 0.3rem 0 0;
  text-align: right;
  font-size: 0.68rem;
  color: #93a2b3;
}
.adm-modal__ops {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  padding-top: 0.8rem;
}

/* ── toast ────────────────────────────────────────────────── */
.adm-toast {
  position: fixed;
  left: 50%;
  bottom: 2.2rem;
  z-index: 80;
  transform: translateX(-50%);
  padding: 0.6rem 1.1rem;
  border-radius: 14px;
  background: #24313f;
  color: #fff;
  font-size: 0.8rem;
  box-shadow: 0 10px 30px rgb(24 45 78 / 0.25);
}
.adm-toast--ok { background: #3f8f02; }
.adm-toast--warn { background: #b05a00; }
.adm-toast--err { background: #b3261e; }
.adm-toast-enter-active,
.adm-toast-leave-active {
  transition: opacity 0.22s ease, transform 0.22s ease;
}
.adm-toast-enter-from,
.adm-toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 0.6rem);
}

/* 窄屏：导航横过来，避免正文被挤没 */
@media (max-width: 860px) {
  .adm {
    flex-direction: column;
  }
  .adm-nav {
    width: 100%;
    flex-direction: row;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  .adm-nav__list {
    flex-direction: row;
    flex-wrap: wrap;
    flex: 1 1 auto;
  }
  .adm-nav__item {
    flex-direction: row;
    align-items: baseline;
    gap: 0.35rem;
  }
  .adm-nav__note {
    display: none;
  }
}
/* ── 会员 / 笔记本管理（P4.26）────────────────────────────── */
.adm-sub--gap {
  margin-top: 1.6rem;
}
/* 数字输入框（数量 / 每码可用）：别让它抢满整行 */
.adm-input--num {
  flex: 0 0 6.5rem;
}
.adm-nb-source {
  max-width: 11rem;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 0.74rem;
  color: #6b7a8c;
}
/* 刚生成的一批码：等宽、可整段选中复制 */
.adm-codes-fresh {
  margin: 0.7rem 0 0;
  padding: 0.7rem 0.9rem;
  border-radius: 12px;
  background: #f4fbf0;
  border: 1px dashed #b6ea86;
  color: #2f5d18;
  font-size: 0.78rem;
  line-height: 1.8;
  white-space: pre-wrap;
  user-select: all;
}
.adm-code {
  padding: 0.1rem 0.4rem;
  border-radius: 6px;
  background: #f2f6fa;
  color: #33465c;
  font-size: 0.76rem;
  letter-spacing: 0.03em;
}
.adm-ops {
  display: flex;
  gap: 0.3rem;
  white-space: nowrap;
}
.adm-modal--wide {
  width: min(44rem, 100%);
  max-height: min(36rem, 84vh);
  overflow-y: auto;
}
.adm-nb-pages {
  margin: 0.2rem 0 0;
  padding: 0;
  list-style: none;
  border: 1px solid #e8eef5;
  border-radius: 12px;
}
.adm-nb-pages li {
  display: flex;
  justify-content: space-between;
  gap: 0.8rem;
  padding: 0.5rem 0.8rem;
  font-size: 0.78rem;
  color: #4b5b6b;
  border-bottom: 1px solid #f0f4f9;
}
.adm-nb-pages li:last-child {
  border-bottom: none;
}
.adm-nb-pages li b {
  font-weight: 600;
  color: #24313f;
}
.adm-nb-pages li span {
  color: #93a2b3;
  white-space: nowrap;
}
.adm-nb-pages__empty {
  justify-content: center;
  color: #93a2b3;
}
.adm-nb-assets {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin-top: 0.7rem;
}
.adm-nb-asset {
  padding: 0.22rem 0.55rem;
  border-radius: 8px;
  background: #f2f6fa;
  font-size: 0.72rem;
  color: #4b5b6b;
}
</style>
