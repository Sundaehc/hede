import { resolvePurchasePrintElementText } from "@/lib/purchase-label-text"
import type {
  InventoryPrintLabel,
  PurchasePrintTemplateConfig,
  PurchasePrintTemplateElement,
} from "@/lib/api"
import {
  createPurchaseBarcodeLayout,
  getPurchaseBarcodeData,
  getLocalLabelElementBounds,
  getLocalLabelSize,
  PURCHASE_EAN_FONT_FAMILY,
  type PurchaseBarcodeFormat,
} from "@/lib/purchase-label-barcode"

const PRINTER_DPI = 203
const MIN_FONT_SIZE_PT = 5
const PRINT_AGENT_URL = (
  process.env.NEXT_PUBLIC_TSC_PRINT_AGENT_URL || "http://127.0.0.1:18120"
).replace(/\/+$/, "")
const PACED_PRINT_TIMEOUT_MS = 31 * 60_000

const FONT_FAMILY = '"Microsoft YaHei", "SimSun", sans-serif'

export const LOCAL_PRINT_AGENT_UNAVAILABLE_MESSAGE =
  "本机打印服务未启动，请在连接 TSCTTP-244 Pro 的电脑上启动 Hede 打印服务。"

type TextLayout = {
  fontSizePx: number
  lines: string[]
  lineHeightPx: number
}

export type LocalLabelBitmap = {
  width: number
  height: number
  data_base64: string
}

export type LocalLabelPrintResult = {
  ok: boolean
  printed: number
  printer: string
}

export type LocalLabelPrintCancelResult = {
  ok: boolean
  status: "cancelled" | "not_in_queue" | "not_received" | "remaining_cancelled" | "queue_pending"
}

type LocalLabelPrintOptions = {
  requestId?: string
  signal?: AbortSignal
  onSending?: () => void
}

export class LocalLabelPrintError extends Error {
  constructor(message: string, public readonly stopped = false) {
    super(message)
    this.name = "LocalLabelPrintError"
  }
}

function pointToPixel(value: number) {
  return value * PRINTER_DPI / 72
}

function setCanvasFont(
  context: CanvasRenderingContext2D,
  element: PurchasePrintTemplateElement,
  fontSizePx: number,
) {
  context.font = `${element.bold ? 700 : 400} ${fontSizePx}px ${FONT_FAMILY}`
}

function splitTextIntoLines(
  context: CanvasRenderingContext2D,
  text: string,
  maximumWidth: number,
  wrap: boolean,
) {
  if (!wrap) return [text.replace(/\s*\n\s*/g, " ")]

  const lines: string[] = []
  for (const paragraph of text.split(/\r?\n/)) {
    if (!paragraph) {
      lines.push("")
      continue
    }
    let line = ""
    for (const character of Array.from(paragraph)) {
      const candidate = `${line}${character}`
      if (line && context.measureText(candidate).width > maximumWidth) {
        lines.push(line)
        line = character
      } else {
        line = candidate
      }
    }
    lines.push(line)
  }
  return lines.length ? lines : [""]
}

function layoutText(
  context: CanvasRenderingContext2D,
  element: PurchasePrintTemplateElement,
  text: string,
  width: number,
  height: number,
): TextLayout {
  const maximumFontSizePx = pointToPixel(element.font_size)
  const minimumFontSizePx = Math.min(maximumFontSizePx, pointToPixel(MIN_FONT_SIZE_PT))
  let low = minimumFontSizePx
  let high = maximumFontSizePx
  let best: TextLayout | null = null

  for (let index = 0; index < 12; index += 1) {
    const fontSizePx = index === 0 ? high : (low + high) / 2
    setCanvasFont(context, element, fontSizePx)
    const lines = splitTextIntoLines(context, text, width, element.wrap)
    const lineHeightPx = fontSizePx * 1.12
    const fitsWidth = lines.every((line) => context.measureText(line).width <= width + 0.25)
    const fitsHeight = lines.length * lineHeightPx <= height + 0.25
    if (fitsWidth && fitsHeight) {
      best = { fontSizePx, lines, lineHeightPx }
      low = fontSizePx
    } else {
      high = fontSizePx
    }
  }

  if (best) return best
  setCanvasFont(context, element, minimumFontSizePx)
  return {
    fontSizePx: minimumFontSizePx,
    lines: splitTextIntoLines(context, text, width, element.wrap),
    lineHeightPx: minimumFontSizePx * 1.12,
  }
}

function drawUnderline(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  align: PurchasePrintTemplateElement["align"],
) {
  const width = context.measureText(text).width
  const startX = align === "center" ? x - width / 2 : align === "right" ? x - width : x
  context.beginPath()
  context.moveTo(startX, y)
  context.lineTo(startX + width, y)
  context.lineWidth = 1
  context.strokeStyle = "#000"
  context.stroke()
}

