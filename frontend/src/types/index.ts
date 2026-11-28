import type { Textbook } from '@/utils/textbookLocal'

export interface Word {
  id: number
  text: string
  phonetic?: string
  meanings: Meaning[]
  createdAt: string
}

export interface Meaning {
  partOfSpeech: string
  definition: string
  translation: string
}

export interface Phrase {
  id: number
  text: string
  meaning: string
  type?: string
}

export interface Sentence {
  id: number
  text: string
  translation: string
  source?: string
}

export interface WordDetail extends Word {
  phrases: Phrase[]
  sentences: Sentence[]
  relations: {
    type: 'synonym' | 'antonym' | 'root' | 'related'
    word: Word
  }[]
}

export interface Paginated<T> {
  items: T[]
  nextCursor: string | null
}

/** 后端返回的登录用户（对应 backend/src/db.mjs 的 toPublicUser） */
/** 背单词的题型（计划里可开关） */
export type StudyModeId = 'card' | 'choice' | 'spell' | 'cloze'

/** 显示类偏好（随用户资料云同步；对应 backend users.settings JSON 列）。
 *  这些以前存在本机 localStorage，现在统一搬到后端，换设备也是同一套。 */
export interface UserSettings {
  /** 横排文字大小（根字号倍率；rem 尺寸都跟着变） */
  uiScale: number
  /** 蒙古文大小倍率（只作用于蒙文块，默认 1.15 比横排文字大一点） */
  mnScale: number
  /** 个人页横幅高度（px） */
  bannerHeight: number
  /** 个人页横幅是否收起 */
  bannerCollapsed: boolean
  /** 查词范围：all/text/meaning/phrase/example/note/tags */
  searchScope: string
  /** 查词匹配方式：fuzzy/exact */
  searchMatch: string
  /** 查词框是否竖排 */
  searchVertical: boolean
  /** 导航栏收起（只留一条窄栏，点一下展开） */
  navCollapsed: boolean
  /** 导航栏横排（贴在顶部；false = 竖排在左侧） */
  navHorizontal: boolean
  /** 内容底不透明度（0.86–1）：面板/卡片的实心程度。
   *  下限抬到 0.86 是「可读性保护」——再透就压不住背景花纹了；
   *  想看见背景请调 bgBlur / bgScrim，它们只柔化背景、不牺牲文字对比。 */
  glassAlpha: number
  /** 背景虚化（px，0–20）：只作用于背景照片那一层，内容永远是清晰的 */
  bgBlur: number
  /** 背景蒙版浓度（0–0.85）：越大背景越淡，字越清楚 */
  bgScrim: number
  /** 内容底色：纯白 / 米白 / 淡蓝 */
  contentTint: ContentTint
  /** 文字对比度：标准 / 加强（加强会把文字再压深一档、描边加实） */
  contrast: ContrastLevel
  /** 界面风格：简约 / Aero / Win11 / Win98 / WinXP（只换外观，不动数据与排版） */
  skin: SkinId

  /* ── 全局文字格式（汉字 / 蒙文分开调）──────────────────────── */
  /** 汉字与界面文字字体：auto = 跟随界面风格，其余见 ZH_FONTS */
  zhFont: ZhFontId
  /** 蒙古文字体：见 MN_FONTS（baiti 是内置的蒙古文白体） */
  mnFont: MnFontId
  /** 汉字字重：300–700（很多中文字体只有 400/700，中间档由浏览器合成） */
  zhWeight: number
  /** 汉字字距（em，0–0.12）：只影响正文与界面文字，不影响图标 */
  zhTrack: number
  /** 汉字行距（倍数，1.4–2.2）：只接管成段的正文，按钮/标题保持原样 */
  zhLine: number
  /** 蒙古文字重：400–700（白体只有 400，加粗是浏览器合成的） */
  mnWeight: number
  /** 蒙古文词距（em，0–0.8）：只拉开词与词之间。
   *  蒙文字母是连写的，**没有**字距可调 —— 见 styles/mongolian.css 文件头。 */
  mnTrack: number
  /** 蒙古文列距（倍数，1.0–2.2）：竖排时是列与列之间的距离（相当于横排的行距） */
  mnLine: number
  /** 输入框默认方向：h 横排 / v 竖排。
   *  输入传统蒙古文必须竖排（横排时字形会挤成一条细柱）；
   *  单个输入框可在界面上用右上角的切换钮单独覆盖，那个覆盖存在浏览器本地。 */
  inputDir: InputDir
}

