/**
 * 传统蒙古文（Hudum）的字符规则 —— 全站唯一出处。
 *
 * 为什么需要一个专门的模块：
 *   蒙文不是"一个个字母并排"，而是**按上下文变形并连写**的草书体。
 *   同一个字母在词首 / 词中 / 词尾 / 单独出现时是不同的字形，由整形引擎
 *   （Chrome/Edge 里是 HarfBuzz）根据前后字符自动选形。所以显示层有三条铁律：
 *
 *   ① 词内一个字符都不能加、不能删、不能拆
 *      —— 一旦插了零宽空格、或把一个词拆进两个 <span>，整形就断了，
 *         字母会退化成"独立形"，看起来像一堆断掉的笔画。
 *   ② 词内不许拉开字距（letter-spacing）
 *      —— 蒙文字母之间是靠"脊"（字干）连着的，拉字距等于把脊剪断。
 *         要稀疏一点只能调**词距**（word-spacing，只作用在词与词之间）。
 *   ③ 换行只能发生在词边界
 *      —— 词中间断开，前后两截会各自取"词尾形 / 词首形"，语义都变了。
 *   ④ 词间隔只能用 U+202F，不能混用普通空格 U+0020
 *      —— NNBSP 即国标 MGC/01-01 里的 MSC（格附加成分连接符）；它后面紧跟
 *         MVS/ZWJ/ZWNJ 表示"后缀连接"，这是码位约定，不是视觉风格；
 *         混用会让同一句话里"有的词连、有的词断"。入口 mnNormalizeSpaces() 统一。
 *
 * 这套码位里还有三种"看不见但必须原样保留"的控制符：
 *   U+180B–U+180D  FVS 1/2/3（自由变体选择符）—— 指定同一字母的另一种字形
 *   U+180E         MVS（蒙古文元音分隔符）—— ᠪᠠᠶᠢᠨ᠎ᠠ 里的那个位置
 *   U+200C/U+200D  ZWNJ / ZWJ —— 断开或强制连接（如 ᠰᠠᠢᠨ<NNBSP>‍ᠤᠤ 的疑问语气）
 *   它们都算**词内**字符，绝不能当分隔符处理。
 *
 * 本库的词间隔用 U+202F（窄不换行空格）：它既是词界，也是"后缀连接"信号。
 * 因为它是"不换行"的，浏览器不会在这里断行，所以显示层要自己给断点 ——
 * 但只能用 <wbr>（不进入文本内容），不能用 U+200B（会污染复制/查词，
 * 插在 NNBSP 和 ZWJ 之间还会把后缀的连写拆掉）。
 */

/** 蒙文字母、标点、FVS、MVS：全部落在 U+1800–U+18AF */
export const MN_CHAR = /[\u1800-\u18AF]/
/** 词内控制符：ZWNJ / ZWJ */
export const MN_JOIN = /[\u200C\u200D]/
/** 可以出现在词内部的字符（字母 + 变体选择符 + 元音分隔符 + 连接符） */
export const MN_IN_WORD = /[\u1800-\u18AF\u200C\u200D]/
/** 词间隔：U+202F 窄不换行空格（本库用它当词界），以及普通空白 */
export const MN_GAP = /[\u202F\s]/

/**
 * 蒙古文一侧的字符：字母区 + 词间 NNBSP + 词内连接符（ZWNJ/ZWJ）+ LRM。
 * 归一化的"两侧判断"用它，和 WordbookModal 里那套正则保持同一个字符集。
 */
const MN_SIDE = '\\u1800-\\u18AF\\u202F\\u200C\\u200D\\u200E'

/**
 * 把"两侧都是蒙古文"的普通空格换成 U+202F —— **显示前的第一道工序**。
 *
 * 为什么是换字符、而不是调样式：
 *   传统蒙古文按码位连写，整形引擎看的是"这个位置是什么码位"，
 *   不是"看起来空多宽"。普通空格 U+0020 和 NNBSP U+202F 在引擎眼里是两种东西：
 *   只有 U+202F 才是本库认的词界（它后面若紧跟 ZWJ/ZWNJ/FVS/MVS 就是"后缀连接"）。
 *   所以同一句话里混用两种空格，就会出现"一半的词能点开、一半点不开"、
 *   竖排列距忽宽忽窄 —— 光靠 CSS 调不出来，必须把码位统一。
 *
 * 只在"蒙文 ↔ 蒙文"之间换：蒙文与中文/英文之间的空格保持 U+0020，
 * 那是书写系统交界，不是蒙古文的词界（换了中文那侧会贴得太紧）。
 *
 * 数据入库前已经在后端换过一遍（backend/src/lib/mnText.mjs），这里是
 * **渲染兜底**：老库、用户粘贴、后台手工录入的历史数据仍可能带普通空格。
 */
