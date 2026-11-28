<script setup lang="ts">
/**
 * 电台发现与管理：搜索 / 地区·语种·类型筛选 / 自定义台 / m3u 导入导出 /
 * 失效标记 / 收藏分组与排序 / 历史续听 / 分享。
 *
 * 内置台清单来自 entertainment.ts（公开、每次发版更新）；
 * 用户自己的台与收藏历史来自 /api/radio，换设备登录同步。
 */
import { computed, onMounted, ref } from 'vue'
import T from '@/components/T.vue'
import MnColumns from '@/components/MnColumns.vue'
import { useUserStore } from '@/stores/user'
import { useI18nStore } from '@/stores/i18n'
import {
  RADIO_GENRES,
  RADIO_LANGS,
  RADIO_REGIONS,
  radioMetaOf,
  type EntItem,
} from '@/utils/entertainment'
import {
  addRadioStation,
  clearRadioHistory,
  deleteRadioStation,
  favoriteRadio,
  radioState,
  reorderRadioFavorites,
  unfavoriteRadio,
  type RadioFavorite,
  type RadioHistoryItem,
  type RadioSettings,
  type RadioStationDto,
} from '@/api/radio'

const props = defineProps<{
  stations: EntItem[]
  currentKey: string
  startOpen?: boolean
}>()
const emit = defineEmits<{
  play: [item: EntItem]
  notice: [text: string]
}>()

const { t } = useI18nStore()
const user = useUserStore()
const open = ref(props.startOpen === true)
const query = ref('')
const region = ref('全部')
const lang = ref('全部')
const genre = ref('全部')
const customs = ref<RadioStationDto[]>([])
const favorites = ref<RadioFavorite[]>([])
const history = ref<RadioHistoryItem[]>([])
const settings = ref<RadioSettings | null>(null)
const loading = ref(false)
const broken = ref<string[]>([])

/* 自定义台表单 */
const formOpen = ref(false)
const formName = ref('')
const formMn = ref('')
const formStream = ref('')
const formBackup = ref('')
const formRegion = ref('自定义')
const formLang = ref('蒙语')
const formGenre = ref('综合')
const importText = ref('')
const importOpen = ref(false)
const favoriteGroup = ref('默认')

const BROKEN_KEY = 'mn.radio.broken'

function loadBroken() {
  try {
    broken.value = JSON.parse(localStorage.getItem(BROKEN_KEY) ?? '[]') as string[]
    if (!Array.isArray(broken.value)) broken.value = []
  } catch {
    broken.value = []
  }
}
function saveBroken() {
  try {
    localStorage.setItem(BROKEN_KEY, JSON.stringify(broken.value))
  } catch {
    /* 隐私模式写不了，标记只在本次会话有效 */
  }
}
function markBroken(key: string) {
  if (!broken.value.includes(key)) broken.value.push(key)
  saveBroken()
  emit('notice', t('已标记失效，可在电台库里清理'))
}
function clearBroken(key: string) {
  broken.value = broken.value.filter((k) => k !== key)
  saveBroken()
}

const customItems = computed<EntItem[]>(() =>
  customs.value.map((s) => ({
    id: s.key,
    mn: s.mn || s.name,
    zh: s.name,
    group: '自定义',
    stream: s.stream,
    backupStream: s.backupStream,
    region: s.region,
    lang: s.lang,
    genre: s.genre,
    custom: true,
  }))
)

/** 内置台 + 自定义台，去重（自定义台用 custom- 前缀，不会撞内置 id） */
const allStations = computed(() => [...props.stations, ...customItems.value])

/** 搜索能命中中文名、蒙文名、地区、语种、类型 */
const filtered = computed(() =>
  allStations.value.filter((s) => {
    const meta = radioMetaOf(s)
    const q = query.value.trim().toLowerCase()
    const hit =
      !q ||
      [s.zh, s.mn, meta.region, meta.lang, meta.genre].some((v) => String(v).toLowerCase().includes(q))
    return (
      hit &&
      (region.value === '全部' || meta.region === region.value) &&
      (lang.value === '全部' || meta.lang === lang.value) &&
      (genre.value === '全部' || meta.genre === genre.value)
    )
  })
)

