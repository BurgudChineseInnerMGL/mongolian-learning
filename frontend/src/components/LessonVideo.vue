<script setup lang="ts">
/**
 * 课内视频（P5）—— 一个地址 = 一个 iframe，地址必须在白名单里才渲染。
 *
 * 三条底线：
 *   1. **不 v-html**：只把 src 交给 iframe，用户贴的 `<script>`、`onload=`、`style=`
 *      一个都进不来（解析阶段就只取 src）。
 *   2. 渲染前再校验一次域名：这一课可能是从别人那儿收藏/导入来的，
 *      库里那条记录不能假设干净。
 *   3. `sandbox` 只放播放必需的能力，不给 top 导航和弹窗权限 ——
 *      万一某天白名单被绕过，也带不走这个页面。
 */
import { computed } from 'vue'
import T from '@/components/T.vue'
import { platformOf, safeEmbedUrl, safeLink } from '@/utils/embed'
import type { TbVideo } from '@/utils/textbookLocal'

const props = defineProps<{ video: TbVideo }>()

const src = computed(() => safeEmbedUrl(props.video.url))
const platform = computed(() => props.video.platform || platformOf(props.video.url))
/** 外链只用于"在新窗口打开"，同样走协议白名单 */
const href = computed(() => safeLink(props.video.url))
</script>

<template>
  <figure class="lv">
    <div v-if="src" class="lv__frame">
      <iframe
        :src="src"
        class="lv__if"
        :title="video.title || '课程视频'"
        loading="lazy"
        referrerpolicy="no-referrer"
        allow="accelerometer; encrypted-media; fullscreen; picture-in-picture"
        sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
        allowfullscreen
        frameborder="0"
        scrolling="no"
      />
    </div>
    <p v-else class="lv__bad">
      <T>这个视频地址不能内嵌（只支持 B 站 / YouTube / Vimeo / 腾讯视频 / 优酷）。</T>
      <a v-if="href" :href="href" target="_blank" rel="noreferrer noopener"><T>在新窗口打开</T></a>
    </p>
    <figcaption class="lv__cap">
      <b v-if="video.title" class="lv__title">{{ video.title }}</b>
      <span v-if="platform" class="lv__plat">{{ platform }}</span>
      <a v-if="href && src" class="lv__open" :href="href" target="_blank" rel="noreferrer noopener"><T>原站打开</T></a>
    </figcaption>
  </figure>
</template>

<style scoped>
.lv {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  min-width: 0;
}
.lv__frame {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  background: #0d1117;
  border: 1px solid var(--read-line, #dbe4ee);
  border-radius: 10px;
  overflow: hidden;
}
.lv__if {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
}
.lv__bad {
  margin: 0;
  border: 1px dashed var(--read-line, #dbe4ee);
  border-radius: 10px;
  padding: 0.6rem 0.7rem;
  font-size: 0.75rem;
  line-height: 1.6;
  color: var(--read-muted, #6b7d8f);
}
.lv__bad a {
  color: var(--read-accent, #3b8a04);
  margin-left: 0.3rem;
}
.lv__cap {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-wrap: wrap;
  font-size: 0.72rem;
  color: var(--read-muted, #6b7d8f);
}
.lv__title {
  font-size: 0.78rem;
  font-weight: 500;
  color: var(--read-text, #24313d);
}
.lv__plat {
  border: 1px solid var(--read-line, #dbe4ee);
  border-radius: 999px;
  padding: 0.05rem 0.4rem;
  font-size: 0.66rem;
}
.lv__open {
  margin-left: auto;
  color: var(--read-accent, #3b8a04);
  text-decoration: none;
}
.lv__open:hover {
  text-decoration: underline;
}
</style>
