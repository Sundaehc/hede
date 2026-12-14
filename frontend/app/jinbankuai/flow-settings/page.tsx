"use client"

import { useCallback, useState } from "react"
import { RefreshCw } from "lucide-react"

import { Button } from "@/components/ui/button"
import { ActivityLogButton } from "@/components/jinbankuai/activity-log"
import { FlowSettingRow } from "@/components/jinbankuai/flow-setting-row"
import { getFlowDefinition } from "@/lib/jinbankuai/api"
import { normalizeNodeName } from "@/lib/jinbankuai/fields"
import { flowDisplayDefinition } from "@/lib/jinbankuai/flow-display"
import type { FlowDefinition } from "@/lib/jinbankuai/types"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"

export default function FlowSettingsPage() {
  const load = useCallback(
    (signal: AbortSignal) => getFlowDefinition({ signal }),
    [],
  )
  const { result, refresh } = useReadResult(load)
  const [savedDefinition, setSavedDefinition] = useState<FlowDefinition | null>(
    null,
  )
  const [editing, setEditing] = useState(false)
  const loading = result.status === "loading"
  const definition =
    savedDefinition ?? (result.status === "success" ? result.data : null)
  const nodes = flowDisplayDefinition(definition?.nodes ?? [])
  const stepCount = nodes.reduce(
    (total, node) => total + (node.steps.length > 1 ? node.steps.length : 0),
    0,
  )
  const mainCount = nodes.filter((node) => node.lane === "main").length
  const independentCount = nodes.filter(
    (node) => node.lane === "independent" || node.lane === "parallel",
  ).length
  const missingStandardHours = nodes.some(
    (node) =>
      normalizeNodeName(node.node_name) !== "采购" &&
      node.standard_hours === undefined,
  )

  function reload() {
    if (editing) return
    setSavedDefinition(null)
    refresh()
  }

  async function reloadOwners() {
    setSavedDefinition(await getFlowDefinition())
  }

  return (
    <div className="app-content-wide min-w-0" aria-busy={loading}>
      <header className="page-header">
        <div className="min-w-0">
          <h1 className="page-title">流程设置</h1>
          <p className="page-subtitle">
            单个小环节合并显示，多步骤环节可展开查看
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ActivityLogButton module="settings" title="流程设置操作记录" />
          <Button
            variant="outline"
            onClick={reload}
            disabled={loading || editing}
          >
            <RefreshCw aria-hidden="true" className="size-4" />
            刷新
          </Button>
        </div>
      </header>

      <section
        className="surface-panel px-4 py-3 text-sm"
        aria-label="负责人设置说明"
      >
        <p role="status" aria-live="polite" aria-atomic="true">
          {loading ? (
            "正在读取流程设置…"
          ) : result.status === "error" ? (
            "流程设置加载失败"
          ) : (
            <>
              共 <strong className="tabular">{nodes.length}</strong> 个环节 ·{" "}
              <strong className="tabular">{mainCount}</strong> 个主线环节 ·{" "}
              <strong className="tabular">{independentCount}</strong> 个独立 /
              并行环节 · <strong className="tabular">{stepCount}</strong>{" "}
              个小环节
            </>
          )}
        </p>
        <p className="text-muted-foreground mt-1 text-xs">
          负责人从飞书通讯录选择。节点负责人用于状态抄送，小环节负责人处理待办。修改配置需登录。
        </p>
        {result.status === "success" && nodes.length > 0 && (
          <p className="text-muted-foreground mt-1 text-xs">
            标准时长按小时展示。采购、定价和质检不设时限，定价仍列入我的待办。
            {missingStandardHours && "部分环节的标准时长暂未返回，待同步。"}
          </p>
        )}
      </section>

      <section
        className="table-panel focus-visible:ring-ring min-w-0 overflow-x-auto focus-visible:ring-2 focus-visible:outline-none"
        aria-label="流程负责人设置"
        tabIndex={0}
      >
        <table className="w-full text-sm">
          <caption className="sr-only">
            按接口顺序排列的环节、流转方式、标准小时与小步骤人员配置
          </caption>
          <thead className="table-head-row">
            <tr>
              <th
                scope="col"
                className="w-14 px-3 py-3 text-left font-medium sm:w-20 sm:px-4"
              >
                顺序
              </th>
              <th
                scope="col"
                className="px-3 py-3 text-left font-medium sm:px-4"
              >
                环节
              </th>
              <th
                scope="col"
                className="hidden px-4 py-3 text-left font-medium sm:table-cell"
              >
                所属阶段
              </th>
              <th
                scope="col"
                className="px-3 py-3 text-right font-medium whitespace-nowrap sm:px-4"
              >
                标准时长
              </th>
              <th
                scope="col"
                className="hidden px-4 py-3 text-right font-medium sm:table-cell"
              >
                人员
              </th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td
                  colSpan={5}
                  className="text-muted-foreground px-4 py-12 text-center"
                >
                  正在读取流程与负责人…
                </td>
              </tr>
            )}
            {result.status === "error" && (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center">
                  <div role="alert" className="space-y-3">
                    <p className="font-medium">暂时无法加载流程设置</p>
                    <p className="text-muted-foreground mx-auto max-w-prose break-words">
                      {result.message}
                    </p>
                    <Button variant="outline" onClick={reload}>
                      重新加载
                    </Button>
                  </div>
                </td>
              </tr>
            )}
            {result.status === "success" && nodes.length === 0 && (
              <tr>
                <td
                  colSpan={5}
                  className="text-muted-foreground px-4 py-12 text-center"
                >
                  暂无流程定义，请联系管理员配置后刷新
                </td>
              </tr>
            )}
            {result.status === "success" &&
              nodes.map((node, index) => (
                <FlowSettingRow
                  key={node.node_no}
                  node={node}
                  position={index + 1}
                  branchName={
                    nodes.find(
                      (source) =>
                        source.node_no === node.branch_from ||
                        source.node_name === node.branch_from,
                    )?.node_name
                  }
                  locked={
                    editing ||
                    node.node_no.startsWith("display-") ||
                    (["采购", "三方审版", "视觉制作", "质检"].includes(
                      node.node_name,
                    ) &&
                      node.workflow_version !== 2)
                  }
                  onSaved={reloadOwners}
                  onBusyChange={setEditing}
                />
              ))}
          </tbody>
        </table>
      </section>
    </div>
  )
}
