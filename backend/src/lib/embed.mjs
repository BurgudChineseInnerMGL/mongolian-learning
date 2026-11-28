/**
 * 课内视频外链的白名单（后端唯一出处）。
 *
 * 为什么要白名单，而不是"用户贴什么就 iframe 什么"：
 *   iframe 是把**别人的页面**装进我们自己的文档里。允许任意地址 = 允许任意第三方
 *   在我们的页面上放弹窗、诱导下载、钓鱼表单，甚至（在没设 CSP 的站点上）
 *   借 top 导航把用户带走。所以规则反过来写：先认域、再认路径，
 *   两边都对上才落库；其余的一律丢掉（不是存着等前端过滤）。
 *
 * 只认 https：http 播放器在内嵌时会被浏览器按混合内容拦掉，等于白存一条。
 * 协议相对的 `//player.bilibili.com/...` 一律补成 https。
 *
 * 常见的"页地址"在这里顺手换成播放器地址（B 站视频页、YouTube watch、vimeo 页），
 * 这样从别处导入的课程包、或者直接粘视频页链接也能用。
 *
 * ⚠️ 前端 `front/index/src/utils/embed.ts` 是同一套规则的镜像：
 *    前端负责"粘贴时就给提示"，后端负责"入库前必须过"。
 */
import { normalizeMnSpaces } from './mnText.mjs'

const MAX_URL = 600

/** 允许内嵌的播放器：域 → 路径前缀 + 展示名 */
const PLAYERS = [
  /* B 站与腾讯的播放器把视频 id 放在查询串里，没有查询串就是空播放器，直接拒 */
  { host: 'player.bilibili.com', path: '/player.html', label: 'B 站', needQuery: true },
  { host: 'www.youtube.com', path: '/embed/', label: 'YouTube' },
  { host: 'youtube.com', path: '/embed/', label: 'YouTube' },
  { host: 'www.youtube-nocookie.com', path: '/embed/', label: 'YouTube' },
  { host: 'player.vimeo.com', path: '/video/', label: 'Vimeo' },
  { host: 'v.qq.com', path: '/txp/iframe/player.html', label: '腾讯视频', needQuery: true },
  { host: 'player.youku.com', path: '/embed/', label: '优酷' },
]

export const EMBED_PLATFORMS = PLAYERS.map((p) => p.label)

/** 用户可能整段粘 iframe：只取 src，其余标记一概不看（也就不可能带 onload 之类的东西） */
export function extractSrc(raw) {
  if (raw === null || raw === undefined) return ''
  let s = String(raw).trim()
  if (!s) return ''
  const m = /<iframe\b[^>]*\bsrc\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(s)
  if (m) s = (m[2] ?? m[3] ?? m[4] ?? '').trim()
  /* 粘贴时常见的包裹：引号、尖括号、markdown 链接语法 */
  s = s.replace(/^[<"'\s]+|[>"'\s]+$/g, '')
  return s.slice(0, MAX_URL)
}

/** `//host/x`、`http://host/x` → `https://host/x` */
function withScheme(s) {
  if (s.startsWith('//')) return `https:${s}`
  if (/^http:\/\//i.test(s)) return s.replace(/^http:/i, 'https:')
  return s
}

/**
 * 把"视频页地址"换成"播放器地址"。
 * 认不出来就返回 null —— 交给白名单判定，而不是在这里猜。
 */
function toPlayerUrl(url) {
  const host = url.hostname.replace(/^m\./, 'www.')

  /* B 站：www.bilibili.com/video/BV1xxxxxxxxx?p=2 */
  if (host === 'www.bilibili.com' || host === 'bilibili.com') {
    const m = /^\/video\/(BV[0-9A-Za-z]+)/.exec(url.pathname)
    if (m) {
      const page = Number(url.searchParams.get('p')) || 1
      return `https://player.bilibili.com/player.html?bvid=${m[1]}&page=${page}&high_quality=1&danmaku=0`
    }
    return null
  }

  /* YouTube：youtu.be/ID 或 /watch?v=ID 或 /shorts/ID */
  if (host === 'youtu.be') {
    const id = url.pathname.replace(/^\//, '').split('/')[0]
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

  /* Vimeo：vimeo.com/123456789 */
  if (host === 'vimeo.com' || host === 'www.vimeo.com') {
    const id = url.pathname.replace(/^\//, '').split('/')[0]
    return /^\d+$/.test(id) ? `https://player.vimeo.com/video/${id}` : null
  }

  /* 腾讯视频：v.qq.com/x/page/<vid>.html */
  if (host === 'v.qq.com') {
    const m = /^\/x\/(?:page|cover)\/(\w+)\.html/.exec(url.pathname)
    return m ? `https://v.qq.com/txp/iframe/player.html?vid=${m[1]}` : null
  }

  /* 优酷：v.youku.com/v_show/id_<id>.html */
  if (host === 'v.youku.com') {
    const m = /^\/v_show\/id_(\w+)\.html/.exec(url.pathname)
    return m ? `https://player.youku.com/embed/${m[1]}` : null
  }

  return null
}

/** 这条地址能不能内嵌？能就回 `{ url, platform }`，否则 null */
export function normalizeEmbedUrl(raw) {
  const src = extractSrc(raw)
  if (!src) return null
  let url
  try {
    url = new URL(withScheme(src))
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  if (url.username || url.password) return null

  /* 先试"视频页 → 播放器"的换算，换算不成就按白名单原样认 */
  const converted = toPlayerUrl(url)
  if (converted) return normalizeEmbedUrl(converted)

  const hit = PLAYERS.find((p) => p.host === url.hostname.toLowerCase() && url.pathname.startsWith(p.path))
  if (!hit) return null
  if (hit.needQuery && !url.search) return null

  /* 只留 search：hash 与路径里多余的东西没有意义，反而可能被播放器当成指令 */
  return { url: `https://${hit.host}${url.pathname}${url.search}`, platform: hit.label }
}

/** 给前端用的提示语（接口错误里也带一句，省得两边各写一套） */
export const EMBED_HINT =
  '只支持 B 站 / YouTube / Vimeo / 腾讯视频 / 优酷的播放器地址；' +
  '可以直接粘视频页链接或整段 iframe 代码，别的站点不能内嵌。'

/** 视频条目归一化：地址过白名单，标题按蒙文规则归一 */
export function normalizeVideo(raw, { maxTitle = 120 } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const hit = normalizeEmbedUrl(raw.url ?? raw.src ?? '')
  if (!hit) return null
  const title = normalizeMnSpaces(String(raw.title ?? '')).trim().slice(0, maxTitle)
  return title ? { url: hit.url, platform: hit.platform, title } : { url: hit.url, platform: hit.platform }
}
