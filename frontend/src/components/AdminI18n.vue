<script setup lang="ts">
/**
 * 后台「界面文案」板块：三语对照的校对台。
 *
 * 一条一行：中文原文（key）｜英文｜蒙古文 + 竖排预览。
 * 三个刻意的设计：
 *   1. **原文不可改**（它是主键）—— 改原文等于换一条，历史译文就对不上了；
 *   2. 蒙文栏旁边永远有一个**竖排预览**：传统蒙古文是竖排文字，
 *      在横排输入框里看着"字都对、连写不对"，预览用的就是全站同一套 MnText；
 *   3. 每行只保存自己（PATCH 单条）—— 500 多条里改一条不必等整页提交。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { ApiError } from '@/api/client'
import { adminI18n, adminI18nReset, adminI18nUpdate, type AdminI18nItem } from '@/api/admin'
import MnText from '@/components/MnText.vue'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'

const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()

const i18n = useI18nStore()
const { t } = i18n

type Row = AdminI18nItem & { draftEn: string; draftMn: string; saving: boolean }

const AREA_LABEL: Record<string, string> = {
  common: '通用',
  main: '导航',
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

const rows = ref<Row[]>([])
const loading = ref(false)
const saving = ref<string | null>(null)
const error = ref('')

const q = ref('')
const area = ref('all')
const state = ref<'all' | 'missing' | 'untranslated' | 'done'>('all')

const stats = ref({ total: 0, en: 0, mn: 0, both: 0 })
const areas = ref<{ area: string; total: number; missing: number }[]>([])
const total = ref(0)
const PAGE = 60
const hasMore = computed(() => rows.value.length < total.value)

const pct = computed(() => (stats.value.total ? Math.round((stats.value.both / stats.value.total) * 100) : 0))
const mnPct = computed(() => (stats.value.total ? Math.round((stats.value.mn / stats.value.total) * 100) : 0))

function areaLabel(key: string) {
  return t(AREA_LABEL[key] ?? key)
}

function fail(err: unknown, fallback: string) {
  const msg = err instanceof ApiError ? err.message : fallback
  error.value = msg
  emit('toast', 'err', msg)
}

async function load(reset = false) {
  loading.value = true
  error.value = ''
  try {
    const res = await adminI18n({
      q: q.value.trim(),
      area: area.value,
      state: state.value,
      limit: PAGE,
      offset: reset ? 0 : rows.value.length,
    })
    const mapped: Row[] = res.items.map((it) => ({
      ...it,
      draftEn: it.en,
      draftMn: it.mn,
      saving: false,
    }))
    rows.value = reset ? mapped : [...rows.value, ...mapped]
    stats.value = res.stats
    areas.value = res.areas
    total.value = res.total
  } catch (err) {
    fail(err, '拉取界面文案失败')
  } finally {
    loading.value = false
  }
}

let timer: ReturnType<typeof setTimeout> | undefined
watch([q, area, state], () => {
  clearTimeout(timer)
  timer = setTimeout(() => void load(true), 260)
})

function dirty(row: Row) {
  return row.draftEn !== row.en || row.draftMn !== row.mn
}

async function save(row: Row) {
  if (!dirty(row) || saving.value) return
  saving.value = row.src
  row.saving = true
  try {
    const res = await adminI18nUpdate({ src: row.src, en: row.draftEn, mn: row.draftMn })
    row.en = res.en
    row.mn = res.mn
    row.draftEn = res.en
    row.draftMn = res.mn
    row.edited = true
    emit('toast', 'ok', `${t('已保存')} · ${row.src.slice(0, 16)}`)
    /* 译文表是公开接口下发的：保存后立刻重拉一次，
       这样站主切到前台就能看到改完的效果，不用刷新页面 */
    void i18n.load(true)
  } catch (err) {
    fail(err, t('保存失败'))
  } finally {
    row.saving = false
    saving.value = null
  }
}

async function revert(row: Row) {
  if (saving.value) return
  saving.value = row.src
  row.saving = true
  try {
    const res = await adminI18nReset(row.src)
    row.en = res.en
    row.mn = res.mn
    row.draftEn = res.en
    row.draftMn = res.mn
    row.edited = false
    emit('toast', 'ok', t('已还原为内置译文'))
    void i18n.load(true)
  } catch (err) {
    fail(err, t('还原失败'))
  } finally {
    row.saving = false
    saving.value = null
  }
}

onMounted(() => void load(true))
</script>