/** 输入框方向（横排 / 竖排） */
export type InputDir = 'h' | 'v'

/** 界面风格（对应 styles/skins.css 里的 html[data-skin=...]）
 *  · minimal 简约：白纸面 + 细线 + 无阴影
 *  · aero    Aero：毛玻璃 + 切角 + 绿色点缀（默认，也是原来那套）
 *  · win11   Fluent / Mica：半透明哑光 + 8px 圆角 + 蓝色强调
 *  · win98   银灰 3D 凸起 + 方角 + 深蓝标题栏
 *  · winxp   Luna 蓝：蓝天绿丘桌面 + 渐变蓝标题栏 + 米色窗口 */
export type SkinId = 'minimal' | 'aero' | 'win11' | 'win98' | 'winxp'

/** 汉字/界面字体 ID —— 具体字体栈定义在 stores/settings.ts 的 ZH_FONTS。
 *  auto 表示不覆盖，交给界面风格的默认字体（这样切皮肤才有意义）。 */
export type ZhFontId = 'auto' | 'yahei' | 'simsun' | 'simhei' | 'kaiti' | 'dengxian' | 'system'

/** 蒙古文字体 ID —— 具体字体栈定义在 MN_FONTS。
 *  baiti 是随包内置的蒙古文白体（560KB，必然可用）；
 *  noto / menk 需要系统里装了对应字体，设置面板会实时探测并标注"未安装"。 */
export type MnFontId = 'baiti' | 'noto' | 'menk' | 'system'

/** 内容底色（可读性设置）—— 只改"内容面"的底色，不改背景 */
export type ContentTint = 'white' | 'cream' | 'sky'
/** 文字对比度档位 */
export type ContrastLevel = 'normal' | 'strong'

export interface AuthUser {
  id: number
  username: string
  displayName: string
  email: string | null
  bio: string | null
  avatar: string | null
  /** 上次更换头像的时间 —— 服务端据此做"每分钟一次"的冷却，前端显示倒计时 */
  avatarUpdatedAt?: string | null
  /** 个人页横幅图 */
  banner?: string | null
  bannerUpdatedAt?: string | null
  /** 自定义页面背景（整屏铺底；null = 用默认渐变底） */
  background?: string | null
  backgroundUpdatedAt?: string | null
  dailyNew: number
  dailyReview: number
  /** 每日复习上限，0 = 不封顶 */
  reviewLimit: number
  /** 出题顺序：到期优先 / 随机出现 */
  orderMode: 'smart' | 'random'
  /** 启用的题型 */
  modes: StudyModeId[]
  /** 是否把已掌握的词混进来（重复背诵） */
  mixMastered: boolean
  /** 本轮答错的词是否自动排回队尾再考一遍（默认 true） */
  recycleWrong?: boolean
  /** 显示类偏好（界面缩放 / 横幅高度 / 查词偏好）—— 随用户资料云同步 */
  settings?: UserSettings
  /** user | admin：站主才能在设置面板里看到审核卡（后端仍会再校验） */
  role?: 'user' | 'admin'
  /** 账号密保（P4.12）：设了才有值；答案只存哈希，永远不返回 */
  secQuestion?: string
  secUpdatedAt?: string | null
  /** 会员到期时间（null = 没开通过）。是不是会员看 isVip，不自己算 */
  vipUntil?: string | null
  vipSource?: string | null
  isVip?: boolean
  /** 精细记忆曲线（只有会员才回；非会员为 null） */
  srs?: SrsParams | null
  createdAt: string
}

