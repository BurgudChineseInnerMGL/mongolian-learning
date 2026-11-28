/**
 * 教科书学习（P4.30）—— 本地优先的课程框架。
 *
 * 为什么先做本地、不建后端表：
 *   这一栏要的是「框架 + 自定义导入导出」。课程本来就是一份结构化数据
 *   （册 → 单元 → 课 → 讲解 / 字母表 / 词表），放 localStorage 就能立刻用、
 *   立刻导给别人；等确认了内容来源（种子课本 / 投稿审核）再接后端，接口层不用改。
 *
 * 和 utils/copyDraft.ts 同一套思路：
 *   · 内置示例课本在代码里（seed），用户导入的覆盖在上面；
 *   · 任何改动 250ms 防抖写进 localStorage，U+202F 原样保留；
 *   · 导入 = 整份替换，导出 = 当前完整课程，JSON 自描述、可再导入。
 *
 * 蒙文一律用 U+202F 作词界（见 蒙古文显示规范.md）。
 */
import { computed, reactive, ref } from 'vue'
import { mnNormalizeSpaces } from '@/utils/mongolian'

const STORAGE_KEY = 'mw.textbooks.v1'
const SAVED_AT_KEY = 'mw.textbooks.savedAt.v1'

/* ── 类型 ─────────────────────────────────────────────────────── */

export interface TbWord {
  text: string
  phonetic?: string
  meaning: string
  pos?: string
  examples?: string
}

/** 字母卡的例词 */
export interface TbLetterExample {
  text: string
  meaning: string
  phonetic?: string
  pos?: string
}

/** 字母原形（第一课的核心数据）。
 *  只存"字符本身"：词首/词中/词尾的形态由字体按上下文整形 —— 这是传统蒙古文
 *  编码的规定动作（同一字母不按词位存不同码位），所以卡片上的词位标注是从例词
 *  里现算的（见 components/TextbookPanel.vue）。 */
export interface TbLetter {
  char: string
  /** 拉丁转写，也是排序/检索键 */
  name: string
  /** 汉语近似音 */
  reading?: string
  /** 元音分组或"辅音" */
  group?: '后元音' | '前元音' | '中性元音' | '辅音'
  examples?: TbLetterExample[]
  note?: string
}

/** 讲解段：中文叙述 + 可选字母样本（每个字母单独一列，横排并列） */
export interface TbNote {
  title: string
  body: string[]
  chars?: string[]
}

/**
 * 课内视频（P5）：只存**播放器地址**，不存作者贴的那段 iframe。
 *
 * 存 iframe 原文等于把任意 HTML 落库、再原样吐给读者（v-html 那一套 = XSS）。
 * 所以后端只认 B 站 / YouTube / Vimeo / 腾讯视频 / 优酷的播放器地址，
 * 贴进来的是"视频页链接"或"整段 iframe"都行，解析完只留 src 里那个 URL。
 * `platform` 由后端按地址算出来，不信任客户端。
 */
export interface TbVideo {
  url: string
  platform?: string
  title?: string
}

/** 课内代码块：原样保存、原样显示（空格与缩进是语法的一部分，不做蒙文归一） */
export interface TbCode {
  code: string
  lang?: string
  title?: string
}

export interface TbLesson {
  id: string
  no: number
  title: string
  titleMn: string
  textMn?: string
  notes?: TbNote[]
  letters?: TbLetter[]
  videos?: TbVideo[]
  codes?: TbCode[]
  words: TbWord[]
}

export interface TbUnit {
  id: string
  title: string
  titleMn?: string
  lessons: TbLesson[]
}

export interface Textbook {
  id: string
  title: string
  titleMn: string
  stage?: string
  volumeNo?: number
  description?: string
  units: TbUnit[]

  /* ── 云端同步（P4.31，见 课程公开设计.md §3.2）──────────────────
     课程是**文档**，不做字段级合并：上云/拉取都是整份覆盖，
     冲突时由人决定用哪一边。这几个字段只是用来判断"现在该不该问一句"。 */
  /** 来源：内置示例 / 自己编的 / 收藏来的 */
  source?: 'builtin' | 'mine' | 'favorite'
  /** 云端那份的 id（有值 = 这册上过云） */
  cloudId?: number
  /** 上次同步时云端报的 revision */
  cloudRevision?: number
  /** 上次成功对齐的 revision；和 cloudRevision 不等就是云端有新版本 */
  syncedRevision?: number
  /** 本机改过、还没上云 */
  dirty?: boolean
  syncedAt?: string
  /** 收藏来源的公开课程 id */
  favOf?: number
}

