<script setup lang="ts">
/**
 * 「支持」面板（P4.12，原「赞助专区」）。
 *
 * 不做支付：收款码是站长自己贴的静态图（微信/支付宝"收钱码"），
 * 页面只负责摆好、说明钱花在哪、列出鸣谢。
 * 不碰第三方支付接口 = 不需要证书、回调、对账，也就不可能被薅。
 *
 * 站主身份时右下角多一块编辑区：改文案、换收款码、增删鸣谢。
 * 普通用户完全看不到那块，也不加载它的数据。
 */
import { computed, onMounted, ref } from 'vue'
import { ApiError } from '@/api/client'
import {
  addThanks,
  deleteThanks,
  fetchSupport,
  updateSupport,
  updateThanks,
} from '@/api/support'
import { useUserStore } from '@/stores/user'
import type { SupportInfo, Sponsor } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()

const user = useUserStore()
const isAdmin = computed(() => user.user?.role === 'admin')

/** data URL 上限和后端一致（400KB 图片 ≈ 540KB base64），超了前端先拦 */
const MAX_QR_BYTES = 400 * 1024

const info = ref<SupportInfo>({
  intro: '',
  note: '',
  wechatQr: '',
  alipayQr: '',
  link: '',
  linkLabel: '去支持页',
  footnote: '',
})
const thanks = ref<Sponsor[]>([])

const loading = ref(true)
const loadError = ref('')

/* ── 站主编辑区 ── */
const editOpen = ref(false)
const draft = ref<SupportInfo>({ ...info.value })
const saving = ref(false)
const saveError = ref('')

const newName = ref('')
const newAmount = ref('')
const newNote = ref('')
const addingThanks = ref(false)
const busyId = ref<number | null>(null)

const qrInputs = [
  { key: 'wechatQr' as const, label: '微信收款码' },
  { key: 'alipayQr' as const, label: '支付宝收款码' },
]

const visibleThanks = computed(() => thanks.value.filter((t) => t.visible))

const hasAny = computed(
  () => Boolean(info.value.wechatQr || info.value.alipayQr || info.value.link)
)

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const res = await fetchSupport()
    info.value = res.info
    thanks.value = res.thanks
  } catch (err) {
    loadError.value = err instanceof ApiError ? err.message : '加载支持信息失败'
  } finally {
    loading.value = false
  }
}

function openEdit() {
  draft.value = { ...info.value }
  saveError.value = ''
  editOpen.value = true
}

/** 收款码：选图 → 读成 data URL → 直接填进草稿。
 *  为什么不上后端文件接口：一张收款码不会天天换，存库里当配置省一整套上传流程。 */
async function pickQr(key: 'wechatQr' | 'alipayQr', file: File) {
  if (file.size > MAX_QR_BYTES) {
    emit('toast', 'err', '图片超过 400KB，请先压缩')
    return
  }
  try {
    draft.value[key] = await readAsDataUrl(file)
  } catch {
    emit('toast', 'err', '读图失败，换一张试试')
  }
}

function readAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('read'))
    reader.readAsDataURL(file)
  })
}

async function save() {
  saving.value = true
  saveError.value = ''
  try {
    const res = await updateSupport(draft.value)
    info.value = res.info
    emit('toast', 'ok', '支持页已更新')
  } catch (err) {
    saveError.value = err instanceof ApiError ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function removeQr(key: 'wechatQr' | 'alipayQr') {
  await updateSupport({ [key]: '' } as Partial<SupportInfo>)
  info.value = { ...info.value, [key]: '' }
  draft.value = { ...draft.value, [key]: '' }
  emit('toast', 'ok', '已移除')
}

async function addOne() {
  const name = newName.value.trim()
  if (!name) return
  addingThanks.value = true
  try {
    const res = await addThanks({
      name,
      amount: newAmount.value.trim(),
      note: newNote.value.trim(),
    })
    thanks.value.unshift(res.item)
    newName.value = ''
    newAmount.value = ''
    newNote.value = ''
    emit('toast', 'ok', '已加入鸣谢名单')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '添加失败')
  } finally {
    addingThanks.value = false
  }
}

async function toggleVisible(item: Sponsor) {
  busyId.value = item.id
  try {
    const res = await updateThanks(item.id, { visible: !item.visible })
    replace(res.item)
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '操作失败')
  } finally {
    busyId.value = null
  }
}