export function mnNormalizeSpaces(text: string | null | undefined): string {
  const s = String(text ?? '')
  if (!MN_CHAR.test(s)) return s
  // 不用后行断言（(?<=…)）：Safari 16.4 之前会直接在模块求值时就报错。
  // 改成"吃掉左侧字符"的写法，效果一样，lookahead 不消耗右侧字符，连续的词间隔不会漏。
  //
  // 中间的间隔字符集**包含 U+202F 本身**：连续分隔符（ᠠ<NNBSP><NNBSP>ᠨ 或
  // NNBSP 混普通空格/NBSP）折叠成单个 NNBSP。依据国标 MGC/01-01 §2.2(1)(3)：
  // 只有分隔符、没有 1820–1842 字母的序列不算蒙古文字符串，应当归一。
  // 真实数据里确有 ᠳᠡᠹᠲ᠋ᠡᠷ<NNBSP><NNBSP>ᠡᠴᠡ 这类重复分隔，
  // 不折叠会让 canvas 词距按两个 NNBSP 计算，词缝宽一倍。
  return s.replace(new RegExp(`([${MN_SIDE}])[\\u202F \\u00A0]+(?=[${MN_SIDE}])`, 'g'), '$1\u202F')
}

/**
 * 不能出现在列首的字符：蒙文标点（U+1800–U+180A）、变体选择符、
 * 元音分隔符、连接符，以及中英标点。
 * 在这些字符前面断行，要么难看，要么直接破坏整形。
 */
const NO_BREAK_BEFORE = /[\u1800-\u180E\u200C\u200D.,!?;:，。！？；：、）】》”’]/

/**
 * 格附加成分（case suffix）白名单 —— **只给显示层判断"这两个词能不能分开渲染"用**。
 *
 * 为什么必须有这张表：本库把**所有**蒙文词间隔都归一成 U+202F，于是"词界"和
 * 国标里的 MSC（格附加成分连接符）在码位上无法区分。而 MSC 后面紧跟的
 * `ᠤᠨ / ᠦᠨ / ᠳᠤ / ᠳᠦ …` **不是独立的词**：它的字形（属格那个带点的 ᠦ᠋、
 * 与格那个带点的 ᠳ᠋）是由"MSC + 后缀"这一串共同决定的。
 * 一旦把后缀拆成独立文本节点（每个节点各自整形），字体就找不到 MSC 上下文，
 * 后缀退回独立形 —— 屏幕上看到的就是"ᠦᠨ"而不是"ᠦ᠋ᠨ"。
 *
 * 所以：后缀必须和前面的词干在**同一个文本节点**里（MnColumns 合成一列、
 * MnText 不在它前面放 <wbr>、mnWords 并进前一个词）。
 *
 * 表里是书写体里跟在 MSC 后面的格/数/反身/疑问成分（含常见变体）；
 * 比对前先去掉 FVS / MVS / ZWNJ / ZWJ，因为 `ᠳ᠋ᠦ`、`ᠦ᠋ᠨ`、`‍ᠤᠤ` 都是同一种后缀。
 */