const groups = computed(() => {
  const out = new Map<string, RadioFavorite[]>()
  for (const f of favorites.value) {
    if (!out.has(f.group)) out.set(f.group, [])
    out.get(f.group)!.push(f)
  }
  for (const list of out.values()) list.sort((a, b) => a.order - b.order)
  return [...out.entries()]
})

function findStation(key: string) {
  return allStations.value.find((s) => s.id === key) ?? null
}

async function loadState() {
  loading.value = true
  try {
    const res = await radioState()
    customs.value = res.customs
    favorites.value = res.favorites
    history.value = res.history
    settings.value = res.settings
  } catch (err) {
    emit('notice', err instanceof Error ? err.message : t('电台列表没读出来'))
  } finally {
    loading.value = false
  }
}

function play(item: EntItem) {
  if (broken.value.includes(item.id)) clearBroken(item.id)
  emit('play', item)
}

async function toggleFavorite(item: EntItem) {
  if (!user.isLoggedIn) return emit('notice', t('登录后才能收藏电台，换设备也跟着走'))
  const has = favorites.value.find((f) => f.key === item.id)
  try {
    if (has) {
      await unfavoriteRadio(item.id)
      favorites.value = favorites.value.filter((f) => f.key !== item.id)
    } else {
      await favoriteRadio(item.id, favoriteGroup.value, favorites.value.length)
      await loadState()
    }
    emit('notice', has ? t('已取消收藏') : t('已收藏电台'))
  } catch (err) {
    emit('notice', err instanceof Error ? err.message : t('收藏没成功'))
  }
}

async function moveFavorite(item: RadioFavorite, delta: number) {
  const list = [...favorites.value].sort((a, b) => a.order - b.order)
  const i = list.findIndex((f) => f.key === item.key)
  const j = i + delta
  if (i < 0 || j < 0 || j >= list.length) return
  const a = list[i]!
  const b = list[j]!
  list[i] = b
  list[j] = a
  try {
    await reorderRadioFavorites(list.map((f) => ({ key: f.key, group: f.group })))
    favorites.value = list
  } catch (err) {
    emit('notice', err instanceof Error ? err.message : t('排序没保存'))
  }
}

async function submitCustom() {
  if (!user.isLoggedIn) return emit('notice', t('登录后才能添加私有电台'))
  if (!formName.value.trim() || !/^https:\/\//i.test(formStream.value.trim())) {
    return emit('notice', t('台名和 https 流地址都要填'))
  }
  try {
    await addRadioStation({
      name: formName.value.trim(),
      mn: formMn.value.trim(),
      stream: formStream.value.trim(),
      backupStream: formBackup.value.trim(),
      region: formRegion.value,
      lang: formLang.value,
      genre: formGenre.value,
    })
    formName.value = ''
    formMn.value = ''
    formStream.value = ''
    formBackup.value = ''
    formOpen.value = false
    await loadState()
    emit('notice', t('电台已加入你的清单'))
  } catch (err) {
    emit('notice', err instanceof Error ? err.message : t('添加失败'))
  }
}

async function dropCustom(id: number) {
  try {
    await deleteRadioStation(id)
    await loadState()
    emit('notice', t('电台已删除'))
  } catch (err) {
    emit('notice', err instanceof Error ? err.message : t('删除失败'))
  }
}

/** m3u / m3u8：#EXTINF 行取台名，下一行取地址；没 EXTINF 就用域名当台名 */
function parseM3u(text: string) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const out: { name: string; stream: string }[] = []
  let name = ''
  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      name = line.replace(/^#EXTINF:[^,]*,/, '').trim()
      continue
    }
    if (line.startsWith('#')) continue
    if (/^https?:\/\//i.test(line) && /\.m3u8(\?|$)/i.test(line)) {
      out.push({ name: name || new URL(line).hostname, stream: line })
    }
    name = ''
  }
  return out
}

