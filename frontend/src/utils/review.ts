/**
 * 审核列表的三条小工具（P4.31）。
 *
 * 后台和"设置"面板里的待审列表是**一条流**：词本 / 语法册 / 课程混在一起。
 * 三者的字段名不一样（name vs title、entryCount vs lessonCount），
 * 模板里到处写 `item.kind === 'course' ? ... : ...` 会很容易漏，
 * 所以判断集中在这里，视图只负责显示。
 */
import type { CourseBook, GrammarBook, ReviewItem, Wordbook } from '@/types'

/** 卡片标题：优先用对外标题（作者公开时改的那个），否则用原题 */
export function reviewTitle(item: ReviewItem): string {
  if (item.kind === 'course') return item.book.publicTitle || item.book.title
  if (item.kind === 'grammar') return item.book.publicTitle || item.book.name
  return item.book.publicTitle || item.book.name
}

/** 类型徽章 */
export function reviewKindLabel(kind: ReviewItem['kind']): string {
  if (kind === 'grammar') return '语法册'
  if (kind === 'course') return '课程'
  return '词本'
}

/** 规模一行字：词本另有"几条笔记"，所以词本那支在模板里单独写 */
export function reviewSizeText(item: ReviewItem): string {
  if (item.kind === 'grammar') return `${item.book.entryCount} 条语法`
  if (item.kind === 'course') return `${item.book.lessonCount} 课 · ${item.book.wordCount} 词`
  return `${item.book.entryCount} 词`
}

export type AnyReviewBook = Wordbook | GrammarBook | CourseBook
