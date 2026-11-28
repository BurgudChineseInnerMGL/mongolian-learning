/**
 * 记忆曲线（间隔重复）的**参数化**实现 —— P4.20 的「精细自定义」。
 *
 * 以前的调度是写死的：again → 1 天、good → 1/3/×ease、easy → ×1.3。
 * 这套默认值对大多数人是合适的，但每个人记性、每天可支配的时间、
 * 考试还剩几天都不一样，所以把公式里的每个数字都开放成参数：
 *
 *   againDays    答「忘了」之后隔几天再来（0.5–30）
 *   firstStep    第一次答对后的间隔（天）
 *   secondStep   第二次答对后的间隔（天）
 *   startEase    新词的初始难度系数（1.3–3.0，越大间隔涨得越快）
 *   minEase      难度系数的下限（防止越错越短、短到天天见面）
 *   maxEase      上限（防止一次「简单」就放飞）
 *   lapseEase    答「忘了」时难度系数降多少
 *   easyEase     答「简单」时难度系数加多少
 *   easyBonus    「简单」在间隔上额外乘的倍数
 *   maxInterval  间隔上限（天）—— 想"考前必须再见一面"就调小
 *   retention    目标记忆保持率。这是唯一一个"反直觉"的参数：
 *                它按 Ebbinghaus 曲线换算成间隔缩放 ——
 *                  retention 0.90 → ×1.00（标准）
 *                  retention 0.80 → ×2.12（更少复习、忘得更多）
 *                  retention 0.97 → ×0.29（几乎天天见，适合突击）
 *                公式 log(retention)/log(0.9) 来自「保持率随间隔指数衰减」的假设。
 *
 * **不做**的事：不引入 FSRS 那种十几维的模型。参数一多，用户就不知道自己在调什么，
 * 而且没有真实复习日志拟合出来的权重，看起来精确、其实全是猜的。
 * 这里每一项都能用一句话解释清楚，滑到哪儿、界面上就能算出"下次几天后"。
 */

const DAY = 86400_000

/** 默认值 = 老版本的写死行为，老用户升级后曲线不变 */
export const DEFAULTS = Object.freeze({
  againDays: 1,
  firstStep: 1,
  secondStep: 3,
  startEase: 2.5,
  minEase: 1.3,
  maxEase: 3.2,
  lapseEase: 0.2,
  easyEase: 0.15,
  easyBonus: 1.3,
  maxInterval: 365,
  retention: 0.9,
})

/**
 * 每个参数的合法区间 + 步长。前端滑杆直接用这份定义渲染，
 * 所以"界面上能拖到的范围"和"后端愿意接受的数值"永远是同一套。
 */
export const SRS_FIELDS = [
  { key: 'againDays', min: 0.5, max: 30, step: 0.5, unit: 'day', label: '忘了之后隔几天' },
  { key: 'firstStep', min: 1, max: 14, step: 1, unit: 'day', label: '第一次答对' },
  { key: 'secondStep', min: 1, max: 30, step: 1, unit: 'day', label: '第二次答对' },
  { key: 'startEase', min: 1.3, max: 3, step: 0.05, unit: 'x', label: '初始难度系数' },
  { key: 'minEase', min: 1.1, max: 2, step: 0.05, unit: 'x', label: '难度系数下限' },
  { key: 'maxEase', min: 2, max: 4, step: 0.05, unit: 'x', label: '难度系数上限' },
  { key: 'lapseEase', min: 0, max: 0.5, step: 0.05, unit: 'x', label: '答错时降多少' },
  { key: 'easyEase', min: 0, max: 0.4, step: 0.05, unit: 'x', label: '答简单时加多少' },
  { key: 'easyBonus', min: 1, max: 2, step: 0.05, unit: 'x', label: '简单额外倍数' },
  { key: 'maxInterval', min: 7, max: 730, step: 1, unit: 'day', label: '最长间隔' },
  { key: 'retention', min: 0.7, max: 0.97, step: 0.01, unit: '%', label: '目标记忆保持率' },
]

export const PRESETS = [
  {
    id: 'gentle',
    label: '温和',
    note: '每天要背的量最少。间隔拉得长，忘得也多一点 —— 适合只想"别忘光"的人。',
    params: { ...DEFAULTS, retention: 0.85, maxInterval: 180, lapseEase: 0.15, easyBonus: 1.35 },
  },
  {
    id: 'standard',
    label: '标准',
    note: '默认值。SM-2 的常见配置，兼顾量和记忆效果。',
    params: { ...DEFAULTS },
  },
  {
    id: 'intensive',
    label: '强化',
    note: '更密地复习，间隔涨得慢。同样的词，每天花的时间大约是标准的 1.5 倍。',
    params: { ...DEFAULTS, retention: 0.95, firstStep: 1, secondStep: 2, maxInterval: 240, easyBonus: 1.15 },
  },
  {
    id: 'exam',
    label: '考前突击',
    note: '上限压到 30 天、保持率拉到 0.97：一个月内要考的东西，不允许它"排到考完以后"。',
    params: { ...DEFAULTS, retention: 0.97, maxInterval: 30, secondStep: 2, againDays: 0.5 },
  },
]

