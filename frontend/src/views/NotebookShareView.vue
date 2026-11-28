<script setup lang="ts">
/**
 * 笔记本免登录分享页（/n/:code，P4.20）。
 *
 * 和 /s/:code 同一套思路：地址里放随机分享码而不是自增 id，页面上不强调这个地址；
 * 拿不到码的人不该被迫先登录 —— 所以路由**不带** requiresAuth。
 *
 * 三种状态：
 *   ① 本子没加密 → 直接出内容；
 *   ② 加密了、没解锁 → 后端会把 pages 清空（不是"藏起来"，是真的不返回），
 *      这里只显示密码框和作者留的提示；
 *   ③ 解锁后 → 后端发一个 60 分钟、绑定 (本子, 访客) 的令牌，附件也靠它取。
 *
 * 导出对访客同样开放（作者点「链接可见 / 公开」时就等于同意别人保存一份），
 * 加密本则必须先解锁。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ApiError } from '@/api/client'
import { fetchPublicNotebookExport, publicNotebook, publicUnlockNotebook } from '@/api/notebooks'
import { releaseAssets } from '@/utils/notebookAssets'
import NotebookPageView from '@/components/NotebookPageView.vue'
import type { Notebook, NotebookAsset, NotebookExportFormat, NotebookPage } from '@/types'

const route = useRoute()

/** 地址里的码：只保留字母数字，统一大写（手抄时容易混进连字符/小写） */
const code = computed(() => String(route.params.code ?? '').replace(/[^0-9a-z]/gi, '').toUpperCase())

const loading = ref(true)
const missing = ref(false)
const error = ref('')
const notebook = ref<Notebook | null>(null)
const pages = ref<NotebookPage[]>([])
const assets = ref<NotebookAsset[]>([])
const unlocked = ref(false)
const token = ref('')
const activePage = ref(0)

const password = ref('')
const unlocking = ref(false)
const unlockError = ref('')

const exporting = ref<'pdf' | 'docx' | 'md' | 'zip' | 'json' | 'html' | ''>('')

const locked = computed(() => Boolean(notebook.value?.locked) && !unlocked.value)
const page = computed(() => pages.value[activePage.value] ?? null)
const updatedText = computed(() => {
  const raw = notebook.value?.updatedAt
  if (!raw) return ''
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
})
const audioText = computed(() => {
  const s = Math.round(notebook.value?.audioSeconds ?? 0)
  if (!s) return ''
  const m = Math.floor(s / 60)
  const r = s % 60
  return m ? `${m} 分 ${r} 秒` : `${r} 秒`
})

async function load() {
  loading.value = true
  error.value = ''
  missing.value = false
  try {
    const res = await publicNotebook(code.value, token.value || undefined)
    notebook.value = res.notebook
    pages.value = res.pages
    assets.value = res.assets
    unlocked.value = res.unlocked
    activePage.value = 0
  } catch (e) {
    // 404 = 码无效 / 私有 / 待审 / 被下架，后端故意不区分（否则等于告诉外人"这本存在但没公开"）
    if (e instanceof ApiError && e.status === 404) missing.value = true
    else error.value = (e as Error).message || '打不开这本笔记'
  } finally {
    loading.value = false
  }
}

async function unlock() {
  if (!password.value) {
    unlockError.value = '先输密码'
    return
  }
  unlocking.value = true
  unlockError.value = ''
  try {
    const res = await publicUnlockNotebook(code.value, password.value)
    token.value = res.token ?? ''
    password.value = ''
    await load()
  } catch (e) {
    unlockError.value = (e as { message?: string }).message || '解锁失败'
  } finally {
    unlocking.value = false
  }
}

