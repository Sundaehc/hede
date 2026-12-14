import { showHours } from "@/lib/jinbankuai/flow-timing"

/** 正数才亮红灯；0 保留，负数明确表示剩余，null 不补算。 */
export function OverdueHours({ hours }: { hours: number | null | undefined }) {
  if (hours == null || hours === 0) return <>{showHours(hours)}</>
  if (hours < 0) return <span>剩余 {showHours(-hours)}</span>
  return (
    <span
      className="overdue-days-glow tabular"
      aria-label={`超期 ${hours} 小时`}
    >
      +{showHours(hours)}
    </span>
  )
}