/** 导出格式：自描述，带 kind/version，导入时校验 */
export interface TbPackage {
  kind: 'mongolian-textbook'
  version: 1
  exportedAt: string
  count: number
  textbooks: Textbook[]
}

/* ── 内置示例课本（seed）───────────────────────────────────────── */
/* 按《小学蒙古语文·一年级上册》的课序编排：第一课「蒙文字母原形」是完整课文
   （7 个元音 + 16 个基本辅音 = 23 个原形，每个配一个例词），后面的课先留示例骨架。
   例词的拼写都对着词典库核过（.verify/check-words.mjs），不是手写臆造。
   词界一律 U+202F（见 蒙古文显示规范.md）。 */

/** 第一课的字母表：原形 + 转写 + 汉语近似音 + 例词 */
const ALPHABET: TbLetter[] = [
  { char: 'ᠠ', name: 'a', reading: '啊', group: '后元音', examples: [{ text: 'ᠠᠪᠤ', phonetic: 'abu', meaning: '父亲', pos: '名词' }] },
  { char: 'ᠡ', name: 'e', reading: '诶', group: '前元音', examples: [{ text: 'ᠡᠵᠢ', phonetic: 'eji', meaning: '母亲', pos: '名词' }] },
  { char: 'ᠢ', name: 'i', reading: '衣', group: '中性元音', examples: [{ text: 'ᠢᠷᠡᠬᠦ', phonetic: 'irehü', meaning: '来', pos: '动词' }] },
  { char: 'ᠣ', name: 'o', reading: '哦（圆唇）', group: '后元音', examples: [{ text: 'ᠣᠳᠣ', phonetic: 'odo', meaning: '现在', pos: '名词' }] },
  { char: 'ᠤ', name: 'u', reading: '乌（靠后）', group: '后元音', examples: [{ text: 'ᠤᠯᠠᠭᠠᠨ', phonetic: 'ulagan', meaning: '红', pos: '形容词' }] },
  { char: 'ᠥ', name: 'ö', reading: '喔（偏前）', group: '前元音', examples: [{ text: 'ᠥᠨᠳᠥᠷ', phonetic: 'öndür', meaning: '高', pos: '形容词' }] },
  { char: 'ᠦ', name: 'ü', reading: '迂（偏后）', group: '前元音', examples: [{ text: 'ᠦᠨ᠎ᠡ', phonetic: 'ün-e', meaning: '价钱', pos: '名词' }] },

  { char: 'ᠨ', name: 'n', reading: '呢', group: '辅音', examples: [{ text: 'ᠨᠣᠮ', phonetic: 'nom', meaning: '书', pos: '名词' }] },
  { char: 'ᠪ', name: 'b', reading: '玻', group: '辅音', examples: [{ text: 'ᠪᠠᠭᠰᠢ', phonetic: 'bagši', meaning: '老师', pos: '名词' }] },
  { char: 'ᠬ', name: 'q', reading: '赫（小舌）', group: '辅音', examples: [{ text: 'ᠬᠥᠪᠡᠭᠦᠨ', phonetic: 'köbegün', meaning: '儿子', pos: '名词' }] },
  { char: 'ᠭ', name: 'g', reading: '哥（小舌）', group: '辅音', examples: [{ text: 'ᠭᠡᠷ', phonetic: 'ger', meaning: '家', pos: '名词' }] },
  { char: 'ᠮ', name: 'm', reading: '摸', group: '辅音', examples: [{ text: 'ᠮᠣᠩᠭᠣᠯ', phonetic: 'mongγol', meaning: '蒙古', pos: '名词' }] },
  { char: 'ᠯ', name: 'l', reading: '勒', group: '辅音', examples: [{ text: 'ᠯᠤᠤ', phonetic: 'luu', meaning: '龙', pos: '名词' }] },
  { char: 'ᠰ', name: 's', reading: '思', group: '辅音', examples: [{ text: 'ᠰᠣᠨᠢᠨ', phonetic: 'sonin', meaning: '新闻', pos: '名词' }] },
  { char: 'ᠱ', name: 'š', reading: '什（卷舌）', group: '辅音', examples: [{ text: 'ᠱᠠᠩ', phonetic: 'šang', meaning: '奖赏', pos: '名词' }] },
  { char: 'ᠲ', name: 't', reading: '特', group: '辅音', examples: [{ text: 'ᠲᠡᠮᠦᠷ', phonetic: 'temür', meaning: '铁', pos: '名词' }] },
  { char: 'ᠳ', name: 'd', reading: '得', group: '辅音', examples: [{ text: 'ᠳᠠᠯᠠᠢ', phonetic: 'dalai', meaning: '海', pos: '名词' }] },
  { char: 'ᠴ', name: 'č', reading: '吃', group: '辅音', examples: [{ text: 'ᠴᠠᠭ', phonetic: 'čag', meaning: '时间', pos: '名词' }] },
  { char: 'ᠵ', name: 'ǰ', reading: '知', group: '辅音', examples: [{ text: 'ᠵᠠᠮ', phonetic: 'jam', meaning: '路', pos: '名词' }] },
  { char: 'ᠶ', name: 'y', reading: '衣（半元音）', group: '辅音', examples: [{ text: 'ᠶᠠᠪᠤᠬᠤ', phonetic: 'yabuqu', meaning: '走', pos: '动词' }] },
  {
    char: 'ᠷ',
    name: 'r',
    reading: '颤音 r',
    group: '辅音',
    examples: [{ text: 'ᠭᠠᠷ', phonetic: 'γar', meaning: '手', pos: '名词' }],
    note: '固有词里不当词首，多出现在词中、词尾。',
  },
  { char: 'ᠸ', name: 'w', reading: '乌（半元音）', group: '辅音', examples: [{ text: 'ᠸᠠᠩ', phonetic: 'wang', meaning: '王', pos: '名词' }] },
  {
    char: 'ᠩ',
    name: 'ng',
    reading: '昂（鼻音）',
    group: '辅音',
    examples: [{ text: 'ᠴᠢᠩᠭᠢᠰ', phonetic: 'činggis', meaning: '成吉思', pos: '名词' }],
    note: '只出现在词中、词尾，不会起头。',
  },
]

