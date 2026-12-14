"use client"

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"

export interface FlowTrackNode {
  node_no: string
  node_name?: string
  name?: string
  stage: string | null
  stage_name: string | null
  lane: string
  branch_from?: string | null
  start_requirements?: string[]
  workflow_version?: number
}

interface FlowColumn<T> {
  nodes: T[]
}

type FlowPath = { d: string; from?: string; to?: string; dashed?: boolean }

const mergedFitting = "试穿/签署确认样"
const mergedShipment = "出货/质检"
const upperLane = ["拍照样", "拍摄", "视觉制作"]
const lowerLane = ["条码预打", mergedShipment, "出货", "质检", "入库上架"]
const downstreamNames = ["拍照样", "条码预打", "拍摄", mergedShipment, "出货", "视觉制作", "质检", "入库上架"]

// 加载骨架及没有前置依赖的历史款使用的展示连线，不用于判断业务推进。
const postQcPredecessors: Partial<Record<string, string>> = {
  "07A": "07", "08A": "07A", "08B": "07A", "09": "08A",
  "09A": "09", "11": "08B", "13": "11",
}
const legacyLinks = [
  ["拍照样", "拍摄"], ["拍摄", "视觉制作"], ["条码预打", "出货"],
  ["出货", "质检"], ["质检", "入库上架"],
]

