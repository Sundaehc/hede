import { show, showDays } from "@/lib/jinbankuai/fields"

/** 仅突出后端确认的正数超期，不从停留天数推算。 */
export function OverdueDays({
  days,
  withUnit = false,
}: {
  days: number | null | undefined
  withUnit?: boolean
}) {
  if (days == null || days <= 0)
    return <>{days != null && withUnit ? `${days} 天` : show(days)}</>
  return (
    <span className="overdue-days-glow tabular" aria-label={`超期 ${days} 天`}>
      {showDays(days)}
      {withUnit ? " 天" : ""}
    </span>
  )
}
