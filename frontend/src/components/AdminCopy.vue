<script setup lang="ts">
/**
 * 后台「文案投稿」板块（P4.29）
 *
 * 一稿一卡：谁交的、什么时候、多少条、他自己写的说明；展开看逐条对照
 * （中文原文 / 现在的蒙文 → 他改成的蒙文），一眼就能判断要不要采纳。
 *
 * 两个刻意的设计：
 *   1. **采纳 = 立刻上线**（整份、一个事务）。所以按钮前有二次确认 ——
 *      这一下点下去，全站蒙文就变了，没有"草稿态"兜底。
 *   2. 驳回必须写理由：投稿的人下次进来能看到，否则他不知道为什么没过，
 *      只会原样再交一遍。
 */
import { computed, onMounted, ref } from 'vue'
import { ApiError } from '@/api/client'
import {
  adminCopySubmissions,
  adminDecideCopy,
  type CopyStatus,
  type CopySubmission,
} from '@/api/copy'
import MnText from '@/components/MnText.vue'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'

const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()

const i18n = useI18nStore()
const { t } = i18n

const STATUS_LABEL: Record<CopyStatus, string> = {
  pending: '待审',
  approved: '已采纳',
  rejected: '未通过',
}

const rows = ref<CopySubmission[]>([])
const counts = ref<Record<CopyStatus, number>>({ pending: 0, approved: 0, rejected: 0 })
const status = ref<CopyStatus | 'all'>('pending')
const loading = ref(false)
const error = ref('')
const open = ref<Record<number, boolean>>({})

/** 正在处理的稿子：approving / rejecting 都只允许一条同时进行 */
const busy = ref<number | null>(null)
const rejectId = ref<number | null>(null)
const rejectNote = ref('')

function fail(err: unknown, fallback: string) {
  const msg = err instanceof ApiError ? err.message : fallback
  error.value = msg
  emit('toast', 'err', msg)
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const res = await adminCopySubmissions(status.value)
    rows.value = res.items
    counts.value = res.counts
  } catch (err) {
    fail(err, t('拉取文案投稿失败'))
  } finally {
    loading.value = false
  }
}

onMounted(() => void load())

function switchTo(next: CopyStatus | 'all') {
  if (status.value === next) return
  status.value = next
  open.value = {}
  rejectId.value = null
  void load()
}

const totalPending = computed(() => counts.value.pending ?? 0)

async function approve(row: CopySubmission) {
  if (busy.value) return
  const ok = window.confirm(
    `${t('采纳这份投稿？')}\n${t('共 {n} 条，采纳后会立刻写进线上文案（全站生效）。', { n: row.count })}`
  )
  if (!ok) return
  busy.value = row.id
  try {
    const res = await adminDecideCopy(row.id, 'approve')
    emit('toast', 'ok', t('已采纳 {n} 条，线上文案已更新', { n: res.applied ?? row.count }))
    // 文案表变了：清掉前端的 5 分钟缓存，切回前台就是新文案
    void i18n.load(true)
    await load()
  } catch (err) {
    fail(err, t('采纳失败'))
  } finally {
    busy.value = null
  }
}

function startReject(row: CopySubmission) {
  rejectId.value = row.id
  rejectNote.value = ''
}

async function confirmReject(row: CopySubmission) {
  if (busy.value) return
  const note = rejectNote.value.trim()
  if (!note) {
    emit('toast', 'warn', t('写一句没通过的原因，交稿的人能看到'))
    return
  }
  busy.value = row.id
  try {
    await adminDecideCopy(row.id, 'reject', note)
    emit('toast', 'ok', t('已驳回'))
    rejectId.value = null
    await load()
  } catch (err) {
    fail(err, t('驳回失败'))
  } finally {
    busy.value = null
  }
}

function fmtDateTime(iso: string | null) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const TABS: { key: CopyStatus | 'all'; label: string }[] = [
  { key: 'pending', label: '待审' },
  { key: 'approved', label: '已采纳' },
  { key: 'rejected', label: '未通过' },
  { key: 'all', label: '全部' },
]

function tabCount(key: CopyStatus | 'all') {
  if (key === 'all') return counts.value.pending + counts.value.approved + counts.value.rejected
  return counts.value[key] ?? 0
}
</script>

