/**
 * 数据库：Node 内置的 node:sqlite（Node 22.5+ 自带，无需安装依赖）。
 * 单文件数据库，默认 backend/data/app.db，可用 DB_PATH 覆盖。
 *
 * 表：
 *   users            用户 + 详细资料 + 每日任务量
 *   sessions         登录会话（不透明随机 token，存库，可随时作废）
 *   study_records    个人学习记录（按天一条，用户自己填/之后接统计）
 *   wordbooks        单词本
 *   wordbook_entries 单词本里的词条（含笔记）
 *   grammar_books    语法册（P4.10）：系统内置库 + 用户自建，公开/分享/收藏与词库同构
 *   grammar_entries  语法条目（分类 / 标题 / 正文 / 表格 / 例句 / 提示）
 *   grammar_favorites 语法册收藏关系（收藏 = 复制一份自己的可改副本）
 *   feedback         问题反馈（用户提交 / 站主答复，P4.12）
 *   sponsors         赞助鸣谢名单（P4.12）
 *   register_ips     注册来源 IP（"每个 IP 每周最多 3 个账号"的依据）
 *   app_config       站点级配置（目前是赞助专区的文案与收款码）
 *   audit_logs       审计日志（账号/时间/操作/源IP/目标地址/端口/UA，哈希链防篡改）
 *   audit_purges     留存清理留痕
 *   submission_archives / submission_reviews  投稿原文与审核记录存档（只追加）
 *
 * 建表用 CREATE TABLE IF NOT EXISTS，加字段用 ensureColumn()，
 * 这样老库直接升级、不用删库重来。
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GRAMMAR_ENTRIES as GRAMMAR_SEED_ENTRIES } from './data/grammarSeed.mjs'
import { I18N_SEED, I18N_SEED_VERSION } from './data/i18nSeed.mjs'
import { COPY_SLOTS } from './data/copySeed.mjs'

const here = dirname(fileURLToPath(import.meta.url))

export const DB_PATH = process.env.DB_PATH ?? resolve(here, '../data/app.db')

mkdirSync(dirname(DB_PATH), { recursive: true })

export const db = new DatabaseSync(DB_PATH)

db.exec('PRAGMA journal_mode = WAL')
db.exec('PRAGMA foreign_keys = ON')

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    NOT NULL UNIQUE,
    password_hash TEXT    NOT NULL,
    salt          TEXT    NOT NULL,
    display_name  TEXT,
    daily_new     INTEGER NOT NULL DEFAULT 10,
    daily_review  INTEGER NOT NULL DEFAULT 20,
    created_at    TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT    PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL,
    expires_at TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS study_records (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day          TEXT    NOT NULL,              -- YYYY-MM-DD
    new_count    INTEGER NOT NULL DEFAULT 0,
    review_count INTEGER NOT NULL DEFAULT 0,
    minutes      INTEGER NOT NULL DEFAULT 0,
    note         TEXT,
    created_at   TEXT    NOT NULL,
    updated_at   TEXT    NOT NULL,
    UNIQUE (user_id, day)
  );

  CREATE TABLE IF NOT EXISTS wordbooks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        TEXT    NOT NULL,
    description TEXT,
    created_at  TEXT    NOT NULL,
    updated_at  TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS wordbook_entries (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    wordbook_id INTEGER NOT NULL REFERENCES wordbooks(id) ON DELETE CASCADE,
    text        TEXT    NOT NULL,
    phonetic    TEXT,
    meaning     TEXT,
    note        TEXT,
    tags        TEXT,
    created_at  TEXT    NOT NULL,
    updated_at  TEXT    NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user   ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_records_user    ON study_records(user_id, day DESC);
  CREATE INDEX IF NOT EXISTS idx_books_user      ON wordbooks(user_id);
  CREATE INDEX IF NOT EXISTS idx_entries_book    ON wordbook_entries(wordbook_id);
  CREATE INDEX IF NOT EXISTS idx_entries_text    ON wordbook_entries(text);

  /* 收藏关系（P3，见 公开词库设计.md）：谁收藏了哪个公开本、复制成了自己的哪一本。
     主键天然防重复收藏；源本被删时记录跟着删（CASCADE），但副本还在（own_book_id 置 NULL）。 */
  CREATE TABLE IF NOT EXISTS wordbook_favorites (
    user_id        INTEGER NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
    source_book_id INTEGER NOT NULL REFERENCES wordbooks(id) ON DELETE CASCADE,
    own_book_id    INTEGER          REFERENCES wordbooks(id) ON DELETE SET NULL,
    copied_at      TEXT    NOT NULL,
    synced_at      TEXT,
    PRIMARY KEY (user_id, source_book_id)
  );
  CREATE INDEX IF NOT EXISTS idx_fav_source ON wordbook_favorites(source_book_id);
  CREATE INDEX IF NOT EXISTS idx_fav_user   ON wordbook_favorites(user_id, copied_at DESC);

  /* ── 语法册（P4.10）──────────────────────────────────────────────
     和单词本刻意保持同构：可见性、审核、收藏、分享码一套字段名，
     这样 public.mjs / admin.mjs 里"可见吗""能收藏吗"的判断可以一一对应。

     与单词本唯一的差别是 user_id 可为 NULL —— 那是**系统内置语法库**：
     由 seedGrammar() 灌入，所有人可读，只有站主能改。 */
  CREATE TABLE IF NOT EXISTS grammar_books (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id            INTEGER          REFERENCES users(id) ON DELETE CASCADE,
    name               TEXT    NOT NULL,
    description        TEXT,
    /* 1 = 内置语法库：只读（站主可写），不进"我的语法册"，但能被收藏 */
    is_system          INTEGER NOT NULL DEFAULT 0,
    visibility         TEXT    NOT NULL DEFAULT 'private',
    review_status      TEXT    NOT NULL DEFAULT 'none',
    review_note        TEXT,
    reviewed_at        TEXT,
    reviewed_by        INTEGER,
    public_title       TEXT,
    public_description TEXT,
    published_at       TEXT,
    favorite_count     INTEGER NOT NULL DEFAULT 0,
    share_code         TEXT,
    created_at         TEXT    NOT NULL,
    updated_at         TEXT    NOT NULL
  );

  /* body / tbl / examples / tips 都是 JSON 文本：
       body     string[]
       tbl      { head: string[], rows: string[][] } | null
       examples { mn, zh, note? }[]
       tips     string[]
     语法条目的字段差异太大（有的只有正文，有的带八格表），拆列反而更难维护。 */
  CREATE TABLE IF NOT EXISTS grammar_entries (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id    INTEGER NOT NULL REFERENCES grammar_books(id) ON DELETE CASCADE,
    category   TEXT    NOT NULL,
    title      TEXT    NOT NULL,
    en         TEXT,
    summary    TEXT,
    body       TEXT,
    tbl        TEXT,
    examples   TEXT,
    tips       TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL,
    updated_at TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS grammar_favorites (
    user_id        INTEGER NOT NULL REFERENCES users(id)         ON DELETE CASCADE,
    source_book_id INTEGER NOT NULL REFERENCES grammar_books(id) ON DELETE CASCADE,
    own_book_id    INTEGER          REFERENCES grammar_books(id) ON DELETE SET NULL,
    copied_at      TEXT    NOT NULL,
    synced_at      TEXT,
    PRIMARY KEY (user_id, source_book_id)
  );

  CREATE INDEX IF NOT EXISTS idx_gbooks_user    ON grammar_books(user_id);
  CREATE INDEX IF NOT EXISTS idx_gbooks_public  ON grammar_books(visibility, review_status);
  CREATE INDEX IF NOT EXISTS idx_gentries_book  ON grammar_entries(book_id, sort_order);
  CREATE INDEX IF NOT EXISTS idx_gfav_source    ON grammar_favorites(source_book_id);
  CREATE INDEX IF NOT EXISTS idx_gfav_user      ON grammar_favorites(user_id, copied_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_gbooks_share_code ON grammar_books(share_code);

  /* ── 课程（P4.31，见 课程公开设计.md）──────────────────────────────
     一行一册，内容和 wordbooks / grammar_books 的"条目表"不同：
     课程是嵌套文档（册 → 单元 → 课 → 讲解 / 字母 / 词表），整份存 JSON。
     三份 payload 各管一段生命周期：
       draft_payload      作者正在编的（唯一会被 PATCH 改的）
       pending_payload    提交审核那一刻的快照（审核对象，防止审核中改稿）
       published_payload  对外唯一可读的那份（审核通过 / unlisted 直接发布时生成）
     这样"审核的"和"线上跑着的"永远是同一份，且作者改草稿不会让已上线的课下线。

     user_id 可为 NULL（is_system = 1）= 官方课程：所有人可读，只有站主能改。 */
  CREATE TABLE IF NOT EXISTS course_books (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id               INTEGER          REFERENCES users(id) ON DELETE CASCADE,
    is_system             INTEGER NOT NULL DEFAULT 0,

    title                 TEXT    NOT NULL,
    title_mn              TEXT,
    description           TEXT,
    stage                 TEXT,
    volume_no             INTEGER,

    draft_payload         TEXT    NOT NULL,
    revision              INTEGER NOT NULL DEFAULT 1,
    lesson_count          INTEGER NOT NULL DEFAULT 0,
    word_count            INTEGER NOT NULL DEFAULT 0,

    visibility            TEXT    NOT NULL DEFAULT 'private',
    review_status         TEXT    NOT NULL DEFAULT 'none',
    review_note           TEXT,
    reviewed_at           TEXT,
    reviewed_by           INTEGER,

    pending_payload       TEXT,
    pending_revision      INTEGER,
    submitted_at          TEXT,

    published_payload     TEXT,
    published_revision    INTEGER,
    published_title       TEXT,
    published_description TEXT,
    published_at          TEXT,

    favorite_count        INTEGER NOT NULL DEFAULT 0,
    share_code            TEXT,
    forked_from           INTEGER,
    created_at            TEXT    NOT NULL,
    updated_at            TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS course_favorites (
    user_id        INTEGER NOT NULL REFERENCES users(id)         ON DELETE CASCADE,
    source_book_id INTEGER NOT NULL REFERENCES course_books(id) ON DELETE CASCADE,
    own_book_id    INTEGER          REFERENCES course_books(id) ON DELETE SET NULL,
    copied_at      TEXT    NOT NULL,
    synced_at      TEXT,
    PRIMARY KEY (user_id, source_book_id)
  );

  /* 学习进度（P3）：只记"哪几课学完了"，词级记忆状态仍归 wordbooks 的 SRS */
  CREATE TABLE IF NOT EXISTS course_progress (
    user_id    INTEGER NOT NULL REFERENCES users(id)         ON DELETE CASCADE,
    book_id    INTEGER NOT NULL REFERENCES course_books(id) ON DELETE CASCADE,
    lesson_key TEXT    NOT NULL,
    state      TEXT    NOT NULL DEFAULT 'done',
    updated_at TEXT    NOT NULL,
    PRIMARY KEY (user_id, book_id, lesson_key)
  );

  /* 课程内容派生索引（P3）：payload 是整份 JSON，SQL 里没法按词检索，
     所以发布/过审时把它摊平成一行一个词。只存"线上那一版"，
     草稿改了不影响检索结果 —— 和快照语义保持一致。 */
  CREATE TABLE IF NOT EXISTS course_index (
    book_id      INTEGER NOT NULL REFERENCES course_books(id) ON DELETE CASCADE,
    unit_title   TEXT    NOT NULL DEFAULT '',
    lesson_id    TEXT    NOT NULL DEFAULT '',
    lesson_title TEXT    NOT NULL DEFAULT '',
    word         TEXT    NOT NULL DEFAULT '',
    meaning      TEXT    NOT NULL DEFAULT ''
  );

  CREATE INDEX IF NOT EXISTS idx_cindex_book ON course_index(book_id);

  /* 课程评分与评论（P3）：一册课一个平均分 + 若干条评论。
     评分一人一条（主键 book+user，改分就 UPDATE），评论一人可以多条，
     但只能删自己的（站主能删任何人的）。 */
  CREATE TABLE IF NOT EXISTS course_ratings (
    book_id    INTEGER NOT NULL REFERENCES course_books(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id)         ON DELETE CASCADE,
    score      INTEGER NOT NULL,
    updated_at TEXT    NOT NULL,
    PRIMARY KEY (book_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS course_comments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id    INTEGER NOT NULL REFERENCES course_books(id) ON DELETE CASCADE,
    user_id    INTEGER          REFERENCES users(id)         ON DELETE SET NULL,
    body       TEXT    NOT NULL,
    created_at TEXT    NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_crating_book  ON course_ratings(book_id);
  CREATE INDEX IF NOT EXISTS idx_ccomment_book ON course_comments(book_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_cbooks_user   ON course_books(user_id);  CREATE INDEX IF NOT EXISTS idx_cbooks_public ON course_books(visibility, review_status, published_at DESC);
  CREATE INDEX IF NOT EXISTS idx_cfav_source   ON course_favorites(source_book_id);
  CREATE INDEX IF NOT EXISTS idx_cfav_user     ON course_favorites(user_id, copied_at DESC);
  CREATE INDEX IF NOT EXISTS idx_cprog_book    ON course_progress(book_id);
  /* NULL 在唯一索引里互不冲突：没生成过码的册子可以有任意多本 */
  CREATE UNIQUE INDEX IF NOT EXISTS idx_cbooks_share_code ON course_books(share_code);

  /* ── 问题反馈（P4.12）────────────────────────────────────────────
     user_id 可为 NULL：用户注销后反馈本身留着（内容对站主还有用），
     只是作者名退回"已注销用户"。
     reply 只有一条：这类站内反馈走的是"站长答复 + 提问者看"，不是工单线程。 */
  CREATE TABLE IF NOT EXISTS feedback (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER          REFERENCES users(id) ON DELETE SET NULL,
    kind       TEXT    NOT NULL DEFAULT 'other',   -- bug | feature | content | other
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL,
    contact    TEXT,                                -- 可选：邮箱 / QQ / 其它联系方式
    page       TEXT,                                -- 提交时所在的面板 / 页面，便于复现
    status     TEXT    NOT NULL DEFAULT 'open',     -- open | replied | closed
    reply      TEXT,
    replied_at TEXT,
    replied_by INTEGER,
    created_at TEXT    NOT NULL,
    updated_at TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_feedback_user   ON feedback(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_feedback_status ON feedback(status, created_at DESC);

  /* 鸣谢名单（赞助专区下半部分）。amount 是**展示文案**（"¥20" / "一顿饭"），
     不是账目：真账在站长自己的收款后台，这里只负责公开道谢。 */
  CREATE TABLE IF NOT EXISTS sponsors (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL,
    amount     TEXT,
    note       TEXT,
    visible    INTEGER NOT NULL DEFAULT 1,
    created_at TEXT    NOT NULL
  );

  /* 注册来源 IP：一周最多 N 个账号的唯一依据。
     只记 ip + 时间，不继续存 UA —— 够用且少留痕。 */
  CREATE TABLE IF NOT EXISTS register_ips (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ip         TEXT    NOT NULL,
    user_id    INTEGER          REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_regip ON register_ips(ip, created_at DESC);

  /* 站点级配置的键值表（目前只放赞助专区的文案与收款码）。
     单行 JSON 值，改起来不用动表结构。 */
  CREATE TABLE IF NOT EXISTS app_config (
    key        TEXT    PRIMARY KEY,
    value      TEXT    NOT NULL,
    updated_at TEXT    NOT NULL
  );

  /* 界面文案的三语对照（P4.13）。
     主键就是**中文原文**：界面上写「保存」，原文即 key，查表拿英文/蒙文。
     这样做的好处是后台改翻译时看到的是「保存 → Save / ᠬᠠᠳᠠᠭᠠᠯᠠᠬᠤ」，
     而不是一堆 t_0123 这种看不出上下文的符号键；漏翻时退回中文原文，
     也不会出现 key 直接露在界面上。
     area 只用于后台分组/筛选（auth / nav / settings …），一个原文重复出现在
     多个区域时记第一次出现的那个，不作为唯一性依据。 */
  CREATE TABLE IF NOT EXISTS i18n_messages (
    src        TEXT    PRIMARY KEY,
    en         TEXT    NOT NULL DEFAULT '',
    mn         TEXT    NOT NULL DEFAULT '',
    area       TEXT    NOT NULL DEFAULT 'common',
    edited     INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_i18n_area ON i18n_messages(area);

  /* ── 页面文案自定义（P4.29）──────────────────────────────────────
     copy_slots       页面上的"整段大字"：首屏粒子问候/祝福、进入按钮上的竖排字。
                      它们本来就是蒙文（没有中文原文），塞进 i18n 会把
                      「中文原文」那一列搞乱，所以单独按"位置"存：
                      slot 就是页面上的一个坑，比如 home.greeting。
     copy_submissions 译者/用户的投稿。和词本投稿同一条规矩：先审、再上线。
                      通过后才写进 i18n_messages / copy_slots，被驳回的永远
                      只留在这一张表里，不会污染线上文案。 */
  CREATE TABLE IF NOT EXISTS copy_slots (
    slot       TEXT    PRIMARY KEY,        -- home.greeting / home.blessing / home.enter
    area       TEXT    NOT NULL DEFAULT 'home',
    label      TEXT    NOT NULL DEFAULT '',
    mn         TEXT    NOT NULL DEFAULT '',
    edited     INTEGER NOT NULL DEFAULT 0, -- 被投稿改过 = 1（种子刷新时不覆盖）
    updated_at TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_copy_slots_area ON copy_slots(area);

  CREATE TABLE IF NOT EXISTS copy_submissions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER,
    username    TEXT,
    note        TEXT,
    items       TEXT    NOT NULL,          -- JSON 快照：[{kind,key,area,zh,from,to}]
    count       INTEGER NOT NULL DEFAULT 0,
    status      TEXT    NOT NULL DEFAULT 'pending',  -- pending | approved | rejected
    reviewer_id INTEGER,
    review_note TEXT,
    created_at  TEXT    NOT NULL,
    reviewed_at TEXT,
    updated_at  TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_copy_sub_status ON copy_submissions(status, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_copy_sub_user   ON copy_submissions(user_id, created_at DESC);

  /* ── VIP 兑换码（P4.20）──────────────────────────────────────────
     不做在线支付：站长在后台生成兑换码，发给赞助过的人。
     这样既没有第三方支付依赖，也不用处理退款/对账。
     max_uses 允许"一个码给一个班"这种批量发放；used_count 到顶就失效。 */
  CREATE TABLE IF NOT EXISTS vip_codes (
    code       TEXT    PRIMARY KEY,
    days       INTEGER NOT NULL DEFAULT 30,
    tier       TEXT    NOT NULL DEFAULT 'vip',
    max_uses   INTEGER NOT NULL DEFAULT 1,
    used_count INTEGER NOT NULL DEFAULT 0,
    note       TEXT,
    created_by INTEGER,
    created_at TEXT    NOT NULL,
    expires_at TEXT,                              -- 码本身的有效期（不是会员期）
    disabled   INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_vipcodes_created ON vip_codes(created_at DESC);

  /* 发放/兑换流水：站主能查"这个码谁用了"，用户能看到自己的会员从哪来 */
  CREATE TABLE IF NOT EXISTS vip_logs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER          REFERENCES users(id) ON DELETE SET NULL,
    code       TEXT,
    days       INTEGER NOT NULL DEFAULT 0,
    action     TEXT    NOT NULL DEFAULT 'redeem', -- redeem | grant | expire
    note       TEXT,
    created_at TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_viplogs_user ON vip_logs(user_id, created_at DESC);

  /* ── 高级笔记本（P4.20）─────────────────────────────────────────
     一本 = 若干页，一页 = 一串 block（JSON）。block 类型见 lib/blocks.mjs。
     刻意不做"一张大 HTML"：块级结构才能让手写/录音/图片各自独立编辑、
     导出时按类型分别落到 Markdown / DOCX 的正确位置。

     locked = 1 时，pages.blocks 存的是 AES-256-GCM 密文（envelope JSON），
     密钥由用户密码经 scrypt 派生、**只在解锁后的内存里**存在 60 分钟。
     服务端不保存明文，也不保存密码 —— 忘记密码就是打不开（这是加密的本意）。 */
  CREATE TABLE IF NOT EXISTS notebooks (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title              TEXT    NOT NULL,
    description        TEXT,
    /* note = 普通笔记 | audio = 录音本（默认带录音块） */
    kind               TEXT    NOT NULL DEFAULT 'note',
    /* 封面色（前端调色板里的 key，不存具体颜色值，换皮肤也能跟着变） */
    color              TEXT,
    visibility         TEXT    NOT NULL DEFAULT 'private',
    review_status      TEXT    NOT NULL DEFAULT 'none',
    share_code         TEXT,
    locked             INTEGER NOT NULL DEFAULT 0,
    lock_salt          TEXT,
    lock_verifier      TEXT,
    lock_hint          TEXT,
    public_title       TEXT,
    published_at       TEXT,
    view_count         INTEGER NOT NULL DEFAULT 0,
    created_at         TEXT    NOT NULL,
    updated_at         TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_notebooks_user ON notebooks(user_id, updated_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_notebooks_code ON notebooks(share_code);

  CREATE TABLE IF NOT EXISTS notebook_pages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    notebook_id INTEGER NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
    title       TEXT,
    /* JSON 数组；locked 时是 {v:1, iv, tag, data} 这样的密文信封 */
    blocks      TEXT,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL,
    updated_at  TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_nbpages_book ON notebook_pages(notebook_id, sort_order);

  /* 附件（图片 / 录音）。文件落在 data/notebooks/<notebook_id>/ 下，
     文件名是随机串，库里只记名字 —— 不存绝对路径，换机器也能搬。 */
  CREATE TABLE IF NOT EXISTS notebook_assets (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    notebook_id INTEGER NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
    user_id     INTEGER NOT NULL,
    kind        TEXT    NOT NULL,               -- image | audio
    name        TEXT,
    mime        TEXT    NOT NULL,
    size        INTEGER NOT NULL DEFAULT 0,
    file        TEXT    NOT NULL,
    duration    REAL,
    width       INTEGER,
    height      INTEGER,
    created_at  TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_nbassets_book ON notebook_assets(notebook_id);

  /* ── 审计日志（P4.28）───────────────────────────────────────────
     要满足的是一条硬要求：系统自动记录"谁、什么时候、做了什么、从哪个 IP、
     访问哪个地址和端口、用什么客户端"，日志与投稿记录留存不少于 6 个月，
     且不得随意篡改删除。

     做法：
       · 每条记录带 prev_hash / hash，按 id 串成一条哈希链 —— 改中间任何一行，
         后面的全都对不上，verifyChain() 一跑就能定位到被改的那条；
       · 表本身用触发器锁住：UPDATE 一律报错，DELETE 只允许留存清理任务删
         （清理时会临时置 audit_meta.purge = 1，见 audit.mjs 的 purgeAudit）；
       · 清理任务自己也写一行 audit_purges，删了多少、删到哪个时间点都有账。 */
  CREATE TABLE IF NOT EXISTS audit_logs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ts         TEXT    NOT NULL,        -- ISO 8601（UTC，带 Z）
    user_id    INTEGER,                 -- 未登录时为空
    username   TEXT,                    -- 冗余存一份：用户注销后仍能看出是谁
    action     TEXT    NOT NULL,        -- 操作类型：post.auth.login / post.wordbook.publish …
    method     TEXT    NOT NULL,
    path       TEXT    NOT NULL,        -- 目标地址（不含域名与查询串）
    query      TEXT,
    status     INTEGER NOT NULL,        -- HTTP 状态码
    ip         TEXT    NOT NULL,        -- 源 IP
    port       INTEGER,                 -- 访问端口（socket 本地端口）
    host       TEXT,                    -- Host 头：域名:端口
    client     TEXT,                    -- 客户端标识（User-Agent）
    detail     TEXT,                    -- 附加信息（JSON，不含密码等敏感字段）
    ms         INTEGER,
    prev_hash  TEXT    NOT NULL,
    hash       TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_ts     ON audit_logs(ts DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_user   ON audit_logs(user_id, ts DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action, ts DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_ip     ON audit_logs(ip, ts DESC);

  /* 法律文本的同意记录（P4.x）：谁、什么时候、同意了哪一版。
     合规上这是「取得同意」的举证材料，不是业务数据 —— 只追加，不更新。
     一个文档一行：改一次条款、用户重新同意一次，就多一行，历史保留。
     doc 取值见 lib/legal.mjs 的 LEGAL_DOC_IDS（terms / privacy）。 */
  CREATE TABLE IF NOT EXISTS consents (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    doc        TEXT    NOT NULL,
    version    TEXT    NOT NULL,
    ip         TEXT,
    client     TEXT,
    created_at TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_consents_user ON consents(user_id, doc, created_at DESC);

  /* 审计子系统的内部键值（目前只放清理开关） */
  CREATE TABLE IF NOT EXISTS audit_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  /* 每次清理留痕：删了多少条、删到哪个时间点、清理前后的链尾 hash */
  CREATE TABLE IF NOT EXISTS audit_purges (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    ts        TEXT    NOT NULL,
    target    TEXT    NOT NULL,         -- audit_logs
    deleted   INTEGER NOT NULL,
    cutoff    TEXT    NOT NULL,         -- 早于这个时间的才允许删
    prev_tail TEXT,
    new_tail  TEXT,
    operator  TEXT,
    note      TEXT
  );

  /* ── 投稿存档（P4.28）───────────────────────────────────────────
     投稿原文、审核记录**单独存档**，与业务表分开：词本被删或被改成另一副
     样子，这里仍然是提交那一刻的快照 + sha256，可用来复核"当时交的是什么、
     谁在哪天怎么审的"。同样只追加，不允许改删。 */
  CREATE TABLE IF NOT EXISTS submission_archives (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    kind         TEXT    NOT NULL,      -- wordbook | grammar
    ref_id       INTEGER,               -- 原记录 id（业务表里可能已经不在了）
    user_id      INTEGER,
    username     TEXT,
    title        TEXT,
    ip           TEXT,
    port         INTEGER,
    host         TEXT,
    client       TEXT,
    submitted_at TEXT    NOT NULL,
    payload      TEXT    NOT NULL,      -- 投稿原文（JSON 快照，含全部词条）
    payload_hash TEXT    NOT NULL       -- sha256(payload)，校验是否被改过
  );
  CREATE INDEX IF NOT EXISTS idx_subarch_ref  ON submission_archives(kind, ref_id, submitted_at DESC);
  CREATE INDEX IF NOT EXISTS idx_subarch_time ON submission_archives(submitted_at DESC);

  CREATE TABLE IF NOT EXISTS submission_reviews (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    submission_id INTEGER,              -- 对应 submission_archives.id（可为空）
    kind          TEXT    NOT NULL,
    ref_id        INTEGER,
    reviewer_id   INTEGER,
    reviewer      TEXT,
    decision      TEXT    NOT NULL,     -- approve | reject | hide
    note          TEXT,
    ip            TEXT,
    port          INTEGER,
    host          TEXT,
    client        TEXT,
    decided_at    TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_subrev_sub ON submission_reviews(submission_id);
  CREATE INDEX IF NOT EXISTS idx_subrev_ref ON submission_reviews(kind, ref_id, decided_at DESC);

  /* 只追加：改一行都不行 */
  CREATE TRIGGER IF NOT EXISTS trg_audit_no_update
  BEFORE UPDATE ON audit_logs
  BEGIN SELECT RAISE(ABORT, '审计日志只允许追加，禁止修改'); END;

  /* 删只放给留存清理任务（audit_meta.purge = 1 时才放行） */
  CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete
  BEFORE DELETE ON audit_logs
  WHEN (SELECT value FROM audit_meta WHERE key = 'purge') IS NOT 1
  BEGIN SELECT RAISE(ABORT, '审计日志只能由留存清理任务删除（保留期不少于 6 个月）'); END;

  CREATE TRIGGER IF NOT EXISTS trg_subarch_no_update
  BEFORE UPDATE ON submission_archives
  BEGIN SELECT RAISE(ABORT, '投稿存档只允许追加，禁止修改'); END;

  /* 投稿存档一律不许删 —— 宁可多留，不给自己留"改历史"的口子 */
  CREATE TRIGGER IF NOT EXISTS trg_subarch_no_delete
  BEFORE DELETE ON submission_archives
  BEGIN SELECT RAISE(ABORT, '投稿存档不允许删除'); END;

  CREATE TRIGGER IF NOT EXISTS trg_subrev_no_update
  BEFORE UPDATE ON submission_reviews
  BEGIN SELECT RAISE(ABORT, '审核记录只允许追加，禁止修改'); END;

  CREATE TRIGGER IF NOT EXISTS trg_subrev_no_delete
  BEFORE DELETE ON submission_reviews
  BEGIN SELECT RAISE(ABORT, '审核记录不允许删除'); END;
`)

/* ── 直播互动（P6）─────────────────────────────────────────────
   全部只存本站数据：频道 id 是我们前端清单里的字符串，不存电视台的在线人数。
   弹幕/评论都记作者，匿名弹幕只是"对外不显示名字"，举报和审计照样查得到人。 */
db.exec(`
  CREATE TABLE IF NOT EXISTS live_danmaku (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    channel    TEXT    NOT NULL,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body       TEXT    NOT NULL,
    anonymous  INTEGER NOT NULL DEFAULT 0,
    level      INTEGER NOT NULL DEFAULT 1,
    created_at TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_live_dm_ch ON live_danmaku(channel, id DESC);

  CREATE TABLE IF NOT EXISTS live_comments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    channel    TEXT    NOT NULL,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body       TEXT    NOT NULL,
    created_at TEXT    NOT NULL,
    deleted    INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_live_cmt_ch ON live_comments(channel, id DESC);

  CREATE TABLE IF NOT EXISTS live_likes (
    channel    TEXT    NOT NULL,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL,
    PRIMARY KEY (channel, user_id)
  );

  CREATE TABLE IF NOT EXISTS live_favorites (
    channel    TEXT    NOT NULL,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL,
    PRIMARY KEY (channel, user_id)
  );

  /* 观看历史与时长合一张：一次观看累计 seconds，last_at 用来排序 */
  CREATE TABLE IF NOT EXISTS live_history (
    channel    TEXT    NOT NULL,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    seconds    INTEGER NOT NULL DEFAULT 0,
    visits     INTEGER NOT NULL DEFAULT 0,
    last_at    TEXT    NOT NULL,
    PRIMARY KEY (channel, user_id)
  );

  CREATE TABLE IF NOT EXISTS live_marks (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    channel    TEXT    NOT NULL,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label      TEXT    NOT NULL,
    at_seconds INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_live_mark_ch ON live_marks(channel, user_id, id DESC);

  CREATE TABLE IF NOT EXISTS live_reports (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    channel     TEXT    NOT NULL,
    target_type TEXT    NOT NULL,          -- danmaku / comment / channel
    target_id   INTEGER,
    reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reason      TEXT    NOT NULL,          -- vulgar / fraud / flame
    detail      TEXT,
    status      TEXT    NOT NULL DEFAULT 'open', -- open / handled / dismissed
    handler_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  TEXT    NOT NULL,
    handled_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_live_report_status ON live_reports(status, id DESC);

  /* 隐私与弹幕屏蔽规则：跟账号走，换设备同步；未登录时前端放 localStorage */
  CREATE TABLE IF NOT EXISTS live_settings (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    hide_online      INTEGER NOT NULL DEFAULT 0,
    hide_location    INTEGER NOT NULL DEFAULT 1,
    dm_keywords      TEXT    NOT NULL DEFAULT '[]',
    dm_min_level     INTEGER NOT NULL DEFAULT 1,
    dm_hide_anon     INTEGER NOT NULL DEFAULT 0,
    quality          TEXT    NOT NULL DEFAULT 'auto',
    updated_at TEXT    NOT NULL
  );
`)

/** 给已存在的表补字段（老库平滑升级用）。
 *  导出是给别的模块用的：标准词典表（dictionary.mjs）自己补那几列 ——
 *  以前它们只由 .verify 里的一次性导入脚本 ALTER 出来，换机器/新库就没有。 */
export function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all()
  if (!columns.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
    console.log(`[db] 迁移：${table} 增加字段 ${column}`)
  }
}

ensureColumn('users', 'email', 'TEXT')
ensureColumn('users', 'bio', 'TEXT')
ensureColumn('users', 'avatar', 'TEXT')
/* 上次更换头像的时间 —— 用来做"每分钟只能换一次"的冷却 */
ensureColumn('users', 'avatar_updated_at', 'TEXT')
/* 个人页横幅（顶部那张大图）+ 它的冷却时间 */
ensureColumn('users', 'banner', 'TEXT')
ensureColumn('users', 'banner_updated_at', 'TEXT')
/* 自定义页面背景（整屏那一张）+ 换图时间。和头像/横幅分开存：
   背景是纯装饰，不做冷却，也不参与身份展示。 */
ensureColumn('users', 'background', 'TEXT')
ensureColumn('users', 'background_updated_at', 'TEXT')

/* 背单词计划（用户自定义）：
   review_limit 每日复习上限，0 = 不封顶（旧账优先还完是间隔重复的关键）
   order_mode   出题顺序：smart（到期优先，默认）| random（随机出现）
   modes        启用的题型，逗号分隔：card,choice,spell,cloze
   mix_mastered 是否把已掌握的词按比例混进来（0/1），用于"重复背诵" */
ensureColumn('users', 'review_limit', 'INTEGER NOT NULL DEFAULT 0')
ensureColumn('users', 'order_mode', "TEXT NOT NULL DEFAULT 'smart'")
ensureColumn('users', 'modes', "TEXT NOT NULL DEFAULT 'card,choice,spell,cloze'")
ensureColumn('users', 'mix_mastered', 'INTEGER NOT NULL DEFAULT 0')
/* 本轮答错的词是否自动排回队尾，再考一遍（默认开）—— 见 stores/session.ts
   的 requeue。关掉就是"一轮只过一遍"，答错的留到结束页再单独练。 */
ensureColumn('users', 'recycle_wrong', 'INTEGER NOT NULL DEFAULT 1')
/* 显示类偏好（界面缩放 / 横幅高度 / 查词偏好等）—— 统一塞进一个 JSON 列，
   随用户资料走，换设备登录也是同一套（"设置都要云同步"）。 */
ensureColumn('users', 'settings', 'TEXT')
/* 角色：user | admin。站主才能审核公开词本（见 routes/admin.mjs、公开词库设计.md） */
ensureColumn('users', 'role', "TEXT NOT NULL DEFAULT 'user'")

/* ── 会员（P4.20）─────────────────────────────────────────────────
   不存"是不是会员"，只存**到期时间** —— 一张表里没有需要每天跑的过期任务，
   读到的时候和 now 比一下就够了（也就不会出现"到期了但字段还是 VIP"的脏状态）。
   vip_source 记来源（兑换码 / 站主赠送），界面上能说清楚"这会员哪来的"。 */
ensureColumn('users', 'vip_until', 'TEXT')
ensureColumn('users', 'vip_source', 'TEXT')
/* 精细记忆曲线（JSON）：非空且用户是会员时生效，否则用默认参数。
   见 lib/srs.mjs 的 DEFAULTS —— 字段含义都在那边注释里。 */
ensureColumn('users', 'srs', 'TEXT')

/* 账号密保（P4.12）：安全问题 + 答案的 scrypt 哈希。
   答案和密码一样只存哈希 —— 站主也看不到原文，忘了密码时用"答案"重设。
   sec_updated_at 用来在界面上显示"上次设置时间"。 */
ensureColumn('users', 'sec_question', 'TEXT')
ensureColumn('users', 'sec_answer_hash', 'TEXT')
ensureColumn('users', 'sec_answer_salt', 'TEXT')
ensureColumn('users', 'sec_updated_at', 'TEXT')

/* 界面文案：edited=1 表示站主在后台改过这一条 —— 播种脚本从此不再覆盖它 */
ensureColumn('i18n_messages', 'edited', 'INTEGER NOT NULL DEFAULT 0')

/* ── 单词本的公开 / 审核（P1+P2）──────────────────────────────────
   visibility      private | unlisted | public | hidden（hidden 只给站主强制下架用）
   review_status   none | pending | approved | rejected（只有 public 需要审核）
   include_notes   公开/被收藏时是否带上笔记（默认带）
   favorite_count  冗余计数：列表排序与界面显示用（收藏功能落地时维护） */
ensureColumn('wordbooks', 'visibility', "TEXT NOT NULL DEFAULT 'private'")
ensureColumn('wordbooks', 'public_title', 'TEXT')
ensureColumn('wordbooks', 'public_description', 'TEXT')
ensureColumn('wordbooks', 'include_notes', 'INTEGER NOT NULL DEFAULT 1')
ensureColumn('wordbooks', 'published_at', 'TEXT')
ensureColumn('wordbooks', 'favorite_count', 'INTEGER NOT NULL DEFAULT 0')
ensureColumn('wordbooks', 'view_count', 'INTEGER NOT NULL DEFAULT 0')
ensureColumn('wordbooks', 'review_status', "TEXT NOT NULL DEFAULT 'none'")
ensureColumn('wordbooks', 'review_note', 'TEXT')
ensureColumn('wordbooks', 'reviewed_at', 'TEXT')
ensureColumn('wordbooks', 'reviewed_by', 'INTEGER')
/* 分类（P4）：公共资源左栏按分类筛。取值见 wordbooks.mjs 的 BOOK_CATEGORIES，
   空/NULL = 未分类（老数据都不用动） */
ensureColumn('wordbooks', 'category', 'TEXT')
/* 分享码（P4.5）：对外只给码，不给 /s/:id 这种可遍历的编号。
   8 位、去掉易混字符（见 wordbooks.mjs 的 newShareCode）；NULL = 还没生成过，
   作者第一次打开分享弹窗时才创建，之后固定（可手动重置）。 */
ensureColumn('wordbooks', 'share_code', 'TEXT')
/* 唯一索引：NULL 在 SQLite 的唯一索引里互不冲突，所以"还没生成码"的本子可以有任意多本 */
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_books_share_code ON wordbooks(share_code)')

export const BOOK_VISIBILITIES = ['private', 'unlisted', 'public', 'hidden']
export const REVIEW_STATUSES = ['none', 'pending', 'approved', 'rejected']

/* 词条的记忆状态（背单词调度用）：
   reps 连续答对次数 / lapses 忘了几次 / ease 难度系数 /
   interval_days 下次间隔（天）/ due_at 到期时间 / last_reviewed_at 上次复习 */
ensureColumn('wordbook_entries', 'reps', 'INTEGER NOT NULL DEFAULT 0')
ensureColumn('wordbook_entries', 'lapses', 'INTEGER NOT NULL DEFAULT 0')
ensureColumn('wordbook_entries', 'ease', 'REAL NOT NULL DEFAULT 2.5')
ensureColumn('wordbook_entries', 'interval_days', 'REAL NOT NULL DEFAULT 0')
ensureColumn('wordbook_entries', 'due_at', 'TEXT')
ensureColumn('wordbook_entries', 'last_reviewed_at', 'TEXT')
/* 变形 / 例句 / 词组：结构不一，用一个 JSON 列承载
   { forms:[{label,form,note}], examples:[{mn,zh,source}], phrases:[{text,zh}] } */
ensureColumn('wordbook_entries', 'extras', 'TEXT')

/* 错词标记（P4.18）：1 = 在错词本里。
   维护规则写在 routes/study.mjs 的 review()：
     答「忘了」→ 1；答「很简单」→ 0；答「认识」且连对 ≥2 次 → 0。
   为什么不直接用 lapses 判断：lapses 是累计值，答对之后永远不清零，
   这样"三年前错过一次、早就背熟了"的词会一直赖在错词本里。 */
ensureColumn('wordbook_entries', 'weak', 'INTEGER NOT NULL DEFAULT 0')
/* 最近一次答错的时间 —— 错词本按它排序（最近犯错的排前面） */
ensureColumn('wordbook_entries', 'wrong_at', 'TEXT')

/* 单词本的来源：'' = 用户手建；'weak' = 系统按错词生成的「错词本」。
   有了它，「生成错词本」可以重复点 —— 认准 source 去找同一本，不会越点越多。 */
ensureColumn('wordbooks', 'source', "TEXT NOT NULL DEFAULT ''")

/* 今日学习记录里的"自动计时"精度：seconds 是从背诵弹窗累计的秒数，
   minutes 仍是展示口径（每满 60 秒进 1 分钟，见 routes/study.mjs 的 addSeconds）。
   两个都存是为了：① 界面能显示"12 分 30 秒"；② 手动填过分钟数时不被清零。 */
ensureColumn('study_records', 'seconds', 'INTEGER NOT NULL DEFAULT 0')

/* 一次性回填错词标记：老库里 lapses > 0 且还没连对两次的词，先按"还欠着"处理，
   升级后打开就有内容可看。用 app_config 打标记只跑一次 ——
   否则每次重启都会把用户刚刚移出错词本的词又塞回去。

   注意：这里**不能调 writeConfig()** —— 它内部用了 nowIso（文件后面的 const），
   模块初始化阶段还在 TDZ 里会直接抛 ReferenceError。所以配置行在这里手写。 */
if (!readConfig('weak_backfill_v1', false)) {
  const info = db
    .prepare(
      `UPDATE wordbook_entries
          SET weak = 1,
              wrong_at = COALESCE(last_reviewed_at, updated_at)
        WHERE lapses > 0 AND COALESCE(reps, 0) < 2`
    )
    .run()
  db.prepare(
    `INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run('weak_backfill_v1', 'true', new Date().toISOString())
  if (info.changes) console.log(`[db] 迁移：${info.changes} 个历史错词已标记`)
}

/* 语法条目的展示方向（P4.12）：h 横排 / v 竖排。
   条目级而不是册级 —— 同一本里"八格表"要横着看，"例句"要竖着读。 */
ensureColumn('grammar_entries', 'dir', "TEXT NOT NULL DEFAULT 'h'")

export const nowIso = () => new Date().toISOString()
export const today = () => new Date().toISOString().slice(0, 10)

/**
 * 站长是谁 —— **唯一**，由 OWNER_USERNAME 指定（仓库里不写任何真实账号）。
 *
 * 以前的规则是"谁先注册谁是站主"（`users.id` 最小那个自动转 admin），
 * 空站上听过这句话的人都可能是站长 —— 太松了。现在只认这一个用户名：
 *   1. 这个账号存在 → 它就是 admin，其它所有 admin 一律降回 user；
 *   2. 这个账号还没注册 → **不提拔任何人**，也先不动现有角色（免得把站管空），
 *      只打一行警告；等它以这个用户名注册时 register() 会再跑一次，那时才真正唯一化。
 *
 * 旧变量 ADMIN_USERNAMES 仍然认（取第一个），方便老部署平滑过渡。
 */
export const OWNER_USERNAME = (() => {
  const explicit = String(process.env.OWNER_USERNAME ?? '').trim()
  if (explicit) return explicit
  const legacy = String(process.env.ADMIN_USERNAMES ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  /* 没有默认值：仓库不携带站主的真实账号。没配就当作"暂无站长"，
     不会提拔任何人，后台只有配了 OWNER_USERNAME 才可用。 */
  return legacy[0] ?? ''
})()

/** 站长那一行（没注册就是 undefined）。用户名按不区分大小写找 —— WJN123 也算 */
export function ownerRow() {
  if (!OWNER_USERNAME) return undefined
  return db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(OWNER_USERNAME)
}

/**
 * 把角色收敛到"唯一站长"。启动时跑一次，注册时也跑一次。
 * 返回 { owner, demoted }：owner 是站长行（可能 undefined），demoted 是这次降级的个数。
 */
export function ensureAdminExists() {
  const owner = ownerRow()
  if (!owner) {
    return { owner: null, demoted: 0, admins: db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get()?.n ?? 0 }
  }
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(owner.id)
  const demoted = db
    .prepare("UPDATE users SET role = 'user' WHERE role = 'admin' AND id <> ?")
    .run(owner.id)?.changes ?? 0
  if (demoted > 0) console.log(`[db] 站长唯一化：${demoted} 个多余的 admin 已降为普通用户（站长 ${owner.username}）`)
  return { owner: db.prepare('SELECT * FROM users WHERE id = ?').get(owner.id), demoted, admins: 1 }
}

export const isAdmin = (user) => Boolean(user) && user.role === 'admin'

/** 是不是站长本人 —— 用来挡住"给自己降权 / 删号"这类自锁操作（大小写不敏感） */
export const isOwner = (user) =>
  Boolean(user) && Boolean(OWNER_USERNAME) &&
  String(user.username ?? '').toLowerCase() === OWNER_USERNAME.toLowerCase()

/** extras JSON → 三个数组；解析失败就当空，绝不让脏数据把接口打挂 */
export function parseExtras(raw) {
  const empty = { forms: [], examples: [], phrases: [] }
  if (!raw) return empty
  try {
    const obj = JSON.parse(String(raw))
    const arr = (v) => (Array.isArray(v) ? v : [])
    return { forms: arr(obj.forms), examples: arr(obj.examples), phrases: arr(obj.phrases) }
  } catch {
    return empty
  }
}

/** 显示类偏好的默认值 + 解析（坏数据退回默认，绝不让脏数据把接口打挂） */
const DEFAULT_SETTINGS = {
  uiScale: 1,
  /** 蒙古文大小倍率（0.8–2.0）——只作用于蒙文块，默认 1.15 让它比横排文字大一点 */
  mnScale: 1.3,
  bannerHeight: 160,
  bannerCollapsed: false,
  searchScope: 'all',
  searchMatch: 'fuzzy',
  searchVertical: false,
  /** 导航栏收起（只留一条窄栏） */
  navCollapsed: false,
  /** 导航栏横排（贴在顶部，否则竖排在左侧） */
  navHorizontal: false,
  /** 内容底不透明度（0.86–1）—— 面板/卡片有多实。
   *  下限 0.86 是「可读性保护」：自定义背景是花的时候，再透字就压不住了。
   *  想看背景走 bgScrim / bgBlur（只柔化背景，不动文字对比）。 */
  glassAlpha: 0.9,
  /** 背景虚化 px（0–20），只作用于背景那一层 */
  bgBlur: 8,
  /** 背景蒙版浓度（0–0.85），越大背景越淡 */
  bgScrim: 0.45,
  /** 内容底色 white / cream / sky */
  contentTint: 'white',
  /** 文字对比度 normal / strong */
  contrast: 'normal',
  /** 界面风格 minimal / aero / win11 / win98 / winxp */
  skin: 'aero',
  /** 汉字/界面字体：auto（跟随皮肤）/ yahei / simsun / simhei / kaiti / dengxian / system */
  zhFont: 'auto',
  /** 蒙文字体：baiti（内置白体）/ noto / menk / system */
  mnFont: 'baiti',
  /** 汉字字重 300–700 */
  zhWeight: 400,
  /** 汉字字距 em（0–0.12） */
  zhTrack: 0,
  /** 汉字行距倍数（1.4–2.2） */
  zhLine: 1.75,
  /** 蒙文字重 400–700 */
  mnWeight: 400,
  /** 蒙文词距 em（0–0.8）：只作用于词间，词内字距恒为 0（连写不能拉） */
  mnTrack: 0.3,
  /** 蒙文列距倍数（1–2.2），竖排时的列间距 */
  mnLine: 1.4,
  /** 输入框方向：h 横排 / v 竖排（P4.11）。
   *  输入传统蒙古文必须竖排 —— 横排时字形按竖排设计，会挤成一条细柱。
   *  单个输入框可以在界面上覆盖（存在浏览器本地，不进这个字段）。 */
  inputDir: 'h',
}

/** 取值白名单（字符串型设置只认这几个值，别的一律退回默认） */
const TINT_VALUES = new Set(['white', 'cream', 'sky'])
const CONTRAST_VALUES = new Set(['normal', 'strong'])
/** 界面风格白名单 —— 前端多了新皮肤时，这里要同步加，否则会被静默退回 aero */
const SKIN_VALUES = new Set(['minimal', 'aero', 'win11', 'win98', 'winxp'])
/** 字体白名单 —— 必须与前端 ZH_FONTS / MN_FONTS 的 id 一致，不一致会被静默退回默认 */
const ZH_FONT_VALUES = new Set(['auto', 'yahei', 'simsun', 'simhei', 'kaiti', 'dengxian', 'system'])
const MN_FONT_VALUES = new Set(['baiti', 'noto', 'menk', 'system'])
/** 输入方向白名单：h（横排）/ v（竖排） */
const INPUT_DIR_VALUES = new Set(['h', 'v'])

/** 文字格式的数值校验：字重取百位、其余保留两位小数 */
const clampWeight = (v) => Math.min(700, Math.max(300, Math.round(v / 100) * 100))
const clampNum = (v, min, max) => Math.min(max, Math.max(min, Math.round(v * 100) / 100))

export const SETTINGS_KEYS = Object.keys(DEFAULT_SETTINGS)

export function parseSettings(raw) {
  const out = { ...DEFAULT_SETTINGS }
  if (!raw) return out
  try {
    const obj = JSON.parse(String(raw))
    if (!obj || typeof obj !== 'object') return out
    if (Number.isFinite(obj.uiScale)) out.uiScale = Math.min(1.6, Math.max(0.7, obj.uiScale))
    if (Number.isFinite(obj.mnScale)) out.mnScale = Math.min(2, Math.max(0.8, obj.mnScale))
    if (Number.isFinite(obj.bannerHeight)) out.bannerHeight = Math.min(420, Math.max(80, Math.round(obj.bannerHeight)))
    out.bannerCollapsed = Boolean(obj.bannerCollapsed)
    if (typeof obj.searchScope === 'string') out.searchScope = obj.searchScope.slice(0, 16)
  if (obj.searchMatch === 'exact' || obj.searchMatch === 'fuzzy') out.searchMatch = obj.searchMatch
  out.searchVertical = Boolean(obj.searchVertical)
  out.navCollapsed = Boolean(obj.navCollapsed)
  out.navHorizontal = Boolean(obj.navHorizontal)
  if (Number.isFinite(obj.glassAlpha)) out.glassAlpha = Math.min(1, Math.max(0.86, obj.glassAlpha))
  if (Number.isFinite(obj.bgBlur)) out.bgBlur = Math.min(20, Math.max(0, Math.round(obj.bgBlur)))
  if (Number.isFinite(obj.bgScrim)) out.bgScrim = Math.min(0.85, Math.max(0, obj.bgScrim))
  if (TINT_VALUES.has(obj.contentTint)) out.contentTint = obj.contentTint
  if (CONTRAST_VALUES.has(obj.contrast)) out.contrast = obj.contrast
  if (SKIN_VALUES.has(obj.skin)) out.skin = obj.skin
  if (ZH_FONT_VALUES.has(obj.zhFont)) out.zhFont = obj.zhFont
  if (MN_FONT_VALUES.has(obj.mnFont)) out.mnFont = obj.mnFont
  if (Number.isFinite(obj.zhWeight)) out.zhWeight = clampWeight(obj.zhWeight)
  if (Number.isFinite(obj.zhTrack)) out.zhTrack = clampNum(obj.zhTrack, 0, 0.12)
  if (Number.isFinite(obj.zhLine)) out.zhLine = clampNum(obj.zhLine, 1.4, 2.2)
  if (Number.isFinite(obj.mnWeight)) out.mnWeight = clampWeight(obj.mnWeight)
  if (Number.isFinite(obj.mnTrack)) out.mnTrack = clampNum(obj.mnTrack, 0, 0.8)
  if (Number.isFinite(obj.mnLine)) out.mnLine = clampNum(obj.mnLine, 1, 2.2)
  if (INPUT_DIR_VALUES.has(obj.inputDir)) out.inputDir = obj.inputDir
  return out
  } catch {
    return out
  }
}

/** 把前端传来的（部分）settings 合并进已存的 settings，并做类型/范围校验 */
export function mergeSettings(prevRaw, incoming) {
  const prev = parseSettings(prevRaw)
  if (!incoming || typeof incoming !== 'object') return prev
  const next = { ...prev }
  if (Number.isFinite(incoming.uiScale)) next.uiScale = Math.min(1.6, Math.max(0.7, incoming.uiScale))
  if (Number.isFinite(incoming.mnScale)) next.mnScale = Math.min(2, Math.max(0.8, incoming.mnScale))
  if (Number.isFinite(incoming.bannerHeight)) next.bannerHeight = Math.min(420, Math.max(80, Math.round(incoming.bannerHeight)))
  if (typeof incoming.bannerCollapsed === 'boolean') next.bannerCollapsed = incoming.bannerCollapsed
  if (typeof incoming.searchScope === 'string') next.searchScope = incoming.searchScope.slice(0, 16)
  if (incoming.searchMatch === 'exact' || incoming.searchMatch === 'fuzzy') next.searchMatch = incoming.searchMatch
  if (typeof incoming.searchVertical === 'boolean') next.searchVertical = incoming.searchVertical
  if (typeof incoming.navCollapsed === 'boolean') next.navCollapsed = incoming.navCollapsed
  if (typeof incoming.navHorizontal === 'boolean') next.navHorizontal = incoming.navHorizontal
  if (Number.isFinite(incoming.glassAlpha)) next.glassAlpha = Math.min(1, Math.max(0.86, incoming.glassAlpha))
  if (Number.isFinite(incoming.bgBlur)) next.bgBlur = Math.min(20, Math.max(0, Math.round(incoming.bgBlur)))
  if (Number.isFinite(incoming.bgScrim)) next.bgScrim = Math.min(0.85, Math.max(0, incoming.bgScrim))
  if (TINT_VALUES.has(incoming.contentTint)) next.contentTint = incoming.contentTint
  if (CONTRAST_VALUES.has(incoming.contrast)) next.contrast = incoming.contrast
  if (SKIN_VALUES.has(incoming.skin)) next.skin = incoming.skin
  if (ZH_FONT_VALUES.has(incoming.zhFont)) next.zhFont = incoming.zhFont
  if (MN_FONT_VALUES.has(incoming.mnFont)) next.mnFont = incoming.mnFont
  if (Number.isFinite(incoming.zhWeight)) next.zhWeight = clampWeight(incoming.zhWeight)
  if (Number.isFinite(incoming.zhTrack)) next.zhTrack = clampNum(incoming.zhTrack, 0, 0.12)
  if (Number.isFinite(incoming.zhLine)) next.zhLine = clampNum(incoming.zhLine, 1.4, 2.2)
  if (Number.isFinite(incoming.mnWeight)) next.mnWeight = clampWeight(incoming.mnWeight)
  if (Number.isFinite(incoming.mnTrack)) next.mnTrack = clampNum(incoming.mnTrack, 0, 0.8)
  if (Number.isFinite(incoming.mnLine)) next.mnLine = clampNum(incoming.mnLine, 1, 2.2)
  if (INPUT_DIR_VALUES.has(incoming.inputDir)) next.inputDir = incoming.inputDir
  return next
}

/** 数据库行 → 给前端的用户对象（白名单式，密码/盐永远不外带） */
export function toPublicUser(row) {
  if (!row) return null
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name ?? row.username,
    email: row.email ?? null,
    bio: row.bio ?? null,
    avatar: row.avatar ?? null,
    /** 上次换头像的时间（前端据此显示冷却倒计时） */
    avatarUpdatedAt: row.avatar_updated_at ?? null,
    /** 个人页横幅图 */
    banner: row.banner ?? null,
    bannerUpdatedAt: row.banner_updated_at ?? null,
    /** 自定义页面背景图（整屏铺底；null = 用默认渐变底） */
    background: row.background ?? null,
    backgroundUpdatedAt: row.background_updated_at ?? null,
    dailyNew: row.daily_new,
    dailyReview: row.daily_review,
    reviewLimit: row.review_limit ?? 0,
    orderMode: row.order_mode === 'random' ? 'random' : 'smart',
    modes: String(row.modes ?? 'card,choice,spell,cloze')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    mixMastered: Boolean(row.mix_mastered),
    /** 本轮答错的词要不要自动排回队尾再考一遍（默认开） */
    recycleWrong: row.recycle_wrong === undefined ? true : Boolean(row.recycle_wrong),
    /** 显示类偏好（界面缩放 / 横幅高度 / 查词偏好）—— 随用户资料云同步 */
    settings: parseSettings(row.settings),
    /** user | admin：站主才能在设置面板里审核公开词本（后端仍会再校验一次） */
    role: row.role === 'admin' ? 'admin' : 'user',
    /** 账号密保（P4.12）：只回问题文本与设置时间，答案哈希永远不外带 */
    secQuestion: row.sec_question ?? '',
    secUpdatedAt: row.sec_updated_at ?? null,
    /** 会员（P4.20）：只回"到期时间 + 来源"，是不是会员由前端按时间算 */
    vipUntil: row.vip_until ?? null,
    vipSource: row.vip_source ?? null,
    isVip: isVip(row),
    /** 精细记忆曲线（会员功能）：非会员即便库里存着也不回，
     *  否则前端会以为自己在用自定义曲线，而服务端走的是默认值。 */
    srs: isVip(row) ? parseSrs(row.srs) : null,
    createdAt: row.created_at,
  }
}

/* ── 会员判定 ─────────────────────────────────────────────────────
   只认 vip_until 这一列：没有"is_vip"布尔字段，就没有"过期了忘了改"的状态。 */
export function isVip(row, at = Date.now()) {
  if (!row?.vip_until) return false
  const t = Date.parse(row.vip_until)
  return Number.isFinite(t) && t > at
}

/** 剩余天数（向上取整；已过期/没开通 = 0） */
export function vipDaysLeft(row, at = Date.now()) {
  if (!isVip(row, at)) return 0
  const ms = Date.parse(row.vip_until) - at
  return Math.max(0, Math.ceil(ms / 86400_000))
}

/** 曲线参数：库里是 JSON 文本，解析失败就当没设过（宁可回默认值，不要让背诵崩掉） */
export function parseSrs(raw) {
  if (!raw) return null
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    return v && typeof v === 'object' ? v : null
  } catch {
    return null
  }
}

export function toNotebook(row) {
  if (!row) return null
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? '',
    kind: row.kind === 'audio' ? 'audio' : 'note',
    color: row.color ?? '',
    pageCount: row.page_count ?? 0,
    assetCount: row.asset_count ?? 0,
    audioSeconds: Math.round(row.audio_seconds ?? 0),
    visibility: row.visibility ?? 'private',
    reviewStatus: row.review_status ?? 'none',
    shareCode: row.share_code ?? '',
    locked: row.locked === 1,
    lockHint: row.locked === 1 ? (row.lock_hint ?? '') : '',
    publicTitle: row.public_title ?? '',
    publishedAt: row.published_at ?? null,
    viewCount: row.view_count ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    /** 公开分享页要作者名（我的列表里不care，前端按需用） */
    authorName: row.author_name ?? null,
  }
}

/** 页面元信息：locked 时**不含**任何明文（title/blocks 都在密文里） */
export function toNotebookPage(row, { unlocked = false } = {}) {
  return {
    id: row.id,
    notebookId: row.notebook_id,
    title: unlocked || !row.encrypted ? (row.title ?? '') : '',
    blocks: unlocked || !row.encrypted ? parseBlocks(row.blocks) : [],
    sortOrder: row.sort_order ?? 0,
    encrypted: Boolean(row.encrypted),
    updatedAt: row.updated_at,
  }
}

/** blocks 列：明文是数组，密文是信封对象。这里只解析明文，密文交给 lib/crypto.mjs */
export function parseBlocks(raw) {
  if (!raw) return []
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

export function toNotebookAsset(row) {
  return {
    id: row.id,
    notebookId: row.notebook_id,
    kind: row.kind === 'audio' ? 'audio' : 'image',
    name: row.name ?? '',
    mime: row.mime ?? '',
    size: row.size ?? 0,
    duration: row.duration ?? null,
    width: row.width ?? null,
    height: row.height ?? null,
    createdAt: row.created_at,
  }
}

export function toRecord(row) {
  return {
    id: row.id,
    day: row.day,
    newCount: row.new_count,
    reviewCount: row.review_count,
    minutes: row.minutes,
    /* 自动计时的秒数（背诵弹窗累计）。minutes 只是秒数折算后的显示值，
       所以前端想显示"3 分 20 秒"时用这个，别再反推 minutes * 60。 */
    seconds: row.seconds ?? 0,
    note: row.note ?? '',
    updatedAt: row.updated_at,
  }
}

export function toWordbook(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    entryCount: row.entry_count ?? 0,
    noteCount: row.note_count ?? 0,
    /* ── 公开 / 审核（P1+P2，见 公开词库设计.md）────────────────────
       visibility 作者意图；reviewStatus 站主裁决；只有 public + approved 才会进公共列表 */
    visibility: row.visibility ?? 'private',
    reviewStatus: row.review_status ?? 'none',
    reviewNote: row.review_note ?? '',
    includeNotes: row.include_notes === 0 ? false : true,
    publicTitle: row.public_title ?? '',
    publicDescription: row.public_description ?? '',
    /* 分类：公共资源左栏的筛选项（空 = 未分类） */
    category: row.category ?? '',
    /* 分享码：只给作者自己（toWordbook 只用于"我的词本"），空 = 还没生成 */
    shareCode: row.share_code ?? '',
    /* 来源：'' 手建 | 'weak' 系统生成的错词本 */
    source: row.source ?? '',
    publishedAt: row.published_at ?? null,
    favoriteCount: row.favorite_count ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toEntry(row) {
  return {
    id: row.id,
    wordbookId: row.wordbook_id,
    text: row.text,
    phonetic: row.phonetic ?? '',
    meaning: row.meaning ?? '',
    note: row.note ?? '',
    tags: row.tags ? String(row.tags).split(',').filter(Boolean) : [],
    // 变形 / 例句 / 词组（存的是 JSON 文本，坏数据也不抛错，退回空数组）
    ...parseExtras(row.extras),
    // 背单词的记忆状态
    reps: row.reps ?? 0,
    lapses: row.lapses ?? 0,
    ease: row.ease ?? 2.5,
    /* 错词本：weak=1 才进本；wrongAt 用来排序（最近错的在前） */
    weak: row.weak === 1,
    wrongAt: row.wrong_at ?? null,
    intervalDays: row.interval_days ?? 0,
    dueAt: row.due_at ?? null,
    lastReviewedAt: row.last_reviewed_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // 全局查询时会带上所属单词本，方便结果里显示来源
    ...(row.book_name !== undefined ? { wordbookName: row.book_name } : {}),
  }
}

/* ══════════════════════════════════════════════════════════════════
   语法册：行 → 前端对象 / 内置内容入库
   ══════════════════════════════════════════════════════════════════ */

/** JSON 列解析：坏数据退回 fallback，绝不让一条脏记录把整个接口打挂 */
export function parseJson(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback
  try {
    const value = JSON.parse(String(raw))
    return value ?? fallback
  } catch {
    return fallback
  }
}

/** 语法册的自身字段（作者信息由调用方补，公共页/我的列表用的是两份投影） */
export function toGrammarBook(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    isSystem: row.is_system === 1,
    entryCount: row.entry_count ?? 0,
    visibility: row.visibility ?? 'private',
    reviewStatus: row.review_status ?? 'none',
    reviewNote: row.review_note ?? '',
    publicTitle: row.public_title ?? '',
    publicDescription: row.public_description ?? '',
    publishedAt: row.published_at ?? null,
    favoriteCount: row.favorite_count ?? 0,
    /* 分享码只给作者（toGrammarBook 只用于"我的语法册"），空 = 还没生成 */
    shareCode: row.share_code ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.owner_id !== undefined
      ? {
          author: {
            id: row.owner_id ?? 0,
            displayName: row.owner_display_name || row.owner_username || '内置语法库',
            avatar: row.owner_avatar ?? null,
          },
        }
      : {}),
  }
}

/**
 * 课程（P4.31）：册级元数据，**不含 payload** —— 列表接口用它，
 * 整份正文只在 GET /api/courses/:id、公开详情、收藏响应里单独给。
 * 作者信息由调用方补（我的列表不需要，公开列表需要）。
 */
export function toCourseBook(row) {
  return {
    id: row.id,
    title: row.title,
    titleMn: row.title_mn ?? '',
    description: row.description ?? '',
    stage: row.stage ?? '',
    volumeNo: row.volume_no ?? null,
    isSystem: row.is_system === 1,

    /* 草稿修订号：同步的乐观锁。每次 PATCH +1，前端拿它判断"云端有没有新版" */
    revision: row.revision ?? 1,
    lessonCount: row.lesson_count ?? 0,
    wordCount: row.word_count ?? 0,

    visibility: row.visibility ?? 'private',
    reviewStatus: row.review_status ?? 'none',
    reviewNote: row.review_note ?? '',
    publicTitle: row.published_title ?? '',
    publicDescription: row.published_description ?? '',
    publishedRevision: row.published_revision ?? null,
    publishedAt: row.published_at ?? null,
    submittedAt: row.submitted_at ?? null,
    pendingRevision: row.pending_revision ?? null,

    favoriteCount: row.favorite_count ?? 0,
    shareCode: row.share_code ?? '',
    forkedFrom: row.forked_from ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.owner_id !== undefined
      ? {
          author: {
            id: row.owner_id ?? 0,
            displayName: row.owner_display_name || row.owner_username || '官方课程',
            avatar: row.owner_avatar ?? null,
          },
        }
      : {}),
  }
}

export function toGrammarEntry(row) {
  return {
    id: row.id,
    bookId: row.book_id,
    category: row.category,
    title: row.title,
    en: row.en ?? '',
    summary: row.summary ?? '',
    body: parseJson(row.body, []),
    table: parseJson(row.tbl, null),
    examples: parseJson(row.examples, []),
    tips: parseJson(row.tips, []),
    /** 展示方向：h 横排 / v 竖排（P4.12）。脏数据一律按横排处理 */
    dir: row.dir === 'v' ? 'v' : 'h',
    sortOrder: row.sort_order ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/* ══════════════════════════════════════════════════════════════════
   问题反馈 / 赞助（P4.12）
   ══════════════════════════════════════════════════════════════════ */

export const FEEDBACK_KINDS = ['bug', 'feature', 'content', 'other']
export const FEEDBACK_STATUSES = ['open', 'replied', 'closed']

/** 反馈行 → 前端对象。作者名在 SQL 里带出来（author_*），匿名时为 null */
export function toFeedback(row) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    contact: row.contact ?? '',
    page: row.page ?? '',
    status: row.status,
    reply: row.reply ?? '',
    repliedAt: row.replied_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    author:
      row.user_id == null
        ? null
        : {
            id: row.user_id,
            username: row.author_username ?? '',
            displayName: row.author_display_name || row.author_username || '已注销用户',
            avatar: row.author_avatar ?? null,
          },
  }
}

export function toSponsor(row) {
  return {
    id: row.id,
    name: row.name,
    amount: row.amount ?? '',
    note: row.note ?? '',
    visible: row.visible !== 0,
    createdAt: row.created_at,
  }
}

/** 读站点级配置（JSON）；坏数据退回 fallback */
export function readConfig(key, fallback) {
  const row = db.prepare('SELECT value FROM app_config WHERE key = ?').get(key)
  if (!row) return fallback
  return parseJson(row.value, fallback)
}

export function writeConfig(key, value) {
  db.prepare(
    `INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, JSON.stringify(value), nowIso())
  return value
}

/**
 * 内置语法库入库（幂等）。
 *
 * 触发条件只有两个：库里**没有** is_system=1 的册，或者那本册一条条目都没有。
 * 一旦灌过就不再碰它 —— 站主在后台改过的内容不该被重启覆盖。
 *
 * 返回本次灌入的条目数（没做事就是 0），启动日志里会打印。
 */
export function seedGrammar() {
  const seedBook = db.prepare('SELECT * FROM grammar_books WHERE is_system = 1 ORDER BY id LIMIT 1').get()
  let bookId = seedBook?.id

  if (!bookId) {
    const ts = nowIso()
    const info = db
      .prepare(
        `INSERT INTO grammar_books
           (user_id, name, description, is_system, visibility, review_status,
            public_title, public_description, published_at, created_at, updated_at)
         VALUES (NULL, ?, ?, 1, 'public', 'approved', ?, ?, ?, ?, ?)`
      )
      .run(
        '蒙古语语法',
        '内置语法参考：文字与发音、八个格、代词、动词时态、语序、助词。所有人可读，收藏后可以改成自己的版本。',
        '蒙古语语法',
        '从字母到格助词的系统性参考，含八格变化表与例句。',
        ts,
        ts,
        ts
      )
    bookId = Number(info.lastInsertRowid)
    console.log(`[db] 内置语法库已创建（id=${bookId}）`)
  }

  const current = db.prepare('SELECT COUNT(*) AS n FROM grammar_entries WHERE book_id = ?').get(bookId)?.n ?? 0
  if (current > 0) return 0

  const ts = nowIso()
  const insert = db.prepare(
    `INSERT INTO grammar_entries
       (book_id, category, title, en, summary, body, tbl, examples, tips, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  db.exec('BEGIN')
  try {
    GRAMMAR_SEED_ENTRIES.forEach((entry, index) => {
      insert.run(
        bookId,
        entry.category,
        entry.title,
        entry.en ?? null,
        entry.summary ?? null,
        JSON.stringify(Array.isArray(entry.body) ? entry.body : []),
        entry.table ? JSON.stringify(entry.table) : null,
        JSON.stringify(Array.isArray(entry.examples) ? entry.examples : []),
        JSON.stringify(Array.isArray(entry.tips) ? entry.tips : []),
        index,
        ts,
        ts
      )
    })
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  console.log(`[db] 内置语法条目已灌入 ${GRAMMAR_SEED_ENTRIES.length} 条`)
  return GRAMMAR_SEED_ENTRIES.length
}

/* ────────────────────────────────────────────────────────────────
 * 界面文案（P4.13）：中文原文即主键，en / mn 是译文。
 *
 * 播种与站主修改是**两条路**：
 *   · 播种只补"库里没有的原文"，或整批版本号变了才刷新 edited=0 的行；
 *   · 站主在后台改过的行（edited=1）永远不被播种覆盖 —— 否则改完一重启就回退了。
 * ──────────────────────────────────────────────────────────────── */

/** 全部文案（含原文），按区域+原文排序 */
export function listI18nMessages() {
  return db
    .prepare('SELECT src, en, mn, area, edited, updated_at FROM i18n_messages ORDER BY area, src')
    .all()
    .map((r) => ({
      src: r.src,
      en: r.en ?? '',
      mn: r.mn ?? '',
      area: r.area ?? 'common',
      edited: r.edited === 1,
      updatedAt: r.updated_at,
    }))
}

/** 缓存指纹：条数 + 最后修改时间。前端拿它判断本地缓存要不要重拉 */
export function i18nVersion() {
  const row = db
    .prepare('SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), \'\') AS v FROM i18n_messages')
    .get()
  return `${row.n}-${row.v}`
}

/* ── 页面文案自定义（P4.29）────────────────────────────────────── */

/** 页面大字（copy_slots）：按区域 + 位置排序，前端首屏直接取 */
export function listCopySlots() {
  return db
    .prepare('SELECT slot, area, label, mn, edited, updated_at FROM copy_slots ORDER BY area, slot')
    .all()
    .map((r) => ({
      slot: r.slot,
      area: r.area ?? 'home',
      label: r.label ?? '',
      mn: r.mn ?? '',
      edited: r.edited === 1,
      updatedAt: r.updated_at,
    }))
}

/** 投稿记录 → 接口形状。items 是 JSON 快照，解析失败就当空数组（不炸接口） */
export function toCopySubmission(row) {
  let items = []
  try {
    const parsed = JSON.parse(row.items ?? '[]')
    if (Array.isArray(parsed)) items = parsed
  } catch {
    items = []
  }
  return {
    id: row.id,
    note: row.note ?? '',
    items,
    count: Number(row.count ?? items.length),
    status: row.status,
    reviewNote: row.review_note ?? '',
    createdAt: row.created_at,
    reviewedAt: row.reviewed_at ?? null,
    author: row.user_id == null
      ? null
      : { id: row.user_id, username: row.username ?? '' },
  }
}

/** 补出厂默认的页面大字：只插缺的行，改过的一律不动（幂等） */
export function seedCopySlots() {
  const ts = nowIso()
  const insert = db.prepare(
    `INSERT OR IGNORE INTO copy_slots (slot, area, label, mn, edited, updated_at)
     VALUES (?, ?, ?, ?, 0, ?)`
  )
  let inserted = 0
  db.exec('BEGIN')
  try {
    for (const row of COPY_SLOTS) {
      inserted += insert.run(row.slot, row.area ?? 'home', row.label ?? '', row.mn ?? '', ts).changes
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  if (inserted > 0) console.log(`[db] 页面大字新增 ${inserted} 条（共 ${COPY_SLOTS.length} 条种子）`)
  return { inserted }
}

/** 内置播种（幂等）。返回 { inserted, refreshed }，启动日志里打印 */
export function seedI18n() {
  const version = I18N_SEED_VERSION
  const known = readConfig('i18n_seed_version', '')
  const insert = db.prepare(
    `INSERT OR IGNORE INTO i18n_messages (src, en, mn, area, edited, updated_at)
     VALUES (?, ?, ?, ?, 0, ?)`
  )
  const refresh = db.prepare(
    'UPDATE i18n_messages SET en = ?, mn = ?, area = ?, updated_at = ? WHERE src = ? AND edited = 0'
  )
  const ts = nowIso()
  let inserted = 0
  let refreshed = 0

  db.exec('BEGIN')
  try {
    for (const row of I18N_SEED) {
      const res = insert.run(row.src, row.en ?? '', row.mn ?? '', row.area ?? 'common', ts)
      if (res.changes > 0) inserted += 1
      // 版本号变了：只刷新没人动过的行（站主改过的保留）
      else if (known !== version) {
        refreshed += refresh.run(row.en ?? '', row.mn ?? '', row.area ?? 'common', ts, row.src).changes
      }
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  if (known !== version) writeConfig('i18n_seed_version', version)
  if (inserted > 0) console.log(`[db] 界面文案新增 ${inserted} 条（共 ${I18N_SEED.length} 条种子）`)
  if (refreshed > 0) console.log(`[db] 界面文案按种子版本刷新 ${refreshed} 条（站主改过的不动）`)
  return { inserted, refreshed }
}

/* ── 广播增强（P6.2）：自定义台 / 收藏分组 / 历史 / 偏好 ──────────
   内置台清单仍在前端 entertainment.ts（公开、不常变）；
   这里只存用户自己的东西，跟着账号走，换设备能同步。 */
db.exec(`
  CREATE TABLE IF NOT EXISTS radio_custom_stations (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    station_key   TEXT    NOT NULL,
    name          TEXT    NOT NULL,
    mn            TEXT,
    stream        TEXT    NOT NULL,
    backup_stream TEXT,
    region        TEXT,
    lang          TEXT,
    genre         TEXT,
    created_at    TEXT    NOT NULL,
    UNIQUE (user_id, station_key)
  );

  CREATE TABLE IF NOT EXISTS radio_favorites (
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    station_key TEXT    NOT NULL,
    group_name  TEXT    NOT NULL DEFAULT '默认',
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL,
    PRIMARY KEY (user_id, station_key)
  );

  CREATE TABLE IF NOT EXISTS radio_history (
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    station_key TEXT    NOT NULL,
    seconds     INTEGER NOT NULL DEFAULT 0,
    last_at     TEXT    NOT NULL,
    PRIMARY KEY (user_id, station_key)
  );

  CREATE TABLE IF NOT EXISTS radio_settings (
    user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    buffer_seconds INTEGER NOT NULL DEFAULT 6,
    quality        TEXT    NOT NULL DEFAULT 'auto',
    normalize      INTEGER NOT NULL DEFAULT 0,
    eq             TEXT    NOT NULL DEFAULT 'flat',
    traffic_limit  INTEGER NOT NULL DEFAULT 0,
    alarm          TEXT    NOT NULL DEFAULT '',
    updated_at     TEXT    NOT NULL
  );
`)
