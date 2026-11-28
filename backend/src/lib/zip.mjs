/**
 * 最小 ZIP 写入器（只用 node:zlib 的 crc32，不引第三方包）。
 *
 * 用途只有一个：导出 .docx（它本身就是个 zip），以及把笔记本打成
 * "markdown + 图片 + 录音"的自包含压缩包。
 *
 * 为了稳，**只用 store（不压缩）**：DOCX 里的 document.xml 不压缩也就几十 KB，
 * 图片/音频本来就是压缩过的；省掉 deflate 这层，就不用担心流式压缩、数据描述符
 * 之类的细节写错 —— 一个字节错了 Word 就打不开，而这里的目标是"一定能打开"。
 *
 * 文件名的编码：UTF-8 + general purpose bit 11（EZ水印位）。中文文件名
 * 在 Win/Mac 的解压工具里都能正确显示。
 */
import { crc32 } from './png.mjs'

/** 把 JS Date 转成 DOS 时间（zip 的老格式，1980 起算） */
function dosTime(date = new Date()) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date()
  const year = Math.max(1980, d.getFullYear())
  const time =
    (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2)
  const day = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  return { time: time & 0xffff, date: day & 0xffff }
}

/**
 * @param {{name: string, data: Buffer|string, date?: Date}[]} files
 * @returns {Buffer}
 */
export function makeZip(files) {
  const locals = []
  const centrals = []
  let offset = 0

  for (const file of files) {
    const name = String(file.name).replace(/^\/+/, '')
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(String(file.data ?? ''), 'utf8')
    const crc = crc32(data)
    const { time, date } = dosTime(file.date)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0) // signature
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // flags: UTF-8 文件名
    local.writeUInt16LE(0, 8) // method: store
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28) // extra length

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0) // signature
    central.writeUInt16LE(20, 4) // version made by
    central.writeUInt16LE(20, 6) // version needed
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(date, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30) // extra
    central.writeUInt16LE(0, 32) // comment
    central.writeUInt16LE(0, 34) // disk
    central.writeUInt16LE(0, 36) // internal attrs
    central.writeUInt32LE(0, 38) // external attrs
    central.writeUInt32LE(offset, 42) // local header offset

    locals.push(local, nameBuf, data)
    centrals.push(central, nameBuf)
    offset += local.length + nameBuf.length + data.length
  }

  const centralBuf = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...locals, centralBuf, end])
}
