/**
 * 显示类偏好（界面缩放 / 蒙古文大小 / 横幅 / 查词 / 导航 / 可读性）。
 * 和 study 计划、个人资料一样，**随用户资料云同步**：登录后从用户资料里的
 * settings 初始化，改动后节流写回 PATCH /api/users/me —— 换设备登录也是同一套。
 * （以前这些存在本机 localStorage，换设备就丢了；现在统一搬到后端。）
 *
 * 包含：
 *   uiScale          横排文字大小（根字号倍率，0.7–1.6；全站 rem 尺寸都跟着变）
 *   mnScale          蒙古文大小倍率（0.8–2.0；只作用于蒙文块，默认 1.15）
 *   bannerHeight     个人页横幅高度（px，80–420）
 *   bannerCollapsed  个人页横幅是否收起
 *   searchScope      查词范围
 *   searchMatch      查词匹配方式 fuzzy/exact
 *   searchVertical   查词框是否竖排
 *   navCollapsed     导航栏是否收起（窄栏）
 *   navHorizontal    导航栏是否横排（贴顶，否则竖排在左侧）
 *   glassAlpha       内容底不透明度（0.86–1）—— 面板/卡片的实心程度
 *   bgBlur           背景虚化 px（0–20）—— 只糊背景，不糊内容
 *   bgScrim          背景蒙版浓度（0–0.85）—— 越大背景越淡
 *   contentTint      内容底色 white/cream/sky
 *   contrast         文字对比度 normal/strong
 *   skin             界面风格 minimal/aero/win11/win98/winxp
 *   zhFont / mnFont          汉字、蒙文字体（auto = 跟随界面风格）
 *   zhWeight / zhTrack / zhLine   汉字 字重 / 字距 / 行距
 *   mnWeight / mnTrack / mnLine   蒙文 字重 / 词距 / 列距
 *   inputDir                      输入框默认方向（横排 / 竖排）—— 单个框的覆盖
 *                                 由 composables/useInputDir.ts 存在浏览器本地
 *     ※ mnTrack 现在驱动的是 word-spacing（词距），不是 letter-spacing。
 *       蒙文字母是连写的，拉开字距会把连写切断 —— 详见 styles/mongolian.css。
 */
import { ref } from 'vue'
import { defineStore } from 'pinia'
import type { AuthUser, InputDir, ContentTint, ContrastLevel, MnFontId, SkinId, UserSettings, ZhFontId } from '@/types'

const UI_MIN = 0.7
const UI_MAX = 1.6
const MN_MIN = 0.8
const MN_MAX = 2
const BANNER_MIN = 80
const BANNER_MAX = 420
/** 内容底不透明度下限。0.86 是拿真照片压出来的：再低，大面积面板会被背景染色，
 *  词条和小字号的次要文字最先糊。想看见背景用的是 bgScrim / bgBlur，不是把这个往下拉。 */
const GLASS_MIN = 0.86
const GLASS_MAX = 1
const BLUR_MAX = 20
const SCRIM_MAX = 0.85
const SAVE_DELAY = 600

/**
 * 界面风格清单。顺序 = 设置面板里的展示顺序。
 * 这里只放"文案"；每套风格长什么样全在 styles/skins.css 的令牌里，
 * 想调外观去改 CSS，不要在这里塞颜色。
 */
export const SKINS: { id: SkinId; label: string; note: string }[] = [
  { id: 'minimal', label: '简约', note: '白纸面 · 细线 · 无阴影' },
  { id: 'aero', label: 'Aero', note: '毛玻璃 · 通透 · 切角' },
  { id: 'win11', label: 'Win11', note: '哑光半透明 · 圆角 · 蓝调' },
  { id: 'win98', label: 'Win98', note: '银灰立体 · 方角 · 深蓝标题栏' },
  { id: 'winxp', label: 'WinXP', note: 'Luna 蓝 · 渐变标题栏 · 米色窗口' },
]

/** 切到这两套风格后，"内容底色 / 内容不透明度"会被风格自带的固定配色接管 */
export const SKINS_WITH_FIXED_TINT: SkinId[] = ['win98', 'winxp']