<template>
  <div class="ai">
    <!-- 覆盖率：一眼看出还有多少蒙文没写 -->
    <div class="ai-stats">
      <div class="ai-stat">
        <span class="ai-stat__n">{{ stats.total }}</span>
        <span class="ai-stat__k"><T>全部文案</T></span>
      </div>
      <div class="ai-stat">
        <span class="ai-stat__n">{{ stats.en }}</span>
        <span class="ai-stat__k"><T>英文已译</T></span>
      </div>
      <div class="ai-stat">
        <span class="ai-stat__n">{{ stats.mn }}</span>
        <span class="ai-stat__k"><T>蒙文已译</T></span>
      </div>
      <div class="ai-stat ai-stat--wide">
        <div class="ai-bar" :title="`${pct}%`">
          <i :style="{ width: pct + '%' }"></i>
        </div>
        <span class="ai-stat__k"><T>三语齐全</T> {{ pct }}% · <T>蒙文</T> {{ mnPct }}%</span>
      </div>
    </div>

    <div class="ai-filters">
      <input v-model="q" class="ai-input" :placeholder="t('搜中文原文 / 英文 / 蒙文…')" />
      <select v-model="area" class="ai-select">
        <option value="all">{{ t('全部区域') }}</option>
        <option v-for="a in areas" :key="a.area" :value="a.area">
          {{ areaLabel(a.area) }} ({{ a.total - a.missing }}/{{ a.total }})
        </option>
      </select>
      <select v-model="state" class="ai-select">
        <option value="all">{{ t('全部') }}</option>
        <option value="untranslated">{{ t('只看缺蒙文') }}</option>
        <option value="missing">{{ t('缺任一译文') }}</option>
        <option value="done">{{ t('已齐三语') }}</option>
      </select>
      <button type="button" class="ai-btn" :disabled="loading" @click="load(true)">
        <T>刷新</T>
      </button>
    </div>

    <p class="ai-hint">
      <T>界面上的中文原文就是键：左边一列改不了（改了等于换一条），只用管英文和蒙文。留空会退回显示中文。</T>
    </p>

    <p v-if="error" class="ai-error">{{ error }}</p>

    <ul class="ai-list">
      <li v-for="row in rows" :key="row.src" class="ai-row" :class="{ 'is-dirty': dirty(row) }">
        <div class="ai-row__head">
          <span class="ai-row__src">{{ row.src }}</span>
          <span class="ai-row__meta">
            <i class="ai-tag">{{ areaLabel(row.area) }}</i>
            <i v-if="row.edited" class="ai-tag ai-tag--edited"><T>已改写</T></i>
          </span>
        </div>

        <div class="ai-row__grid">
          <label class="ai-field">
            <span class="ai-field__k">English</span>
            <input v-model="row.draftEn" class="ai-input" spellcheck="false" />
          </label>

          <label class="ai-field">
            <span class="ai-field__k">ᠮᠣᠩᠭᠣᠯ</span>
            <textarea v-model="row.draftMn" class="ai-textarea" rows="2" spellcheck="false"></textarea>
          </label>

          <!-- 竖排预览：蒙文一律从上到下成列，横排里看不出连写对不对 -->
          <div class="ai-prev">
            <span class="ai-field__k"><T>竖排预览</T></span>
            <div class="ai-prev__box">
              <MnText v-if="row.draftMn.trim()" :text="row.draftMn" />
              <span v-else class="ai-prev__empty">{{ row.src }}</span>
            </div>
          </div>
        </div>

        <div class="ai-row__acts">
          <button
            type="button"
            class="ai-btn ai-btn--primary"
            :disabled="!dirty(row) || row.saving"
            @click="save(row)"
          >
            <span v-if="row.saving"><T>保存中…</T></span>
            <span v-else><T>保存</T></span>
          </button>
          <button type="button" class="ai-btn" :disabled="row.saving || !row.edited" @click="revert(row)">
            <T>还原内置</T>
          </button>
        </div>
      </li>
    </ul>

    <p v-if="!loading && !rows.length" class="ai-empty"><T>没有匹配的文案。</T></p>

    <div v-if="hasMore" class="ai-more">
      <button type="button" class="ai-btn" :disabled="loading" @click="load(false)">
        <span v-if="loading"><T>加载中…</T></span>
        <span v-else><T>加载更多</T>（{{ rows.length }} / {{ total }}）</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.ai {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.ai-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr));
  gap: 0.6rem;
}
.ai-stat {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.6rem 0.8rem;
  background: #f6f9fc;
  border: 1px solid #e8eef5;
  border-radius: 14px;
}
.ai-stat--wide {
  grid-column: span 2;
  justify-content: center;
}
.ai-stat__n {
  font-size: 1.15rem;
  font-weight: 700;
  color: #22384f;
}
.ai-stat__k {
  font-size: 0.68rem;
  color: #7b8998;
  letter-spacing: 0.04em;
}
.ai-bar {
  height: 8px;
  border-radius: 99px;
  background: #e4ecf4;
  overflow: hidden;
}
.ai-bar i {
  display: block;
  height: 100%;
  border-radius: 99px;
  background: linear-gradient(90deg, #58cc02, #8fe05a);
  transition: width 0.3s ease;
}

.ai-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
}

