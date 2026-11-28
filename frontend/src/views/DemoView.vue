<script setup lang="ts">
/**
 * 全站功能演示页（/demo）：不写任何演示数据，只是一张「入口地图」。
 *
 * 为什么不做成自动播放的假demo：这个站的功能都跟真实账号、真实词库、真实流有关，
 * 假数据要么演示完还得清理，要么让人误以为那是自己的内容。这里点每张卡都是**真实入口**，
 * 看到的就是产品本身；需要登录 / 站主的卡片会先把门槛标出来。
 */
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import T from '@/components/T.vue'
import LangSwitch from '@/components/LangSwitch.vue'
import { useUserStore } from '@/stores/user'
import { useI18nStore } from '@/stores/i18n'

type Need = 'none' | 'login' | 'admin'
interface DemoItem {
  id: string
  group: string
  title: string
  desc: string
  to: string
  need: Need
  badge?: string
}

const { t } = useI18nStore()
const router = useRouter()
const user = useUserStore()
const query = ref('')
const group = ref('全部')

const GROUPS = ['全部', '学习与练习', '内容与资源', '娱乐与直播', '账号与运营', '分享与工具'] as const

const ITEMS: DemoItem[] = [
  // 学习
  { id:'study', group:'学习与练习', title:'学习面板', desc:'背词、复习、错词本与记忆曲线，主页第 01 屏。', to:'/main?panel=study', need:'login', badge:'01' },
  { id:'textbook', group:'学习与练习', title:'教科书学习', desc:'按册、按课学习，课内视频与代码可直接嵌入。', to:'/main?panel=textbook', need:'login', badge:'02' },
  { id:'search', group:'学习与练习', title:'查词', desc:'标准词典 5 万条，词形、释义、例句、短语一起查。', to:'/main?panel=search', need:'login', badge:'03' },
  { id:'ocr', group:'学习与练习', title:'识图', desc:'拍照 / 上传图片识别蒙古文，本地引擎，不上传第三方。', to:'/main?panel=ocr', need:'login', badge:'04' },
  { id:'grammar', group:'学习与练习', title:'语法库', desc:'系统语法册 + 自建条目，可发布、分享、收藏。', to:'/main?panel=grammar', need:'login', badge:'06' },
  { id:'notebook', group:'学习与练习', title:'笔记本', desc:'录音、有声笔记、手写、加密与导出，支持公开分享。', to:'/main?panel=notebook', need:'login', badge:'07' },
  { id:'study-standalone', group:'学习与练习', title:'独立学习页', desc:'不进主界面也能直接背词的轻量页面。', to:'/study', need:'login' },
  { id:'search-standalone', group:'学习与练习', title:'独立查词页', desc:'免主界面干扰的查词入口。', to:'/search', need:'none' },
  { id:'mn-ui', group:'内容与资源', title:'传统蒙古文界面', desc:'同一个 /main，切成蒙古文后套模板外观（竖排 / 字体 / 面板骨架），功能与中文界面完全一致。', to:'/mn', need:'none' },

  // 内容
  { id:'wordbooks', group:'内容与资源', title:'我的词库', desc:'自建词本、批量导入、记忆参数、分享码。', to:'/main?panel=study', need:'login' },
  { id:'resources', group:'内容与资源', title:'公共资源', desc:'公开词本 / 语法册 / 课程 / 笔记本，审核后展示。', to:'/main?panel=resources', need:'none', badge:'08' },
  { id:'courses', group:'内容与资源', title:'课程', desc:'私有课程编辑、发布与公开课程浏览。', to:'/admin?tab=courses', need:'admin' },

  // 娱乐与直播
  { id:'entertainment', group:'娱乐与直播', title:'娱乐总览', desc:'蒙语电视 4 台 + 广播 11 台，站内直接播。', to:'/main?panel=entertainment', need:'none', badge:'09' },
  { id:'tv', group:'娱乐与直播', title:'电视直播', desc:'暂停 / 截图 / 录制 / 小窗 / 投屏 / 标记 / 点赞收藏。', to:'/main?panel=entertainment', need:'none' },
  { id:'live-social', group:'娱乐与直播', title:'直播互动', desc:'弹幕、评论、举报、本站在线人数、隐私与屏蔽。', to:'/main?panel=entertainment', need:'login' },
  { id:'drive', group:'娱乐与直播', title:'车机模式', desc:'全屏暗色 HMI，大字大按钮；深链直接进入。', to:'/main?panel=entertainment&drive=1', need:'none' },
  { id:'radio-library', group:'娱乐与直播', title:'电台库', desc:'搜索、分区、自定义台、m3u8 导入导出、收藏与历史。', to:'/main?panel=entertainment&radioLib=1', need:'none' },
  { id:'radio-tools', group:'娱乐与直播', title:'广播播放工具', desc:'倍速、EQ、白噪音、录音、睡眠定时、闹钟、流量估算。', to:'/main?panel=entertainment&radioTools=1', need:'none' },

  // 账号与运营
  { id:'login', group:'账号与运营', title:'登录 / 注册', desc:'密保问题、密码找回，令牌 30 天有效。', to:'/login', need:'none' },
  { id:'profile', group:'账号与运营', title:'个人页', desc:'头像、横幅、背景、学习统计与记录。', to:'/main?panel=profile', need:'login' },
  { id:'settings', group:'账号与运营', title:'设置', desc:'字号、蒙文排版、皮肤、可读性，跟账号云同步。', to:'/main?panel=settings', need:'login' },
  { id:'feedback', group:'账号与运营', title:'问题反馈', desc:'提交问题与建议，站主在后台答复。', to:'/main?panel=feedback', need:'login', badge:'10' },
  { id:'support', group:'账号与运营', title:'支持 / 会员', desc:'赞助鸣谢、兑换码开通与会员名册（后台开启才出现）。', to:'/main?panel=support', need:'login', badge:'11' },
  { id:'admin-overview', group:'账号与运营', title:'后台概览', desc:'全站计数与待办快捷入口。', to:'/admin?tab=overview', need:'admin' },
  { id:'admin-reviews', group:'账号与运营', title:'内容审核', desc:'词本、语法册、课程的发布审核流。', to:'/admin?tab=reviews', need:'admin' },
  { id:'admin-reports', group:'账号与运营', title:'直播举报', desc:'低俗 / 诈骗 / 引战三类举报的处理队列。', to:'/admin?tab=live', need:'admin' },
  { id:'admin-i18n', group:'账号与运营', title:'界面文案', desc:'中 / 英 / 蒙三语校对台，只看未翻译逐条补。', to:'/admin?tab=i18n', need:'admin' },
  { id:'admin-audit', group:'账号与运营', title:'日志与存档', desc:'只追加的操作审计与投稿存档。', to:'/admin?tab=audit', need:'admin' },

  // 分享与工具
  { id:'copy', group:'分享与工具', title:'蒙文校对台', desc:'逐条校对页面蒙古文，导出文件或投稿给站主。', to:'/copy', need:'none' },
  { id:'share-code', group:'分享与工具', title:'分享码入口', desc:'首页可直接输入别人给你的分享码，免登录打开内容。', to:'/', need:'none' },
]