async function importM3u() {
  if (!user.isLoggedIn) return emit('notice', t('登录后才能保存导入的电台'))
  const rows = parseM3u(importText.value)
  if (!rows.length) return emit('notice', t('没读到可用的 m3u8 地址'))
  for (const row of rows.slice(0, 40)) {
    try {
      await addRadioStation({ name: row.name.slice(0, 80), stream: row.stream, region: '自定义', lang: '其他', genre: '其他' })
    } catch {
      /* 单条失败不打断整批 */
    }
  }
  importText.value = ''
  importOpen.value = false
  await loadState()
  emit('notice', t('已导入') + ` ${rows.length} ` + t('个电台'))
}

function exportM3u() {
  const lines = ['#EXTM3U']
  for (const s of allStations.value) {
    if (!s.stream) continue
    lines.push(`#EXTINF:-1,${s.zh}`, s.stream)
  }
  const blob = new Blob([lines.join('\n') + '\n'], { type: 'audio/mpegurl' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = 'mongolian-radio.m3u8'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}

async function share(item: EntItem) {
  const url = `${location.origin}${location.pathname}#radio=${encodeURIComponent(item.id)}`
  if (navigator.share) {
    try {
      await navigator.share({ title: item.zh, url })
      return
    } catch {
      /* 用户取消分享就算了 */
    }
  }
  try {
    await navigator.clipboard.writeText(url)
    emit('notice', t('链接已复制'))
  } catch {
    emit('notice', url)
  }
}

async function dropHistory() {
  try {
    await clearRadioHistory()
    history.value = []
    emit('notice', t('收听历史已清空'))
  } catch (err) {
    emit('notice', err instanceof Error ? err.message : t('清空失败'))
  }
}

onMounted(async () => {
  loadBroken()
  await loadState()
  /* 深链：从别人分享的 #radio=xxx 直接定位 */
  const key = location.hash.match(/radio=([^&]+)/)?.[1]
  if (key) {
    query.value = decodeURIComponent(key)
    open.value = true
  }
})
</script>

<template>
  <div class="rl">
    <button type="button" class="rl__toggle" :aria-expanded="open" @click="open = !open">
      <span class="rl__toggle-icon" aria-hidden="true">☰</span>
      <T>电台库 · 搜索 / 收藏 / 历史</T>
      <span class="rl__count">{{ allStations.length }}</span>
      <span class="rl__caret" aria-hidden="true">{{ open ? '▴' : '▾' }}</span>
    </button>

    <div v-if="open" class="rl__body">
      <p class="rl__hint">
        <T>内置台来自公开直播入口；自定义台和收藏/历史存在你的账号里，换设备同步。</T>
      </p>

      <!-- 搜索 + 三个筛选维度 -->
      <div class="rl__row">
        <input v-model="query" class="rl__input" :placeholder="t('搜索电台名称 / 关键词')" />
        <button type="button" class="rl__mini" @click="formOpen = !formOpen">{{ t('添加电台') }}</button>
        <button type="button" class="rl__mini" @click="importOpen = !importOpen">{{ t('导入 m3u8') }}</button>
        <button type="button" class="rl__mini" @click="exportM3u">{{ t('导出清单') }}</button>
      </div>

      <div class="rl__filters">
        <label><T flat>地区</T>
          <select v-model="region"><option v-for="v in RADIO_REGIONS" :key="v" :value="v">{{ t(v) }}</option></select>
        </label>
        <label><T flat>语种</T>
          <select v-model="lang"><option v-for="v in RADIO_LANGS" :key="v" :value="v">{{ t(v) }}</option></select>
        </label>
        <label><T flat>类型</T>
          <select v-model="genre"><option v-for="v in RADIO_GENRES" :key="v" :value="v">{{ t(v) }}</option></select>
        </label>
      </div>

      <!-- 添加私有电台 -->
      <div v-if="formOpen" class="rl__form">
        <input v-model="formName" class="rl__input" :placeholder="t('台名')" />
        <input v-model="formMn" class="rl__input" :placeholder="t('蒙古文台名（可选）')" />
        <input v-model="formStream" class="rl__input" :placeholder="t('流地址：https://...m3u8 或 mp3')" />
        <input v-model="formBackup" class="rl__input" :placeholder="t('备用流地址（可选）')" />
        <div class="rl__row">
          <select v-model="formRegion"><option v-for="v in RADIO_REGIONS" :key="v" :value="v">{{ t(v) }}</option></select>
          <select v-model="formLang"><option v-for="v in RADIO_LANGS" :key="v" :value="v">{{ t(v) }}</option></select>
          <select v-model="formGenre"><option v-for="v in RADIO_GENRES" :key="v" :value="v">{{ t(v) }}</option></select>
          <button type="button" class="rl__mini rl__mini--on" @click="submitCustom"><T flat>保存电台</T></button>
        </div>
        <p class="rl__note"><T>ICY 流在浏览器里拿不到曲目元数据，也不保证跨域可播；加了不一定能放，先用下面的「试听」确认。</T></p>
      </div>

      <div v-if="importOpen" class="rl__form">
        <textarea v-model="importText" class="rl__input" rows="4" :placeholder="t('粘贴 m3u / m3u8 文本')"></textarea>
        <button type="button" class="rl__mini rl__mini--on" @click="importM3u"><T flat>导入</T></button>
      </div>

      <!-- 搜索结果 -->
      <p v-if="loading" class="rl__note"><T>加载中…</T></p>
      <ul class="rl__list">
        <li v-for="s in filtered" :key="s.id" :class="{ 'is-on': currentKey === s.id, 'is-broken': broken.includes(s.id) }">
          <button type="button" class="rl__play" @click="play(s)">
            <span class="rl__mn"><MnColumns :text="s.mn" /></span>
            <span class="rl__meta">
              <b>{{ t(s.zh) }}</b>
              <i>{{ radioMetaOf(s).region }} · {{ radioMetaOf(s).lang }} · {{ radioMetaOf(s).genre }}</i>
              <i v-if="broken.includes(s.id)" class="rl__broken"><T flat>可能失效</T></i>
            </span>
          </button>
          <button type="button" class="rl__icon" :title="t('收藏')" @click="toggleFavorite(s)">
            {{ favorites.some((f) => f.key === s.id) ? '★' : '☆' }}
          </button>
          <button type="button" class="rl__icon" :title="t('分享')" @click="share(s)">↗</button>
          <button v-if="broken.includes(s.id)" type="button" class="rl__icon" :title="t('清除失效标记')" @click="clearBroken(s.id)">×</button>
          <button v-else type="button" class="rl__icon" :title="t('标记失效')" @click="markBroken(s.id)">!</button>
          <button v-if="s.custom" type="button" class="rl__icon" :title="t('删除')" @click="dropCustom(Number(s.id.replace('custom-', '')))">🗑</button>
        </li>
        <li v-if="!filtered.length" class="rl__empty"><T>没有匹配的电台，换个筛选试试。</T></li>
      </ul>

      <!-- 收藏分组：每组内可上下调顺序 -->
      <div v-if="groups.length" class="rl__section">
        <h4><T>我的收藏</T></h4>
        <div v-for="[name, items] in groups" :key="name" class="rl__group">
          <b>{{ name }}</b>
          <div v-for="f in items" :key="f.key" class="rl__fav">
            <button type="button" class="rl__mini" @click="findStation(f.key) && play(findStation(f.key)!)">
              {{ findStation(f.key)?.zh ?? f.key }}
            </button>
            <button type="button" class="rl__icon" @click="moveFavorite(f, -1)">↑</button>
            <button type="button" class="rl__icon" @click="moveFavorite(f, 1)">↓</button>
            <button type="button" class="rl__icon" @click="toggleFavorite({ id: f.key, mn: '', zh: f.key })">×</button>
          </div>
          <label class="rl__note"><T flat>新收藏归入</T>
            <input v-model="favoriteGroup" class="rl__input rl__input--short" maxlength="40" />
          </label>
        </div>
      </div>

      <!-- 历史：一键回到上次听的台 -->
      <div v-if="history.length" class="rl__section">
        <h4><T>收听历史</T>
          <button type="button" class="rl__mini" @click="dropHistory"><T flat>清空</T></button>
        </h4>
        <ul class="rl__list">
          <li v-for="h in history.slice(0, 20)" :key="h.key">
            <button type="button" class="rl__play" @click="findStation(h.key) && play(findStation(h.key)!)">
              <span class="rl__meta">
                <b>{{ findStation(h.key)?.zh ?? h.key }}</b>
                <i>{{ new Date(h.lastAt).toLocaleString() }} · {{ Math.round(h.seconds / 60) }}<T flat>分</T></i>
              </span>
            </button>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>

<style scoped>
.rl { margin: 0.4rem 0 0.8rem; }
.rl__toggle {
  display: flex; align-items: center; gap: 0.45rem; width: 100%;
  border: 1px solid var(--read-line, #e2e9f2); border-radius: 8px;
  background: rgb(var(--read-tint, 255 255 255) / 0.7);
  color: var(--read-fg-2, #42556a); padding: 0.4rem 0.6rem;
  font-size: 0.76rem; cursor: pointer; text-align: left;
}
.rl__count { margin-left: auto; font-size: 0.7rem; opacity: 0.7; }
.rl__caret { font-size: 0.6rem; }
.rl__body {
  display: flex; flex-direction: column; gap: 0.6rem;
  border: 1px solid var(--read-line, #e2e9f2); border-top: 0;
  border-radius: 0 0 8px 8px; padding: 0.7rem;
  background: rgb(var(--read-tint, 255 255 255) / 0.9);
}
.rl__hint, .rl__note { margin: 0; font-size: 0.7rem; color: var(--read-fg-3, #64768a); }
.rl__row { display: flex; flex-wrap: wrap; gap: 0.35rem; align-items: center; }
.rl__input {
  flex: 1; min-width: 8rem; border: 1px solid var(--read-line, #e2e9f2);
  border-radius: 6px; padding: 0.32rem 0.5rem; background: transparent;
  color: var(--read-fg, #1d2b3a); font-size: 0.72rem;
}
.rl__input--short { flex: 0 0 5rem; }
.rl__mini, .rl__icon {
  border: 1px solid var(--read-line, #e2e9f2); border-radius: 6px;
  background: transparent; color: var(--read-fg-2, #42556a);
  padding: 0.25rem 0.5rem; font-size: 0.7rem; cursor: pointer;
}
.rl__mini--on { border-color: var(--read-accent, #3b8a04); color: var(--read-accent, #3b8a04); }
.rl__icon { padding: 0.2rem 0.38rem; }
.rl__filters { display: flex; flex-wrap: wrap; gap: 0.6rem; font-size: 0.7rem; color: var(--read-fg-2, #42556a); }
.rl__filters select, .rl__form select {
  border: 1px solid var(--read-line, #e2e9f2); border-radius: 6px;
  background: transparent; color: inherit; font-size: 0.7rem; padding: 0.18rem 0.3rem;
}
.rl__form { display: flex; flex-direction: column; gap: 0.35rem; }
.rl__list { list-style: none; margin: 0; padding: 0; max-height: 18rem; overflow-y: auto; }
.rl__list li {
  display: flex; align-items: center; gap: 0.25rem;
  padding: 0.25rem 0; border-bottom: 1px solid var(--read-line, #e2e9f2);
}
.rl__list li.is-on { background: rgb(var(--read-accent-tint, 59 138 4) / 0.08); }
.rl__list li.is-broken { opacity: 0.55; }
.rl__play {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: 0.4rem;
  border: 0; background: transparent; color: var(--read-fg, #1d2b3a);
  cursor: pointer; text-align: left; padding: 0.15rem 0;
}
.rl__mn { max-height: 2rem; overflow: hidden; font-size: 0.8rem; }
.rl__meta { display: flex; flex-direction: column; min-width: 0; font-size: 0.72rem; }
.rl__meta b { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rl__meta i { font-style: normal; font-size: 0.66rem; color: var(--read-fg-3, #64768a); }
.rl__broken { color: #b04a3a !important; }
.rl__empty { font-size: 0.72rem; color: var(--read-fg-3, #64768a); padding: 0.5rem 0; }
.rl__section { display: flex; flex-direction: column; gap: 0.35rem; }
.rl__section h4 { margin: 0; font-size: 0.76rem; display: flex; align-items: center; gap: 0.5rem; }
.rl__group { display: flex; flex-wrap: wrap; gap: 0.3rem; align-items: center; font-size: 0.7rem; }
.rl__fav { display: inline-flex; align-items: center; gap: 0.15rem; }
</style>
