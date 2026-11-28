/** 广播增强接口。request() 自带 /api 前缀，这里只写 /radio/... */
import { request } from './client'

export interface RadioStationDto {
  id: number
  key: string
  name: string
  mn: string
  stream: string
  backupStream: string
  region: string
  lang: string
  genre: string
}

export interface RadioFavorite {
  key: string
  group: string
  order: number
  createdAt: string
}

export interface RadioHistoryItem {
  key: string
  seconds: number
  lastAt: string
}

export interface RadioSettings {
  bufferSeconds: number
  quality: 'auto' | 'high' | 'standard' | 'low'
  normalize: boolean
  eq: string
  trafficLimitMb: number
  /** JSON 字符串：{key, hour, minute, days, volume} */
  alarm: string
}

export interface RadioState {
  loggedIn: boolean
  customs: RadioStationDto[]
  favorites: RadioFavorite[]
  history: RadioHistoryItem[]
  settings: RadioSettings
}

export const RADIO_SETTINGS_DEFAULT: RadioSettings = {
  bufferSeconds: 6,
  quality: 'auto',
  normalize: false,
  eq: 'flat',
  trafficLimitMb: 0,
  alarm: '',
}

export const radioState = () => request<RadioState>('/radio/state')
export const radioSettings = () => request<{ settings: RadioSettings }>('/radio/settings')
export const saveRadioSettings = (settings: Partial<RadioSettings>) =>
  request<{ settings: RadioSettings }>('/radio/settings', { method: 'PATCH', body: JSON.stringify(settings) })

export const addRadioStation = (station: {
  name: string
  mn?: string
  stream: string
  backupStream?: string
  region?: string
  lang?: string
  genre?: string
}) => request<{ station: RadioStationDto }>('/radio/station', { method: 'POST', body: JSON.stringify(station) })

export const updateRadioStation = (id: number, station: Partial<RadioStationDto>) =>
  request<{ station: RadioStationDto }>(`/radio/station/${id}`, { method: 'PATCH', body: JSON.stringify(station) })

export const deleteRadioStation = (id: number) => request<void>(`/radio/station/${id}`, { method: 'DELETE' })

export const favoriteRadio = (stationKey: string, group: string, order = 0) =>
  request<{ favorite: boolean }>('/radio/favorite', {
    method: 'POST',
    body: JSON.stringify({ stationKey, group, order }),
  })

export const unfavoriteRadio = (stationKey: string) =>
  request<{ favorite: boolean }>('/radio/unfavorite', { method: 'POST', body: JSON.stringify({ stationKey }) })

export const reorderRadioFavorites = (items: { key: string; group: string }[]) =>
  request<{ ok: boolean }>('/radio/favorite/order', { method: 'POST', body: JSON.stringify({ items }) })

export const reportRadioHistory = (stationKey: string, seconds: number) =>
  request<{ ok: boolean }>('/radio/history', {
    method: 'POST',
    body: JSON.stringify({ stationKey, seconds, lastAt: new Date().toISOString() }),
  })

export const clearRadioHistory = () => request<void>('/radio/history', { method: 'DELETE' })
