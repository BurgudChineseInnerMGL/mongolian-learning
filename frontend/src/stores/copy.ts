/**
 * 页面蒙文文案 store（P4.29）。
 *
 * 三层数据，优先级从高到低：
 *   1. 本地草稿（utils/copyDraft.ts，改了立刻生效、只在本机）
 *   2. 线上文案（/api/copy/catalog、/api/copy/slots，站主审过稿后的值）
 *   3. 组件里的内置默认值（插槽传进来的 fallback，接口挂了也能显示）
 *
 * 校对台、首屏粒子字、导出、投稿都读这里，避免各写一套"取哪个值"的逻辑。
 */
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import {
  copyCatalog,
  copySlots,
  myCopySubmissions,
  submitCopy,
  type CopyItem,
  type CopySlot,
  type CopySubmission,
} from '@/api/copy'
import { draft, draftKey, getDraft, replaceDraft, setDraft } from '@/utils/copyDraft'

/** 下载文本：Blob + a[download]，不用后端参与，也不依赖任何库 */
function download(filename: string, text: string, mime: string) {
  const blob = new Blob([text], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  // 立刻 revoke 在部分浏览器里会把下载掐断，给一拍再释放
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

function stamp() {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

export const useCopyStore = defineStore('copy', () => {
  const slots = ref<CopySlot[]>([])
  const items = ref<CopyItem[]>([])
  const areas = ref<{ area: string; total: number }[]>([])
  const version = ref('')
  const limits = ref({ maxItems: 300, maxText: 600, daily: 5 })

  const loadingCatalog = ref(false)
  const loadingSlots = ref(false)
  const error = ref('')

  let slotsAt = 0
  let catalogAt = 0

  /** 首屏用：只拉三条大字。失败静默（用组件里的默认值） */
  async function loadSlots(force = false) {
    if (loadingSlots.value) return
    if (!force && slotsAt && Date.now() - slotsAt < 5 * 60 * 1000) return
    loadingSlots.value = true
    try {
      const res = await copySlots()
      slots.value = res.slots ?? []
      slotsAt = Date.now()
    } catch {
      /* 接口挂了就继续用内置默认值，首页不能因此打不开 */
    } finally {
      loadingSlots.value = false
    }
  }

  /** 校对台用：整张清单 */
  async function loadCatalog(force = false) {
    if (loadingCatalog.value) return
    if (!force && catalogAt && Date.now() - catalogAt < 60 * 1000) return
    loadingCatalog.value = true
    error.value = ''
    try {
      const res = await copyCatalog()
      items.value = res.items ?? []
      areas.value = res.areas ?? []
      version.value = res.version ?? ''
      if (res.limits) limits.value = res.limits
      catalogAt = Date.now()
    } catch (err) {
      error.value = err instanceof Error ? err.message : '拉取文案失败'
    } finally {
      loadingCatalog.value = false
    }
  }

  /** 页面大字：草稿 → 线上 → 内置默认 */
  function slotText(slot: string, fallback: string): string {
    const own = getDraft('slot', slot)
    if (own && own.trim()) return own
    const hit = slots.value.find((s) => s.slot === slot)
    return hit?.mn?.trim() ? hit.mn : fallback
  }

  /** 某一条当前"应该是什么"（草稿优先，没草稿就是线上值） */
  function valueOf(item: CopyItem): string {
    return getDraft(item.kind, item.key) ?? item.mn
  }

  function isDirty(item: CopyItem): boolean {
    const own = getDraft(item.kind, item.key)
    return own !== undefined && own.trim() !== item.mn.trim()
  }

  /** 真正会提交的那些（有草稿、非空、和线上不一样） */
  const changed = computed(() => items.value.filter((it) => isDirty(it)))

  const changedCount = computed(() => changed.value.length)

  function areaDirty(area: string): number {
    return changed.value.filter((it) => it.area === area).length
  }

  function edit(item: CopyItem, text: string) {
    setDraft(item.kind, item.key, text)
  }

  function reset(item: CopyItem) {
    setDraft(item.kind, item.key, null)
  }

  /** 导出 JSON：只导改过的（给程序读，也是投稿的离线备份） */
  function exportJson(): number {
    const rows = changed.value
    if (!rows.length) return 0
    const payload = {
      kind: 'mongolian-copy',
      version: 1,
      locale: 'mn',
      exportedAt: new Date().toISOString(),
      baseVersion: version.value,
      count: rows.length,
      items: rows.map((it) => ({
        kind: it.kind,
        key: it.key,
        area: it.area,
        zh: it.zh,
        from: it.mn,
        to: valueOf(it),
      })),
    }
    download(`mongolian-copy-${stamp()}.json`, JSON.stringify(payload, null, 2), 'application/json')
    return rows.length
  }

  /**
   * 导出纯文本：给"不看代码的人"用 —— 交稿、贴进 Word 都行。
   * 按区域分组，一条一段，原文在上、蒙文在下，词界已是 U+202F。
   */
  function exportText(): number {
    const rows = changed.value
    if (!rows.length) return 0
    const groups = new Map<string, CopyItem[]>()
    for (const it of rows) {
      const list = groups.get(it.area) ?? []
      list.push(it)
      groups.set(it.area, list)
    }
    const lines: string[] = [
      `# 页面蒙文校对稿（${rows.length} 条）`,
      `# 导出时间：${new Date().toLocaleString('zh-CN')}`,
      '# 说明：每段第一行是原文/位置，第二行是蒙古文；词与词之间是 U+202F，请勿改成普通空格。',
      '',
    ]
    for (const [area, list] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      lines.push(`## ${area}（${list.length}）`, '')
      for (const it of list) {
        lines.push(`【${it.kind === 'slot' ? '页面大字' : '界面小字'}】${it.zh}`)
        const before = it.mn.trim()
        if (before) lines.push(`  原：${before}`)
        lines.push(`  新：${valueOf(it)}`, '')
      }
    }
    download(`mongolian-copy-${stamp()}.txt`, lines.join('\n'), 'text/plain;charset=utf-8')
    return rows.length
  }

  /** 投稿：只交改过的那些 */
  async function submit(note: string) {
    const rows = changed.value
    if (!rows.length) throw new Error('还没有改动，先改几条再投稿')
    if (rows.length > limits.value.maxItems) {
      throw new Error(`一次最多投稿 ${limits.value.maxItems} 条，先挑一部分交`)
    }
    const res = await submitCopy({
      note,
      items: rows.map((it) => ({ kind: it.kind, key: it.key, mn: valueOf(it) })),
    })
    return res.item
  }

  async function mine(): Promise<CopySubmission[]> {
    const res = await myCopySubmissions()
    return res.items ?? []
  }

  /**
   * 导入本地保存的草稿（之前「导出 JSON / 导出 TXT」出来的文件）。
   * 整份替换 —— 导入的是某一次的完整校对状态，和现有草稿混在一起只会得到四不像。
   * 返回条数；格式不对直接抛错，让调用方弹提示。
   */
  function importJson(text: string): number {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error('这不是有效的 JSON 文件')
    }
    const p = parsed as Record<string, unknown>
    if (!p || p.kind !== 'mongolian-copy' || !Array.isArray(p.items)) {
      throw new Error('不是本校对台导出的 JSON（缺少 kind / items）')
    }
    const rows: { kind: 'i18n' | 'slot'; key: string; text: string }[] = []
    for (const raw of p.items as Record<string, unknown>[]) {
      if (!raw || (raw.kind !== 'i18n' && raw.kind !== 'slot')) continue
      const key = String(raw.key ?? '')
      // 导出文件里新值字段叫 to；兼容早期只有 mn 的版本
      const val = typeof raw.to === 'string' ? raw.to : typeof raw.mn === 'string' ? raw.mn : ''
      if (!key || !val.trim()) continue
      rows.push({ kind: raw.kind, key, text: val })
    }
    if (!rows.length) throw new Error('文件里没有可导入的改动')
    return replaceDraft(rows)
  }

  /**
   * 导入纯文本校对稿：认 `【页面大字】/【界面小字】` 标题行 + `新：` 行。
   * 和 exportText 的输出严格对应；其它文本一律拒绝，避免把文章误当草稿。
   */
  function importText(text: string): number {
    const lines = String(text ?? '').split(/\r?\n/)
    const rows: { kind: 'i18n' | 'slot'; key: string; text: string }[] = []
    let kind: 'i18n' | 'slot' | '' = ''
    let key = ''
    for (const line of lines) {
      const head = line.match(/^【(页面大字|界面小字)】(.*)$/)
      if (head) {
        kind = head[1] === '页面大字' ? 'slot' : 'i18n'
        key = head[2]!.trim()
        continue
      }
      const mn = line.match(/^\s*新：(.*)$/)
      if (mn && kind && key) {
        const val = mn[1]!.trim()
        if (val) rows.push({ kind, key, text: val })
        kind = ''
        key = ''
      }
    }
    if (!rows.length) throw new Error('没有找到可导入的校对内容（需要【界面小字/页面大字】和「新：」行）')
    return replaceDraft(rows)
  }

  /** 投稿成功并采纳后，把已交的那几条草稿清掉（否则会一直显示"已改"） */
  function dropDrafts(keys: string[]) {
    for (const k of keys) delete draft[k]
  }

  return {
    slots,
    items,
    areas,
    version,
    limits,
    loadingCatalog,
    loadingSlots,
    error,
    changed,
    changedCount,
    loadSlots,
    loadCatalog,
    slotText,
    valueOf,
    isDirty,
    areaDirty,
    edit,
    reset,
    exportJson,
    exportText,
    importJson,
    importText,
    submit,
    mine,
    dropDrafts,
    draftKey,
  }
})
