<script setup lang="ts">
/**
 * 「问题反馈」面板（P4.12）。
 *
 * 布局：**左边写、右边看** —— 左边一张表单，右边「我提过的」列表，
 * 站主身份时会多出第三个「全部反馈」区（可答复 / 关闭）。
 * 不做工单线程：一条反馈 = 用户说一段 + 站长回一段，真要细聊走联系方式。
 *
 * 提交按钮做成"知道会发生什么"：先说明站长能看到什么，
 * 免得用户把这里当成即时聊天，发完就盯着等回复。
 */
import { computed, onMounted, ref } from 'vue'
import { ApiError } from '@/api/client'
import {
  adminFeedback,
  createFeedback,
  myFeedback,
  replyFeedback,
  setFeedbackStatus,
} from '@/api/feedback'
import { useUserStore } from '@/stores/user'
import type { FeedbackItem, FeedbackKind, FeedbackStatus } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()

const user = useUserStore()
const isAdmin = computed(() => user.user?.role === 'admin')

const KINDS: { id: FeedbackKind; label: string; hint: string }[] = [
  { id: 'bug', label: '出了错', hint: '点不动、白屏、数据丢了' },
  { id: 'feature', label: '想要功能', hint: '现在没有、你希望有的' },
  { id: 'content', label: '内容有误', hint: '词条例句、语法条目讲错了' },
  { id: 'other', label: '其它', hint: '想说点别的' },
]

const STATUS_TEXT: Record<FeedbackStatus, string> = {
  open: '待处理',
  replied: '已答复',
  closed: '已关闭',
}

const kind = ref<FeedbackKind>('bug')
const title = ref('')
const body = ref('')
const contact = ref('')

const submitting = ref(false)
const formError = ref('')
const dailyLimit = ref(10)

const items = ref<FeedbackItem[]>([])
const listLoading = ref(false)
const listError = ref('')

/* ── 站主区 ───────────────────────────────────────────────── */
const adminOpen = ref(true)
const adminItems = ref<FeedbackItem[]>([])
const adminLoading = ref(false)
const adminError = ref('')
const adminStatus = ref<'' | FeedbackStatus>('open')
const counts = ref<Record<FeedbackStatus, number>>({ open: 0, replied: 0, closed: 0 })
const replyDrafts = ref<Record<number, string>>({})
const replyingId = ref<number | null>(null)
const switchingId = ref<number | null>(null)

const canSubmit = computed(
  () => !submitting.value && title.value.trim().length > 0 && body.value.trim().length >= 5
)

const bodyLeft = computed(() => 4000 - body.value.length)

async function loadMine() {
  listLoading.value = true
  listError.value = ''
  try {
    const res = await myFeedback()
    items.value = res.items
    dailyLimit.value = res.dailyLimit
  } catch (err) {
    listError.value = err instanceof ApiError ? err.message : '加载我的反馈失败'
  } finally {
    listLoading.value = false
  }
}

async function loadAdmin() {
  if (!isAdmin.value) return
  adminLoading.value = true
  adminError.value = ''
  try {
    const res = await adminFeedback({ status: adminStatus.value || undefined })
    adminItems.value = res.items
    counts.value = res.counts
  } catch (err) {
    adminError.value = err instanceof ApiError ? err.message : '加载全部反馈失败'
  } finally {
    adminLoading.value = false
  }
}

async function submit() {
  if (!canSubmit.value) return
  submitting.value = true
  formError.value = ''
  try {
    const res = await createFeedback({
      kind: kind.value,
      title: title.value.trim(),
      body: body.value.trim(),
      contact: contact.value.trim(),
      page: 'feedback',
    })
    items.value.unshift(res.item)
    title.value = ''
    body.value = ''
    emit('toast', 'ok', '已经提交了 —— 站主处理后会在这里答复')
    if (isAdmin.value) void loadAdmin()
  } catch (err) {
    formError.value = err instanceof ApiError ? err.message : '提交失败，稍后再试'
  } finally {
    submitting.value = false
  }
}

