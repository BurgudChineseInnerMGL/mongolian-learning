<script setup lang="ts">
/**
 * 主页：左右均等的两半。
 *
 * 左半边：**一个**粒子舞台 —— 里面是同一批粒子。
 *   不悬浮 → 组成竖排大字问候语（文案见下方 greeting；词间隔全部是 U+202F）
 *   悬浮   → 粒子飞过去、重组成竖排祝福语（文案见下方 intro，参考 Shape Shifter 的形变动画）
 * 右半边：竖排「进入」按钮。
 *
 * 背景与配色取自 reference/粒子特效：浅薄荷 → 中蓝的竖向渐变 + 白色圆点粒子。
 */
import { computed, nextTick, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import ParticleText from '@/components/ParticleText.vue'
import { mnNormalizeSpaces } from '@/utils/mongolian'
import { useCopyStore } from '@/stores/copy'
import { groupCode, isValidCode, normalizeCode } from '@/composables/useShareCode'
import T from '@/components/T.vue'
import LangSwitch from '@/components/LangSwitch.vue'

/**
 * 词间隔统一成 U+202F（窄不换行空格）—— 规则本身在 utils/mongolian.ts，
 * 这里不另写一套。全站蒙文（i18n 种子、词条、例句）用的都是这个字符：
 * 普通空格 U+0020 不只是"宽出一截"，它和 NNBSP 在整形引擎眼里是两种码位，
 * 混用会让竖排词距忽宽忽窄、断行位置也跟着不同。
 */
const mn = mnNormalizeSpaces

/* ── 首屏这三段蒙文可以在 `/copy`（页面蒙文校对）里改 ──────────────
   存的是"页面上的一个位置"（copy_slots），不是界面小字：
     home.greeting 大字问候   home.blessing 悬浮祝福   home.enter 进入按钮
   取值顺序：本地草稿 → 线上（站主审过稿的）→ 下面这三个内置默认值。
   接口拿不到时首页照常显示，不会因为文案服务挂了就打不开。 */
const copyText = useCopyStore()

const DEFAULT_GREETING = mn('ᠰᠠᠢᠨ ᠦᠦ᠃')
const DEFAULT_BLESSING = mn(
  'ᠪᠢᠳᠠ ᠪᠦᠬᠦᠠ ᠤ ᠰᠠᠨᠠᠬᠰᠠᠠ ᠬᠡᠷᠡᠭ ᠰᠠᠨᠠᠭᠠᠴᠢᠯᠠᠠ ᠪᠠᠶᠠᠯᠠᠵᠤ᠂ ᠪᠤᠳᠣᠬᠰᠠᠠ ᠶᠠᠪᠤᠳᠠᠯ ᠪᠤᠳᠣᠯᠭ᠎ᠠ ᠪᠠᠷ ᠪᠦᠳᠣᠬᠦ ᠶᠢ ᠢᠷᠣᠬᠡᠶ᠎ᠡ︕'
)
const DEFAULT_ENTER = 'ᠣᠷᠣᠭᠤᠯᠬᠤ'

/** 形状 0：竖排大字问候语 */
const greeting = computed(() => copyText.slotText('home.greeting', DEFAULT_GREETING))
/** 形状 1：悬浮后形变成的竖排祝福语（长句，按词断列成多列） */
const blessing = computed(() => copyText.slotText('home.blessing', DEFAULT_BLESSING))
const enterLabel = computed(() => copyText.slotText('home.enter', DEFAULT_ENTER))
/** 粒子组件只认数组：用 computed 包一层，文案一到就跟着换 */
const shapes = computed(() => [greeting.value, blessing.value])

onMounted(() => {
  void copyText.loadSlots()
})

/** false = 显示大字；true = 显示小字 */
const showDetail = ref(false)

/** 触摸屏没有 hover，点一下切换 */
function toggleDetail() {
  showDetail.value = !showDetail.value
}

const router = useRouter()

/** 点"进入"：跳到进入页（/main：左竖导航 + 中间正文，正文只能左右翻动） */
function onEnter() {
  router.push('/main')
}

/* ── 分享码入口 ────────────────────────────────────────────────
   收到码的人多半是第一次来这个站：首页必须有个地方能直接输，
   否则他还得先注册才能找到输入框。 */
const codeRaw = ref('')
const codeError = ref('')
const codeInputEl = ref<HTMLInputElement | null>(null)

const codeDisplay = computed(() => groupCode(codeRaw.value))
const canOpen = computed(() => isValidCode(codeRaw.value))

function onCodeInput(event: Event) {
  const el = event.target as HTMLInputElement
  codeRaw.value = normalizeCode(el.value)
  codeError.value = !codeRaw.value
    ? ''
    : /[01ILO]/.test(codeRaw.value)
      ? '码里没有 0、1、I、L、O'
      : codeRaw.value.length < 8
        ? `还差 ${8 - codeRaw.value.length} 位`
        : ''
  // 分组后字符数变了，光标统一收到末尾
  void nextTick(() => {
    el.value = codeDisplay.value
    el.setSelectionRange(el.value.length, el.value.length)
  })
}

function openByCode() {
  if (!canOpen.value) {
    codeError.value = '分享码是 8 位，再核对一下'
    codeInputEl.value?.focus()
    return
  }
  router.push({ name: 'share', params: { code: codeRaw.value } })
}
</script>

<template>
  <div class="home-split">
    <LangSwitch class="home-lang" size="md" />
    <section class="home-half home-left">
      <!-- 鼠标进/出这个舞台就切换形状；触摸屏点一下切换 -->
      <div
        class="home-stage"
        @mouseenter="showDetail = true"
        @mouseleave="showDetail = false"
        @touchstart.passive="toggleDetail"
      >
        <ParticleText :shapes="shapes" :index="showDetail ? 1 : 0" />
      </div>
    </section>

    <section class="home-half home-right">
      <!-- 按钮内部按内容分两部分，中间只有间距、没有竖线 -->
      <button type="button" class="enter-btn" @click="onEnter">
        <!-- 内层是面板本身（外层那 1px 就是青色描边）；内部左右两部分只有间距、没有竖线 -->
        <span class="enter-btn__inner">
          <span class="enter-btn__zh"><T>进入</T></span>
          <span class="enter-btn__mn">{{ enterLabel }}</span>
        </span>
      </button>

      <!-- 分享码：朋友给了码就直接在这儿输，不用先注册 -->
      <div class="home-code">
        <p class="home-code__label"><T>收到分享码？</T></p>
        <div class="home-code__row">
          <input
            ref="codeInputEl"
            class="home-code__input"
            :class="{ 'is-bad': !!codeError }"
            :value="codeDisplay"
            data-dir="off"
            placeholder="ABCD-EFGH"
            inputmode="text"
            autocomplete="off"
            autocapitalize="characters"
            spellcheck="false"
            maxlength="9"
            @input="onCodeInput"
            @keydown.enter="openByCode"
          />
          <button type="button" class="home-code__go" :disabled="!canOpen" @click="openByCode"><T>打开</T></button>
        </div>
        <p v-if="codeError" class="home-code__error">{{ codeError }}</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.home-lang {
  position: fixed;
  top: 1rem;
  right: 1rem;
  z-index: 20;
}

.home-split {
  display: flex;
  flex: 1; /* 撑满 <main> 的可用高度 */
  min-height: 0;
}

.home-half {
  flex: 1 1 50%; /* 左右各占一半 */
  min-width: 0;
}

/* 左半边：粒子舞台（垂直方向不铺满 —— 让文字落在渐变中下段的蓝色区，
   白点在上面才看得清；顶部那片浅薄荷色白点对比度不够） */
.home-left {
  display: flex;
  align-items: center;
  padding: 2.5rem 2rem;
}

.home-stage {
  position: relative; /* ParticleText 内部是 absolute inset:0 */
  flex: 1;
  min-width: 0;
  height: 84%;
  cursor: pointer;
}

/* 右半边：居中放"进入"按钮 + 分享码入口 */
.home-right {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1.5rem;
  padding: 2.5rem 2rem;
}

/* ── 分享码入口：比主按钮低一级，但不能看不见 ────────────────────
   收到码的人第一次来这儿，路径必须是"打开首页 → 输码 → 看词本"，
   所以放在主按钮正下方，和按钮同一套青绿描边，只是更薄。 */
.home-code {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.35rem;
  width: min(20rem, 100%);
}
.home-code__label {
  margin: 0;
  font-size: 0.7rem;
  letter-spacing: 0.22em;
  color: #5c7183;
  text-shadow: 0 1px 0 rgb(255 255 255 / 0.6);
}
.home-code__row {
  display: flex;
  align-items: stretch;
  gap: 0.4rem;
  width: 100%;
}
.home-code__input {
  flex: 1;
  min-width: 0;
  padding: 0.5rem 0.6rem;
  border: 1px solid #cfe3d3;
  border-radius: 9px;
  background: rgb(255 255 255 / 0.88);
  color: #2f7d02;
  font-family: ui-monospace, "Consolas", "SF Mono", "Menlo", monospace;
  font-size: 0.98rem;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-align: center;
  outline: none;
  transition:
    border-color 0.2s ease,
    background 0.2s ease;
}
.home-code__input::placeholder {
  color: #b9c8d4;
  font-weight: 400;
  letter-spacing: 0.12em;
}
.home-code__input:focus {
  border-color: #58cc02;
  background: #fff;
}
.home-code__input.is-bad {
  border-color: #f0b6b0;
  background: #fff9f8;
  color: #b3261e;
}
.home-code__go {
  flex: none;
  min-width: 3.6rem;
  padding: 0 0.95rem;
  border: 1px solid #58cc02;
  border-radius: 9px;
  background: #58cc02;
  color: #fff;
  font-size: 0.8rem;
  letter-spacing: 0.08em;
  /* 不给 nowrap 的话，宽度一紧两个字就会竖着排 */
  white-space: nowrap;
  cursor: pointer;
  transition:
    background 0.2s ease,
    opacity 0.2s ease;
}
.home-code__go:hover:not(:disabled) {
  background: #4bb302;
}
.home-code__go:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.home-code__error {
  margin: 0;
  font-size: 0.7rem;
  color: #b3261e;
}

/* ── "进入"按钮：科幻 HUD 面板 ────────────────────────────────────
   做法：
     · 切角：clip-path 切掉左上、右下两个角 —— 科幻面板的招牌形状
     · 青色描边：clip-path 会连 border 一起切掉，所以用"外层当描边、
       内层当面板"的双层写法，外层只留 1px 内边距，渐变从这个缝里透出来
     · 内层：深色半透玻璃 + 一条周期性斜扫过去的光带
     · 光晕用 filter: drop-shadow 而不是 box-shadow —— 前者会跟着切角走，
       box-shadow 是矩形，加了 clip-path 还会被整块裁掉
     · 文字青色发光；"进入"换成等宽字体 + 大字距，像仪表盘读数
   青色正好接上草原照片里的河水和天空。 */
.enter-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  padding: 1px; /* 这一层就是描边 */
  border: 0;
  background: linear-gradient(135deg, #58cc02 0%, #2ba6c8 48%, #58cc02 100%);
  cursor: pointer;
  clip-path: polygon(20px 0, 100% 0, 100% calc(100% - 20px), calc(100% - 20px) 100%, 0 100%, 0 20px);
  filter: drop-shadow(0 0 14px rgb(88 204 2 / 0.38));
  transition:
    filter 0.25s ease,
    transform 0.25s ease;
}

.enter-btn:hover {
  filter: drop-shadow(0 0 24px rgb(88 204 2 / 0.65));
  transform: translateY(-2px);
}

.enter-btn:active {
  transform: translateY(0);
}

.enter-btn:focus-visible {
  outline: 2px solid #58cc02;
  outline-offset: 4px;
}

/* 内层：深色玻璃面板（切角比外层小 1px，正好留出那圈青色描边） */
.enter-btn__inner {
  position: relative;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  gap: 1.5rem;
  padding: 1.35rem 2rem;
  background: linear-gradient(165deg, #ffffff 0%, #ffffff 100%);
  clip-path: polygon(19px 0, 100% 0, 100% calc(100% - 19px), calc(100% - 19px) 100%, 0 100%, 0 19px);
}

/* 周期性斜扫的光带 */
.enter-btn__inner::after {
  content: "";
  position: absolute;
  top: -60%;
  bottom: -60%;
  left: 0;
  width: 34%;
  pointer-events: none;
  background: linear-gradient(
    100deg,
    rgb(150 255 240 / 0) 0%,
    rgb(150 255 240 / 0.3) 50%,
    rgb(150 255 240 / 0) 100%
  );
  transform: translateX(-140%) skewX(-18deg);
  animation: enter-sweep 4.6s ease-in-out infinite;
}

/* 左半：横排中文（等宽 + 大字距 = 仪表盘感） */
.enter-btn__zh {
  font-family: ui-monospace, "Consolas", "SF Mono", "Menlo", monospace !important;
  font-size: 1.6rem;
  line-height: 1;
  letter-spacing: 0.3em;
  white-space: nowrap;
  color: #58cc02;
  text-shadow: 0 1px 0 rgb(255 255 255 / 0.8);
}

/* 右半：竖排蒙古文。
   字体 / 竖排 / 字距 / 词距 / 字号全站统一由 styles/mongolian.css 接管
   （原来这里写死 font-size 1.3rem + letter-spacing 0.06em —— 字距会把连写剪断，
   而且和别的蒙文块不是一个字号）。这里只留按钮自己的颜色与描边。 */
.enter-btn__mn {
  color: #58cc02;
  text-shadow: 0 1px 0 rgb(255 255 255 / 0.8);
}

@keyframes enter-sweep {
  0%,
  58% {
    transform: translateX(-140%) skewX(-18deg);
    opacity: 0;
  }
  64% {
    opacity: 1;
  }
  100% {
    transform: translateX(330%) skewX(-18deg);
    opacity: 0;
  }
}

/* 窄屏：按钮整体收一号，别在半个屏幕里顶到边 */
@media (max-width: 860px) {
  .enter-btn__inner {
    gap: 1rem;
    padding: 1rem 1.3rem;
  }
  .enter-btn__zh {
    font-size: 1.3rem;
    letter-spacing: 0.2em;
  }
  .enter-btn__mn {
    font-size: 1.05rem;
  }
}

/* 系统开了"减少动态效果"就停掉扫描 */
@media (prefers-reduced-motion: reduce) {
  .enter-btn__inner::after {
    animation: none;
  }
}
</style>
