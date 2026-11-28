<script setup lang="ts">
/**
 * 自定义页面背景：把 user.background 写进 CSS 变量 --page-bg-image，
 * 由 style.css 的 body / :fullscreen 两层消费。
 *
 * 为什么走变量而不是在这里铺一个 <div>：全屏时页面上的 DOM 层进不去
 * ::backdrop，全屏后会退回灰底；变量是继承的，全屏那套规则能拿到。
 */
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import { useUserStore } from '@/stores/user'
import { useInputDir } from '@/composables/useInputDir'
import { useI18nStore } from '@/stores/i18n'
import { useFeaturesStore } from '@/stores/features'
import { useVipStore } from '@/stores/vip'
import AppFooter from '@/components/AppFooter.vue'

const user = useUserStore()
/* 界面语言：装好就用（本地缓存先顶上），同时在后台拉一次最新文案表 */
const i18n = useI18nStore()
void i18n.load()

/* 站点功能开关（会员是否已开启）—— 决定「支持」入口出不出现。
   在这里拉：导航在 /main，但登录页/首页也用到同一份状态。 */
const features = useFeaturesStore()
void features.load()

/* 会员状态跟着登录账号走：登录 / 换号后强制拉一次最新的（站主刚在后台授权的，
   用户刷新页面就能用上，不用重新登录）；退出时清空，否则下一个账号会看到上一个人的会员状态。 */
const vip = useVipStore()
watch(
  () => user.user?.id ?? null,
  (id, prev) => {
    if (id) void vip.load(true)
    else if (prev) vip.clear()
  },
  { immediate: true }
)

/* 从别的标签页切回来时可能刚被授权（或刚过期），顺手刷一下 */
function onVisible() {
  if (document.visibilityState === 'visible' && user.user) void vip.load(true)
}

/* 输入方向层（P4.11）：给所有文字输入框加 data-dir，并管聚焦时那个悬浮切换钮。
   在这儿只挂一次 —— 它是 DOM 层的能力，和具体页面无关。 */
const inputDir = useInputDir()
const dirField = inputDir.active
const dirBox = inputDir.box
const dirIsVertical = inputDir.isVertical
const dirSuggest = inputDir.suggest
const dirToggle = inputDir.toggle

onMounted(() => {
  inputDir.start()
  document.addEventListener('visibilitychange', onVisible)
  /* index.html 底部有一段静态备案代码（保证「查看网页源代码」里能直接搜到备案号，
     备案核查常这么查）。应用挂载出来后由 AppFooter 接管显示，把兜底那段关掉，
     否则页面下方会多出一条重复的备案行、body 也跟着能滚。 */
  document.body.classList.add('app-ready')
})
onBeforeUnmount(() => document.removeEventListener('visibilitychange', onVisible))
/* 全局默认改动由 useInputDir 内部 watch 处理（它还要同步模块级的 globalDir），
   这里不再重复监听。 */

/** 只认我们自己上传接口返回的路径，避免把任意字符串拼进 url() */
const bgUrl = computed(() => {
  const value = user.user?.background ?? ''
  return /^\/api\/avatars\/[\w.-]+$/.test(value) ? value : null
})

watch(
  bgUrl,
  (url) => {
    document.documentElement.style.setProperty('--page-bg-image', url ? `url("${url}")` : 'none')
  },
  { immediate: true }
)
</script>

<template>
  <!-- 高度锁回视口：这样 /main 四个面板各自在内部滚动、互不牵连。
       注意这和"滚轮不好用"不是一回事 —— 那个是 MainView 里把纵向滚轮
       劫持成横向翻页导致的，已经去掉。 -->
  <div class="relative flex h-screen flex-col overflow-hidden">
    <!-- 背景两层（可读性层，见 styles/readability.css）：
         ① .page-bg   用户背景照片，可按设置单独虚化 —— 只糊背景不糊内容；
         ② .page-scrim 蒙版，把花色再压淡一档。
         两者都在内容（z-10）之下，且 pointer-events: none，不影响交互。
         以前照片直接铺在 body 上，没法单独虚化，只能靠"面板全透明"来露背景 ——
         结果就是词条糊在花纹上。 -->
    <div class="page-bg" aria-hidden="true"></div>
    <!-- 没有自定义照片时关掉蒙版：淡色渐变底本来就不抢字，
         再糊一层白会把首页那点渐变气色也洗掉（蒙版的存在意义是压住照片的花）。 -->
    <div class="page-scrim" :class="{ 'page-scrim--off': !bgUrl }" aria-hidden="true"></div>

    <!-- 去掉 container mx-auto：之前容器居中，导致 /main 的内容离固定导航有一段空隙，
         现在整页铺满，内容紧贴导航右侧 -->
    <main class="relative z-10 flex min-h-0 flex-1 flex-col px-4 py-6">
      <RouterView />
    </main>

    <!-- 备案号：挂在 main 之后当独立一行（不 fixed 浮层，见组件内注释），
         所有路由页面的底部都会出现；全屏模式下 DOM 不在全屏元素里，自动隐藏。 -->
    <AppFooter />

    <!-- 输入方向切换钮：只有聚焦在文字输入框上才出现，贴在框的右上角。
         mousedown.prevent 是为了不把焦点从输入框抢走 —— 抢走的话
         focusout 会立刻把它自己藏起来，点都点不到。 -->
    <button
      v-if="dirField && dirBox.visible"
      type="button"
      class="dir-toggle"
      :class="{ 'is-suggest': dirSuggest }"
      :style="{ left: dirBox.left + 'px', top: dirBox.top + 'px' }"
      :title="
        dirSuggest
          ? '这个框里已经有蒙文了，切成竖排才连得上字（Alt+Shift+D）'
          : dirIsVertical
            ? '把这个框改回横排（Alt+Shift+D）'
            : '把这个框改成竖排输入（Alt+Shift+D）'
      "
      @mousedown.prevent
      @click="dirToggle()"
    >
      <span class="dir-toggle__icon">⇅</span>{{ dirIsVertical ? '横排' : '竖排' }}
    </button>
  </div>
</template>

<style scoped>
/* 页面背景由 body 上的 --page-bg-image 统一控制（全屏与 ::backdrop 都能生效），
   值来自账号设置里上传的自定义背景；没有就是 none。
   组件本身不持有任何位图资源 —— 之前那张固定背景图已经移除。 */
</style>