<template>
  <div class="ac">
    <div class="ac-tabs">
      <button
        v-for="tab in TABS"
        :key="tab.key"
        type="button"
        class="ac-tab"
        :class="{ 'is-active': status === tab.key }"
        @click="switchTo(tab.key)"
      >
        <T :k="tab.label" />
        <i class="ac-tab__n">{{ tabCount(tab.key) }}</i>
      </button>
      <button type="button" class="ac-btn ac-btn--ghost" :disabled="loading" @click="load">
        <T>刷新</T>
      </button>
    </div>

    <p class="ac-hint">
      <T>收到的是"哪一条原文改成了什么"的对照。采纳会立刻写进线上文案（整份、一次性），驳回必须写原因。</T>
      <template v-if="totalPending">
        · <T>待审</T> {{ totalPending }}
      </template>
    </p>

    <p v-if="error" class="ac-error">{{ error }}</p>
    <p v-if="loading && !rows.length" class="ac-hint"><T>加载中…</T></p>
    <p v-else-if="!loading && !rows.length" class="ac-hint"><T>这里还没有投稿。</T></p>

    <ul class="ac-list">
      <li v-for="row in rows" :key="row.id" class="ac-card">
        <div class="ac-card__head">
          <div class="ac-card__who">
            <span class="ac-card__name">{{ row.author?.username || '已注销用户' }}</span>
            <span class="ac-card__time">{{ fmtDateTime(row.createdAt) }}</span>
          </div>
          <div class="ac-card__meta">
            <i class="ac-tag" :class="'ac-tag--' + row.status">{{ t(STATUS_LABEL[row.status]) }}</i>
            <span class="ac-card__n">{{ row.count }} 条</span>
          </div>
        </div>

        <p v-if="row.note" class="ac-card__note">{{ row.note }}</p>
        <p v-if="row.status === 'rejected' && row.reviewNote" class="ac-card__note ac-card__note--bad">
          <T>驳回理由</T>：{{ row.reviewNote }}
        </p>

        <button type="button" class="ac-more" @click="open[row.id] = !open[row.id]">
          {{ t(open[row.id] ? '收起对照' : '展开对照') }}（{{ row.count }}）
        </button>

        <ul v-if="open[row.id]" class="ac-items">
          <li v-for="(it, idx) in row.items" :key="idx" class="ac-item">
            <div class="ac-item__head">
              <span class="ac-item__zh">{{ it.zh }}</span>
              <i class="ac-tag">{{ it.kind === 'slot' ? '页面大字' : it.area }}</i>
            </div>
            <div class="ac-item__grid">
              <div class="ac-item__col">
                <span class="ac-item__k"><T>现在</T></span>
                <div class="ac-item__box">
                  <MnText v-if="it.from" :text="it.from" />
                  <span v-else class="ac-item__empty"><T>（空）</T></span>
                </div>
              </div>
              <div class="ac-item__col">
                <span class="ac-item__k"><T>改成</T></span>
                <div class="ac-item__box ac-item__box--new">
                  <MnText :text="it.to" />
                </div>
              </div>
            </div>
          </li>
        </ul>

        <div v-if="row.status === 'pending'" class="ac-card__acts">
          <template v-if="rejectId === row.id">
            <input
              v-model="rejectNote"
              class="ac-input"
              :placeholder="t('写一句没通过的原因（对方能看到）')"
            />
            <button type="button" class="ac-btn" @click="rejectId = null"><T>取消</T></button>
            <button type="button" class="ac-btn ac-btn--bad" :disabled="busy === row.id" @click="confirmReject(row)">
              <T>确认驳回</T>
            </button>
          </template>
          <template v-else>
            <button type="button" class="ac-btn" @click="startReject(row)"><T>驳回</T></button>
            <button
              type="button"
              class="ac-btn ac-btn--primary"
              :disabled="busy === row.id"
              @click="approve(row)"
            >
              <span v-if="busy === row.id"><T>处理中…</T></span>
              <span v-else><T>采纳并上线</T></span>
            </button>
          </template>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.ac {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.ac-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  align-items: center;
}
.ac-tab {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.36rem 0.75rem;
  border: 2px solid #e2ebf3;
  border-radius: 99px;
  background: #fff;
  font-size: 0.76rem;
  color: #4b5b6b;
  cursor: pointer;
}
.ac-tab.is-active {
  background: #eaf7dc;
  border-color: #cbe9a8;
  color: #35620d;
  font-weight: 700;
}
.ac-tab__n {
  font-style: normal;
  font-size: 0.66rem;
  color: #8b9cad;
  font-variant-numeric: tabular-nums;
}

.ac-hint,
.ac-error {
  margin: 0;
  font-size: 0.72rem;
  line-height: 1.6;
  color: #8394a6;
}
.ac-error {
  padding: 0.5rem 0.7rem;
  border-radius: 10px;
  background: #fdf3f2;
  color: #b3261e;
}

