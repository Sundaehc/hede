import type { BuyerSubmissionDraft } from "./buyer-submission-drafts"

/** 仅使用后端受控图片地址，不接受任意外部 URL 或从图片 hash 自拼路径。 */
export function isBuyerAssetUrl(value: string) {
  return /^\/api\/jinbankuai\/buyer-assets\/[0-9a-f]{64}$/.test(value)
}

export function submittedBuyerAssetUrl(submission: BuyerSubmissionDraft["submission"], index: number) {
  if (submission?.state !== "submitted" || submission.legacy) return null
  const url = submission.asset_urls?.[index]
  return typeof url === "string" && isBuyerAssetUrl(url) ? url : null
}
