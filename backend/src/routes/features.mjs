/**
 * 站点功能开关（P4.27）
 *
 *   GET   /api/features          公开：当前开了哪些功能（前端据此决定是否显示入口）
 *   PATCH /api/admin/features    站主：开 / 关
 *
 * 目前只有一项：
 *
 *   vip —— "会员功能已开启"。**默认关闭**。
 *   关着的时候：前台不出现「支持」入口（支持/鸣谢页只在真正开始做会员之后才有意义），
 *              整站看起来就是一个纯免费的学习站；
 *   打开之后：「支持」入口出现，会员相关的说明才有上下文。
 *
 * 为什么放在服务端而不是前端写死：
 *   开关要能被站主改、改完所有客户端立刻一致 —— 前端写死就只能改代码重新部署。
 *   值存在 app_config 的 features 键里（和 support 文案同一套机制，不需要新表）。
 */
import { isAdmin, readConfig, writeConfig } from '../db.mjs'
import { HttpError } from '../http.mjs'

const CONFIG_KEY = 'features'

/** 默认值：全是关。新部署的站默认不露出任何"会员/支持"相关入口。 */
const DEFAULTS = Object.freeze({ vip: false })

/** 读当前开关（缺字段 / 脏数据都退回默认值，别让一个坏值把功能全打开） */
export function readFeatures() {
  const raw = readConfig(CONFIG_KEY, null)
  const out = { ...DEFAULTS }
  if (raw && typeof raw === 'object') {
    for (const key of Object.keys(DEFAULTS)) {
      if (typeof raw[key] === 'boolean') out[key] = raw[key]
    }
  }
  return out
}

/** GET /api/features —— 公开，不需要登录（登录页也要知道该不该露出入口） */
export function getFeatures() {
  return { status: 200, body: readFeatures() }
}

/** PATCH /api/admin/features —— 站主：只改传进来的字段 */
export function updateFeatures({ body, user }) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能改功能开关')
  const next = readFeatures()
  let touched = 0
  for (const key of Object.keys(DEFAULTS)) {
    const v = body?.[key]
    if (typeof v === 'boolean') {
      next[key] = v
      touched += 1
    }
  }
  if (touched === 0) throw new HttpError(400, 'NO_FIELDS', '没有要改的开关（只接受布尔值）')
  writeConfig(CONFIG_KEY, next)
  return { status: 200, body: next }
}
