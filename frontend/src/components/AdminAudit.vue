<script setup lang="ts">
/**
 * 后台「日志与存档」板块（P4.28）。
 *
 * 左边一栏是操作日志（谁 / 何时 / 做了什么 / 从哪来 / 访问哪个地址端口 / 什么客户端），
 * 右边一栏是投稿存档（提交原文 + 审核记录，单独存档、只追加）。
 *
 * 两个刻意做进去的东西：
 *   · 「校验日志链」按钮：哈希链跑一遍，一旦有人在库文件层面改过一行，这里会直接
 *     指出是哪一条 id —— 不是"看起来没事"，而是能证明没事；
 *   · 导出 JSONL：出事时要把日志交给别人看，导出一份带哈希的原始记录最省事。
 */
import { computed, onMounted, ref } from 'vue'
import { ApiError } from '@/api/client'
import {
  downloadAuditLogs,
  fetchAuditStats,
  fetchAuditLogs,
  fetchSubmission,
  fetchSubmissions,
  purgeAuditLogs,
  verifyAuditChain,
  type AuditLogItem,
  type AuditStats,
  type AuditVerify,
  type SubmissionDetail,
  type SubmissionItem,
} from '@/api/audit'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'

const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()
const { t } = useI18nStore()

/** 操作类型 → 中文；没收录的（新增接口）直接显示原始 code，不至于查不到 */
const ACTION_LABEL: Record<string, string> = {
  'post.auth.login': '登录',
  'post.auth.register': '注册',
  'post.auth.logout': '退出登录',
  'post.auth.password': '修改密码',
  'post.auth.recover': '密保找回',
  'post.auth.reset-password': '重设密码',
  'post.wordbooks.publish': '投稿（词本）',
  'post.wordbooks': '新建词本',
  'delete.wordbooks': '删除词本',
  'post.grammar.books.publish': '投稿（语法册）',
  'post.admin.reviews': '审核处理',
  'post.feedback': '提交反馈',
  'post.admin.feedback.reply': '答复反馈',
  'post.admin.feedback.status': '改反馈状态',
  'patch.support': '修改支持页',
  'post.support.thanks': '添加鸣谢',
  'post.admin.vip.grant': '开通会员',
  'post.admin.vip.revoke': '收回会员',
  'post.admin.vip.codes': '生成兑换码',
  'post.admin.notebooks.unpublish': '撤下公开笔记本',
  'delete.admin.notebooks': '删除笔记本',
  'post.study.review': '提交复习',
  'post.study.time': '上报学习时长',
  'post.admin.audit.purge': '清理过期日志',
  'get.admin.audit.logs': '查看日志',
  'get.admin.audit.stats': '查看日志概览',
  'get.admin.audit.verify': '校验日志链',
  'get.admin.audit.export': '导出日志',
  'get.admin.audit.submissions': '查看投稿存档',
}

const actionLabel = (code: string) => t(ACTION_LABEL[code] ?? code)

const tab = ref<'logs' | 'subs'>('logs')
const loading = ref(false)
const stats = ref<AuditStats | null>(null)
const verify = ref<AuditVerify | null>(null)
const verifying = ref(false)

/* ── 日志 ── */
const logs = ref<AuditLogItem[]>([])
const logTotal = ref(0)
const offset = ref(0)
const PAGE = 50
const f = ref({ user: '', action: '', ip: '', from: '', to: '', status: '' })

/* ── 投稿存档 ── */
const subs = ref<SubmissionItem[]>([])
const subTotal = ref(0)
const subPage = ref(0)
const subKind = ref('')
const subQuery = ref('')
const detail = ref<SubmissionDetail | null>(null)
const detailLoading = ref(false)

const pages = computed(() => Math.max(1, Math.ceil(logTotal.value / PAGE)))
const subPages = computed(() => Math.max(1, Math.ceil(subTotal.value / PAGE)))
const pageNo = computed(() => Math.floor(offset.value / PAGE) + 1)
const subPageNo = computed(() => Math.floor(subPage.value / PAGE) + 1)

