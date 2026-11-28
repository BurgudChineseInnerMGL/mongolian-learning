<script setup lang="ts">
/**
 * 页面蒙文校对台（/copy，P4.29）
 *
 * 一个页面上的蒙文有两种来源，这里合在一张清单里改：
 *   · 界面小字（按钮、标题…）—— key 是中文原文，改了全站立刻生效；
 *   · 页面大字（首屏问候/悬浮祝福、进入按钮的竖排字）—— key 是位置名。
 *
 * 三种出口，对应三种人：
 *   导出 JSON  —— 给程序/版本库，也是投稿前的离线备份；
 *   导出 TXT   —— 给不看代码的译者，贴进 Word 就能交；
 *   投稿       —— 直接交站主审核，通过了才上线（不像草稿只影响自己这台机器）。
 *
 * 为什么不做成"点了页面上那行字就能改"：蒙文大多是竖排 + 粒子画布，
 * 覆盖层会和连写、断列打架；而且一屏能看到的只有几条，通读一遍还是列表更省事。
 * 列表里每行右侧就是前台同一套 <MnText> 竖排渲染，所见即所得这件事没丢。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { CopyItem, CopySubmission } from '@/api/copy'
import MnText from '@/components/MnText.vue'
import T from '@/components/T.vue'
import { useCopyStore } from '@/stores/copy'
import { useI18nStore } from '@/stores/i18n'
import { useUserStore } from '@/stores/user'
import { clearDraft, draftCount, lastSavedAt, saving } from '@/utils/copyDraft'

const copy = useCopyStore()
const i18n = useI18nStore()
const user = useUserStore()
const router = useRouter()

/** 区域名：和后台「界面文案」用同一套叫法，译者两边看到的是同一组词 */
const AREA_LABEL: Record<string, string> = {
  common: '通用',
  main: '主界面',
  home: '首页',
  auth: '登录注册',
  study: '学习',
  search: '查词',
  library: '词库',
  grammar: '语法库',
  resources: '公共资源',
  feedback: '问题反馈',
  support: '支持',
  profile: '个人',
  settings: '设置',
  admin: '后台',
  share: '分享页',
}

function areaLabel(a: string) {
  return AREA_LABEL[a] ?? a
}

const area = ref('all')
const q = ref('')
const state = ref<'all' | 'changed' | 'empty'>('all')
const PAGE = 40
const limit = ref(PAGE)

const toast = ref<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null)
let toastTimer: ReturnType<typeof setTimeout> | undefined
function say(kind: 'ok' | 'warn' | 'err', text: string) {
  toast.value = { kind, text }
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toast.value = null), 3200)
}

const areasWithCount = computed(() => {
  const dirty = new Map<string, number>()
  for (const it of copy.changed) dirty.set(it.area, (dirty.get(it.area) ?? 0) + 1)
  return copy.areas.map((a) => ({
    area: a.area,
    total: a.total,
    dirty: dirty.get(a.area) ?? 0,
  }))
})

const filtered = computed(() => {
  const kw = q.value.trim().toLowerCase()
  return copy.items.filter((it) => {
    if (area.value !== 'all' && it.area !== area.value) return false
    if (state.value === 'changed' && !copy.isDirty(it)) return false
    if (state.value === 'empty' && (it.mn.trim() || copy.isDirty(it))) return false
    if (!kw) return true
    return (
      it.zh.toLowerCase().includes(kw) ||
      it.mn.toLowerCase().includes(kw) ||
      it.en.toLowerCase().includes(kw)
    )
  })
})

const visible = computed(() => filtered.value.slice(0, limit.value))
const hasMore = computed(() => filtered.value.length > visible.value.length)

/* 换筛选条件就从头看，不然会停在"第 6 页"却忘了为什么只显示 3 条 */
watch([area, q, state], () => {
  limit.value = PAGE
})

/* 加载完把区域切到第一个（通用排在最前，但首页对译者更常用） */
onMounted(async () => {
  await copy.loadCatalog()
  if (copy.error) say('err', copy.error)
})

function onInput(row: CopyItem, e: Event) {
  copy.edit(row, (e.target as HTMLTextAreaElement).value)
}

