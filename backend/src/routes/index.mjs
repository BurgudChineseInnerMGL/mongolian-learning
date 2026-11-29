/**
 * 路由表：method + 正则（可带命名分组，分组会作为 params 传给 handler）。
 * auth: true 表示需要登录；body: true 表示要先读并解析 JSON 请求体。
 */
import * as auth from './auth.mjs'
import * as profile from './profile.mjs'
import * as books from './wordbooks.mjs'
import * as study from './study.mjs'
import * as dictionary from './dictionary.mjs'
import * as admin from './admin.mjs'
import * as pub from './public.mjs'
import * as grammar from './grammar.mjs'
import * as courses from './courses.mjs'
import * as feedback from './feedback.mjs'
import * as support from './support.mjs'
import * as i18n from './i18n.mjs'
import * as copy from './copy.mjs'
import * as ocr from './ocr.mjs'
import * as vip from './vip.mjs'
import * as notebook from './notebooks.mjs'
import * as adminNotebook from './adminNotebooks.mjs'
import * as features from './features.mjs'
import * as audit from './audit.mjs'
import * as live from './live.mjs'
import * as radio from './radio.mjs'

/** 新路由统一把 handler 的返回值包进 body —— 和既有路由的 { status, body } 约定对齐 */
const withBody = (fn) => (ctx) => {
  const res = fn(ctx)
  if (res?.status === 204) return res
  return { body: res }
}

