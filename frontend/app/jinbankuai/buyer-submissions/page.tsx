import { BuyerSubmissionWorkspace } from "@/components/jinbankuai/buyer-submission-workspace"

export default function BuyerSubmissionsPage() {
  const scope = process.env.BUYER_DRAFT_SCOPE
  if (!scope) throw new Error("本机草稿环境未配置")
  return (
    <BuyerSubmissionWorkspace
      key={scope}
      scope={scope}
      environment={process.env.BUYER_DRAFT_ENVIRONMENT ?? "当前环境"}
    />
  )
}
