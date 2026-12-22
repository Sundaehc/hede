import Link from "next/link"
import { useAuthSession } from "@/components/jinbankuai/auth-session"

export function StockingDemandLink({ demandNo }: { demandNo: string }) {
  const { state } = useAuthSession()
  const access = state.status === "authenticated" ? state.user.purchase_access : undefined
  if (access?.can_read_orders !== true || access.can_filter !== true) {
    return <span className="font-mono [overflow-wrap:anywhere]">{demandNo}</span>
  }
  return (
    <Link
      href={{ pathname: "/jinbankuai/purchase-requests", query: { tab: "orders", demand_no: demandNo } }}
      prefetch={false}
      className="text-foreground focus-visible:ring-ring inline-block max-w-full rounded-sm font-mono underline underline-offset-4 [overflow-wrap:anywhere] focus-visible:ring-2"
    >
      <span className="sr-only">查看需求单 </span>{demandNo}
    </Link>
  )
}
