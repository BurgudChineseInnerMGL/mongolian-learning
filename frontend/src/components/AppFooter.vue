<script setup lang="ts">
import T from '@/components/T.vue'
/**
 * 全站页脚：ICP 备案号 + 公安联网备案号。
 *
 * 为什么不 fixed 浮在底部：这个应用是「整屏 app」排版（App.vue 根节点 h-screen，
 * /main 的四个面板各自内部滚动，右下角还有翻页按钮），浮层会盖住内容和按钮。
 * 让它当 flex 的最后一个子项，高度自然从 main 里让出来 —— 每个页面都能看到，
 * 又不会和任何交互元素打架。
 *
 * 两个号都必须能点进官方核验页，否则核查时会被判「未按要求挂链接」：
 *   ① ICP 号 → 工信部政务服务平台 beian.miit.gov.cn（备案查询入口）；
 *   ② 公安联网备案号 → 全国互联网安全管理服务平台按 code 精确查询
 *      （code 就是备案号里那段数字，不能省，省了会落到列表页）。
 * 公安备案号还要求**带徽标图标**，见 public/beian-gongan.png。
 * rel="noreferrer" 与备案平台给的示例代码保持一致（现代浏览器里它已隐含 noopener）。
 *
 * 图标为什么走 public 而不是 assets 里 import：备案平台给的是
 * `<img src="图标">` 这种写法，核查时可能在源码里找 img；
 * 放 public 能保证站点根下有一个真实图片文件（/beian-gongan.png），
 * 而 import 会被 Vite 内联成 data URI（小于 4KB），源码里看不到图片地址。
 */
/* 备案号属于站主的实名信息，不进版本库：部署时在 frontend/.env.local 里配
   VITE_ICP_NO / VITE_GONGAN_NO / VITE_GONGAN_CODE（见 .env.example）。
   留空则对应的备案链接不渲染 —— 线上部署前必须填，否则不符合备案展示要求。 */
const ICP = import.meta.env.VITE_ICP_NO ?? ''
const ICP_HREF = 'https://beian.miit.gov.cn/'

const GONGAN = import.meta.env.VITE_GONGAN_NO ?? ''
const GONGAN_CODE = import.meta.env.VITE_GONGAN_CODE ?? ''
const GONGAN_HREF = `https://beian.mps.gov.cn/#/query/webSearch?code=${GONGAN_CODE}`
const GONGAN_ICON = '/beian-gongan.png'
</script>

<template>
  <footer class="appfoot">
    <!-- 校对入口（P4.29）：蒙文母语者/译者从这里进「页面蒙文校对」，
         改完可以导出文件，也可以直接投稿给站主审核。 -->
    <RouterLink to="/demo" class="appfoot__link appfoot__link--tool" title="全站功能演示 · 一张真实入口地图">
      <span>DEMO · <T>功能演示</T></span>
    </RouterLink>
    <RouterLink to="/copy" class="appfoot__link appfoot__link--tool" title="逐条校对页面上的蒙古文 · 可导出、可投稿">
      <span>ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ · <T>蒙文校对</T></span>
    </RouterLink>
    <a
      v-if="ICP"
      class="appfoot__link"
      :href="ICP_HREF"
      target="_blank"
      rel="noreferrer"
      :title="`${ICP} · 工业和信息化部政务服务平台（ICP 备案查询）`"
    >
      {{ ICP }}
    </a>
    <a
      v-if="GONGAN"
      class="appfoot__link"
      :href="GONGAN_HREF"
      target="_blank"
      rel="noreferrer"
      :title="`${GONGAN} · 全国互联网安全管理服务平台（备案信息核验）`"
    >
      <img class="appfoot__icon" :src="GONGAN_ICON" alt="公安备案" width="13" height="14" />
      <span>{{ GONGAN }}</span>
    </a>
  </footer>
</template>

<style scoped>
.appfoot {
  flex: none; /* 不参与 flex 伸缩，main 让出这一行的高度 */
  position: relative;
  z-index: 10; /* 和 App.vue 里内容层同层，压在背景层之上 */
  display: flex;
  flex-wrap: wrap; /* 窄屏放不下就换行，不截断备案号 */
  align-items: center;
  justify-content: center;
  gap: 4px 6px;
  padding: 2px 12px calc(2px + env(safe-area-inset-bottom, 0px));
  line-height: 1;
}

.appfoot__link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border: 1px solid var(--sk-panel-border-color, #e6e8ec);
  border-radius: 999px;
  background: var(--sk-panel-bg, #ffffff);
  font-size: 11px;
  letter-spacing: 0.02em;
  /* 备案号是"必须存在但不该抢眼"的信息：压低到半透明，悬停再提亮 */
  color: var(--read-fg, #1d2b3a);
  opacity: 0.55;
  text-decoration: none;
  white-space: nowrap;
  transition:
    opacity 0.15s ease,
    color 0.15s ease;
}

.appfoot__link:hover,
.appfoot__link:focus-visible {
  opacity: 1;
  color: var(--read-accent, #3b8a04);
}

/* 校对入口比备案号更"有用"，但也不该抢眼：同样半透明，只多一个绿点提示它是可点的 */
.appfoot__link--tool {
  opacity: 0.62;
  border-style: dashed;
}
.appfoot__link--tool span {
  font-family: var(--font-mn, "Mongolian Baiti", sans-serif);
  letter-spacing: 0.04em;
}

.appfoot__link:focus-visible {
  outline: 2px solid var(--read-accent, #3b8a04);
  outline-offset: 2px;
}

/* 公安徽标：实际显示 13×14，2 倍图留足清晰度；不参与拉伸 */
.appfoot__icon {
  flex: none;
  width: 13px;
  height: 14px;
  object-fit: contain;
}

/* 手机：字号再小一档，避免和底部的输入法/手势条挤在一起 */
@media (max-width: 640px) {
  .appfoot__link {
    font-size: 10px;
    padding: 3px 8px;
    gap: 3px;
  }

  .appfoot__icon {
    width: 12px;
    height: 13px;
  }
}
</style>
