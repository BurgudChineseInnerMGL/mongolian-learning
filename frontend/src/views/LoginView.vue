<script setup lang="ts">
/**
 * 登录 / 注册 / 找回密码（/login）。
 * 三种模式共用一个表单；成功后跳到 ?redirect= 指定的页面，没有就去 /main。
 * 视觉沿用整套 HUD 语言（青线 + 深色玻璃 + 切角），并且整体是竖排的。
 *
 * P4.12 新增：
 *   · 注册时可选填密保（不填之后能在「设置 › 账号安全」补）
 *   · 「忘记密码」→ 用户名 → 密保问题 → 答案 + 新密码 → 直接登录
 *   · 注册会被"每 IP 每周 3 个账号"限制，超了后端返回 429，这里原样显示它的中文提示
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ApiError } from '@/api/client'
import { securityQuestions, recoverQuestion as askRecoverQuestion } from '@/api/auth'
import { useUserStore } from '@/stores/user'
import { clearRemembered, loadRemembered, saveRemembered } from '@/utils/rememberedLogin'
import type { SecurityQuestionMeta } from '@/types'
import T from '@/components/T.vue'
import LangSwitch from '@/components/LangSwitch.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const route = useRoute()
const router = useRouter()
const user = useUserStore()

const mode = ref<'login' | 'register' | 'recover'>('login')
const username = ref('')
const password = ref('')
const displayName = ref('')
const error = ref('')
const busy = ref(false)
/** 记住密码：把用户名密码存本机（混淆后存，见 utils/rememberedLogin.ts） */
const remember = ref(false)
/** 注册时必须勾选同意用户协议与隐私政策；后端也会校验，这里只决定按钮能不能点 */
const agree = ref(false)

/* ── 密保（注册时可选 / 找回时必填）── */
const questions = ref<SecurityQuestionMeta[]>([])
const secOn = ref(false)
const secQuestionId = ref('hometown')
const secQuestionCustom = ref('')
const secAnswer = ref('')

/* ── 找回：两步 ── */
const recoverStep = ref<1 | 2>(1)
const recoverQuestion = ref('')
const newPassword = ref('')

const isRegister = computed(() => mode.value === 'register')
const isRecover = computed(() => mode.value === 'recover')

const canSubmit = computed(() => {
  if (busy.value) return false
  if (isRecover.value) {
    if (recoverStep.value === 1) return username.value.trim().length > 0
    return secAnswer.value.trim().length > 0 && newPassword.value.length >= 6
  }
  const base = username.value.trim().length > 0 && password.value.length > 0
  if (isRegister.value) {
    // 没勾同意就不让提交：注册这件事的前提是"已被告知并同意"
    if (!agree.value) return false
    if (secOn.value) return base && secAnswer.value.trim().length > 1
  }
  return base
})

const redirectTo = computed(() => (typeof route.query.redirect === 'string' ? route.query.redirect : '/main'))

/** 上次勾过就把用户名密码填回来（只在登录模式用） */
onMounted(async () => {
  const saved = loadRemembered()
  if (saved) {
    username.value = saved.username
    password.value = saved.password
    remember.value = true
  }
  // 问题清单拿不到就退回内置那几条（后端没起时也别让注册页瘫掉）
  try {
    questions.value = (await securityQuestions()).items
  } catch {
    questions.value = [
      { id: 'hometown', text: '你出生的城市是？' },
      { id: 'primary', text: '你就读的第一所小学叫什么？' },
      { id: 'pet', text: '你养过的第一只宠物叫什么名字？' },
      { id: 'teacher', text: '给你印象最深的老师姓什么？' },
      { id: 'food', text: '你最拿手的一道菜是什么？' },
      { id: 'custom', text: '自定义问题（自己填在下面）' },
    ]
  }
})

/* 取消勾选立刻删掉，不留上一次的 —— 不然"没勾却还记着"会让人莫名其妙 */
watch(remember, (on) => {
  if (!on) clearRemembered()
})

function switchMode(next: 'login' | 'register' | 'recover') {
  mode.value = next
  error.value = ''
  recoverStep.value = 1
  recoverQuestion.value = ''
  newPassword.value = ''
  secAnswer.value = ''
  agree.value = false
}