/** 单词本可见性（作者意图）与审核状态（站主裁决）—— 见 公开词库设计.md */
export type BookVisibility = 'private' | 'unlisted' | 'public' | 'hidden'
export type ReviewStatus = 'none' | 'pending' | 'approved' | 'rejected'
/** 单词本分类（公共资源左栏的筛选项；'' = 未分类）。取值与 backend/src/routes/wordbooks.mjs 的 BOOK_CATEGORIES 一致 */
export type BookCategory = 'basic' | 'theme' | 'grammar' | 'spoken' | 'reading' | 'exam' | 'other'

/** 单词本 */
export interface Wordbook {
  id: number
  name: string
  description: string
  entryCount: number
  noteCount: number
  /** private 默认；unlisted = 链接可见（不审核）；public = 走站主审核 */
  visibility: BookVisibility
  /** 只有 public + approved 才会进公共列表 */
  reviewStatus: ReviewStatus
  /** 被拒绝时的原因（站主填，作者能看到） */
  reviewNote: string
  /** 公开/被收藏时是否带上笔记 */
  includeNotes: boolean
  /** 公开页标题/说明（留空则用 name/description） */
  publicTitle: string
  publicDescription: string
  /** 分类（'' = 未分类） */
  category: BookCategory | ''
  /** 来源：'' 手建 | 'weak' 系统生成的错词本（P4.18） */
  source?: '' | 'weak'
  /** 分享码（'' = 还没生成）。对外只给码，不给可遍历的 /s/:id */
  shareCode: string
  /** 过审时间 */
  publishedAt: string | null
  /** 被收藏次数（收藏功能 P3 落地后维护） */
  favoriteCount: number
  createdAt: string
  updatedAt: string
}

/** 站主后台审核的那一条。两类内容合并成一条待审流，用 kind 区分（P4.10） */
export interface ReviewAuthor {
  id: number
  username: string
  displayName: string
  avatar: string | null
}

export interface WordPreview {
  text: string
  phonetic: string
  meaning: string
  note: string
  tags: string[]
}

export interface GrammarPreview {
  text: string
  summary: string
  category: string
}

export interface BookReviewItem {
  kind: 'wordbook'
  book: Wordbook
  author: ReviewAuthor
  preview: WordPreview[]
}

export interface GrammarReviewItem {
  kind: 'grammar'
  book: GrammarBook
  author: ReviewAuthor
  preview: GrammarPreview[]
}

export interface CourseReviewItem {
  kind: 'course'
  book: CourseBook
  author: ReviewAuthor
  /** 预览用 { text: 课名, summary: 单元, category: 'N 词' } 这一种形状 */
  preview: { text: string; summary: string; category: string }[]
}

export type ReviewItem = BookReviewItem | GrammarReviewItem | CourseReviewItem

/* ── 语法册（P4.10）─────────────────────────────────────────────
   和单词本同构：可见性 / 审核 / 收藏 / 分享码都是一套字段，
   差别只有 isSystem（内置库，所有人可读）和条目结构。 */

/** 语法分类元数据（后端 GET /api/grammar/categories） */
export interface GrammarCategoryMeta {
  id: string
  label: string
  en: string
  note: string
}

/** 语法例句：蒙文 + 中文 + 可选说明 */
export interface GrammarExample {
  mn: string
  zh: string
  note?: string
}

/** 语法表格：表头 + 行（八格变化表这类） */
export interface GrammarTable {
  head: string[]
  rows: string[][]
}

export interface GrammarEntry {
  id: number
  bookId: number
  /** 分类 id，取值见 GrammarCategoryMeta；'' 只在脏数据里出现 */
  category: string
  title: string
  en: string
  summary: string
  /** 正文段落（多段） */
  body: string[]
  table: GrammarTable | null
  examples: GrammarExample[]
  tips: string[]
  /** 展示方向（P4.12）：v = 正文与例句竖排（传统蒙文），h = 横排 */
  dir: 'h' | 'v'
  sortOrder: number
  createdAt: string
  updatedAt: string
}