async function removeThanks(item: Sponsor) {
  busyId.value = item.id
  try {
    await deleteThanks(item.id)
    thanks.value = thanks.value.filter((x) => x.id !== item.id)
    emit('toast', 'ok', '已删除')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '删除失败')
  } finally {
    busyId.value = null
  }
}

function replace(next: Sponsor) {
  const at = thanks.value.findIndex((x) => x.id === next.id)
  if (at >= 0) thanks.value.splice(at, 1, next)
}

onMounted(() => void load())
</script>

<template>
  <div class="sp">
    <!-- ── 公众看到的：说明 + 收款码 + 鸣谢 ─────────────────── -->
    <div class="sp-main">
      <div class="sp-intro">
        <p v-if="loading" class="sp-note"><T>加载中…</T></p>
        <template v-else>
          <p v-if="loadError" class="sp-err">{{ loadError }}</p>
          <template v-else>
            <p class="sp-intro__text">{{ info.intro }}</p>
            <p class="sp-intro__note">{{ info.note }}</p>
          </template>
        </template>

        <div v-if="!loading && !loadError" class="sp-ways">
          <div v-if="info.wechatQr" class="sp-way">
            <img class="sp-way__qr" :src="info.wechatQr" :alt="t('微信收款码')" />
            <span class="sp-way__key"><T>微信</T></span>
          </div>
          <div v-if="info.alipayQr" class="sp-way">
            <img class="sp-way__qr" :src="info.alipayQr" :alt="t('支付宝收款码')" />
            <span class="sp-way__key"><T>支付宝</T></span>
          </div>
          <div v-if="info.link" class="sp-way sp-way--link">
            <a class="sp-way__go" :href="info.link" target="_blank" rel="noreferrer">
              {{ info.linkLabel || '去支持页' }}
            </a>
            <span class="sp-way__key"><T>外部链接</T></span>
          </div>
          <p v-if="!hasAny" class="sp-note"><T>站长还没放支持方式 —— 先收藏，以后再来。</T></p>
        </div>

        <p v-if="info.footnote" class="sp-foot">{{ info.footnote }}</p>
      </div>

      <div class="sp-thanks">
        <p class="sp-card__title">
          <T>鸣谢</T>
          <i class="sp-count">{{ visibleThanks.length }}</i>
        </p>
        <p v-if="visibleThanks.length === 0" class="sp-note">
          <T>还没有人上榜 —— 第一个会写在这儿。</T>
        </p>
        <ul v-else class="sp-thanks__list">
          <li v-for="t in visibleThanks" :key="t.id" class="sp-thanks__item">
            <span class="sp-thanks__name">{{ t.name }}</span>
            <span v-if="t.amount" class="sp-thanks__amount">{{ t.amount }}</span>
            <span v-if="t.note" class="sp-thanks__note">{{ t.note }}</span>
          </li>
        </ul>
      </div>
    </div>

    <!-- ── 站主编辑：改文案 / 换码 / 维护鸣谢 ───────────────── -->
    <section v-if="isAdmin" class="sp-admin">
      <p class="sp-card__title">
        <T>支持页设置</T>
        <button type="button" class="sp-toggle" @click=" editOpen = !editOpen">
          {{ t(editOpen ? '收起' : '编辑') }}
        </button>
      </p>
      <p class="sp-note">
        <T>这里只改展示，不碰任何支付 —— 收款码是你自己的静态图，钱直接进你的账户。</T>
      </p>

      <template v-if="editOpen">
        <label class="sp-field">
          <span class="sp-field__key"><T>开场说明</T></span>
          <textarea v-model="draft.intro" rows="4" data-dir="off" maxlength="600"></textarea>
        </label>
        <label class="sp-field">
          <span class="sp-field__key"><T>关于自愿的那句</T></span>
          <input v-model="draft.note" type="text" data-dir="off" maxlength="600" />
        </label>
        <label class="sp-field">
          <span class="sp-field__key"><T>页脚</T></span>
          <input v-model="draft.footnote" type="text" data-dir="off" maxlength="600" />
        </label>
        <div class="sp-field">
          <span class="sp-field__key"><T>外部支持页（可留空）</T></span>
          <div class="sp-pair">
            <input v-model="draft.link" type="text" data-dir="off" placeholder="https://…" />
            <input
              v-model="draft.linkLabel"
              type="text"
              data-dir="off"
              class="sp-pair__short"
              :placeholder="t('按钮文字')"
            />
          </div>
        </div>

        <div class="sp-qrs">
          <div v-for="q in qrInputs" :key="q.key" class="sp-qr">
            <span class="sp-field__key">{{ q.label }}</span>
            <img v-if="draft[q.key]" class="sp-qr__img" :src="draft[q.key]" :alt="q.label" />
            <div v-else class="sp-qr__empty"><T>未设置</T></div>
            <label class="sp-qr__pick">
              <T>选图…</T>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                @change="(e) => pickQr(q.key, (e.target as HTMLInputElement).files?.[0]!)"
              />
            </label>
            <button
              v-if="draft[q.key]"
              type="button"
              class="sp-op sp-op--warn"
              @click="removeQr(q.key)"
            >
              <T>移除</T>
            </button>
          </div>
        </div>

        <p v-if="saveError" class="sp-err">{{ saveError }}</p>
        <div class="sp-ops">
          <button type="button" class="sp-op sp-op--go" :disabled="saving" @click="save">
            {{ t(saving ? '保存中…' : '保存') }}
          </button>
          <button type="button" class="sp-op" @click="draft = { ...info }"><T>还原</T></button>
        </div>
      </template>

      <!-- 鸣谢名单：包含隐藏的，方便站主自己看 -->
      <p class="sp-card__title sp-card__title--gap"><T>鸣谢名单</T></p>
      <div class="sp-add">
        <input v-model="newName" type="text" data-dir="off" maxlength="40" :placeholder="t('名字')" />
        <input
          v-model="newAmount"
          type="text"
          data-dir="off"
          class="sp-add__short"
          maxlength="20"
          :placeholder="t('金额（可不填）')"
        />
        <input v-model="newNote" type="text" data-dir="off" maxlength="120" :placeholder="t('想说的一句')" />
        <button type="button" class="sp-op sp-op--go" :disabled="addingThanks" @click="addOne">
          <T>加入</T>
        </button>
      </div>
      <ul class="sp-admin-list">
        <li v-for="t in thanks" :key="'a' + t.id" class="sp-admin-item" :class="{ 'is-hidden': !t.visible }">
          <span class="sp-admin-item__name">{{ t.name }}</span>
          <span v-if="t.amount" class="sp-admin-item__amount">{{ t.amount }}</span>
          <span v-if="t.note" class="sp-admin-item__note">{{ t.note }}</span>
          <span v-if="!t.visible" class="sp-admin-item__flag"><T>已隐藏</T></span>
          <div class="sp-admin-item__ops">
            <button
              type="button"
              class="sp-op"
              :disabled="busyId === t.id"
              @click="toggleVisible(t)"
            >
              {{ t.visible ? '隐藏' : '显示' }}
            </button>
            <button
              type="button"
              class="sp-op sp-op--warn"
              :disabled="busyId === t.id"
              @click="removeThanks(t)"
            >
              <T>删除</T>
            </button>
          </div>
        </li>
        <li v-if="thanks.length === 0" class="sp-admin-item sp-admin-item--empty"><T>名单还是空的</T></li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.sp {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  min-height: 0;
  height: 100%;
  padding: 0.25rem 0.1rem;
  overflow-y: auto;
}

