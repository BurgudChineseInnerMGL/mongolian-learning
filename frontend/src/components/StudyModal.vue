<script setup lang="ts">
/**
 * 背单词弹窗。
 *
 * 本来是嵌在「学习」面板里的一整块，现在整体搬进弹窗：
 * 面板只留「开始背诵」按钮，答题、反馈、详细信息都在这里。
 *
 * 与面板版的三点不同：
 *   1. 有明确的关闭按钮 / 点遮罩关闭
 *   2. 结束页给「再来一轮」，不用回面板
 *   3. 样式自带浅色主题，不依赖面板的覆盖层
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import { hasMn, mnWords } from '@/utils/mongolian'
import { searchEntries } from '@/api/wordbooks'
import { buildWeakBook } from '@/api/study'
import MnText from '@/components/MnText.vue'
import { noteBlocks } from '@/utils/noteBlocks'
import type { WordbookEntry } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'lookup-form', form: string): void }>()

const session = useSessionStore()

const detailOpen = ref(false)
const related = ref<WordbookEntry | null>(null)
const relatedMsg = ref('')

/** 「生成错词本」的反馈 */
const buildMsg = ref('')
const building = ref(false)

/**
 * 关闭前先把没报完的时长交上去 —— 否则"看了一半就关"的那几十秒会丢。
 * 用 await 但要保证即使接口失败也能关（flushTime 内部已经吞掉错误）。
 */
async function closeModal() {
  await session.flushTime()
  emit('close')
}

async function makeWeakBook() {
  if (building.value) return
  building.value = true
  buildMsg.value = ''
  try {
    const res = await buildWeakBook()
    buildMsg.value = res.added
      ? `已${res.created ? '生成' : '更新'}「${res.bookName}」，新增 ${res.added} 条（共 ${res.total} 条）`
      : `「${res.bookName}」已经是最新的（共 ${res.total} 条）`
  } catch (err) {
    buildMsg.value = err instanceof Error ? err.message : '生成失败'
  } finally {
    building.value = false
  }
}

/** 把蒙文句拆成可点的词 —— 与列表页共用同一套切分规则（含 NNBSP+ZWJ 后缀） */
const wordTokens = (text: string) => mnWords(text)

/** 每换一张就重置「详细信息」的展开与关联查询结果 */
watch(
  () => session.index,
  () => {
    detailOpen.value = false
    related.value = null
    relatedMsg.value = ''
  }
)

// 打开时如果还没队列，自动拉一次
watch(
  () => props.open,
  (open) => {
    if (open && !session.current && !session.finished && !session.loading) void session.load()
  },
  { immediate: true }
)

/** 「变形」里点一个词形 → 在词库里找对应词条（变形关联） */
async function lookupForm(form: string) {
  const needle = form.trim()
  if (!needle) return
  detailOpen.value = true
  related.value = null
  relatedMsg.value = ''
  try {
    const found = (await searchEntries(needle)).items
    if (found.length > 0) related.value = found[0] ?? null
    else relatedMsg.value = `词库里还没有单独收录「${needle}」`
  } catch {
    relatedMsg.value = '查询失败，请稍后再试'
  } finally {
    // 让 MainView 也感知（它需要做同款查询时用）
    emit('lookup-form', needle)
  }
}

const todayLeft = computed(() => session.remaining)

/**
 * 拼写 / 填空的输入框。
 *
 * 两件事必须在这里做，别处做不了：
 *   ① 输入法组字时不能在回车那一刻判分 —— 蒙文/中文输入法都用回车确认候选词，
 *      不挡的话「刚选完字就判分」，而且判的是选字前的半截内容。
 *      所以统一走 keydown 并检查 isComposing（keyup 时组字已经结束，挡不住）。
 *   ② 换到下一张、或从别的题型切回来时自动聚焦 —— 不用再点一下输入框。
 */
const inputEl = ref<HTMLInputElement | null>(null)

function onEnter(e: KeyboardEvent) {
  if (e.isComposing) return
  e.preventDefault()
  if (session.feedback === 'none') session.checkInput()
  else void session.next()
}

watch(
  () => [props.open, session.index, session.mode, session.feedback] as const,
  async () => {
    if (!props.open) return
    if (session.mode !== 'spell' && session.mode !== 'cloze') return
    if (session.feedback !== 'none') return
    await nextTick()
    inputEl.value?.focus()
  },
  { immediate: true }
)

