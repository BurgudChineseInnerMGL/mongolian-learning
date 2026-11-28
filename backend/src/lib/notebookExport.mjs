/**
 * 笔记本导出（P4.20）：Markdown / HTML / DOCX / JSON，以及"打印成 PDF"用的 HTML。
 *
 * 为什么不服务端直接生成 PDF：
 *   零依赖环境下写 PDF 要自己嵌字体（中文 + 传统蒙文两个字库，还得分片),
 *   而排版质量一定不如浏览器。所以 PDF 走"导出打印版 HTML → 浏览器打印 → 存为 PDF"，
 *   这条路每个浏览器都有、矢量字体清晰、还能选纸张和页边距。
 *   界面上按钮就叫「导出 PDF（打印）」，并写明"在打印对话框里选『另存为 PDF』"。
 *
 * 四种可编辑格式各自解决一个问题：
 *   · DOCX  —— 交给 Word / WPS 继续排版（竖排段落用 1×1 单元格 + textDirection 实现）
 *   · MD    —— 纯文本、能进 git / Obsidian（zip 版把图片和录音一起打包）
 *   · HTML  —— 单文件、双击就能看，也最接近网页上的效果
 *   · JSON  —— 全量备份，能再导回来（含附件 base64）
 *
 * 手写笔迹是矢量：HTML/MD 里画成 SVG（清晰、体积小），DOCX 里栅格化成 PNG。
 */
import { splitDirMarkup, stripDirMarkup } from './dirMarkup.mjs'
import { strokesToPng } from './png.mjs'
import { makeZip } from './zip.mjs'

const escXml = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')

const escHtml = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