/** 语法册（我的 / 内置） */
export interface GrammarBook {
  id: number
  name: string
  description: string
  /** true = 内置语法库：所有人可读，只有站主能改，不能删 */
  isSystem: boolean
  entryCount: number
  visibility: BookVisibility
  reviewStatus: ReviewStatus
  reviewNote: string
  publicTitle: string
  publicDescription: string
  publishedAt: string | null
  favoriteCount: number
  /** 分享码（'' = 还没生成） */
  shareCode: string
  createdAt: string
  updatedAt: string
}

/** 公共语法册（对外投影：没有审核备注等私有字段） */
export interface PublicGrammar {
  id: number
  name: string
  description: string
  entryCount: number
  isSystem: boolean
  publicTitle: string
  publishedAt: string | null
  favoriteCount: number
  shareCode: string
  author: { id: number; displayName: string; avatar: string | null }
  favorited: boolean
  ownBookId: number | null
  mine: boolean
}

/** 公共语法册左栏计数（GET /api/public/grammar/facets） */
export interface PublicGrammarFacets {
  authors: PublicFacetAuthor[]
  totals: { all: number; mine: number; favorited: number }
  loggedIn: boolean
}

/* ── 站主后台（/admin 页面，对应 backend/src/routes/admin.mjs 后半段）──── */

/** 后台概览：一次给齐首页那排数字（GET /api/admin/overview） */
export interface AdminOverview {
  users: {
    total: number
    admins: number
    newToday: number
    newWeek: number
  }
  books: {
    total: number
    private: number
    unlisted: number
    public: number
    hidden: number
    pending: number
    approved: number
    rejected: number
  }
  entries: number
  favorites: number
  /** 语法册统计（P4.10） */
  grammar: {
    total: number
    pending: number
    approved: number
    rejected: number
    /** 内置库数量（正常是 1） */
    system: number
    entries: number
  }
  /** 笔记本统计（P4.20；后台概览卡 P4.26） */
  notebooks: {
    total: number
    locked: number
    shared: number
    audio: number
    pages: number
  }
  /** 会员统计（P4.20；后台概览卡 P4.26） */
  vip: {
    active: number
    expiring: number
    /** 还能用的兑换码个数 */
    codes: number
    /** 这些码剩余可用次数之和 */
    codeUses: number
  }
  studyToday: {
    learners: number
    newCount: number
    reviewCount: number
  }
  /** 问题反馈统计（P4.12）：后台导航的红点读 open */
  feedback: {
    total: number
    open: number
    replied: number
    closed: number
  }
  /** 最近 7 天（有记录的天才出现，可能少于 7 条） */
  trend: { day: string; learners: number; newCount: number; reviewCount: number }[]
}

/** 后台用户列表里的一条（GET /api/admin/users）—— 故意**不含 email** */
export interface AdminUser {
  id: number
  username: string
  displayName: string
  avatar: string | null
  role: 'user' | 'admin'
  createdAt: string
  bookCount: number
  entryCount: number
  /** 最近一次登录时间（sessions 里最新的那条），没登录过为 null */
  lastLoginAt: string | null
}

/** 后台词本列表里的一条（GET /api/admin/wordbooks）—— 含私有的，全站通看 */
export interface AdminBook {
  book: Wordbook
  author: { id: number; username: string; displayName: string; avatar: string | null }
  noteCount: number
}

/** 后台语法册列表里的一条（GET /api/admin/grammar/books）—— 含内置库
 *  内置库没有作者，author 是 { id: 0, displayName: '内置语法库' }，据 id === 0 判断不画头像 */
export interface AdminGrammarBook {
  book: GrammarBook
  author: { id: number; username: string; displayName: string; avatar: string | null }
}

/** 公共词本（对外投影，对应 backend/src/routes/public.mjs 的 toPublicBook）——
 *  只有白名单字段：没有审核备注、没有作者私有设置 */
export interface PublicBook {
  id: number
  name: string
  description: string
  entryCount: number
  noteCount: number
  includeNotes: boolean
  /** 分类 key 与中文名（'' = 未分类） */
  category: BookCategory | ''
  categoryLabel: string
  publishedAt: string | null
  favoriteCount: number
  author: { id: number; displayName: string; avatar: string | null }
  /** 我已经收藏了（且副本还在） */
  favorited: boolean
  /** 我收藏出来的那一本（副本被删掉后为 null） */
  ownBookId: number | null
  /** 是我自己发的 */
  mine: boolean
  /** 分享码（作者还没生成过就是空串） */
  shareCode: string
}