/** 长释义（词典条目常常一大段）压小一点，否则题干比题目还抢眼 */
const longMeaning = computed(() => (session.answerText ?? '').length > 60)

/**
 * 填空题干按空位切开。
 *
 * 后端把被挖掉的词换成一串 U+1801（蒙古文省略号），好处是不切断竖排；
 * 但省略号在一列蒙文里太不显眼，用户常看不出来空在哪。所以在这里再切一刀，
 * 把每个空位渲染成一个虚线小槽 —— 切的是空位字符，不是词，不会破坏整形。
 */
const clozeParts = computed(() => String(session.current?.cloze ?? '').split(/\u1801+/))

/**
 * 键盘操作（只在弹窗打开、且焦点不在输入框里时生效）：
 *   复习卡：空格 = 显示答案，答案出来后 1/2/3 = 忘了 / 认识 / 很简单
 *   选择题：1–4 = 选第 n 个选项，答完回车进下一张
 *   拼写/填空：回车本来就是提交，答完后回车进下一张
 */
function onKey(e: KeyboardEvent) {
  if (!props.open || session.finished || !session.current) return
  const el = e.target as HTMLElement | null
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return

  if (session.mode === 'card') {
    if (e.code === 'Space') {
      e.preventDefault()
      if (!session.revealed) session.reveal()
      return
    }
    if (session.revealed && (e.key === '1' || e.key === '2' || e.key === '3')) {
      e.preventDefault()
      void session.next(e.key === '1' ? 'again' : e.key === '2' ? 'good' : 'easy')
    }
    return
  }

  if (session.mode === 'choice' && session.feedback === 'none') {
    const n = Number(e.key)
    const options = session.current.options ?? []
    if (Number.isInteger(n) && n >= 1 && n <= options.length) {
      e.preventDefault()
      const opt = options[n - 1]
      if (opt) session.pickOption(opt)
    }
    return
  }

  // 已经判完分：回车 / 空格 = 下一张
  if (session.feedback !== 'none' && (e.key === 'Enter' || e.code === 'Space')) {
    e.preventDefault()
    void session.next()
  }
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  // 组件被销毁（换页、退出登录）时也把时长交上去
  void session.flushTime()
})