/** 例词直接由字母表派生：一字母一词，词表就是这 23 个词 */
const alphabetWords = (): TbWord[] =>
  ALPHABET.flatMap((l) =>
    (l.examples ?? []).map((e) => ({ text: e.text, phonetic: e.phonetic, meaning: e.meaning, pos: e.pos }))
  )

const seedBook = (): Textbook => ({
  id: 'primary-1',
  title: '小学蒙古语 · 第一册',
  titleMn: 'ᠪᠠᠭᠠ ᠰᠤᠷᠭᠠᠭᠤᠯᠢ ᠶᠢᠨ ᠮᠣᠩᠭᠣᠯ ᠬᠡᠯᠡᠨ ᠨᠣᠮ',
  stage: '小学',
  volumeNo: 1,
  description: '按一年级上册课序编排：第一课是完整的「蒙文字母原形」，后面几课仍是示例骨架。可导入自己的课本替换。',
  units: [
    {
      id: 'u1',
      title: '第一单元 蒙文字母',
      titleMn: 'ᠨᠢᠭᠡᠳᠦᠭᠡᠷ ᠬᠡᠰᠡᠭ ᠮᠣᠩᠭᠣᠯ ᠦᠰᠦᠭ',
      lessons: [
        {
          id: 'l1',
          no: 1,
          title: '第 1 课 蒙文字母原形',
          titleMn: 'ᠨᠢᠭᠡᠳᠦᠭᠡᠷ ᠬᠢᠴᠢᠶᠡᠯ ᠦᠰᠦᠭ ᠦᠨ ᠦᠨᠳᠦᠰᠦᠨ ᠳᠦᠷᠰᠦ',
          /* 课内视频（P5）：B 站播放器地址，只存 src 里的 URL。
             换成视频页链接（www.bilibili.com/video/BV...）也能认，前后端都会换成播放器地址。 */
          videos: [
            {
              url: 'https://player.bilibili.com/player.html?isOutside=true&aid=1651813755&bvid=BV1Fj421o7Lw&cid=1472425848&p=1&high_quality=1&danmaku=0',
              platform: 'B 站',
              title: '第一课 字母书写示范',
            },
          ],
          notes: [
            {
              title: '这一课学什么',
              body: [
                '传统蒙古文竖着写：从上往下成列，列从左往右排。字母在词里前后连着写，所以同一个字母落在词首、词中、词尾，写出来的样子并不相同。',
                '单独拿出来、不带前后文的样子叫「原形」（也叫独立形）。认字从原形开始：先把原形认熟，再看它在词里怎么变形。',
                '本课范围是 7 个元音 + 16 个基本辅音，共 23 个原形。p、f、k、c、z 一类只用在借词里的字母，后面再学。',
              ],
            },
            {
              title: '七个元音，分三组',
              body: [
                '后元音 3 个、前元音 3 个、中性 1 个。分组不是为了背顺序，是为了「接词尾」：后元音的词接后元音的词尾，前元音的词接前元音的词尾，这就是元音和谐。',
                '下面七个从左到右是后元音、前元音两组，最后一个中性，两组词里都能出现。',
                '对照着听：左边三个舌位靠后，中间三个靠前；最后两个（汉语里没有对应音）唇形最要紧，要多跟读。',
              ],
              chars: ['ᠠ', 'ᠣ', 'ᠤ', 'ᠡ', 'ᠥ', 'ᠦ', 'ᠢ'],
            },
            {
              title: '辅音成对记，只差一笔',
              body: [
                '有些辅音字形只差一两笔，成对记比单个死记快得多：',
                's 与 š：š 比 s 多两点。',
                'č 与 ǰ：ǰ 比 č 多两点。',
                't 与 d：d 在 t 的左边多一小撇。',
                'q 与 g 也是一对（小舌音的清浊），字形差别小，靠例词记更牢。',
                '其余 n、b、m、l、y、r、w、ng 各有各的字形，一个个认。',
              ],
            },
            {
              title: '认字形的三个抓手',
              body: [
                '一看字头：七个元音全靠字头分家 —— 开口（a、e）、带钩（o、u）、带齿（ö、ü）。字头认住了，元音就不会串。',
                '二看齿数：竖干上的锯齿有几个，一眼数清，这是辅音最明显的特征。',
                '三看收尾：有没有往下拖的尾巴、有没有点。',
                '蒙古文没有大小写，也没有印刷体和手写体两套字形（手写只是把竖干连成笔锋），认准一套就够用。',
              ],
            },
            {
              title: '这一课的作业',
              body: [
                '按三组把 7 个元音念三遍、写三遍。',
                '把 23 个原形认到「遮住名称也能报出读音」。',
                '打开「词表」，把 23 个例词读到不看汉语也认识。',
                '点「加入词本」，这课的例词会进自己的单词本，明天复习先过这一课。',
              ],
            },
          ],
          letters: ALPHABET,
          words: alphabetWords(),
        },
        {
          id: 'l2',
          no: 2,
          title: '第 2 课 我的家乡',
          titleMn: 'ᠬᠣᠶᠠᠷᠳᠤᠭᠠᠷ ᠬᠢᠴᠢᠶᠡᠯ ᠮᠢᠨ᠎ᠡ ᠨᠤᠲᠤᠭ',
          textMn: 'ᠮᠢᠨ᠎ᠡ ᠨᠤᠲᠤᠭ ᠰᠠᠶᠢᠨ ᠪᠠᠶᠢᠨ᠎ᠠ᠃',
          words: [
            { text: 'ᠨᠤᠲᠤᠭ', phonetic: 'nutug', meaning: '家乡', pos: '名词' },
            { text: 'ᠰᠠᠶᠢᠨ', phonetic: 'sayin', meaning: '好', pos: '形容词' },
            { text: 'ᠪᠠᠶᠢᠨ᠎ᠠ', phonetic: 'bayina', meaning: '有', pos: '动词' },
            { text: 'ᠮᠢᠨ᠎ᠡ', phonetic: 'mine', meaning: '我的', pos: '代词' },
          ],
        },
      ],
    },
    {
      id: 'u2',
      title: '第二单元 我的家乡',
      titleMn: 'ᠬᠣᠶᠠᠷᠳᠤᠭᠠᠷ ᠬᠡᠰᠡᠭ ᠮᠢᠨ᠎ᠡ ᠨᠤᠲᠤᠭ',
      lessons: [
        {
          id: 'l3',
          no: 3,
          title: '第 3 课 我的家',
          titleMn: 'ᠭᠤᠷᠪᠠᠳᠤᠭᠠᠷ ᠬᠢᠴᠢᠶᠡᠯ ᠮᠢᠨ᠎ᠡ ᠭᠡᠷ',
          textMn: 'ᠮᠢᠨ᠎ᠡ ᠭᠡᠷ ᠡᠵᠢ ᠠᠪᠤ ᠪᠠᠶᠢᠨ᠎ᠠ᠃',
          words: [
            { text: 'ᠭᠡᠷ', phonetic: 'ger', meaning: '家', pos: '名词' },
            { text: 'ᠡᠵᠢ', phonetic: 'eji', meaning: '母亲', pos: '名词' },
            { text: 'ᠠᠪᠤ', phonetic: 'abu', meaning: '父亲', pos: '名词' },
            { text: 'ᠪᠠᠶᠢᠨ᠎ᠠ', phonetic: 'bayina', meaning: '有', pos: '动词' },
          ],
        },
      ],
    },
    {
      id: 'u3',
      title: '第三单元 在学校',
      titleMn: 'ᠭᠤᠷᠪᠠᠳᠤᠭᠠᠷ ᠬᠡᠰᠡᠭ ᠰᠤᠷᠭᠠᠭᠤᠯᠢ ᠳᠤ',
      lessons: [
        {
          id: 'l4',
          no: 4,
          title: '第 4 课 老师与学生',
          titleMn: 'ᠳᠥᠷᠪᠡᠳᠦᠭᠡᠷ ᠬᠢᠴᠢᠶᠡᠯ ᠪᠠᠭᠰᠢ ᠰᠤᠷᠪᠠᠭᠴᠢ',
          textMn: 'ᠪᠠᠭᠰᠢ ᠰᠤᠷᠪᠠᠭᠴᠢ ᠳᠦ ᠬᠡᠯᠡᠨ᠎ᠡ᠃',
          words: [
            { text: 'ᠪᠠᠭᠰᠢ', phonetic: 'bagshi', meaning: '老师', pos: '名词' },
            { text: 'ᠰᠤᠷᠪᠠᠭᠴᠢ', phonetic: 'surbagchi', meaning: '学生', pos: '名词' },
            { text: 'ᠬᠡᠯᠡᠬᠦ', phonetic: 'kelehu', meaning: '说', pos: '动词' },
          ],
        },
        {
          id: 'l5',
          no: 5,
          title: '第 5 课 读书',
          titleMn: 'ᠲᠠᠪᠤᠳᠤᠭᠠᠷ ᠬᠢᠴᠢᠶᠡᠯ ᠨᠣᠮ ᠤᠩᠰᠢᠬᠤ',
          textMn: 'ᠰᠤᠷᠪᠠᠭᠴᠢ ᠨᠣᠮ ᠤᠩᠰᠢᠨ᠎ᠠ᠃',
          words: [
            { text: 'ᠨᠣᠮ', phonetic: 'nom', meaning: '书', pos: '名词' },
            { text: 'ᠤᠩᠰᠢᠬᠤ', phonetic: 'ungshihu', meaning: '读', pos: '动词' },
            { text: 'ᠰᠤᠷᠪᠠᠭᠴᠢ', phonetic: 'surbagchi', meaning: '学生', pos: '名词' },
          ],
        },
      ],
    },
  ],
})

