/**
 * 笔记附件的前端小工具（P4.20）。
 *
 * 为什么用 blob URL 而不是 `<img src="/api/notebook-assets/1">`：
 *   附件接口要鉴权（Authorization 头），`<img>` / `<audio>` 发不了头，
 *   把 token 拼进 URL 又会进浏览器历史和服务端日志。
 *   所以统一 fetch 成 Blob，再 `URL.createObjectURL` 给标签用，并按 id 缓存
 *   —— 换页、重渲染都不会重复下载。
 */
import { fetchAssetBlob, fetchPublicAssetBlob } from '@/api/notebooks'

const cache = new Map<string, string>()
const pending = new Map<string, Promise<string>>()

function keyOf(id: number, code?: string, token?: string) {
  return `${code ?? 'own'}:${token ? 'u' : '-'}:${id}`
}

/**
 * 取附件的可显示 URL（失败返回 ''，界面显示占位）。
 * code  = 公开分享页的分享码（不带就是走登录鉴权）
 * token = 加密本的解锁令牌（加密本连图片/录音都要过这关）
 */
export async function assetUrl(id: number, code?: string, token?: string): Promise<string> {
  const key = keyOf(id, code, token)
  const hit = cache.get(key)
  if (hit) return hit
  const waiting = pending.get(key)
  if (waiting) return waiting
  const task = (code ? fetchPublicAssetBlob(id, code, token) : fetchAssetBlob(id, token))
    .then((blob) => {
      const url = URL.createObjectURL(blob)
      cache.set(key, url)
      return url
    })
    .catch(() => '')
    .finally(() => pending.delete(key))
  pending.set(key, task)
  return task
}

/** 整本删掉 / 离开分享页时释放，避免内存里堆一堆 blob */
export function releaseAssets(code?: string) {
  const prefix = `${code ?? 'own'}:`
  for (const [key, url] of cache) {
    if (!key.startsWith(prefix)) continue
    URL.revokeObjectURL(url)
    cache.delete(key)
  }
}

/** Blob → data URL（录音上传用） */
export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
    reader.readAsDataURL(blob)
  })
}

/**
 * 图片压缩：长边压到 1600px、JPEG 0.85。
 * 后端图片上限 4MB，手机直出的照片动辄 5–8MB；不压的话用户只会看到"太大"。
 * PNG 带透明通道的图保持 PNG（压成 JPEG 会出黑底）。
 */
export async function fileToImageDataUrl(file: File, maxSide = 1600): Promise<{ dataUrl: string; width: number; height: number }> {
  const raw = await blobToDataUrl(file)
  if (!/^image\/(png|jpe?g|webp|gif)$/i.test(file.type) || file.size < 400 * 1024) {
    const size = await imageSize(raw)
    return { dataUrl: raw, width: size.width, height: size.height }
  }
  const img = await loadImage(raw)
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height))
  const w = Math.max(1, Math.round(img.width * scale))
  const h = Math.max(1, Math.round(img.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return { dataUrl: raw, width: img.width, height: img.height }
  ctx.drawImage(img, 0, 0, w, h)
  const keepPng = file.type === 'image/png' || file.type === 'image/gif'
  const dataUrl = keepPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.85)
  return { dataUrl, width: w, height: h }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('这张图片打不开'))
    img.src = src
  })
}

async function imageSize(dataUrl: string): Promise<{ width: number; height: number }> {
  try {
    const img = await loadImage(dataUrl)
    return { width: img.naturalWidth, height: img.naturalHeight }
  } catch {
    return { width: 0, height: 0 }
  }
}