/** 由父组件关掉（比如点遮罩以外的入口）时，同样补报时长 */
watch(
  () => props.open,
  (open) => {
    if (!open) void session.flushTime()
  }
)
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="sm-mask" @click.self="closeModal">
      <section class="sm" role="dialog" aria-modal="true">
        <!-- 顶栏：进度 + 本轮用时 + 关闭 -->
        <header class="sm__head">
          <div class="sm__title">
            <span class="sm__title-cn"><T>背单词</T></span>
            <span class="sm__title-en">STUDY</span>
            <span v-if="session.scope === 'weak'" class="sm__scope"><T>错词专项</T></span>
          </div>
          <div class="sm__progress">
            剩余 {{ todayLeft }} 张 · 第 {{ Math.min(session.index + 1, session.total) }} / {{ session.total }} 张 ·
            已答 {{ session.answered }}
            <span v-if="session.requeued" class="sm__requeue">· 重排 {{ session.requeued }}</span>
            <span v-if="session.wrongCount" class="sm__wrong">· 错 {{ session.wrongCount }}</span>
            <span class="sm__clock" :title="t('本轮用时（按每张卡停留时间累计）')">{{ session.durationText }}</span>
          </div>
          <button type="button" class="sm__x" :title="t('关闭')" @click="closeModal">✕</button>
        </header>

        <div class="sm__body">
          <p v-if="session.error" class="sm__note">{{ session.error }}</p>
          <p v-else-if="session.loading" class="sm__note"><T>加载队列中…</T></p>

          <!-- 结束 -->
          <template v-else-if="session.finished">
            <p class="sm__done">
              <template v-if="session.answered"><T>本轮完成</T> ✓</template>
              <template v-else><T>计划内的词都背完了。想多背就把「每日复习」调大，或去「词库」加词条。</T></template>
            </p>

            <!-- 本轮成绩单：作答次数 / 正确率 / 用时 / 错词 -->
            <div v-if="session.answered" class="sm__summary">
              <div class="sm__summary-item">
                <b>{{ session.submissions }}</b>
                <span><T>次作答</T></span>
              </div>
              <div class="sm__summary-item">
                <b>{{ session.accuracy }}%</b>
                <span><T>正确率</T></span>
              </div>
              <div class="sm__summary-item">
                <b>{{ session.durationText }}</b>
                <span><T>用时</T></span>
              </div>
              <div class="sm__summary-item">
                <b>{{ session.wrongCount }}</b>
                <span><T>错词</T></span>
              </div>
            </div>
            <p v-if="session.answered" class="sm__note">
              <template v-if="session.requeued">其中 {{ session.requeued }} 张在本轮里又考了一遍（答错的会排回队尾）。</template>
              <template v-if="session.overridden">有 {{ session.overridden }} 张是你自己判对的（写法不同）。</template>
              <template v-if="session.softCount">有 {{ session.softCount }} 张只差空格或连写符，已按对处理。</template>
              <template v-if="session.weakTotal">错词本里现在共 {{ session.weakTotal }} 个词，连对 2 次会自动移出。</template>
            </p>

            <div class="sm__actions">
              <button
                v-if="session.wrongCount > 0"
                type="button"
                class="sm-btn sm-btn--again"
                @click="session.retryWrong()"
              ><T>只练错词</T>（{{ session.wrongCount }}）</button>
              <button type="button" class="sm-btn" :disabled="building" @click="makeWeakBook">
                {{ t(building ? '生成中…' : '生成错词本') }}
              </button>
              <button type="button" class="sm-btn sm-btn--primary" @click="session.reload()"><T>再来一轮</T></button>
              <button type="button" class="sm-btn" @click="closeModal"><T>关闭</T></button>
            </div>
            <p v-if="buildMsg" class="sm__note">{{ buildMsg }}</p>
          </template>

          <!-- 答题 -->
          <template v-else-if="session.current">
            <!-- 题型切换：只显示计划里启用的；这个词没有数据支撑的置灰 -->
            <div class="sm__modes">
              <button
                v-if="session.modeAllowed('card')"
                type="button"
                :class="{ 'is-on': session.mode === 'card' }"
                @click="session.setMode('card')"
              ><T>复习卡</T></button>
              <button
                v-if="session.modeAllowed('choice')"
                type="button"
                :class="{ 'is-on': session.mode === 'choice' }"
                :disabled="!session.modeUsable('choice')"
                @click="session.setMode('choice')"
              ><T>词义选择</T></button>
              <button
                v-if="session.modeAllowed('spell')"
                type="button"
                :class="{ 'is-on': session.mode === 'spell' }"
                :disabled="!session.modeUsable('spell')"
                @click="session.setMode('spell')"
              ><T>拼写</T></button>
              <button
                v-if="session.modeAllowed('cloze')"
                type="button"
                :class="{ 'is-on': session.mode === 'cloze' }"
                :disabled="!session.modeUsable('cloze')"
                @click="session.setMode('cloze')"
              ><T>例句填空</T></button>
            </div>

            <!-- ① 复习卡 -->
            <template v-if="session.mode === 'card'">
              <div class="sm__word">{{ session.current.text }}</div>
              <p v-if="!session.revealed" class="sm__hint"><T>先在心里回想意思，再点「显示答案」</T></p>
              <div v-if="session.revealed" class="sm__answer">
                <p v-if="session.current.phonetic" class="sm__phon">/{{ session.current.phonetic }}/</p>
                <p v-if="session.current.meaning" class="sm__meaning">{{ session.current.meaning }}</p>
                <div v-if="session.current.examples?.length" class="detail">
                  <span class="detail__label"><T>例句</T></span>
                  <p v-for="(ex, i) in session.current.examples" :key="'ce' + i" class="detail__line">
                    <!-- 背诵时例句里的词**不做成可点按钮**：点一下就查到答案了 -->
                    <span class="detail__mn--words"><MnText :text="ex.mn" /></span>
                    <span class="detail__zh">{{ ex.zh }}</span>
                    <span v-if="ex.source" class="detail__source">— {{ ex.source }}</span>
                  </p>
                </div>
                <div v-if="session.current.phrases?.length" class="detail">
                  <span class="detail__label"><T>词组</T></span>
                  <p v-for="(p, i) in session.current.phrases" :key="'cp' + i" class="detail__line">
                    <span class="detail__mn--words"><MnText :text="p.text" /></span>
                    <span class="detail__zh">{{ p.zh }}</span>
                  </p>
                </div>
                <div class="sm__actions">
                  <button type="button" class="sm-btn" @click="detailOpen = !detailOpen">
                    {{ t(detailOpen ? '收起详细信息' : '详细信息') }}
                  </button>
                </div>
                <div v-if="detailOpen" class="sm__detail">
                  <div v-if="session.current.forms?.length" class="detail">
                    <span class="detail__label"><T>变形</T></span>
                    <p v-for="(f, i) in session.current.forms" :key="'df' + i" class="detail__line">
                      <span class="detail__tag">{{ f.label }}</span>
                      <button type="button" class="sm-btn sm-btn--mini" @click="lookupForm(f.form)">{{ f.form }}</button>
                      <span v-if="f.note" class="detail__zh">{{ f.note }}</span>
                    </p>
                  </div>
                  <p v-if="related" class="sm__note">
                    关联到词库里的「{{ related.text }}」：{{ related.meaning || '（没有释义）' }}
                  </p>
                  <p v-else-if="relatedMsg" class="sm__note">{{ relatedMsg }}</p>
                </div>
                <div v-if="session.current.note" class="note-blocks">
                  <p
                    v-for="(block, bi) in noteBlocks(session.current.note)"
                    :key="bi"
                    :class="block.vertical ? 'note-blocks__mn' : 'note-blocks__ht'"
                  >{{ block.text }}</p>
                </div>
              </div>
              <div class="sm__actions">
                <button v-if="!session.revealed" type="button" class="sm-btn sm-btn--primary" @click="session.reveal()"><T>显示答案</T></button>
                <template v-else>
                  <button type="button" class="sm-btn sm-btn--again" @click="session.next('again')"><T>忘了</T></button>
                  <button type="button" class="sm-btn" @click="session.next('good')"><T>认识</T></button>
                  <button type="button" class="sm-btn sm-btn--easy" @click="session.next('easy')"><T>很简单</T></button>
                </template>
              </div>
            </template>

            <!-- ② 词义选择 -->
            <template v-else-if="session.mode === 'choice'">
              <div class="sm__word">{{ session.current.text }}</div>
              <div class="sm__options">
                <button
                  v-for="opt in session.current.options"
                  :key="opt"
                  type="button"
                  class="sm__option"
                  :class="{
                    'is-right': session.feedback !== 'none' && opt === session.answerText,
                    'is-wrong': opt === session.picked && opt !== session.answerText,
                  }"
                  :disabled="session.feedback !== 'none'"
                  @click="session.pickOption(opt)"
                >{{ opt }}</button>
              </div>
            </template>

            <!-- ③④ 拼写 / 例句填空：题干不同，输入与判分完全共用一套 -->
            <template v-else>
              <!-- 拼写：只给释义，不给任何蒙文提示 -->
              <p
                v-if="session.mode === 'spell'"
                class="sm__meaning-big"
                :class="{ 'is-long': longMeaning }"
              >{{ session.answerText || '（这个词条还没写释义）' }}</p>
              <!-- 填空：例句里挖掉这个词。蒙文段交给 MnText 竖排，
                   空位单独渲染成一个虚线槽（切的是空位字符，不切断竖排） -->
              <div v-else class="sm__cloze">
                <template v-for="(part, i) in clozeParts" :key="i">
                  <span v-if="i > 0" class="sm__blank" />
                  <MnText :text="part" />
                </template>
              </div>

              <div class="sm__input-row">
                <input
                  ref="inputEl"
                  v-model="session.input"
                  class="sm__input"
                  :class="{
                    'is-right': session.feedback === 'right',
                    'is-wrong': session.feedback === 'wrong',
                  }"
                  :readonly="session.feedback !== 'none'"
                  :placeholder="t(session.mode === 'spell' ? '拼出这个词' : '填出空里的那个词')"
                  maxlength="200"
                  autocomplete="off"
                  autocapitalize="off"
                  autocorrect="off"
                  spellcheck="false"
                  @keydown.enter="onEnter"
                  @input="session.inputMsg = ''"
                />
                <button
                  type="button"
                  class="sm-btn sm-btn--primary"
                  :disabled="session.feedback === 'none' && !session.inputFilled"
                  @click="session.feedback === 'none' ? session.checkInput() : session.next()"
                ><T :k="session.feedback === 'none' ? '检查' : '下一张 →'" /></button>
              </div>

              <!-- 输入框里的蒙文是被"横着塞"进去的（竖排文字在任何 input 里都会被压扁），
                   打长一点的词组根本看不清。所以边打边在下面竖排显示一遍。 -->
              <div v-if="session.feedback === 'none' && hasMn(session.input)" class="sm__typed">
                <MnText :text="session.input" />
              </div>

              <div v-if="session.feedback === 'none'" class="sm__tools">
                <button type="button" class="sm__tool" @click="session.useHint()"><T>提示</T></button>
                <button type="button" class="sm__tool" @click="session.giveUp()"><T>不会，看答案</T></button>
                <span v-if="session.hintText" class="sm__hint-text">{{ session.hintText }}</span>
              </div>
              <p v-if="session.inputMsg" class="sm__input-msg">{{ session.inputMsg }}</p>
            </template>

            <!-- 判分反馈 -->
            <p v-if="session.feedback === 'right'" class="sm__fb sm__fb--right">
              <T>✓ 答对了</T>
              <span v-if="session.lastCheck?.kind === 'soft'" class="sm__fb-note">
                <T>空格 / 连写符写得不一样，已按对处理</T>
              </span>
              <span v-else-if="session.lastCheck?.kind === 'alternate'" class="sm__fb-note">
                <T>写的是西里尔对照，这次算对；下次试试蒙文</T>
              </span>
              <span v-else-if="session.hintUsed" class="sm__fb-note"><T>用了提示</T></span>
            </p>
            <div v-else-if="session.feedback === 'wrong'" class="sm__fb sm__fb--wrong">
              <p>
                <T>✗ 答错了</T>
                <span v-if="session.gaveUp" class="sm__fb-note"><T>（已显示答案，记为「忘了」）</T></span>
                <span v-else-if="session.lastCheck?.near" class="sm__fb-note">
                  <T :v="{ n: session.lastCheck.distance }">只差 {n} 个字符</T>
                </span>
              </p>
              <!-- 拼写 / 填空：把自己的和正确的并排摆出来，比单说"答错了"有用 -->
              <div v-if="session.mode === 'spell' || session.mode === 'cloze'" class="sm__compare">
                <p class="sm__compare-row">
                  <span class="sm__compare-label"><T>你写的</T></span>
                  <span class="sm__compare-val" :class="{ 'is-empty': !session.inputFilled }">
                    <MnText v-if="session.inputFilled" :text="session.input" />
                    <template v-else><T>（没写）</T></template>
                  </span>
                </p>
                <p class="sm__compare-row">
                  <span class="sm__compare-label"><T>正确答案</T></span>
                  <span class="sm__compare-val is-want"><MnText :text="session.expectedText" /></span>
                </p>
              </div>
              <p v-if="session.wrongScript" class="sm__fb-note">
                <T>这道题要写传统蒙文，你写的是西里尔。</T>
              </p>
            </div>
            <div v-if="session.feedback !== 'none'" class="sm__answer">
              <p v-if="session.current.phonetic" class="sm__phon">/{{ session.current.phonetic }}/</p>
              <p v-if="session.current.meaning && session.mode !== 'spell'" class="sm__meaning">{{ session.current.meaning }}</p>
              <div v-if="session.current.examples?.length" class="detail">
                <span class="detail__label"><T>例句</T></span>
                <p v-for="(ex, i) in session.current.examples" :key="'fe' + i" class="detail__line">
                  <!-- 同上：背诵时例句不做可点词 -->
                  <span class="detail__mn--words"><MnText :text="ex.mn" /></span>
                  <span class="detail__zh">{{ ex.zh }}</span>
                  <span v-if="ex.source" class="detail__source">— {{ ex.source }}</span>
                </p>
              </div>
              <div v-if="session.current.phrases?.length" class="detail">
                <span class="detail__label"><T>词组</T></span>
                <p v-for="(p, i) in session.current.phrases" :key="'fp' + i" class="detail__line">
                  <span class="detail__mn--words"><MnText :text="p.text" /></span>
                  <span class="detail__zh">{{ p.zh }}</span>
                </p>
              </div>
              <div class="sm__actions">
                <button type="button" class="sm-btn" @click="detailOpen = !detailOpen">
                  {{ t(detailOpen ? '收起详细信息' : '详细信息') }}
                </button>
              </div>
              <div v-if="detailOpen" class="sm__detail">
                <div v-if="session.current.forms?.length" class="detail">
                  <span class="detail__label"><T>变形</T></span>
                  <p v-for="(f, i) in session.current.forms" :key="'ff' + i" class="detail__line">
                    <span class="detail__tag">{{ f.label }}</span>
                    <button type="button" class="sm-btn sm-btn--mini" @click="lookupForm(f.form)">{{ f.form }}</button>
                    <span v-if="f.note" class="detail__zh">{{ f.note }}</span>
                  </p>
                </div>
                <p v-if="related" class="sm__note">
                  关联到词库里的「{{ related.text }}」：{{ related.meaning || '（没有释义）' }}
                </p>
                <p v-else-if="relatedMsg" class="sm__note">{{ relatedMsg }}</p>
              </div>
              <div v-if="session.current.note" class="note-blocks">
                <p
                  v-for="(block, bi) in noteBlocks(session.current.note)"
                  :key="'fn' + bi"
                  :class="block.vertical ? 'note-blocks__mn' : 'note-blocks__ht'"
                >{{ block.text }}</p>
              </div>
            </div>
            <div v-if="session.feedback !== 'none'" class="sm__actions">
              <!-- 判错的逃生口：蒙文有并行的规范写法，判分器不可能全知道 -->
              <button
                v-if="session.feedback === 'wrong' && (session.mode === 'spell' || session.mode === 'cloze') && !session.gaveUp"
                type="button"
                class="sm-btn sm-btn--easy"
                @click="session.overrideCorrect()"
              ><T>我的写法也对，算我对</T></button>
              <button
                v-if="session.mode === 'card' || session.mode === 'choice'"
                type="button"
                class="sm-btn sm-btn--primary"
                @click="session.next()"
              ><T>下一张 →</T></button>
            </div>
          </template>

          <p v-else class="sm__note"><T>队列是空的。</T></p>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
