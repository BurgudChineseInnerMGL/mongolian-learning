/**
 * 会员与记忆曲线状态（P4.20）。
 *
 * 为什么单独一个 store 而不是塞进 user：曲线参数是"表单级"的对象，
 * 训练时不需要它；会员状态又要被好几个面板（学习 / 笔记本 / 设置）读。
 * 放一起最省事，也避免每个组件各拉一次接口。
 */
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import * as vipApi from '@/api/vip'
import { ApiError } from '@/api/client'
import { useUserStore } from './user'
import type { SrsParams, SrsState, VipStatus } from '@/types'

export const useVipStore = defineStore('vip', () => {
  const user = useUserStore()

  const status = ref<VipStatus | null>(null)
  const srs = ref<SrsState | null>(null)
  const loading = ref(false)
  const srsLoading = ref(false)
  const error = ref('')

  /** 会员判定：优先用 /vip 的结果；还没拉过就退回登录用户资料上的 isVip */
  const isVip = computed(() => status.value?.active ?? user.user?.isVip ?? false)
  const daysLeft = computed(() => status.value?.daysLeft ?? 0)
  const perks = computed(() => status.value?.perks ?? [])

  async function load(force = false) {
    if (status.value && !force) return status.value
    loading.value = true
    error.value = ''
    try {
      status.value = await vipApi.fetchVip()
      return status.value
    } catch (err) {
      error.value = err instanceof ApiError ? err.message : '状态加载失败'
      return null
    } finally {
      loading.value = false
    }
  }

  /** 兑换：成功后后端把用户资料一起回来，顺手更新登录态（导航上的会员标记会立刻变） */
  async function redeem(code: string) {
    const res = await vipApi.redeemVipCode(code)
    status.value = {
      active: res.active,
      until: res.until,
      daysLeft: res.daysLeft,
      source: res.source,
      perks: res.perks,
      limits: res.limits,
      logs: res.logs,
    }
    user.user = res.user
    await loadSrs(true)
    return res
  }

  async function loadSrs(force = false) {
    if (srs.value && !force) return srs.value
    srsLoading.value = true
    try {
      srs.value = await vipApi.fetchSrs()
      return srs.value
    } finally {
      srsLoading.value = false
    }
  }

  function adopt(res: SrsState & { user?: typeof user.user }) {
    srs.value = {
      isVip: res.isVip,
      custom: res.custom,
      params: res.params,
      defaults: res.defaults,
      fields: res.fields,
      presets: res.presets,
      project: res.project,
    }
    if (res.user) user.user = res.user
  }

  async function saveSrs(payload: { params?: SrsParams; preset?: string }) {
    const res = await vipApi.saveSrs(payload)
    adopt(res)
    return res
  }

  async function resetSrs() {
    const res = await vipApi.resetSrs()
    adopt(res)
    return res
  }

  /** 退出登录时清空（否则换账号会看到上一个人的会员状态） */
  function clear() {
    status.value = null
    srs.value = null
    error.value = ''
  }

  return {
    status,
    srs,
    loading,
    srsLoading,
    error,
    isVip,
    daysLeft,
    perks,
    load,
    redeem,
    loadSrs,
    saveSrs,
    resetSrs,
    clear,
  }
})
