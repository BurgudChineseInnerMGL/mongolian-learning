/**
 * 课程（P4.31）—— 对应 backend/src/routes/courses.mjs，见 课程公开设计.md。
 *
 * 三条约定：
 *   · 内容永远整份收发（payload），没有"改一课"这种接口；
 *   · 写操作带 baseRevision，服务端不符就 409，前端弹"用哪一边"；
 *   · 发布只是生成对外快照，撤回/改草稿都不影响已经上线的那一版。
 */
import { request } from './client'
import type { BookVisibility, CourseBook, CoursePayload } from '@/types'

/** 上云新建：整册 payload（缺 id 后端会补，已有 id 一律保留） */
export function createCourse(payload: CoursePayload) {
  return request<{ book: CourseBook; payload: CoursePayload }>('/courses', {
    method: 'POST',
    body: JSON.stringify({ title: payload.title, payload }),
  })
}

/** 我的 + 官方课程（册级元数据，不含 payload） */
export function listCourses() {
  return request<{ items: CourseBook[]; quota: { max: number; used: number } }>('/courses')
}

/** 拉取整份（同步时用） */
export function getCourse(id: number) {
  return request<{ book: CourseBook; payload: CoursePayload }>(`/courses/${id}`)
}

export interface UpdateCourseInput {
  /** 上次同步时对齐的 revision；不符 → 409 REVISION_CONFLICT */
  baseRevision?: number
  payload?: CoursePayload
  title?: string
  description?: string
}

export function updateCourse(id: number, input: UpdateCourseInput) {
  return request<{ book: CourseBook; payload: CoursePayload }>(`/courses/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}

export function deleteCourse(id: number) {
  return request<{ ok: true }>(`/courses/${id}`, { method: 'DELETE' })
}

/** private 撤回 / unlisted 立即快照 / public 送审 */
export function publishCourse(id: number, visibility: BookVisibility) {
  return request<{ book: CourseBook }>(`/courses/${id}/publish`, {
    method: 'POST',
    body: JSON.stringify({ visibility }),
  })
}

export function ensureCourseShareCode(id: number) {
  return request<{ shareCode: string }>(`/courses/${id}/share`, { method: 'POST' })
}

export function resetCourseShareCode(id: number) {
  return request<{ shareCode: string }>(`/courses/${id}/share/reset`, { method: 'POST' })
}

export interface CourseProgress {
  bookId: number
  done: string[]
  updatedAt: string
}

/** 我的学习进度（跨设备续学，P3） */
export function getCourseProgress(id: number) {
  return request<CourseProgress>(`/courses/${id}/progress`)
}

/** 整份覆盖进度（本机为准） */
export function saveCourseProgress(id: number, done: string[]) {
  return request<CourseProgress>(`/courses/${id}/progress`, {
    method: 'PUT',
    body: JSON.stringify({ done }),
  })
}