const filtered = computed(() =>
  ITEMS.filter((item) => {
    const q = query.value.trim().toLowerCase()
    const hit = !q || [item.title, item.desc, item.group].some((v) => v.toLowerCase().includes(q))
    return hit && (group.value === '全部' || item.group === group.value)
  })
)

const grouped = computed(() => {
  const out = new Map<string, DemoItem[]>()
  for (const item of filtered.value) {
    if (!out.has(item.group)) out.set(item.group, [])
    out.get(item.group)!.push(item)
  }
  return [...out.entries()]
})

const needLabel = (need: Need) => ({ none: t('免登录'), login: t('需登录'), admin: t('需站主') }[need])
const canOpen = (need: Need) => need === 'none' || (need === 'login' && user.isLoggedIn) || (need === 'admin' && user.user?.role === 'admin')

function open(item: DemoItem) {
  /* 不拦着看：没登录点「需登录」的卡片也会被路由守卫送回登录页，并记住原目标 */
  void router.push(item.to)
}
</script>

<template>
  <div class="demo">
    <header class="demo__head">
      <div>
        <p class="demo__eyebrow">SITE TOUR · <T>全站功能索引</T></p>
        <h1 class="demo__title"><T>功能演示</T></h1>
        <p class="demo__lead">
          <T>这里是一张真实入口地图：每张卡片都直接打开本站对应功能，不写演示数据、不改你的账号内容。
          需要登录或站主权限的入口已经标出来。</T>
        </p>
      </div>
      <div class="demo__head-side">
        <LangSwitch />
        <RouterLink to="/" class="demo__back"><T>← 回首页</T></RouterLink>
      </div>
    </header>

    <div class="demo__stats">
      <span><b>{{ ITEMS.length }}</b> <T>个入口</T></span>
      <span><b>{{ GROUPS.length - 1 }}</b> <T>个分区</T></span>
      <span><b>{{ filtered.length }}</b> <T>个当前可见</T></span>
    </div>

    <div class="demo__controls">
      <input v-model="query" class="demo__search" :placeholder="t('搜索功能名称或说明')" />
      <div class="demo__tabs" role="group" :aria-label="t('分区筛选')">
        <button
          v-for="g in GROUPS"
          :key="g"
          type="button"
          class="demo__tab"
          :class="{ 'is-on': group === g }"
          @click="group = g"
        >{{ t(g) }}</button>
      </div>
    </div>

    <section v-for="[name, items] in grouped" :key="name" class="demo__section">
      <h2 class="demo__section-title">{{ t(name) }} <i>{{ items.length }}</i></h2>
      <div class="demo__grid">
        <article v-for="item in items" :key="item.id" class="demo__card" :class="{ 'is-locked': !canOpen(item.need) }">
          <div class="demo__card-top">
            <span class="demo__badge">{{ item.badge ?? '·' }}</span>
            <span class="demo__need" :class="`need-${item.need}`">{{ needLabel(item.need) }}</span>
          </div>
          <h3 class="demo__card-title">{{ t(item.title) }}</h3>
          <p class="demo__card-desc">{{ t(item.desc) }}</p>
          <button type="button" class="demo__open" @click="open(item)">
            {{ t('打开') }} <span aria-hidden="true">→</span>
          </button>
        </article>
      </div>
    </section>

    <p v-if="!filtered.length" class="demo__empty"><T>没有匹配的功能，换个关键词试试。</T></p>

    <footer class="demo__foot">
      <T>演示页本身不采集任何数据；进入具体功能后，规则以那个页面为准。</T>
    </footer>
  </div>