async function submit() {
  if (!canSubmit.value) return
  error.value = ''
  busy.value = true
  try {
    if (isRecover.value) {
      if (recoverStep.value === 1) {
        // 第一步只查问题，不登录
        const res = await askRecoverQuestion(username.value.trim())
        recoverQuestion.value = res.question
        recoverStep.value = 2
        return
      }
      await user.resetPassword(username.value.trim(), secAnswer.value, newPassword.value)
      await router.replace(redirectTo.value)
      return
    }

    if (isRegister.value) {
      await user.register(
        username.value.trim(),
        password.value,
        displayName.value.trim() || undefined,
        secOn.value
          ? {
              secQuestionId: secQuestionId.value,
              secQuestionCustom: secQuestionCustom.value.trim(),
              secAnswer: secAnswer.value,
            }
          : null,
        { terms: true, privacy: true }
      )
    } else {
      await user.login(username.value.trim(), password.value)
      // 登录成功才记：密码打错时不能把它存下来
      if (remember.value) saveRemembered(username.value.trim(), password.value)
      else clearRemembered()
    }
    await router.replace(redirectTo.value)
  } catch (err) {
    // 后端返回的 message 本来就是给用户看的中文，直接用
    error.value = err instanceof ApiError ? err.message : '出了点问题，稍后再试'
    // 找回时答案错了：留在第二步，让人改答案而不是从头再来
    if (isRecover.value && recoverStep.value === 2 && err instanceof ApiError && err.status === 403) {
      secAnswer.value = ''
    }
  } finally {
    busy.value = false
  }
}

async function fetchQuestion() {
  const { recoverQuestion: ask } = await import('@/api/auth')
  const res = await ask(username.value.trim())
  return res.question
}
</script>

