/**
 * 标准词典（和"我的词库"分开的那一路）。
 *
 *   GET /api/words/search?q=&limit=   查标准词典
 *   GET /api/words/:id                词典条目详情
 *
 * ⚠️ 数据来源说明：表建好时只有**一小批内置语料**（见 SEED）撑着，真正的词典数据是要
 *    **导入**进来的 —— backend/scripts/import-dictionary.py 读 front/src 里那份 MH_ALL
 *    docx，写 headword / phonetic / ipa / cyrillic / meaning / pos / examples 各列。
 *    数据库文件本身在 backend/data/（被 backend/.gitignore 排除），所以部署时如果只带了
 *    代码没带 app.db、也没跑导入，"标准词典"就只剩那十几条内置语料、几乎查不到词 ——
 *    下面有启动自检会明确提醒（见 部署说明.md「词典数据」）。
 */
import { db, ensureColumn, nowIso } from '../db.mjs'
import { HttpError } from '../http.mjs'
/* 转写归一化复用「我的词库」那一套（mongGol / mongγol / mongol 等价）——
   两路用同一份规则，才不会出现"同一个词词库里查得到、词典里查不到"。 */
import { normLatin } from './wordbooks.mjs'

db.exec(`
  CREATE TABLE IF NOT EXISTS dictionary_entries (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    headword TEXT NOT NULL,
    phonetic TEXT,
    meaning  TEXT NOT NULL,
    pos      TEXT,               -- 词性
    tags     TEXT,               -- 逗号分隔
    source   TEXT NOT NULL DEFAULT 'builtin'
  );
  CREATE INDEX IF NOT EXISTS idx_dict_head ON dictionary_entries(headword);
`)

/* 补列：导入脚本（backend/scripts/import-dictionary.py）要用到这三列。
   以前它们只由 .verify 里的一次性脚本 ALTER 出来 —— 换机器 / 全新部署的库就没有，
   toDictWord 读到的音标、西里尔、例句全是空，"词典"看着就像缺东西。
   放在建表之后，保证任何库（含全新部署）结构一致。 */
ensureColumn('dictionary_entries', 'ipa', 'TEXT')
ensureColumn('dictionary_entries', 'cyrillic', 'TEXT')
ensureColumn('dictionary_entries', 'examples', 'TEXT')

/** 内置语料：多来自项目里已核对过的蒙文，宁可少也要字形正确 */
const SEED = [
  ['ᠰᠠᠢᠨ', 'sain', '好；健康；行', '形容词', '问候,常用'],
  ['ᠮᠣᠩᠭᠣᠯ', 'mongol', '蒙古；蒙古的', '名词', '民族'],
  ['ᠪᠠᠶᠠᠷᠯᠠᠯᠠ', 'bayarlalaa', '谢谢', '感叹词', '礼貌'],
  ['ᠨᠣᠮ', 'nom', '书；经典', '名词', '学习'],
  ['ᠬᠡᠯᠡ', 'kele', '语言；舌头', '名词', '语言'],
  ['ᠭᠠᠵᠠᠷ', 'ghajar', '地方；土地', '名词', '地理'],
  ['ᠤᠯᠤᠰ', 'ulus', '国家', '名词', '地理'],
  ['ᠪᠠᠶᠢᠨ᠎ᠠ', 'baina', '有；在（存在动词）', '动词', '常用'],
  ['ᠢᠷᠡᠬᠦ', 'irekhu', '来', '动词', '常用'],
  ['ᠣᠷᠣᠭᠤᠯᠬᠤ', 'oroghulhu', '进入；使进入', '动词', '常用'],
  ['ᠰᠤᠷᠤᠯᠴᠠᠭᠴᠢ', 'surulchagchi', '学生', '名词', '教育'],
  ['ᠬᠠᠷᠢᠶᠠᠲᠤ', 'khariyatu', '所属的；有关的', '形容词', '语法'],
  ['ᠳᠠᠯᠳᠠ', 'dalda', '秘密的；隐蔽的', '形容词', '常用'],
  ['ᠨᠢᠭᠤᠴᠠ', 'nighucha', '秘密', '名词', '常用'],
  ['ᠡᠷᠲᠡᠨ', 'erten', '古；从前', '名词', '时间'],
  ['ᠪᠠᠶᠠᠷᠯᠠᠨ', 'bayarlan', '高兴地（副词）', '副词', '情感'],
]