/** 公共资源左栏的计数（GET /api/public/facets）—— 按全量算，不受分页影响 */
export interface PublicFacetCategory {
  key: BookCategory
  label: string
  count: number
}

export interface PublicFacetAuthor {
  id: number
  displayName: string
  avatar: string | null
  count: number
}

export interface PublicFacets {
  /** 只包含有词本的分类 */
  categories: PublicFacetCategory[]
  authors: PublicFacetAuthor[]
  totals: {
    all: number
    uncategorized: number
    /** 我发布的（未登录为 0） */
    mine: number
    /** 我收藏的（未登录为 0） */
    favorited: number
  }
  loggedIn: boolean
}

/** 公共词本里的词条：**不含记忆状态**（reps/ease/dueAt 这些是作者私人的） */
export interface PublicEntry {
  id: number
  text: string
  phonetic: string
  meaning: string
  note: string
  tags: string[]
  forms?: EntryForm[]
  examples?: EntryExample[]
  phrases?: EntryPhrase[]
}

/** 词条的一个变形 */
export interface EntryForm {
  label: string
  form: string
  note?: string
}

/** 例句（蒙文 + 翻译 + 来源） */
export interface EntryExample {
  mn: string
  zh: string
  source?: string
}

/** 词组 */
export interface EntryPhrase {
  text: string
  zh: string
}

/** 单词本里的词条（含笔记） */
export interface WordbookEntry {
  id: number
  wordbookId: number
  text: string
  phonetic: string
  meaning: string
  note: string
  tags: string[]
  /** 变形（例：过去式） */
  forms?: EntryForm[]
  /** 例句（带翻译与来源） */
  examples?: EntryExample[]
  /** 词组 */
  phrases?: EntryPhrase[]
  createdAt: string
  updatedAt: string
  /* ── 记忆状态（后端 toEntry 一直在返回，只是以前前端没声明）──
     reps  = 连续答对次数（again 归零）
     lapses= 累计答错次数
     weak  = 在错词本里 */
  reps?: number
  lapses?: number
  ease?: number
  intervalDays?: number
  dueAt?: string | null
  lastReviewedAt?: string | null
  weak?: boolean
  wrongAt?: string | null
  /** 跨单词本查询时带上来源 */
  wordbookName?: string
}

/** 某一天的学习记录 */
export interface StudyRecord {
  id: number
  day: string
  newCount: number
  reviewCount: number
  minutes: number
  /** 自动计时的秒数（背诵弹窗累计）—— 显示"3 分 20 秒"用这个 */
  seconds?: number
  note: string
  updatedAt: string
}

/** 个人记录汇总 */
export interface UserStats {
  books: number
  entries: number
  notes: number
  studyDays: number
  totalNew: number
  totalReview: number
  totalMinutes: number
  /** 自动计时的总秒数（不含手动填的分钟数） */
  totalSeconds?: number
  /** 错词本里还有多少词 */
  weakCount?: number
  streak: number
  today: StudyRecord | null
  dailyNew: number
  dailyReview: number
}

/* ── 问题反馈（P4.12）─────────────────────────────────────────────
   一条反馈 = 用户说一段 + 站长回一段。不是工单线程，所以只有单个 reply。 */

export type FeedbackKind = 'bug' | 'feature' | 'content' | 'other'
export type FeedbackStatus = 'open' | 'replied' | 'closed'

export interface FeedbackAuthor {
  id: number
  username: string
  displayName: string
  avatar: string | null
}

export interface FeedbackItem {
  id: number
  kind: FeedbackKind
  title: string
  body: string
  /** 可选联系方式（邮箱 / QQ），站主想细问时用 */
  contact: string
  /** 提交时所在的面板 id（study / grammar …），方便复现 */
  page: string
  status: FeedbackStatus
  /** 站长的答复（'' = 还没回） */
  reply: string
  repliedAt: string | null
  createdAt: string
  updatedAt: string
  /** null = 作者已注销 */
  author: FeedbackAuthor | null
}

