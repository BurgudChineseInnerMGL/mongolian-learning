import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { VueQueryPlugin } from '@tanstack/vue-query'
import VueVirtualScroller from 'vue-virtual-scroller'
import 'vue-virtual-scroller/dist/vue-virtual-scroller.css'

import App from './App.vue'
import router from './router'
import './style.css'
// 可读性层放最后：它要给面板/词条钉不透明度下限、压回浅色文字，必须压过前面的样式
import './styles/readability.css'
// 界面风格层（简约 / Aero / Win11 / Win98 / WinXP）放在可读性层之后：
// 它按 html[data-skin] 整体换一套外观，要压过上面所有样式；Aero 那一档不参与覆盖。
import './styles/skins.css'
// 全局文字格式层（汉字 / 蒙文的字体、字重、字距、行距）再放最后：
// 它要用 !important 压过组件里写死的行高，并让皮肤读 --font-ui 而不是写死字体。
import './styles/typography.css'
// 蒙古文统一显示层必须最后加载：蒙文的竖排 / 字体 / 字距锁死 / 词距要压过
// 上面所有层（包括皮肤的字体声明和组件里写死的 letter-spacing）。
import './styles/mongolian.css'
// 输入方向层：竖排输入框的书写模式与尺寸（data-dir 由 composables/useInputDir.ts 写）。
// 放在蒙文层之后，因为竖排输入框要复用 --font-mn / --mn-word。
import './styles/inputs.css'
// 界面语言层放最最后：它要把界面骨架里的蒙文从 --mn-scale 放大里摘出来，
// 并让竖排块在按钮/表头/导航里按中线对齐（详见 styles/i18n.css 的说明）。
import './styles/i18n.css'
// 手机端兜底：dvh 高度、输入框 16px、弹窗贴边
import './styles/mobile.css'
/* 蒙古文模板皮肤层：由 scripts/build-mongol-ui-css.mjs 从模板 full.css 生成，
   每条规则都带 html[data-locale='mn'] 前缀，只在「界面语言 = 蒙古文」时生效，
   中文 / 英文一个字都不受影响。页面仍是真正的 MainView（组件、状态、接口、
   弹窗、路由全部是原站的），这里只换外观：竖排、字体、配色、面板骨架。 */
import './styles/mongol-ui.css'

const app = createApp(App)

app.use(createPinia())
app.use(router)
app.use(VueQueryPlugin)
app.use(VueVirtualScroller)

app.mount('#app')
