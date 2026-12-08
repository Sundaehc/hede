"use client"

import { ArrowUpRight, Link2, LogOut } from "lucide-react"

import { useAuth } from "@/components/auth/auth-provider"
import { FeishuBindingButton, FeishuResult } from "@/components/auth/feishu-authorization"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import type { AuthUser } from "@/lib/types"
import { cn } from "@/lib/utils"

export function FeishuBindingDialog({ binding }: { binding: NonNullable<AuthUser["feishu_binding"]> }) {
  const { logout } = useAuth()
  const onBindingOrigin = typeof window !== "undefined" && window.location.origin === binding.origin

  return (
    <Dialog open>
      <DialogContent className="max-h-[calc(100svh-2rem)] max-w-sm gap-0 overflow-y-auto p-0">
        <DialogHeader className="gap-3 px-5 pt-5 sm:px-6 sm:pt-6">
          <div className="grid size-10 place-items-center rounded-xl bg-primary/10 text-primary">
            <Link2 aria-hidden="true" className="size-5" />
          </div>
          <div className="space-y-1.5">
            <DialogTitle>绑定飞书后使用中台</DialogTitle>
            <DialogDescription>使用本企业的飞书账号授权，完成绑定后即可进入中台。</DialogDescription>
          </div>
        </DialogHeader>
        <div className="grid gap-4 px-5 py-5 sm:px-6">
          <FeishuResult />
          {!binding.allowed ? (
            <p role="alert" className="text-sm text-destructive">当前账号的飞书绑定权限已关闭，请联系管理员开通。</p>
          ) : onBindingOrigin ? (
            <FeishuBindingButton />
          ) : (
            <div className="grid gap-3">
              <p className="text-sm text-muted-foreground">请前往飞书授权使用的中台网址，重新登录后完成绑定。</p>
              <a href={`${binding.origin}/login`} className={cn(buttonVariants(), "h-10 justify-between px-3")}>
                打开中台授权网址 <ArrowUpRight aria-hidden="true" className="size-4" />
              </a>
            </div>
          )}
        </div>
        <DialogFooter className="border-t border-border px-5 py-3 sm:px-6">
          <Button type="button" variant="ghost" onClick={() => void logout().catch(() => undefined)}>
            <LogOut aria-hidden="true" className="size-4" /> 退出登录
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
