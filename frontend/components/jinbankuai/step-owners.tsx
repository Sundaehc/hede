import type { FeishuOwner, StepOwnerSource } from "@/lib/jinbankuai/types"
import { OwnerBadges } from "./owner-badges"

export function StepOwners({
  owners,
  source,
  defaultScope = false,
}: {
  owners?: FeishuOwner[]
  source?: StepOwnerSource
  defaultScope?: boolean
}) {
  const available = Array.isArray(owners)
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
      <span className="text-muted-foreground">
        {defaultScope ? "默认负责人" : "负责人"}
      </span>
      {!available ? (
        <span className="text-muted-foreground">暂未返回</span>
      ) : owners.length === 0 ? (
        <span className="text-muted-foreground">未配置</span>
      ) : (
        <span className="min-w-0">
          <OwnerBadges
            owner={null}
            owners={owners.map((person) => ({
              ...person,
              name: person.name ?? "",
            }))}
            align="start"
          />
        </span>
      )}
      {!defaultScope && source && source !== "none" && (
        <span className="text-muted-foreground">
          {source === "override" ? "单款指定" : "沿用默认"}
        </span>
      )}
    </span>
  )
}