/* ── 弹窗壳：浅色纸墨风（不依赖面板的覆盖层）────────────────── */
.sm-mask {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2vh 1rem;
  background: rgb(38 34 29 / 0.42);
  backdrop-filter: blur(2px);
}
.sm {
  display: flex;
  flex-direction: column;
  width: min(52rem, 100%);
  max-height: 92vh;
  background: #fffdf9;
  border: 1px solid #e5e5e5;
  border-radius: 14px;
  box-shadow: 0 24px 60px rgb(38 34 29 / 0.24);
  overflow: hidden;
}
.sm__head {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 0.85rem 1.1rem;
  border-bottom: 1px solid #f0f0f0;
  background: #f7f7f7;
}
.sm__title {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
}
.sm__title-cn {
  font-size: 1.05rem;
  font-weight: 600;
  color: #3c3c3c;
  letter-spacing: 0.06em;
}
.sm__title-en {
  font-size: 0.66rem;
  letter-spacing: 0.22em;
  color: #cfcfcf;
}
.sm__progress {
  margin-left: auto;
  font-size: 0.76rem;
  color: #777777;
}
.sm__wrong {
  color: #ea2b2b;
  font-weight: 600;
}
.sm__x {
  width: 1.9rem;
  height: 1.9rem;
  border: 1px solid #e5e5e5;
  border-radius: 8px;
  background: #fff;
  color: #777777;
  cursor: pointer;
  font-size: 0.9rem;
  line-height: 1;
}
.sm__x:hover {
  background: #f0f0f0;
  color: #3c3c3c;
}

