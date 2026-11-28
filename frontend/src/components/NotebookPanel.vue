<script setup lang="ts">
/**
 * 「笔记本」面板（P4.20）—— 列表 + 编辑器入口。
 *
 * 列表里每本都显示真实信息（页数 / 时长 / 加密 / 可见性），
 * 因为这些正是"我为什么选它"的依据；只显示标题的列表等于让人靠记忆找本子。
 */
import { computed, onMounted, ref } from 'vue'
import { ApiError } from '@/api/client'
import * as nbApi from '@/api/notebooks'
import { useVipStore } from '@/stores/vip'
import type { Notebook } from '@/types'
import NotebookEditor from '@/components/NotebookEditor.vue'
import T from '@/components/T.vue'

const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()
const vipStore = useVipStore()

const items = ref<Notebook[]>([])
const publicItems = ref<
  Array<{ id: number; title: string; description: string; kind: 'note' | 'audio'; pageCount: number; audioSeconds: number; locked: boolean; author: string; shareCode: string; updatedAt: string }>
>([])
const loading = ref(true)
const error = ref('')
const creating = ref(false)
const newTitle = ref('')
const createKind = ref<'note' | 'audio'>('note')

/** 已解锁的令牌：按笔记本 id 记，切来切去不用重输密码 */
const tokens = ref<Record<number, string>>({})
const openId = ref<number | null>(null)
const importInput = ref<HTMLInputElement | null>(null)
const importing = ref(false)

const vip = computed(() => vipStore.isVip)
const freeLimit = computed(() => 3)

const selected = computed(() => items.value.find((n) => n.id === openId.value) ?? null)

async function load() {
  loading.value = true
  error.value = ''
  try {
    /* force：站主可能刚在后台授权/收回，进面板这一刻的会员状态必须是新的 */
    await vipStore.load(true)
    const res = await nbApi.listNotebooks()
    items.value = res.items
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : '笔记本加载失败'
  } finally {
    loading.value = false
  }
}

async function loadPublic() {
  try {
    const res = await nbApi.publicNotebooks()
    publicItems.value = res.items
  } catch {
    /* 公共列表挂了不影响自己的笔记本 */
  }
}

onMounted(async () => {
  await load()
  void loadPublic()
})

async function create() {
  const title = newTitle.value.trim() || (createKind.value === 'audio' ? '新的录音本' : '新的笔记本')
  creating.value = true
  try {
    const res = await nbApi.createNotebook({ title, kind: createKind.value })
    items.value.unshift(res.notebook)
    newTitle.value = ''
    openId.value = res.notebook.id
    emit('toast', 'ok', '建好了，直接开始写吧')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '新建失败')
  } finally {
    creating.value = false
  }
}

function onUnlocked(notebookId: number, token: string) {
  tokens.value = { ...tokens.value, [notebookId]: token }
}

async function refresh() {
  try {
    const res = await nbApi.listNotebooks()
    items.value = res.items
  } catch {
    /* 忽略 */
  }
}

async function remove(nb: Notebook) {
  if (!window.confirm(`删掉「${nb.title}」？页、图片、录音都会一起删。`)) return
  try {
    await nbApi.deleteNotebook(nb.id)
    items.value = items.value.filter((n) => n.id !== nb.id)
    if (openId.value === nb.id) openId.value = null
    emit('toast', 'ok', '删掉了')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '删除失败')
  }
}

async function onImportPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  importing.value = true
  try {
    const text = await file.text()
    const res = await nbApi.importNotebook(JSON.parse(text))
    await refresh()
    openId.value = res.notebook.id
    emit('toast', 'ok', res.assets > 0 ? `导入成功（${res.assets} 个附件）` : '导入成功')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : err instanceof Error ? err.message : '导入失败')
  } finally {
    importing.value = false
  }
}

function fmtMin(sec: number) {
  if (!sec) return ''
  const m = Math.round(sec / 60)
  return m < 1 ? `${Math.round(sec)} 秒` : `${m} 分钟`
}

