/**
 * 记忆曲线的前端计算（P4.20）。
 *
 * 和 backend/src/lib/srs.mjs 的公式**逐行对应** —— 拖滑杆时要立刻看到
 * "下次几天后"，不可能每动一下都请求一次后端。保存时后端还会用同一套公式
 * 重新算一遍并夹紧区间，所以这里算的是"预览值"，不是"最终值"。
 */
import type { SrsParams } from '@/types'

/** 保持率 → 间隔缩放（0.9 为 1.0） */
export function retentionFactor(retention: number): number {
  const r = Math.min(0.99, Math.max(0.5, Number(retention) || 0.9))
  return Math.log(r) / Math.log(0.9)
}

export interface Projected {
  good: number[]
  easy: number[]
  again: number[]
}

/** 一路答「认识」/「简单」时接下来 n 次的间隔（天） */
export function projectIntervals(params: SrsParams, times = 8): Projected {
  const factor = retentionFactor(params.retention)
  const cap = (v: number) => Math.min(params.maxInterval, Math.max(0.5, Math.round(v * 10) / 10))

  const run = (grade: 'good' | 'easy') => {
    const out: number[] = []
    let reps = 0
    let ease = params.startEase
    let interval = 0
    for (let i = 0; i < times; i++) {
      reps += 1
      if (grade === 'easy') ease = Math.min(params.maxEase, ease + params.easyEase)
      let next: number
      if (reps === 1) next = params.firstStep
      else if (reps === 2) next = params.secondStep
      else next = Math.max(1, Math.round(interval * ease))
      if (grade === 'easy') next = Math.round(next * params.easyBonus)
      interval = cap(next * factor)
      out.push(interval)
    }
    return out
  }

  return {
    good: run('good'),
    easy: run('easy'),
    again: [Math.round(params.againDays * 10) / 10],
  }
}

/** 1 → 3 → 8 天：给界面拼一句"接下来会怎么排" */
export function describeIntervals(days: number[], max = 6): string {
  return days
    .slice(0, max)
    .map((d) => (d < 1 ? `${Math.round(d * 24)} 小时` : `${d} 天`))
    .join(' → ')
}

/** 保持率的人话（0.9 就是"每次复习时有 90% 记得"） */
export function describeRetention(retention: number): string {
  const pct = Math.round(retention * 100)
  if (pct >= 96) return `${pct}% · 几乎天天见，适合考前`
  if (pct >= 92) return `${pct}% · 复习很密`
  if (pct >= 88) return `${pct}% · 标准`
  if (pct >= 82) return `${pct}% · 比较宽松`
  return `${pct}% · 拉得很长，忘得也多`
}
