/**
 * 课程内容派生索引（P3 检索）。
 *
 * 为什么要有这张表：课程内容是整份 JSON（册 → 单元 → 课 → 词表），
 * SQL 里没法按词查。要做"在哪一课讲过 ᠮᠣᠩᠭᠣᠯ" 就得把 JSON 摊平成行。
 *
 * 两条必须守住的规矩：
 *   1. 只索引**线上那一版**（published_payload），草稿不进去 ——
 *      否则检索能搜到还没过审、甚至已经被作者撤回的内容。
 *   2. 索引是纯派生数据，任何时候都可以整册删掉重建；
 *      写它失败不该影响发布本身，所以调用方都 swallow 掉异常（只打日志）。
 */
import { db } from '../db.mjs'
import { parseCourse } from './coursePayload.mjs'

const MAX_WORD_ROWS = 20000

/** 整册重建索引。传 payload（对象或 JSON 串）或 null（= 清空） */
export function reindexCourse(bookId, payload) {
  const book = typeof payload === 'string' ? parseCourse(payload) : payload
  db.prepare('DELETE FROM course_index WHERE book_id = ?').run(bookId)
  if (!book) return 0

  const ins = db.prepare(
    'INSERT INTO course_index (book_id, unit_title, lesson_id, lesson_title, word, meaning) VALUES (?, ?, ?, ?, ?, ?)'
  )
  let n = 0
  for (const u of book.units ?? []) {
    for (const l of u.lessons ?? []) {
      for (const w of l.words ?? []) {
        const text = (w.text ?? '').trim()
        if (!text) continue
        if (n >= MAX_WORD_ROWS) return n
        ins.run(bookId, u.title ?? '', l.id ?? '', l.title ?? '', text, (w.meaning ?? '').trim())
        n += 1
      }
    }
  }
  return n
}

export function clearCourseIndex(bookId) {
  db.prepare('DELETE FROM course_index WHERE book_id = ?').run(bookId)
}
