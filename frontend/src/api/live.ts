/**
 * 直播互动接口 + WebSocket 客户端。
 *
 * 数据源只有本站：弹幕/评论/在线人数/历史/时长全走 /api/live，
 * 不读电视台的统计（那玩意儿浏览器也拿不到）。
 *
 * WebSocket 不能带 Authorization 头，先用登录态换一张 60 秒一次性票据。
 * 断线后自动重连：重新取票 → 重连 → 补一次 state，在线人数自己会回来。
 */
import { getToken, request } from './client'

export interface LiveDanmaku {
  id: number
  body: string
  anonymous: boolean
  level: number
  name: string
  createdAt: string
}

export interface LiveComment {
  id: number
  body: string
  name: string
  createdAt: string
  mine: boolean
  reported: boolean
}

export interface LiveSettings {
  hideOnline: boolean
  hideLocation: boolean
  dmKeywords: string[]
  dmMinLevel: number
  dmHideAnonymous: boolean
  quality: 'auto' | 'low' | 'mid' | 'high'
}

export interface LiveMark {
  id: number
  label: string
  atSeconds: number
  createdAt: string
}

export interface LiveState {
  channel: string
  online: number
  likes: number
  liked: boolean
  favorite: boolean
  history: { seconds: number; visits: number; last_at: string | null }
  marks: LiveMark[]
  danmaku: LiveDanmaku[]
  comments: LiveComment[]
  settings: LiveSettings
  level: number
  loggedIn: boolean
}

export const LIVE_SETTINGS_DEFAULT: LiveSettings = {
  hideOnline: false,
  hideLocation: true,
  dmKeywords: [],
  dmMinLevel: 1,
  dmHideAnonymous: false,
  quality: 'auto',
}

export const liveState = (channel: string) =>
  request<LiveState>(`/live/state?channel=${encodeURIComponent(channel)}`)

export const liveSettings = () => request<{ settings: LiveSettings }>('/live/settings')
export const saveLiveSettings = (settings: Partial<LiveSettings>) =>
  request<{ settings: LiveSettings }>('/live/settings', { method: 'PATCH', body: JSON.stringify(settings) })

export const postDanmaku = (channel: string, body: string, anonymous: boolean) =>
  request<{ item: LiveDanmaku }>('/live/danmaku', {
    method: 'POST',
    body: JSON.stringify({ channel, body, anonymous }),
  })

export const postComment = (channel: string, body: string) =>
  request<{ comment: LiveComment }>('/live/comment', {
    method: 'POST',
    body: JSON.stringify({ channel, body }),
  })

export const deleteComment = (id: number) => request<void>(`/live/comment/${id}`, { method: 'DELETE' })
export const sendLike = (channel: string) =>
  request<{ likes: number; liked: boolean }>('/live/like', { method: 'POST', body: JSON.stringify({ channel }) })
export const sendUnlike = (channel: string) =>
  request<{ likes: number; liked: boolean }>('/live/unlike', { method: 'POST', body: JSON.stringify({ channel }) })
export const sendFavorite = (channel: string) =>
  request<{ favorite: boolean }>('/live/favorite', { method: 'POST', body: JSON.stringify({ channel }) })
export const sendUnfavorite = (channel: string) =>
  request<{ favorite: boolean }>('/live/unfavorite', { method: 'POST', body: JSON.stringify({ channel }) })

export const reportWatch = (channel: string, seconds: number, first: boolean) =>
  request<{ ok: boolean }>('/live/watch', {
    method: 'POST',
    body: JSON.stringify({ channel, seconds, first }),
  })

export const addMark = (channel: string, label: string, atSeconds: number) =>
  request<{ mark: LiveMark }>('/live/mark', {
    method: 'POST',
    body: JSON.stringify({ channel, label, atSeconds }),
  })

export const removeMark = (id: number) => request<void>(`/live/mark/${id}`, { method: 'DELETE' })