.sm__body {
  padding: 1.1rem 1.2rem 1.3rem;
  overflow-y: auto;
}

/* ── 题型切换 ─────────────────────────────────────────────── */
.sm__modes {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin-bottom: 1rem;
}
.sm__modes button {
  padding: 0.32rem 0.75rem;
  font-size: 0.78rem;
  color: #6b6355;
  background: #f7f7f7;
  border: 1px solid #e5e5e5;
  border-radius: 999px;
  cursor: pointer;
}
.sm__modes button:hover {
  background: #f0f0f0;
}
.sm__modes button.is-on {
  background: #e5f8d4;
  border-color: #a5ed6e;
  color: #58cc02;
  font-weight: 600;
}
.sm__modes button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* ── 题目 ─────────────────────────────────────────────────── */
.sm__word {
  margin: 0.2rem 0 0.9rem;
  font-size: 1.6rem;
  line-height: 1.25;
  color: #3c3c3c;
  writing-mode: vertical-lr;
  text-orientation: mixed;
  max-height: 9rem;
  display: inline-block;
}
.sm__hint,
.sm__note {
  margin: 0 0 0.6rem;
  font-size: 0.8rem;
  color: #afafaf;
}
.sm__done {
  margin: 0.4rem 0 1rem;
  font-size: 0.95rem;
  color: #3c3c3c;
}
.sm__answer {
  padding: 0.8rem 0.9rem;
  background: #f7f7f7;
  border: 1px solid #f0f0f0;
  border-radius: 10px;
}
.sm__phon {
  margin: 0 0 0.25rem;
  font-size: 0.8rem;
  color: #58cc02;
}
.sm__meaning {
  margin: 0 0 0.5rem;
  font-size: 0.86rem;
  line-height: 1.75;
  color: #4b4b4b;
}
.sm__detail {
  margin-top: 0.6rem;
  padding-top: 0.6rem;
  border-top: 1px dashed #f0f0f0;
}
.sm__meaning-big {
  margin: 0 0 1rem;
  font-size: 1.15rem;
  line-height: 1.7;
  color: #3c3c3c;
}
/* 词典条目的释义常常是一大段（多义项 + 例句），字号压下来、限高滚动 */
.sm__meaning-big.is-long {
  max-height: 9rem;
  font-size: 0.9rem;
  line-height: 1.7;
  overflow-y: auto;
}
.sm__cloze {
  display: block;
  max-height: 16rem;
  margin: 0 0 1rem;
  font-size: 1rem;
  line-height: 1.9;
  color: #4b4b4b;
  overflow: auto;
  /* 竖排句子的列是从左往右排的，槽位要跟着在列与列之间 */
  white-space: normal;
}
/* 空位：竖排里的一小截虚线框，比省略号显眼得多 */
.sm__blank {
  display: inline-block;
  width: 1.15em;
  height: 4.6em;
  margin: 0 0.3em;
  vertical-align: top;
  background: #fff7f7;
  border: 2px dashed #ffb2b2;
  border-radius: 6px;
}
/* 边打边看的竖排预览 */
.sm__typed {
  max-height: 11rem;
  margin-top: 0.45rem;
  padding: 0.3rem 0.55rem;
  font-size: 1.2rem;
  line-height: 1.6;
  background: #f7f7f7;
  border: 1px solid #f0f0f0;
  border-radius: 8px;
  overflow: auto;
}
/* 提示 / 不会：放在输入行下面，别抢「检查」的位置 */.sm__tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.55rem;
}
.sm__tool {
  padding: 0.2rem 0.6rem;
  font-size: 0.74rem;
  color: #6b6355;
  background: #f7f7f7;
  border: 1px solid #e5e5e5;
  border-radius: 999px;
  cursor: pointer;
}
.sm__tool:hover {
  background: #f0f0f0;
}
.sm__hint-text {
  font-size: 0.76rem;
  color: #8a6d1f;
}
.sm__input-msg {
  margin: 0.4rem 0 0;
  font-size: 0.76rem;
  color: #c0392b;
}

