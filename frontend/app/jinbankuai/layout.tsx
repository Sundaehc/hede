import type { ReactNode } from "react"

import { JinbankuaiSession } from "@/components/jinbankuai/auth-session"
import "./business.css"

export default function JinbankuaiLayout({ children }: { children: ReactNode }) {
  return (
    <JinbankuaiSession>
      <div className="app-page jinbankuai-workspace" data-auth-workspace="">
        {children}
      </div>
    </JinbankuaiSession>
  )
}