function dateText(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getMonth() + 1}/${d.getDate()}`
}

function visLabel(nb: Notebook) {
  if (nb.visibility === 'public') return '公开'
  if (nb.visibility === 'unlisted') return '链接可见'
  return '仅自己'
}
</script>

<template>
  <div class="nbp">
    <!-- 列表 -->
    <template v-if="!selected">
      <div class="nbp__cols">
        <section class="nbp__col">
          <div class="nbp__head">
            <p class="nbp__title"><T>我的笔记本</T></p>
            <span class="nbp__hint">
              {{ items.length }} 本
              · 最多 {{ freeLimit }} 本
            </span>
          </div>

          <div class="nbp__create">
            <input
              v-model="newTitle"
              class="nbp__input"
              :placeholder="createKind === 'audio' ? '录音本的名字（可空）' : '笔记本的名字（可空）'"
              @keydown.enter="create"
            />
            <select v-model="createKind" class="nbp__select">
              <option value="note">普通笔记</option>
              <option v-if="vip" value="audio">录音本</option>
            </select>
            <button type="button" class="nbp__btn nbp__btn--primary" :disabled="creating" @click="create">
              {{ creating ? '新建中…' : '新建' }}
            </button>
          </div>

          <button type="button" class="nbp__import" :disabled="importing" @click="importInput?.click()">
            {{ importing ? '导入中…' : '从 JSON 备份导入一本' }}
          </button>
          <input ref="importInput" type="file" accept="application/json,.json" hidden @change="onImportPicked" />

          <p v-if="error" class="nbp__err">{{ error }}</p>
          <p v-else-if="loading" class="nbp__note">读取中…</p>
          <p v-else-if="items.length === 0" class="nbp__note">
            还没有笔记本。建一本试试：文字、图片、录音、手写都能放进去。
          </p>

          <ul class="nbp__list">
            <li v-for="nb in items" :key="nb.id" class="nbp__item" @click="openId = nb.id">
              <div class="nbp__item-main">
                <p class="nbp__item-title">
                  <span v-if="nb.locked" class="nbp__lock">🔒</span>{{ nb.title }}
                </p>
                <p class="nbp__item-meta">
                  {{ nb.pageCount }} 页
                  <template v-if="nb.assetCount">· {{ nb.assetCount }} 个附件</template>
                  <template v-if="nb.audioSeconds">· 录音 {{ fmtMin(nb.audioSeconds) }}</template>
                  <template v-if="nb.kind === 'audio'"> · 录音本</template>
                  · {{ visLabel(nb) }}
                  · {{ dateText(nb.updatedAt) }}
                </p>
              </div>
              <button type="button" class="nbp__item-del" title="删除" @click.stop="remove(nb)">✕</button>
            </li>
          </ul>
        </section>

        <section class="nbp__col nbp__col--public">
          <div class="nbp__head">
            <p class="nbp__title"><T>公共笔记本</T></p>
            <span class="nbp__hint">别人公开出来的</span>
          </div>
          <p v-if="publicItems.length === 0" class="nbp__note">还没有人公开笔记本。</p>
          <ul class="nbp__pub">
            <li v-for="p in publicItems" :key="p.id">
              <a :href="`/n/${p.shareCode}`" target="_blank" rel="noopener">
                <span class="nbp__pub-title">
                  <span v-if="p.locked" class="nbp__lock">🔒</span>{{ p.title }}
                </span>
                <span class="nbp__pub-meta">
                  {{ p.author }} · {{ p.pageCount }} 页
                  <template v-if="p.audioSeconds"> · 录音 {{ fmtMin(p.audioSeconds) }}</template>
                </span>
                <span v-if="p.description" class="nbp__pub-desc">{{ p.description }}</span>
              </a>
            </li>
          </ul>
        </section>
      </div>
    </template>

    <!-- 编辑器 -->
    <NotebookEditor
      v-else
      :notebook-id="selected.id"
      :unlock-token="tokens[selected.id] ?? null"
      :vip="vip"
      @toast="(kind, text) => emit('toast', kind, text)"
      @back="openId = null"
      @changed="refresh"
      @unlocked="(token) => selected && onUnlocked(selected.id, token)"
    />
  </div>
</template>

<style scoped>
.nbp {
  display: flex;
  flex-direction: column;
  height: min(72vh, 46rem);
  min-height: 26rem;
}
.nbp__cols {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 1.6rem;
  min-height: 0;
  flex: 1;
}
.nbp__col {
  min-height: 0;
  overflow: auto;
  padding-right: 0.4rem;
}
.nbp__col--public {
  border-left: 1px solid rgb(29 43 58 / 0.035);
  padding-left: 1.2rem;
}
.nbp__head {
  display: flex;
  align-items: baseline;
  gap: 0.6rem;
  margin-bottom: 0.6rem;
}
.nbp__title {
  margin: 0;
  font-size: 0.9rem;
  letter-spacing: 0.08em;
  color: #1d2b3a;
}
.nbp__hint {
  font-size: 0.7rem;
  color: rgb(29 43 58 / 0.6);
}
.nbp__create {
  display: flex;
  gap: 0.4rem;
  margin-bottom: 0.4rem;
}
.nbp__input {
  flex: 1;
  min-width: 6rem;
  font: inherit;
  font-size: 0.82rem;
  padding: 0.4rem 0.6rem;
  border-radius: 8px;
  border: 1px solid rgb(88 204 2 / 0.28);
  background: #f5f8fa;
  color: #1d2b3a;
  outline: none;
}
.nbp__input:focus {
  border-color: #58cc02;
}
.nbp__select {
  font: inherit;
  font-size: 0.76rem;
  padding: 0.35rem 0.4rem;
  border-radius: 8px;
  border: 1px solid rgb(29 43 58 / 0.12);
  background: #f5f8fa;
  color: #1d2b3a;
}
.nbp__btn {
  font: inherit;
  font-size: 0.78rem;
  padding: 0.4rem 0.9rem;
  border-radius: 999px;
  border: 1px solid rgb(88 204 2 / 0.4);
  background: transparent;
  color: #1d2b3a;
  cursor: pointer;
  white-space: nowrap;
}
.nbp__btn--primary {
  background: #58cc02;
  border-color: #4bb302;
  color: #06222b;
  font-weight: 600;
}
.nbp__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.nbp__import {
  font: inherit;
  font-size: 0.7rem;
  padding: 0;
  margin-bottom: 0.7rem;
  border: 0;
  background: none;
  color: rgb(29 43 58 / 0.7);
  text-decoration: underline dotted;
  cursor: pointer;
}
.nbp__err {
  margin: 0.5rem 0;
  font-size: 0.78rem;
  color: #c0392b;
}
.nbp__note {
  margin: 0.6rem 0;
  font-size: 0.76rem;
  line-height: 1.9;
  color: rgb(29 43 58 / 0.62);
}
.nbp__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.nbp__item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.55rem 0.65rem;
  border: 1px solid rgb(29 43 58 / 0.035);
  border-radius: 10px;
  background: rgb(29 43 58 / 0.035);
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s;
}
.nbp__item:hover {
  border-color: rgb(88 204 2 / 0.4);
  background: rgb(88 204 2 / 0.08);
}
.nbp__item-main {
  flex: 1;
  min-width: 0;
}
.nbp__item-title {
  margin: 0;
  font-size: 0.88rem;
  color: #1d2b3a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.nbp__lock {
  margin-right: 0.25rem;
  font-size: 0.75rem;
}
.nbp__item-meta {
  margin: 0.15rem 0 0;
  font-size: 0.68rem;
  color: rgb(29 43 58 / 0.6);
}
.nbp__item-del {
  border: 0;
  background: none;
  color: rgb(29 43 58 / 0.5);
  cursor: pointer;
  font-size: 0.72rem;
}
.nbp__item-del:hover {
  color: #c0392b;
}
.nbp__pub {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.nbp__pub a {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.45rem 0.55rem;
  border-radius: 9px;
  border: 1px solid rgb(29 43 58 / 0.035);
  text-decoration: none;
  color: inherit;
}
.nbp__pub a:hover {
  border-color: rgb(88 204 2 / 0.35);
  background: rgb(88 204 2 / 0.07);
}
.nbp__pub-title {
  font-size: 0.82rem;
  color: #1d2b3a;
}
.nbp__pub-meta {
  font-size: 0.66rem;
  color: rgb(29 43 58 / 0.6);
}
.nbp__pub-desc {
  font-size: 0.7rem;
  color: rgb(29 43 58 / 0.68);
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

@media (max-width: 900px) {
  .nbp {
    height: auto;
  }
  .nbp__cols {
    grid-template-columns: minmax(0, 1fr);
  }
  .nbp__col--public {
    border-left: 0;
    border-top: 1px solid rgb(29 43 58 / 0.035);
    padding: 0.8rem 0 0;
  }
  .nbp__col {
    overflow: visible;
  }
}
</style>