/* 词义选项：白卡片，不用黑板 */
.sm__options {
  display: grid;
  gap: 0.55rem;
}
.sm__option {
  padding: 0.7rem 0.9rem;
  text-align: left;
  font-size: 0.92rem;
  color: #3c3c3c;
  background: #fff;
  border: 1px solid #e5e5e5;
  border-radius: 10px;
  cursor: pointer;
}
.sm__option:hover {
  background: #ffffff;
  border-color: #a5ed6e;
}
.sm__option.is-right {
  background: #e5f8d4;
  border-color: #a5ed6e;
  color: #3f8f00;
}
.sm__option.is-wrong {
  background: #ffdfe0;
  border-color: #ffb2b2;
  color: #ea2b2b;
}
.sm__option:disabled {
  cursor: default;
}

.sm__input-row {
  display: flex;
  gap: 0.5rem;
  margin-top: 0.4rem;
}
.sm__input {
  flex: 1;
  padding: 0.55rem 0.7rem;
  font-size: 0.95rem;
  color: #3c3c3c;
  background: #fff;
  border: 1px solid #e5e5e5;
  border-radius: 8px;
}
.sm__input:focus {
  outline: none;
  border-color: #58cc02;
}
/* 判完就地给颜色，不用去上面找那一行字 */
.sm__input.is-right {
  border-color: #a5ed6e;
  background: #f6ffef;
}
.sm__input.is-wrong {
  border-color: #ffb2b2;
  background: #fff7f7;
}
.sm__input[readonly] {
  color: #6f6f6f;
}

