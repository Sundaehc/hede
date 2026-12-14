export function isPickingPreviewEnvironment({ hostname }: Location) {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.BUYER_DRAFT_ENVIRONMENT === "测试环境" &&
    (hostname === "127.0.0.1" || hostname === "localhost")
  )
}

export function getPickingPreviewRole(params: URLSearchParams) {
  const mode = params.get("operations_preview")
  if (mode === "1") return "operations"
  return mode === "product_group" ? "product_group" : null
}
