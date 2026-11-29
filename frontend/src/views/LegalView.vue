<script setup lang="ts">
/**
 * 法律文本页（/privacy、/terms）。
 *
 * 正文来自 docs/legal/*.md，由 MarkdownDoc 渲染 —— 改条款只改那份 md，
 * 网页和仓库不会出现两份不一致的版本。
 *
 * 这两个页面是注册同意流程的一部分：注册页的勾选框直接链到这里，
 * 所以任何人都能匿名访问（不在路由守卫的登录白名单之外加限制）。
 */
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { LEGAL_TEXTS, LEGAL_TITLES, type LegalDocId } from '@/content/legal'
import MarkdownDoc from '@/components/MarkdownDoc.vue'

const props = defineProps<{ doc: LegalDocId }>()
const router = useRouter()

const source = computed(() => LEGAL_TEXTS[props.doc])
const otherDoc = computed<LegalDocId>(() => (props.doc === 'privacy' ? 'terms' : 'privacy'))
const otherTitle = computed(() => LEGAL_TITLES[otherDoc.value])

function back() {
  // 直接打开链接进来时没有上一条历史，退回首页而不是把人卡在这里
  if (window.history.length > 1) router.back()
  else router.push('/')
}
</script>

<template>
  <div class="legal-page">
    <div class="legal-bar">
      <button type="button" class="legal-back" @click="back">← 返回</button>
      <span class="legal-title">{{ LEGAL_TITLES[doc] }}</span>
      <RouterLink class="legal-switch" :to="`/${otherDoc}`">{{ otherTitle }}</RouterLink>
    </div>

    <main class="legal-body">
      <MarkdownDoc :source="source" />
      <p class="legal-foot">
        本文目前只有中文版。条款内容以本页为准，仓库中的
        <code>docs/legal/{{ doc }}.md</code> 是同一份正文。
      </p>
    </main>
  </div>
</template>

<style scoped>
.legal-page {
  /* 不能用 min-height:100vh —— 外层 App.vue 是 h-screen 的 flex 列，
     下面还挂着一行页脚。100vh 会把页脚顶出去、叠在正文最后一行上。
     这里用 100% 占满 main 的剩余高度，滚动交给 .legal-body。 */
  height: 100%;
  min-height: 0;
  background: #ffffff;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 10px;
}

/* 顶部条固定，长文档滚到中间也能随时返回 */
.legal-bar {
  position: sticky;
  top: 0;
  z-index: 10;
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  padding-top: calc(10px + env(safe-area-inset-top, 0px));
  border-bottom: 1px solid #eceff3;
  background: rgb(255 255 255 / 0.92);
  backdrop-filter: blur(8px);
}

.legal-back,
.legal-switch {
  flex: none;
  padding: 4px 10px;
  border: 1px solid #e6e8ec;
  border-radius: 999px;
  background: #fff;
  font-size: 12px;
  color: #1d2b3a;
  text-decoration: none;
  cursor: pointer;
  transition:
    opacity 0.15s ease,
    border-color 0.15s ease;
}
.legal-back:hover,
.legal-switch:hover {
  border-color: #b7c4d4;
}

.legal-title {
  flex: 1;
  text-align: center;
  font-size: 13px;
  font-weight: 600;
  color: #1f2d3d;
  letter-spacing: 0.04em;
}

.legal-body {
  flex: 1;
  overflow-y: auto;
  padding: 28px 20px calc(48px + env(safe-area-inset-bottom, 0px));
}

.legal-foot {
  max-width: 46em;
  margin: 2.5em auto 0;
  padding-top: 1em;
  border-top: 1px solid #eceff3;
  font-size: 12px;
  line-height: 1.7;
  color: #8a94a3;
}
.legal-foot code {
  padding: 1px 4px;
  border-radius: 3px;
  background: #f1f4f8;
  font-size: 0.95em;
}

@media (max-width: 640px) {
  .legal-body {
    padding: 20px 16px calc(40px + env(safe-area-inset-bottom, 0px));
  }
}
</style>