.sm__fb {
  margin: 0.9rem 0 0;
  font-size: 0.86rem;
}
.sm__fb p {
  margin: 0;
}
.sm__fb--right {
  color: #3f8f00;
}
.sm__fb--wrong {
  color: #ea2b2b;
}
/* 判分附带的一句说明：差几个字符 / 用了提示 / 写法差异 */
.sm__fb-note {
  display: inline-block;
  margin-left: 0.45rem;
  padding: 0.08rem 0.45rem;
  font-size: 0.72rem;
  font-weight: 400;
  color: #8a6d1f;
  background: #fff8e4;
  border: 1px solid #ffe3a3;
  border-radius: 999px;
  vertical-align: middle;
}
.sm__fb--wrong .sm__fb-note {
  color: #a8500f;
}
/* 你写的 / 正确答案：并排摆出来，看得出来差在哪 */
.sm__compare {
  display: grid;
  gap: 0.35rem;
  margin: 0.55rem 0 0;
  padding: 0.55rem 0.7rem;
  background: #fff;
  border: 1px dashed #ffc9c9;
  border-radius: 10px;
}
.sm__compare-row {
  display: flex;
  gap: 0.6rem;
  align-items: flex-start;
  margin: 0;
  font-size: 0.84rem;
  line-height: 1.7;
}
.sm__compare-label {
  flex: 0 0 4.2rem;
  padding-top: 0.1rem;
  font-size: 0.74rem;
  color: #9b9b9b;
}
.sm__compare-val {
  min-width: 0;
  color: #c0392b;
  word-break: break-all;
}
.sm__compare-val.is-want {
  font-weight: 600;
  color: #2f8f00;
}
.sm__compare-val.is-empty {
  color: #afafaf;
}
.sm__interval {
  color: #afafaf;
  font-size: 0.78rem;
}
/* 本轮用时：像计时器一样靠右，别和进度数字挤在一起 */
.sm__clock {
  margin-left: 0.5rem;
  padding: 0.1rem 0.45rem;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  color: #3f8f00;
  background: #eefae2;
  border: 1px solid #d7f0bd;
  border-radius: 999px;
}
.sm__requeue {
  color: #8a6d1f;
}
/* 错词专项的角标 */
.sm__scope {
  padding: 0.05rem 0.4rem;
  font-size: 0.66rem;
  font-weight: 600;
  color: #9a5b00;
  background: #fff3d6;
  border: 1px solid #ffd98a;
  border-radius: 999px;
}

