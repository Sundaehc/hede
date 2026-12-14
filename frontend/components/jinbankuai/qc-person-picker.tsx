"use client"

import { useCallback, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { listQcPersons } from "@/lib/jinbankuai/api"
import type { QcPerson } from "@/lib/jinbankuai/qc-registration-types"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { OwnerBadge } from "./owner-badges"

const PAGE_SIZE = 20

export function QcPersonPicker({
  selected,
  onSelect,
  disabled,
}: {
  selected: QcPerson | null
  onSelect: (person: QcPerson) => void
  disabled: boolean
}) {
  const [draft, setDraft] = useState("")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const load = useCallback(
    (signal: AbortSignal) =>
      listQcPersons(
        { q: search || undefined, page, page_size: PAGE_SIZE },
        { signal },
      ),
    [page, search],
  )
  const { result, refresh } = useReadResult(load)

  function searchPeople(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (search === draft.trim() && page === 1) refresh()
    else {
      setSearch(draft.trim())
      setPage(1)
    }
  }

  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="mb-2 text-sm font-medium">选择一位 QC</legend>
      <form className="flex flex-wrap gap-2" onSubmit={searchPeople}>
        <Input
          className="max-w-64"
          aria-label="按姓名、拼音及首字母、职务或部门查询 QC"
          placeholder="姓名、拼音、职务或部门"
          value={draft}
          maxLength={64}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" variant="outline">
          查询人员
        </Button>
      </form>
      {result.status === "loading" ? (
        <p role="status" className="text-muted-foreground text-sm">
          正在加载可分配人员…
        </p>
      ) : result.status === "error" ? (
        <div className="space-y-2 text-sm">
          <p role="alert" className="text-danger">
            {result.message}
          </p>
          <Button variant="outline" onClick={refresh}>
            重新加载人员
          </Button>
        </div>
      ) : result.data.scope.status !== "available" ? (
        <p role="status" className="text-muted-foreground text-sm">
          当前 QC 人员范围不可用，请联系管理员确认通讯录。
        </p>
      ) : result.data.items.length === 0 ? (
        <p role="status" className="text-muted-foreground text-sm">
          {search ? "没有匹配的在职 QC。" : "当前范围内没有可分配的在职 QC。"}
        </p>
      ) : (
        <div className="space-y-2">
          <ul className="border-border divide-border divide-y rounded-lg border">
            {result.data.items.map((person) => (
              <li key={person.id}>
                <label className="hover:bg-muted/50 flex min-h-11 cursor-pointer flex-wrap items-center gap-3 px-3 py-2 text-sm">
                  <input
                    className="accent-primary size-4"
                    type="radio"
                    name="qc-person"
                    checked={selected?.id === person.id}
                    onChange={() => onSelect(person)}
                  />
                  <OwnerBadge
                    name={person.name || person.id}
                    avatarUrl={person.avatar_url}
                  />
                  {person.job_title && (
                    <span className="text-muted-foreground text-xs">
                      {person.job_title}
                    </span>
                  )}
                  <span className="text-muted-foreground text-xs">
                    {person.departments
                      .map((department) => department.name)
                      .filter(Boolean)
                      .join("、")}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {result.data.total > PAGE_SIZE && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">
                第 {page} / {Math.ceil(result.data.total / PAGE_SIZE)} 页
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  disabled={page === 1}
                  onClick={() => setPage(page - 1)}
                >
                  上一页
                </Button>
                <Button
                  variant="outline"
                  disabled={page * PAGE_SIZE >= result.data.total}
                  onClick={() => setPage(page + 1)}
                >
                  下一页
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </fieldset>
  )
}
