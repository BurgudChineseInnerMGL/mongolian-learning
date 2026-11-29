/**
 * 登录用户状态。
 *
 * token 存在 localStorage（key: mw.token），进 App 时用 restore() 拿它换回用户；
 * token 失效（后端返回 401）会自动清掉，不会卡在"看起来已登录"的状态。
 */
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import * as authApi from '@/api/auth'
import { ApiError, getToken, setToken } from '@/api/client'
import type { AuthUser } from '@/types'

export const useUserStore = defineStore('user', () => {
  const user = ref<AuthUser | null>(null)
  const token = ref<string | null>(getToken())
  const loading = ref(false)
  /** restore() 是否已经跑过（路由守卫每次导航都会调，只该真正执行一次） */
  const ready = ref(false)

  const isLoggedIn = computed(() => user.value !== null)

  function apply(payload: authApi.AuthSuccess) {
    token.value = payload.token
    setToken(payload.token)
    user.value = payload.user
  }

  function clear() {
    token.value = null
    setToken(null)
    user.value = null
  }

  async function login(username: string, password: string) {
    loading.value = true
    try {
      apply(await authApi.login(username, password))
      return user.value
    } finally {
      loading.value = false
    }
  }

  async function register(
    username: string,
    password: string,
    displayName: string | undefined,
    security: authApi.RegisterSecurity | null | undefined,
    consent: authApi.RegisterConsent
  ) {
    loading.value = true
    try {
      const payload = await authApi.register(username, password, displayName, security, consent)
      apply(payload)
      return { user: user.value, quotaLeft: payload.registerQuotaLeft ?? null }
    } finally {
      loading.value = false
    }
  }

  /** 找回密码：答案正确就直接登录（后端会重建会话并把旧的全部作废） */
  async function resetPassword(username: string, answer: string, newPassword: string) {
    loading.value = true
    try {
      apply(await authApi.resetPassword(username, answer, newPassword))
      return user.value
    } finally {
      loading.value = false
    }
  }

  /** 设置密保 / 改密码：后端返回新 token 时要换掉本地那个 */
  async function saveSecurity(input: Parameters<typeof authApi.setSecurity>[0]) {
    const { user: updated } = await authApi.setSecurity(input)
    user.value = updated
    return updated
  }

  async function dropSecurity(password: string) {
    const { user: updated } = await authApi.clearSecurity(password)
    user.value = updated
    return updated
  }

  async function changePassword(currentPassword: string, newPassword: string) {
    const payload = await authApi.changePassword(currentPassword, newPassword)
    apply(payload)
    return user.value
  }

  /** 登出：先告诉后端作废 token，再清本地；后端挂了也要能退出 */
  async function logout() {
    try {
      if (token.value) await authApi.logout()
    } catch (err) {
      console.warn('[user] 通知后端登出失败（本地照样清掉）：', err)
    } finally {
      clear()
    }
  }

  /** 启动/首次导航时用本地 token 恢复登录态 */
  async function restore() {
    if (ready.value) return
    if (!token.value) {
      ready.value = true
      return
    }
    try {
      const { user: me } = await authApi.fetchMe()
      user.value = me
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 0)) {
        // 401 = token 过期/被作废；0 = 后端没起（这种情况也不该假装登录着）
        clear()
      } else {
        console.warn('[user] 恢复登录态失败：', err)
      }
    } finally {
      ready.value = true
    }
  }

  /** 改资料 / 背单词计划，成功后用后端返回的值覆盖本地 */
  async function patch(
    patchBody: Parameters<typeof authApi.updateMe>[0]
  ) {
    const { user: updated } = await authApi.updateMe(patchBody)
    user.value = updated
    return updated
  }

  /** 上传头像文件（data URL）。服务端有"每分钟一次"的冷却，失败会抛 ApiError */
  async function uploadAvatarFile(dataUrl: string) {
    const { user: updated } = await authApi.uploadAvatar(dataUrl)
    user.value = updated
    return updated
  }

  /** 上传个人页横幅 */
  async function uploadBannerFile(dataUrl: string) {
    const { user: updated } = await authApi.uploadBanner(dataUrl)
    user.value = updated
    return updated
  }

  /** 上传整屏页面背景 */
  async function uploadBackgroundFile(dataUrl: string) {
    const { user: updated } = await authApi.uploadBackground(dataUrl)
    user.value = updated
    return updated
  }

  /** 清掉自定义背景，恢复默认渐变底 */
  async function clearBackground() {
    return patch({ background: null })
  }

  return {
    user,
    token,
    loading,
    ready,
    isLoggedIn,
    login,
    register,
    resetPassword,
    saveSecurity,
    dropSecurity,
    changePassword,
    logout,
    clear,
    restore,
    patch,
    uploadAvatarFile,
    uploadBannerFile,
    uploadBackgroundFile,
    clearBackground,
  }
})