async function exportAs(format: NotebookExportFormat) {
  exporting.value = format
  try {
    const { blob, filename } = await fetchPublicNotebookExport(code.value, format, token.value || undefined)
    if (format === 'pdf') {
      // 无依赖环境里做不了带蒙文字体的服务端 PDF —— 用浏览器自带的打印，存成 PDF
      const url = URL.createObjectURL(blob)
      const frame = document.createElement('iframe')
      frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;'
      frame.src = url
      frame.onload = () => {
        frame.contentWindow?.focus()
        frame.contentWindow?.print()
      }
      document.body.appendChild(frame)
      setTimeout(() => {
        frame.remove()
        URL.revokeObjectURL(url)
      }, 60_000)
    } else {
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    }
  } catch (e) {
    error.value = (e as { message?: string }).message || '导出失败'
  } finally {
    exporting.value = ''
  }
}

function onKey(ev: KeyboardEvent) {
  if (locked.value) return
  if (ev.key === 'ArrowLeft' && activePage.value > 0) activePage.value -= 1
  if (ev.key === 'ArrowRight' && activePage.value < pages.value.length - 1) activePage.value += 1
}

onMounted(() => {
  void load()
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  releaseAssets(code.value)
})
</script>

<template>
  <div class="nb-share">
    <header class="nb-top">
      <div class="nb-brand">
        <span class="nb-brand__mark">ᠮ</span>
        <span class="nb-brand__text">
          <b>笔记本</b>
          <i>MONGOLIAN NOTEBOOK</i>
        </span>
      </div>
      <div class="nb-top__ops">
        <template v-if="notebook && !locked && !missing">
          <button type="button" class="nb-btn" :disabled="exporting !== ''" @click="exportAs('pdf')">
            {{ exporting === 'pdf' ? '正在准备…' : '存为 PDF' }}
          </button>
          <button type="button" class="nb-btn" :disabled="exporting !== ''" @click="exportAs('docx')">
            {{ exporting === 'docx' ? '正在准备…' : 'Word' }}
          </button>
          <button type="button" class="nb-btn nb-btn--ghost" :disabled="exporting !== ''" @click="exportAs('zip')">
            ZIP
          </button>
        </template>
        <RouterLink to="/" class="nb-btn nb-btn--ghost">首页</RouterLink>
      </div>
    </header>

    <div class="nb-scroll">
      <div v-if="loading" class="nb-card nb-card--center">
        <p class="nb-note">正在打开这本笔记…</p>
      </div>

      <div v-else-if="missing" class="nb-card nb-card--center">
        <p class="nb-title">分享码无效或已失效</p>
        <p class="nb-note">
          码可能抄错了，或者作者换了新码、撤回了分享。<br />
          私有的本子，别人输码也是这一页 —— 不是你的网络问题。
        </p>
        <RouterLink to="/" class="nb-btn nb-btn--primary">去首页</RouterLink>
      </div>

      <div v-else-if="error && !notebook" class="nb-card nb-card--center">
        <p class="nb-title">打开失败</p>
        <p class="nb-note">{{ error }}</p>
        <button type="button" class="nb-btn" @click="load">重试</button>
      </div>

      <template v-else-if="notebook">
        <section class="nb-hero">
          <p class="nb-hero__kicker">{{ notebook.kind === 'audio' ? 'AUDIO NOTEBOOK' : 'NOTEBOOK' }}</p>
          <h1 class="nb-hero__title">{{ notebook.publicTitle || notebook.title }}</h1>
          <p v-if="notebook.description" class="nb-hero__desc">{{ notebook.description }}</p>
          <ul class="nb-chips">
            <li>{{ notebook.authorName || '匿名' }}</li>
            <li>{{ notebook.pageCount }} 页</li>
            <li v-if="notebook.assetCount">{{ notebook.assetCount }} 个附件</li>
            <li v-if="audioText">录音 {{ audioText }}</li>
            <li v-if="notebook.locked">已加密</li>
            <li v-if="updatedText">更新于 {{ updatedText }}</li>
          </ul>
        </section>

        <!-- 加密门：后端在解锁前不会下发任何 blocks -->
        <section v-if="locked" class="nb-card nb-lock">
          <p class="nb-title">这本笔记加密了</p>
          <p class="nb-note">作者设了密码，输入后可以看 60 分钟；刷新页面要重新输。</p>
          <p v-if="notebook.lockHint" class="nb-hint">提示：{{ notebook.lockHint }}</p>
          <form class="nb-lock__form" @submit.prevent="unlock">
            <input v-model="password" type="password" class="nb-input" placeholder="密码" autocomplete="off" />
            <button type="submit" class="nb-btn nb-btn--primary" :disabled="unlocking">
              {{ unlocking ? '验证中…' : '解锁' }}
            </button>
          </form>
          <p v-if="unlockError" class="nb-err">{{ unlockError }}</p>
          <p class="nb-note nb-note--tip">
            密码没有找回的办法 —— 服务端只存了校验值，解不开就是打不开。请联系作者。
          </p>
        </section>

        <template v-else>
          <nav v-if="pages.length > 1" class="nb-pages">
            <button
              v-for="(p, i) in pages"
              :key="p.id"
              type="button"
              class="nb-pages__item"
              :class="{ 'is-on': i === activePage }"
              @click="activePage = i"
            >
              {{ p.title || `第 ${i + 1} 页` }}
            </button>
          </nav>

          <section v-if="page" class="nb-card nb-page">
            <p class="nb-page__head">
              <span class="nb-page__title">{{ page.title || `第 ${activePage + 1} 页` }}</span>
              <span class="nb-page__no">{{ activePage + 1 }} / {{ pages.length }}</span>
            </p>
            <NotebookPageView :blocks="page.blocks" :assets="assets" :code="code" :token="token" />
          </section>

          <p v-if="pages.length === 0" class="nb-note nb-note--center">这本笔记还没有内容。</p>

          <div v-if="pages.length > 1" class="nb-pager">
            <button type="button" class="nb-btn" :disabled="activePage === 0" @click="activePage -= 1">← 上一页</button>
            <span class="nb-note">{{ activePage + 1 }} / {{ pages.length }}</span>
            <button
              type="button"
              class="nb-btn"
              :disabled="activePage >= pages.length - 1"
              @click="activePage += 1"
            >
              下一页 →
            </button>
          </div>
        </template>

        <p v-if="error" class="nb-err nb-err--footer">{{ error }}</p>
      </template>
    </div>
  </div>