const SEED_BOOK = seedBook()
const DEFAULT_TEXTBOOKS: Textbook[] = [SEED_BOOK]

/* ── 本地存储 ─────────────────────────────────────────────────── */

/** 内置课本的版本号：改了 seed 就 +1。
 *  本地存的是"整份课程"，光改代码不会更新已经躺在 localStorage 里的旧课本，
 *  所以要带版本号做一次迁移（只替换内置那册，用户自己导入的课本一律不动）。 */
const SEED_VERSION = 4

type Stored = { v: number; books: Textbook[] }

function readSavedAt(): number {
  try {
    const n = Number(localStorage.getItem(SAVED_AT_KEY))
    return Number.isFinite(n) && n > 0 ? n : 0
  } catch {
    return 0
  }
}
export const lastSavedAt = ref<number>(readSavedAt())
export const saving = ref(false)

function readRaw(): Stored | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    // v1 的老格式就是裸数组
    if (Array.isArray(parsed)) return { v: 1, books: parsed as Textbook[] }
    const p = parsed as Partial<Stored>
    if (!p || !Array.isArray(p.books)) return null
    return { v: Number(p.v) || 1, books: p.books as Textbook[] }
  } catch {
    return null
  }
}

function writeNow(books: Textbook[], version: number) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: version, books }))
    const now = Date.now()
    localStorage.setItem(SAVED_AT_KEY, String(now))
    lastSavedAt.value = now
  } catch {
    /* 隐私模式/超配额：本次会话仍然生效 */
  }
}