.sp-main {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(14rem, 0.85fr);
  gap: 1rem;
  align-items: start;
}

.sp-intro,
.sp-thanks,
.sp-admin {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  min-width: 0;
  padding: 1.1rem 1.2rem 1.25rem;
  background: rgb(255 255 255 / 0.72);
  border: 1px solid #e5e5e5;
}

.sp-card__title {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  margin: 0;
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.18em;
  color: #8a8a8a;
}
.sp-card__title--gap {
  margin-top: 0.6rem;
}
.sp-count {
  padding: 0.05rem 0.4rem;
  background: rgb(88 204 2 / 0.14);
  color: #58cc02;
  font-style: normal;
  font-size: 0.68rem;
  letter-spacing: 0;
  border-radius: 999px;
}
.sp-toggle {
  margin-left: auto;
  padding: 0.22rem 0.6rem;
  border: 1px solid rgb(88 204 2 / 0.45);
  border-radius: 999px;
  background: #fff;
  color: #58cc02;
  font-size: 0.68rem;
  letter-spacing: 0.1em;
  cursor: pointer;
}

.sp-intro__text {
  margin: 0;
  font-size: 0.92rem;
  line-height: 1.9;
  color: #2b3946;
}
.sp-intro__text:empty::after {
  content: '（还没写开场说明）';
  color: #c8c8c8;
}
.sp-intro__note {
  margin: 0;
  font-size: 0.78rem;
  line-height: 1.8;
  color: #6b6b6b;
}
.sp-note {
  margin: 0;
  font-size: 0.74rem;
  line-height: 1.75;
  color: #8a8a8a;
}
.sp-foot {
  margin: 0;
  padding-top: 0.4rem;
  border-top: 1px dashed #e0e0e0;
  font-size: 0.76rem;
  color: #8a8a8a;
}
.sp-err {
  margin: 0;
  padding: 0.4rem 0.6rem;
  background: rgb(255 76 76 / 0.1);
  border-left: 3px solid #ff4c4c;
  font-size: 0.75rem;
  color: #c0392b;
}

