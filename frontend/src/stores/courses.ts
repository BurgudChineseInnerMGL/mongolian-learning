/**
 * 云端课程（P4.31）—— 我的课程列表 + 本机⇄云端同步动作。
 *
 * 规则（见 课程公开设计.md §3.2）：
 *   · 上云 / 拉取都是**整份覆盖**，不做字段级合并；
 *   · 带 baseRevision 的乐观锁，不符就是 409，前端让人选一边；
 *   · 谁都没改就静默对齐，不打扰。
 *
 * 这个 store 只管"云端那份"，本机那份仍是 utils/textbookLocal.ts 的 textbooks ——
 * 学习只读本机，同步只是搬运。
 */
import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import * as api from '@/api/courses'
import { ApiError } from '@/api/client'
import {
  applyRemoteBook,
  attachCloud,
  duplicateLocal,
  markCloudSynced,
  markDirty,
  progressOf,
  replaceProgress,
  textbooks,
  type Textbook,
} from '@/utils/textbookLocal'
import { useUserStore } from '@/stores/user'
import type { BookVisibility, CourseBook, CoursePayload } from '@/types'

const msg = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback)

/** 送上去的 payload：只留课程内容，别把本机的 cloudId / dirty 也传到云端 */
export function payloadOf(b: Textbook): CoursePayload {
  return {
    id: b.id,
    title: b.title,
    titleMn: b.titleMn,
    stage: b.stage,
    volumeNo: b.volumeNo,
    description: b.description,
    units: JSON.parse(JSON.stringify(b.units)),
  } as CoursePayload
}

export type PushResult =
  | { ok: true; created?: boolean }
  | { ok: false; reason: 'conflict'; message: string }