const stored = readRaw()

/** 当前课程：本地有就用本地（哪怕是空数组 = 用户清掉了示例），否则内置 */
export const textbooks = reactive<Textbook[]>(
  stored ? stored.books : DEFAULT_TEXTBOOKS.map((b) => structuredClone(b))
)

/** 内置课本升级：本地有同 id 的内置册就换成新版，没有（用户删了）就不硬塞回来 */
if (!stored || stored.v < SEED_VERSION) {
  const i = textbooks.findIndex((b) => b.id === SEED_BOOK.id)
  if (stored && i >= 0) textbooks[i] = structuredClone(SEED_BOOK)
  writeNow([...textbooks], SEED_VERSION)
}

export const textbookCount = computed(() => textbooks.length)
export const lessonCount = computed(() =>
  textbooks.reduce((n, b) => n + b.units.reduce((m, u) => m + u.lessons.length, 0), 0)
)

let timer: ReturnType<typeof setTimeout> | undefined
function persist() {
  saving.value = true
  clearTimeout(timer)
  timer = setTimeout(() => {
    try {
      writeNow([...textbooks], SEED_VERSION)
    } finally {
      saving.value = false
    }
  }, 250)
}

/** 蒙文词界归一，导入/编辑都过一遍，保证和词典、校对台同一字符集 */
function normalizeBook(b: Textbook): Textbook {
  const mn = (s?: string) => (s ? mnNormalizeSpaces(s) : s)
  return {
    ...b,
    titleMn: mn(b.titleMn) ?? '',
    units: (b.units ?? []).map((u) => ({
      ...u,
      titleMn: mn(u.titleMn),
      lessons: (u.lessons ?? []).map((l) => ({
        ...l,
        titleMn: mn(l.titleMn) ?? '',
        textMn: mn(l.textMn),
        notes: l.notes?.map((n) => ({
          ...n,
          body: (n.body ?? []).map((line) => mn(line) ?? ''),
          chars: n.chars?.map((c) => mn(c) ?? '').filter(Boolean),
        })),
        letters: l.letters?.map((x) => ({
          ...x,
          char: mn(x.char) ?? '',
          examples: x.examples?.map((e) => ({ ...e, text: mn(e.text) ?? '' })),
        })),
        /* 视频标题是人写的，按蒙文词界归一；地址原样（地址里没有蒙文，也不能改） */
        videos: l.videos
          ?.map((v) => ({ ...v, title: mn(v.title), url: String(v.url ?? '').trim() }))
          .filter((v) => v.url),
        /* 代码原样：只统一换行、去掉首尾空行 —— 空格和缩进必须一动不动 */
        codes: l.codes
          ?.map((c) => ({
            ...c,
            title: mn(c.title),
            code: String(c.code ?? '').replace(/\r\n?/g, '\n').replace(/^\n+/, '').replace(/\s+$/, ''),
          }))
          .filter((c) => c.code.trim()),
        words: (l.words ?? []).map((w) => ({
          ...w,
          text: mn(w.text) ?? '',
          examples: mn(w.examples),
        })),
      })),
    })),
  }
}