const count = db.prepare('SELECT COUNT(*) AS n FROM dictionary_entries').get()?.n ?? 0
if (count === 0) {
  const insert = db.prepare(
    'INSERT INTO dictionary_entries (headword, phonetic, meaning, pos, tags) VALUES (?, ?, ?, ?, ?)'
  )
  const ts = nowIso()
  void ts
  for (const [headword, phonetic, meaning, pos, tags] of SEED) {
    insert.run(headword, phonetic, meaning, pos, tags)
  }
  console.log(`[dict] 内置标准词典语料 ${SEED.length} 条`)
}

/* ── 启动自检 ─────────────────────────────────────────────────────
   真实词典数据是**导入**进来的（backend/scripts/import-dictionary.py），
   没导入时接口不会报错，只会"什么都查不到" —— 前端就是一片"没有匹配"，
   在部署上极难看出是数据没带过去。所以这里把条数打出来，并在缺数据时大声提醒。 */
const dictRows = db.prepare('SELECT COUNT(*) AS n FROM dictionary_entries').get()?.n ?? 0
const builtinRows =
  db.prepare("SELECT COUNT(*) AS n FROM dictionary_entries WHERE source = 'builtin'").get()?.n ?? 0
console.log(`[dict] 标准词典 ${dictRows} 条（内置语料 ${builtinRows} 条）`)
if (dictRows === builtinRows) {
  console.warn(
    '[dict] ⚠️  标准词典里只有内置语料，没有导入真实词典数据 ——' +
      '前端「查词」的「标准词典」一路会几乎查不到词。\n' +
      '        导入：python3 backend/scripts/import-dictionary.py\n' +
      '        或把有数据的 backend/data/app.db 一起拷过来（见 部署说明.md「词典数据」）。'
  )
}