/** 密保问题选项（后端固定 6 个，custom = 自定义） */
export interface SecurityQuestionMeta {
  id: string
  text: string
}

/* ── 支持页（原「赞助专区」，P4.12）────────────────────────────────────────────
   不做支付：收款码是站长贴的静态图，页面只负责摆好并说明钱花在哪。 */

export interface SupportInfo {
  intro: string
  note: string
  /** 微信 / 支付宝收款码（图片 URL 或上传后的 data URL，'' = 没配） */
  wechatQr: string
  alipayQr: string
  /** 可选的外部支持页（爱发电之类） */
  link: string
  linkLabel: string
  footnote: string
}

export interface Sponsor {
  id: number
  name: string
  amount: string
  note: string
  visible: boolean
  createdAt: string
}

export interface SupportPayload {
  info: SupportInfo
  thanks: Sponsor[]
}

/* ── 会员与精细化记忆曲线（P4.20）──────────────────────────────── */

/** 曲线参数：每一项都能用一句话解释（见 backend/src/lib/srs.mjs 顶部） */
export interface SrsParams {
  /** 答「忘了」之后隔几天再来 */
  againDays: number
  /** 第一次答对后的间隔（天） */
  firstStep: number
  /** 第二次答对后的间隔（天） */
  secondStep: number
  /** 初始难度系数 */
  startEase: number
  /** 难度系数下限 / 上限 */
  minEase: number
  maxEase: number
  /** 答错时降多少 / 答「简单」时加多少 */
  lapseEase: number
  easyEase: number
  /** 「简单」在间隔上额外乘的倍数 */
  easyBonus: number
  /** 最长间隔（天） */
  maxInterval: number
  /** 目标记忆保持率（0.7–0.97；越高复习越密） */
  retention: number
}

/** 滑杆定义（后端给，前端照着渲染 —— 两边的范围永远一致） */
export interface SrsField {
  key: keyof SrsParams
  min: number
  max: number
  step: number
  unit: 'day' | 'x' | '%'
  label: string
}

export interface SrsPreset {
  id: string
  label: string
  note: string
  params: SrsParams
}

export interface SrsState {
  isVip: boolean
  /** 是否用了自定义参数（false = 默认曲线） */
  custom: boolean
  params: SrsParams
  defaults: SrsParams
  fields: SrsField[]
  presets: SrsPreset[]
  /** 曲线预览：连续答「认识」/「简单」时的间隔（天） */
  project: { good: number[]; easy: number[]; again: number[] }
}

export interface VipPerk {
  id: string
  title: string
  free: string
  vip: string
}

export interface VipLog {
  days: number
  action: 'redeem' | 'grant' | 'expire'
  code: string
  note: string
  at: string
}

export interface VipStatus {
  active: boolean
  until: string | null
  daysLeft: number
  source: string
  perks: VipPerk[]
  limits: { notebooks: number; blocksPerPage: number; pages: number }
  logs: VipLog[]
}

/* ── 高级笔记本（P4.20）──────────────────────────────────────────
   一本 = 若干页，一页 = 一串 block。block 的白名单与后端一致
   （backend/src/routes/notebooks.mjs 的 sanitizeBlock）。 */

export type NotebookBlockType = 'text' | 'heading' | 'quote' | 'divider' | 'image' | 'audio' | 'hand'

/** 手写笔画：pts 是 [x, y, 压感] 三元组（逻辑坐标，和画布尺寸对应） */
export interface HandStroke {
  c: string
  w: number
  pts: [number, number, number][]
}

export type NotebookBlock =
  | { id: string; type: 'text'; text: string; dir?: InputDir }
  | { id: string; type: 'quote'; text: string; dir?: InputDir }
  | { id: string; type: 'heading'; text: string; level?: number }
  | { id: string; type: 'divider' }
  | { id: string; type: 'image'; assetId: number; caption?: string; w?: number }
  | { id: string; type: 'audio'; assetId: number; title?: string }
  | { id: string; type: 'hand'; w: number; h: number; bg?: 'plain' | 'grid' | 'line'; strokes: HandStroke[] }

