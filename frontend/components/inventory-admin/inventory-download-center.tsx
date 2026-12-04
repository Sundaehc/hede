"use client"

import { AlertCircle, CheckCircle2, Download, FileSpreadsheet, LoaderCircle, X } from "lucide-react"
import { Popover } from "radix-ui"

import { Button } from "@/components/ui/button"
import { CancelExportButton } from "@/components/ui/cancel-export-button"
import { buildInventoryExportDownloadUrl, type InventoryExportJob } from "@/lib/api"

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  job: InventoryExportJob | null
  title: string
  busy: boolean
  submitting: boolean
  cancelling: boolean
  notice: string
  error: string
  onCancel: () => void
}

export function InventoryDownloadCenter({
  open, onOpenChange, job, title, busy, submitting, cancelling, notice, error, onCancel,
}: Props) {
  const ready = job?.status === "ready" && !busy
  const failed = job?.status === "failed" || Boolean(error)
  const status = cancelling ? "正在取消导出…" : notice || (
    submitting ? "正在提交导出…" :
    ready ? "文件已生成" :
    job?.status === "failed" ? job.error || "生成 Excel 失败" :
    job?.status === "queued" ? "导出排队中…" :
    busy ? "正在生成 Excel…" : ""
  )

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <Button type="button" variant="outline" size="sm" className="shrink-0">
          <Download aria-hidden="true" />
          下载中心
          {busy ? <LoaderCircle aria-hidden="true" className="size-3 animate-spin text-muted-foreground" />
            : ready ? <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" /> : null}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="下载中心"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          onOpenAutoFocus={(event) => event.preventDefault()}
          className="z-[115] w-[min(24rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg outline-none"
        >
          <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2.5">
            <h2 className="text-sm font-semibold">下载中心</h2>
            <Popover.Close asChild>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="关闭下载中心">
                <X aria-hidden="true" />
              </Button>
            </Popover.Close>
          </div>
          {job || busy || notice || error ? (
            <div className="space-y-3 p-3">
              <div className="flex items-start gap-3 rounded-lg border border-border bg-muted/25 p-3">
                <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-background text-primary">
                  <FileSpreadsheet aria-hidden="true" className="size-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p title={job?.filename || title} className="truncate text-sm font-medium">{job?.filename || title}</p>
                  {status ? (
                    <p role="status" className="mt-1 flex items-start gap-1.5 text-xs leading-5 text-muted-foreground">
                      {ready ? <CheckCircle2 aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-primary" />
                        : failed ? <AlertCircle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-destructive" /> : null}
                      {status}
                    </p>
                  ) : null}
                  {error ? <p role="alert" className="mt-1 break-words text-xs leading-5 text-destructive">{error}</p> : null}
                </div>
              </div>
              {busy || ready ? (
                <div className="flex justify-end">
                  {ready && job ? (
                    <Button asChild size="sm">
                      <a href={buildInventoryExportDownloadUrl(job.id)} download={job.filename || true}>
                        <Download aria-hidden="true" /> 下载 Excel
                      </a>
                    </Button>
                  ) : <CancelExportButton onCancel={onCancel} cancelling={cancelling} />}
                </div>
              ) : null}
            </div>
          ) : (
            <p className="px-4 py-7 text-center text-sm text-muted-foreground">暂无导出任务</p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
