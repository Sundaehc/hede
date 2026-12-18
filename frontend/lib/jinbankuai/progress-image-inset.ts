// Sample only the loaded thumbnail, at 0.5% precision on each axis.
const EDGE = 200
const SUBJECT_PADDING = 0.05

export function progressImageInset(image: HTMLImageElement): string | undefined {
  if (!image.naturalWidth || !window.CSS?.supports?.("object-view-box", "inset(5%)")) return
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = EDGE
  const context = canvas.getContext("2d")
  if (!context) return

  let pixels: Uint8ClampedArray
  try {
    context.drawImage(image, 0, 0, EDGE, EDGE)
    pixels = context.getImageData(0, 0, EDGE, EDGE).data
  } catch {
    // A cross-origin image may be displayable without allowing pixel access.
    return
  }

  let left = EDGE, top = EDGE, right = EDGE, bottom = EDGE
  for (let y = 0; y < EDGE; y++) {
    for (let x = 0; x < EDGE; x++) {
      const i = (y * EDGE + x) * 4
      if (pixels[i + 3] === 0 || (pixels[i] >= 249 && pixels[i + 1] >= 249 && pixels[i + 2] >= 249)) continue
      // Only trim studio images with clear margins on all sides.
      if (x === 0 || y === 0 || x === EDGE - 1 || y === EDGE - 1) return
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.min(right, EDGE - x - 1)
      bottom = Math.min(bottom, EDGE - y - 1)
    }
  }
  const width = EDGE - left - right
  const height = EDGE - top - bottom
  if (width < EDGE / 5 || height < EDGE / 5) return

  // Keep the same amount of breathing room relative to the shoe, even on a larger canvas.
  const padX = Math.min(left, right, Math.round(width * SUBJECT_PADDING))
  const padY = Math.min(top, bottom, Math.round(height * SUBJECT_PADDING))
  const margins = [top - padY, right - padX, bottom - padY, left - padX]
  return `inset(${margins.map((value) => `${value * 100 / EDGE}%`).join(" ")})`
}
