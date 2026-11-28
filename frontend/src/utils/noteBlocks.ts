/**
 * 笔记的行标记解析 —— 全站共用一份，避免出现"有的地方解析、有的地方原样打印"。
 *
 * 约定：
 *   以 @mn 开头的一行 → 竖排（蒙文）
 *   以 @ht 开头、或不带标记 → 横排
 * 标记本身不会显示出来。
 */
export interface NoteBlock {
  vertical: boolean
  text: string
}

export function noteBlocks(note: string | null | undefined): NoteBlock[] {
  return String(note ?? '')
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const matched = /^@(mn|ht)\s*(.*)$/.exec(line)
      if (matched) return { vertical: matched[1] === 'mn', text: matched[2] ?? '' }
      return { vertical: false, text: line }
    })
}