export const reportLive = (payload: {
  channel: string
  targetType: 'danmaku' | 'comment' | 'channel'
  targetId?: number | null
  reason: 'vulgar' | 'fraud' | 'flame'
  detail?: string
}) => request<{ id: number; duplicated: boolean }>('/live/report', { method: 'POST', body: JSON.stringify(payload) })

export interface LiveMine {
  history: { channel: string; seconds: number; visits: number; last_at: string }[]
  favorites: { channel: string; created_at: string }[]
  marks: { channel: string; label: string; at_seconds: number; created_at: string }[]
}
export const liveMine = () => request<LiveMine>('/live/mine')

export interface LiveReport {
  id: number
  channel: string
  target_type: 'danmaku' | 'comment' | 'channel'
  target_id: number | null
  reporter: string | null
  reason: 'vulgar' | 'fraud' | 'flame'
  detail: string | null
  status: 'open' | 'handled' | 'dismissed'
  created_at: string
  handler: string | null
  handled_at: string | null
}
export const adminLiveReports = (status = 'open') =>
  request<{ reports: LiveReport[] }>(`/admin/live/reports?status=${encodeURIComponent(status)}`)
export const decideLiveReport = (id: number, status: 'handled' | 'dismissed') =>
  request<{ ok: boolean }>(`/admin/live/reports/${id}`, { method: 'POST', body: JSON.stringify({ status }) })

type LiveHandlers = {
  onDanmaku?: (item: LiveDanmaku) => void
  onPresence?: (online: number) => void
  onStatus?: (text: string) => void
}

/** 直播弹幕连接：自动取票、自动重连、关掉时不再重连 */
export class LiveSocket {
  private ws: WebSocket | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopped = false
  private retries = 0
  private visible = true

  constructor(
    private channel: string,
    private handlers: LiveHandlers = {}
  ) {}

  async connect() {
    this.stopped = false
    if (!getToken()) {
      this.handlers.onStatus?.('登录后可以发弹幕、看本站在线人数')
      return
    }
    try {
      const { ticket } = await request<{ ticket: string }>('/live/ticket', { method: 'POST' })
      if (this.stopped) return
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
      const url = `${scheme}://${location.host}/api/live/ws?channel=${encodeURIComponent(this.channel)}&ticket=${encodeURIComponent(ticket)}`
      const ws = new WebSocket(url)
      this.ws = ws
      ws.onopen = () => {
        this.retries = 0
        this.handlers.onStatus?.('')
        ws.send(JSON.stringify({ type: 'presence', visible: this.visible }))
      }
      ws.onmessage = (event) => {
        let data
        try {
          data = JSON.parse(String(event.data))
        } catch {
          return
        }
        if (data?.type === 'danmaku' && data.item) this.handlers.onDanmaku?.(data.item as LiveDanmaku)
        if (data?.type === 'presence') this.handlers.onPresence?.(Number(data.online) || 0)
      }
      ws.onclose = () => {
        if (this.ws !== ws) return
        this.ws = null
        if (this.stopped) return
        this.retries += 1
        if (this.retries > 5) {
          this.handlers.onStatus?.('实时连接断了，刷新直播可以重连')
          return
        }
        this.timer = setTimeout(() => void this.connect(), Math.min(8000, 500 * 2 ** this.retries))
      }
      ws.onerror = () => ws.close()
    } catch (err) {
      if (this.stopped) return
      this.handlers.onStatus?.(err instanceof Error ? err.message : '实时连接失败')
    }
  }

  sendDanmaku(body: string, anonymous: boolean) {
    if (this.ws?.readyState === WebSocket.OPEN)
      this.ws.send(JSON.stringify({ type: 'danmaku', body, anonymous }))
    else void postDanmaku(this.channel, body, anonymous)
  }

  setVisible(visible: boolean) {
    this.visible = visible
    if (this.ws?.readyState === WebSocket.OPEN)
      this.ws.send(JSON.stringify({ type: 'presence', visible }))
  }

  close() {
    this.stopped = true
    clearTimeout(this.timer)
    this.ws?.close()
    this.ws = null
  }
}