/**
 * 汉字 / 界面字体清单。
 *   id    写进 settings；stack 是实际字体栈（空 = 不覆盖，交给皮肤）；
 *   probe 是系统里注册的家族名，用来探测"这台机器有没有装"（不填 = 必然可用）。
 *
 * 每个栈末尾都留了 "Mongolian Baiti"：中文/拉丁字体不含蒙文码位，
 * 万一某处蒙文没被 .mn-run 之类包住，还能按字符回退到蒙文字体，不出方块。
 */
export const ZH_FONTS: { id: ZhFontId; label: string; note: string; stack: string; probe?: string }[] = [
  { id: 'auto', label: '跟随界面风格', note: '默认。切皮肤时字体跟着变', stack: '' },
  { id: 'yahei', label: '微软雅黑', note: '屏显清晰，界面首选', stack: '"Microsoft YaHei", "PingFang SC", "Mongolian Baiti", sans-serif', probe: 'Microsoft YaHei' },
  { id: 'simsun', label: '宋体', note: '纸面感强，小字号偏细', stack: '"SimSun", "Songti SC", "Mongolian Baiti", serif', probe: 'SimSun' },
  { id: 'simhei', label: '黑体', note: '笔画最粗，远看最清楚', stack: '"SimHei", "Heiti SC", "Mongolian Baiti", sans-serif', probe: 'SimHei' },
  { id: 'kaiti', label: '楷体', note: '手写味，适合读例句', stack: '"KaiTi", "Kaiti SC", "STKaiti", "Mongolian Baiti", serif', probe: 'KaiTi' },
  { id: 'dengxian', label: '等线', note: 'Win10 起的默认中文字体', stack: '"DengXian", "Microsoft YaHei", "Mongolian Baiti", sans-serif', probe: 'DengXian' },
  { id: 'system', label: '系统默认', note: '交给操作系统决定', stack: 'system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", "Mongolian Baiti", sans-serif' },
]

/**
 * 蒙文字体清单。
 *   Noto Sans Mongolian 是随包内置的（src/assets/fonts/NotoSansMongolian-Regular.ttf，
 *   OFL 授权），任何机器都能用；
 *   另外两项依赖系统里另装的字体，设置面板会实时探测并标注"未安装" ——
 *   让人选一个装了也看不到变化的字体，比直接说明更难用。
 */
export const MN_FONTS: { id: MnFontId; label: string; note: string; stack: string; probe?: string }[] = [
  { id: 'baiti', label: 'Noto 蒙文（内置）', note: '随包内置，任何机器都能用', stack: '"Noto Sans Mongolian", "Mongolian Baiti", "Microsoft YaHei", sans-serif' },
  { id: 'menk', label: '美克 Menksoft', note: '国内常用蒙文字体，需安装', stack: '"Menk Hawang", "Menk Qagan Tig", "Mongolian Baiti", "Microsoft YaHei", sans-serif', probe: 'Menk Hawang' },
  { id: 'system', label: '系统默认', note: '交给操作系统决定', stack: 'system-ui, "Mongolian Baiti", sans-serif' },
]

/** 字重档位（白体/宋体只有 400，中间档与 700 由浏览器合成，观感仍然有效） */
export const ZH_WEIGHTS = [
  { value: 300, label: '细' },
  { value: 400, label: '常规' },
  { value: 500, label: '中黑' },
  { value: 700, label: '加粗' },
] as const

export const MN_WEIGHTS = [
  { value: 400, label: '常规' },
  { value: 500, label: '中黑' },
  { value: 700, label: '加粗' },
] as const

/** 文字格式的默认值（"重置"按钮也用它，别再写第二份数字） */
export const TYPE_DEFAULTS = {
  zhFont: 'auto' as ZhFontId,
  mnFont: 'baiti' as MnFontId,
  zhWeight: 400,
  zhTrack: 0,
  zhLine: 1.75,
  mnWeight: 400,
  mnTrack: 0.3,
  mnLine: 1.4,
  inputDir: 'h' as InputDir,
}