<template>
  <div class="auth-wrap">
    <!-- 语言切换放页面角落：登录前也得能切成英文/蒙文，否则第一次进来只看懂中文 -->
    <LangSwitch class="auth-lang" size="md" />
    <div class="auth-card">
      <header class="auth-head">
        <div class="auth-brand">
          <span class="auth-brand__cn"><T>背单词</T></span>
          <span class="auth-brand__en">MONGOLIAN WORDS</span>
        </div>
        <div v-if="!isRecover" class="auth-tabs">
          <button
            type="button"
            class="auth-tab"
            :class="{ 'is-active': mode === 'login' }"
            @click="switchMode('login')"
          >
            <T>登录</T>
          </button>
          <button
            type="button"
            class="auth-tab"
            :class="{ 'is-active': mode === 'register' }"
            @click="switchMode('register')"
          >
            <T>注册</T>
          </button>
        </div>
        <button v-else type="button" class="auth-tab" @click="switchMode('login')"><T>← 返回登录</T></button>
      </header>

      <form class="auth-form" @submit.prevent="submit">
        <!-- 用户名：三种模式都要 -->
        <label class="field">
          <span class="field__key">{{ t(isRecover ? '要找回的账号' : '用户名') }}</span>
          <input
            v-model="username"
            type="text"
            autocomplete="username"
            data-dir="off"
            :placeholder="t('3–20 位字母、数字或下划线')"
            :disabled="busy || (isRecover && recoverStep === 2)"
          />
        </label>

        <!-- 密码：登录 / 注册要 -->
        <label v-if="!isRecover" class="field">
          <span class="field__key"><T>密码</T></span>
          <input
            v-model="password"
            type="password"
            data-dir="off"
            :autocomplete="isRegister ? 'new-password' : 'current-password'"
            :placeholder="t('至少 6 位')"
            :disabled="busy"
          />
        </label>

        <label v-if="isRegister" class="field">
          <span class="field__key"><T>昵称</T><em><T>（可留空）</T></em></span>
          <input
            v-model="displayName"
            type="text"
            data-dir="off"
            :placeholder="t('显示在导航栏里的名字')"
            :disabled="busy"
          />
        </label>

        <!-- ── 注册：可选密保 ─────────────────────────────── -->
        <div v-if="isRegister" class="sec-block">
          <label class="remember">
            <input v-model="secOn" type="checkbox" :disabled="busy" />
            <span class="remember__key"><T>同时设置密保</T></span>
          </label>
          <p class="remember-note"><T>不设也能用，忘了密码就只能找站长；设了以后能自己重设。</T></p>

          <template v-if="secOn">
            <label class="field">
              <span class="field__key"><T>密保问题</T></span>
              <select v-model="secQuestionId" class="sec-select" :disabled="busy">
                <option v-for="q in questions" :key="q.id" :value="q.id">{{ q.text }}</option>
              </select>
            </label>
            <label v-if="secQuestionId === 'custom'" class="field">
              <span class="field__key"><T>自己写问题</T></span>
              <input v-model="secQuestionCustom" type="text" data-dir="off" maxlength="80" :disabled="busy" />
            </label>
            <label class="field">
              <span class="field__key"><T>答案</T><em><T>（记住它）</T></em></span>
              <input v-model="secAnswer" type="text" data-dir="off" maxlength="120" :disabled="busy" />
            </label>
          </template>
        </div>

        <!-- ── 找回：第二步 ──────────────────────────────── -->
        <template v-if="isRecover && recoverStep === 2">
          <p class="sec-question">{{ recoverQuestion }}</p>
          <label class="field">
            <span class="field__key"><T>密保答案</T></span>
            <input v-model="secAnswer" type="text" data-dir="off" maxlength="120" :disabled="busy" />
          </label>
          <label class="field">
            <span class="field__key"><T>新密码</T></span>
            <input
              v-model="newPassword"
              type="password"
              data-dir="off"
              autocomplete="new-password"
              :placeholder="t('至少 6 位')"
              :disabled="busy"
            />
          </label>
        </template>

        <!-- 记住密码：只是把用户名密码存在本机浏览器里（登录成功后才写、取消勾选立刻删） -->
        <label v-if="!isRegister && !isRecover" class="remember" :title="t('把用户名密码存在本机浏览器里，下次打开自动填上')">
          <input v-model="remember" type="checkbox" :disabled="busy" />
          <span class="remember__key"><T>记住密码</T></span>
        </label>
        <p v-if="!isRegister && !isRecover && remember" class="remember-note">
          <T>密码存在这台浏览器里（只是混淆、不是加密）—— 公用电脑上别勾。</T>
        </p>

        <!-- 注册同意：条款页必须真的能点开，勾选才有意义 -->
        <label v-if="isRegister" class="remember agree-row">
          <input v-model="agree" type="checkbox" :disabled="busy" />
          <span class="remember__key">
            <T flat>我已阅读并同意</T>
            <RouterLink to="/terms" target="_blank" class="agree-link">《<T flat>用户协议</T>》</RouterLink>
            <T flat>和</T>
            <RouterLink to="/privacy" target="_blank" class="agree-link">《<T flat>隐私政策</T>》</RouterLink>
          </span>
        </label>

        <p v-if="error" class="auth-error">{{ error }}</p>

        <button type="submit" class="auth-submit" :disabled="!canSubmit">
          <span v-if="busy"><T>处理中…</T></span>
          <span v-else-if="isRecover">{{ t(recoverStep === 1 ? '下一步' : '重设并进入') }}</span>
          <span v-else>{{ t(isRegister ? '注册并进入' : '进入') }}</span>
        </button>

        <button
          v-if="!isRegister && !isRecover"
          type="button"
          class="auth-link"
          @click="switchMode('recover')"
        >
          <T>忘记密码？</T>
        </button>
        <button
          v-if="isRecover && recoverStep === 2"
          type="button"
          class="auth-link"
          @click="recoverStep = 1"
        >
          <T>← 换个账号 / 重新开始</T>
        </button>
      </form>

      <footer class="auth-foot">
        <span v-if="isRegister"><T>同一网络每周最多注册 3 个账号。</T></span>
        <span v-else-if="isRecover"><T>没设密保的账号请联系站长重置密码。</T></span>
        <span v-else><T>用你的账号登录，或点上方注册。</T></span>
        <RouterLink to="/" class="auth-back"><T>← 返回首页</T></RouterLink>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.auth-lang {
  position: fixed;
  top: 1rem;
  right: 1rem;
  z-index: 20;
}

.auth-wrap {
  display: flex;
  flex: 1;
  min-height: 0;
  align-items: center;
  justify-content: center;
}

.auth-card {
  width: min(28rem, 100%);
  /* 竖排后内容会比横排高不少：限制高度并允许卡片内部滚动，
     保证「进入」按钮和页脚永远不会被挤出屏幕。
     这里必须用 vh 而不是 100% —— 父容器高度是不确定的，
     百分比 max-height 会被当成 none，等于没写（踩过）。
     13rem ≈ <main> 的 pt-24 + pb-24 再加一点余量。 */
  max-height: calc(100vh - 13rem);
  overflow-y: auto;
  padding: 2.25rem 2.25rem 1.75rem;
  background: linear-gradient(165deg, rgb(7 30 38 / 0.88), rgb(4 14 22 / 0.92));
  border: 1px solid rgb(88 204 2 / 0.3);
  clip-path: polygon(22px 0, 100% 0, 100% calc(100% - 22px), calc(100% - 22px) 100%, 0 100%, 0 22px);
  filter: drop-shadow(0 0 26px rgb(60 200 200 / 0.22));
}

