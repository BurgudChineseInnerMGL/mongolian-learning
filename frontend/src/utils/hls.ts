/**
 * 直播流播放的公共接线：一个 `<video>` / `<audio>` + 一个地址 → 能响。
 *
 * 两种流都要接：
 *   · `.m3u8`（HLS）—— 只有 Safari 原生支持，Chrome/Edge 得靠 hls.js；
 *   · `.mp3` —— 直接塞 src 就行。
 *
 * 为什么**懒加载** hls.js：它压缩后还有 ~200KB，而娱乐面板是"想听才点"的地方，
 * 不该算进首屏。`await import()` 之后 Vite 会把它拆成独立 chunk，
 * 第一次点某个台时才去取（之后浏览器缓存）。
 *
 * 错误处理只做一件事：把"播不了"变成一个**人话**，交给界面显示。
 * 直播流出错的花样太多（连不上 / 403 / 跨域 / 流断了），用户看 code 没用，
 * 界面需要的是"现在播不了，去官网看看"。
 */
import { isHlsUrl } from './entertainment'

export interface QualityLevel {
  /** hls.js 的 level 序号；-1 = 自动 */
  id: number
  /** 给用户看的档位名：1080p / 720p … */
  name: string
}

export interface StreamHandle {
  /** 拆掉监听、销毁 hls 实例（切台/关面板必调，否则会叠着拉流） */
  destroy: () => void
  /** 源站提供的画质档位；单码率流返回空数组（此时选择器必须如实说"只有一档"） */
  levels: () => QualityLevel[]
  /** 切档；-1 = 交回 hls.js 的 ABR 自动选档 */
  setLevel: (id: number) => void
  /** 当前档位（-1 = 自动） */
  currentLevel: () => number
}

export interface StreamOptions {
  /** 播不了/断流时的提示（已经转成人话） */
  onError?: (message: string) => void
  /** 首次拿到可播数据 */
  onReady?: () => void
  /** 清单解析后拿到画质档位（单码率时是空数组） */
  onLevels?: (levels: QualityLevel[]) => void
  /** hls.js 切档时回调 */
  onLevelChange?: (id: number) => void
  /** 正在自动重连（让用户知道不是卡死） */
  onReconnect?: (message: string) => void
  /** 缓冲时长（秒）：网络不稳时调大更顺，但切台等待更久 */
  bufferSeconds?: number
  /** 主流彻底失败后自动切过去的一次性备用流 */
  backupStream?: string
}

/** 拉流超时：直播流常见"连上了但不给数据"，不设时限会一直转圈 */
const MANIFEST_TIMEOUT = 12_000

type HlsCtor = typeof import('hls.js/light').default

let hlsLoader: Promise<HlsCtor | null> | null = null
function loadHls(): Promise<HlsCtor | null> {
  if (!hlsLoader) {
    hlsLoader = import('hls.js/light')
      .then((m) => m.default)
      .catch(() => null)
  }
  return hlsLoader
}

/** hls.js 的 errorType → 一句人话 */
function humanize(data: { type?: string; details?: string }): string {
  const details = String(data.details ?? '')
  if (details.includes('manifestLoadError') || details.includes('manifestParsingError'))
    return '连不上这个台（直播地址可能换了或临时关了）。'
  if (details.includes('levelLoadError') || details.includes('fragLoadError'))
    return '流断了，稍等一下再点一次。'
  if (details.includes('bufferStalledError')) return '缓冲卡住了，稍等一下再点一次。'
  if (data.type === 'networkError') return '网络断了，检查一下网络再点。'
  return '这个台现在播不了。'
}

/**
 * 把 url 接到 el 上并开始播。
 * 返回的 handle 一定要在切台 / 卸载时调 `destroy()`。
 */