function drawTextElement(
  context: CanvasRenderingContext2D,
  element: PurchasePrintTemplateElement,
  data: InventoryPrintLabel,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  const text = resolvePurchasePrintElementText(element, data)
  const layout = layoutText(context, element, text, width, height)
  setCanvasFont(context, element, layout.fontSizePx)
  context.fillStyle = "#000"
  context.textAlign = element.align
  context.textBaseline = "middle"

  const textX = element.align === "center" ? x + width / 2 : element.align === "right" ? x + width : x
  const contentHeight = layout.lines.length * layout.lineHeightPx
  const firstLineCenterY = y + (height - contentHeight) / 2 + layout.lineHeightPx / 2
  layout.lines.forEach((line, lineIndex) => {
    const centerY = firstLineCenterY + lineIndex * layout.lineHeightPx
    context.fillText(line, textX, centerY)
    if (element.underline && line) {
      drawUnderline(
        context,
        line,
        textX,
        centerY + layout.fontSizePx * 0.43,
        element.align,
      )
    }
  })
}

function drawBarcodeElement(
  context: CanvasRenderingContext2D,
  value: string,
  x: number,
  y: number,
  width: number,
  height: number,
  border: boolean,
  format: PurchaseBarcodeFormat,
) {
  if (!value && format === "CODE128") return
  const layout = createPurchaseBarcodeLayout(value, width, height, border, format)
  context.fillStyle = "#fff"
  context.fillRect(x, y, width, height)
  context.fillStyle = "#000"
  for (const bar of layout.bars) {
    context.fillRect(x + bar.x, y + layout.y, bar.width, bar.height)
  }
  if (layout.text.length) {
    context.textAlign = "center"
    context.textBaseline = "alphabetic"
    for (const text of layout.text) {
      context.font = `${text.fontSize}px ${PURCHASE_EAN_FONT_FAMILY}`
      context.fillText(text.value, x + text.x, y + text.y)
    }
  }
}

function drawTemplateElement(
  context: CanvasRenderingContext2D,
  config: PurchasePrintTemplateConfig,
  element: PurchasePrintTemplateElement,
  data: InventoryPrintLabel,
) {
  const { x, y, width, height } = getLocalLabelElementBounds(config, element)

  context.save()
  context.beginPath()
  context.rect(x, y, width, height)
  context.clip()
  if (element.kind === "line") {
    context.fillStyle = "#000"
    context.fillRect(x, y, width, height)
  } else if (element.kind === "barcode") {
    const { value, format } = getPurchaseBarcodeData(element, data)
    try {
      drawBarcodeElement(context, value, x, y, width, height, element.border, format)
    } catch (error) {
      throw new LocalLabelPrintError(`${data.product_code}：${error instanceof Error ? error.message : "条码无法生成"}`)
    }
  } else {
    drawTextElement(context, element, data, x, y, width, height)
  }
  context.restore()

  if (element.border && element.kind !== "line") {
    context.save()
    context.strokeStyle = "#000"
    context.lineWidth = 1
    context.strokeRect(x + 0.5, y + 0.5, Math.max(0, width - 1), Math.max(0, height - 1))
    context.restore()
  }
}

export function packMonochromePixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
) {
  if (width <= 0 || height <= 0 || width % 8 !== 0) {
    throw new Error("标签位图宽度必须是 8 的正整数倍")
  }
  if (pixels.length !== width * height * 4) {
    throw new Error("标签像素数据长度不正确")
  }

  const packed = new Uint8Array(width / 8 * height)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixelOffset = (y * width + x) * 4
      const alpha = pixels[pixelOffset + 3] / 255
      const luminance = (
        pixels[pixelOffset] * 0.299
        + pixels[pixelOffset + 1] * 0.587
        + pixels[pixelOffset + 2] * 0.114
      ) * alpha + 255 * (1 - alpha)
      if (luminance < 200) {
        const byteOffset = y * (width / 8) + Math.floor(x / 8)
        packed[byteOffset] |= 0x80 >> (x % 8)
      }
    }
  }
  return packed
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = ""
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return window.btoa(binary)
}

export async function renderLocalLabelBitmap(
  data: InventoryPrintLabel,
  config: PurchasePrintTemplateConfig,
): Promise<LocalLabelBitmap> {
  await document.fonts?.ready
  const canvas = document.createElement("canvas")
  const { widthPx, heightPx } = getLocalLabelSize(config)
  canvas.width = widthPx
  canvas.height = heightPx
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) throw new LocalLabelPrintError("当前浏览器无法生成标签位图")

  context.fillStyle = "#fff"
  context.fillRect(0, 0, canvas.width, canvas.height)
  config.elements.forEach((element) => drawTemplateElement(context, config, element, data))
  if (config.show_outer_border) {
    const border = config.outer_border
    const x = border.x / config.paper_width_mm * widthPx
    const y = border.y / config.paper_height_mm * heightPx
    const width = border.width / config.paper_width_mm * widthPx
    const height = border.height / config.paper_height_mm * heightPx
    const lineWidth = Math.max(1, border.line_width / config.paper_width_mm * widthPx)
    const inset = lineWidth / 2
    context.strokeStyle = "#000"
    context.lineWidth = lineWidth
    context.strokeRect(
      x + inset,
      y + inset,
      Math.max(0, width - lineWidth),
      Math.max(0, height - lineWidth),
    )
  }

  const image = context.getImageData(0, 0, widthPx, heightPx)
  return {
    width: widthPx,
    height: heightPx,
    data_base64: bytesToBase64(packMonochromePixels(image.data, widthPx, heightPx)),
  }
}

