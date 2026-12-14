"use client"

import { ArrowRight, CornerDownLeft, FileText } from "lucide-react"
import { isActiveFlowDocument, show, showNodeName } from "@/lib/jinbankuai/fields"
import { showDate, showRecordTime } from "@/lib/jinbankuai/style-detail"
import type { StyleDetail } from "@/lib/jinbankuai/types"

import { StyleTimeline } from "./style-timeline"
import { StyleNextActions } from "./style-next-actions"
import { PermanentStyleIdentity } from "./permanent-style-identity"
import { StylePurchaseOrders } from "./style-purchase-orders"
import { ActivityLogPanel } from "./activity-log"

export function StyleDetailContent({ detail }: { detail: StyleDetail }) {
  const { style, timeline, backflows, missing } = detail
  const fields = [
    ["品牌", show(style.brand_name)],
    ["内部货号", show(style.inner_no)],
    ["买手", show(style.buyer)],
    ["工厂", show(style.factory)],
    ["渠道", show(style.channel)],
  ]
  const documents = timeline.flatMap((node) =>
    node.documents
      .filter((doc) => isActiveFlowDocument(doc.code))
      .map((doc) => ({ ...doc, nodeName: node.node_name })),
  )

  return (
    <div className="space-y-5">
      <StyleNextActions detail={detail} />
      <div className="detail-workspace">
      <section
        className="surface-panel detail-document-rail"
        aria-labelledby="style-documents-title"
      >
        <h2 id="style-documents-title" className="text-base font-semibold">
          文档资料
        </h2>
        {documents.length === 0 ? (
          <p className="text-muted-foreground px-4 py-5 text-xs">
            暂无已接入单据
          </p>
        ) : (
          documents.map((doc) => (
            <details key={`${doc.nodeName}:${doc.code}`}>
              <summary className="focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none">
                {doc.code} · {doc.name}
              </summary>
              <div className="space-y-2 px-4 pb-4 text-xs">
                <span className="flex items-center gap-2">
                  <FileText
                    aria-hidden="true"
                    className="text-muted-foreground size-3.5"
                  />
                  {doc.exists ? "已登记" : "暂无记录"}
                </span>
                <p className="text-muted-foreground">
                  {showNodeName(doc.nodeName)}
                </p>
                {doc.exists && (
                  <>
                    <p className="break-all">单号：{show(doc.doc_no)}</p>
                    <p className="tabular text-muted-foreground">
                      {showRecordTime(doc.created_at)}
                    </p>
                  </>
                )}
              </div>
            </details>
          ))
        )}
      </section>
      <div className="detail-information">
        <section className="surface-panel" aria-labelledby="style-info-title">
          <div className="border-border border-b px-4 py-3 sm:px-5">
            <h2 id="style-info-title" className="text-base font-semibold">
              款信息
            </h2>
          </div>
          <dl className="detail-info-grid">
            <div className="col-span-full min-w-0">
              <dt className="text-muted-foreground text-xs">永久身份号</dt>
              <dd className="mt-1">
                <PermanentStyleIdentity value={style.permanent_style_id} />
              </dd>
            </div>
            {fields.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-muted-foreground text-xs">{label}</dt>
                <dd className="mt-1 text-sm break-words">{value}</dd>
              </div>
            ))}
          </dl>
          {missing.length > 0 && (
            <p className="border-border border-t px-4 py-3 text-sm sm:px-5">
              <span className="text-muted-foreground">待补信息：</span>
              {missing.join("、")}
            </p>
          )}
        </section>

        <section className="surface-panel" aria-labelledby="backflows-title">
          <div className="border-border flex items-center gap-2 border-b px-4 py-3 sm:px-5">
            <CornerDownLeft
              aria-hidden="true"
              className="text-muted-foreground size-4"
            />
            <h2 id="backflows-title" className="text-base font-semibold">
              回流记录
            </h2>
            <span className="tabular text-muted-foreground text-xs">
              {backflows.length} 条
            </span>
          </div>
          {backflows.length === 0 ? (
            <p className="text-muted-foreground px-4 py-6 text-sm sm:px-5">
              暂无回流记录
            </p>
          ) : (
            <ol className="divide-border divide-y">
              {backflows.map((backflow, index) => (
                <li
                  key={`${backflow.time}-${index}`}
                  className="space-y-2 px-4 py-4 sm:px-5"
                >
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                    <span className="break-words">
                      {showNodeName(backflow.from_node)}
                    </span>
                    <ArrowRight
                      aria-label="回流至"
                      className="text-muted-foreground size-4 shrink-0"
                    />
                    <span className="font-medium break-words">
                      {showNodeName(backflow.to_node)}
                    </span>
                    <time className="text-muted-foreground text-xs sm:ml-auto">
                      {showDate(backflow.time)}
                    </time>
                  </div>
                  <p className="text-muted-foreground text-sm break-words">
                    原因：{show(backflow.reason)}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </section>

        <ActivityLogPanel styleReference={style.permanent_style_id || style.style_no} />
        <StylePurchaseOrders styleNo={style.style_no} />
      </div>
      <StyleTimeline
        layout="workspace"
        timeline={timeline}
        styleNo={style.style_no}
        currentNode={style.current_node}
        timingStyle={style}
      />
      </div>
    </div>
  )
}