const MN_SUFFIX_FORMS = [
  // 属格（含短形 ᠤ / ᠦ：`ᠪᠦᠬᠦᠠ ᠤ` = "所有的·属格"）
  'ᠤᠨ', 'ᠦᠨ', 'ᠢᠨ', 'ᠶᠢᠨ', 'ᠤ', 'ᠦ',
  // 宾格
  'ᠢ', 'ᠶᠢ',
  // 与位格
  'ᠳᠤ', 'ᠳᠦ', 'ᠲᠤ', 'ᠲᠦ',
  // 从格
  'ᠠᠴᠠ', 'ᠡᠴᠡ',
  // 工具格
  'ᠪᠠᠷ', 'ᠪᠡᠷ', 'ᠢᠶᠠᠷ', 'ᠢᠶᠡᠷ',
  // 共同格
  'ᠲᠠᠢ', 'ᠲᠡᠢ',
  // 反身领属
  'ᠢᠶᠠᠨ', 'ᠢᠶᠡᠨ', 'ᠪᠠᠨ', 'ᠪᠡᠨ',
  // 复数
  'ᠨᠠᠷ', 'ᠨᠤᠭᠤᠳ', 'ᠨᠦᠭᠦᠳ', 'ᠴᠤᠦᠳ', 'ᠳ', 'ᠰ',
  // 方位形容词（`ᠭᠡᠷ ᠳᠡᠬᠢ` = 家里的）
  'ᠳᠠᠬᠢ', 'ᠳᠡᠬᠢ', 'ᠲᠠᠬᠢ', 'ᠲᠡᠬᠢ',
  // 疑问语气（`ᠰᠠᠢᠨ‍ᠤᠤ` 那个 ᠤᠤ）
  'ᠤᠤ', 'ᠦᠦ',
]
const MN_SUFFIX_SET = new Set(MN_SUFFIX_FORMS)

/** 去掉 FVS / MVS / ZWNJ / ZWJ 与尾部标点，只留字母 */
function suffixKey(token: string): string {
  return token
    .replace(/[\u180B-\u180E\u200C\u200D\uFEFF\u200B]/g, '')
    .replace(/[\u1800-\u180A.,!?;:，。！？；：、]+$/u, '')
    .trim()
}

/**
 * 这个"词"是不是格附加成分（必须和前面的词干连在一起渲染）。
 * 只对显示/排版有意义；查词、入库、归一化都不看它。
 */
export function isMnSuffix(token: string | null | undefined): boolean {
  const t = suffixKey(String(token ?? ''))
  return !!t && MN_SUFFIX_SET.has(t)
}

/**
 * 排版参数 —— 与 styles/mongolian.css 的 --mn-word / --mn-col 一一对应。
 * canvas 里画不了 CSS（首屏的粒子文字是自己光栅化的），但规则必须同源，
 * 所以把这两个数也放在这里，改一边就得改另一边。
 *
 * MN_WORD_SPACING 只作用于 U+0020（中蒙/英蒙交界）。蒙文词界是 NNBSP，
 * 它自带 0.16em 左右字宽，`word-spacing` 对 U+202F 无效 —— 别在它上面再叠，
 * 否则词缝会是查词页的三倍宽（见 蒙古文显示规范.md）。
 */
export const MN_WORD_SPACING = 0.3
export const MN_LINE_HEIGHT = 1.4

/** 一段文字里的一个显示片段（蒙文段会再切成若干 part） */
export interface MnPart {
  text: string
  /** 本片段之前允许换行（只在词边界为 true，渲染成 <wbr />） */
  brkBefore: boolean
}

export interface MnRun {
  /** 这一段是不是蒙古文（true 时竖排） */
  mn: boolean
  parts: MnPart[]
}

/** 这个字符是否属于蒙古文（不含词间空格） */
export const isMnChar = (ch: string | undefined): boolean => !!ch && MN_CHAR.test(ch)

/** 这段文字里有没有蒙古文 */
export const hasMn = (text: string | null | undefined): boolean => MN_CHAR.test(String(text ?? ''))

/**
 * 把中蒙混排文本切成 "蒙文段 / 非蒙文段"。
 *
 * 蒙文段内部再按词边界切成 parts，并在**安全的**词边界上标 brkBefore。
 * 这样渲染层只要在 part 前放一个 <wbr />，就能让竖排长句折列，
 * 而文本内容（textContent）与原文逐字一致 —— 复制、查词、整形都不受影响。
 *
 * 安全边界 = 空格/NNBSP 后面紧跟蒙文字母，且不是：
 *   标点、FVS、MVS、ZWNJ/ZWJ（这些必须留在前一个词里）。
 */
