/**
 * 课内视频外链的白名单（前端镜像，规则与 backend/src/lib/embed.mjs 一致）。
 *
 * 为什么前端也要有一套：后端负责"入库前必须过"，前端负责"粘贴时就告诉你能不能放"。
 * 两个地方都做，是因为这两件事都必须在**同一处**发生：
 *   · 只在后端校验 → 作者贴完 iframe 一保存，那条视频被静默丢掉，他不知道为什么；
 *   · 只在前端校验 → 别的客户端、导入的课程包、改过的 JSON 都能绕过。
 *
 * 渲染时还会再走一次 `safeEmbedUrl`：库里那条记录可能来自别人的课程
 * （收藏来的、导入的），不能假设它一定是干净的。
 */

const MAX_URL = 600

interface Player {
  host: string
  path: string
  label: string
  needQuery?: boolean
}

const PLAYERS: Player[] = [
  { host: 'player.bilibili.com', path: '/player.html', label: 'B 站', needQuery: true },
  { host: 'www.youtube.com', path: '/embed/', label: 'YouTube' },
  { host: 'youtube.com', path: '/embed/', label: 'YouTube' },
  { host: 'www.youtube-nocookie.com', path: '/embed/', label: 'YouTube' },
  { host: 'player.vimeo.com', path: '/video/', label: 'Vimeo' },
  { host: 'v.qq.com', path: '/txp/iframe/player.html', label: '腾讯视频', needQuery: true },
  { host: 'player.youku.com', path: '/embed/', label: '优酷' },
]

/** 给输入框用的提示 */
export const VIDEO_HINT =
  '支持 B 站 / YouTube / Vimeo / 腾讯视频 / 优酷。可以直接粘视频页链接（如 bilibili.com/video/BV…），也可以整段粘 iframe 代码 —— 只会取里面的视频地址。'

export const VIDEO_ERROR = '这个地址不能内嵌：只支持 B 站 / YouTube / Vimeo / 腾讯视频 / 优酷的播放器地址。'

export type VideoResult = { ok: true; url: string; platform: string } | { ok: false; error: string }

/** 整段 iframe → 只取 src；顺手剥掉粘贴时常见的引号与尖括号 */
export function extractSrc(raw: string): string {
  let s = String(raw ?? '').trim()
  if (!s) return ''
  const m = /<iframe\b[^>]*\bsrc\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(s)
  if (m) s = (m[2] ?? m[3] ?? m[4] ?? '').trim()
  return s.replace(/^[<"'\s]+|[>"'\s]+$/g, '').slice(0, MAX_URL)
}

const withScheme = (s: string) =>
  s.startsWith('//') ? `https:${s}` : s.replace(/^http:\/\//i, 'https://')

/** 视频页地址 → 播放器地址（认不出来就交给白名单判定） */
function toPlayerUrl(url: URL): string | null {
  const host = url.hostname.replace(/^m\./, 'www.')

  if (host === 'www.bilibili.com' || host === 'bilibili.com') {
    const m = /^\/video\/(BV[0-9A-Za-z]+)/.exec(url.pathname)
    if (!m) return null
    const page = Number(url.searchParams.get('p')) || 1
    return `https://player.bilibili.com/player.html?bvid=${m[1]}&page=${page}&high_quality=1&danmaku=0`
  }
  if (host === 'youtu.be') {
    const id = url.pathname.replace(/^\//, '').split('/')[0] ?? ''
    return id ? `https://www.youtube.com/embed/${id}` : null
  }
  if (host === 'www.youtube.com' || host === 'youtube.com') {
    if (url.pathname === '/watch') {
      const id = url.searchParams.get('v')
      return id ? `https://www.youtube.com/embed/${id}` : null
    }
    const m = /^\/(?:shorts|live)\/([\w-]+)/.exec(url.pathname)
    return m ? `https://www.youtube.com/embed/${m[1]}` : null
  }
  if (host === 'vimeo.com' || host === 'www.vimeo.com') {
    const id = url.pathname.replace(/^\//, '').split('/')[0] ?? ''
    return /^\d+$/.test(id) ? `https://player.vimeo.com/video/${id}` : null
  }
  if (host === 'v.qq.com') {
    const m = /^\/x\/(?:page|cover)\/(\w+)\.html/.exec(url.pathname)
    return m ? `https://v.qq.com/txp/iframe/player.html?vid=${m[1]}` : null
  }
  if (host === 'v.youku.com') {
    const m = /^\/v_show\/id_(\w+)\.html/.exec(url.pathname)
    return m ? `https://player.youku.com/embed/${m[1]}` : null
  }
  return null
}

function normalize(raw: string): { url: string; platform: string } | null {
  const src = extractSrc(raw)
  if (!src) return null
  let url: URL
  try {
    url = new URL(withScheme(src))
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  if (url.username || url.password) return null

  const converted = toPlayerUrl(url)
  if (converted) return normalize(converted)

  const hit = PLAYERS.find((p) => p.host === url.hostname.toLowerCase() && url.pathname.startsWith(p.path))
  if (!hit) return null
  if (hit.needQuery && !url.search) return null
  return { url: `https://${hit.host}${url.pathname}${url.search}`, platform: hit.label }
}

/** 给编辑器用：成功就返回归一化后的播放器地址，失败给人话 */
export function parseVideo(raw: string): VideoResult {
  const hit = normalize(raw)
  return hit ? { ok: true, ...hit } : { ok: false, error: VIDEO_ERROR }
}

/** 给渲染用：不在白名单里就返回空串（宁可不显示，也不 iframe 一个陌生站） */
export function safeEmbedUrl(raw: string | undefined): string {
  if (!raw) return ''
  return normalize(raw)?.url ?? ''
}

export function platformOf(raw: string | undefined): string {
  if (!raw) return ''
  return normalize(raw)?.platform ?? ''
}

/** 外链跳转（"在新窗口打开"）：只放 http(s)，挡掉 javascript: 之类 */
export function safeLink(raw: string | undefined): string {
  const s = extractSrc(raw ?? '')
  if (!s) return ''
  try {
    const url = new URL(withScheme(s))
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : ''
  } catch {
    return ''
  }
}