.auth-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding-bottom: 1.25rem;
  border-bottom: 1px solid rgb(88 204 2 / 0.18);
}
.auth-brand {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}
.auth-brand__cn {
  font-size: 1.25rem;
  letter-spacing: 0.2em;
  color: #3c3c3c;
  text-shadow: 0 0 12px rgb(88 204 2 / 0.6);
}
.auth-brand__en {
  font-size: 0.55rem;
  letter-spacing: 0.26em;
  color: rgb(158 240 226 / 0.6);
}

.auth-tabs {
  display: flex;
  gap: 0.35rem;
}
.auth-tab {
  padding: 0.35rem 0.8rem;
  border: 1px solid rgb(88 204 2 / 0.3);
  background: transparent;
  color: rgb(190 235 230 / 0.75);
  font-size: 0.8rem;
  letter-spacing: 0.16em;
  cursor: pointer;
  transition:
    background-color 0.2s ease,
    color 0.2s ease,
    border-color 0.2s ease;
}
.auth-tab:hover {
  border-color: rgb(88 204 2 / 0.6);
  color: #3c3c3c;
}
.auth-tab.is-active {
  background: rgb(88 204 2 / 0.16);
  border-color: #58cc02;
  /* 原来是 #3c3c3c：深灰字压在深绿底上，几乎看不见 */
  color: #eaffd8;
}