/* ── 收款方式：码图并排，缩到 128px，够扫又不喧宾夺主 ── */
.sp-ways {
  display: flex;
  flex-wrap: wrap;
  gap: 1rem;
  align-items: flex-end;
}
.sp-way {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.35rem;
}
.sp-way__qr {
  width: 128px;
  height: 128px;
  object-fit: contain;
  padding: 0.35rem;
  background: #fff;
  border: 1px solid #e0e0e0;
  border-radius: 8px;
}
.sp-way--link {
  justify-content: center;
}
.sp-way__go {
  padding: 0.55rem 1rem;
  border: 1px solid #58cc02;
  border-radius: 8px;
  background: #fff;
  color: #58cc02;
  font-size: 0.82rem;
  text-decoration: none;
}
.sp-way__key {
  font-size: 0.68rem;
  letter-spacing: 0.1em;
  color: #afafaf;
}

/* ── 鸣谢 ─────────────────────────────────────────────── */
.sp-thanks__list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.sp-thanks__item {
  display: flex;
  align-items: baseline;
  gap: 0.35rem;
  padding: 0.3rem 0.6rem;
  background: #fff;
  border: 1px solid #ececec;
  border-radius: 999px;
}
.sp-thanks__name {
  font-size: 0.8rem;
  font-weight: 600;
  color: #2b3946;
}
.sp-thanks__amount {
  font-size: 0.72rem;
  color: #58cc02;
}
.sp-thanks__note {
  font-size: 0.7rem;
  color: #afafaf;
}