const FLOAT_KEYS = new Set(['startEase', 'minEase', 'maxEase', 'lapseEase', 'easyEase', 'easyBonus', 'retention'])

/**
 * 清洗用户传来的参数：只认白名单里的键，逐项按区间夹紧。
 * **不抛错**，因为前端滑杆本来就拖不出界；这里主要是防手改请求。
 * 一个字段都不合法时返回 null（= 用默认值），而不是半套参数。
 */
export function sanitizeSrs(input) {
  if (!input || typeof input !== 'object') return null
  const out = {}
  let hit = 0
  for (const f of SRS_FIELDS) {
    const raw = input[f.key]
    if (raw === undefined || raw === null || raw === '') continue
    let n = Number(raw)
    if (!Number.isFinite(n)) continue
    n = Math.min(f.max, Math.max(f.min, n))
    if (!FLOAT_KEYS.has(f.key)) n = Math.round(n)
    out[f.key] = n
    hit += 1
  }
  if (hit === 0) return null
  return normalizeSrs(out)
}

/**
 * 合并默认值 + 修正互相矛盾的地方。
 * 例如 minEase > startEase 会让新词第一次就"降到底"，maxEase < startEase 同理；
 * 这类组合界面上能拖出来，所以在这里兜住，而不是指望用户自己发现。
 */
export function normalizeSrs(partial) {
  const p = { ...DEFAULTS, ...(partial ?? {}) }
  if (p.minEase > p.startEase) p.minEase = p.startEase
  if (p.maxEase < p.startEase) p.maxEase = p.startEase
  if (p.secondStep < p.firstStep) p.secondStep = p.firstStep
  if (p.againDays > p.maxInterval) p.againDays = Math.min(p.maxInterval, 30)
  return p
}

/** retention → 间隔缩放（0.9 为 1.0） */
export function retentionFactor(retention) {
  const r = Math.min(0.99, Math.max(0.5, Number(retention) || 0.9))
  return Math.log(r) / Math.log(0.9)
}

/**
 * 算下一次间隔。参数语义与老版本完全一致（DEFAULTS 下结果逐位相同），
 * 只是所有数字都从 params 里取。
 *
 * @returns {{reps:number, lapses:number, ease:number, intervalDays:number, dueAt:string}}
 */
export function nextSchedule(row, grade, params, now = Date.now()) {
  const p = normalizeSrs(params)
  const factor = retentionFactor(p.retention)

  let reps = row?.reps ?? 0
  let lapses = row?.lapses ?? 0
  let ease = row?.ease ?? p.startEase
  const previous = row?.interval_days ?? 0

  let intervalDays
  if (grade === 'again') {
    reps = 0
    lapses += 1
    ease = Math.max(p.minEase, ease - p.lapseEase)
    intervalDays = p.againDays
  } else {
    reps += 1
    if (grade === 'easy') ease = Math.min(p.maxEase, ease + p.easyEase)
    if (reps === 1) intervalDays = p.firstStep
    else if (reps === 2) intervalDays = p.secondStep
    else intervalDays = Math.max(1, Math.round(previous * ease))
    if (grade === 'easy') intervalDays = Math.round(intervalDays * p.easyBonus)
  }

  // 保持率缩放：先乘，再夹到 [1, maxInterval]
  intervalDays = intervalDays * factor
  intervalDays = Math.min(p.maxInterval, Math.max(0.5, Math.round(intervalDays * 10) / 10))

  return {
    reps,
    lapses,
    ease: Math.round(ease * 100) / 100,
    intervalDays,
    dueAt: new Date(now + intervalDays * DAY).toISOString(),
  }
}

/**
 * 曲线预览：新词一路答「认识」/「简单」时，接下来 N 次的间隔。
 * 界面拿它画那条"越背越稀"的阶梯，用户改参数能立刻看到形状变化。
 */
export function projectIntervals(params, times = 8) {
  const p = normalizeSrs(params)
  const out = { good: [], easy: [], again: [] }
  for (const grade of ['good', 'easy']) {
    let row = { reps: 0, lapses: 0, ease: p.startEase, interval_days: 0 }
    for (let i = 0; i < times; i++) {
      const next = nextSchedule(row, grade, p, Date.UTC(2026, 0, 1))
      out[grade].push(Math.round(next.intervalDays * 10) / 10)
      row = { reps: next.reps, lapses: next.lapses, ease: next.ease, interval_days: next.intervalDays }
    }
  }
  out.again = [Math.round(p.againDays * 10) / 10]
  return out
}
