/**
 * 「记住密码」：把用户名 + 密码存在**本机浏览器**的 localStorage 里，下次打开登录页自动填上。
 *
 * ⚠️ 说清楚它是什么：这只是**混淆**，不是加密 —— 密钥无论如何都得放在前端，
 *    所以任何能打开这台浏览器（或能在这页面跑一段 JS）的人都能把它解出来。
 *    它的作用是不让人在 devtools / 截图里一眼看到明文，仅此而已。
 *    真正的"免密"应该靠登录态本身（后端会话 30 天，token 存在 localStorage），
 *    所以界面上会写明"公用电脑上别勾"。
 *
 * 只在**登录成功之后**才写（打错的密码不会被存下来）；取消勾选立刻删。
 */
const KEY = 'mw.remember'
const SALT = 'mw-remember-v1'

export interface RememberedLogin {
  username: string
  password: string
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** 与固定盐做异或（可逆；只是让明文不出现在 localStorage 里） */
function xor(bytes: Uint8Array): Uint8Array {
  const salt = encoder.encode(SALT)
  const out = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i += 1) {
    out[i] = (bytes[i] ?? 0) ^ (salt[i % salt.length] ?? 0)
  }
  return out
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

/** 刚才登录成功 → 记下来 */
export function saveRemembered(username: string, password: string): void {
  try {
    const payload = JSON.stringify({ username, password } satisfies RememberedLogin)
    localStorage.setItem(KEY, toBase64(xor(encoder.encode(payload))))
  } catch (err) {
    // 隐私模式 / 存满 / 被禁用：记不住就算了，不能因此让登录失败
    console.warn('[remember] 保存失败：', err)
  }
}

/** 打开登录页时读一次；没有 / 坏了都返回 null */
export function loadRemembered(): RememberedLogin | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const data = JSON.parse(decoder.decode(xor(fromBase64(raw)))) as Partial<RememberedLogin>
    if (typeof data.username === 'string' && typeof data.password === 'string') {
      return { username: data.username, password: data.password }
    }
    return null
  } catch {
    return null
  }
}

/** 取消勾选 / 不想留了 */
export function clearRemembered(): void {
  try {
    localStorage.removeItem(KEY)
  } catch {
    // 忽略
  }
}