/** 内容底色 → 内容面 rgb 分量 + 背景蒙版色（蒙版跟着底色走，画面才不会两截色） */
export const TINTS: Record<ContentTint, { tint: string; scrim: string; label: string; swatch: string }> = {
  white: { tint: '255 255 255', scrim: '246 249 252', label: '纯白', swatch: '#ffffff' },
  cream: { tint: '251 248 241', scrim: '246 242 233', label: '米白', swatch: '#fbf8f1' },
  sky: { tint: '244 248 253', scrim: '238 245 252', label: '淡蓝', swatch: '#f4f8fd' },
}

/**
 * 预设：一键把「背景虚化 / 蒙版 / 内容不透明度」调成一组协调的值。
 * 预设只是起点，不是锁死 —— 调完还想要更透/更实，下面的滑杆随便动。
 */
export const READ_PRESETS = [
  { id: 'clear', label: '通透', note: '背景照片看得最清楚', bgBlur: 0, bgScrim: 0.12, glassAlpha: 0.86 },
  { id: 'balanced', label: '平衡', note: '默认，背景与文字兼顾', bgBlur: 8, bgScrim: 0.45, glassAlpha: 0.9 },
  { id: 'focus', label: '专注', note: '背景压到最淡，只留一点气氛', bgBlur: 16, bgScrim: 0.76, glassAlpha: 0.98 },
] as const

const DEFAULTS: UserSettings = {
  uiScale: 1,
  mnScale: 1.3,
  bannerHeight: 160,
  bannerCollapsed: false,
  searchScope: 'all',
  searchMatch: 'fuzzy',
  searchVertical: false,
  navCollapsed: false,
  navHorizontal: false,
  glassAlpha: 0.9,
  bgBlur: 8,
  bgScrim: 0.45,
  contentTint: 'white',
  contrast: 'normal',
  skin: 'aero',
  ...TYPE_DEFAULTS,
}