.ac-list {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.ac-card {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding: 0.7rem 0.8rem;
  background: #fff;
  border: 1px solid #e8eef5;
  border-radius: 14px;
}
.ac-card__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.6rem;
}
.ac-card__who {
  display: flex;
  align-items: baseline;
  gap: 0.45rem;
  min-width: 0;
}
.ac-card__name {
  font-size: 0.82rem;
  font-weight: 700;
  color: #22384f;
}
.ac-card__time {
  font-size: 0.68rem;
  color: #93a4b4;
  font-variant-numeric: tabular-nums;
}
.ac-card__meta {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  flex: none;
}
.ac-card__n {
  font-size: 0.7rem;
  color: #6b8095;
}
.ac-card__note {
  margin: 0;
  padding: 0.45rem 0.6rem;
  border-radius: 10px;
  background: #f6f9fc;
  font-size: 0.74rem;
  line-height: 1.6;
  color: #4b5b6b;
  white-space: pre-wrap;
}
.ac-card__note--bad {
  background: #fdf3f2;
  color: #b3261e;
}

.ac-more {
  align-self: flex-start;
  padding: 0.2rem 0.5rem;
  border: 1px dashed #dbe4ee;
  border-radius: 8px;
  background: #fff;
  font-size: 0.68rem;
  color: #6b8095;
  cursor: pointer;
}

.ac-items {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.ac-item {
  padding: 0.5rem 0.6rem;
  border: 1px solid #eef3f8;
  border-radius: 12px;
  background: #fbfdff;
}
.ac-item__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.35rem;
}
.ac-item__zh {
  font-size: 0.76rem;
  font-weight: 600;
  color: #22384f;
  word-break: break-word;
}
.ac-item__grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 0.5rem;
}
.ac-item__col {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  min-width: 0;
}
.ac-item__k {
  font-size: 0.6rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #93a2b3;
}
.ac-item__box {
  height: 5rem;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 0.25rem;
  border: 1px dashed #dbe4ee;
  border-radius: 10px;
  background: #fff;
  overflow: auto;
  color: #22384f;
}
.ac-item__box--new {
  border-style: solid;
  border-color: #cbe9a8;
  background: #fbfef7;
}
.ac-item__box :deep(.mn-run) {
  font-size: 0.95rem;
  line-height: 1.05;
}
.ac-item__empty {
  align-self: center;
  font-size: 0.68rem;
  color: #aab6c2;
}

.ac-card__acts {
  display: flex;
  justify-content: flex-end;
  gap: 0.4rem;
  align-items: center;
}
.ac-input {
  flex: 1;
  min-width: 0;
  padding: 0.4rem 0.65rem;
  border: 2px solid #e2ebf3;
  border-radius: 10px;
  font-size: 0.74rem;
  font-family: inherit;
}
.ac-input:focus {
  outline: none;
  border-color: #b6ea86;
}

.ac-btn {
  padding: 0.38rem 0.8rem;
  border: 2px solid #e2ebf3;
  border-radius: 10px;
  background: #fff;
  font-size: 0.74rem;
  color: #4b5b6b;
  cursor: pointer;
  white-space: nowrap;
}
.ac-btn:hover:not(:disabled) {
  border-color: #c9d6e3;
  background: #f6f9fc;
}
.ac-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.ac-btn--ghost {
  border-color: transparent;
  background: transparent;
  margin-left: auto;
}
.ac-btn--primary {
  background: #58cc02;
  border-color: #58cc02;
  color: #fff;
  font-weight: 700;
  box-shadow: 0 2px 0 #46a302;
}
.ac-btn--primary:hover:not(:disabled) {
  background: #63d90a;
  border-color: #63d90a;
}
.ac-btn--bad {
  border-color: #f0c9c4;
  color: #b3261e;
}

.ac-tag {
  font-style: normal;
  font-size: 0.62rem;
  padding: 0.03rem 0.38rem;
  border-radius: 99px;
  background: #eef4fa;
  color: #6c7d90;
  white-space: nowrap;
}
.ac-tag--pending {
  background: #fff6e5;
  color: #9a6a00;
}
.ac-tag--approved {
  background: #eaf7dc;
  color: #3f7a10;
}
.ac-tag--rejected {
  background: #fdf3f2;
  color: #b3261e;
}

@media (max-width: 760px) {
  .ac-item__grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .ac-card__acts {
    flex-wrap: wrap;
  }
}
</style>
