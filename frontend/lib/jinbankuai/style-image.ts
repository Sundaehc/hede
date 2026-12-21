import type { StyleImage } from "./types"

/** 只使用后端给出的可访问图片 URL，不从款号或永久身份推测图片。 */
export function styleImageUrl(value?: string | null): string | null {
  if (!value) return null
  if (value.startsWith("/") && !value.startsWith("//") && !value.includes("\\"))
    return value
  try {
    const url = new URL(value)
    return ["http:", "https:"].includes(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

export type StyleImageCandidate = { src: string; previewUrl: string }

export function styleImageCandidates(
  image?: StyleImage | null,
  preferThumbnail = true,
): StyleImageCandidate[] {
  const original = styleImageUrl(image?.url)
  const thumbnail = styleImageUrl(image?.thumbnail_url)
  const candidates: StyleImageCandidate[] = []
  const seen = new Set<string>()
  const add = (src: string | null, previewUrl = src) => {
    if (!src || !previewUrl || seen.has(src)) return
    seen.add(src)
    candidates.push({ src, previewUrl })
  }

  // 主图接口缩略失败时已返回原图。若整个请求失败，直接切换图源，避免再次等待同一对象。
  const sameObject = original?.startsWith("/api/jinbankuai/styles/") && thumbnail === `${original}&thumbnail=true`
  if (preferThumbnail) add(thumbnail, original ?? thumbnail)
  if (!preferThumbnail || !sameObject) add(original)
  if (!preferThumbnail && !sameObject) add(thumbnail)
  for (const fallback of image?.fallback_urls ?? []) add(styleImageUrl(fallback))
  return candidates
}