/** 根据节点排布绘制流程；业务推进始终由后端判断。 */
export function FlowTrack<T extends FlowTrackNode>({
  nodes: inputNodes,
  renderNode,
}: {
  nodes: T[]
  renderNode: (node: T) => ReactNode
}) {
  const nameOf = (node: T) => node.node_name ?? node.name ?? ""
  const mergedWorkflow = inputNodes.some((node) => [mergedFitting, mergedShipment].includes(nameOf(node)))
  const downstream = inputNodes.filter((node) => downstreamNames.includes(nameOf(node)))
  const photo = downstream.find((node) => nameOf(node) === "拍照样")
  const nodes = photo ? inputNodes.flatMap((node) => {
    if (node === photo) return downstreamNames.flatMap((name) => downstream.filter((item) => nameOf(item) === name))
    return downstream.includes(node) ? [] : [node]
  }) : inputNodes
  const postQcLinks = mergedWorkflow ? nodes.flatMap((node) => {
    const predecessor = postQcPredecessors[node.node_no]
    if (!predecessor) return []
    const requirements = node.start_requirements
    const sources = requirements == null || (node.workflow_version === 1 && requirements.length === 0)
      ? [predecessor]
      : requirements
    return sources.map((from) => ({ from, to: node.node_no }))
  }) : []
  const headingId = useId()
  const canvas = useRef<HTMLDivElement>(null)
  const [paths, setPaths] = useState<FlowPath[]>([])
  const fittingGroup = (node: T) =>
    [mergedFitting, "试穿", "签署确认样"].includes(nameOf(node)) ||
    node.node_no === "display-fitting" || node.node_no === "display-confirm-sample"
  const photoGroup = (node: T) =>
    ["拍照样", "条码预打"].includes(nameOf(node))
  const nextGroup = (node: T) => ["拍摄", mergedShipment, "出货"].includes(nameOf(node))
  const lastGroup = (node: T) => ["视觉制作", mergedWorkflow ? "入库上架" : "质检"].includes(nameOf(node))
  const isBranch = (node: T) =>
    !fittingGroup(node) && !photoGroup(node) && !nextGroup(node) && !lastGroup(node) && (node.lane === "independent" || node.lane === "parallel")
  const branches = nodes.filter(isBranch)
  const stages = Array.from(new Set(nodes.map((node) => node.stage)))
    .map((stage) => {
      const members = nodes.filter((node) => node.stage === stage)
      // 独立/并行节点不插入主线列，避免画成后续环节的必经门槛。
      const columns: FlowColumn<T>[] = []
      for (const node of members.filter((item) => !isBranch(item))) {
        if (fittingGroup(node) || photoGroup(node) || nextGroup(node) || lastGroup(node)) {
          const group = fittingGroup(node) ? fittingGroup : photoGroup(node) ? photoGroup : nextGroup(node) ? nextGroup : lastGroup
          const existing = columns.find((column) => column.nodes.some(group))
          if (existing) existing.nodes.push(node)
          else columns.push({ nodes: [node] })
        } else {
          columns.push({ nodes: [node] })
        }
      }
      return {
        stage,
        name: members[0].stage_name ?? "未分组",
        count: members.length,
        columns,
      }
    })
    .filter((stage) => stage.columns.length > 0)
  const columns = stages.flatMap((stage) => stage.columns)
  const branchSlots = branches
    .map((node) => {
      const parent = columns.findIndex((column) =>
        column.nodes.some((item) => item.node_no === node.branch_from),
      )
      const fallback = columns.findIndex((column) =>
        column.nodes.some((item) => item.stage === node.stage),
      )
      const previous = nodes
        .slice(0, nodes.indexOf(node))
        .findLast((item) => !isBranch(item) && item.stage === node.stage)
      const previousColumn = columns.findIndex((column) =>
        column.nodes.some((item) => item === previous),
      )
      const column =
        parent >= 0
          ? Math.min(parent + 1, columns.length - 1)
          : node.lane === "parallel" && previousColumn >= 0
            ? previousColumn
            : Math.max(0, fallback)
      return { node, column }
    })
    .map((slot, index, all) => ({
      ...slot,
      row:
        all.slice(0, index).filter((item) => item.column === slot.column)
          .length + 1,
    }))
  const branchDepth = Math.max(0, ...branchSlots.map((slot) => slot.row))
  const maxParallel = Math.max(
    1,
    ...columns.map((column) => column.nodes.length),
  )
  // 偶数条分支也为普通主线保留正中的一行。
  const rows =
    maxParallel > 1 && maxParallel % 2 === 0 ? maxParallel + 1 : maxParallel
  // 优先利用并行组上方已有行，避免为独立支线额外撑高整张图。
  const extraRows = Math.max(0, branchDepth - Math.floor(rows / 2))
  const middleRow = Math.ceil(rows / 2) + extraRows
  const trackStyle = {
    gridTemplateColumns: `repeat(${Math.max(1, columns.length)}, minmax(104px, 1fr))`,
  }
  const layoutKey = JSON.stringify([
    columns.map((column) => column.nodes.map((node) => node.node_no)),
    branchSlots.map(({ node, column, row }) => [
      node.node_no,
      node.branch_from,
      column,
      row,
    ]),
    mergedWorkflow,
    postQcLinks,
  ])

  useLayoutEffect(() => {
    const element = canvas.current
    if (!element) return
    let frame = 0
    const measure = () => {
      const rect = element.getBoundingClientRect()
      const anchors = Array.from(
        element.querySelectorAll<HTMLElement>("[data-flow-column]"),
      )
        .map((slot) => {
          const marker = slot.querySelector<HTMLElement>("[data-flow-marker]")
          if (!marker) return null
          const box = marker.getBoundingClientRect()
          return {
            column: Number(slot.dataset.flowColumn),
            node: slot.dataset.flowNode,
            name: slot.dataset.flowName,
            branchFrom: slot.dataset.flowBranchFrom,
            independent: slot.dataset.flowIndependent === "true",
            x: box.left + box.width / 2 - rect.left,
            y: box.top + box.height / 2 - rect.top,
            radius: box.width / 2 + 4,
          }
        })
        .filter((anchor) => anchor !== null)
      const nextPaths: FlowPath[] = []
      function connect(start: (typeof anchors)[number], end: (typeof anchors)[number], dashed = false) {
        const junction = (start.x + end.x) / 2
        nextPaths.push({
          d: `M ${start.x + start.radius} ${start.y} C ${junction} ${start.y}, ${junction} ${end.y}, ${end.x - end.radius} ${end.y}`,
          from: start.node,
          to: end.node,
          dashed,
        })
      }
      for (let index = 0; index < columns.length - 1; index++) {
        const from = anchors.filter(
          (anchor) => !anchor.independent && anchor.column === index,
        )
        const to = anchors.filter(
          (anchor) => !anchor.independent && anchor.column === index + 1 &&
            !(mergedWorkflow && anchor.node && postQcPredecessors[anchor.node]),
        )
        if (!from.length || !to.length) continue
        if (columns[index].nodes.some(photoGroup) || columns[index].nodes.some(nextGroup) || columns[index].nodes.some(lastGroup)) continue
        const junction = (from[0].x + to[0].x) / 2
        if (from.length === 1 || to.length === 1) {
          for (const start of from) {
            for (const end of to) {
              connect(start, end)
            }
          }
        } else {
          // 两组并行节点在中点柔和汇合、再分叉，避免直角折线。
          const middleY = (Math.min(...from.map((anchor) => anchor.y)) + Math.max(...from.map((anchor) => anchor.y))) / 2
          from.forEach((start) => {
            const startX = start.x + start.radius
            const control = (startX + junction) / 2
            nextPaths.push({ d: `M ${startX} ${start.y} C ${control} ${start.y}, ${control} ${middleY}, ${junction} ${middleY}` })
          })
          to.forEach((end) => {
            const endX = end.x - end.radius
            const control = (junction + endX) / 2
            nextPaths.push({ d: `M ${junction} ${middleY} C ${control} ${middleY}, ${control} ${end.y}, ${endX} ${end.y}` })
          })
        }
      }
      if (mergedWorkflow) {
        for (const { from, to } of postQcLinks) {
          const start = anchors.find((anchor) => anchor.node === from)
          const end = anchors.find((anchor) => anchor.node === to)
          if (start && end) connect(start, end)
        }
      } else {
        for (const [fromName, toName] of legacyLinks) {
          const start = anchors.find((anchor) => anchor.name === fromName)
          const end = anchors.find((anchor) => anchor.name === toName)
          if (start && end) connect(start, end)
        }
      }
      for (const end of anchors.filter((anchor) => anchor.independent)) {
        const start = anchors.find(
          (anchor) => !anchor.independent && anchor.node === end.branchFrom,
        )
        if (start) connect(start, end, true)
      }
      setPaths((previous) =>
        JSON.stringify(previous) === JSON.stringify(nextPaths)
          ? previous
          : nextPaths,
      )
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(element)
    element
      .querySelectorAll<HTMLElement>("[data-flow-column]")
      .forEach((slot) => observer.observe(slot))
    measure()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [layoutKey, columns.length])

  let startColumn = 1
  return (
    <div
      className="focus-visible:ring-ring min-w-0 overflow-x-auto overscroll-x-contain rounded-lg focus-visible:ring-2 focus-visible:outline-none"
      role="region"
      aria-label="全部流程，主线横向排列，并行环节纵向排列，三方审版与建档汇合至采购，可左右滚动"
      tabIndex={0}
    >
      <div
        className="min-w-max px-2 pb-3"
        style={{ minWidth: columns.length * 112 }}
      >
        <div className="grid gap-x-2" style={trackStyle}>
          {stages.map((stage, index) => {
            const column = startColumn
            startColumn += stage.columns.length
            return (
              <div
                key={stage.stage ?? "unknown"}
                id={`${headingId}-${index}`}
                className="border-border flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 border-b px-1 pb-2"
                style={{
                  gridColumn: `${column} / span ${stage.columns.length}`,
                }}
              >
                <h3 className="text-sm font-medium break-words">
                  {stage.name}
                </h3>
                <span className="text-muted-foreground text-xs whitespace-nowrap">
                  {stage.count} 环节
                  {nodes.some(
                    (node) =>
                      node.stage === stage.stage && node.lane === "parallel",
                  )
                    ? " · 含并行"
                    : ""}
                  {branches.some(
                    (node) =>
                      node.stage === stage.stage && node.lane === "independent",
                  )
                    ? " · 独立支线"
                    : ""}
                </span>
              </div>
            )
          })}
        </div>
        <div ref={canvas} className="relative mt-3">
          <svg
            aria-hidden="true"
            className="text-muted-foreground/55 pointer-events-none absolute inset-0 size-full overflow-visible"
            fill="none"
          >
            {paths.map((path, index) => (
              <path
                key={index}
                d={path.d}
                data-flow-branch-from={path.from}
                data-flow-branch-to={path.to}
                stroke="currentColor"
                strokeWidth={1.25}
                strokeLinecap="round"
                strokeDasharray={path.dashed ? "4 4" : undefined}
              />
            ))}
          </svg>
          <ol
            aria-label="款流程节点"
            className="relative grid items-start gap-x-2 gap-y-4"
            style={{
              ...trackStyle,
              gridTemplateRows: `repeat(${rows + extraRows}, auto)`,
            }}
          >
            {branchSlots.map(({ node, column, row }) => (
              <li
                key={node.node_no}
                data-flow-column={column}
                data-flow-node={node.node_no}
                data-flow-name={node.node_name ?? node.name}
                data-flow-lane={node.lane}
                data-flow-independent="true"
                data-flow-branch-from={node.branch_from}
                className="relative min-w-0"
                style={{ gridColumn: column + 1, gridRow: middleRow - row }}
              >
                {renderNode(node)}
                <p className="text-muted-foreground mt-1 text-center text-xs">
                  独立并行
                </p>
              </li>
            ))}
            {columns.flatMap((column, columnIndex) =>
              column.nodes.map((node, index) => {
                const stageIndex = stages.findIndex(
                  (stage) => stage.stage === node.stage,
                )
                const nodeName = nameOf(node)
                const row =
                  upperLane.includes(nodeName) ? 1 + extraRows :
                  lowerLane.includes(nodeName) ? rows + extraRows :
                  column.nodes.length === 1
                    ? middleRow
                    : Math.round(
                        (index * (rows - 1)) / (column.nodes.length - 1),
                      ) +
                      1 +
                      extraRows
                return (
                  <li
                    key={node.node_no}
                    data-flow-column={columnIndex}
                    data-flow-node={node.node_no}
                    data-flow-name={node.node_name ?? node.name}
                    data-flow-lane={node.lane}
                    aria-describedby={`${headingId}-${stageIndex}`}
                    className="relative min-w-0"
                    style={{
                      gridColumn: columnIndex + 1,
                      gridRow: row,
                      transform: fittingGroup(node) && column.nodes.length > 1
                        ? `translateY(${index === 0 ? "60px" : "-60px"})`
                        : upperLane.includes(nodeName)
                          ? "translateY(60px)"
                          : lowerLane.includes(nodeName)
                            ? "translateY(-60px)"
                            : undefined,
                    }}
                  >
                    {renderNode(node)}
                  </li>
                )
              }),
            )}
          </ol>
        </div>
      </div>
    </div>
  )
}