/* ── 编辑 ─────────────────────────────────────────────────────── */

export function replaceAll(books: Textbook[]): number {
  const clean = books.map(normalizeBook)
  textbooks.splice(0, textbooks.length, ...clean)
  persist()
  return clean.length
}

export function addBook(book: Textbook) {
  textbooks.push(normalizeBook(book))
  persist()
}

export function removeBook(id: string) {
  const i = textbooks.findIndex((b) => b.id === id)
  if (i >= 0) textbooks.splice(i, 1)
  persist()
}

export function restoreSeed() {
  replaceAll(DEFAULT_TEXTBOOKS.map((b) => structuredClone(b)))
}

/* ── 导入 / 导出 ──────────────────────────────────────────────── */

/** 导出当前全部课程（可只导某几册） */
export function exportPackage(ids?: string[]): TbPackage {
  const picked = ids?.length ? textbooks.filter((b) => ids.includes(b.id)) : [...textbooks]
  return {
    kind: 'mongolian-textbook',
    version: 1,
    exportedAt: new Date().toISOString(),
    count: picked.length,
    textbooks: JSON.parse(JSON.stringify(picked)) as Textbook[],
  }
}

/** 导入课程包。mode=replace 整份替换 / append 追加（同 id 覆盖） */
export function importPackage(text: string, mode: 'replace' | 'append' = 'replace'): number {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('这不是有效的 JSON 文件')
  }
  const p = parsed as Partial<TbPackage>
  if (!p || p.kind !== 'mongolian-textbook' || !Array.isArray(p.textbooks)) {
    throw new Error('不是教科书课程包（缺少 kind / textbooks）')
  }
  const books = p.textbooks
    .filter((b): b is Textbook => Boolean(b && typeof b === 'object' && b.id && Array.isArray(b.units)))
    .map(normalizeBook)
  if (!books.length) throw new Error('文件里没有可导入的课程')
  if (mode === 'replace') return replaceAll(books)

  // append：同 id 覆盖，其余追加
  for (const b of books) {
    const i = textbooks.findIndex((x) => x.id === b.id)
    if (i >= 0) textbooks[i] = b
    else textbooks.push(b)
  }
  persist()
  return books.length
}