export function mnRuns(text: string | null | undefined): MnRun[] {
  // 先统一码位：后面所有判断（词界、断点、竖排）都依赖"词间隔就是 U+202F"
  const src = mnNormalizeSpaces(text)
  const out: MnRun[] = []
  let i = 0

  while (i < src.length) {
    // ── 非蒙文：一直吃到下一个蒙文字符
    if (!MN_IN_WORD.test(src.charAt(i))) {
      let j = i + 1
      while (j < src.length && !MN_IN_WORD.test(src.charAt(j))) j++
      out.push({ mn: false, parts: [{ text: src.slice(i, j), brkBefore: false }] })
      i = j
      continue
    }

    // ── 蒙文段：词内字符 + 只有"后面还接蒙文"时才算进来的词间隔
    let j = i
    while (j < src.length) {
      const ch = src.charAt(j)
      if (MN_IN_WORD.test(ch)) {
        j++
        continue
      }
      if (MN_GAP.test(ch)) {
        let k = j
        while (k < src.length && MN_GAP.test(src.charAt(k))) k++
        if (k < src.length && MN_IN_WORD.test(src.charAt(k))) {
          j = k
          continue
        }
      }
      break
    }

    const run = src.slice(i, j)
    /* 断点位置：只记"下一段从哪个下标开始"，段文本最后再切。
       关键约定 —— **词间隔（U+202F）属于后一段**，不属于前一段：
       <wbr> 是真实元素，它把左右文本拆成两个整形单元。间隔若留在前一段，
       后一段开头的后缀就丢了 MSC 上下文（实测 ᠦᠰᠦᠭ|ᠦᠨ 会画成 ᠦᠨ 而不是 ᠦ᠋ᠨ）；
       间隔跟着后一段，后一段就是 `NNBSP + 后缀`，与整串渲染逐像素一致。 */
    const starts: number[] = [0]
    for (let p = 0; p < run.length; p++) {
      if (!MN_GAP.test(run.charAt(p))) continue
      let q = p
      while (q < run.length && MN_GAP.test(run.charAt(q))) q++
      const next = run.charAt(q)
      if (next !== '' && MN_IN_WORD.test(next) && !NO_BREAK_BEFORE.test(next)) starts.push(p)
      p = q - 1
    }

    /** 从 gap 后取一个词（到下一个词间隔为止），判断它是不是格附加成分 */
    const suffixAt = (s: number): boolean => {
      let a = s
      while (a < run.length && MN_GAP.test(run.charAt(a))) a++
      let b = a
      while (b < run.length && !MN_GAP.test(run.charAt(b))) b++
      return isMnSuffix(run.slice(a, b))
    }

    const parts: MnPart[] = starts.map((s, idx) => {
      const end = idx + 1 < starts.length ? starts[idx + 1]! : run.length
      return {
        text: run.slice(s, end),
        /* 格附加成分前面**不给断点**：它必须和词干在同一列、同一段整形里。
           段边界仍在那里，但相邻文本节点没有元素隔开，整形时是连着的。 */
        brkBefore: idx > 0 && !suffixAt(s),
      }
    })
    if (!parts.length) parts.push({ text: run, brkBefore: false })

    out.push({ mn: true, parts })
    i = j
  }

  return out
}

/**
 * 词内"连接标记"：MVS、ZWNJ、ZWJ —— 出现在 NNBSP(MSC) 之后说明这是后缀。
 *
 * 依据国标 MGC/01-01 §2.20/§2.23 与「MSC Model」：
 *   · MSC（本文里即 NNBSP）放在词干与格附加成分之间，其后接**字母**；
 *   · FVS 是"不用 MSC 的另一种编码写法"（如 1824+FVS1+1828 ≡ MSC+1824+1828），
 *     和 MSC 二选一，不会跟在 MSC 后面 —— 数据里 NNBSP+FVS 也确实是 0 例。
 * 所以这里**不含 FVS**：把 NNBSP+FVS+字母 误判成后缀只会让查词取到错的词干。
 * （FVS 仍是词内字符，在 NO_BREAK_BEFORE 里保留，绝不让它落到列首。）
 */
const MN_ATTACH_AFTER_GAP = /[\u180E\u200C\u200D]/

export interface MnWord {
  /** 原样显示用的词（保留 NNBSP / MVS，显示时不能改，否则字形会变） */
  raw: string
  /** 拿去查词典用的词（去掉尾随标点） */
  lookup: string
  /** 这个词**前面**的词间隔字符（U+202F / 空格 / ...），第一个词为空串 */
  sep: string
}