/** examples 存的是 JSON 文本；解析失败就当空数组，别让脏数据打挂接口 */
const parseExamples = (raw) => {
  if (!raw) return []
  try {
    const value = JSON.parse(String(raw))
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

const toDictWord = (row) => ({
  id: row.id,
  headword: row.headword,
  phonetic: row.phonetic ?? '',
  ipa: row.ipa ?? '',
  cyrillic: row.cyrillic ?? '',
  meaning: row.meaning,
  pos: row.pos ?? '',
  /** 例句 / 词组（方案A：统一存这一列，一句一条） */
  examples: parseExamples(row.examples),
  tags: row.tags ? String(row.tags).split(',').filter(Boolean) : [],
  source: 'dictionary',
})

const escapeLike = (q) => q.replace(/[\\%_]/g, '\\$&')

/**
 * 关联度打分 —— 目的：查 Abc 时 Abcd 要比 abd 更靠前。
 *   完全相同 > 词首匹配 > 词中出现（越靠前越高）> 转写 > 释义；
 *   同一档里短的优先（headword 长度轻微扣分）。
 * 放在 JS 里算而不是堆 SQL 表达式：可读、可对拍、改规则不用动 SQL。
 */
function scoreWord(row, q, qn) {
  const head = row.headword ?? ''
  const phon = String(row.phonetic ?? '')
  const mean = row.meaning ?? ''
  const headLower = head.toLowerCase()
  const qLower = q.toLowerCase()
  let score = 0

  if (head === q || (qn && head === qn)) score += 1000
  if (head.startsWith(q) || (qn && head.startsWith(qn))) score += 400

  /* 反方向：**查询以词条开头** —— 说明这个词条是查询词干/词根。
     例：查 ᠠᠵᠢᠯᠯᠠᠶ᠎ᠠ 应该把 ᠠᠵᠢᠯ 带出来。
     词干越长越贴近，所以这里给长度加成（和末尾的长度惩罚方向相反，净效果仍是长词干优先）。 */
  const headIsStem = head.length > 0 && head !== q && q.startsWith(head)
  if (headIsStem) score += 350 + head.length * 3

  const pos = Math.max(head.indexOf(q), qn ? head.indexOf(qn) : -1)
  if (pos >= 0) score += 200 - Math.min(pos, 150)

  if (phon && (phon === q || (qn && phon === qn))) score += 120
  if (headLower.includes(qLower) === false && phon.toLowerCase().startsWith(qLower)) score += 80
  else if (phon.toLowerCase().includes(qLower)) score += 40

  if (mean.includes(q)) score += 15

  // 同档里短的靠前：Abcd 比 Abcde 更接近 Abc
  score -= head.length * 0.15
  return score
}
/* ── 「完全（整词）」匹配 ──────────────────────────────────────────
   前端「查词」面板的「模糊 / 完全」对两路都生效，以前词典这一路完全忽略 match，
   选了"完全"还是子串匹配 —— 界面在骗人。这里补齐，规则和「我的词库」
   （backend/src/routes/wordbooks.mjs）保持一致：前后必须是词边界；
   CJK 没有词间空格，"完全匹配"在中文上退化成子串，否则等于查不到。 */
const WORD_BOUNDARY = '[^\\p{L}\\p{M}\\p{N}\\u1800-\\u18AF]'
const CJK = /[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/

function isWholeWord(hay, token) {
  if (!hay) return false
  const s = String(hay)
  if (CJK.test(token)) return s.toLowerCase().includes(token.toLowerCase())
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|${WORD_BOUNDARY})${escaped}($|${WORD_BOUNDARY})`, 'u').test(s)
}

/** 这一条是否"整词"命中查询里的每一个词（且都落在同一个字段里） */
function exactHit(row, cols, raw) {
  const tokens = raw.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return true
  /* 拉丁转写先按归一化比一次：MH_ALL 把 ᠮᠣᠩᠭᠣᠯ 记作 mongGol，
     输入 mongol 在"完全匹配"下也该算命中（和「我的词库」一致）。 */
  const wanted = normLatin(raw)
  if (tokens.length === 1 && wanted && row.phonetic && normLatin(row.phonetic) === wanted) return true
  return cols.some((c) => {
    const value = row[c]
    if (value === null || value === undefined) return false
    return tokens.every((t) => isWholeWord(String(value), t))
  })
}

/** 表里实际有哪些列 —— ipa / cyrillic / examples 是导入脚本后加的，老库可能没有，SQL 里不能硬写 */
const DICT_COLUMNS = new Set(
  db.prepare('PRAGMA table_info(dictionary_entries)').all().map((c) => String(c.name))
)
const HAS_EXAMPLES = DICT_COLUMNS.has('examples')
const HAS_CYRILLIC = DICT_COLUMNS.has('cyrillic')

/** GET /api/words/search?q= */
export function searchWords({ url }) {
  const raw = String(url.searchParams.get('q') ?? '').trim()
  if (!raw) return { status: 200, body: { items: [], query: '' } }
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 30, 1), 100)

  /* 数据里蒙文词间用的是 U+202F（窄不换行空格），前端取词后送来的是普通空格 ——
     两种都要试，否则多词查询匹配不到词形。 */
  const qn = raw.replace(/ /g, '\u202F')
  const variants = qn === raw ? [raw] : [raw, qn]

  /* 搜索范围：和「我的词库」共用同一套取值（all | text | meaning | phrase | example | note | tags）。
     词典没有笔记，note 退化成释义（界面上不给这个选项）；
     词组 / 例句都在 examples（JSON 文本）里，LIKE 粗筛够用。
     西里尔写法（ᠰᠠᠢᠨ = сайн）也是"词形"，必须能查 —— 只搜蒙文和转写的话，
     用西里尔输入的人会以为词典是空的。
     各列都可能不存在（老库 / 从没导入过），所以按实际列拼，别让 SQL 报 no such column。 */
  const scope = String(url.searchParams.get('scope') ?? 'all')
  const textCols = ['headword', 'phonetic', ...(HAS_CYRILLIC ? ['cyrillic'] : [])]
  const SCOPE_FIELDS = {
    text: textCols,
    meaning: ['meaning'],
    note: ['meaning'], // 词典没有笔记，退化成释义（但界面上不给这个选项）
    tags: ['tags'],
    phrase: HAS_EXAMPLES ? ['examples'] : ['meaning'],
    example: HAS_EXAMPLES ? ['examples'] : ['meaning'],
    all: [...textCols, 'meaning', 'tags', ...(HAS_EXAMPLES ? ['examples'] : [])],
  }
  const cols = SCOPE_FIELDS[scope] ?? SCOPE_FIELDS.all
  const allowStem = scope === 'all' || scope === 'text'
  const match = String(url.searchParams.get('match') ?? 'fuzzy') === 'exact' ? 'exact' : 'fuzzy'

  const clauses = []
  const params = []
  for (const variant of variants) {
    const like = `%${escapeLike(variant)}%`
    let clause = cols.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ')
    for (let i = 0; i < cols.length; i++) params.push(like)
    if (allowStem) {
      // 反方向：查询以词条开头 → 该词条是查询的词干/词根，也要进候选
      clause += ` OR ? LIKE (headword || '%')`
      params.push(variant)
    }
    clauses.push(clause)
  }

  // 先宽松取候选（给打分留够样本），再在 JS 里按关联度排序取前 limit 条
  const candidates = db
    .prepare(
      `SELECT * FROM dictionary_entries
        WHERE ${clauses.map((c) => `(${c})`).join(' OR ')}
        LIMIT 400`
    )
    .all(...params)

  /* ── 拉丁转写再补一轮（归一化匹配）────────────────────────────────
     MH_ALL 的转写是"音位式"的：ᠮᠣᠩᠭᠣᠯ 记作 mongGol、ᠪᠠᠶᠠᠷ 记作 bayarb ——
     照直觉打 mongol / bayar 时子串根本对不上，标准词典就给 0 条，
     而「我的词库」那一路有 normLatin，同一个词反而查得到：
     用户看到的就是"我的词库正常、词典不好使"。
     SQL 做不了 γ→g、重复字母折叠这种替换，所以扫一遍转写列
     （只取 id + phonetic，52k 条也就几 MB，且只在拉丁查询时才扫）。 */
  const normBonus = new Map()
  const wantedLatin = scope === 'all' || scope === 'text' || scope === 'phrase' ? normLatin(raw) : ''
  /* 归一化会折叠连续重复字母（zzzz→z、aa→a），一两个字母的查询会因此捞出一堆无关词条 ——
     所以至少 3 个字母才走这一轮，短查询交给上面的 LIKE 就够了。 */
  if (wantedLatin.length >= 3) {
    const seen = new Set(candidates.map((r) => r.id))
    const extraIds = []
    for (const row of db
      .prepare('SELECT id, phonetic FROM dictionary_entries WHERE phonetic IS NOT NULL')
      .all()) {
      if (seen.has(row.id)) continue
      const norm = normLatin(row.phonetic)
      if (!norm.includes(wantedLatin)) continue
      seen.add(row.id)
      extraIds.push(row.id)
      // 归一化后完全相同 > 词首 > 只是包含
      normBonus.set(row.id, norm === wantedLatin ? 500 : norm.startsWith(wantedLatin) ? 250 : 40)
      if (extraIds.length >= 400) break
    }
    if (extraIds.length > 0) {
      const holes = extraIds.map(() => '?').join(',')
      candidates.push(
        ...db.prepare(`SELECT * FROM dictionary_entries WHERE id IN (${holes})`).all(...extraIds)
      )
    }
  }

  const items = candidates
    .map((row) => ({ row, score: scoreWord(row, raw, qn) + (normBonus.get(row.id) ?? 0) }))
    // 选了「完全」才收口成整词匹配；「模糊」原样放行（默认）
    .filter((x) => (match === 'exact' ? exactHit(x.row, cols, raw) : true))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      if (a.row.headword.length !== b.row.headword.length) {
        return a.row.headword.length - b.row.headword.length
      }
      return a.row.headword < b.row.headword ? -1 : 1
    })
    .slice(0, limit)
    .map((x) => toDictWord(x.row))

  /* 一条都没命中时顺手报一下库里总共多少条：
     词典数据没导入（部署最常见的坑）时，前端就能直接说清是"空了"而不是"没匹配"。 */
  const body = { items, query: raw, source: 'dictionary' }
  if (items.length === 0) {
    body.total = db.prepare('SELECT COUNT(*) AS n FROM dictionary_entries').get()?.n ?? 0
  }
  return { status: 200, body }
}

/** GET /api/words/:id */
export function getWord({ params }) {
  const row = db.prepare('SELECT * FROM dictionary_entries WHERE id = ?').get(Number(params.id))
  if (!row) throw new HttpError(404, 'NOT_FOUND', '词典里没有这个词')
  return { status: 200, body: { word: toDictWord(row) } }
}