.ai-input,
.ai-select,
.ai-textarea {
  padding: 0.42rem 0.7rem;
  border: 2px solid #dfe6ee;
  border-radius: 12px;
  background: #fff;
  color: #33465c;
  font-size: 0.78rem;
  font-family: inherit;
}
.ai-input {
  flex: 1 1 14rem;
  min-width: 0;
}
/* 这两个是给横向筛选栏写的 flex:1 —— 放进纵向 .ai-field 后会沿**高度**方向
   长成一大块（后台输入框曾经被撑到 180px 高）。在字段里必须锁回内容高度。 */
.ai-field .ai-input,
.ai-field .ai-textarea {
  flex: none;
  width: 100%;
}
.ai-field .ai-input {
  height: 2.35rem;
}
.ai-field .ai-textarea {
  height: 3.4rem;
  min-height: 0;
}
.ai-input:focus,
.ai-select:focus,
.ai-textarea:focus {
  outline: none;
  border-color: #b6ea86;
}
.ai-textarea {
  resize: vertical;
  min-height: 2.6rem;
  line-height: 1.5;
}
/* 蒙文输入框：只放开字体，不竖排 —— 打字/粘贴还是横着顺手，
   竖排交给右边的预览 */
.ai-textarea {
  font-family: var(--font-mn, "Mongolian Baiti", sans-serif);
}

.ai-btn {
  padding: 0.42rem 0.85rem;
  border: 2px solid #dfe6ee;
  border-radius: 12px;
  background: #fff;
  color: #4b5b6b;
  font-size: 0.78rem;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, transform 0.08s ease;
}
.ai-btn:hover:not(:disabled) {
  border-color: #c9d6e3;
  background: #f6f9fc;
}
.ai-btn:active:not(:disabled) {
  transform: translateY(2px);
}
.ai-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.ai-btn--primary {
  background: #58cc02;
  border-color: #58cc02;
  color: #fff;
  box-shadow: 0 2px 0 #46a302;
}
.ai-btn--primary:hover:not(:disabled) {
  background: #63d90a;
  border-color: #63d90a;
}

.ai-hint,
.ai-empty {
  margin: 0;
  font-size: 0.72rem;
  color: #8394a6;
  line-height: 1.6;
}
.ai-error {
  margin: 0;
  padding: 0.5rem 0.7rem;
  border-radius: 10px;
  background: #fdf3f2;
  color: #b3261e;
  font-size: 0.75rem;
}

.ai-list {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.ai-row {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding: 0.7rem 0.8rem;
  background: #fff;
  border: 1px solid #e8eef5;
  border-radius: 14px;
}
.ai-row.is-dirty {
  border-color: #cbe9a8;
  box-shadow: 0 0 0 3px rgb(88 204 2 / 0.08);
}
.ai-row__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.6rem;
}
.ai-row__src {
  font-size: 0.82rem;
  color: #22384f;
  font-weight: 600;
  line-height: 1.45;
  word-break: break-word;
}
.ai-row__meta {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  flex: none;
}
.ai-tag {
  font-style: normal;
  font-size: 0.62rem;
  padding: 0.05rem 0.4rem;
  border-radius: 99px;
  background: #eef4fa;
  color: #6c7d90;
  white-space: nowrap;
}
.ai-tag--edited {
  background: #eaf7dc;
  color: #3f7a10;
}

.ai-row__grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 9.5rem;
  gap: 0.5rem;
  align-items: start;
}
.ai-field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 0;
}
.ai-field__k {
  font-size: 0.62rem;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: #93a2b3;
}

.ai-prev {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 0;
}
/* 预览盒：固定高度 + 横向滚动。
   竖排文字在固定高度里会自动换列，所以长句也不会把行撑高。 */
.ai-prev__box {
  height: 5.2rem;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 0.3rem;
  border-radius: 10px;
  background: #f7fafc;
  border: 1px dashed #dbe4ee;
  overflow: hidden;
  color: #23384d;
}
.ai-prev__box :deep(.mn-run) {
  max-height: 100%;
  font-size: 1rem;
  line-height: 1.05;
}
.ai-prev__empty {
  display: block;
  font-size: 0.66rem;
  color: #a8b4c0;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
}

.ai-row__acts {
  display: flex;
  gap: 0.4rem;
  justify-content: flex-end;
}

.ai-more {
  display: flex;
  justify-content: center;
  padding: 0.3rem 0 0.6rem;
}

@media (max-width: 760px) {
  .ai-row__grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .ai-stat--wide {
    grid-column: auto;
  }
  .ai-prev__box {
    height: 4.4rem;
  }
}
</style>