export const routes = [
  // ── 广播增强：自定义台 / 收藏分组 / 历史 / 偏好（跟着账号同步）──
  { method: 'GET', pattern: /^\/api\/radio\/state$/, handler: withBody(radio.state), auth: 'optional' },
  { method: 'GET', pattern: /^\/api\/radio\/settings$/, handler: withBody(radio.settings), auth: 'optional' },
  { method: 'PATCH', pattern: /^\/api\/radio\/settings$/, handler: withBody(radio.updateSettings), auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/radio\/station$/, handler: withBody(radio.addStation), auth: true, body: true },
  { method: 'PATCH', pattern: /^\/api\/radio\/station\/(?<id>\d+)$/, handler: withBody(radio.updateStation), auth: true, body: true },
  { method: 'DELETE', pattern: /^\/api\/radio\/station\/(?<id>\d+)$/, handler: withBody(radio.deleteStation), auth: true },
  { method: 'POST', pattern: /^\/api\/radio\/favorite$/, handler: withBody(radio.favorite), auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/radio\/favorite\/order$/, handler: withBody(radio.reorderFavorites), auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/radio\/unfavorite$/, handler: withBody(radio.unfavorite), auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/radio\/history$/, handler: withBody(radio.reportHistory), auth: true, body: true },
  { method: 'DELETE', pattern: /^\/api\/radio\/history$/, handler: withBody(radio.clearHistory), auth: true },

  // ── 直播互动（P6）：数据全来自本站，在线人数 = 本站正在看的人数 ────
  /* state 可匿名读（没登录时只给公开计数）；写操作一律要登录 */
  { method: 'GET', pattern: /^\/api\/live\/state$/, handler: withBody(live.state), auth: 'optional' },
  { method: 'POST', pattern: /^\/api\/live\/ticket$/, handler: withBody(live.ticket), auth: true },
  { method: 'GET', pattern: /^\/api\/live\/settings$/, handler: withBody(live.settings), auth: 'optional' },
  { method: 'PATCH', pattern: /^\/api\/live\/settings$/, handler: withBody(live.updateSettings), auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/live\/danmaku$/, handler: withBody(live.postDanmaku), auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/live\/comment$/, handler: withBody(live.postComment), auth: true, body: true },
  { method: 'DELETE', pattern: /^\/api\/live\/comment\/(?<id>\d+)$/, handler: withBody(live.deleteComment), auth: true },
  { method: 'POST', pattern: /^\/api\/live\/like$/, handler: withBody(live.like), auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/live\/unlike$/, handler: withBody(live.unlike), auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/live\/favorite$/, handler: withBody(live.favorite), auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/live\/unfavorite$/, handler: withBody(live.unfavorite), auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/live\/watch$/, handler: withBody(live.watch), auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/live\/mark$/, handler: withBody(live.addMark), auth: true, body: true },
  { method: 'DELETE', pattern: /^\/api\/live\/mark\/(?<id>\d+)$/, handler: withBody(live.removeMark), auth: true },
  { method: 'POST', pattern: /^\/api\/live\/report$/, handler: withBody(live.report), auth: true, body: true },
  { method: 'GET', pattern: /^\/api\/live\/mine$/, handler: withBody(live.mine), auth: true },
  { method: 'GET', pattern: /^\/api\/admin\/live\/reports$/, handler: withBody(live.adminReports), auth: true },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/live\/reports\/(?<id>\d+)$/,
    handler: withBody(live.decideReport),
    auth: true,
    body: true,
  },

  // ── 功能开关（P4.27）：公开读 / 站主改 ─────────────────────────
  /* 「支持」入口是否出现，全看 vip 这一项；关着的时候前台完全不提会员。 */
  { method: 'GET', pattern: /^\/api\/features$/, handler: features.getFeatures },
  { method: 'PATCH', pattern: /^\/api\/admin\/features$/, handler: features.updateFeatures, auth: true, body: true },

  // ── 日志与存档（P4.28）：站主查审计日志 / 校验哈希链 / 投稿存档 ──
  /* 顺序：verify、export 这些字面量必须排在 submissions/:id 之前 */
  { method: 'GET', pattern: /^\/api\/admin\/audit\/stats$/, handler: audit.stats, auth: true },
  { method: 'GET', pattern: /^\/api\/admin\/audit\/verify$/, handler: audit.verify, auth: true },
  { method: 'GET', pattern: /^\/api\/admin\/audit\/logs$/, handler: audit.logs, auth: true },
  { method: 'GET', pattern: /^\/api\/admin\/audit\/export$/, handler: audit.exportJsonl, auth: true },
  { method: 'GET', pattern: /^\/api\/admin\/audit\/submissions$/, handler: audit.submissions, auth: true },
  {
    method: 'GET',
    pattern: /^\/api\/admin\/audit\/submissions\/(?<id>\d+)$/,
    handler: audit.submission,
    auth: true,
  },
  { method: 'POST', pattern: /^\/api\/admin\/audit\/purge$/, handler: audit.purge, auth: true, body: true },

  // ── 界面文案（P4.13）：公开读全表 / 站主改译文 ─────────────────
  { method: 'GET', pattern: /^\/api\/i18n$/, handler: i18n.messages },
  { method: 'GET', pattern: /^\/api\/admin\/i18n$/, handler: i18n.listForAdmin, auth: true },
  { method: 'PATCH', pattern: /^\/api\/admin\/i18n$/, handler: i18n.update, auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/admin\/i18n\/reset$/, handler: i18n.reset, auth: true, body: true },
  { method: 'GET', pattern: /^\/api\/admin\/i18n\/export$/, handler: i18n.exportSeed, auth: true },

  // ── 页面文案自定义 / 导出 / 投稿（P4.29）────────────────────────
  /* 顺序：字面量（slots / catalog / mine）都排在 submissions/:id 之前 */
  { method: 'GET', pattern: /^\/api\/copy\/slots$/, handler: copy.slots },
  { method: 'GET', pattern: /^\/api\/copy\/catalog$/, handler: copy.catalog },
  { method: 'POST', pattern: /^\/api\/copy\/submissions$/, handler: copy.createSubmission, auth: true, body: true },
  { method: 'GET', pattern: /^\/api\/copy\/submissions\/mine$/, handler: copy.mySubmissions, auth: true },
  { method: 'GET', pattern: /^\/api\/admin\/copy\/submissions$/, handler: copy.listSubmissions, auth: true },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/copy\/submissions\/(?<id>\d+)\/decide$/,
    handler: copy.decideSubmission,
    auth: true,
    body: true,
  },

  // ── 图片识字（P4.14）：引擎能力 + 逐列识别 ─────────────────────
  { method: 'GET', pattern: /^\/api\/ocr\/engines$/, handler: ocr.engines, auth: true },
  {
    method: 'POST',
    pattern: /^\/api\/ocr$/,
    handler: ocr.recognize,
    auth: true,
    body: true,
    // 图片走 base64，默认 1MB 的请求体上限不够用（前端已压到长边 1600px）
    bodyLimit: 8 * 1024 * 1024,
  },

  // ── 健康检查 / 认证 ────────────────────────────────────────────
  { method: 'GET', pattern: /^\/api\/health$/, handler: auth.health },
  { method: 'GET', pattern: /^\/api\/legal$/, handler: auth.legal },
  { method: 'POST', pattern: /^\/api\/auth\/register$/, handler: auth.register, body: true },
  { method: 'POST', pattern: /^\/api\/auth\/login$/, handler: auth.login, body: true },
  { method: 'POST', pattern: /^\/api\/auth\/logout$/, handler: auth.logout, auth: true },
  { method: 'GET', pattern: /^\/api\/auth\/me$/, handler: auth.me, auth: true },

  // ── 账号密保（P4.12）──────────────────────────────────────────
  // 已登录：看 / 设 / 清 密保，改密码
  { method: 'GET', pattern: /^\/api\/auth\/security-questions$/, handler: auth.securityQuestions },
  { method: 'GET', pattern: /^\/api\/auth\/security$/, handler: auth.securityInfo, auth: true },
  { method: 'PUT', pattern: /^\/api\/auth\/security$/, handler: auth.setSecurity, auth: true, body: true },
  { method: 'DELETE', pattern: /^\/api\/auth\/security$/, handler: auth.clearSecurity, auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/auth\/password$/, handler: auth.changePassword, auth: true, body: true },
  // 未登录：忘了密码 → 取密保问题 → 凭答案重设（成功后直接登录）
  { method: 'POST', pattern: /^\/api\/auth\/recover$/, handler: auth.recover, body: true },
  { method: 'POST', pattern: /^\/api\/auth\/reset-password$/, handler: auth.resetPassword, body: true },

  // ── 用户详细资料 / 个人记录 ────────────────────────────────────
  { method: 'PATCH', pattern: /^\/api\/users\/me$/, handler: profile.updateMe, auth: true, body: true },
  // 上传头像（base64 data URL）与取回头像图片
  { method: 'POST', pattern: /^\/api\/users\/me\/avatar$/, handler: profile.uploadAvatar, auth: true, body: true },
  // 个人页横幅（和头像同一套上传/冷却逻辑；放宽 body 上限以容纳裁剪后的高清图）
  { method: 'POST', pattern: /^\/api\/users\/me\/banner$/, handler: profile.uploadBanner, auth: true, body: true, bodyLimit: 12 * 1024 * 1024 },
  // 自定义页面背景（整屏铺底；同横幅放宽 body 上限）
  { method: 'POST', pattern: /^\/api\/users\/me\/background$/, handler: profile.uploadBackground, auth: true, body: true, bodyLimit: 12 * 1024 * 1024 },
  { method: 'GET', pattern: /^\/api\/avatars\/[^/]+$/, handler: profile.getAvatar },
  { method: 'GET', pattern: /^\/api\/users\/me\/stats$/, handler: profile.stats, auth: true },
  { method: 'GET', pattern: /^\/api\/users\/me\/records$/, handler: profile.listRecords, auth: true },
  {
    method: 'PUT',
    pattern: /^\/api\/users\/me\/records\/(?<day>\d{4}-\d{2}-\d{2})$/,
    handler: profile.upsertRecord,
    auth: true,
    body: true,
  },

  // ── 单词本 ────────────────────────────────────────────────────
  { method: 'GET', pattern: /^\/api\/wordbooks$/, handler: books.listBooks, auth: true },
  { method: 'POST', pattern: /^\/api\/wordbooks$/, handler: books.createBook, auth: true, body: true },
  { method: 'GET', pattern: /^\/api\/wordbooks\/(?<id>\d+)$/, handler: books.getBook, auth: true },
  { method: 'PATCH', pattern: /^\/api\/wordbooks\/(?<id>\d+)$/, handler: books.updateBook, auth: true, body: true },
  { method: 'DELETE', pattern: /^\/api\/wordbooks\/(?<id>\d+)$/, handler: books.deleteBook, auth: true },
  {
    method: 'POST',
    pattern: /^\/api\/wordbooks\/(?<id>\d+)\/entries$/,
    handler: books.createEntry,
    auth: true,
    body: true,
  },
  // 批量导入词条（CSV/纯文本在前端解析好，整批送上来；一次最多 2000 条，1MB 不够用）
  {
    method: 'POST',
    pattern: /^\/api\/wordbooks\/(?<id>\d+)\/entries\/import$/,
    handler: books.importEntries,
    auth: true,
    body: true,
    bodyLimit: 8 * 1024 * 1024,
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/wordbooks\/(?<id>\d+)\/entries\/(?<entryId>\d+)$/,
    handler: books.updateEntry,
    auth: true,
    body: true,
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/wordbooks\/(?<id>\d+)\/entries\/(?<entryId>\d+)$/,
    handler: books.deleteEntry,
    auth: true,
  },
  // 跨单词本查词条（词形 / 释义 / 笔记 / 标签都能命中）—— 这是「我的词库」那一路
  { method: 'GET', pattern: /^\/api\/search\/entries$/, handler: books.searchEntries, auth: true },

  // 公开词本：提交审核 / 链接可见 / 撤回（作者本人）
  { method: 'POST', pattern: /^\/api\/wordbooks\/(?<id>\d+)\/publish$/, handler: books.publishBook, auth: true, body: true },
  /* 分享码（P4.5）：拿码 / 换码。对外只给码，不再用 /s/{id} 那种可遍历的编号 */
  { method: 'POST', pattern: /^\/api\/wordbooks\/(?<id>\d+)\/share$/, handler: books.ensureShareCode, auth: true },
  { method: 'POST', pattern: /^\/api\/wordbooks\/(?<id>\d+)\/share\/reset$/, handler: books.resetShareCode, auth: true },

  // ── 站主审核（公开词本）─────────────────────────────────────────
  { method: 'GET', pattern: /^\/api\/admin\/reviews$/, handler: admin.listReviews, auth: true },
  { method: 'GET', pattern: /^\/api\/admin\/reviews\/count$/, handler: admin.reviewCount, auth: true },
  { method: 'POST', pattern: /^\/api\/admin\/reviews\/(?<id>\d+)$/, handler: admin.decideReview, auth: true, body: true },

  // ── 站主后台（/admin 页面）：概览 / 用户 / 词本 ─────────────────
  // 注意顺序：reviews/count 是字面量，必须排在 reviews/:id 这种带分组的正则前面。
  { method: 'GET', pattern: /^\/api\/admin\/overview$/, handler: admin.overview, auth: true },
  { method: 'GET', pattern: /^\/api\/admin\/users$/, handler: admin.listUsers, auth: true },
  { method: 'PUT', pattern: /^\/api\/admin\/users\/(?<id>\d+)\/role$/, handler: admin.setUserRole, auth: true, body: true },
  { method: 'GET', pattern: /^\/api\/admin\/wordbooks$/, handler: admin.listBooks, auth: true },
  /* 语法册管理（后台补齐）：全站通看，含内置库；审核动作仍走上面的 reviews 那条流 */
  { method: 'GET', pattern: /^\/api\/admin\/grammar\/books$/, handler: admin.listGrammarBooks, auth: true },

  // ── 公共词本（P3）：读可匿名（auth: 'optional' 只是"有 token 就认出是谁"）──
  { method: 'GET', pattern: /^\/api\/public\/wordbooks$/, handler: pub.listPublicBooks, auth: 'optional' },
  /* 左栏计数（分类 / 作者 / 我的 / 我收藏的）。放在 /wordbooks/:id 之前无所谓：
     两者路径不同段数，正则不会互相抢 */
  { method: 'GET', pattern: /^\/api\/public\/facets$/, handler: pub.publicFacets, auth: 'optional' },
  /* 主页「公共资源」板块（P5）：三类公开资源的计数 + 最新几条，一屏拿齐。
     路径不在 /wordbooks 下面，正则也不会和 ::id 抢 */
  { method: 'GET', pattern: /^\/api\/public\/overview$/, handler: pub.publicOverview, auth: 'optional' },
  { method: 'GET', pattern: /^\/api\/public\/wordbooks\/(?<id>\d+)$/, handler: pub.getPublicBook, auth: 'optional' },
  /* 凭分享码打开（免登录）：和上面按 id 的是同一份正文，只是入口用码 */
  { method: 'GET', pattern: /^\/api\/public\/share\/(?<code>[A-Za-z0-9]+)$/, handler: pub.getSharedBook, auth: 'optional' },
  { method: 'POST', pattern: /^\/api\/public\/wordbooks\/(?<id>\d+)\/favorite$/, handler: pub.favoriteBook, auth: true, body: true },
  { method: 'DELETE', pattern: /^\/api\/public\/wordbooks\/(?<id>\d+)\/favorite$/, handler: pub.unfavoriteBook, auth: true },

  // ── 语法册（P4.10）：与单词本同构，内置语法库 is_system=1 只读（站主可写）──
  { method: 'GET', pattern: /^\/api\/grammar\/categories$/, handler: grammar.listCategories },
  { method: 'GET', pattern: /^\/api\/grammar\/books$/, handler: grammar.listBooks, auth: true },
  { method: 'POST', pattern: /^\/api\/grammar\/books$/, handler: grammar.createBook, auth: true, body: true },
  { method: 'GET', pattern: /^\/api\/grammar\/books\/(?<id>\d+)$/, handler: grammar.getBook, auth: true },
  { method: 'PATCH', pattern: /^\/api\/grammar\/books\/(?<id>\d+)$/, handler: grammar.updateBook, auth: true, body: true },
  { method: 'DELETE', pattern: /^\/api\/grammar\/books\/(?<id>\d+)$/, handler: grammar.deleteBook, auth: true },
  {
    method: 'POST',
    pattern: /^\/api\/grammar\/books\/(?<id>\d+)\/entries$/,
    handler: grammar.createEntry,
    auth: true,
    body: true,
  },
  {
    method: 'POST',
    pattern: /^\/api\/grammar\/books\/(?<id>\d+)\/entries\/import$/,
    handler: grammar.importEntries,
    auth: true,
    body: true,
    bodyLimit: 4 * 1024 * 1024,
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/grammar\/books\/(?<id>\d+)\/entries\/(?<entryId>\d+)$/,
    handler: grammar.updateEntry,
    auth: true,
    body: true,
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/grammar\/books\/(?<id>\d+)\/entries\/(?<entryId>\d+)$/,
    handler: grammar.deleteEntry,
    auth: true,
  },
  { method: 'POST', pattern: /^\/api\/grammar\/books\/(?<id>\d+)\/publish$/, handler: grammar.publishBook, auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/grammar\/books\/(?<id>\d+)\/share$/, handler: grammar.ensureShareCode, auth: true },
  { method: 'POST', pattern: /^\/api\/grammar\/books\/(?<id>\d+)\/share\/reset$/, handler: grammar.resetShareCode, auth: true },

  // 公共语法册：读可匿名；facets 必须排在 :id 之前（字面量路径）
  { method: 'GET', pattern: /^\/api\/public\/grammar$/, handler: pub.listPublicGrammar, auth: 'optional' },
  { method: 'GET', pattern: /^\/api\/public\/grammar\/facets$/, handler: pub.grammarFacets, auth: 'optional' },
  { method: 'GET', pattern: /^\/api\/public\/grammar\/(?<id>\d+)$/, handler: pub.getPublicGrammar, auth: 'optional' },
  {
    method: 'POST',
    pattern: /^\/api\/public\/grammar\/(?<id>\d+)\/favorite$/,
    handler: pub.favoriteGrammar,
    auth: true,
    body: true,
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/public\/grammar\/(?<id>\d+)\/favorite$/,
    handler: pub.unfavoriteGrammar,
    auth: true,
  },

  // ── 课程（P4.31）：私人课程 + 发布，见 课程公开设计.md ──────────
  { method: 'GET', pattern: /^\/api\/courses$/, handler: courses.listCourses, auth: true },
  { method: 'POST', pattern: /^\/api\/courses$/, handler: courses.createCourse, auth: true, body: true },
  { method: 'GET', pattern: /^\/api\/courses\/(?<id>\d+)$/, handler: courses.getCourse, auth: true },
  { method: 'PATCH', pattern: /^\/api\/courses\/(?<id>\d+)$/, handler: courses.updateCourse, auth: true, body: true },
  { method: 'DELETE', pattern: /^\/api\/courses\/(?<id>\d+)$/, handler: courses.deleteCourse, auth: true },
  { method: 'POST', pattern: /^\/api\/courses\/(?<id>\d+)\/publish$/, handler: courses.publishCourse, auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/courses\/(?<id>\d+)\/share$/, handler: courses.ensureShareCode, auth: true },
  { method: 'POST', pattern: /^\/api\/courses\/(?<id>\d+)\/share\/reset$/, handler: courses.resetShareCode, auth: true },
  { method: 'GET', pattern: /^\/api\/courses\/(?<id>\d+)\/progress$/, handler: courses.getCourseProgress, auth: true },
  {
    method: 'PUT',
    pattern: /^\/api\/courses\/(?<id>\d+)\/progress$/,
    handler: courses.saveCourseProgress,
    auth: true,
    body: true,
  },

  // 公开课程：读可匿名；facets / by-code 是字面量，必须排在 :id 之前
  { method: 'GET', pattern: /^\/api\/public\/courses$/, handler: pub.listPublicCourses, auth: 'optional' },
  { method: 'GET', pattern: /^\/api\/public\/courses\/facets$/, handler: pub.courseFacets, auth: 'optional' },
  { method: 'GET', pattern: /^\/api\/public\/courses\/search$/, handler: pub.searchPublicCourses, auth: 'optional' },
  { method: 'GET', pattern: /^\/api\/public\/courses\/by-code\/(?<code>[0-9A-Za-z]+)$/, handler: pub.getPublicCourseByCode, auth: 'optional' },
  { method: 'GET', pattern: /^\/api\/public\/courses\/(?<id>\d+)$/, handler: pub.getPublicCourse, auth: 'optional' },
  { method: 'GET', pattern: /^\/api\/public\/courses\/(?<id>\d+)\/social$/, handler: pub.getCourseSocial, auth: 'optional' },
  {
    method: 'POST',
    pattern: /^\/api\/public\/courses\/(?<id>\d+)\/rating$/,
    handler: pub.rateCourse,
    auth: true,
    body: true,
  },
  {
    method: 'POST',
    pattern: /^\/api\/public\/courses\/(?<id>\d+)\/comment$/,
    handler: pub.commentCourse,
    auth: true,
    body: true,
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/public\/courses\/(?<id>\d+)\/comment\/(?<cid>\d+)$/,
    handler: pub.deleteCourseComment,
    auth: true,
  },
  {
    method: 'POST',
    pattern: /^\/api\/public\/courses\/(?<id>\d+)\/favorite$/,
    handler: pub.favoriteCourse,
    auth: true,
    body: true,
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/public\/courses\/(?<id>\d+)\/favorite$/,
    handler: pub.unfavoriteCourse,
    auth: true,
  },

  // 后台课程总览（审核动作仍走 /api/admin/reviews，kind=course）
  { method: 'GET', pattern: /^\/api\/admin\/courses$/, handler: admin.listCourses, auth: true },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/courses\/(?<id>\d+)\/promote$/,
    handler: admin.promoteCourse,
    auth: true,
    body: true,
  },

  // 标准词典（和「我的词库」分开的另一路，来源见 dictionary.mjs 顶部说明）
  { method: 'GET', pattern: /^\/api\/words\/search$/, handler: dictionary.searchWords, auth: true },
  { method: 'GET', pattern: /^\/api\/words\/(?<id>\d+)$/, handler: dictionary.getWord, auth: true },

  // ── 背单词 ────────────────────────────────────────────────────
  { method: 'GET', pattern: /^\/api\/study\/queue$/, handler: study.queue, auth: true },
  { method: 'POST', pattern: /^\/api\/study\/review$/, handler: study.review, auth: true, body: true },
  /* 计时（P4.18）：每次 review 可以带 seconds，这条用于"一张都没交就关掉"的补报 */
  { method: 'POST', pattern: /^\/api\/study\/time$/, handler: study.addTime, auth: true, body: true },
  /* 错词本（P4.18）：清单 / 生成词本 / 手动移出。
     字面量 weak/book 必须排在带 :id 的 clear 前面 */
  { method: 'GET', pattern: /^\/api\/study\/weak$/, handler: study.weakList, auth: true },
  { method: 'POST', pattern: /^\/api\/study\/weak\/book$/, handler: study.buildWeakBook, auth: true, body: true },
  {
    method: 'POST',
    pattern: /^\/api\/study\/weak\/(?<id>\d+)\/clear$/,
    handler: study.clearWeak,
    auth: true,
  },

  // ── 问题反馈（P4.12）──────────────────────────────────────────
  { method: 'POST', pattern: /^\/api\/feedback$/, handler: feedback.createFeedback, auth: true, body: true },
  { method: 'GET', pattern: /^\/api\/feedback\/mine$/, handler: feedback.myFeedback, auth: true },
  // 站主：全部反馈 / 答复 / 改状态
  { method: 'GET', pattern: /^\/api\/admin\/feedback$/, handler: feedback.listFeedback, auth: true },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/feedback\/(?<id>\d+)\/reply$/,
    handler: feedback.replyFeedback,
    auth: true,
    body: true,
  },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/feedback\/(?<id>\d+)\/status$/,
    handler: feedback.setFeedbackStatus,
    auth: true,
    body: true,
  },

  // ── 赞助专区（P4.12）──────────────────────────────────────────
  { method: 'GET', pattern: /^\/api\/support$/, handler: support.supportInfo },
  /* 后台的「赞助」板块要连隐藏的鸣谢一起管，公开那个接口只给 visible = 1 */
  { method: 'GET', pattern: /^\/api\/admin\/sponsors$/, handler: support.adminSponsors, auth: true },
  { method: 'PATCH', pattern: /^\/api\/support$/, handler: support.updateSupport, auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/support\/thanks$/, handler: support.addThanks, auth: true, body: true },
  {
    method: 'PATCH',
    pattern: /^\/api\/support\/thanks\/(?<id>\d+)$/,
    handler: support.updateThanks,
    auth: true,
    body: true,
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/support\/thanks\/(?<id>\d+)$/,
    handler: support.deleteThanks,
    auth: true,
  },

  /* ── 会员（P4.20）────────────────────────────────────────────────
     兑换码是唯一的"开通"入口（不走在线支付，见 vip.mjs 顶部说明）。 */
  { method: 'GET', pattern: /^\/api\/vip$/, handler: vip.status, auth: true },
  { method: 'POST', pattern: /^\/api\/vip\/redeem$/, handler: vip.redeem, auth: true, body: true },
  /* 精细记忆曲线：读对所有登录用户开放（看得到才判断值不值），写要会员 */
  { method: 'GET', pattern: /^\/api\/study\/srs$/, handler: vip.getSrs, auth: true },
  { method: 'PUT', pattern: /^\/api\/study\/srs$/, handler: vip.putSrs, auth: true, body: true },
  { method: 'DELETE', pattern: /^\/api\/study\/srs$/, handler: vip.resetSrs, auth: true },
  { method: 'GET', pattern: /^\/api\/admin\/vip\/codes$/, handler: vip.listCodes, auth: true },
  { method: 'POST', pattern: /^\/api\/admin\/vip\/codes$/, handler: vip.createCodes, auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/admin\/vip\/codes\/disable$/, handler: vip.disableCode, auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/admin\/vip\/grant$/, handler: vip.grant, auth: true, body: true },
  /* 后台会员名册（P4.26）：谁、到哪天、还剩几天、从哪来；收回也是这一组 */
  { method: 'GET', pattern: /^\/api\/admin\/vip\/users$/, handler: vip.listVipUsers, auth: true },
  { method: 'POST', pattern: /^\/api\/admin\/vip\/revoke$/, handler: vip.revoke, auth: true, body: true },

  /* ── 高级笔记本（P4.20）─────────────────────────────────────────
     顺序：字面量段（import / 无 id 的集合）先于带 :id 的规则；
     页面与附件的子路径都带明确的 /pages /assets 段，不会互抢。 */
  { method: 'GET', pattern: /^\/api\/notebooks$/, handler: notebook.list, auth: true },
  { method: 'POST', pattern: /^\/api\/notebooks$/, handler: notebook.create, auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/notebooks\/import$/, handler: notebook.importNotebook, auth: true, body: true, bodyLimit: 24 * 1024 * 1024 },
  { method: 'GET', pattern: /^\/api\/notebooks\/(?<id>\d+)$/, handler: notebook.detail, auth: true },
  { method: 'PATCH', pattern: /^\/api\/notebooks\/(?<id>\d+)$/, handler: notebook.update, auth: true, body: true },
  { method: 'DELETE', pattern: /^\/api\/notebooks\/(?<id>\d+)$/, handler: notebook.remove, auth: true },
  { method: 'POST', pattern: /^\/api\/notebooks\/(?<id>\d+)\/pages$/, handler: notebook.addPage, auth: true, body: true },
  {
    method: 'PATCH',
    pattern: /^\/api\/notebooks\/(?<id>\d+)\/pages\/(?<pageId>\d+)$/,
    handler: notebook.savePage,
    auth: true,
    body: true,
    // 一页最多 400 块，手写笔迹点多的时候 JSON 能到几 MB
    bodyLimit: 12 * 1024 * 1024,
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/notebooks\/(?<id>\d+)\/pages\/(?<pageId>\d+)$/,
    handler: notebook.deletePage,
    auth: true,
  },
  {
    method: 'POST',
    pattern: /^\/api\/notebooks\/(?<id>\d+)\/assets$/,
    handler: notebook.uploadAsset,
    auth: true,
    body: true,
    // base64 会膨胀 1.37 倍：录音上限 12MB → 请求体上限 20MB
    bodyLimit: 20 * 1024 * 1024,
  },
  { method: 'GET', pattern: /^\/api\/notebook-assets\/(?<assetId>\d+)$/, handler: notebook.getAsset, auth: 'optional' },
  {
    method: 'DELETE',
    pattern: /^\/api\/notebooks\/(?<id>\d+)\/assets\/(?<assetId>\d+)$/,
    handler: notebook.deleteAsset,
    auth: true,
  },
  { method: 'POST', pattern: /^\/api\/notebooks\/(?<id>\d+)\/lock$/, handler: notebook.lock, auth: true, body: true },
  { method: 'POST', pattern: /^\/api\/notebooks\/(?<id>\d+)\/unlock$/, handler: notebook.unlock, auth: true, body: true },
  {
    method: 'POST',
    pattern: /^\/api\/notebooks\/(?<id>\d+)\/lock\/remove$/,
    handler: notebook.removeLock,
    auth: true,
    body: true,
  },
  { method: 'POST', pattern: /^\/api\/notebooks\/(?<id>\d+)\/share$/, handler: notebook.ensureShare, auth: true },
  { method: 'POST', pattern: /^\/api\/notebooks\/(?<id>\d+)\/share\/reset$/, handler: notebook.resetShare, auth: true },
  { method: 'POST', pattern: /^\/api\/notebooks\/(?<id>\d+)\/publish$/, handler: notebook.publish, auth: true, body: true },
  { method: 'GET', pattern: /^\/api\/notebooks\/(?<id>\d+)\/export$/, handler: notebook.exportNotebook, auth: true },

  /* 后台：笔记本管理（P4.26）—— 名册 / 元信息 / 撤下公开 / 强制删除 */
  { method: 'GET', pattern: /^\/api\/admin\/notebooks$/, handler: adminNotebook.listNotebooks, auth: true },
  { method: 'GET', pattern: /^\/api\/admin\/notebooks\/(?<id>\d+)$/, handler: adminNotebook.notebookDetail, auth: true },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/notebooks\/(?<id>\d+)\/unpublish$/,
    handler: adminNotebook.unpublish,
    auth: true,
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/admin\/notebooks\/(?<id>\d+)$/,
    handler: adminNotebook.deleteNotebook,
    auth: true,
  },

  /* 免登录：公开列表 / 凭码读 / 凭码解锁 / 凭码导出 */
  { method: 'GET', pattern: /^\/api\/public\/notebooks$/, handler: notebook.publicList },
  { method: 'GET', pattern: /^\/api\/public\/notebooks\/(?<code>[A-Za-z0-9]+)$/, handler: notebook.publicDetail },
  {
    method: 'POST',
    pattern: /^\/api\/public\/notebooks\/(?<code>[A-Za-z0-9]+)\/unlock$/,
    handler: notebook.publicUnlock,
    body: true,
  },
  {
    method: 'GET',
    pattern: /^\/api\/public\/notebooks\/(?<code>[A-Za-z0-9]+)\/export$/,
    handler: notebook.publicExport,
  },
]