const fmt = (iso: string | null) => {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

const statusTone = (s: number) => (s < 300 ? 'ok' : s < 400 ? 'warn' : 'bad')

function fail(err: unknown, fallback: string) {
  const msg = err instanceof ApiError ? err.message : fallback
  emit('toast', 'err', msg)
}

async function loadStats() {
  try {
    stats.value = await fetchAuditStats()
  } catch (err) {
    fail(err, t('加载概览失败'))
  }
}

async function loadLogs(nextOffset = offset.value) {
  loading.value = true
  try {
    const res = await fetchAuditLogs({ ...f.value, limit: PAGE, offset: nextOffset })
    logs.value = res.items
    logTotal.value = res.total
    offset.value = nextOffset
  } catch (err) {
    fail(err, t('加载日志失败'))
  } finally {
    loading.value = false
  }
}

async function loadSubs(nextOffset = subPage.value) {
  loading.value = true
  try {
    const res = await fetchSubmissions({
      kind: subKind.value,
      q: subQuery.value.trim(),
      limit: PAGE,
      offset: nextOffset,
    })
    subs.value = res.items
    subTotal.value = res.total
    subPage.value = nextOffset
  } catch (err) {
    fail(err, t('加载投稿存档失败'))
  } finally {
    loading.value = false
  }
}

function search() {
  void loadLogs(0)
}

function resetFilters() {
  f.value = { user: '', action: '', ip: '', from: '', to: '', status: '' }
  void loadLogs(0)
}

/** datetime-local 给的是本地时间，转成 ISO 再发给后端（库里存的是 UTC） */
function isoOf(local: string): string | undefined {
  if (!local) return undefined
  const d = new Date(local)
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
}

function queryForApi() {
  return { ...f.value, from: isoOf(f.value.from), to: isoOf(f.value.to) }
}

async function searchWithTime() {
  loading.value = true
  try {
    const res = await fetchAuditLogs({ ...queryForApi(), limit: PAGE, offset: 0 })
    logs.value = res.items
    logTotal.value = res.total
    offset.value = 0
  } catch (err) {
    fail(err, t('加载日志失败'))
  } finally {
    loading.value = false
  }
}

async function runVerify() {
  verifying.value = true
  try {
    verify.value = await verifyAuditChain()
    if (verify.value.ok) emit('toast', 'ok', t('日志链完整：已校验 {n} 条', { n: verify.value.checked }))
    else emit('toast', 'err', t('日志链发现异常，断点在 #{n}', { n: verify.value.broken?.id ?? '' }))
  } catch (err) {
    fail(err, t('校验失败'))
  } finally {
    verifying.value = false
  }
}

async function exportLogs() {
  try {
    await downloadAuditLogs(queryForApi())
    emit('toast', 'ok', t('已导出 JSONL'))
  } catch (err) {
    fail(err, t('导出失败'))
  }
}

async function purge() {
  const raw = window.prompt(t('清理早于多少个月前的日志？（下限 6，不可恢复）'), '6')
  if (!raw) return
  const months = Number(raw)
  if (!Number.isFinite(months) || months < 6) {
    emit('toast', 'warn', t('留存期不能少于 6 个月'))
    return
  }
  if (!window.confirm(t('确认删除 {n} 个月之前的日志？投稿存档不会被删除。', { n: months }))) return
  try {
    const r = await purgeAuditLogs(months, '后台手动清理')
    emit('toast', 'ok', t('已清理 {n} 条（早于 {d}）', { n: r.deleted, d: r.cutoff.slice(0, 10) }))
    await Promise.all([loadStats(), loadLogs(0)])
  } catch (err) {
    fail(err, t('清理失败'))
  }
}

async function openSub(id: number) {
  detailLoading.value = true
  detail.value = null
  try {
    detail.value = await fetchSubmission(id)
  } catch (err) {
    fail(err, t('加载存档失败'))
  } finally {
    detailLoading.value = false
  }
}

function switchTab(next: 'logs' | 'subs') {
  tab.value = next
  if (next === 'subs' && subs.value.length === 0) void loadSubs(0)
}

onMounted(async () => {
  await Promise.all([loadStats(), loadLogs(0)])
})
</script>

<template>
  <div class="aud">
    <!-- 概览 -->
    <div v-if="stats" class="aud-stats">
      <div class="aud-stat">
        <span class="aud-stat__k"><T>日志总条数</T></span>
        <strong class="aud-stat__v">{{ stats.total.toLocaleString('zh-CN') }}</strong>
        <span class="aud-stat__sub"><T>最早</T> {{ fmt(stats.oldest) }}</span>
      </div>
      <div class="aud-stat">
        <span class="aud-stat__k"><T>最近 24 小时</T></span>
        <strong class="aud-stat__v">{{ stats.last24h.toLocaleString('zh-CN') }}</strong>
        <span class="aud-stat__sub"><T>活跃账号</T> {{ stats.activeUsers24h }}</span>
      </div>
      <div class="aud-stat">
        <span class="aud-stat__k"><T>投稿存档</T></span>
        <strong class="aud-stat__v">{{ stats.submissions.toLocaleString('zh-CN') }}</strong>
        <span class="aud-stat__sub"><T>审核记录</T> {{ stats.reviews }}</span>
      </div>
      <div class="aud-stat">
        <span class="aud-stat__k"><T>留存策略</T></span>
        <strong class="aud-stat__v">≥ {{ stats.retentionMonths }} <T>个月</T></strong>
        <span class="aud-stat__sub">
          <template v-if="stats.lastPurge">
            <T>上次清理</T> {{ fmt(stats.lastPurge.ts) }}（{{ stats.lastPurge.deleted }} <T>条</T>）
          </template>
          <template v-else><T>尚未清理过</T></template>
        </span>
      </div>
    </div>

    <!-- 链校验 -->
    <div class="aud-chain" :class="{ 'is-bad': verify && !verify.ok, 'is-ok': verify?.ok }">
      <div class="aud-chain__text">
        <strong><T>日志完整性</T></strong>
        <span v-if="!verify" class="aud-chain__hint">
          <T>每条日志带 SHA-256 链式哈希；校验能发现任何被改动或删除的行。</T>
        </span>
        <span v-else-if="verify.ok" class="aud-chain__hint">
          <T>链完整：已校验</T> {{ verify.checked }} <T>条，链尾</T>
          <code>{{ verify.tailHash?.slice(0, 16) }}…</code>
        </span>
        <span v-else class="aud-chain__hint">
          <T>发现异常：第</T> #{{ verify.broken?.id }} <T>条与链不符（时间</T>
          {{ fmt(verify.broken?.ts ?? null) }}<T>），请立即核查数据库文件。</T>
        </span>
      </div>
      <div class="aud-chain__acts">
        <button type="button" class="aud-btn aud-btn--primary" :disabled="verifying" @click="runVerify">
          {{ t(verifying ? '校验中…' : '校验日志链') }}
        </button>
        <button type="button" class="aud-btn" @click="exportLogs"><T>导出 JSONL</T></button>
        <button type="button" class="aud-btn aud-btn--danger" @click="purge"><T>清理过期…</T></button>
      </div>
    </div>

    <!-- 子页签 -->
    <div class="aud-tabs">
      <button type="button" :class="{ 'is-on': tab === 'logs' }" @click="switchTab('logs')">
        <T>操作日志</T>
      </button>
      <button type="button" :class="{ 'is-on': tab === 'subs' }" @click="switchTab('subs')">
        <T>投稿存档</T>
      </button>
    </div>

    <!-- ① 操作日志 -->
    <template v-if="tab === 'logs'">
      <div class="aud-filters">
        <input v-model="f.user" class="aud-input" :placeholder="t('账号 / 用户 ID')" @keyup.enter="search" />
        <input v-model="f.action" class="aud-input" :placeholder="t('操作类型，如 auth.login')" @keyup.enter="search" />
        <input v-model="f.ip" class="aud-input" :placeholder="t('源 IP')" @keyup.enter="search" />
        <select v-model="f.status" class="aud-select" @change="search">
          <option value=""><T>全部状态</T></option>
          <option value="200">200</option>
          <option value="401">401</option>
          <option value="403">403</option>
          <option value="404">404</option>
          <option value="500">500</option>
        </select>
        <label class="aud-time">
          <span><T>从</T></span>
          <input v-model="f.from" class="aud-input" type="datetime-local" />
        </label>
        <label class="aud-time">
          <span><T>到</T></span>
          <input v-model="f.to" class="aud-input" type="datetime-local" />
        </label>
        <button type="button" class="aud-btn aud-btn--primary" @click="searchWithTime"><T>查询</T></button>
        <button type="button" class="aud-btn" @click="resetFilters"><T>重置</T></button>
      </div>

      <div class="aud-tablewrap">
        <table class="aud-table">
          <thead>
            <tr>
              <th><T>时间</T></th>
              <th><T>账号</T></th>
              <th><T>操作</T></th>
              <th><T>状态</T></th>
              <th><T>源 IP : 端口</T></th>
              <th><T>目标地址</T></th>
              <th><T>客户端</T></th>
              <th class="is-num"><T>耗时</T></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in logs" :key="row.id">
              <td class="aud-ts">{{ fmt(row.ts) }}</td>
              <td>{{ row.username ?? '—' }}</td>
              <td>
                <span class="aud-act">{{ actionLabel(row.action) }}</span>
                <span class="aud-code">{{ row.action }}</span>
              </td>
              <td><span class="aud-badge" :class="'aud-badge--' + statusTone(row.status)">{{ row.status }}</span></td>
              <td class="aud-mono">{{ row.ip }}<span v-if="row.port">:{{ row.port }}</span></td>
              <td class="aud-path" :title="row.path + (row.query || '')">
                {{ row.method }} {{ row.path }}
                <span v-if="row.query" class="aud-query">{{ row.query }}</span>
              </td>
              <td class="aud-ua" :title="row.client ?? ''">{{ row.client ?? '—' }}</td>
              <td class="is-num">{{ row.ms ?? '—' }}<span v-if="row.ms != null" class="aud-unit">ms</span></td>
            </tr>
            <tr v-if="!logs.length && !loading">
              <td colspan="8" class="aud-empty"><T>没有符合条件的日志</T></td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="aud-pager">
        <button type="button" class="aud-btn" :disabled="offset === 0 || loading" @click="loadLogs(Math.max(0, offset - PAGE))">
          <T>上一页</T>
        </button>
        <span class="aud-pager__info">{{ pageNo }} / {{ pages }} · <T>共</T> {{ logTotal.toLocaleString('zh-CN') }} <T>条</T></span>
        <button
          type="button"
          class="aud-btn"
          :disabled="offset + PAGE >= logTotal || loading"
          @click="loadLogs(offset + PAGE)"
        >
          <T>下一页</T>
        </button>
      </div>
    </template>

    <!-- ② 投稿存档 -->
    <template v-else>
      <div class="aud-filters">
        <select v-model="subKind" class="aud-select" @change="loadSubs(0)">
          <option value=""><T>全部类型</T></option>
          <option value="wordbook"><T>单词本</T></option>
          <option value="grammar"><T>语法册</T></option>
        </select>
        <input v-model="subQuery" class="aud-input" :placeholder="t('按标题或作者搜索')" @keyup.enter="loadSubs(0)" />
        <button type="button" class="aud-btn aud-btn--primary" @click="loadSubs(0)"><T>查询</T></button>
      </div>

      <div class="aud-tablewrap">
        <table class="aud-table">
          <thead>
            <tr>
              <th>#</th>
              <th><T>类型</T></th>
              <th><T>标题</T></th>
              <th><T>作者</T></th>
              <th><T>提交时间</T></th>
              <th><T>来源</T></th>
              <th><T>最近审核</T></th>
              <th><T>操作</T></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in subs" :key="row.id">
              <td>{{ row.id }}</td>
              <td>{{ row.kind === 'grammar' ? '语法册' : '词本' }}</td>
              <td class="aud-path" :title="row.title ?? ''">{{ row.title || '—' }}</td>
              <td>{{ row.username || '—' }}</td>
              <td class="aud-ts">{{ fmt(row.submitted_at) }}</td>
              <td class="aud-mono">{{ row.ip }}<span v-if="row.port">:{{ row.port }}</span></td>
              <td>
                <template v-if="row.decision">
                  <span class="aud-badge" :class="row.decision === 'approve' ? 'aud-badge--ok' : 'aud-badge--bad'">
                    {{ row.decision === 'approve' ? '通过' : row.decision === 'reject' ? '拒绝' : '下架' }}
                  </span>
                  <span class="aud-sub">{{ row.reviewer }} · {{ fmt(row.decided_at) }}</span>
                </template>
                <span v-else class="aud-sub"><T>待审核</T></span>
              </td>
              <td>
                <button type="button" class="aud-btn aud-btn--small" @click="openSub(row.id)"><T>查看原文</T></button>
              </td>
            </tr>
            <tr v-if="!subs.length && !loading">
              <td colspan="8" class="aud-empty"><T>还没有投稿存档</T></td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="aud-pager">
        <button type="button" class="aud-btn" :disabled="subPage === 0 || loading" @click="loadSubs(Math.max(0, subPage - PAGE))">
          <T>上一页</T>
        </button>
        <span class="aud-pager__info">{{ subPageNo }} / {{ subPages }} · <T>共</T> {{ subTotal }} <T>份</T></span>
        <button
          type="button"
          class="aud-btn"
          :disabled="subPage + PAGE >= subTotal || loading"
          @click="loadSubs(subPage + PAGE)"
        >
          <T>下一页</T>
        </button>
      </div>

      <!-- 存档详情 -->
      <div v-if="detailLoading" class="aud-detail aud-empty"><T>加载中…</T></div>
      <div v-else-if="detail" class="aud-detail">
        <header class="aud-detail__head">
          <h3>#{{ detail.archive.id }} {{ detail.archive.title || '—' }}</h3>
          <span class="aud-badge" :class="detail.archive.intact ? 'aud-badge--ok' : 'aud-badge--bad'">
            {{ detail.archive.intact ? '原文哈希一致' : '原文哈希不一致' }}
          </span>
          <button type="button" class="aud-btn aud-btn--small" @click="detail = null"><T>收起</T></button>
        </header>

        <ul class="aud-meta">
          <li><span><T>类型</T></span>{{ detail.archive.kind }}</li>
          <li><span><T>作者</T></span>{{ detail.archive.username || '—' }}</li>
          <li><span><T>提交时间</T></span>{{ fmt(detail.archive.submittedAt) }}</li>
          <li><span><T>来源</T></span>{{ detail.archive.ip }}:{{ detail.archive.port }} ({{ detail.archive.host }})</li>
          <li class="is-wide"><span><T>客户端</T></span>{{ detail.archive.client || '—' }}</li>
          <li class="is-wide"><span>sha256</span><code>{{ detail.archive.payloadHash }}</code></li>
        </ul>

        <p class="aud-detail__sub">
          <T>投稿原文</T> · {{ detail.payload?.entryCount ?? 0 }} <T>条</T>
          <span v-if="detail.payload?.publicDescription" class="aud-sub">｜{{ detail.payload.publicDescription }}</span>
        </p>
        <div class="aud-tablewrap">
          <table class="aud-table">
            <thead>
              <tr>
                <th>#</th>
                <th><T>词形 / 标题</T></th>
                <th><T>释义 / 摘要</T></th>
                <th><T>笔记 / 正文</T></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(e, i) in detail.payload?.entries ?? []" :key="i">
                <td>{{ i + 1 }}</td>
                <td class="aud-mono">{{ e.text ?? e.title ?? '—' }}</td>
                <td>{{ e.meaning ?? e.summary ?? '—' }}</td>
                <td class="aud-path">{{ e.note ?? e.body ?? '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <p class="aud-detail__sub"><T>审核记录</T></p>
        <ul class="aud-reviews">
          <li v-for="r in detail.reviews" :key="r.id">
            <span class="aud-badge" :class="r.decision === 'approve' ? 'aud-badge--ok' : 'aud-badge--bad'">
              {{ r.decision === 'approve' ? '通过' : r.decision === 'reject' ? '拒绝' : '下架' }}
            </span>
            <strong>{{ r.reviewer || '—' }}</strong>
            <span class="aud-sub">{{ fmt(r.decidedAt) }} · {{ r.ip }}:{{ r.port }}</span>
            <span v-if="r.note" class="aud-note">{{ r.note }}</span>
          </li>
          <li v-if="!detail.reviews.length" class="aud-sub"><T>还没有审核记录</T></li>
        </ul>
      </div>
    </template>
  </div>
</template>

<style scoped>
.aud {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  color: #22303c;
}

/* 概览卡 */
.aud-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr));
  gap: 0.6rem;
}
.aud-stat {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.65rem 0.8rem;
  background: #f6f9fc;
  border: 1px solid #e8eef5;
  border-radius: 14px;
}
.aud-stat__k {
  font-size: 0.72rem;
  color: #6b7c8c;
}
.aud-stat__v {
  font-size: 1.15rem;
  font-weight: 700;
  color: #14324a;
}
.aud-stat__sub {
  font-size: 0.68rem;
  color: #8a99a8;
}

