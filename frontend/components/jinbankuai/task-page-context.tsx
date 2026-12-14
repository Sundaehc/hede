"use client"

import { useEffect, useState, type ReactNode } from "react"
import { showNodeName } from "@/lib/jinbankuai/fields"
import { IDENTITY_UUID } from "@/lib/jinbankuai/style-identity"

/** URL 只用于定位和提示，不能作为业务完成、身份归属或流转依据。 */
export function TaskPageContext({ children, showPermanentIdentity = true }: {
  children: ReactNode
  showPermanentIdentity?: boolean
}) {
  const [context, setContext] = useState<{
    styleNo: string
    node: string
    permanentId: string | null
  } | null>(null)
  useEffect(() => {
    const params = new URL(window.location.href).searchParams
    const styleNo = params.get("style_no")?.trim()
    const node = params.get("task_node")?.trim()
    const uuid = params.get("permanent_style_id")
    if (styleNo && node)
      setContext({
        styleNo,
        node,
        permanentId: uuid && IDENTITY_UUID.test(uuid) ? uuid : null,
      })
  }, [])
  if (!context) return null
  return (
    <section
      className="surface-panel space-y-2 p-4 text-sm"
      aria-label="待办办理信息"
    >
      <p className="min-w-0 break-words">
        待办款号 <strong className="font-mono">{context.styleNo}</strong>
        <span className="text-muted-foreground"> · {showNodeName(context.node)}</span>
      </p>
      {showPermanentIdentity && context.permanentId && (
        <p className="text-muted-foreground break-all">
          待核对永久身份号{" "}
          <span className="font-mono text-xs">{context.permanentId}</span>
        </p>
      )}
      <p className="text-muted-foreground">{children}</p>
    </section>
  )
}