/** 复制这一条的蒙文：贴到聊天/文档里继续讨论时用 */
async function copyOne(row: CopyItem) {
  const text = copy.valueOf(row)
  try {
    await navigator.clipboard.writeText(text)
    say('ok', '已复制')
  } catch {
    say('warn', '浏览器不让读剪贴板，手动选中复制吧')
  }
}

function onExportJson() {
  const n = copy.exportJson()
  say(n ? 'ok' : 'warn', n ? `已导出 ${n} 条到 JSON` : '还没有改动，先改几条再导出')
}

function onExportText() {
  const n = copy.exportText()
  say(n ? 'ok' : 'warn', n ? `已导出 ${n} 条到 TXT` : '还没有改动，先改几条再导出')
}

/* ── 导入本地保存 ──────────────────────────────────────────────── */

const jsonInput = ref<HTMLInputElement | null>(null)
const txtInput = ref<HTMLInputElement | null>(null)

/** 读文件按 UTF-8；导入是整份替换，先确认，免得把之前改的覆盖掉 */
async function pickImport(kind: 'json' | 'txt', e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // 同一个文件还能再选一次
  if (!file) return
  if (draftCount.value && !window.confirm('导入会覆盖这台机器上现有的本地改动，继续？')) return
  try {
    const text = await file.text()
    const n = kind === 'json' ? copy.importJson(text) : copy.importText(text)
    await copy.loadCatalog(true)
    say('ok', `已导入 ${n} 条本地保存，改动已生效`)
  } catch (err) {
    say('err', err instanceof Error ? err.message : '导入失败')
  }
}

