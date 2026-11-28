/**
 * 静态托管：把 `frontend/dist`（vite build 的产物）和 API 一起发出去。
 *
 * 目的：服务器上只需要**一个进程** —— `node src/server.mjs` 就同时提供
 *   · /api/**      接口
 *   · 其它路径      打包好的前端（SPA，未命中的路径回退到 index.html）
 * 不用再额外跑 nginx 或 vite preview。
 *
 * 目录可用环境变量 DIST_DIR 覆盖（默认 ../../frontend/dist）。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url)) // backend/src
export const DIST_DIR = process.env.DIST_DIR
  ? resolve(process.env.DIST_DIR)
  : resolve(HERE, '../../frontend/dist')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.webm': 'video/webm',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
}

/** 还没编译时给一句人话提示，别让部署的人对着 404 发呆 */
const NOT_BUILT_HTML = `<!doctype html><meta charset="utf-8">
<title>前端还没编译</title>
<body style="font:16px/1.7 system-ui;padding:8vh 10vw;color:#2b3a4a">
<h2>前端还没编译</h2>
<p>在项目里执行：</p>
<pre style="background:#f2f6fa;padding:1rem;border-radius:10px">cd frontend &amp;&amp; pnpm install &amp;&amp; pnpm build</pre>
<p>编译产物应出现在 <code>frontend/dist</code>，之后刷新本页即可。<br>
（也可以用 <code>DIST_DIR</code> 环境变量指向别处的 dist。）</p>
<p>接口本身是通的：<a href="/api/health">/api/health</a></p>
</body>`

const RESERVED = '^/api/' // 这些路径交给路由表，静态托管不碰

/**
 * 尝试按静态文件返回。
 * @returns {{status:number, raw:Buffer, contentType:string, headers:Record<string,string>}|null}
 */
export function serveStatic(pathname) {
  if (RESERVED && new RegExp(RESERVED).test(pathname)) return null

  if (!existsSync(DIST_DIR)) {
    if (pathname === '/' || pathname === '/index.html') {
      return {
        status: 200,
        raw: Buffer.from(NOT_BUILT_HTML, 'utf8'),
        contentType: MIME['.html'],
        headers: { 'Cache-Control': 'no-cache' },
      }
    }
    return null
  }

  // 路径穿越防护：解码 + 归一化后拼出来必须仍在 dist 里面
  let rel
  try {
    rel = normalize(decodeURIComponent(pathname)).replace(/^[/\\]+/, '')
  } catch {
    return null
  }
  const root = resolve(DIST_DIR)
  let full = resolve(DIST_DIR, rel)
  if (!(full === root || full.startsWith(`${root}/`) || full.startsWith(`${root}\\`))) {
    return null
  }

  if (!existsSync(full) || statSync(full).isDirectory()) {
    // SPA 回退：不带扩展名的路径都交给 index.html（前端路由自己处理）
    if (extname(pathname)) return null
    full = join(DIST_DIR, 'index.html')
    if (!existsSync(full)) return null
  }

  const ext = extname(full).toLowerCase()
  let raw
  try {
    raw = readFileSync(full)
  } catch {
    return null
  }

  // 带内容哈希的资源可以长缓存；index.html 必须不缓存，否则发新版发不出去
  const isHashedAsset = /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i.test(full)
  const isIndex = /index\.html$/i.test(full)

  return {
    status: 200,
    raw,
    contentType: MIME[ext] ?? 'application/octet-stream',
    headers: {
      'Cache-Control': isIndex || !isHashedAsset ? 'no-cache' : 'public, max-age=31536000, immutable',
    },
  }
}
