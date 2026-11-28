/**
 * 「娱乐」栏目里的**蒙语视听**清单（电视 + 广播）。
 *
 * 数据从哪来：参考 mangas.cn/tv 那份「蒙语电视 / 电台」导航，逐条核对过
 * —— 每个流地址都实测过 HTTP 200 + `Access-Control-Allow-Origin: *`
 * （没有 CORS 就播不了：hls.js 是用 XHR 拉播放列表的）。
 *
 * 为什么清单写死在前端、不建表：
 *   这些不是本站内容，是各广播电视台的公开直播入口（nmtv.cn、各盟市融媒体、
 *   云听/蜻蜓的转发流）。站主不需要增删改，改了还得跟着改播放器行为；
 *   真要换地址，改这个文件 + 重新构建就够，比多一张表、一个后台页划算。
 *
 * 三条硬规则：
 *   1. **只用 https**：本站是 https，http 的流会被浏览器按混合内容拦掉，
 *      连错误都拿不到（控制台之外没有任何提示）。所以 cnr 的 http 地址
 *      一律换成 https（同一路径，实测可用）。
 *   2. **只放能直接播的**：`stream` 一定要能在 `<video>/<audio>` 里放。
 *      需要第三方播放器（云听 `yunting:`、听FM `tingfm:`）的不放 ——
 *      放了就是个点了没反应的按钮，不如老实告诉用户"去那些 App 听"。
 *   3. **官方页另开窗口**：内蒙古台的两个频道是网页播放器（不是裸流），
 *      站内不 iframe 它（跨域 + 版权都不合适），点开去官网看。
 *
 * 版权：流与频道名的权利都属原广播电视台。这里只做"入口聚合"，
 * 不下载、不转码、不落盘；连不上就让用户去官网。
 */

export interface EntItem {
  id: string
  /** 蒙文名（竖排显示，一词一列） */
  mn: string
  /** 中文名：中文用户照着这个认台 */
  zh: string
  /** 分区：只用于界面筛选，不属于频道数据 */
  group?: string
  /** 广播发现用的元数据；内置台从下面的表补，自定义台来自账号 */
  region?: string
  lang?: string
  genre?: string
  /** 自定义台的备用流、来源标记 */
  backupStream?: string
  custom?: boolean
  /** 能站内直接播的流（.m3u8 / .mp3） */
  stream?: string
  /** 站内播不了时去原站（官网直播页） */
  href?: string
}

/** 电视的分区：按"台的性质"分，不按语言（全是蒙语） */
export const TV_GROUPS = ['全部', '卫视', '盟市'] as const
/** 广播的分区：中央/自治区、盟市、网络台 */
export const RADIO_GROUPS = ['全部', '区台', '盟市', '网络'] as const

/** 电视：两个走官网，两个能站内播（裸 m3u8） */
export const TV_CHANNELS: EntItem[] = [
  {
    id: 'tv-ordon',
    mn: 'ᠣᠳᠣᠨ ᠲᠧᠯᠸᠢᠰ',
    zh: '内蒙古蒙语卫视',
    href: 'https://www.nmtv.cn/liveDetail?id=2315#:~:text=Play%20Video',
  },
  {
    id: 'tv-soyol',
    mn: 'ᠰᠣᠶᠣᠯ ᠰᠢᠨᠵᠢᠯᠡᠭᠡ',
    zh: '内蒙古文化影视',
    href: 'https://www.nmtv.cn/liveDetail?id=2321#:~:text=Play%20Video',
  },
  {
    id: 'tv-bazhou',
    mn: 'ᠪᠠᠶᠠᠨᠭᠣᠣᠯ',
    zh: '巴州二套（蒙古语）',
    // 2026-11-18 实测 m3u8 + .ts 分片都 200 + CORS *。
    // 注意 auth_key 里的时间戳是 2026-04-20（早就过了），CDN 现在仍放流；
    // 哪天变 403 就是源站换了鉴权，换条新地址即可，别拿它当本站故障查。
    stream:
      'https://tvout.loulannews.com/bztv/2.m3u8?auth_key=1776679180-0-0-dd777b72a7ed5965e073fb59db4d40fb',
  },
  {
    id: 'tv-ordos',
    mn: 'ᠣᠷᠳᠣᠰ',
    zh: '鄂尔多斯蒙语电视',
    // 实测 200 + CORS *，可直接喂 hls.js
    stream: 'https://live.nxw.org.cn/lsdream/3lZr8dK/4096/live.m3u8',
  },
]

/**
 * 广播：全部能站内播。
 * 混着 mp3（蜻蜓/千听的老接口）和 m3u8（融媒体 HLS），播放器两种都要接。
 */