/** 自动保存状态：相对时间，每分钟自己跳一次 */
const savedTick = ref(0)
const savedLabel = computed(() => {
  void savedTick.value // 依赖一下，让时间流动时重算
  if (saving.value) return '正在保存到本机…'
  if (!lastSavedAt.value) return '所有改动自动保存在本机'
  const sec = Math.max(0, Math.floor((Date.now() - lastSavedAt.value) / 1000))
  if (sec < 5) return '刚刚已自动保存到本机'
  if (sec < 60) return `${sec} 秒前已自动保存到本机`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分钟前已自动保存到本机`
  return `${Math.floor(min / 60)} 小时前已自动保存到本机`
})
let savedTimer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  savedTimer = setInterval(() => (savedTick.value += 1), 30_000)
})
onUnmounted(() => clearInterval(savedTimer))

function onClear() {
  if (!copy.changedCount) return
  if (!window.confirm(`清空本地改动（${copy.changedCount} 条）？只影响这台机器，已投稿的不会撤回。`)) return
  clearDraft()
  say('ok', '已清空本地改动')
}

/* ── 投稿 ──────────────────────────────────────────────────────── */

const submitOpen = ref(false)
const note = ref('')
const sending = ref(false)
const mineOpen = ref(false)
const mineLoading = ref(false)
const mineItems = ref<CopySubmission[]>([])

function openSubmit() {
  if (!copy.changedCount) return say('warn', '还没有改动')
  if (!user.isLoggedIn) {
    say('warn', '投稿要登录（站主要知道是谁改的）')
    void router.push({ name: 'login', query: { redirect: '/copy' } })
    return
  }
  note.value = ''
  submitOpen.value = true
}

async function doSubmit() {
  if (sending.value) return
  sending.value = true
  try {
    const item = await copy.submit(note.value)
    submitOpen.value = false
    say('ok', `已投稿（${item.count} 条），站主审核通过后会在线上生效`)
    /* 草稿留着：万一被驳回，改的人还要接着改。
       下次再进这一页仍是本地看到自己的版本 —— 和投稿前一致。 */
  } catch (err) {
    say('err', err instanceof Error ? err.message : '投稿失败')
  } finally {
    sending.value = false
  }
}

async function openMine() {
  mineOpen.value = true
  if (!user.isLoggedIn) return
  mineLoading.value = true
  try {
    mineItems.value = await copy.mine()
  } catch {
    say('err', '拉取我的投稿失败')
  } finally {
    mineLoading.value = false
  }
}

function fmtDate(iso: string | null) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const STATUS_LABEL: Record<string, string> = {
  pending: '待审',
  approved: '已采纳',
  rejected: '未通过',
}

/** 切到蒙文界面：改完想立刻在站内看到效果时用（草稿只在蒙文下生效） */
function previewInMn() {
  i18n.setLocale('mn')
  say('ok', '已切到蒙古文界面，草稿已生效')
}
</script>

<template>
  <div class="cv">
    <!-- ── 顶部 ──────────────────────────────────────────────── -->
    <header class="cv-head">
      <div class="cv-head__text">
        <h1 class="cv-head__title"><T>页面蒙文校对</T></h1>
        <p class="cv-head__sub">
          <T>按区域逐条改：左边选区域，右边改蒙文，右侧就是前台的竖排效果。</T>
          <T>改完可以导出成文件，也可以直接投稿给站主（审核通过才上线）。</T>
        </p>
      </div>
      <div class="cv-head__acts">
        <button type="button" class="cv-btn" @click="previewInMn"><T>切到蒙文看效果</T></button>
        <button type="button" class="cv-btn" @click="copy.loadCatalog(true)">
          <T>刷新</T>
        </button>
        <RouterLink to="/" class="cv-btn cv-btn--ghost"><T>← 回首页</T></RouterLink>
      </div>
    </header>

    <div class="cv-body">
      <!-- ── 左：区域 ────────────────────────────────────────── -->
      <aside class="cv-side">
        <button
          type="button"
          class="cv-area"
          :class="{ 'is-active': area === 'all' }"
          @click="area = 'all'"
        >
          <span class="cv-area__name"><T>全部区域</T></span>
          <span class="cv-area__n">{{ copy.items.length }}</span>
        </button>
        <button
          v-for="a in areasWithCount"
          :key="a.area"
          type="button"
          class="cv-area"
          :class="{ 'is-active': area === a.area }"
          @click="area = a.area"
        >
          <span class="cv-area__name">{{ areaLabel(a.area) }}</span>
          <span v-if="a.dirty" class="cv-area__dirty">+{{ a.dirty }}</span>
          <span class="cv-area__n">{{ a.total }}</span>
        </button>
      </aside>

      <!-- ── 右：清单 ────────────────────────────────────────── -->
      <section class="cv-main">
        <div class="cv-tools">
          <input
            v-model="q"
            class="cv-input"
            type="search"
            :placeholder="i18n.t('搜中文原文 / 蒙文 / 英文…')"
            data-dir="off"
          />
          <select v-model="state" class="cv-select">
            <option value="all">{{ i18n.t('全部') }}</option>
            <option value="changed">{{ i18n.t('只看我改过的') }}</option>
            <option value="empty">{{ i18n.t('只看还没蒙文的') }}</option>
          </select>
          <span class="cv-count">
            {{ visible.length }} / {{ filtered.length }}
          </span>
        </div>

        <p v-if="copy.loadingCatalog && !copy.items.length" class="cv-hint"><T>正在拉取文案…</T></p>
        <p v-else-if="!filtered.length" class="cv-hint"><T>没有匹配的文案。</T></p>

        <ul class="cv-list">
          <li
            v-for="row in visible"
            :key="row.kind + ':' + row.key"
            class="cv-row"
            :class="{ 'is-dirty': copy.isDirty(row) }"
          >
            <div class="cv-row__head">
              <span class="cv-row__zh">{{ row.zh }}</span>
              <span class="cv-row__tags">
                <i v-if="row.kind === 'slot'" class="cv-tag cv-tag--slot"><T>页面大字</T></i>
                <i class="cv-tag">{{ areaLabel(row.area) }}</i>
                <i v-if="copy.isDirty(row)" class="cv-tag cv-tag--dirty"><T>已改</T></i>
                <i v-else-if="!row.mn.trim()" class="cv-tag cv-tag--empty"><T>未译</T></i>
              </span>
            </div>

            <div class="cv-row__grid">
              <textarea
                class="cv-textarea"
                rows="2"
                spellcheck="false"
                :value="copy.valueOf(row)"
                :placeholder="i18n.t('这里还是空的，补一句蒙文')"
                @input="onInput(row, $event)"
              ></textarea>

              <!-- 竖排预览：和前台同一个组件，连写/断列都一致 -->
              <div class="cv-prev" :title="i18n.t('竖排预览')">
                <MnText v-if="copy.valueOf(row).trim()" :text="copy.valueOf(row)" />
                <span v-else class="cv-prev__empty">—</span>
              </div>

              <div class="cv-row__acts">
                <button type="button" class="cv-mini" @click="copyOne(row)" :title="i18n.t('复制蒙文')">
                  <T>复制</T>
                </button>
                <button
                  type="button"
                  class="cv-mini"
                  :disabled="!copy.isDirty(row)"
                  @click="copy.reset(row)"
                >
                  <T>还原</T>
                </button>
              </div>
            </div>
          </li>
        </ul>

        <div v-if="hasMore" class="cv-more">
          <button type="button" class="cv-btn" @click="limit += PAGE">
            <T>加载更多</T>
          </button>
        </div>
      </section>
    </div>

    <!-- ── 底部动作条 ────────────────────────────────────────── -->
    <div class="cv-bar">
      <span class="cv-bar__n">
        <T>已改</T>
        <b>{{ copy.changedCount }}</b>
        <T>条</T>
        <em v-if="draftCount !== copy.changedCount">（<T>本地草稿</T> {{ draftCount }}）</em>
      </span>
      <span class="cv-bar__saved" :class="{ 'is-saving': saving }">{{ savedLabel }}</span>
      <div class="cv-bar__acts">
        <button type="button" class="cv-btn" @click="onExportJson"><T>导出 JSON</T></button>
        <button type="button" class="cv-btn" @click="onExportText"><T>导出 TXT</T></button>
        <button type="button" class="cv-btn" @click="jsonInput?.click()"><T>导入 JSON</T></button>
        <button type="button" class="cv-btn" @click="txtInput?.click()"><T>导入 TXT</T></button>
        <input
          ref="jsonInput"
          type="file"
          accept=".json,application/json"
          class="cv-file"
          @change="pickImport('json', $event)"
        />
        <input
          ref="txtInput"
          type="file"
          accept=".txt,text/plain"
          class="cv-file"
          @change="pickImport('txt', $event)"
        />
        <button type="button" class="cv-btn cv-btn--ghost" @click="openMine"><T>我的投稿</T></button>
        <button type="button" class="cv-btn cv-btn--ghost" :disabled="!copy.changedCount" @click="onClear">
          <T>清空改动</T>
        </button>
        <button
          type="button"
          class="cv-btn cv-btn--primary"
          :disabled="!copy.changedCount"
          @click="openSubmit"
        >
          <T>投稿</T>
        </button>
      </div>
    </div>

    <!-- ── 投稿弹窗 ──────────────────────────────────────────── -->
    <div v-if="submitOpen" class="cv-mask" @click.self="submitOpen = false">
      <div class="cv-modal">
        <h2 class="cv-modal__title"><T>投稿给站主</T></h2>
        <p class="cv-modal__lead">
          <T>交上去的是下面这些改动，站主审核通过后才会出现在线上；被驳回的不会影响任何人看到的页面。</T>
        </p>

        <ul class="cv-modal__list">
          <li v-for="it in copy.changed" :key="it.kind + it.key">
            <span class="cv-modal__zh">{{ it.zh }}</span>
            <span class="cv-modal__to">{{ copy.valueOf(it) }}</span>
          </li>
        </ul>

        <label class="cv-field">
          <span class="cv-field__k"><T>说明（选填）</T></span>
          <textarea
            v-model="note"
            class="cv-textarea"
            rows="3"
            :placeholder="i18n.t('比如：按《蒙古语语法》第 3 版统一了属格写法')"
          ></textarea>
        </label>

        <div class="cv-modal__acts">
          <button type="button" class="cv-btn cv-btn--ghost" @click="submitOpen = false"><T>取消</T></button>
          <button type="button" class="cv-btn cv-btn--primary" :disabled="sending" @click="doSubmit">
            <span v-if="sending"><T>提交中…</T></span>
            <span v-else><T>提交</T> {{ copy.changedCount }}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- ── 我的投稿 ──────────────────────────────────────────── -->
    <div v-if="mineOpen" class="cv-mask" @click.self="mineOpen = false">
      <div class="cv-modal">
        <h2 class="cv-modal__title"><T>我的投稿</T></h2>
        <p v-if="!user.isLoggedIn" class="cv-modal__lead"><T>登录后才能看到自己交过的稿子。</T></p>
        <p v-else-if="mineLoading" class="cv-modal__lead"><T>加载中…</T></p>
        <p v-else-if="!mineItems.length" class="cv-modal__lead"><T>还没有投过稿。</T></p>

        <ul v-else class="cv-mine">
          <li v-for="s in mineItems" :key="s.id" class="cv-mine__row">
            <div class="cv-mine__top">
              <i class="cv-tag" :class="'cv-tag--' + s.status">{{ STATUS_LABEL[s.status] }}</i>
              <span class="cv-mine__n">{{ s.count }} 条</span>
              <span class="cv-mine__time">{{ fmtDate(s.createdAt) }}</span>
            </div>
            <p v-if="s.note" class="cv-mine__note">{{ s.note }}</p>
            <p v-if="s.reviewNote" class="cv-mine__note cv-mine__note--review">
              <T>站主</T>：{{ s.reviewNote }}
            </p>
          </li>
        </ul>

        <div class="cv-modal__acts">
          <button type="button" class="cv-btn" @click="mineOpen = false"><T>关闭</T></button>
        </div>
      </div>
    </div>

    <Transition name="cv-toast">
      <div v-if="toast" class="cv-toast" :class="'is-' + toast.kind">{{ toast.text }}</div>
    </Transition>
  </div>
</template>

<style scoped>
.cv {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  height: 100%;
  min-height: 0;
  color: #24384d;
}

/* ── 顶部 ─────────────────────────────────────────────────── */
.cv-head {
  display: flex;
  flex-wrap: wrap;
  gap: 0.8rem;
  align-items: flex-end;
  justify-content: space-between;
  padding: 0.2rem 0.3rem 0;
}
.cv-head__title {
  margin: 0;
  font-size: 1.25rem;
  font-weight: 800;
  letter-spacing: 0.02em;
}
.cv-head__sub {
  margin: 0.35rem 0 0;
  max-width: 46rem;
  font-size: 0.76rem;
  line-height: 1.65;
  color: #6b8095;
}
.cv-head__acts {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

/* ── 主体：左区域 + 右清单 ─────────────────────────────────── */
.cv-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 10.5rem minmax(0, 1fr);
  gap: 0.8rem;
}

.cv-side {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0.45rem;
  overflow-y: auto;
  background: #fff;
  border: 1px solid #e6eef6;
  border-radius: 16px;
}
.cv-area {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.42rem 0.55rem;
  border: 0;
  border-radius: 10px;
  background: transparent;
  font-size: 0.78rem;
  color: #4d6072;
  text-align: left;
  cursor: pointer;
}
.cv-area:hover {
  background: #f2f8fd;
}
.cv-area.is-active {
  background: #eaf7dc;
  color: #35620d;
  font-weight: 700;
}
.cv-area__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cv-area__n {
  font-size: 0.66rem;
  color: #93a4b4;
  font-variant-numeric: tabular-nums;
}
.cv-area__dirty {
  font-style: normal;
  font-size: 0.62rem;
  padding: 0.02rem 0.3rem;
  border-radius: 99px;
  background: #58cc02;
  color: #fff;
}

.cv-main {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  min-height: 0;
  overflow-y: auto;
  padding-right: 0.2rem;
}

.cv-tools {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  gap: 0.45rem;
  align-items: center;
  padding: 0.35rem 0;
  background: linear-gradient(#f7fbfe 70%, rgb(247 251 254 / 0));
}
.cv-input,
.cv-select {
  padding: 0.42rem 0.7rem;
  border: 2px solid #e2ebf3;
  border-radius: 11px;
  background: #fff;
  font-size: 0.76rem;
  color: #33465c;
  font-family: inherit;
}
.cv-input {
  flex: 1 1 12rem;
  min-width: 0;
}
.cv-input:focus,
.cv-select:focus,
.cv-textarea:focus {
  outline: none;
  border-color: #b6ea86;
}
.cv-count {
  font-size: 0.68rem;
  color: #93a4b4;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.cv-hint {
  margin: 0;
  padding: 1.4rem 0;
  text-align: center;
  font-size: 0.76rem;
  color: #8b9cad;
}

/* ── 一条文案 ──────────────────────────────────────────────── */
.cv-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.cv-row {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.55rem 0.65rem;
  background: #fff;
  border: 1px solid #e8eef6;
  border-radius: 14px;
  transition: box-shadow 0.15s ease, border-color 0.15s ease;
}
.cv-row.is-dirty {
  border-color: #cbe9a8;
  box-shadow: 0 0 0 3px rgb(88 204 2 / 0.07);
}
.cv-row__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
}
.cv-row__zh {
  min-width: 0;
  font-size: 0.8rem;
  font-weight: 600;
  color: #22384f;
  line-height: 1.5;
  word-break: break-word;
}
.cv-row__tags {
  display: flex;
  flex: none;
  gap: 0.25rem;
}
.cv-tag {
  font-style: normal;
  font-size: 0.6rem;
  padding: 0.03rem 0.36rem;
  border-radius: 99px;
  background: #eef4fa;
  color: #6c7d90;
  white-space: nowrap;
}
.cv-tag--slot {
  background: #eaf3ff;
  color: #2f6fb5;
}
.cv-tag--dirty {
  background: #eaf7dc;
  color: #3f7a10;
}
.cv-tag--empty {
  background: #fdf3f2;
  color: #b3261e;
}
.cv-tag--approved {
  background: #eaf7dc;
  color: #3f7a10;
}
.cv-tag--pending {
  background: #fff6e5;
  color: #9a6a00;
}
.cv-tag--rejected {
  background: #fdf3f2;
  color: #b3261e;
}

.cv-row__grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 5.6rem auto;
  gap: 0.5rem;
  align-items: stretch;
}
.cv-textarea {
  width: 100%;
  padding: 0.42rem 0.6rem;
  border: 2px solid #e2ebf3;
  border-radius: 11px;
  background: #fbfdff;
  font-family: var(--font-mn, 'Mongolian Baiti', sans-serif);
  font-size: 0.86rem;
  line-height: 1.6;
  color: #22384f;
  resize: vertical;
  min-height: 2.6rem;
}
/* 竖排预览：固定高度 + 可横向滚动。竖排文字在固定高度里会自动换列，
   所以长句也不会把整行撑高 */
.cv-prev {
  height: 4.4rem;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 0.25rem;
  border: 1px dashed #dbe4ee;
  border-radius: 10px;
  background: #f7fafc;
  overflow: auto;
  color: #1f3346;
}
.cv-prev :deep(.mn-run) {
  font-size: 0.95rem;
  line-height: 1.05;
}
.cv-prev__empty {
  align-self: center;
  font-size: 0.7rem;
  color: #aab6c2;
}
.cv-row__acts {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  justify-content: center;
}
.cv-mini {
  padding: 0.3rem 0.55rem;
  border: 1px solid #e2ebf3;
  border-radius: 9px;
  background: #fff;
  font-size: 0.68rem;
  color: #5a6e82;
  cursor: pointer;
  white-space: nowrap;
}
.cv-mini:hover:not(:disabled) {
  border-color: #c9d6e3;
  background: #f5f9fd;
}
.cv-mini:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.cv-more {
  display: flex;
  justify-content: center;
  padding: 0.3rem 0 1rem;
}

/* ── 按钮 ─────────────────────────────────────────────────── */
.cv-btn {
  padding: 0.42rem 0.85rem;
  border: 2px solid #e2ebf3;
  border-radius: 11px;
  background: #fff;
  font-size: 0.76rem;
  color: #4b5b6b;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, transform 0.08s ease;
}
.cv-btn:hover:not(:disabled) {
  border-color: #c9d6e3;
  background: #f6f9fc;
}
.cv-btn:active:not(:disabled) {
  transform: translateY(1px);
}
.cv-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.cv-btn--ghost {
  border-color: transparent;
  background: transparent;
  color: #67788a;
}
.cv-btn--primary {
  background: #58cc02;
  border-color: #58cc02;
  color: #fff;
  box-shadow: 0 2px 0 #46a302;
  font-weight: 700;
}
.cv-btn--primary:hover:not(:disabled) {
  background: #63d90a;
  border-color: #63d90a;
}

/* ── 底部动作条 ────────────────────────────────────────────── */
.cv-bar {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
  justify-content: space-between;
  padding: 0.55rem 0.75rem;
  background: #fff;
  border: 1px solid #e6eef6;
  border-radius: 14px;
  box-shadow: 0 6px 20px rgb(35 70 100 / 0.06);
}
.cv-bar__n {
  font-size: 0.75rem;
  color: #5c7086;
}
.cv-bar__n b {
  margin: 0 0.15rem;
  font-size: 0.95rem;
  color: #35620d;
}
.cv-bar__n em {
  font-style: normal;
  color: #93a4b4;
  font-size: 0.7rem;
}
.cv-bar__saved {
  font-size: 0.7rem;
  color: #6a9c3a;
  white-space: nowrap;
}
.cv-bar__saved.is-saving {
  color: #93a4b4;
}
.cv-bar__acts {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.cv-file {
  display: none;
}

/* ── 弹窗 ─────────────────────────────────────────────────── */
.cv-mask {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: rgb(20 40 60 / 0.35);
  backdrop-filter: blur(2px);
}
.cv-modal {
  width: min(38rem, 100%);
  max-height: 86vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding: 1rem 1.1rem;
  background: #fff;
  border-radius: 18px;
  box-shadow: 0 18px 50px rgb(20 50 80 / 0.22);
}
.cv-modal__title {
  margin: 0;
  font-size: 1rem;
  font-weight: 800;
}
.cv-modal__lead {
  margin: 0;
  font-size: 0.74rem;
  line-height: 1.65;
  color: #7a8b9c;
}
.cv-modal__list {
  margin: 0;
  padding: 0.5rem;
  max-height: 30vh;
  overflow-y: auto;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  background: #f7fafc;
  border-radius: 12px;
}
.cv-modal__list li {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  padding-bottom: 0.3rem;
  border-bottom: 1px dashed #e2eaf2;
}
.cv-modal__list li:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}
.cv-modal__zh {
  font-size: 0.7rem;
  color: #7b8b9c;
}
.cv-modal__to {
  font-family: var(--font-mn, 'Mongolian Baiti', sans-serif);
  font-size: 0.82rem;
  color: #22384f;
  word-break: break-word;
}
.cv-field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.cv-field__k {
  font-size: 0.64rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #93a2b3;
}
.cv-modal__acts {
  display: flex;
  justify-content: flex-end;
  gap: 0.4rem;
}

.cv-mine {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.cv-mine__row {
  padding: 0.5rem 0.6rem;
  border: 1px solid #e8eef6;
  border-radius: 12px;
}
.cv-mine__top {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}
.cv-mine__n,
.cv-mine__time {
  font-size: 0.68rem;
  color: #8b9cad;
}
.cv-mine__time {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
.cv-mine__note {
  margin: 0.3rem 0 0;
  font-size: 0.72rem;
  line-height: 1.6;
  color: #5c7086;
}
.cv-mine__note--review {
  color: #35620d;
}

/* ── 提示条 ─────────────────────────────────────────────────── */
.cv-toast {
  position: fixed;
  left: 50%;
  bottom: 4.6rem;
  z-index: 80;
  transform: translateX(-50%);
  padding: 0.5rem 0.95rem;
  border-radius: 99px;
  font-size: 0.76rem;
  background: #22384f;
  color: #fff;
  box-shadow: 0 10px 26px rgb(20 50 80 / 0.25);
}
.cv-toast.is-ok {
  background: #3f7a10;
}
.cv-toast.is-warn {
  background: #a5730a;
}
.cv-toast.is-err {
  background: #b3261e;
}
.cv-toast-enter-active,
.cv-toast-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.cv-toast-enter-from,
.cv-toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 6px);
}

/* ── 窄屏：区域变成横向滚动条，一条文案竖着排 ──────────────── */
@media (max-width: 900px) {
  .cv-body {
    grid-template-columns: minmax(0, 1fr);
  }
  .cv-side {
    flex-direction: row;
    overflow-x: auto;
    overflow-y: hidden;
    padding: 0.35rem;
  }
  .cv-area {
    flex: none;
    white-space: nowrap;
  }
  .cv-row__grid {
    grid-template-columns: minmax(0, 1fr) 4.6rem;
  }
  .cv-row__acts {
    grid-column: 1 / -1;
    flex-direction: row;
    justify-content: flex-end;
  }
}
</style>
