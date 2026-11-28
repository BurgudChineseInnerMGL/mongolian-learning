/**
 * 站点功能开关（P4.27）。
 *
 * 只放"站主在后台开的、会影响前台露面"的开关。目前一项：
 *   vip —— 会员功能是否开启。关着的时候「支持」面板整块不出现
 *          （导航项 + 面板一起隐藏，编号也跟着重排）。
 *
 * 为什么要一个 store：导航（MainView）、会员相关文案（SrsSettings）、后台开关
 * （AdminView）都要读它；各组件各拉一次接口会互相打架 —— 后台一改，前台不刷新
 * 就还是旧值。所以统一在这里拉一次、改完就地更新。
 */
import { ref } from 'vue'
import { defineStore } from 'pinia'
import { fetchFeatures, updateFeatures, type SiteFeatures } from '@/api/features'

export const useFeaturesStore = defineStore('features', () => {
  /** 默认全关：没拉到之前不露出任何会员/支持入口，宁可少显示也别闪一下 */
  const vip = ref(false)
  const loaded = ref(false)
  const loading = ref(false)

  async function load(force = false) {
    if (loaded.value && !force) return
    loading.value = true
    try {
      const res = await fetchFeatures()
      vip.value = Boolean(res.vip)
      loaded.value = true
    } catch {
      /* 拉不到就当没开（默认值），不打扰用户 —— 这是"露面开关"，不是关键数据 */
    } finally {
      loading.value = false
    }
  }

  /** 站主改开关：成功后就地更新，前台导航会立刻跟着变 */
  async function setVip(on: boolean) {
    const res: SiteFeatures = await updateFeatures({ vip: on })
    vip.value = Boolean(res.vip)
    loaded.value = true
    return vip.value
  }

  return { vip, loaded, loading, load, setVip }
})
