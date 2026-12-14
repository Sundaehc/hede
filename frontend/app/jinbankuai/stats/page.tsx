import { redirect } from "next/navigation"

/** 原统计入口兼容；独立统计页面后续再实现。 */
export default function StatsPage() {
  redirect("/jinbankuai/flow-settings")
}