async function readPrintAgentError(response: Response) {
  try {
    const result = await response.json() as { error?: unknown }
    if (typeof result.error === "string" && result.error.trim()) return result.error
  } catch {
    // The local agent may have returned a plain-text proxy or system error.
  }
  return `本机打印服务返回错误（${response.status}）`
}

export async function printLabelsWithLocalAgent(
  labels: InventoryPrintLabel[],
  config: PurchasePrintTemplateConfig,
  { requestId, signal, onSending }: LocalLabelPrintOptions = {},
): Promise<LocalLabelPrintResult> {
  signal?.throwIfAborted()
  const bitmaps: LocalLabelBitmap[] = []
  const { widthMm, heightMm } = getLocalLabelSize(config)
  for (let index = 0; index < labels.length; index += 1) {
    signal?.throwIfAborted()
    bitmaps.push(await renderLocalLabelBitmap(labels[index], config))
    if ((index + 1) % 10 === 0) {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
    }
  }
  signal?.throwIfAborted()

  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener("abort", abort, { once: true })
  const timeout = window.setTimeout(() => controller.abort(), requestId ? PACED_PRINT_TIMEOUT_MS : 120_000)
  try {
    onSending?.()
    signal?.throwIfAborted()
    const response = await fetch(`${PRINT_AGENT_URL}${requestId ? "/print-paced" : "/print"}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paper_width_mm: widthMm,
        paper_height_mm: heightMm,
        labels: bitmaps,
        request_id: requestId,
      }),
      signal: controller.signal,
    })
    if (requestId && response.status === 404) {
      throw new LocalLabelPrintError("请先在打印电脑更新 Hede 打印服务至 1.2，再重新打印。")
    }
    if (!response.ok) {
      const error = await readPrintAgentError(response)
      if (requestId && response.status === 409) {
        // Earlier agents used one message for both a cancel request and Windows queue cleanup.
        const message = error === "本次打印已取消"
          ? "本机打印服务报告任务已停止，无法区分主动取消和 Windows 队列移除。请先核对实际出纸，只补打缺少的标签，并更新打印服务至 1.13 或更高版本。"
          : error
        throw new LocalLabelPrintError(message, true)
      }
      if (heightMm === 50 && error.includes("仅支持 80×60")) {
        throw new LocalLabelPrintError("80×50 mm 标签需要 Hede 打印服务 1.12 或更高版本，请在打印电脑升级后重试。")
      }
      throw new LocalLabelPrintError(error)
    }
    return await response.json() as LocalLabelPrintResult
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof LocalLabelPrintError) throw error
    throw new LocalLabelPrintError(controller.signal.aborted
      ? "等待打印服务超时，请先取消本次任务并核对 Windows 队列，再重新打印。"
      : LOCAL_PRINT_AGENT_UNAVAILABLE_MESSAGE)
  } finally {
    window.clearTimeout(timeout)
    signal?.removeEventListener("abort", abort)
  }
}

export async function cancelLabelsWithLocalAgent(requestId: string): Promise<LocalLabelPrintCancelResult> {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 15_000)
  try {
    const response = await fetch(`${PRINT_AGENT_URL}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request_id: requestId }),
      signal: controller.signal,
    })
    if (response.status === 404) {
      throw new LocalLabelPrintError("本机打印服务版本较旧，请更新打印服务；本次请在 Windows 打印队列中取消。")
    }
    if (!response.ok) throw new LocalLabelPrintError(await readPrintAgentError(response))
    const result = await response.json() as LocalLabelPrintCancelResult
    if (!result.ok || !["cancelled", "not_in_queue", "not_received", "remaining_cancelled", "queue_pending"].includes(result.status)) {
      throw new LocalLabelPrintError("未能确认取消结果，请在 Windows 打印队列中核对本次任务。")
    }
    return result
  } catch (error) {
    if (error instanceof LocalLabelPrintError) throw error
    throw new LocalLabelPrintError("无法连接本机打印服务，未能确认取消结果，请在 Windows 打印队列中核对本次任务。")
  } finally {
    window.clearTimeout(timeout)
  }
}