async function sendReply(id: number) {
  const content = (replyDrafts.value[id] ?? '').trim()
  if (!content) return
  replyingId.value = id
  try {
    const res = await replyFeedback(id, content)
    replaceEverywhere(res.item)
    delete replyDrafts.value[id]
    emit('toast', 'ok', '已答复')
    void loadAdmin()
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '答复失败')
  } finally {
    replyingId.value = null
  }
}

async function switchStatus(id: number, next: FeedbackStatus) {
  switchingId.value = id
  try {
    const res = await setFeedbackStatus(id, next)
    replaceEverywhere(res.item)
    emit('toast', 'ok', next === 'closed' ? '已关闭' : '已重新打开')
    void loadAdmin()
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '操作失败')
  } finally {
    switchingId.value = null
  }
}

/** 一份数据可能同时出现在「我的」和「全部」里，两处都要换掉 */
function replaceEverywhere(next: FeedbackItem) {
  const at = items.value.findIndex((x) => x.id === next.id)
  if (at >= 0) items.value.splice(at, 1, next)
  const bt = adminItems.value.findIndex((x) => x.id === next.id)
  if (bt >= 0) adminItems.value.splice(bt, 1, next)
}

function pickAdminStatus(next: '' | FeedbackStatus) {
  adminStatus.value = next
  void loadAdmin()
}

function removeMine(id: number) {
  items.value = items.value.filter((x) => x.id !== id)
}

const kindLabel = (id: FeedbackKind) => KINDS.find((k) => k.id === id)?.label ?? '其它'
const timeText = (iso: string) => iso.slice(0, 16).replace('T', ' ')

onMounted(() => {
  void loadMine()
  void loadAdmin()
})
</script>

