import {
  BUYER_DRAFT_IMAGE_BYTES,
  BUYER_DRAFT_IMAGE_TYPES,
  newBuyerDraftId,
  type BuyerDraftImage,
} from "./buyer-submission-drafts"

/** 原生拍照与相册共用读取路径；HEIC 仅在浏览器确实能解码时转 JPG。 */
export async function prepareBuyerDraftImage(file: File): Promise<{
  image: BuyerDraftImage
  converted: boolean
}> {
  if (file.size === 0 || file.size > BUYER_DRAFT_IMAGE_BYTES)
    throw new Error("图片为空或超过 10 MB，未添加")
  const extension = file.name.split(".").pop()?.toLowerCase()
  const types: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    heic: "image/heic",
    heif: "image/heif",
  }
  const inferred = types[extension ?? ""]
  const type = file.type || inferred || ""
  const heic = ["image/heic", "image/heif"].includes(type)
  if (!heic && !BUYER_DRAFT_IMAGE_TYPES.includes(type))
    throw new Error("请选择 JPG、PNG、WebP，或浏览器可读取的 HEIC 图片")

  // 用原生 Image 验证，兼容未提供 createImageBitmap 的手机浏览器。
  const url = URL.createObjectURL(file)
  try {
    const decoded = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () =>
        reject(
          new Error(
            heic
              ? "此浏览器无法读取 HEIC，请改用 JPG 拍摄或转换成 JPG 后添加"
              : "无法读取图片，请换一张图片",
          ),
        )
      img.src = url
    })
    let blob: Blob = file
    let name = file.name || "拍摄图片.jpg"
    if (heic) {
      const canvas = document.createElement("canvas")
      const scale = Math.min(
        1,
        2560 / Math.max(decoded.naturalWidth, decoded.naturalHeight),
      )
      canvas.width = Math.max(1, Math.round(decoded.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(decoded.naturalHeight * scale))
      const context = canvas.getContext("2d")
      if (!context)
        throw new Error("此浏览器无法转换 HEIC，请转换成 JPG 后添加")
      context.drawImage(decoded, 0, 0, canvas.width, canvas.height)
      try {
        blob = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob(
            (result) =>
              result
                ? resolve(result)
                : reject(new Error("HEIC 转换失败，请转换成 JPG 后添加")),
            "image/jpeg",
            0.9,
          ),
        )
      } finally {
        canvas.width = canvas.height = 0
      }
      name = name.replace(/\.(heic|heif)$/i, "") + ".jpg"
    }
    return {
      image: {
        id: newBuyerDraftId(),
        name,
        type: heic ? "image/jpeg" : type,
        size: blob.size,
        blob,
      },
      converted: heic,
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}