.auth-form {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  padding: 1.5rem 0 1rem;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.field__key {
  font-size: 0.72rem;
  letter-spacing: 0.2em;
  color: rgb(158 240 226 / 0.8);
}
.field__key em {
  font-style: normal;
  color: rgb(158 240 226 / 0.45);
}
.field input {
  padding: 0.75rem 0.9rem;
  border: 1px solid rgb(88 204 2 / 0.3);
  background: rgb(4 14 22 / 0.7);
  color: #3c3c3c;
  font-size: 0.95rem;
  letter-spacing: 0.05em;
  outline: none;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}
.field input::placeholder {
  color: rgb(150 200 200 / 0.4);
}
.field input:focus {
  border-color: #58cc02;
  box-shadow: 0 0 0 1px rgb(88 204 2 / 0.35), 0 0 18px rgb(88 204 2 / 0.22);
}
.field input:disabled {
  opacity: 0.6;
}

/* 密保：问题是个下拉框 —— 原生 select 竖过来没法点，这里强制横排，
   并在竖排布局里占一整行（宽度写死，别让它把列挤歪）。 */
.sec-block {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  padding: 0.7rem 0.85rem;
  border: 1px dashed rgb(88 204 2 / 0.28);
  background: rgb(88 204 2 / 0.05);
}
.sec-select {
  writing-mode: horizontal-tb !important;
  width: min(100%, 16rem);
  padding: 0.5rem 0.6rem;
  border: 1px solid rgb(88 204 2 / 0.3);
  background: rgb(4 14 22 / 0.9);
  color: #3c3c3c;
  font-size: 0.85rem;
  outline: none;
}
.sec-select:focus {
  border-color: #58cc02;
}
/* 找回时显示的问题：跟着整体竖排，字号大一点 */
.sec-question {
  margin: 0;
  padding: 0.6rem 0.8rem;
  border-left: 2px solid #58cc02;
  background: rgb(88 204 2 / 0.08);
  color: #3c3c3c;
  font-size: 0.9rem;
  letter-spacing: 0.08em;
}

.auth-error {
  margin: 0;
  padding: 0.6rem 0.8rem;
  border-left: 2px solid #ff8f8f;
  background: rgb(255 120 120 / 0.1);
  color: #ffd3d3;
  font-size: 0.82rem;
  letter-spacing: 0.04em;
}

/* ── 记住密码 ──────────────────────────────────────────────────
   整个登录表单是竖排的（输入框竖着放），但勾选框竖过来就没法点了 ——
   所以这一小块保持横排，作为一行里的一个紧凑单元。 */
.remember {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  cursor: pointer;
}
.remember input {
  width: 1rem;
  height: 1rem;
  accent-color: #58cc02;
  cursor: pointer;
}

/* 注册同意行：条款名要能点开看，所以用绿色下划线而不是普通文字 */
.agree-row {
  align-items: flex-start;
  gap: 0.4rem;
  line-height: 1.5;
}
.agree-row input {
  margin-top: 0.15rem;
  flex: none;
}
.agree-link {
  color: #2f7d32;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.agree-link:hover {
  color: #1b5e20;
}
.remember__key {
  font-size: 0.72rem;
  letter-spacing: 0.18em;
  color: rgb(158 240 226 / 0.8);
  white-space: nowrap;
}
/* 勾上才提示（不勾就不用占地方） */
.remember-note {
  flex: 1 1 100%;
  margin: 0;
  font-size: 0.68rem;
  line-height: 1.6;
  color: rgb(180 225 220 / 0.55);
}
.remember,
.remember *,
.remember-note {
  writing-mode: horizontal-tb !important;
  text-orientation: mixed;
}

.auth-submit {
  margin-top: 0.25rem;
  padding: 0.85rem 1rem;
  align-self: flex-start;
  border: 1px solid #58cc02;
  background: rgb(88 204 2 / 0.14);
  color: #3c3c3c;
  font-size: 1rem;
  letter-spacing: 0.3em;
  cursor: pointer;
  text-shadow: 0 0 12px rgb(88 204 2 / 0.7);
  transition: background-color 0.2s ease, box-shadow 0.2s ease;
}
.auth-submit:hover:not(:disabled) {
  background: rgb(88 204 2 / 0.26);
  box-shadow: 0 0 22px rgb(88 204 2 / 0.35);
}
.auth-submit:disabled {
  opacity: 0.45;
  cursor: default;
}

.auth-link {
  align-self: flex-start;
  padding: 0;
  border: 0;
  background: transparent;
  color: rgb(158 240 226 / 0.7);
  font-size: 0.74rem;
  letter-spacing: 0.1em;
  text-decoration: underline dotted;
  cursor: pointer;
}
.auth-link:hover {
  color: #58cc02;
}

.auth-foot {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding-top: 1rem;
  border-top: 1px solid rgb(88 204 2 / 0.14);
  font-size: 0.72rem;
  letter-spacing: 0.04em;
  color: rgb(180 225 220 / 0.6);
}
.auth-foot code {
  font-family: ui-monospace, "Consolas", monospace !important;
  color: #58cc02;
}
.auth-back {
  color: #58cc02;
  text-decoration: none;
}
.auth-back:hover {
  text-shadow: 0 0 10px rgb(88 204 2 / 0.8);
}

/* ═══════════ 竖排：贴合传统蒙文 ═══════════════════════════════
   蒙文（以及传统汉文）是竖写的：从上到下成列、列从左到右。
   输入框也跟着竖过来 —— "宽度"变成一列的粗细，用高度换宽度。 */
.auth-brand__cn,
.auth-brand__en,
.field__key,
.auth-foot,
.auth-error,
.sec-question {
  writing-mode: vertical-lr;
  text-orientation: mixed;
}
.field__key {
  flex: 0 0 auto;
}
.field {
  flex-direction: row;
  align-items: flex-start;
  gap: 0.75rem;
}
.field input {
  writing-mode: vertical-lr;
  width: 2.8rem;
  height: 8rem;
  text-align: start;
}
.auth-error {
  max-height: 10rem;
}
.sec-question {
  max-height: 12rem;
  align-self: flex-start;
}
.auth-foot {
  max-height: 12rem;
  flex-direction: row;
  gap: 1.25rem;
}
.auth-form {
  flex-direction: row;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 1.75rem;
}
/* 密保块：内部仍是竖排的问答，但整块占满一行（下拉框要横向空间） */
.sec-block {
  flex: 1 1 100%;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 1.1rem;
}
.sec-block .remember,
.sec-block .remember-note {
  flex: 1 1 100%;
}
.sec-question {
  flex: 1 1 100%;
}
@media (max-width: 860px) {
  .field input {
    height: 7rem;
  }
}

/* ═══════════ 手机：登录页改横排 ═══════════════════════════════
   这套表单在桌面是**竖排**设计（蒙文从上到下成列），390px 上会变成一根
   几百像素高的柱子、按钮被挤出屏幕。手机上换成常规横排表单。 */
@media (max-width: 760px) {
  .auth-wrap {
    align-items: flex-start;
    /* 顶部留出语言切换器的高度，别压在卡片上 */
    padding: calc(3.2rem + env(safe-area-inset-top)) 0.75rem max(0.75rem, env(safe-area-inset-bottom));
  }

  .auth-card {
    width: 100%;
    max-height: none;
    padding: 1.25rem 1.15rem 1.1rem;
    border-radius: 14px;
    clip-path: none;
  }

  .auth-brand__cn,
  .auth-brand__en,
  .field__key,
  .auth-foot,
  .auth-error,
  .sec-question {
    writing-mode: horizontal-tb;
    max-height: none;
  }

  .auth-brand__en {
    letter-spacing: 0.18em;
  }

  .auth-form {
    flex-direction: column;
    align-items: stretch;
    gap: 0.9rem;
  }

  .field {
    flex-direction: column;
    align-items: stretch;
    gap: 0.3rem;
  }

  .field input {
    writing-mode: horizontal-tb;
    width: 100%;
    height: 2.9rem;
    text-align: start;
  }

  .auth-foot {
    flex-direction: column;
    align-items: flex-start;
    gap: 0.5rem;
  }

  /* 这两块在深色卡片上用 #3c3c3c 配绿色外发光 —— 桌面大字号是霓虹效果，
     手机上糊成一团看不清，改成实色 */
  .auth-brand__cn {
    color: #e9ffd6;
    text-shadow: 0 0 10px rgb(88 204 2 / 0.35);
  }

  .auth-submit {
    width: 100%;
    padding: 0.75rem 1rem;
    background: #58cc02;
    color: #062310;
    text-shadow: none;
    border-radius: 8px;
  }

  /* 这两块在深色卡片上用 #3c3c3c 配绿色外发光 —— 桌面大字号是霓虹效果，
     手机上糊成一团看不清，改成实色 */
  .auth-brand__cn {
    color: #e9ffd6;
    text-shadow: 0 0 10px rgb(88 204 2 / 0.35);
  }

  .auth-submit {
    width: 100%;
    padding: 0.75rem 1rem;
    background: #58cc02;
    color: #062310;
    text-shadow: none;
    border-radius: 8px;
  }

  .sec-block {
    flex-direction: column;
    align-items: stretch;
  }
}

/* ═══════════ 手机：登录页改横排 ═══════════════════════════════
   这套表单在桌面是**竖排**设计（蒙文从上到下成列），390px 上会变成一根
   几百像素高的柱子、按钮被挤出屏幕。手机上换成常规横排表单。 */
@media (max-width: 760px) {
  .auth-wrap {
    align-items: flex-start;
    /* 顶部留出语言切换器的高度，别压在卡片上 */
    padding: calc(3.2rem + env(safe-area-inset-top)) 0.75rem max(0.75rem, env(safe-area-inset-bottom));
  }

  .auth-card {
    width: 100%;
    max-height: none;
    padding: 1.25rem 1.15rem 1.1rem;
    border-radius: 14px;
    clip-path: none;
  }

  .auth-brand__cn,
  .auth-brand__en,
  .field__key,
  .auth-foot,
  .auth-error,
  .sec-question {
    writing-mode: horizontal-tb;
    max-height: none;
  }

  .auth-brand__en {
    letter-spacing: 0.18em;
  }

  .auth-form {
    flex-direction: column;
    align-items: stretch;
    gap: 0.9rem;
  }

  .field {
    flex-direction: column;
    align-items: stretch;
    gap: 0.3rem;
  }

  .field input {
    writing-mode: horizontal-tb;
    width: 100%;
    height: 2.9rem;
    text-align: start;
  }

  .auth-foot {
    flex-direction: column;
    align-items: flex-start;
    gap: 0.5rem;
  }

  /* 这两块在深色卡片上用 #3c3c3c 配绿色外发光 —— 桌面大字号是霓虹效果，
     手机上糊成一团看不清，改成实色 */
  .auth-brand__cn {
    color: #e9ffd6;
    text-shadow: 0 0 10px rgb(88 204 2 / 0.35);
  }

  .auth-submit {
    width: 100%;
    padding: 0.75rem 1rem;
    background: #58cc02;
    color: #062310;
    text-shadow: none;
    border-radius: 8px;
  }

  /* 这两块在深色卡片上用 #3c3c3c 配绿色外发光 —— 桌面大字号是霓虹效果，
     手机上糊成一团看不清，改成实色 */
  .auth-brand__cn {
    color: #e9ffd6;
    text-shadow: 0 0 10px rgb(88 204 2 / 0.35);
  }

  .auth-submit {
    width: 100%;
    padding: 0.75rem 1rem;
    background: #58cc02;
    color: #062310;
    text-shadow: none;
    border-radius: 8px;
  }

  .sec-block {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