export const useSettingsStore = defineStore('settings', () => {
  const uiScale = ref(DEFAULTS.uiScale)
  const mnScale = ref(DEFAULTS.mnScale)
  const bannerHeight = ref(DEFAULTS.bannerHeight)
  const bannerCollapsed = ref(DEFAULTS.bannerCollapsed)
  const searchScope = ref(DEFAULTS.searchScope)
  const searchMatch = ref(DEFAULTS.searchMatch)
  const searchVertical = ref(DEFAULTS.searchVertical)
  const navCollapsed = ref(DEFAULTS.navCollapsed)
  const navHorizontal = ref(DEFAULTS.navHorizontal)
  const glassAlpha = ref(DEFAULTS.glassAlpha)
  const bgBlur = ref(DEFAULTS.bgBlur)
  const bgScrim = ref(DEFAULTS.bgScrim)
  const contentTint = ref<ContentTint>(DEFAULTS.contentTint)
  const contrast = ref<ContrastLevel>(DEFAULTS.contrast)
  const skin = ref<SkinId>(DEFAULTS.skin)
  const zhFont = ref<ZhFontId>(DEFAULTS.zhFont)
  const mnFont = ref<MnFontId>(DEFAULTS.mnFont)
  const zhWeight = ref(DEFAULTS.zhWeight)
  const zhTrack = ref(DEFAULTS.zhTrack)
  const zhLine = ref(DEFAULTS.zhLine)
  const mnWeight = ref(DEFAULTS.mnWeight)
  const mnTrack = ref(DEFAULTS.mnTrack)
  const mnLine = ref(DEFAULTS.mnLine)
  const inputDir = ref<InputDir>(DEFAULTS.inputDir)

  const saving = ref(false)
  /** 本地有改动还没写回后端 */
  const dirty = ref(false)

  let timer: ReturnType<typeof setTimeout> | undefined

  const clampUi = (v: unknown) => Math.min(UI_MAX, Math.max(UI_MIN, Number(v) || DEFAULTS.uiScale))
  const clampMn = (v: unknown) => Math.min(MN_MAX, Math.max(MN_MIN, Number(v) || DEFAULTS.mnScale))
  /** 内容不透明度：0.86–1，保留两位小数（避免 0.9000000000000001 这种脏值写回后端） */
  const clampGlass = (v: unknown) => {
    const n = Number(v)
    if (!Number.isFinite(n)) return DEFAULTS.glassAlpha
    return Math.min(GLASS_MAX, Math.max(GLASS_MIN, Math.round(n * 100) / 100))
  }
  const clampBlur = (v: unknown) => {
    const n = Number(v)
    if (!Number.isFinite(n)) return DEFAULTS.bgBlur
    return Math.min(BLUR_MAX, Math.max(0, Math.round(n)))
  }
  const clampScrim = (v: unknown) => {
    const n = Number(v)
    if (!Number.isFinite(n)) return DEFAULTS.bgScrim
    return Math.min(SCRIM_MAX, Math.max(0, Math.round(n * 100) / 100))
  }
  const asTint = (v: unknown): ContentTint => (v === 'cream' || v === 'sky' || v === 'white' ? v : DEFAULTS.contentTint)
  const asContrast = (v: unknown): ContrastLevel => (v === 'strong' ? 'strong' : 'normal')
  const asSkin = (v: unknown): SkinId => (SKINS.some((s) => s.id === v) ? (v as SkinId) : DEFAULTS.skin)
  const asZhFont = (v: unknown): ZhFontId =>
    ZH_FONTS.some((f) => f.id === v) ? (v as ZhFontId) : DEFAULTS.zhFont
  const asMnFont = (v: unknown): MnFontId =>
    MN_FONTS.some((f) => f.id === v) ? (v as MnFontId) : DEFAULTS.mnFont
  /** 字重只取 100 的整倍（避免 437 这种脏值），范围 300–700 */
  const clampWeight = (v: unknown, fallback: number) => {
    const n = Number(v)
    if (!Number.isFinite(n)) return fallback
    return Math.min(700, Math.max(300, Math.round(n / 100) * 100))
  }
  /** 字距 / 行距：统一保留两位小数 —— 滑杆是 0.01 一档，浮点会飘出 0.30000000000000004 */
  const round2 = (v: unknown, fallback: number, min: number, max: number) => {
    const n = Number(v)
    if (!Number.isFinite(n)) return fallback
    return Math.min(max, Math.max(min, Math.round(n * 100) / 100))
  }
  const clampZhTrack = (v: unknown) => round2(v, DEFAULTS.zhTrack, 0, 0.12)
  /** 蒙文词距：只作用于词与词之间（0–0.8em）。字距恒为 0，见 mongolian.css */
  const clampMnTrack = (v: unknown) => round2(v, DEFAULTS.mnTrack, 0, 0.8)
  const clampZhLine = (v: unknown) => round2(v, DEFAULTS.zhLine, 1.4, 2.2)
  const clampMnLine = (v: unknown) => round2(v, DEFAULTS.mnLine, 1, 2.2)
  const asInputDir = (v: unknown): InputDir => (v === 'v' ? 'v' : 'h')

  /**
   * 应用显示参数：两个字号 + 一整套可读性变量。
   *   横排文字 → 改根字号（全站尺寸都用 rem，所以一处生效、整体等比）
   *   蒙古文   → 写 CSS 变量 --mn-scale，由 .mn-run 等蒙文块用 zoom 消费
   *   可读性   → 写 --read-* / --surface-*，由 styles/readability.css 消费
   *
   * 用 zoom 而不是 font-size：蒙文块是竖排 inline-block，
   * font-size 只放大字、不放大它的框，字会挤出框外；zoom 会连框一起放大。
   *
   * 内容面三档（面板 < 卡片 < 词条行）：越靠近正文，底越实。
   * 词条行另外钉死 0.95 下限 —— 那是"必须能读"的地方，不跟着滑杆一起变透。
   */
  function applyScales() {
    const root = document.documentElement
    root.style.fontSize = `${Math.round(16 * uiScale.value)}px`
    root.style.setProperty('--mn-scale', String(mnScale.value))

    const a = clampGlass(glassAlpha.value)
    const tint = TINTS[contentTint.value]
    // --aero-alpha 保留给遮罩/旧样式用；内容面改用下面几档，避免一个值通吃
    root.style.setProperty('--aero-alpha', String(a))
    root.style.setProperty('--read-tint', tint.tint)
    root.style.setProperty('--read-scrim-color', tint.scrim)
    root.style.setProperty('--surface-panel', a.toFixed(2))
    root.style.setProperty('--surface-card', Math.min(1, a + 0.05).toFixed(2))
    root.style.setProperty('--surface-entry', Math.min(1, Math.max(0.95, a + 0.08)).toFixed(2))
    root.style.setProperty('--surface-modal', Math.min(1, Math.max(0.97, a + 0.06)).toFixed(2))
    root.style.setProperty('--surface-nav', Math.min(1, Math.max(0.88, a)).toFixed(2))
    root.style.setProperty('--read-blur', `${clampBlur(bgBlur.value)}px`)
    root.style.setProperty('--read-scrim', clampScrim(bgScrim.value).toFixed(2))
    root.dataset.read = contrast.value === 'strong' ? 'strong' : 'normal'

    // ── 文字格式 ────────────────────────────────────────────────
    // 汉字字体：auto 时把变量删掉，让皮肤（或 style.css 的默认栈）接管；
    // 选了具体字体就内联写到 <html>，内联优先级高于皮肤声明 —— 用户选择永远赢。
    const zh = ZH_FONTS.find((f) => f.id === zhFont.value)
    if (zh?.stack) root.style.setProperty('--font-ui', zh.stack)
    else root.style.removeProperty('--font-ui')

    const mn = MN_FONTS.find((f) => f.id === mnFont.value)
    if (mn?.stack) root.style.setProperty('--font-mn', mn.stack)

    root.style.setProperty('--zh-weight', String(zhWeight.value))
    root.style.setProperty('--zh-track', `${zhTrack.value}em`)
    root.style.setProperty('--zh-line', String(zhLine.value))
    root.style.setProperty('--mn-weight', String(mnWeight.value))
    // 词距（不是字距）：蒙文词内字母必须保持连写，字距锁死为 normal
    root.style.setProperty('--mn-word', `${mnTrack.value}em`)
    root.style.setProperty('--mn-col', String(mnLine.value))
    // 输入方向：写 data-input-dir，styles/inputs.css 据此把内容输入框转成竖排。
    // 单个输入框的 data-dir 覆盖优先级更高（见 useInputDir.ts）。
    root.dataset.inputDir = inputDir.value
    // 皮肤只写一个 data 属性：所有外观规则都由 styles/skins.css 按这个属性匹配。
    // 不写内联颜色 = 切皮肤是"整体换一套"，不会留下一半旧皮肤的值。
    root.dataset.skin = skin.value
  }

  /** 登录后（或拉回用户资料后）用后端的值初始化 */
  function loadFrom(user: Partial<AuthUser> | null) {
    const s = user?.settings
    if (s) {
      uiScale.value = clampUi(s.uiScale)
      mnScale.value = clampMn(s.mnScale)
      bannerHeight.value = Math.min(BANNER_MAX, Math.max(BANNER_MIN, Math.round(Number(s.bannerHeight) || DEFAULTS.bannerHeight)))
      bannerCollapsed.value = Boolean(s.bannerCollapsed)
      if (typeof s.searchScope === 'string') searchScope.value = s.searchScope || DEFAULTS.searchScope
      if (s.searchMatch === 'exact' || s.searchMatch === 'fuzzy') searchMatch.value = s.searchMatch
      searchVertical.value = Boolean(s.searchVertical)
      navCollapsed.value = Boolean(s.navCollapsed)
      navHorizontal.value = Boolean(s.navHorizontal)
      glassAlpha.value = clampGlass(s.glassAlpha)
      bgBlur.value = clampBlur(s.bgBlur)
      bgScrim.value = clampScrim(s.bgScrim)
      contentTint.value = asTint(s.contentTint)
      contrast.value = asContrast(s.contrast)
      skin.value = asSkin(s.skin)
      zhFont.value = asZhFont(s.zhFont)
      mnFont.value = asMnFont(s.mnFont)
      zhWeight.value = clampWeight(s.zhWeight, DEFAULTS.zhWeight)
      zhTrack.value = clampZhTrack(s.zhTrack)
      zhLine.value = clampZhLine(s.zhLine)
      mnWeight.value = clampWeight(s.mnWeight, DEFAULTS.mnWeight)
      mnTrack.value = clampMnTrack(s.mnTrack)
      mnLine.value = clampMnLine(s.mnLine)
      inputDir.value = asInputDir(s.inputDir)
    }
    dirty.value = false
    applyScales()
  }

  function scheduleSave() {
    clearTimeout(timer)
    timer = setTimeout(() => void persist(), SAVE_DELAY)
  }

  /** 改任意一项，并安排写回后端 */
  function set<K extends keyof UserSettings>(key: K, value: UserSettings[K]) {
    if (key === 'uiScale') {
      uiScale.value = clampUi(value)
      applyScales()
    } else if (key === 'mnScale') {
      mnScale.value = clampMn(value)
      applyScales()
    } else if (key === 'bannerHeight') {
      bannerHeight.value = Math.min(BANNER_MAX, Math.max(BANNER_MIN, Math.round(value as number)))
    } else if (key === 'bannerCollapsed') {
      bannerCollapsed.value = Boolean(value)
    } else if (key === 'searchScope') {
      searchScope.value = String(value)
    } else if (key === 'searchMatch') {
      searchMatch.value = value === 'exact' ? 'exact' : 'fuzzy'
    } else if (key === 'searchVertical') {
      searchVertical.value = Boolean(value)
    } else if (key === 'navCollapsed') {
      navCollapsed.value = Boolean(value)
    } else if (key === 'navHorizontal') {
      navHorizontal.value = Boolean(value)
    } else if (key === 'glassAlpha') {
      glassAlpha.value = clampGlass(value)
      applyScales()
    } else if (key === 'bgBlur') {
      bgBlur.value = clampBlur(value)
      applyScales()
    } else if (key === 'bgScrim') {
      bgScrim.value = clampScrim(value)
      applyScales()
    } else if (key === 'contentTint') {
      contentTint.value = asTint(value)
      applyScales()
    } else if (key === 'contrast') {
      contrast.value = asContrast(value)
      applyScales()
    } else if (key === 'skin') {
      skin.value = asSkin(value)
      applyScales()
    } else if (key === 'zhFont') {
      zhFont.value = asZhFont(value)
      applyScales()
    } else if (key === 'mnFont') {
      mnFont.value = asMnFont(value)
      applyScales()
    } else if (key === 'zhWeight') {
      zhWeight.value = clampWeight(value, DEFAULTS.zhWeight)
      applyScales()
    } else if (key === 'zhTrack') {
      zhTrack.value = clampZhTrack(value)
      applyScales()
    } else if (key === 'zhLine') {
      zhLine.value = clampZhLine(value)
      applyScales()
    } else if (key === 'mnWeight') {
      mnWeight.value = clampWeight(value, DEFAULTS.mnWeight)
      applyScales()
    } else if (key === 'mnTrack') {
      mnTrack.value = clampMnTrack(value)
      applyScales()
    } else if (key === 'mnLine') {
      mnLine.value = clampMnLine(value)
      applyScales()
    } else if (key === 'inputDir') {
      inputDir.value = asInputDir(value)
      applyScales()
    }
    dirty.value = true
    scheduleSave()
  }

  /** 一键套用预设（三档一起改，只写一次盘） */
  function applyPreset(id: string) {
    const preset = READ_PRESETS.find((p) => p.id === id)
    if (!preset) return
    bgBlur.value = clampBlur(preset.bgBlur)
    bgScrim.value = clampScrim(preset.bgScrim)
    glassAlpha.value = clampGlass(preset.glassAlpha)
    applyScales()
    dirty.value = true
    scheduleSave()
  }

  /** 文字格式里是否有任一项不是默认值（卡片右上角显示"自定义"） */
  function typeIsCustom() {
    return (
      zhFont.value !== TYPE_DEFAULTS.zhFont ||
      mnFont.value !== TYPE_DEFAULTS.mnFont ||
      zhWeight.value !== TYPE_DEFAULTS.zhWeight ||
      zhTrack.value !== TYPE_DEFAULTS.zhTrack ||
      zhLine.value !== TYPE_DEFAULTS.zhLine ||
      mnWeight.value !== TYPE_DEFAULTS.mnWeight ||
      mnTrack.value !== TYPE_DEFAULTS.mnTrack ||
      mnLine.value !== TYPE_DEFAULTS.mnLine ||
      inputDir.value !== TYPE_DEFAULTS.inputDir
    )
  }

  /** 把文字格式整组恢复默认（字号不在这里，那两个是界面缩放的独立设置） */
  function resetType() {
    zhFont.value = TYPE_DEFAULTS.zhFont
    mnFont.value = TYPE_DEFAULTS.mnFont
    zhWeight.value = TYPE_DEFAULTS.zhWeight
    zhTrack.value = TYPE_DEFAULTS.zhTrack
    zhLine.value = TYPE_DEFAULTS.zhLine
    mnWeight.value = TYPE_DEFAULTS.mnWeight
    mnTrack.value = TYPE_DEFAULTS.mnTrack
    mnLine.value = TYPE_DEFAULTS.mnLine
    inputDir.value = TYPE_DEFAULTS.inputDir
    applyScales()
    dirty.value = true
    scheduleSave()
  }

  /** 当前值与哪一档预设完全一致（用来高亮预设按钮；都不一致就是自定义） */
  function matchedPreset(): string | null {
    const hit = READ_PRESETS.find(
      (p) =>
        clampBlur(bgBlur.value) === p.bgBlur &&
        clampScrim(bgScrim.value) === p.bgScrim &&
        clampGlass(glassAlpha.value) === p.glassAlpha
    )
    return hit ? hit.id : null
  }

  /** 立刻写回后端（节流失败也能手动补） */
  async function persist() {
    if (!dirty.value) return
    const { useUserStore } = await import('./user')
    const user = useUserStore()
    if (!user.isLoggedIn) return

    saving.value = true
    try {
      await user.patch({
        settings: {
          uiScale: uiScale.value,
          mnScale: mnScale.value,
          bannerHeight: bannerHeight.value,
          bannerCollapsed: bannerCollapsed.value,
          searchScope: searchScope.value,
          searchMatch: searchMatch.value,
          searchVertical: searchVertical.value,
          navCollapsed: navCollapsed.value,
          navHorizontal: navHorizontal.value,
          glassAlpha: glassAlpha.value,
          bgBlur: bgBlur.value,
          bgScrim: bgScrim.value,
          contentTint: contentTint.value,
          contrast: contrast.value,
          skin: skin.value,
          zhFont: zhFont.value,
          mnFont: mnFont.value,
          zhWeight: zhWeight.value,
          zhTrack: zhTrack.value,
          zhLine: zhLine.value,
          mnWeight: mnWeight.value,
          mnTrack: mnTrack.value,
          mnLine: mnLine.value,
          inputDir: inputDir.value,
        },
      })
      dirty.value = false
    } catch (err) {
      console.warn('[settings] 设置写回后端失败，本地值保留：', err)
    } finally {
      saving.value = false
    }
  }

  return {
    uiScale,
    mnScale,
    bannerHeight,
    bannerCollapsed,
    searchScope,
    searchMatch,
    searchVertical,
    navCollapsed,
    navHorizontal,
    glassAlpha,
    bgBlur,
    bgScrim,
    contentTint,
    contrast,
    skin,
    zhFont,
    mnFont,
    zhWeight,
    zhTrack,
    zhLine,
    mnWeight,
    mnTrack,
    mnLine,
    inputDir,
    saving,
    dirty,
    loadFrom,
    set,
    applyPreset,
    typeIsCustom,
    resetType,
    matchedPreset,
    persist,
  }
})
