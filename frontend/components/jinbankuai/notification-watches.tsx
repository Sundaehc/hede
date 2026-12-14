"use client"

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/jinbankuai/ui/native-select"
import { findNotificationStyle } from "@/lib/jinbankuai/api"
import { showNodeName } from "@/lib/jinbankuai/fields"
import type { FlowNodeDefinition, NotificationStyle, NotificationWatch } from "@/lib/jinbankuai/types"

function styleLabel(style: NotificationStyle | undefined) {
  if (!style) return "款已移除"
  if (style.is_archived) return style.style_no
  return `未建档款 ${style.permanent_style_id?.slice(0, 8) ?? style.style_no}`
}

export function NotificationWatches({ watches, savedStyles, nodes, initialStyle, onChange }: {
  watches: NotificationWatch[]
  savedStyles: NotificationStyle[]
  nodes: FlowNodeDefinition[]
  initialStyle: string
  onChange: (watches: NotificationWatch[]) => void
}) {
  const [query, setQuery] = useState(initialStyle)
  const [matched, setMatched] = useState<NotificationStyle | null>(null)
  const [details, setDetails] = useState<Record<number, NotificationStyle>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const lookup = useRef<AbortController | null>(null)
  const labels = new Map(nodes.map((node) => [node.node_no, node.display_name ?? showNodeName(node.node_name)]))

  const search = useCallback(async (value: string) => {
    lookup.current?.abort()
    const controller = new AbortController()
    lookup.current = controller
    setMatched(null)
    setError("")
    setLoading(true)
    try {
      const style = await findNotificationStyle(value, controller.signal)
      if (controller.signal.aborted) return
      setMatched(style)
      setDetails((old) => ({ ...old, [style.style_id]: style }))
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "查找失败，请重试")
    } finally {
      if (lookup.current === controller) {
        lookup.current = null
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    if (initialStyle) void search(initialStyle)
    return () => {
      lookup.current?.abort()
      lookup.current = null
    }
  }, [initialStyle, search])

  function submitLookup(event: FormEvent) {
    event.preventDefault()
    if (query.trim()) void search(query.trim())
  }

  function updateNodes(styleId: number, nodeNos: string[]) {
    const existing = watches.some((watch) => watch.style_id === styleId)
    onChange(existing
      ? watches.flatMap((watch) => watch.style_id !== styleId ? [watch] : nodeNos.length ? [{ ...watch, node_nos: nodeNos }] : [])
      : [...watches, { style_id: styleId, node_nos: nodeNos }])
    if (matched?.style_id === styleId) setMatched(null)
  }

  function nodePicker(styleId: number, label: string, selected: string[]) {
    const available = nodes.filter((node) => !selected.includes(node.node_no))
    return (
      <NativeSelect aria-label={`为${label}添加节点`} value="" disabled={!available.length}
        onChange={(event) => {
          if (event.target.value) updateNodes(styleId, [...selected, event.target.value])
        }}>
        <NativeSelectOption value="">{available.length ? "添加节点" : "已选全部节点"}</NativeSelectOption>
        {available.map((node) => (
          <NativeSelectOption key={node.node_no} value={node.node_no}>{labels.get(node.node_no)}</NativeSelectOption>
        ))}
      </NativeSelect>
    )
  }

  const matchedIsWatched = matched && watches.some((watch) => watch.style_id === matched.style_id)

  return (
    <div className="space-y-4">
      <div>
        <h2 className="font-semibold">款节点订阅</h2>
        <p className="text-muted-foreground mt-1 text-sm">指定款进入所选节点时提醒。每款可选多个节点。</p>
      </div>
      <form className="flex flex-wrap items-end gap-2" onSubmit={submitLookup}>
        <label className="min-w-0 flex-1 space-y-1.5 sm:max-w-sm">
          <span className="block text-sm font-medium">款号或永久身份号</span>
          <Input value={query} maxLength={64} onChange={(event) => {
            lookup.current?.abort()
            lookup.current = null
            setLoading(false)
            setQuery(event.target.value)
            setMatched(null)
            setError("")
          }} placeholder="输入完整款号或 UUID" />
        </label>
        <Button type="submit" variant="outline" disabled={!query.trim() || loading}>{loading ? "查找中…" : "查找款"}</Button>
      </form>

      {error && <p className="text-danger text-sm break-words" role="alert">{error}</p>}
      {matched && (
        <div className="bg-muted/50 flex flex-wrap items-center justify-between gap-2 rounded-lg p-3 text-sm">
          <span className="min-w-0 font-medium break-all">{styleLabel(matched)}</span>
          {matchedIsWatched ? <span className="text-muted-foreground">已在下方订阅清单中</span>
            : watches.length >= 100 ? <span className="text-muted-foreground">最多可订阅 100 个款</span>
            : nodePicker(matched.style_id, styleLabel(matched), [])}
        </div>
      )}

      {watches.length > 0 && (
        <ul className="border-border divide-border divide-y rounded-lg border">
          {watches.map((watch) => {
            const style = savedStyles.find((item) => item.style_id === watch.style_id) ?? details[watch.style_id]
            const label = styleLabel(style)
            return (
              <li key={watch.style_id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                  <p className="text-sm font-semibold break-all">{label}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {watch.node_nos.map((no) => (
                      <button key={no} type="button" className="border-border bg-muted hover:bg-card focus-visible:ring-ring flex min-h-8 items-center gap-1.5 rounded-md border px-2 text-sm focus-visible:ring-2"
                        aria-label={`从${label}移除${labels.get(no) ?? no}节点`}
                        onClick={() => updateNodes(watch.style_id, watch.node_nos.filter((item) => item !== no))}>
                        {labels.get(no) ?? no}
                        <X className="size-3.5" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {style && nodePicker(watch.style_id, label, watch.node_nos)}
                  <Button variant="ghost" onClick={() => updateNodes(watch.style_id, [])}>移除该款</Button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