<template>
  <div class="fb">
    <!-- ── 左：写 ────────────────────────────────────────── -->
    <section class="fb-card fb-form">
      <p class="fb-card__title"><T>提一条</T></p>
      <p class="fb-card__note">
        <T>说清楚「你做了什么、期望什么、实际发生了什么」—— 三句话就能定位的问题，
        比三句话的「不好用」有用得多。</T>
      </p>

      <div class="fb-kinds">
        <button
          v-for="k in KINDS"
          :key="k.id"
          type="button"
          class="fb-kind"
          :class="{ 'is-on': kind === k.id }"
          @click="kind = k.id"
        >
          <span class="fb-kind__label">{{ k.label }}</span>
          <span class="fb-kind__hint">{{ k.hint }}</span>
        </button>
      </div>

      <label class="fb-field">
        <span class="fb-field__key"><T>标题</T></span>
        <input
          v-model="title"
          type="text"
          data-dir="off"
          maxlength="80"
          :placeholder="t('一句话说清是什么问题')"
        />
      </label>

      <label class="fb-field">
        <span class="fb-field__key"><T>具体情况</T></span>
        <textarea
          v-model="body"
          class="fb__text"
          data-dir="off"
          maxlength="4000"
          rows="7"
          :placeholder="t('在哪个页面、点了什么、看到了什么。报错的话把提示原文贴过来。')"
        ></textarea>
        <span class="fb-field__count" :class="{ 'is-low': bodyLeft < 200 }">还能写 {{ bodyLeft }} 字</span>
      </label>

      <label class="fb-field">
        <span class="fb-field__key"><T>联系方式</T><em><T>（可留空）</T></em></span>
        <input
          v-model="contact"
          type="text"
          data-dir="off"
          maxlength="120"
          :placeholder="t('邮箱 / QQ —— 站主想细问时才用得上')"
        />
      </label>

      <p v-if="formError" class="fb-err">{{ formError }}</p>

      <button type="button" class="fb-submit fb__submit" :disabled="!canSubmit" @click="submit">
        {{ t(submitting ? '提交中…' : '提交') }}
      </button>
      <p class="fb-foot">
        一天最多 {{ dailyLimit }}<T>条</T>。站主能在后台看到全部反馈，不对外公开。
      </p>
    </section>

    <!-- ── 中：我提过的 ──────────────────────────────────── -->
    <section class="fb-card fb-list">
      <p class="fb-card__title">
        <T>我提过的</T>
        <i class="fb-count">{{ items.length }}</i>
      </p>

      <p v-if="listLoading" class="fb-card__note"><T>加载中…</T></p>
      <p v-else-if="listError" class="fb-err">{{ listError }}</p>
      <p v-else-if="items.length === 0" class="fb-card__note">
        <T>还没有提过 —— 遇到任何不对劲的，左边写一条。</T>
      </p>

      <ul v-else class="fb-items">
        <li v-for="it in items" :key="it.id" class="fb-item">
          <div class="fb-item__head">
            <span class="fb-tag" :class="'is-' + it.status">{{ STATUS_TEXT[it.status] }}</span>
            <span class="fb-item__kind">{{ kindLabel(it.kind) }}</span>
            <span class="fb-item__time">{{ timeText(it.createdAt) }}</span>
            <button
              type="button"
              class="fb-item__del"
              :title="t('从我这里隐藏（站主那边仍然保留）')"
              @click="removeMine(it.id)"
            >
              ×
            </button>
          </div>
          <p class="fb-item__title">{{ it.title }}</p>
          <p class="fb-item__body">{{ it.body }}</p>

          <div v-if="it.reply" class="fb-reply">
            <span class="fb-reply__who">站主答复 · {{ it.repliedAt ? timeText(it.repliedAt) : '' }}</span>
            <p class="fb-reply__text">{{ it.reply }}</p>
          </div>
          <p v-else class="fb-reply fb-reply--empty"><T>还没答复 —— 站主一般会在几天内处理</T></p>
        </li>
      </ul>
    </section>

    <!-- ── 右：站主的全部反馈 ────────────────────────────── -->
    <section v-if="isAdmin" class="fb-card fb-admin">
      <p class="fb-card__title">
        <T>全部反馈</T>
        <i class="fb-count">{{ counts.open }}</i>
      </p>

      <div class="fb-filters">
        <button
          type="button"
          class="fb-filter"
          :class="{ 'is-on': adminStatus === 'open' }"
          @click="pickAdminStatus('open')"
        >
          待处理 {{ counts.open }}
        </button>
        <button
          type="button"
          class="fb-filter"
          :class="{ 'is-on': adminStatus === 'replied' }"
          @click="pickAdminStatus('replied')"
        >
          已答复 {{ counts.replied }}
        </button>
        <button
          type="button"
          class="fb-filter"
          :class="{ 'is-on': adminStatus === 'closed' }"
          @click="pickAdminStatus('closed')"
        >
          已关闭 {{ counts.closed }}
        </button>
        <button
          type="button"
          class="fb-filter"
          :class="{ 'is-on': adminStatus === '' }"
          @click="pickAdminStatus('')"
        >
          <T>全部</T>
        </button>
      </div>

      <p v-if="adminLoading" class="fb-card__note"><T>加载中…</T></p>
      <p v-else-if="adminError" class="fb-err">{{ adminError }}</p>
      <p v-else-if="adminItems.length === 0" class="fb-card__note"><T>这一类现在是空的。</T></p>

      <ul v-else class="fb-items">
        <li v-for="it in adminItems" :key="'a' + it.id" class="fb-item">
          <div class="fb-item__head">
            <span class="fb-tag" :class="'is-' + it.status">{{ STATUS_TEXT[it.status] }}</span>
            <span class="fb-item__kind">{{ kindLabel(it.kind) }}</span>
            <span class="fb-item__author">
              {{ it.author?.displayName || it.author?.username || '已注销' }}
              <template v-if="it.contact"> · {{ it.contact }}</template>
            </span>
            <span class="fb-item__time">{{ timeText(it.createdAt) }}</span>
          </div>
          <p class="fb-item__title">{{ it.title }}</p>
          <p class="fb-item__body">{{ it.body }}</p>

          <div v-if="it.reply" class="fb-reply">
            <span class="fb-reply__who"><T>我的答复</T></span>
            <p class="fb-reply__text">{{ it.reply }}</p>
          </div>

          <textarea
            v-model="replyDrafts[it.id]"
            class="fb-reply-input"
            data-dir="off"
            rows="3"
            :placeholder="it.reply ? '改写答复…' : '写答复…'"
          ></textarea>
          <div class="fb-item__ops">
            <button
              type="button"
              class="fb-op fb-op--go"
              :disabled="replyingId === it.id"
              @click="sendReply(it.id)"
            >
              {{ replyingId === it.id ? t('发送中…') : it.reply ? t('更新答复') : t('答复') }}
            </button>
            <button
              v-if="it.status !== 'closed'"
              type="button"
              class="fb-op"
              :disabled="switchingId === it.id"
              @click="switchStatus(it.id, 'closed')"
            >
              <T>关闭</T>
            </button>
            <button
              v-else
              type="button"
              class="fb-op"
              :disabled="switchingId === it.id"
              @click="switchStatus(it.id, 'open')"
            >
              <T>重新打开</T>
            </button>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.fb {
  display: grid;
  grid-template-columns: minmax(20rem, 0.9fr) minmax(20rem, 1.1fr);
  gap: 1rem;
  min-height: 0;
  height: 100%;
  padding: 0.25rem 0.1rem;
  overflow-y: auto;
  align-items: start;
}

