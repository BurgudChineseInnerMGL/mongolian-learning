/**
 * 输入方向层（P4.11）：让**所有**文字输入框支持横排 / 竖排切换。
 *
 * 为什么不做成一个 <MnInput> 组件去替换 67 个 <input>：
 *   1) 全站输入框散在 20 多个组件里，一个个换等于把每个表单都重写一遍，
 *      还容易漏（漏掉的那个正好是用户要用的那个）。
 *   2) 输入框的排版只由 CSS 的 writing-mode 决定，和 Vue 组件边界无关 ——
 *      在 DOM 层统一加一个 data 属性就够了，组件一行都不用动。
 *   3) 切换钮要做成"聚焦才出现"的悬浮层，组件内反而不好定位（会被
 *      overflow: hidden 的弹窗裁掉）。
 *
 * 方向是这么定的（优先级从高到低）：
 *   1. 单框覆盖        localStorage 里的 map（每个框右上角的切换钮 / Alt+Shift+D）
 *   2. 全局设置        settings.inputDir（云同步）。只认"竖排"这一档 ——
 *                      选了竖排就是"所有框都竖着"，组件默认值让位于用户意图
 *   3. 组件默认        data-dir-default="v"|"h"（组件自己声明的自然方向）
 *   4. 兜底            'h'
 *
 *   为什么第 2 档只认"竖排"：全局"横排"是出厂值，如果它也压过组件默认，
 *   词条弹窗里那个"单词"框就会以横排打开 —— 而横排打蒙文正是要解决的问题。
 *   想让某个框横着写，点它右上角的 ⇅（会记住），而不是靠全局开关。
 *
 *   另有 data-dir="off"：彻底退出本层（密码框、分享码、后台筛选这类
 *   结构性的输入框，竖排只会把布局撑坏）。
 *
 * 为什么"竖排"对蒙文是刚需而不是美化：
 *   传统蒙古文字形按竖排设计，横排时字母会挤成一条细柱、连写也接不上。
 *   所以这里额外做了提示：横排框里一旦出现蒙文，切换钮会高亮提醒
 *   （不强制改方向 —— 打字中途改书写模式会让光标和布局一起跳）。
 */

import { onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import type { InputDir } from '@/types'

/** 视为"可切方向"的输入框。range / checkbox / file / color 这些不算。 */
const SELECTOR = 'textarea, input[type="text"], input[type="search"], input:not([type])'

/** 单框覆盖的存储键（只存本机：这是显示偏好，不值得占后端一行 JSON） */
const STORE_KEY = 'mw.inputDir.fields'

/** 蒙文区 + 蒙文里常用的窄不换行空格 */
const MN_RE = /[\u1800-\u18AF\u202F]/

/** 竖排时的高度：单行给一根竖列，多行给一栏能折列的宽面 */
const INPUT_H = '9.5rem'
const TEXTAREA_H = '13rem'

function loadOverrides(): Record<string, InputDir> {
  try {
    const raw = localStorage.getItem(STORE_KEY)
    if (!raw) return {}
    const obj = JSON.parse(raw) as Record<string, unknown>
    const out: Record<string, InputDir> = {}
    for (const [k, v] of Object.entries(obj)) {
      if (v === 'h' || v === 'v') out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

/** 模块级：全站共用一张覆盖表 —— 组件外部也要能改（见 setFieldDir） */
const overrides: Record<string, InputDir> = loadOverrides()

/** 全局默认方向（由 store 同步过来；模块级是为了让 applyTo 不依赖组件实例） */
let globalDir: InputDir = 'h'

function saveOverrides(map: Record<string, InputDir>) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(map))
  } catch {
    /* 隐私模式下写不了 localStorage：这次会话内仍然生效，刷新丢失，可以接受 */
  }
}

/**
 * 给一个输入框算身份。优先用显式的 data-dir-key（组件作者可以钉死），
 * 否则用 placeholder —— 这个项目里 placeholder 几乎都是唯一的语义描述
 * （"词条" / "释义" / "蒙文（传统蒙古文或西里尔）"），比 id 更稳。
 */
function fieldKey(el: HTMLElement): string {
  const explicit = el.dataset.dirKey
  if (explicit) return explicit
  const ph = el.getAttribute('placeholder')
  if (ph) return `ph:${ph}`
  if (el.id) return `id:${el.id}`
  const name = el.getAttribute('name')
  if (name) return `name:${name}`
  return ''
}

/** 这个框"按现在的设置"应该是横还是竖 */
function resolveDir(el: HTMLElement): InputDir {
  const key = fieldKey(el)
  if (key && overrides[key]) return overrides[key]
  if (globalDir === 'v') return 'v'
  const own = el.dataset.dirDefault
  if (own === 'v' || own === 'h') return own
  return 'h'
}

/** 把算出来的方向写到元素上（CSS 在 styles/inputs.css 里消费这个属性） */
function applyTo(el: HTMLElement) {
  if (!(el instanceof HTMLElement)) return
  if (el.dataset.dir === 'off') return
  if (!el.classList.contains('dir-input')) el.classList.add('dir-input')

  const dir = resolveDir(el)
  if (el.dataset.dir !== dir) el.dataset.dir = dir
  // 高度走变量而不是内联 height：组件里有带 !important 的高度规则，
  // 只有 var() + !important 这一层能压住它们（详见 inputs.css 文件头）。
  if (dir === 'v') el.style.setProperty('--dir-h', el.tagName === 'TEXTAREA' ? TEXTAREA_H : INPUT_H)
  else el.style.removeProperty('--dir-h')
}

/**
 * 从组件里改某个框的方向（比如词条弹窗的「插入蒙古文」）：
 * 效果和用户点切换钮一样 —— 会被记住，不会被全局设置冲掉。
 */
export function setFieldDir(el: HTMLElement | null | undefined, dir: InputDir) {
  if (!el) return
  const key = fieldKey(el)
  if (key) {
    overrides[key] = dir
    saveOverrides(overrides)
  }
  applyTo(el)
}

export function useInputDir() {
  const settings = useSettingsStore()

  const active = shallowRef<HTMLElement | null>(null)
  const box = ref({ left: 0, top: 0, visible: false })
  /** 当前框是横排、但里面已经有蒙文 —— 提示用户切成竖排 */
  const suggest = ref(false)
  const isVertical = ref(false)

  let observer: MutationObserver | null = null
  let started = false

  globalDir = settings.inputDir

  /** 扫一遍（首次挂载 / 新节点插入时用） */
  function scan(root: Document | Element = document) {
    if (root instanceof HTMLElement && root.matches(SELECTOR)) applyTo(root)
    root.querySelectorAll<HTMLElement>(SELECTOR).forEach(applyTo)
  }

  function place() {
    const el = active.value
    if (!el || !el.isConnected) {
      box.value = { ...box.value, visible: false }
      return
    }
    const r = el.getBoundingClientRect()
    // 输入框没有"可见性"概念，被 overflow 裁掉时 rect 仍然有值 —— 用尺寸和
    // 视口越界做粗判，滚出屏幕就收起按钮，免得它飘在别的地方。
    const off = r.width < 2 || r.height < 2 || r.bottom < 8 || r.top > window.innerHeight - 8
    if (off) {
      box.value = { ...box.value, visible: false }
      return
    }
    // 默认贴右上角内侧；框太窄就挪到框外右边，别盖住字
    const w = 40
    const left = r.width < 56 ? Math.min(r.right + 4, window.innerWidth - w - 4) : r.right - w - 4
    const top = Math.max(4, Math.min(r.top + 3, window.innerHeight - 26))
    box.value = { left: Math.max(4, left), top, visible: true }
  }

  function syncActiveState() {
    const el = active.value
    if (!el) return
    isVertical.value = el.dataset.dir === 'v'
    suggest.value = !isVertical.value && MN_RE.test((el as HTMLInputElement).value ?? '')
  }

  function toggle(el: HTMLElement | null = active.value) {
    if (!el || !el.isConnected) return
    setFieldDir(el, el.dataset.dir === 'v' ? 'h' : 'v')
    // 切完把光标放回框里：用户点的是框角的钮，但接下来要接着打字
    el.focus({ preventScroll: true })
    if (typeof (el as HTMLInputElement).setSelectionRange === 'function') {
      const len = (el as HTMLInputElement).value.length
      try {
        ;(el as HTMLInputElement).setSelectionRange(len, len)
      } catch {
        /* 部分 input 类型不支持选区，忽略 */
      }
    }
    syncActiveState()
    place()
  }

  /** 清掉某个框的单框覆盖（回到全局 / 组件默认） */
  function clearOverride(el: HTMLElement | null = active.value) {
    if (!el) return
    const key = fieldKey(el)
    if (!key) return
    delete overrides[key]
    saveOverrides(overrides)
    applyTo(el)
    syncActiveState()
  }

  function onFocusIn(e: FocusEvent) {
    const el = e.target as HTMLElement | null
    if (!el || !el.matches?.(SELECTOR)) return
    if (el.dataset.dir === 'off') return
    applyTo(el)
    active.value = el
    syncActiveState()
    place()
  }

  function onFocusOut() {
    active.value = null
    box.value = { ...box.value, visible: false }
  }

  /** 打字时更新"检测到蒙文"的提示（不自动切，避免光标位置随版式跳动） */
  function onInput(e: Event) {
    const el = e.target as HTMLElement | null
    if (!el || el !== active.value) return
    syncActiveState()
  }

  function onScroll() {
    if (active.value) place()
  }

  function onKeydown(e: KeyboardEvent) {
    // Alt+Shift+D：键盘用户也能切（切换钮是"聚焦才出现"的，进不了 Tab 序）
    if (!e.altKey || !e.shiftKey) return
    if (e.key !== 'D' && e.key !== 'd') return
    if (!active.value) return
    e.preventDefault()
    toggle()
  }

  /** 全局设置变了：所有没有单框覆盖的框重新算一遍 */
  function reapplyAll() {
    globalDir = settings.inputDir
    document.querySelectorAll<HTMLElement>(SELECTOR).forEach((el) => {
      const key = fieldKey(el)
      if (key && overrides[key]) return
      applyTo(el)
    })
    syncActiveState()
  }

  function start() {
    if (started) return
    started = true
    scan(document)
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('focusout', onFocusOut, true)
    document.addEventListener('input', onInput, true)
    document.addEventListener('keydown', onKeydown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)

    // 弹窗是 v-if 挂上来的，新节点第一次出现时补一次；
    // data-dir-default 被组件动态改了（比如语法条目弹窗切了展示方向）也要跟一次 ——
    // 否则要等用户点进那个框（focusin）才生效，切完看着没反应。
    observer = new MutationObserver((records) => {
      for (const rec of records) {
        if (rec.type === 'childList') {
          rec.addedNodes.forEach((node) => {
            if (node instanceof HTMLElement) scan(node)
          })
          continue
        }
        if (rec.type === 'attributes' && rec.target instanceof HTMLElement) applyTo(rec.target)
      }
    })
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-dir-default'],
    })
  }

  function stop() {
    if (!started) return
    started = false
    document.removeEventListener('focusin', onFocusIn, true)
    document.removeEventListener('focusout', onFocusOut, true)
    document.removeEventListener('input', onInput, true)
    document.removeEventListener('keydown', onKeydown, true)
    window.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('resize', onScroll)
    observer?.disconnect()
    observer = null
  }

  watch(() => settings.inputDir, reapplyAll)
  onBeforeUnmount(stop)

  return { start, stop, reapplyAll, toggle, clearOverride, active, box, suggest, isVertical }
}