/* ══════════════════════════════════════════════════════════════════
   云端同步（P4.31）
   规则只有三条：上云 = 整份覆盖；拉取 = 整份覆盖；谁都没改就静默对齐。
   状态是**算出来的**，不落库 —— 少一个能写歪的字段。
   ══════════════════════════════════════════════════════════════════ */

export type SyncState = 'local' | 'synced' | 'dirty' | 'remoteNewer' | 'conflict'

export function syncStateOf(b: Textbook): SyncState {
  if (!b.cloudId) return 'local'
  const remoteChanged = Number(b.cloudRevision ?? 0) > Number(b.syncedRevision ?? 0)
  if (b.dirty && remoteChanged) return 'conflict'
  if (b.dirty) return 'dirty'
  if (remoteChanged) return 'remoteNewer'
  return 'synced'
}

/** 本机 id：时间戳 + 随机后缀。云端不认这个 id，它只是本机的身份 */
export function newLocalId(): string {
  return `tb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

/** 编完一课/改完元数据后调一次：标脏 + 落盘 */
export function markDirty(id?: string) {
  for (const b of textbooks) {
    if (!id || b.id === id) if (b.cloudId) b.dirty = true
  }
  persist()
}

/**
 * 把云端的整份 payload 落到本机。
 *   · 有 cloudId 对应的本机册 → 整份替换（本机的编辑会被覆盖，调用方必须先确认）
 *   · 没有 → 追加一册新的
 * 返回落到本机的那册。
 */
export function applyRemoteBook(payload: Textbook, cloud: { id: number; revision: number; title?: string }): Textbook {
  const clean = normalizeBook(payload)
  const incoming: Textbook = {
    ...clean,
    id: newLocalId(),
    source: 'mine',
    cloudId: cloud.id,
    cloudRevision: cloud.revision,
    syncedRevision: cloud.revision,
    dirty: false,
    syncedAt: new Date().toISOString(),
  }
  const i = textbooks.findIndex((b) => b.cloudId === cloud.id)
  const existing = i >= 0 ? textbooks[i] : null
  if (existing) {
    /* 保留本机的 id 与收藏来源 —— 学习进度按 cloudId 存，所以这两样不影响进度 */
    incoming.id = existing.id
    incoming.favOf = existing.favOf
    if (existing.source === 'favorite') incoming.source = 'favorite'
    textbooks[i] = incoming
  } else {
    textbooks.push(incoming)
  }
  persist()
  return incoming
}

/** 第一次上云成功后：把本机这册与云端 id 关联起来 */
export function attachCloud(localId: string, cloud: { id: number; revision: number }) {
  const b = textbooks.find((x) => x.id === localId)
  if (!b) return
  b.cloudId = cloud.id
  b.cloudRevision = cloud.revision
  b.syncedRevision = cloud.revision
  b.dirty = false
  b.syncedAt = new Date().toISOString()
  if (!b.source) b.source = b.id === SEED_BOOK.id ? 'builtin' : 'mine'
  persist()
}

/** 上云成功（整份覆盖）后对齐版本号 */
export function markCloudSynced(localId: string, revision: number) {
  const b = textbooks.find((x) => x.id === localId)
  if (!b) return
  b.cloudRevision = revision
  b.syncedRevision = revision
  b.dirty = false
  b.syncedAt = new Date().toISOString()
  persist()
}

/** 解除关联（保留本机这份，之后各走各的） */
export function detachCloud(localId: string) {
  const b = textbooks.find((x) => x.id === localId)
  if (!b) return
  delete b.cloudId
  delete b.cloudRevision
  delete b.syncedRevision
  delete b.syncedAt
  delete b.dirty
  persist()
}

/* ══════════════════════════════════════════════════════════════════
   学习进度（本机）
   只记"哪几课学完了 + 上次学到哪"，**不跟着课程复制走**，也不进公开快照：
   词级的记忆状态是 wordbooks 的 SRS 的事，课程不该再造一份。
   键优先用 cloudId —— 换设备登录后同一册课能对上进度。
   ══════════════════════════════════════════════════════════════════ */

const PROGRESS_KEY = 'mw.course.progress.v1'

export interface BookProgress {
  lastLessonId?: string
  done: string[]
  updatedAt: string
}

function readProgress(): Record<string, BookProgress> {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : null
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, BookProgress>) : {}
  } catch {
    return {}
  }
}

export const progress = reactive<Record<string, BookProgress>>(readProgress())

export const progressKey = (b: Textbook) => (b.cloudId ? `c${b.cloudId}` : `l${b.id}`)

export function progressOf(b: Textbook): BookProgress {
  return progress[progressKey(b)] ?? { done: [], updatedAt: '' }
}

export function doneCount(b: Textbook): number {
  return progressOf(b).done.length
}

function saveProgress() {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress))
  } catch {
    /* 隐私模式：本次会话仍然生效 */
  }
}

export function setLastLesson(b: Textbook, lessonId: string) {
  const key = progressKey(b)
  const cur = progress[key] ?? { done: [], updatedAt: '' }
  progress[key] = { ...cur, lastLessonId: lessonId, updatedAt: new Date().toISOString() }
  saveProgress()
}

export function toggleLessonDone(b: Textbook, lessonId: string) {
  const key = progressKey(b)
  const cur = progress[key] ?? { done: [], updatedAt: '' }
  const done = cur.done.includes(lessonId) ? cur.done.filter((x) => x !== lessonId) : [...cur.done, lessonId]
  progress[key] = { ...cur, done, lastLessonId: lessonId, updatedAt: new Date().toISOString() }
  saveProgress()
}

/**
 * 从云端整份覆盖本机进度（P3 跨设备续学）。
 * 云端那份是"本机上次推上去的样子"，直接盖上就行 —— 进度不做双向合并，
 * 见 backend/src/routes/courses.mjs 里那段说明。
 */
export function replaceProgress(b: Textbook, done: string[], updatedAt: string) {
  const key = progressKey(b)
  progress[key] = { lastLessonId: progress[key]?.lastLessonId, done: [...done], updatedAt }
  saveProgress()
}

/**
 * 复制一份本机课程（P3「两边都留」）—— 冲突时不想丢掉任何一边，
 * 就把本机这份改名另存，原册留给云端版本。
 * 副本没有 cloudId：它是"新的一册"，上不上云由用户决定。
 */
export function duplicateLocal(localId: string, suffix = '（本机副本）'): Textbook | null {
  const src = textbooks.find((x) => x.id === localId)
  if (!src) return null
  const copy = JSON.parse(JSON.stringify(src)) as Textbook
  copy.id = newLocalId()
  copy.title = `${src.title}${suffix}`.slice(0, 80)
  copy.source = 'mine'
  copy.dirty = true
  delete copy.cloudId
  delete copy.cloudRevision
  delete copy.syncedRevision
  delete copy.syncedAt
  delete copy.favOf
  /* 单元 / 课的 id 也要换，否则同一册内容在两份之间 id 撞车
     （进度记的是 lessonId，撞了会一份勾上另一份也跟着变） */
  copy.units.forEach((u, ui) => {
    u.id = `${copy.id}-u${ui + 1}`
    u.lessons.forEach((l, li) => {
      l.id = `${u.id}-l${li + 1}`
    })
  })
  textbooks.push(copy)
  persist()
  return copy
}