</template>

<style scoped>
.nb-share {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  gap: 0.9rem;
}

/* ── 顶栏 ─────────────────────────────────────────────── */
.nb-top {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0 0.25rem 0.7rem;
  border-bottom: 1px solid #eef2f7;
}
.nb-brand {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  min-width: 0;
}
.nb-brand__mark {
  display: grid;
  place-items: center;
  width: 2.2rem;
  height: 2.2rem;
  border-radius: 12px;
  background: linear-gradient(140deg, #58cc02, #3f8f02);
  color: #fff;
  font-size: 1.25rem;
  line-height: 1;
}
.nb-brand__text {
  display: flex;
  flex-direction: column;
  line-height: 1.3;
  min-width: 0;
}
.nb-brand__text b {
  font-size: 0.98rem;
  letter-spacing: 0.14em;
  color: #24313f;
}
.nb-brand__text i {
  font-style: normal;
  font-size: 0.6rem;
  letter-spacing: 0.2em;
  color: #9aa8b6;
}
.nb-top__ops {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  justify-content: flex-end;
}

/* ── 滚动区 ───────────────────────────────────────────── */
.nb-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  padding: 0.1rem 0.2rem 1.6rem;
  max-width: 54rem;
  width: 100%;
  margin: 0 auto;
}

.nb-card {
  padding: 1rem 1.15rem 1.25rem;
  background: rgb(255 255 255 / 0.72);
  border: 1px solid #e5e5e5;
  border-radius: 14px;
}
.nb-card--center {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.7rem;
  padding: 2.4rem 1.2rem;
  text-align: center;
}

