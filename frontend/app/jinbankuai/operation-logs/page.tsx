"use client"

import { useState } from "react"
import { ActivityLogList } from "@/components/jinbankuai/activity-log"
import type { ActivityCategory } from "@/lib/jinbankuai/types"

const categories: [ActivityCategory, string][] = [["business", "业务操作"], ["system", "系统活动"]]

export default function OperationLogsPage() {
  const [category, setCategory] = useState<ActivityCategory>("business")
  return (
    <div className="app-content-wide min-w-0">
      <header className="page-header">
        <div>
          <h1 className="page-title">操作日志</h1>
          <p className="page-subtitle mt-1">查看流程办理、节点变化、登录及退出记录</p>
        </div>
      </header>
      <section className="surface-panel min-w-0 space-y-4 p-4 sm:p-5" aria-label="操作日志">
        <div className="workspace-segmented" role="group" aria-label="日志类别">
          {categories.map(([value, name]) => (
            <button type="button" key={value} aria-pressed={category === value} onClick={() => setCategory(value)}>
              {name}
            </button>
          ))}
        </div>
        <ActivityLogList key={category} category={category} />
      </section>
    </div>
  )
}
