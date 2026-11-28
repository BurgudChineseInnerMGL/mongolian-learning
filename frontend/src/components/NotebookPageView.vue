<script setup lang="ts">
/**
 * 一页笔记本的**只读**渲染（P4.20）。
 *
 * 编辑态在 NotebookEditor 里（textarea / 工具栏 / 画布全都可改），
 * 这里只负责"看"：分享页、公开页、以及编辑器里的预览都走这一个组件，
 * 免得两套模板慢慢长歪 —— 编辑器怎么显示，导出的页面就怎么显示。
 *
 * 附件用 blob URL（见 utils/notebookAssets）：分享页传 code，靠分享码取字节；
 * 登录态不传 code，走 Authorization。
 */
import { onBeforeUnmount, reactive, watch } from 'vue'
import DirText from '@/components/DirText.vue'
import PenCanvas from '@/components/PenCanvas.vue'
import { assetUrl } from '@/utils/notebookAssets'
import type { NotebookAsset, NotebookBlock } from '@/types'

const props = withDefaults(
  defineProps<{
    blocks: NotebookBlock[]
    assets: NotebookAsset[]
    /** 公开分享页的分享码；不传表示走登录鉴权 */
    code?: string
    /** 加密本的解锁令牌（附件也要过这关） */
    token?: string
  }>(),
  { code: '', token: '', blocks: () => [], assets: () => [] }
)

/** 附件 id → 可显示 URL（取不到就是空串，模板里退化成占位提示） */
const urls = reactive<Record<number, string>>({})

let alive = true
onBeforeUnmount(() => {
  alive = false
})

const assetOf = (id: number | undefined) => (id ? props.assets.find((a) => a.id === id) : undefined)

watch(
  () => `${props.token}|${props.assets.map((a) => a.id).join(',')}`,
  () => {
    for (const a of props.assets) {
      // 用真值判断而不是 undefined：解锁前取失败会留一个空串，
      // 解锁后 token 变了要再试一次，否则图永远是"没能载入"
      if (urls[a.id]) continue
      void assetUrl(a.id, props.code || undefined, props.token || undefined).then((url) => {
        if (alive) urls[a.id] = url
      })
    }
  },
  { immediate: true }
)
</script>

<template>
  <div class="npv">
    <template v-for="b in blocks" :key="b.id">
      <!-- 文字 / 引用：方向标记（@//shu/#）由 DirText 解析 -->
      <p v-if="b.type === 'text'" class="npv__text">
        <DirText :text="b.text" :dir="b.dir === 'v' ? 'v' : 'h'" />
      </p>
      <blockquote v-else-if="b.type === 'quote'" class="npv__quote">
        <DirText :text="b.text" :dir="b.dir === 'v' ? 'v' : 'h'" />
      </blockquote>

      <!-- 小标题：1/2/3 级只在字号上区分 -->
      <component :is="`h${Math.min(3, Math.max(1, b.level ?? 2))}`" v-else-if="b.type === 'heading'" class="npv__head">
        <DirText :text="b.text" />
      </component>

      <hr v-else-if="b.type === 'divider'" class="npv__hr" />

      <figure v-else-if="b.type === 'image'" class="npv__fig">
        <img v-if="urls[b.assetId]" :src="urls[b.assetId]" :alt="b.caption || ''" :style="{ width: `${b.w ?? 100}%` }" />
        <p v-else class="npv__missing">图片没能载入（可能已被删除或没有权限）</p>
        <figcaption v-if="b.caption" class="npv__cap">{{ b.caption }}</figcaption>
      </figure>

      <div v-else-if="b.type === 'audio'" class="npv__audio">
        <audio v-if="urls[b.assetId]" :src="urls[b.assetId]" controls preload="metadata" />
        <p v-else class="npv__missing">录音没能载入</p>
        <p v-if="b.title" class="npv__cap">{{ b.title }}</p>
      </div>

      <div v-else-if="b.type === 'hand'" class="npv__hand">
        <PenCanvas
          :strokes="b.strokes ?? []"
          :width="b.w || 1000"
          :height="b.h || 620"
          :bg="b.bg || 'grid'"
          read-only
        />
      </div>
    </template>

    <p v-if="blocks.length === 0" class="npv__empty">这一页还是空的。</p>
  </div>
</template>

<style scoped>
.npv {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}
.npv__text {
  margin: 0;
  font-size: 0.94rem;
  line-height: 1.95;
  color: #1d2b3a;
  white-space: pre-wrap;
  word-break: break-word;
}
.npv__quote {
  margin: 0;
  padding: 0.5rem 0 0.5rem 0.9rem;
  border-left: 3px solid rgb(88 204 2 / 0.55);
  font-size: 0.9rem;
  line-height: 1.9;
  color: #42556a;
  white-space: pre-wrap;
}
.npv__head {
  margin: 0.2rem 0 0;
  color: #1d2b3a;
  line-height: 1.5;
}
h1.npv__head {
  font-size: 1.22rem;
}
h2.npv__head {
  font-size: 1.06rem;
}
h3.npv__head {
  font-size: 0.96rem;
}
.npv__hr {
  margin: 0.2rem 0;
  border: none;
  border-top: 1px solid #e5e5e5;
}
.npv__fig {
  margin: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.4rem;
}
.npv__fig img {
  max-width: 100%;
  height: auto;
  border-radius: 8px;
  border: 1px solid #e5e5e5;
}
.npv__cap {
  margin: 0;
  font-size: 0.76rem;
  color: #8a8a8a;
  text-align: center;
}
.npv__audio {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 0.6rem 0.7rem;
  background: rgb(88 204 2 / 0.07);
  border: 1px solid rgb(88 204 2 / 0.22);
  border-radius: 10px;
}
.npv__audio audio {
  width: 100%;
}
.npv__hand {
  border: 1px solid #e5e5e5;
  border-radius: 10px;
  overflow: hidden;
}
.npv__missing {
  margin: 0;
  padding: 0.6rem 0.7rem;
  font-size: 0.78rem;
  color: #a5761a;
  background: rgb(244 208 111 / 0.16);
  border: 1px dashed rgb(212 175 55 / 0.55);
  border-radius: 8px;
}
.npv__empty {
  margin: 0;
  font-size: 0.8rem;
  color: #8a8a8a;
}
</style>
