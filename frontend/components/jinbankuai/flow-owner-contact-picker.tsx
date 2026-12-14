"use client"

import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { listFlowOwnerContacts } from "@/lib/jinbankuai/api"
import type { FeishuOwner, PersonItem } from "@/lib/jinbankuai/types"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { OwnerBadge } from "./owner-badges"

const PAGE_SIZE = 20
const SEARCH_DELAY_MS = 250

export function FlowOwnerContactPicker({
  selected,
  onToggle,
  disabled,
}: {
  selected: FeishuOwner[]
  onToggle: (person: PersonItem, checked: boolean) => void
  disabled: boolean
}) {
  const [draft, setDraft] = useState("")
  const [composing, setComposing] = useState(false)
  const [{ query, page }, setSearch] = useState({ query: "", page: 1 })
  const draftQuery = draft.trim()
  const searchPending = composing || draftQuery !== query
  useEffect(() => {
    if (composing || draftQuery === query) return
    const timer = window.setTimeout(
      () => setSearch({ query: draftQuery, page: 1 }),
      SEARCH_DELAY_MS,
    )
    return () => window.clearTimeout(timer)
  }, [composing, draftQuery, query])

  const load = useCallback(
    (signal: AbortSignal) =>
      listFlowOwnerContacts(
        { q: query, page, page_size: PAGE_SIZE },
        { signal },
      ),
    [page, query],
  )
  const { result, refresh } = useReadResult(load)
  const directory = !searchPending && result.status === "success" ? result.data : null
  const pageCount = directory
    ? Math.max(1, Math.ceil(directory.total / directory.page_size))
    : 1

  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="mb-2 text-sm font-medium">飞书通讯录</legend>
      <label className="block">
        <span className="sr-only">按姓名、拼音及首字母、职务或部门查找联系人</span>
        <Input
          type="search"
          placeholder="姓名、拼音、职务或部门"
          maxLength={64}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={(event) => {
            setDraft(event.currentTarget.value)
            setComposing(false)
          }}
        />
      </label>
      {directory?.source === "test_directory" && (
        <p className="text-muted-foreground text-xs">
          当前为测试环境，只显示测试通讯录。正式飞书联系人请在正式环境选择。
        </p>
      )}
      {directory?.source === "current_directory" && (
        <p className="text-muted-foreground text-xs">
          联系人来自当前连接的环境；测试环境只列模拟联系人。
        </p>
      )}
      {searchPending || result.status === "loading" ? (
        <p role="status" className="text-muted-foreground text-sm">
          正在读取通讯录…
        </p>
      ) : result.status === "error" ? (
        <div className="space-y-2 text-sm">
          <p role="alert">{result.message}</p>
          <Button variant="outline" onClick={refresh}>
            重试联系人查询
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          {result.data.items.length === 0 ? (
            <p role="status" className="text-muted-foreground text-sm">
              {page > 1
                ? "这一页没有联系人，请返回上一页。"
                : query
                  ? "没有匹配的在职联系人。"
                  : "当前通讯录没有可选的在职联系人。"}
            </p>
          ) : (
            <ul className="border-border divide-border max-h-52 divide-y overflow-y-auto rounded-lg border">
              {result.data.items.map((person) => (
                <li key={person.open_id}>
                  <label className="hover:bg-muted/50 flex min-h-10 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                    <input
                      type="checkbox"
                      className="accent-primary size-4"
                      checked={selected.some(
                        (item) => item.id === person.open_id,
                      )}
                      onChange={(event) =>
                        onToggle(person, event.target.checked)
                      }
                    />
                    <OwnerBadge
                      name={person.name || "姓名待补充"}
                      avatarUrl={person.avatar_url}
                    />
                    {person.job_title && (
                      <span className="text-muted-foreground text-xs">
                        {person.job_title}
                      </span>
                    )}
                    <span className="text-muted-foreground text-xs">
                      {person.department_names?.join("、") ||
                        person.primary_department_name ||
                        "部门待补充"}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 text-xs">
            <span role="status">
              {result.data.total} 位在职联系人
              {(pageCount > 1 || page > 1) && ` · 第 ${page} / ${pageCount} 页`}
            </span>
            {(pageCount > 1 || page > 1) && (
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  disabled={page === 1}
                  onClick={() => setSearch({ query, page: page - 1 })}
                >
                  上一页
                </Button>
                <Button
                  variant="outline"
                  disabled={page >= pageCount}
                  onClick={() => setSearch({ query, page: page + 1 })}
                >
                  下一页
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </fieldset>
  )
}