/* 链校验条 */
.aud-chain {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
  padding: 0.7rem 0.9rem;
  background: #f6f9fc;
  border: 1px solid #e8eef5;
  border-radius: 14px;
}
.aud-chain.is-ok {
  background: #f2fbf0;
  border-color: #cfeac6;
}
.aud-chain.is-bad {
  background: #fff4f4;
  border-color: #f3cccc;
}
.aud-chain__text {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  flex: 1 1 18rem;
  min-width: 0;
  font-size: 0.78rem;
}
.aud-chain__hint {
  color: #6b7c8c;
  font-size: 0.72rem;
  word-break: break-word;
}
.aud-chain__acts {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

/* 子页签 */
.aud-tabs {
  display: inline-flex;
  gap: 0.25rem;
  padding: 0.2rem;
  background: #eef3f8;
  border-radius: 999px;
  align-self: flex-start;
}
.aud-tabs button {
  padding: 0.3rem 0.85rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  font-size: 0.78rem;
  color: #4b5b6b;
  cursor: pointer;
}
.aud-tabs button.is-on {
  background: #fff;
  color: #14324a;
  font-weight: 600;
  box-shadow: 0 1px 2px rgb(20 50 74 / 0.12);
}

/* 筛选 */
.aud-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  align-items: center;
}
.aud-input,
.aud-select {
  padding: 0.4rem 0.6rem;
  border: 1px solid #dbe6f2;
  border-radius: 10px;
  background: #fff;
  font-size: 0.78rem;
  color: #22303c;
  min-width: 8rem;
}
.aud-input:focus,
.aud-select:focus {
  outline: 2px solid #bfe0a8;
  outline-offset: 1px;
}
.aud-time {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  font-size: 0.72rem;
  color: #6b7c8c;
}