/**
 * 把蒙文句子拆成"可点的词"。
 *
 * 和普通 `split(/\s+/)` 的区别：
 *   ① NNBSP 后面紧跟 ZWJ/ZWNJ/MVS 时**不拆**——那是"后缀连接"（如 ᠰᠠᠢᠨ<NNBSP>‍ᠤᠤ）；
 *   ② NNBSP 后面是**格附加成分**（`ᠤᠨ / ᠦᠨ / ᠳᠤ / ᠳ᠋ᠦ …`，见 MN_SUFFIX_FORMS）时也不拆。
 *      后缀不是独立的词：它的字形（属格那个带点的 ᠦ᠋、与格带点的 ᠳ᠋）要靠
 *      "NNBSP + 后缀"这串码位一起选形。拆成两个节点渲染出来就是 ᠦᠨ 而不是 ᠦ᠋ᠨ。
 *   两种情况都让后缀跟着词干一起走，`raw` 保留 NNBSP（显示用），
 *   `lookup` 取词干（词典里存的是词干）。
 */
export function mnWords(text: string | null | undefined): MnWord[] {
  // 和 mnRuns 同一个入口规则：普通空格先换成 U+202F，否则查词/词距全乱
  const src = mnNormalizeSpaces(text)
  const out: MnWord[] = []
  let token = ''
  /** 当前这个词前面的词间隔（第一个词用空串表示"没有前面"） */
  let sep = ''

  /** 从 from 起取到下一个词间隔为止的一个词（不消耗） */
  const tokenAt = (from: number): string => {
    let k = from
    while (k < src.length && !MN_GAP.test(src.charAt(k))) k++
    return src.slice(from, k)
  }

  /** 词干 = 第一个"后面接连接标记或格附加成分"的 NNBSP 之前那一段 */
  const stemOf = (clean: string): string => {
    for (let i = 1; i < clean.length; i++) {
      if (clean.charAt(i) !== '\u202F') continue
      let k = i + 1
      while (k < clean.length && MN_GAP.test(clean.charAt(k))) k++
      let e = k
      while (e < clean.length && !MN_GAP.test(clean.charAt(e))) e++
      if (MN_ATTACH_AFTER_GAP.test(clean.charAt(k)) || isMnSuffix(clean.slice(k, e))) {
        return clean.slice(0, i)
      }
    }
    return clean
  }

  const flush = () => {
    const clean = token.replace(/[\u200B\uFEFF]/g, '').trim()
    token = ''
    if (!clean) return
    out.push({
      raw: clean,
      lookup: stemOf(clean).replace(/[\u1800-\u180F.,!?;:，。！？；：、]+$/u, '').trim(),
      sep,
    })
  }

  for (let i = 0; i < src.length; i++) {
    const ch = src.charAt(i)
    if (!MN_GAP.test(ch)) {
      token += ch
      continue
    }
    let j = i
    while (j < src.length && MN_GAP.test(src.charAt(j))) j++
    /* 后缀连接：NNBSP 后面是连接标记，或者是格附加成分 → 间隔留在词里，不拆 */
    const attach = MN_ATTACH_AFTER_GAP.test(src.charAt(j)) || isMnSuffix(tokenAt(j))
    if (ch === '\u202F' && attach) {
      token += src.slice(i, j)
      i = j - 1
      continue
    }
    flush()
    // 记下这个词间隔本身：排版时词距 = 这个字符的宽度 + word-spacing
    sep = src.slice(i, j)
    i = j - 1
  }
  flush()
  return out
}

/** 排版用词（给 canvas / 需要自己排版的场景） */
export interface MnLayoutWord {
  /** 原样显示，保留 NNBSP / MVS / ZWJ —— 改了字形就变 */
  text: string
  /** 这个词前面的词间隔字符（第一个词为空串） */
  gap: string
  /** 这个词前面**不允许**断列（标点、FVS/MVS、连接符） */
  glueBefore: boolean
}

/**
 * 把一句话切成"排版用词"，规则与网页里的 MnText 完全一致：
 *   · 词间隔是 U+202F 或普通空白，词内字符一个都不动（连写不变）
 *   · NNBSP 后面紧跟 ZWJ/FVS/MVS 时属于后缀，跟着前一个词（mnWords 已处理）
 *   · 词首是蒙文标点（᠀–᠅ 属 UAX#14 的 CL 类）时标 glueBefore，
 *     排版层据此不允许在这一列前面断开 —— 否则标点会跑到列首。
 */
export function mnLayoutWords(text: string | null | undefined): MnLayoutWord[] {
  return mnWords(text).map((w, i) => ({
    text: w.raw,
    gap: i === 0 ? '' : w.sep,
    glueBefore: i > 0 && NO_BREAK_BEFORE.test(w.raw.charAt(0)),
  }))
}