/** 文件名：去掉路径分隔符和控制字符（Word/资源管理器都受不了） */
export function safeName(title, fallback = '笔记本') {
  const cleaned = String(title ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
  return cleaned || fallback
}

const fmtDate = (iso) => {
  const d = iso ? new Date(iso) : new Date()
  if (Number.isNaN(d.getTime())) return ''
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const fmtDuration = (sec) => {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

const dataUrl = (mime, buf) => `data:${mime};base64,${buf.toString('base64')}`

/** 取附件（assets 里没有就是被删了，导出时跳过并留一句说明） */
function getAsset(assets, id) {
  const hit = assets?.[id]
  return hit && hit.buffer ? hit : null
}

/* ── Markdown ────────────────────────────────────────────────── */
function mdInline(text) {
  return splitDirMarkup(text)
    .map((seg) => {
      const body = seg.text.trim()
      if (!body) return ''
      // 竖排段用一层行内 HTML：Markdown 渲染器普遍允许，且不依赖外部样式表
      return seg.dir === 'v'
        ? `<span style="writing-mode:vertical-lr;display:inline-block;vertical-align:top;margin:0 .35em">${escHtml(body).replace(/\n/g, '<br>')}</span>`
        : escHtml(body).replace(/\n/g, '  \n')
    })
    .filter(Boolean)
    .join(' ')
}

function strokesToSvg(block) {
  const w = Number(block.w) || 1000
  const h = Number(block.h) || 600
  const paths = (block.strokes ?? [])
    .map((s) => {
      const pts = s?.pts ?? []
      if (!pts.length) return ''
      const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${Math.round(p[0])} ${Math.round(p[1])}`).join(' ')
      return `<path d="${d}" fill="none" stroke="${escHtml(s.c || '#22303c')}" stroke-width="${Number(s.w) || 3}" stroke-linecap="round" stroke-linejoin="round"/>`
    })
    .filter(Boolean)
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" style="max-width:100%;height:auto;background:#fff;border:1px solid #e6e6e6;border-radius:6px">${paths}</svg>`
}

function buildMarkdown({ notebook, pages, assets, selfContained }) {
  const out = []
  out.push(`# ${stripDirMarkup(notebook.title)}`)
  out.push('')
  if (notebook.description) {
    out.push(`> ${stripDirMarkup(notebook.description)}`)
    out.push('')
  }
  out.push(`*导出时间 ${fmtDate(new Date().toISOString())}*`)
  out.push('')

  let imgN = 0
  let handN = 0
  const files = []

  for (const page of pages) {
    const title = stripDirMarkup(page.title || '')
    if (title) {
      out.push('', `## ${title}`, '')
    }
    for (const block of page.blocks ?? []) {
      const type = block?.type
      if (type === 'heading') {
        const level = Math.min(3, Math.max(2, Number(block.level) || 2)) + (title ? 0 : -1)
        out.push('', `${'#'.repeat(Math.max(2, level))} ${mdInline(block.text || '')}`, '')
      } else if (type === 'text' || type === 'quote') {
        const text = mdInline(block.text || '')
        if (!text) continue
        out.push(block.type === 'quote' ? `> ${text}` : text, '')
      } else if (type === 'divider') {
        out.push('---', '')
      } else if (type === 'image') {
        const asset = getAsset(assets, block.assetId)
        imgN += 1
        if (!asset) {
          out.push(`*（图片已删除）*`, '')
          continue
        }
        const name = `image-${imgN}.${extOf(asset.row.mime)}`
        const src = selfContained ? dataUrl(asset.row.mime, asset.buffer) : name
        if (!selfContained) files.push({ name, data: asset.buffer, mime: asset.row.mime })
        out.push(`![${escHtml(block.caption || '')}](${src})`, '')
        if (block.caption) out.push(`*${block.caption}*`, '')
      } else if (type === 'audio') {
        const asset = getAsset(assets, block.assetId)
        const label = `🎧 ${stripDirMarkup(block.title || asset?.row.name || '录音')}`
        if (!asset) {
          out.push(`*${label}（音频已删除）*`, '')
          continue
        }
        const name = `audio-${files.filter((f) => f.name.startsWith('audio-')).length + 1}.${extOf(asset.row.mime)}`
        if (!selfContained) files.push({ name, data: asset.buffer, mime: asset.row.mime })
        const dur = asset.row.duration ? `（${fmtDuration(asset.row.duration)}）` : ''
        out.push(
          selfContained
            ? `**${label}**${dur}`
            : `**${label}**${dur} · [${name}](${name})`,
          ''
        )
      } else if (type === 'hand') {
        handN += 1
        if (selfContained) {
          // 单文件里直接内嵌 SVG：不依赖同目录的图片，也不会糊
          out.push(strokesToSvg(block), '')
        } else {
          const { png } = strokesToPng(block.strokes ?? [], Number(block.w) || 1000, Number(block.h) || 600)
          const name = `handwriting-${handN}.png`
          files.push({ name, data: png, mime: 'image/png' })
          out.push(`![手写](${name})`, '')
        }
      }
    }
  }
  const text = out.join('\n').replace(/\n{3,}/g, '\n\n')
  return { text, files }
}

/* ── HTML（也是打印成 PDF 的来源） ───────────────────────────── */
function segmentsHtml(text, fallback = 'h') {
  return splitDirMarkup(text, fallback)
    .map((seg) => {
      const body = escHtml(seg.text).replace(/\n/g, '<br>')
      return seg.dir === 'v'
        ? `<span class="seg seg--v"><span class="seg__inner">${body}</span></span>`
        : `<span class="seg">${body}</span>`
    })
    .join('')
}

function buildHtml({ notebook, pages, assets, forPrint }) {
  const body = []
  let imgN = 0
  let handN = 0

  body.push(
    `<header class="doc-head"><h1>${escHtml(stripDirMarkup(notebook.title))}</h1>${
      notebook.description
        ? `<p class="doc-desc">${escHtml(stripDirMarkup(notebook.description))}</p>`
        : ''
    }<p class="doc-meta">导出于 ${escHtml(fmtDate(new Date().toISOString()))}${
      notebook.authorName ? ` · ${escHtml(notebook.authorName)}` : ''
    }</p></header>`
  )

  pages.forEach((page, pi) => {
    const title = stripDirMarkup(page.title || '')
    body.push(`<section class="page">`)
    if (title) body.push(`<h2 class="page-title"><span class="page-no">${pi + 1}</span>${escHtml(title)}</h2>`)
    for (const block of page.blocks ?? []) {
      const type = block?.type
      if (type === 'heading') {
        const lv = Math.min(4, Math.max(3, (Number(block.level) || 2) + 1))
        body.push(`<h${lv} class="blk-h">${segmentsHtml(block.text || '')}</h${lv}>`)
      } else if (type === 'text') {
        body.push(`<p class="blk-p">${segmentsHtml(block.text || '', block.dir)}</p>`)
      } else if (type === 'quote') {
        body.push(`<blockquote class="blk-q">${segmentsHtml(block.text || '')}</blockquote>`)
      } else if (type === 'divider') {
        body.push('<hr class="blk-hr">')
      } else if (type === 'image') {
        const asset = getAsset(assets, block.assetId)
        imgN += 1
        if (!asset) {
          body.push('<p class="blk-missing">（图片已删除）</p>')
          continue
        }
        const w = Math.min(100, Math.max(15, Number(block.w) || 100))
        body.push(
          `<figure class="blk-fig" style="width:${w}%"><img src="${dataUrl(asset.row.mime, asset.buffer)}" alt="${escHtml(
            block.caption || ''
          )}">${block.caption ? `<figcaption>${escHtml(block.caption)}</figcaption>` : ''}</figure>`
        )
      } else if (type === 'audio') {
        const asset = getAsset(assets, block.assetId)
        const label = escHtml(stripDirMarkup(block.title || asset?.row.name || '录音'))
        if (!asset) {
          body.push(`<p class="blk-missing">🎧 ${label}（音频已删除）</p>`)
          continue
        }
        body.push(
          `<div class="blk-audio"><div class="blk-audio__t">🎧 ${label}${
            asset.row.duration ? ` <span>${fmtDuration(asset.row.duration)}</span>` : ''
          }</div><audio controls preload="metadata" src="${dataUrl(asset.row.mime, asset.buffer)}"></audio></div>`
        )
      } else if (type === 'hand') {
        handN += 1
        body.push(`<figure class="blk-hand" data-n="${handN}">${strokesToSvg(block)}</figure>`)
      }
    }
    body.push('</section>')
  })

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(stripDirMarkup(notebook.title))}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 32px 20px 80px;
    font: 16px/1.85 -apple-system, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif;
    color: #22303c; background: #f6f7f4;
  }
  .doc { max-width: 780px; margin: 0 auto; background: #fff; padding: 44px 48px 56px;
    border-radius: 14px; box-shadow: 0 10px 30px rgba(30,40,50,.08); }
  .doc-head { border-bottom: 2px solid #e7eadf; padding-bottom: 18px; margin-bottom: 26px; }
  .doc-head h1 { margin: 0 0 8px; font-size: 1.7rem; letter-spacing: .01em; }
  .doc-desc { margin: 0 0 8px; color: #5a6b78; }
  .doc-meta { margin: 0; font-size: .78rem; color: #8a979f; }
  .page + .page { margin-top: 40px; border-top: 1px dashed #e2e6dc; padding-top: 26px; }
  .page-title { font-size: 1.22rem; margin: 0 0 16px; display: flex; align-items: baseline; gap: .5em; }
  .page-no { font-size: .72rem; color: #9aa6ad; font-variant-numeric: tabular-nums; }
  .blk-h { margin: 22px 0 10px; font-size: 1.08rem; }
  .blk-p { margin: 0 0 14px; }
  .blk-q { margin: 0 0 14px; padding: 8px 16px; border-left: 3px solid #cfe3bb; color: #4a5a66; background: #f8faf5; }
  .blk-hr { border: 0; border-top: 1px solid #e6e9e0; margin: 22px 0; }
  .blk-fig { margin: 0 0 18px; }
  .blk-fig img { max-width: 100%; border-radius: 8px; display: block; }
  figcaption { font-size: .8rem; color: #8a979f; margin-top: 6px; }
  .blk-audio { margin: 0 0 16px; padding: 10px 12px; background: #f7f9f3; border: 1px solid #e6ebdc; border-radius: 10px; }
  .blk-audio__t { font-size: .85rem; margin-bottom: 6px; display: flex; gap: .6em; align-items: center; }
  .blk-audio__t span { color: #8a979f; font-variant-numeric: tabular-nums; }
  .blk-audio audio { width: 100%; height: 34px; }
  .blk-missing { color: #a0a8ad; font-size: .85rem; }
  .blk-hand { margin: 0 0 18px; }
  /* 竖排段：蒙文/中文都按"从上到下、列从左到右"（传统蒙文方向）；
     行内块 + vertical-align:top，保证和前后横排文字对得上 */
  .seg--v { display: inline-block; vertical-align: top; margin: 0 .5em; }
  .seg--v .seg__inner { display: inline-block; writing-mode: vertical-lr; text-orientation: mixed;
    max-height: 16em; letter-spacing: normal; }
  .toolbar { position: fixed; right: 18px; bottom: 18px; display: flex; gap: 8px; }
  .toolbar button {
    font: inherit; font-size: .85rem; padding: 10px 18px; border-radius: 999px; cursor: pointer;
    border: 1px solid #cfe0c0; background: #fff; color: #2b3a45; box-shadow: 0 4px 14px rgba(30,40,50,.1);
  }
  .toolbar button.primary { background: #58cc02; border-color: #4bb302; color: #fff; }
  .hint { position: fixed; left: 18px; bottom: 20px; font-size: .76rem; color: #93a0a8; }
  @media print {
    body { background: #fff; padding: 0; }
    .doc { box-shadow: none; border-radius: 0; padding: 0; max-width: none; }
    .toolbar, .hint { display: none !important; }
    .page { break-inside: auto; }
    .page + .page { break-before: page; border-top: 0; padding-top: 0; margin-top: 0; }
    .blk-fig, .blk-hand, .blk-audio, .blk-q { break-inside: avoid; }
    .page-title { break-after: avoid; }
    a { color: inherit; text-decoration: none; }
  }
  @page { size: A4; margin: 18mm 16mm; }
</style>
</head>
<body>
<main class="doc">${body.join('\n')}</main>
${
  forPrint
    ? '<div class="toolbar"><button class="primary" onclick="window.print()">打印 / 另存为 PDF</button></div><div class="hint">在打印对话框里把「目标」选成「另存为 PDF」</div>'
    : ''
}
</body>
</html>`
}

/* ── DOCX ────────────────────────────────────────────────────── */
function extOf(mime) {
  const m = String(mime ?? '').toLowerCase()
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg'
  if (m.includes('png')) return 'png'
  if (m.includes('webp')) return 'webp'
  if (m.includes('gif')) return 'gif'
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3'
  if (m.includes('mp4')) return 'm4a'
  if (m.includes('ogg')) return 'ogg'
  if (m.includes('wav')) return 'wav'
  return 'webm'
}

const EMU_PER_INCH = 914400
const DOC_W_EMU = Math.round(6.1 * EMU_PER_INCH)

/** 一段普通横排文本 → <w:p>；换行拆成多个段落 */
function docxParagraphs(text, { style = null, dir = 'h' } = {}) {
  const chunks = String(text ?? '').split(/\n{2,}/)
  const paras = []
  for (const chunk of chunks) {
    const lines = chunk.split(/\n/)
    for (const line of lines) {
      const t = splitDirMarkup(line, dir)
        .map((seg) => seg.text)
        .join('')
      const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''
      paras.push(
        `<w:p>${pPr}<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="宋体" w:cs="Mongolian Baiti"/></w:rPr><w:t xml:space="preserve">${escXml(
          t
        )}</w:t></w:r></w:p>`
      )
    }
  }
  return paras
}

/** 竖排段 → 1×1 表格 + textDirection（Word 里唯一可靠的"段落级竖排"） */
function docxVerticalTable(text, widthEmu = DOC_W_EMU) {
  const w = Math.round((widthEmu / EMU_PER_INCH) * 1440)
  const inner = docxParagraphs(text).join('')
  return `<w:tbl><w:tblPr><w:tblW w:w="${w}" w:type="dxa"/><w:tblBorders><w:top w:val="none" w:sz="0"/><w:left w:val="none" w:sz="0"/><w:bottom w:val="none" w:sz="0"/><w:right w:val="none" w:sz="0"/><w:insideH w:val="none" w:sz="0"/><w:insideV w:val="none" w:sz="0"/></w:tblBorders><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="60" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="60" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="${w}"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/><w:textDirection w:val="tbRlV"/><w:vAlign w:val="top"/></w:tcPr>${inner}</w:tc></w:tr></w:tbl>`
}

function buildDocx({ notebook, pages, assets }) {
  const media = [] // {name, buffer, relId}
  let relSeq = 100
  let picId = 1
  const body = []

  body.push(docxParagraphs(notebook.title, { style: 'Title' }).join(''))
  if (notebook.description) body.push(docxParagraphs(notebook.description, { style: 'Subtitle' }).join(''))
  body.push(
    docxParagraphs(`导出时间 ${fmtDate(new Date().toISOString())}`, { style: 'Meta' }).join('')
  )

  const addImage = (buffer, mime, wEmu, hEmu, alt = 'image') => {
    const ext = extOf(mime)
    const name = `image${media.length + 1}.${ext}`
    const relId = `rId${relSeq++}`
    media.push({ name, buffer, relId })
    const id = picId++
    return `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${wEmu}" cy="${hEmu}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${id}" name="Picture ${id}" descr="${escXml(
      alt
    )}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${wEmu}" cy="${hEmu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
  }

  pages.forEach((page, pi) => {
    const title = stripDirMarkup(page.title || '')
    if (title) body.push(docxParagraphs(`${pi + 1}. ${title}`, { style: 'Heading1' }).join(''))
    for (const block of page.blocks ?? []) {
      const type = block?.type
      if (type === 'heading') {
        body.push(docxParagraphs(stripDirMarkup(block.text || ''), { style: 'Heading2' }).join(''))
      } else if (type === 'text' || type === 'quote') {
        const style = type === 'quote' ? 'Quote' : null
        // 混排时按段切：横排的进普通段落，竖排的包成竖排表格
        for (const seg of splitDirMarkup(block.text || '', block.dir)) {
          if (seg.dir === 'v') body.push(docxVerticalTable(seg.text.trim()))
          else body.push(docxParagraphs(seg.text, { style }).join(''))
        }
      } else if (type === 'divider') {
        body.push(
          '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="D9DED2"/></w:pBdr></w:pPr></w:p>'
        )
      } else if (type === 'image') {
        const asset = getAsset(assets, block.assetId)
        if (!asset) {
          body.push(docxParagraphs('（图片已删除）', { style: 'Meta' }).join(''))
          continue
        }
        const ratio = (asset.row.height || 3) / (asset.row.width || 4)
        const wEmu = DOC_W_EMU
        body.push(addImage(asset.buffer, asset.row.mime, wEmu, Math.round(wEmu * ratio), asset.row.name || 'image'))
        if (block.caption) body.push(docxParagraphs(block.caption, { style: 'Caption' }).join(''))
      } else if (type === 'audio') {
        const asset = getAsset(assets, block.assetId)
        const label = asset ? stripDirMarkup(block.title || asset.row.name || '录音') : '录音（已删除）'
        body.push(
          docxParagraphs(`🎧 ${label}${asset?.row.duration ? `（${fmtDuration(asset.row.duration)}）` : ''}`, {
            style: 'Meta',
          }).join('')
        )
      } else if (type === 'hand') {
        const { png, width, height } = strokesToPng(block.strokes ?? [], Number(block.w) || 1000, Number(block.h) || 600, {
          scale: 2,
          background: '#ffffff',
        })
        const wEmu = DOC_W_EMU
        body.push(addImage(png, 'image/png', wEmu, Math.round((wEmu * height) / width), '手写'))
      }
    }
    if (pi < pages.length - 1) {
      body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
    }
  })

  const sectPr = `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body.join(
    ''
  )}${sectPr}</w:body></w:document>`

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="宋体" w:cs="Mongolian Baiti"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:line="360" w:lineRule="auto" w:after="80"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="120" w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:rPr><w:color w:val="5A6B78"/><w:sz w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Meta"><w:name w:val="Meta"/><w:basedOn w:val="Normal"/><w:rPr><w:color w:val="8A979F"/><w:sz w:val="18"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="360" w:after="160"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="480"/><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="CFE3BB"/></w:pBdr></w:pPr><w:rPr><w:color w:val="4A5A66"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="Caption"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:color w:val="8A979F"/><w:sz w:val="18"/><w:i/></w:rPr></w:style>
</w:styles>`

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/><Default Extension="webp" ContentType="image/webp"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${media
    .map(
      (m) =>
        `<Relationship Id="${m.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`
    )
    .join('')}</Relationships>`

  const files = [
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'word/document.xml', data: document },
    { name: 'word/styles.xml', data: styles },
    { name: 'word/_rels/document.xml.rels', data: docRels },
    ...media.map((m) => ({ name: `word/media/${m.name}`, data: m.buffer })),
  ]
  return makeZip(files)
}

/* ── JSON（备份 / 再导入） ───────────────────────────────────── */
function buildJson({ notebook, pages, assets }) {
  const outAssets = []
  for (const [id, hit] of Object.entries(assets ?? {})) {
    if (!hit?.buffer) continue
    outAssets.push({
      key: String(id),
      name: hit.row.name ?? '',
      mime: hit.row.mime,
      duration: hit.row.duration ?? null,
      width: hit.row.width ?? null,
      height: hit.row.height ?? null,
      dataUrl: dataUrl(hit.row.mime, hit.buffer),
    })
  }
  return JSON.stringify(
    {
      format: 'monb-notebook',
      version: 1,
      exportedAt: new Date().toISOString(),
      notebook: {
        title: stripDirMarkup(notebook.title),
        description: stripDirMarkup(notebook.description || ''),
        kind: notebook.kind ?? 'note',
        color: notebook.color ?? '',
      },
      pages: pages.map((p) => ({ title: stripDirMarkup(p.title || ''), blocks: p.blocks ?? [] })),
      assets: outAssets,
    },
    null,
    2
  )
}

/**
 * 统一入口。返回 { buffer, contentType, filename }
 * locked 的笔记本由路由层负责解密后再传进来 —— 这里只认明文。
 */
export function buildExport({ notebook, pages, assets, format }) {
  const base = safeName(stripDirMarkup(notebook.title))
  const stamp = new Date().toISOString().slice(0, 10)
  const fmt = String(format || 'html').toLowerCase()

  if (fmt === 'json') {
    return {
      buffer: Buffer.from(buildJson({ notebook, pages, assets }), 'utf8'),
      contentType: 'application/json; charset=utf-8',
      filename: `${base}-${stamp}.json`,
    }
  }
  if (fmt === 'md' || fmt === 'markdown') {
    const single = buildMarkdown({ notebook, pages, assets, selfContained: true })
    return {
      buffer: Buffer.from(single.text, 'utf8'),
      contentType: 'text/markdown; charset=utf-8',
      filename: `${base}-${stamp}.md`,
    }
  }
  if (fmt === 'zip') {
    const bundle = buildMarkdown({ notebook, pages, assets, selfContained: false })
    const files = [{ name: 'README.md', data: Buffer.from(bundle.text, 'utf8') }, ...bundle.files]
    return {
      buffer: makeZip(files),
      contentType: 'application/zip',
      filename: `${base}-${stamp}.zip`,
    }
  }
  if (fmt === 'docx' || fmt === 'word') {
    return {
      buffer: buildDocx({ notebook, pages, assets }),
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      filename: `${base}-${stamp}.docx`,
    }
  }
  if (fmt === 'print' || fmt === 'pdf') {
    return {
      buffer: Buffer.from(buildHtml({ notebook, pages, assets, forPrint: true }), 'utf8'),
      contentType: 'text/html; charset=utf-8',
      filename: `${base}-${stamp}.html`,
    }
  }
  // 默认 html：下载下来是单文件，双击就能看（也是"另存为 PDF"最稳的来源）
  return {
    buffer: Buffer.from(buildHtml({ notebook, pages, assets, forPrint: fmt === 'print' }), 'utf8'),
    contentType: 'text/html; charset=utf-8',
    filename: `${base}-${stamp}.html`,
  }
}