/* ── 本轮成绩单 ─────────────────────────────────────────────── */
.sm__summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.5rem;
  margin: 0 0 0.9rem;
  padding: 0.8rem 0.6rem;
  background: #f7f7f7;
  border: 1px solid #f0f0f0;
  border-radius: 12px;
}
.sm__summary-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.15rem;
}
.sm__summary-item b {
  font-size: 1.15rem;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
  color: #3c3c3c;
}
.sm__summary-item span {
  font-size: 0.7rem;
  color: #9b9b9b;
}
/* 窄屏两列，别把四个数字挤成一条 */
@media (max-width: 640px) {
  .sm__summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

/* ── 按钮 ─────────────────────────────────────────────────── */
.sm__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 0.9rem;
}
.sm-btn {
  padding: 0.45rem 1rem;
  font-size: 0.82rem;
  color: #58cc02;
  background: #fff;
  border: 1px solid #a5ed6e;
  border-radius: 8px;
  cursor: pointer;
}
.sm-btn:hover {
  background: #f0fbe5;
}
.sm-btn--primary {
  color: #fff;
  background: #58cc02;
  border-color: #58cc02;
}
.sm-btn--primary:hover {
  background: #46a302;
}
.sm-btn--again {
  color: #ea2b2b;
  border-color: #ffb2b2;
}
.sm-btn--again:hover {
  background: #ffdfe0;
}
.sm-btn--easy {
  color: #3f8f00;
  border-color: #a5ed6e;
}
.sm-btn--easy:hover {
  background: #e5f8d4;
}
.sm-btn--mini {
  padding: 0.2rem 0.5rem;
  font-size: 0.74rem;
  border-radius: 6px;
}

/* ══ 多邻国式按钮（弹窗内）═══════════════════════════════════ */
.sm-btn {
  padding: 0.5rem 1.1rem !important;
  font-size: 0.84rem !important;
  font-weight: 700 !important;
  border-width: 2px !important;
  border-radius: 12px !important;
  box-shadow: 0 3px 0 #d7d7d7 !important;
  transition: transform 0.08s ease, box-shadow 0.08s ease !important;
}
.sm-btn:active { transform: translateY(3px) !important; box-shadow: none !important; }
.sm-btn--primary { box-shadow: 0 3px 0 #46a302 !important; }
.sm__option { border-width: 2px !important; box-shadow: 0 2px 0 #e5e5e5 !important; }
.sm__option:active { transform: translateY(2px) !important; box-shadow: none !important; }
</style>