export const RADIO_STATIONS: EntItem[] = [
  {
    id: 'rd-nmg',
    mn: 'ᠥᠪᠥᠷ ᠮᠣᠩᠭᠣᠯ',
    zh: '内蒙古蒙语广播',
    stream: 'https://lhttp-hw.qtfm.cn/live/1882/64k.mp3',
  },
  {
    id: 'rd-ulaankhad',
    mn: 'ᠤᠯᠠᠭᠠᠨᠬᠠᠳᠠ',
    zh: '赤峰蒙语广播',
    stream: 'https://lhttp.qingting.fm/live/1897/64k.mp3',
  },
  {
    id: 'rd-tongliao',
    mn: 'ᠲᠦᠩᠯᠢᠶᠣᠣ',
    zh: '通辽蒙语综合广播',
    stream: 'https://video.tongliaowang.com:2443/live/cid3.m3u8',
  },
  {
    id: 'rd-ordos',
    mn: 'ᠣᠷᠳᠣᠰ',
    zh: '鄂尔多斯蒙语广播',
    stream: 'https://live.ximalaya.com/radio-first-page-app/live/1091/64.m3u8',
  },
  {
    id: 'rd-alasha',
    mn: 'ᠠᠯᠠᠱᠠ',
    zh: '阿拉善蒙语广播',
    stream: 'https://satellitepull.cnr.cn/live/wx32nmgalsmygb/playlist.m3u8',
  },
  {
    id: 'rd-ukhai',
    mn: 'ᠦᠬᠠᠢ',
    zh: '乌海蒙语综合广播',
    stream: 'https://live.wuhainews.org.cn/aac_myzhgb/sd/live.m3u8',
  },
  {
    id: 'rd-bugutu',
    mn: 'ᠪᠤᠭᠤᠲᠤ',
    zh: '包头 FM105.9',
    stream: 'https://lhttp.qingting.fm/live/1891/64k.mp3',
  },
  {
    id: 'rd-kolunbuir',
    mn: 'ᠬᠥᠯᠥᠨ ᠪᠣᠢᠷ',
    zh: '呼伦贝尔蒙语广播',
    stream: 'https://satellitepull.cnr.cn/live/wx32nmghlbemygb/playlist.m3u8',
  },
  {
    id: 'rd-xilinguole',
    mn: 'ᠰᠢᠯᠢ ᠶ᠋ᠢᠨ ᠭᠣᠣᠯ',
    zh: '锡林郭勒蒙语广播',
    stream: 'https://satellitepull.cnr.cn/live/wx32nmgxlglmygb/playlist.m3u8',
  },
  {
    id: 'rd-caoyuan',
    mn: 'ᠲᠠᠯ᠎ᠠ ᠶ᠋ᠢᠨ ᠳᠠᠭᠤ',
    zh: '草原之声',
    stream: 'https://satellitepull.cnr.cn/live/wx32nmgdwgb/playlist.m3u8',
  },
  {
    id: 'rd-bayangol',
    mn: 'ᠪᠠᠶᠠᠨᠭᠣᠣᠯ',
    zh: '巴州蒙语综合广播',
    stream:
      'https://living.muzhifm.com/muzhifm/bazhou_mengyu.m3u8?auth_key=1899770482-0-0-65aaf3d77bd583b4bfe217c8f10dfa9c',
  },
]

/** 分区只用于界面筛选，不混进频道数据本身（后台没这张表，改起来也省事） */
const TV_GROUP_OF: Record<string, string> = {
  'tv-ordon': '卫视',
  'tv-soyol': '卫视',
  'tv-bazhou': '盟市',
  'tv-ordos': '盟市',
}
const RADIO_GROUP_OF: Record<string, string> = {
  'rd-nmg': '区台',
  'rd-ulaankhad': '盟市',
  'rd-tongliao': '盟市',
  'rd-ordos': '盟市',
  'rd-alasha': '盟市',
  'rd-ukhai': '盟市',
  'rd-bugutu': '盟市',
  'rd-kolunbuir': '盟市',
  'rd-xilinguole': '盟市',
  'rd-caoyuan': '区台',
  'rd-bayangol': '网络',
}
export const groupOf = (item: EntItem) => TV_GROUP_OF[item.id] ?? RADIO_GROUP_OF[item.id] ?? '其他'

/** 电台发现元数据：按地区 / 语种 / 节目类型筛。没有的台不硬编一个假分类 */
const RADIO_META: Record<string, { region: string; lang: string; genre: string }> = {
  'rd-nmg': { region: '内蒙古', lang: '蒙语', genre: '综合' },
  'rd-ulaankhad': { region: '内蒙古', lang: '蒙语', genre: '综合' },
  'rd-tongliao': { region: '内蒙古', lang: '蒙语', genre: '综合' },
  'rd-ordos': { region: '内蒙古', lang: '蒙语', genre: '综合' },
  'rd-alasha': { region: '内蒙古', lang: '蒙语', genre: '综合' },
  'rd-ukhai': { region: '内蒙古', lang: '蒙语', genre: '综合' },
  'rd-bugutu': { region: '内蒙古', lang: '蒙语', genre: '音乐' },
  'rd-kolunbuir': { region: '内蒙古', lang: '蒙语', genre: '综合' },
  'rd-xilinguole': { region: '内蒙古', lang: '蒙语', genre: '综合' },
  'rd-caoyuan': { region: '内蒙古', lang: '蒙语', genre: '音乐' },
  'rd-bayangol': { region: '新疆', lang: '蒙语', genre: '综合' },
}
export const radioMetaOf = (item: EntItem) => RADIO_META[item.id] ?? {
  region: item.region ?? '其他',
  lang: item.lang ?? '其他',
  genre: item.genre ?? '其他',
}
export const RADIO_REGIONS = ['全部', '内蒙古', '新疆', '自定义'] as const
export const RADIO_LANGS = ['全部', '蒙语', '汉语', '其他'] as const
export const RADIO_GENRES = ['全部', '综合', '新闻', '音乐', '民乐', '外语', '其他'] as const

/** 是不是 HLS 播放列表（要用 hls.js；mp3 直接给 <audio>） */
export const isHlsUrl = (url: string) => /\.m3u8(\?|$)/i.test(url)