/* ── 头部信息 ─────────────────────────────────────────── */
.nb-hero {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 0.6rem 0.2rem 0;
}
.nb-hero__kicker {
  margin: 0;
  font-size: 0.62rem;
  letter-spacing: 0.24em;
  color: #9aa8b6;
}
.nb-hero__title {
  margin: 0;
  font-size: 1.42rem;
  line-height: 1.4;
  color: #24313f;
}
.nb-hero__desc {
  margin: 0;
  font-size: 0.86rem;
  line-height: 1.8;
  color: #566574;
}
.nb-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin: 0.35rem 0 0;
  padding: 0;
  list-style: none;
}
.nb-chips li {
  padding: 0.12rem 0.55rem;
  font-size: 0.7rem;
  color: #6b7a89;
  background: rgb(88 204 2 / 0.09);
  border: 1px solid rgb(88 204 2 / 0.22);
  border-radius: 999px;
}

/* ── 页签 / 分页 ─────────────────────────────────────── */
.nb-pages {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.nb-pages__item {
  padding: 0.34rem 0.75rem;
  font-size: 0.78rem;
  color: #4a5b6b;
  background: rgb(255 255 255 / 0.72);
  border: 1px solid #e5e5e5;
  border-radius: 999px;
  cursor: pointer;
}
.nb-pages__item.is-on {
  color: #2f6b02;
  background: rgb(88 204 2 / 0.14);
  border-color: rgb(88 204 2 / 0.45);
}
.nb-page__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.6rem;
  margin: 0 0 0.8rem;
  padding-bottom: 0.55rem;
  border-bottom: 1px solid #eef2f7;
}
.nb-page__title {
  font-size: 0.92rem;
  font-weight: 700;
  color: #24313f;
}
.nb-page__no {
  font-size: 0.7rem;
  color: #9aa8b6;
}
.nb-pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
}

/* ── 加密门 ───────────────────────────────────────────── */
.nb-lock {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  border-color: rgb(212 175 55 / 0.55);
  background: rgb(244 208 111 / 0.1);
}
.nb-lock__form {
  display: flex;
  gap: 0.45rem;
  margin-top: 0.2rem;
}
.nb-hint {
  margin: 0;
  font-size: 0.78rem;
  color: #8a6a12;
}

/* ── 通用件 ───────────────────────────────────────────── */
.nb-title {
  margin: 0;
  font-size: 1rem;
  font-weight: 700;
  color: #24313f;
}
.nb-note {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.8;
  color: #7b8896;
}
.nb-note--center {
  text-align: center;
}
.nb-note--tip {
  font-size: 0.74rem;
  color: #9aa8b6;
}
.nb-err {
  margin: 0;
  font-size: 0.78rem;
  color: #c0392b;
}
.nb-err--footer {
  text-align: center;
  padding-top: 0.3rem;
}
.nb-input {
  flex: 1;
  min-width: 0;
  padding: 0.5rem 0.7rem;
  font-size: 0.86rem;
  color: #24313f;
  background: #fff;
  border: 1px solid #dfe6ee;
  border-radius: 10px;
  outline: none;
}
.nb-input:focus {
  border-color: rgb(88 204 2 / 0.6);
}
.nb-btn {
  padding: 0.42rem 0.85rem;
  font-size: 0.8rem;
  color: #24313f;
  background: #fff;
  border: 1px solid #dfe6ee;
  border-radius: 10px;
  cursor: pointer;
}
.nb-btn:hover:not(:disabled) {
  border-color: rgb(88 204 2 / 0.5);
  color: #2f6b02;
}
.nb-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.nb-btn--primary {
  color: #fff;
  background: #58cc02;
  border-color: #4bb302;
}
.nb-btn--primary:hover:not(:disabled) {
  color: #fff;
  background: #4bb302;
}
.nb-btn--ghost {
  background: transparent;
}
</style>
