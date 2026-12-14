"use client"

import { useState } from "react"
import { UserRound } from "lucide-react"
import { ownerNames } from "@/lib/jinbankuai/owners"
import type { FeishuOwner } from "@/lib/jinbankuai/types"

/** 界面用人员属性；avatarUrl 需要正式接口提供，不根据姓名查询或拼接。 */
export function OwnerBadge({
  name,
  avatarUrl,
}: {
  name: string
  avatarUrl?: string | null
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const showAvatar = Boolean(avatarUrl && avatarUrl !== failedUrl)

  return (
    <span
      className="bg-muted text-foreground inline-flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-xs"
      title={showAvatar ? name : `${name}（头像暂不可用，显示默认人像）`}
    >
      <span
        aria-hidden="true"
        className="bg-card text-muted-foreground relative flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-full"
      >
        {showAvatar ? (
          <img
            src={avatarUrl ?? undefined}
            alt=""
            width={20}
            height={20}
            loading="lazy"
            referrerPolicy="no-referrer"
            className="size-full object-cover"
            onError={() => setFailedUrl(avatarUrl ?? null)}
          />
        ) : (
          <UserRound className="size-3.5" />
        )}
      </span>
      <span className="min-w-0 break-words">{name}</span>
    </span>
  )
}

/** 优先使用稳定人员关系，兼容旧姓名字符串，不据此推测人员 ID。 */
export function OwnerBadges({
  owner,
  owners,
  align = "center",
  label = "负责人",
}: {
  owner: string | null
  owners?: FeishuOwner[] | null
  align?: "center" | "start"
  label?: string
}) {
  const names = ownerNames(owner, owners)
  if (names.length === 0)
    return <span className="text-muted-foreground text-xs">{label}待补充</span>

  return (
    <span
      className={`flex w-full flex-wrap items-start gap-1 ${align === "center" ? "justify-center" : "justify-start"}`}
      aria-label={`${label}：${names.join("、")}`}
    >
      {owners?.length
        ? owners.map((person, index) => (
            <OwnerBadge
              key={
                person.id
                  ? `${person.id_type ?? "unknown"}:${person.id}`
                  : `unidentified-${index}`
              }
              name={names[index]}
              avatarUrl={person.avatar_url}
            />
          ))
        : names.map((name, index) => (
            <OwnerBadge key={`legacy-${index}`} name={name} />
          ))}
    </span>
  )
}
