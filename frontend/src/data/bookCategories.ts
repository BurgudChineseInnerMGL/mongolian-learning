/**
 * 单词本分类 —— 与 backend/src/routes/wordbooks.mjs 的 BOOK_CATEGORIES 保持一致。
 *
 * 为什么前端也存一份：公开设置弹窗要给"没选分类"的本子列出全部可选项，
 * 而 /api/public/facets 只返回**已经有本子**的分类（计数为 0 的不返回）。
 * 两份枚举要一起改；分类只在写入时校验，读侧没有推导逻辑，所以不同步也只是选项少一个。
 */
import type { BookCategory } from '@/types'

export const BOOK_CATEGORIES: { key: BookCategory; label: string; hint: string }[] = [
  { key: 'basic', label: '基础词汇', hint: '入门、高频词、字母与发音' },
  { key: 'theme', label: '主题词汇', hint: '按场景或话题归类（饮食、出行…）' },
  { key: 'grammar', label: '语法', hint: '格助词、时态、句式等语法点' },
  { key: 'spoken', label: '口语会话', hint: '日常对话、寒暄、惯用语' },
  { key: 'reading', label: '阅读文学', hint: '书面语、文学作品里的词' },
  { key: 'exam', label: '考试备考', hint: '真题词表、分级词汇' },
  { key: 'other', label: '其他', hint: '不好归类就放这' },
]

export const categoryLabel = (key: BookCategory | '' | null | undefined): string =>
  BOOK_CATEGORIES.find((c) => c.key === key)?.label ?? ''