</template>

<style scoped>
.demo {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: clamp(1rem, 3vw, 2.4rem);
  color: var(--read-fg, #1d2b3a);
}
.demo__head { display: flex; flex-wrap: wrap; gap: 1rem; justify-content: space-between; align-items: flex-start; }
.demo__eyebrow { margin: 0 0 0.4rem; font-size: 0.68rem; letter-spacing: 0.18em; color: var(--read-fg-3, #64768a); }
.demo__title { margin: 0; font-size: clamp(1.5rem, 3vw, 2.2rem); letter-spacing: 0.08em; }
.demo__lead { max-width: 44rem; margin: 0.5rem 0 0; font-size: 0.82rem; line-height: 1.8; color: var(--read-fg-2, #42556a); }
.demo__head-side { display: flex; align-items: center; gap: 0.8rem; }
.demo__back {
  border: 1px solid var(--read-line, #e2e9f2); border-radius: 8px; padding: 0.35rem 0.7rem;
  color: var(--read-fg-2, #42556a); font-size: 0.75rem; text-decoration: none;
}
.demo__stats { display: flex; gap: 1.4rem; margin: 1.2rem 0 0.9rem; font-size: 0.76rem; color: var(--read-fg-3, #64768a); }
.demo__stats b { font-size: 1.1rem; color: var(--read-accent, #3b8a04); }
.demo__controls { display: flex; flex-direction: column; gap: 0.6rem; margin-bottom: 1.4rem; }
.demo__search {
  width: 100%; max-width: 32rem; border: 1px solid var(--read-line, #e2e9f2);
  border-radius: 9px; padding: 0.5rem 0.75rem; background: rgb(var(--read-tint, 255 255 255) / 0.8);
  color: var(--read-fg, #1d2b3a); font-size: 0.8rem;
}
.demo__tabs { display: flex; flex-wrap: wrap; gap: 0.4rem; }
.demo__tab {
  border: 1px solid var(--read-line, #e2e9f2); border-radius: 999px; padding: 0.24rem 0.7rem;
  background: transparent; color: var(--read-fg-2, #42556a); font-size: 0.72rem; cursor: pointer;
}
.demo__tab.is-on { border-color: var(--read-accent, #3b8a04); color: var(--read-accent, #3b8a04); }
.demo__section { margin-bottom: 1.8rem; }
.demo__section-title { font-size: 0.92rem; letter-spacing: 0.05em; margin: 0 0 0.7rem; }
.demo__section-title i { font-style: normal; font-size: 0.7rem; opacity: 0.55; margin-left: 0.3rem; }
.demo__grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr)); gap: 0.8rem; }
.demo__card {
  display: flex; flex-direction: column; gap: 0.45rem; min-height: 10rem;
  border: 1px solid var(--read-line, #e2e9f2); border-radius: 12px;
  padding: 0.85rem; background: rgb(var(--read-tint, 255 255 255) / var(--surface-card, 0.95));
}
.demo__card.is-locked { opacity: 0.72; border-style: dashed; }
.demo__card-top { display: flex; align-items: center; justify-content: space-between; }
.demo__badge {
  display: grid; place-items: center; min-width: 1.6rem; height: 1.6rem;
  border-radius: 6px; background: var(--read-accent, #3b8a04); color: #fff; font-size: 0.68rem;
}
.demo__need { font-size: 0.66rem; color: var(--read-fg-3, #64768a); }
.demo__need.need-admin { color: #b04a3a; }
.demo__card-title { margin: 0; font-size: 0.92rem; }
.demo__card-desc { margin: 0; flex: 1; font-size: 0.74rem; line-height: 1.7; color: var(--read-fg-2, #42556a); }
.demo__open {
  align-self: flex-start; border: 0; padding: 0.2rem 0; background: transparent;
  color: var(--read-accent, #3b8a04); font-size: 0.74rem; cursor: pointer;
}
.demo__empty, .demo__foot { font-size: 0.74rem; color: var(--read-fg-3, #64768a); }
.demo__foot { margin-top: 2rem; border-top: 1px solid var(--read-line, #e2e9f2); padding-top: 0.8rem; }
</style>