export interface NotebookAsset {
  id: number
  notebookId: number
  kind: 'image' | 'audio'
  name: string
  mime: string
  size: number
  duration: number | null
  width: number | null
  height: number | null
  createdAt: string
}

export interface NotebookPage {
  id: number
  notebookId: number
  title: string
  blocks: NotebookBlock[]
  sortOrder: number
  encrypted: boolean
  updatedAt: string
}

export interface Notebook {
  id: number
  title: string
  description: string
  kind: 'note' | 'audio'
  color: string
  pageCount: number
  assetCount: number
  /** 录音总时长（秒） */
  audioSeconds: number
  visibility: 'private' | 'unlisted' | 'public'
  reviewStatus: ReviewStatus
  shareCode: string
  locked: boolean
  lockHint: string
  publicTitle: string
  publishedAt: string | null
  viewCount: number
  createdAt: string
  updatedAt: string
  authorName?: string | null
}

export interface NotebookDetail {
  notebook: Notebook
  pages: NotebookPage[]
  assets: NotebookAsset[]
  unlocked: boolean
  vip: boolean
}

export type NotebookExportFormat = 'pdf' | 'docx' | 'md' | 'html' | 'zip' | 'json'


/* ── 课程（P4.31，见 课程公开设计.md）─────────────────────────────
   课程 = 整份结构化文档（册 → 单元 → 课 → 讲解 / 字母 / 词表），
   所以它的 payload 类型直接复用本机那份 `Textbook` —— 云端和本机是同一个形状，
   导入导出、上云/拉取都不需要转译。 */

/** 我在云端的课程（册级元数据，不含 payload） */
export interface CourseBook {
  id: number
  title: string
  titleMn: string
  description: string
  stage: string
  volumeNo: number | null
  /** 官方课程：所有人可读，只有站主能改 */
  isSystem: boolean
  /** 草稿修订号：同步的乐观锁 */
  revision: number
  lessonCount: number
  wordCount: number
  visibility: BookVisibility
  reviewStatus: ReviewStatus
  reviewNote: string
  /** 对外标题/说明（审核时的那一份） */
  publicTitle: string
  publicDescription: string
  publishedRevision: number | null
  publishedAt: string | null
  submittedAt: string | null
  pendingRevision: number | null
  favoriteCount: number
  shareCode: string
  /** 收藏来源的公开课程 id */
  forkedFrom: number | null
  createdAt: string
  updatedAt: string
  author?: { id: number; displayName: string; avatar: string | null }
}

/** 公共课程卡片（列表/详情共用；目录与首课词由后端从快照里切好） */
export interface PublicCourse {
  id: number
  title: string
  titleMn: string
  description: string
  stage: string
  volumeNo: number | null
  isSystem: boolean
  lessonCount: number
  wordCount: number
  publishedRevision: number | null
  publishedAt: string | null
  favoriteCount: number
  shareCode: string
  outline: { unit: string; lesson: string; words: number }[]
  previewWords: { text: string; meaning: string; phonetic: string }[]
  author: { id: number; displayName: string; avatar: string | null }
  favorited: boolean
  ownBookId: number | null
  mine: boolean
}

export interface PublicCourseFacets {
  authors: PublicFacetAuthor[]
  stages: { key: string; count: number }[]
  totals: { all: number; mine: number; favorited: number }
  loggedIn: boolean
}

/** 课程 payload = 本机那册课（同一结构，别再定义第二份） */
export type CoursePayload = Textbook

/**
 * 主页「公共资源」汇总（GET /api/public/overview）——
 * 三类公开资源各给"总数 + 最新几条"，一屏就够，不用拉三份分页列表。
 */
export interface PublicOverviewGroup<T> {
  total: number
  latest: T[]
}

export interface PublicOverview {
  books: PublicOverviewGroup<PublicBook>
  grammar: PublicOverviewGroup<PublicGrammar>
  courses: PublicOverviewGroup<PublicCourse>
}