/* ── 站主编辑 ─────────────────────────────────────────── */
.sp-field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.sp-field__key {
  font-size: 0.7rem;
  font-weight: 600;
  letter-spacing: 0.12em;
  color: #8a8a8a;
}
.sp-field input,
.sp-field textarea,
.sp-add input {
  padding: 0.42rem 0.6rem;
  border: 1px solid #dcdcdc;
  border-radius: 6px;
  background: #fff;
  color: #3c3c3c;
  font: inherit;
  font-size: 0.8rem;
}
.sp-field textarea {
  resize: vertical;
  line-height: 1.7;
}
.sp-field input:focus,
.sp-field textarea:focus,
.sp-add input:focus {
  outline: none;
  border-color: #58cc02;
}
.sp-pair {
  display: flex;
  gap: 0.4rem;
}
.sp-pair input {
  flex: 1;
  min-width: 0;
}
.sp-pair__short {
  flex: 0 0 8rem !important;
}

.sp-qrs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.8rem;
}
.sp-qr {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  align-items: flex-start;
}
.sp-qr__img {
  width: 100%;
  max-width: 148px;
  aspect-ratio: 1;
  object-fit: contain;
  padding: 0.3rem;
  background: #fff;
  border: 1px solid #e0e0e0;
  border-radius: 8px;
}
.sp-qr__empty {
  display: flex;
  width: 100%;
  max-width: 148px;
  aspect-ratio: 1;
  align-items: center;
  justify-content: center;
  background: #fafafa;
  border: 1px dashed #dcdcdc;
  border-radius: 8px;
  font-size: 0.72rem;
  color: #c8c8c8;
}
.sp-qr__pick {
  position: relative;
  overflow: hidden;
  padding: 0.28rem 0.6rem;
  border: 1px solid rgb(88 204 2 / 0.45);
  border-radius: 6px;
  background: #fff;
  color: #58cc02;
  font-size: 0.7rem;
  cursor: pointer;
}
.sp-qr__pick input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}

.sp-ops {
  display: flex;
  gap: 0.45rem;
}
.sp-op {
  padding: 0.34rem 0.7rem;
  border: 1px solid rgb(88 204 2 / 0.45);
  border-radius: 6px;
  background: #fff;
  color: #58cc02;
  font-size: 0.72rem;
  cursor: pointer;
  transition: background-color 0.15s ease;
}
.sp-op:hover:not(:disabled) {
  background: rgb(88 204 2 / 0.13);
}
.sp-op--go {
  background: #58cc02;
  color: #fff;
}
.sp-op--go:hover:not(:disabled) {
  background: #4fb302;
}
.sp-op--warn {
  border-color: rgb(255 76 76 / 0.45);
  color: #c0392b;
}
.sp-op--warn:hover:not(:disabled) {
  background: rgb(255 76 76 / 0.12);
}
.sp-op:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.sp-add {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.sp-add input {
  flex: 1;
  min-width: 6rem;
}
.sp-add__short {
  flex: 0 0 8rem !important;
}

.sp-admin-list {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.sp-admin-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
  padding: 0.42rem 0.6rem;
  background: #fff;
  border: 1px solid #ececec;
  border-radius: 6px;
}
.sp-admin-item.is-hidden {
  background: #fafafa;
  border-style: dashed;
}
.sp-admin-item__name {
  font-size: 0.8rem;
  font-weight: 600;
  color: #2b3946;
}
.sp-admin-item__amount {
  font-size: 0.72rem;
  color: #58cc02;
}
.sp-admin-item__note {
  font-size: 0.72rem;
  color: #afafaf;
}
.sp-admin-item__flag {
  padding: 0.02rem 0.35rem;
  background: #f0f0f0;
  border-radius: 999px;
  font-size: 0.64rem;
  color: #9a9a9a;
}
.sp-admin-item__ops {
  display: flex;
  gap: 0.35rem;
  margin-left: auto;
}
.sp-admin-item--empty {
  justify-content: center;
  color: #c8c8c8;
  font-size: 0.74rem;
}

@media (max-width: 1180px) {
  .sp-main {
    grid-template-columns: 1fr;
  }
}
</style>