/* 按钮 */
.aud-btn {
  padding: 0.4rem 0.75rem;
  border: 1px solid #dbe6f2;
  border-radius: 10px;
  background: #fff;
  font-size: 0.76rem;
  color: #2b4256;
  cursor: pointer;
}
.aud-btn:hover:not(:disabled) {
  background: #f4f9ff;
}
.aud-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.aud-btn--primary {
  background: #58cc02;
  border-color: #4cb302;
  color: #fff;
  font-weight: 600;
}
.aud-btn--primary:hover:not(:disabled) {
  background: #4fbb02;
}
.aud-btn--danger {
  border-color: #f0c8c8;
  color: #b23b3b;
}
.aud-btn--small {
  padding: 0.25rem 0.55rem;
  font-size: 0.7rem;
}

/* 表格 */
.aud-tablewrap {
  overflow-x: auto;
  border: 1px solid #e8eef5;
  border-radius: 14px;
  background: #fff;
}
.aud-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.74rem;
}
.aud-table th,
.aud-table td {
  padding: 0.45rem 0.6rem;
  text-align: left;
  border-bottom: 1px solid #eef3f8;
  vertical-align: top;
}
.aud-table thead th {
  position: sticky;
  top: 0;
  background: #f6f9fc;
  font-weight: 600;
  color: #5a6b7b;
  white-space: nowrap;
}
.aud-table tbody tr:hover {
  background: #fbfdff;
}
.aud-table .is-num {
  text-align: right;
  white-space: nowrap;
}
.aud-ts {
  white-space: nowrap;
  color: #4b5b6b;
}
.aud-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  white-space: nowrap;
}
.aud-path {
  max-width: 22rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aud-query {
  color: #8a99a8;
}
.aud-ua {
  max-width: 12rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #7b8b9b;
}
.aud-unit {
  color: #8a99a8;
  margin-left: 1px;
}
.aud-act {
  font-weight: 600;
}
.aud-code {
  display: block;
  font-size: 0.66rem;
  color: #97a5b3;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.aud-badge {
  display: inline-block;
  padding: 0.05rem 0.4rem;
  border-radius: 6px;
  font-size: 0.68rem;
  font-weight: 600;
}
.aud-badge--ok {
  background: #e9f8e2;
  color: #2f7a10;
}
.aud-badge--warn {
  background: #fff5e0;
  color: #94660a;
}
.aud-badge--bad {
  background: #fdeaea;
  color: #a82f2f;
}
.aud-sub {
  font-size: 0.66rem;
  color: #8a99a8;
  margin-left: 0.3rem;
}
.aud-empty {
  padding: 1.2rem;
  text-align: center;
  color: #8a99a8;
}

/* 分页 */
.aud-pager {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.72rem;
  color: #6b7c8c;
}
.aud-pager__info {
  flex: 1;
  text-align: center;
}

/* 存档详情 */
.aud-detail {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  padding: 0.8rem 0.9rem;
  border: 1px solid #dbe6f2;
  border-radius: 14px;
  background: #fbfdff;
}
.aud-detail__head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.aud-detail__head h3 {
  margin: 0;
  font-size: 0.9rem;
  flex: 1;
  min-width: 0;
}
.aud-meta {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: 0.35rem 0.8rem;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 0.72rem;
}
.aud-meta li {
  display: flex;
  gap: 0.35rem;
  min-width: 0;
  word-break: break-all;
}
.aud-meta li.is-wide {
  grid-column: 1 / -1;
}
.aud-meta span {
  color: #8a99a8;
  flex: none;
}
.aud-meta code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.68rem;
}
.aud-detail__sub {
  margin: 0;
  font-size: 0.74rem;
  font-weight: 600;
  color: #5a6b7b;
}
.aud-reviews {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 0.72rem;
}
.aud-reviews li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}
.aud-note {
  color: #4b5b6b;
}

@media (max-width: 640px) {
  .aud-table {
    font-size: 0.7rem;
  }
  .aud-path {
    max-width: 12rem;
  }
  .aud-ua {
    max-width: 8rem;
  }
}
</style>