/* 站主会有第三栏，挤一挤也要三列：否决"两列 + 下面一大块"的排法，
   因为站主要边看全部边答复，滚上滚下会丢位置。 */
.fb:has(.fb-admin) {
  grid-template-columns: minmax(16rem, 0.85fr) minmax(15rem, 0.85fr) minmax(16rem, 1fr);
}

.fb-card {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  min-width: 0;
  padding: 1rem 1.1rem 1.2rem;
  background: rgb(255 255 255 / 0.72);
  border: 1px solid #e5e5e5;
}

.fb-card__title {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  margin: 0;
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.18em;
  color: #8a8a8a;
}
.fb-count {
  padding: 0.05rem 0.4rem;
  background: rgb(88 204 2 / 0.14);
  color: #58cc02;
  font-style: normal;
  font-size: 0.68rem;
  letter-spacing: 0;
  border-radius: 999px;
}

.fb-card__note {
  margin: 0;
  font-size: 0.76rem;
  line-height: 1.75;
  color: #8a8a8a;
}

/* ── 类型选择：四块而不是下拉，省一次点击，也顺手把"该选哪个"写在上头 ── */
.fb-kinds {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.4rem;
}
.fb-kind {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.45rem 0.55rem;
  border: 1px solid #e2e2e2;
  border-radius: 8px;
  background: #fff;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.fb-kind:hover {
  border-color: #a5ed6e;
}
.fb-kind.is-on {
  border-color: #58cc02;
  background: rgb(88 204 2 / 0.1);
}
.fb-kind__label {
  font-size: 0.78rem;
  font-weight: 600;
  color: #3c3c3c;
}
.fb-kind__hint {
  font-size: 0.66rem;
  color: #8a8a8a;
  line-height: 1.5;
}

