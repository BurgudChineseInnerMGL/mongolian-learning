/** 图片识字 —— 对应 backend/src/routes/ocr.mjs */
import { request } from './client'

export interface OcrEngine {
  id: string
  label: string
  ready: boolean
  languages: string[]
  version: string
  note: string
}

/**
 * 本机有哪些识别引擎。
 * 这台机器上通常一个都没有（Windows 自带的 OCR 只有中文包，且竖排蒙文它在
 * 版面分析阶段就切不出行），所以界面要能诚实地显示"没有引擎"，
 * 并退化成"切列 + 人工校对"。
 */
export function ocrEngines() {
  return request<{ engines: OcrEngine[]; ready: string[] }>('/ocr/engines')
}

/**
 * 每张图返回一段文本，items 的下标和传入的 images 一一对应。
 *
 * engine: 'onon' 时走 ocr.onon.cn（传统蒙古文），需要带用户令牌；
 * 不带 engine 就是本机的 tesseract.js。
 */
export function ocrRecognize(
  images: string[],
  lang?: string,
  opts: { engine?: 'onon'; token?: string } = {}
) {
  return request<{
    engine: string
    lang: string
    ms: number
    items: { text: string; conf: number | null }[]
  }>('/ocr', {
    method: 'POST',
    body: JSON.stringify({ images, lang, engine: opts.engine, token: opts.token }),
  })
}