export async function attachStream(
  el: HTMLMediaElement,
  url: string,
  opts: StreamOptions = {}
): Promise<StreamHandle> {
  let destroyed = false

  const fail = (msg: string) => {
    if (!destroyed) opts.onError?.(msg)
  }

  /* 非 HLS（mp3 这类）：直接给 src。media 元素不需要 CORS，跨域也能放。 */
  if (!isHlsUrl(url)) {
    el.src = url
    el.load()
    let usedBackup = false
    const onErr = () => {
      if (!usedBackup && opts.backupStream) {
        usedBackup = true
        opts.onReconnect?.('主流断了，正在切备用流…')
        el.src = opts.backupStream
        el.load()
        void el.play().catch(() => {})
        return
      }
      fail('这个台现在播不了，稍后再试。')
    }
    el.addEventListener('error', onErr)
    el.addEventListener('playing', () => opts.onReady?.(), { once: true })
    return {
      levels: () => [],
      setLevel: () => {},
      currentLevel: () => -1,
      destroy: () => {
        destroyed = true
        el.removeEventListener('error', onErr)
        el.pause()
        el.removeAttribute('src')
        el.load()
      },
    }
  }

  /* Safari / iOS 原生支持 HLS，不必上 hls.js */
  if (el.canPlayType('application/vnd.apple.mpegurl')) {
    el.src = url
    el.load()
    let usedBackup = false
    const onErr = () => {
      if (!usedBackup && opts.backupStream) {
        usedBackup = true
        opts.onReconnect?.('主流断了，正在切备用流…')
        el.src = opts.backupStream
        el.load()
        void el.play().catch(() => {})
        return
      }
      fail('这个台现在播不了，稍后再试。')
    }
    el.addEventListener('error', onErr)
    el.addEventListener('playing', () => opts.onReady?.(), { once: true })
    return {
      levels: () => [],
      setLevel: () => {},
      currentLevel: () => -1,
      destroy: () => {
        destroyed = true
        el.removeEventListener('error', onErr)
        el.pause()
        el.removeAttribute('src')
        el.load()
      },
    }
  }

  const Hls = await loadHls()
  if (destroyed) return { levels: () => [], setLevel: () => {}, currentLevel: () => -1, destroy: () => {} }
  if (!Hls || !Hls.isSupported()) {
    fail('这个浏览器放不了直播流，换 Chrome / Edge / Safari 试试。')
    return { levels: () => [], setLevel: () => {}, currentLevel: () => -1, destroy: () => {} }
  }

  const instance = new Hls({
    /* 直播：不要低延迟那套（容易抖），缓冲留短一点——切台时等不了太久 */
    lowLatencyMode: false,
    maxBufferLength: opts.bufferSeconds && opts.bufferSeconds >= 2 ? opts.bufferSeconds : 12,
    manifestLoadingTimeOut: MANIFEST_TIMEOUT,
    manifestLoadingMaxRetry: 2,
    fragLoadingMaxRetry: 2,
  })

  /* 网络抖动：hls.js 内置重试用完才会报 fatal。这里再接一层退避重连，
     连续三次拉不起来才把错误交给人看——车机/弱网下"自动恢复"比弹窗有用。 */
  let reconnects = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let usedBackup = false
  const reconnect = (message: string) => {
    if (destroyed) return
    if (reconnects >= 3) {
      if (!usedBackup && opts.backupStream) {
        usedBackup = true
        opts.onReconnect?.('主流连不上，正在切备用流…')
        reconnects = 0
        instance.loadSource(opts.backupStream)
        return
      }
      fail(message)
      return
    }
    reconnects += 1
    opts.onReconnect?.(`${message}（重连 ${reconnects}/3）`)
    clearTimeout(retryTimer)
    retryTimer = setTimeout(() => {
      if (!destroyed) instance.startLoad()
    }, reconnects * 1200)
  }

  instance.on(Hls.Events.ERROR, (_evt, data) => {
    if (!data.fatal) return
    const message = humanize(data as { type?: string; details?: string })
    const recoverable =
      data.type === 'networkError' ||
      String(data.details ?? '').includes('fragLoadError') ||
      String(data.details ?? '').includes('levelLoadError')
    if (recoverable) {
      reconnect(message)
      return
    }
    fail(message)
  })
  instance.on(Hls.Events.FRAG_LOADED, () => {
    if (reconnects) {
      reconnects = 0
      opts.onReconnect?.('')
    }
  })
  instance.on(Hls.Events.MANIFEST_PARSED, () => {
    const levels: QualityLevel[] = instance.levels.map((level, id) => ({
      id,
      name: level.height ? `${level.height}p` : level.name || `${Math.round(Number(level.bitrate || 0) / 1000)}kbps`,
    }))
    opts.onLevels?.(levels)
    opts.onReady?.()
  })
  instance.on(Hls.Events.LEVEL_SWITCHED, (_evt, data) => opts.onLevelChange?.(Number(data.level)))

  instance.loadSource(url)
  instance.attachMedia(el)

  return {
    levels: () =>
      instance.levels.map((level, id) => ({
        id,
        name: level.height ? `${level.height}p` : level.name || `${Math.round(Number(level.bitrate || 0) / 1000)}kbps`,
      })),
    setLevel: (id: number) => {
      instance.currentLevel = id
    },
    currentLevel: () => Number(instance.currentLevel),
    destroy: () => {
      destroyed = true
      clearTimeout(retryTimer)
      try {
        instance.destroy()
      } catch {
        /* 已经销毁过 */
      }
      el.pause()
      el.removeAttribute('src')
      el.load()
    },
  }
}