.fb-field {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.fb-field__key {
  font-size: 0.7rem;
  font-weight: 600;
  letter-spacing: 0.12em;
  color: #8a8a8a;
}
.fb-field__key em {
  font-style: normal;
  font-weight: 400;
  color: #afafaf;
}
.fb-field input,
.fb-field textarea,
.fb-reply-input {
  width: 100%;
  padding: 0.45rem 0.6rem;
  border: 1px solid #dcdcdc;
  border-radius: 6px;
  background: #fff;
  color: #3c3c3c;
  font: inherit;
  font-size: 0.8rem;
}
.fb-field textarea {
  resize: vertical;
  line-height: 1.7;
}
.fb-field input:focus,
.fb-field textarea:focus,
.fb-reply-input:focus {
  outline: none;
  border-color: #58cc02;
}
.fb-field__count {
  align-self: flex-end;
  font-size: 0.65rem;
  color: #afafaf;
}
.fb-field__count.is-low {
  color: #e0a800;
}

.fb-err {
  margin: 0;
  padding: 0.4rem 0.6rem;
  background: rgb(255 76 76 / 0.1);
  border-left: 3px solid #ff4c4c;
  font-size: 0.75rem;
  color: #c0392b;
}

.fb-submit {
  padding: 0.55rem 1rem;
  border: 1px solid #58cc02;
  border-radius: 8px;
  background: #58cc02;
  color: #fff;
  font-size: 0.82rem;
  font-weight: 600;
  letter-spacing: 0.1em;
  cursor: pointer;
  transition: opacity 0.15s ease;
}
.fb-submit:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.fb-foot {
  margin: 0;
  font-size: 0.68rem;
  line-height: 1.7;
  color: #afafaf;
}

/* ── 列表 ─────────────────────────────────────────────── */
.fb-items {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.fb-item {
  padding: 0.7rem 0.8rem 0.8rem;
  background: #fff;
  border: 1px solid #ececec;
  border-radius: 8px;
}
.fb-item__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
  margin-bottom: 0.35rem;
}
.fb-tag {
  padding: 0.05rem 0.4rem;
  border-radius: 999px;
  font-size: 0.64rem;
  letter-spacing: 0.06em;
}
.fb-tag.is-open {
  background: rgb(224 168 0 / 0.16);
  color: #a37600;
}
.fb-tag.is-replied {
  background: rgb(88 204 2 / 0.16);
  color: #45a000;
}
.fb-tag.is-closed {
  background: #f0f0f0;
  color: #9a9a9a;
}
.fb-item__kind,
.fb-item__author,
.fb-item__time {
  font-size: 0.66rem;
  color: #afafaf;
}
.fb-item__time {
  margin-left: auto;
}
.fb-item__del {
  border: none;
  background: none;
  color: #c8c8c8;
  font-size: 0.9rem;
  line-height: 1;
  cursor: pointer;
}
.fb-item__del:hover {
  color: #ff4c4c;
}
.fb-item__title {
  margin: 0 0 0.25rem;
  font-size: 0.85rem;
  font-weight: 600;
  color: #2b3946;
}
.fb-item__body {
  margin: 0;
  font-size: 0.76rem;
  line-height: 1.75;
  color: #6b6b6b;
  white-space: pre-wrap;
  word-break: break-word;
}

/* 答复：左侧一道绿线，视觉上和"我说的"分开 */
.fb-reply {
  margin-top: 0.55rem;
  padding: 0.5rem 0.65rem;
  background: rgb(88 204 2 / 0.07);
  border-left: 3px solid #58cc02;
  border-radius: 0 6px 6px 0;
}
.fb-reply--empty {
  background: #fafafa;
  border-left-color: #e0e0e0;
  font-size: 0.72rem;
  color: #afafaf;
}
.fb-reply__who {
  display: block;
  margin-bottom: 0.2rem;
  font-size: 0.66rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  color: #58cc02;
}
.fb-reply__text {
  margin: 0;
  font-size: 0.78rem;
  line-height: 1.75;
  color: #3c3c3c;
  white-space: pre-wrap;
  word-break: break-word;
}

.fb-reply-input {
  margin-top: 0.5rem;
  line-height: 1.7;
  resize: vertical;
}

.fb-item__ops {
  display: flex;
  gap: 0.4rem;
  margin-top: 0.45rem;
}
.fb-op {
  padding: 0.3rem 0.6rem;
  border: 1px solid rgb(88 204 2 / 0.45);
  border-radius: 6px;
  background: #fff;
  color: #58cc02;
  font-size: 0.7rem;
  cursor: pointer;
  transition: background-color 0.15s ease;
}
.fb-op:hover:not(:disabled) {
  background: rgb(88 204 2 / 0.14);
}
.fb-op--go {
  background: #58cc02;
  color: #fff;
}
.fb-op--go:hover:not(:disabled) {
  background: #4fb302;
}
.fb-op:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 站主的筛选：一排按钮，点哪个就把那一类拉出来 */
.fb-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.fb-filter {
  padding: 0.28rem 0.55rem;
  border: 1px solid #e2e2e2;
  border-radius: 999px;
  background: #fff;
  color: #6b6b6b;
  font-size: 0.68rem;
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease;
}
.fb-filter:hover {
  border-color: #a5ed6e;
}
.fb-filter.is-on {
  border-color: #58cc02;
  background: rgb(88 204 2 / 0.1);
  color: #45a000;
}

@media (max-width: 1180px) {
  .fb,
  .fb:has(.fb-admin) {
    grid-template-columns: 1fr;
  }
}
</style>
