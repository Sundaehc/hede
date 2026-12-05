"use client"

import { UserRound } from "lucide-react"

import { useAuth } from "@/components/auth/auth-provider"
import { FeishuAuthorization } from "@/components/auth/feishu-authorization"
import { UserAvatar } from "@/components/auth/user-avatar"
import { canUseFeature } from "@/lib/feature-access"

export default function AccountSettingsPage() {
  const { user } = useAuth()
  if (!user) return null

  const name = user.display_name.trim() || user.username

  return (
    <div className="px-4 py-6 sm:px-8 sm:py-10">
      <div className="mx-auto max-w-5xl">
        <header className="mb-6 border-b border-border pb-5 sm:mb-8 sm:pb-6">
          <h1 className="text-2xl font-semibold text-foreground sm:text-3xl">个人设置</h1>
        </header>
        <div className="grid items-start gap-4 sm:gap-6 lg:grid-cols-[minmax(15rem,1fr)_minmax(0,2fr)]">
          <section aria-labelledby="account-profile-title" className="min-w-0 overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
            <div className="border-b border-border px-5 py-5 sm:px-6">
              <h2 id="account-profile-title" className="mb-3 text-xs font-medium text-muted-foreground">中台账号</h2>
              <div className="flex items-center gap-3">
                <div className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
                  <UserAvatar url={user.avatar_url} fallback={<UserRound aria-hidden="true" className="size-5" />} />
                </div>
                <div className="min-w-0">
                  <p className="wrap-anywhere text-base font-semibold leading-snug">{name}</p>
                  {user.username !== name && <p className="mt-1 wrap-anywhere text-xs text-muted-foreground">{user.username}</p>}
                </div>
              </div>
            </div>
            <dl className="grid gap-3 px-5 py-4 text-sm sm:px-6">
              <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-4">
                <dt className="text-muted-foreground">部门</dt>
                <dd className="wrap-anywhere text-right font-medium">{user.department_name || "未分配"}</dd>
              </div>
              <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-4">
                <dt className="text-muted-foreground">角色</dt>
                <dd className="wrap-anywhere text-right font-medium">{user.role_name || "未分配"}</dd>
              </div>
            </dl>
          </section>
          {canUseFeature(user, "/account-settings", "feishu", true) && <FeishuAuthorization mode="bind" />}
        </div>
      </div>
    </div>
  )
}
