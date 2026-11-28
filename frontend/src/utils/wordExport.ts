/**
 * 单词本 → CSV（在浏览器里拼好直接下载，不经过后端）。
 *
 * 两个关键点：
 *  1. **带 BOM**：Excel 打开没有 BOM 的 UTF-8 CSV 会把中文显示成乱码。
 *  2. **列和「导入本地词库」认的一模一样**（词形/转写/释义/笔记/标签/变形/例句/词组）——
 *     导出的文件能原样再导入，变形/例句/词组也不会丢（分隔符沿用词条编辑里那套 ∶ 和 ‖）。
 *
 * 只导一个单词本：换设备/备份/拿去 Excel 改，都是以"本子"为单位的。
 */
import type { WordbookEntry } from '@/types'

export const EXPORT_HEADERS = ['词形', '转写', '释义', '笔记', '标签', '变形', '例句', '词组'] as const

/** 标签在单元格里的分隔符（导入那边按 ,，、;；| 切，都认） */
const TAG_SEP = '|'
/** 变形/词组：标签∶形式；例句：蒙文‖中文‖来源 */
const KV_SEP = '∶'
const PART_SEP = '‖'

/** CSV 单元格转义：含引号/逗号/换行、或首尾有空白（Excel 会吃掉）就加引号 */
const cellText = (value: string): string => {
  const s = value ?? ''
  const needQuote = /[",\r\n]/.test(s) || s !== s.trim()
  return needQuote ? `"${s.replace(/"/g, '""')}"` : s
}

const lines = (parts: string[]): string => parts.filter(Boolean).join('\n')

export function buildWordbookCsv(entries: WordbookEntry[]): { csv: string; rows: number } {
  const table = [EXPORT_HEADERS.join(',')]
  for (const entry of entries) {
    const forms = lines((entry.forms ?? []).map((f) => `${f.label || '变形'}${KV_SEP}${f.form}${f.note ? `${KV_SEP}${f.note}` : ''}`))
    const examples = lines(
      (entry.examples ?? []).map((e) => `${e.mn ?? ''}${PART_SEP}${e.zh ?? ''}${e.source ? `${PART_SEP}${e.source}` : ''}`)
    )
    const phrases = lines((entry.phrases ?? []).map((p) => `${p.text}${KV_SEP}${p.zh ?? ''}`))
    table.push(
      [
        cellText(entry.text),
        cellText(entry.phonetic ?? ''),
        cellText(entry.meaning ?? ''),
        cellText(entry.note ?? ''),
        cellText((entry.tags ?? []).join(TAG_SEP)),
        cellText(forms),
        cellText(examples),
        cellText(phrases),
      ].join(',')
    )
  }
  // \r\n 是 CSV 规范；末尾补一个换行，很多工具（含 Excel）看着更舒服
  return { csv: `\uFEFF${table.join('\r\n')}\r\n`, rows: entries.length }
}

/** 文件名：把 Windows/macOS 不允许的字符换掉，别让下载失败 */
export function csvFileName(bookName: string): string {
  const safe = (bookName || '单词本')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
  return `${safe || '单词本'}.csv`
}

/** 触发一次浏览器下载 */
export function downloadCsv(fileName: string, csv: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  // 立刻 revoke 有些浏览器会把下载打断，压后一点再释放
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