export const useCoursesStore = defineStore('courses', () => {
  const books = ref<CourseBook[]>([])
  const quota = ref({ max: 25, used: 0 })
  const loading = ref(false)
  const busy = ref(false)
  const error = ref('')

  /** 冲突弹窗的数据：本机这册 + 云端那一册 */
  const conflict = ref<{ local: Textbook; remote: CourseBook } | null>(null)

  const official = computed(() => books.value.filter((b) => b.isSystem))
  const mine = computed(() => books.value.filter((b) => !b.isSystem))
  const cloudLeft = computed(() => Math.max(0, quota.value.max - quota.value.used))

  async function load() {
    loading.value = true
    error.value = ''
    try {
      const res = await api.listCourses()
      books.value = res.items
      quota.value = res.quota
    } catch (err) {
      error.value = msg(err, '拉取云端课程失败')
    } finally {
      loading.value = false
    }
  }

  const bookOf = (local: Textbook) =>
    local.cloudId ? books.value.find((b) => b.id === local.cloudId) ?? null : null

  /** 上云：没关联就新建，关联了就整份覆盖（带乐观锁） */
  async function push(local: Textbook): Promise<PushResult> {
    busy.value = true
    try {
      if (!local.cloudId) {
        const res = await api.createCourse(payloadOf(local))
        attachCloud(local.id, { id: res.book.id, revision: res.book.revision })
        await load()
        return { ok: true, created: true }
      }
      const base = local.syncedRevision ?? local.cloudRevision ?? 1
      try {
        const res = await api.updateCourse(local.cloudId, { baseRevision: base, payload: payloadOf(local) })
        markCloudSynced(local.id, res.book.revision)
        await load()
        return { ok: true }
      } catch (err) {
        if (err instanceof ApiError && err.code === 'REVISION_CONFLICT') {
          await load()
          const remote = books.value.find((b) => b.id === local.cloudId)
          if (remote) conflict.value = { local, remote }
          return { ok: false, reason: 'conflict', message: err.message }
        }
        throw err
      }
    } finally {
      busy.value = false
    }
  }

  /** 冲突 → 用本机覆盖：先读云端当前 revision 当 base，再整份覆盖 */
  async function forcePush() {
    const pair = conflict.value
    if (!pair?.local.cloudId) return { ok: false as const }
    busy.value = true
    try {
      const fresh = await api.getCourse(pair.local.cloudId)
      const res = await api.updateCourse(pair.local.cloudId, {
        baseRevision: fresh.book.revision,
        payload: payloadOf(pair.local),
      })
      markCloudSynced(pair.local.id, res.book.revision)
      pair.local.dirty = false
      conflict.value = null
      await load()
      return { ok: true as const }
    } finally {
      busy.value = false
    }
  }

  /** 拉取：整份覆盖本机（调用方负责先确认） */
  async function pull(local: Textbook) {
    if (!local.cloudId) return { ok: false as const }
    const res = await api.getCourse(local.cloudId)
    applyRemoteBook(res.payload, { id: res.book.id, revision: res.book.revision })
    conflict.value = null
    return { ok: true as const, book: res.book }
  }

  /** 冲突 → 用云端覆盖本机 */
  async function takeRemote() {
    const pair = conflict.value
    if (!pair) return { ok: false as const }
    const res = await pull(pair.local)
    return res
  }

  /** 把云端一册拉到本机（"我的课程"里云端有、本机没有时用） */
  async function download(cloudId: number) {
    const res = await api.getCourse(cloudId)
    const local = applyRemoteBook(res.payload, { id: res.book.id, revision: res.book.revision })
    return local
  }

  async function publish(cloudId: number, visibility: BookVisibility) {
    const res = await api.publishCourse(cloudId, visibility)
    mergeBook(res.book)
    return res.book
  }

  async function share(cloudId: number) {
    const res = await api.ensureCourseShareCode(cloudId)
    const b = books.value.find((x) => x.id === cloudId)
    if (b) b.shareCode = res.shareCode
    return res.shareCode
  }

  async function resetShare(cloudId: number) {
    const res = await api.resetCourseShareCode(cloudId)
    const b = books.value.find((x) => x.id === cloudId)
    if (b) b.shareCode = res.shareCode
    return res.shareCode
  }

  async function remove(cloudId: number) {
    await api.deleteCourse(cloudId)
    books.value = books.value.filter((b) => b.id !== cloudId)
  }

  function mergeBook(book: CourseBook) {
    books.value = books.value.map((b) => (b.id === book.id ? { ...b, ...book } : b))
  }

  /**
   * 收藏后把服务端返回的 payload 落本机（一次动作两边到位）。
   * 服务端已经建好云端副本，这里只需要挂成本机的"收藏来的课"。
   */
  function adoptFavorite(payload: CoursePayload, cloud: { id: number; revision: number }, sourceId: number) {
    const local = applyRemoteBook(payload, cloud)
    local.source = 'favorite'
    local.favOf = sourceId
    markDirty()
    return local
  }

  /** 本机有哪些册已经上过云（给面板做"云端未下载"提示） */
  const localCloudIds = computed(() => new Set(textbooks.filter((b) => b.cloudId).map((b) => b.cloudId)))

  /* ── 学习进度上云（P3）────────────────────────────────────────
     进度和内容分开走（后端 course_progress），所以这里只搬进度，不碰 revision。
     调用方负责决定时机：打开一册时拉一次，勾完一课防抖推一次。 */

  async function pullProgress(local: Textbook) {
    if (!local.cloudId) return { ok: false as const }
    const res = await api.getCourseProgress(local.cloudId)
    /* 云端是空的（这台设备第一次登录）就别把本机的清掉 */
    if (!res.done.length && progressOf(local).done.length) {
      void pushProgress(local).catch(() => {})
      return { ok: false as const }
    }
    replaceProgress(local, res.done, res.updatedAt)
    return { ok: true as const }
  }

  async function pushProgress(local: Textbook) {
    if (!local.cloudId) return { ok: false as const }
    const res = await api.saveCourseProgress(local.cloudId, progressOf(local).done)
    replaceProgress(local, res.done, res.updatedAt)
    return { ok: true as const }
  }

  /* ── 自动同步（P3，默认关）────────────────────────────────────
     关的时候：一切手动，角标提示"待上云"。
     开的时候：改动停手 2.5 秒就把改过的那几册推上去；冲突了照样停手让人选，
     不替用户决定。默认关是因为这门课的编辑器是"边写边存"，
     自动推送会把每一次敲键盘变成一个 revision。 */
  const AUTO_KEY = 'mw.course.autosync.v1'
  const autoSync = ref(false)
  try {
    autoSync.value = localStorage.getItem(AUTO_KEY) === '1'
  } catch {
    /* 隐私模式：本次会话默认关 */
  }

  function setAutoSync(on: boolean) {
    autoSync.value = on
    try {
      localStorage.setItem(AUTO_KEY, on ? '1' : '0')
    } catch {
      /* 忽略 */
    }
  }

  const user = useUserStore()
  let autoTimer: ReturnType<typeof setTimeout> | null = null

  function scheduleAutoPush() {
    if (!autoSync.value || !user.isLoggedIn) return
    if (autoTimer) clearTimeout(autoTimer)
    autoTimer = setTimeout(() => {
      autoTimer = null
      void runAutoPush()
    }, 2500)
  }

  async function runAutoPush() {
    if (busy.value || conflict.value) return
    for (const b of textbooks) {
      if (!b.cloudId || !b.dirty) continue
      if (busy.value || conflict.value) return
      try {
        await push(b)
      } catch {
        /* 网络抖一下就算了：角标还写着"待上云"，用户手动点也是一样的 */
        return
      }
    }
  }

  watch(textbooks, scheduleAutoPush, { deep: true })

  /**
   * 冲突「两边都留」：本机这份改名另存（不带 cloudId），原册留给云端版本。
   * 冲突弹窗里选它 = 什么都不丢，之后想合并自己比对两册。
   */
  function keepBoth(local: Textbook) {
    const copy = duplicateLocal(local.id)
    if (conflict.value) conflict.value = null
    return copy
  }

  return {
    books,
    quota,
    loading,
    busy,
    error,
    conflict,
    official,
    mine,
    cloudLeft,
    localCloudIds,
    load,
    bookOf,
    push,
    forcePush,
    pull,
    takeRemote,
    download,
    publish,
    share,
    resetShare,
    remove,
    adoptFavorite,
    pullProgress,
    pushProgress,
    autoSync,
    setAutoSync,
    keepBoth,
  }
})
