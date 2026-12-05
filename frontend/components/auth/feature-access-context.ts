"use client"

import { createContext, useContext } from "react"
import { canUseFeature } from "@/lib/feature-access"
import type { AuthUser } from "@/lib/types"

export const FeatureAccessContext = createContext<AuthUser | null>(null)

export function useFeatureAccess(page: string) {
  const user = useContext(FeatureAccessContext)
  return (action: string, fallback = true) => canUseFeature(user, page, action, fallback)
}
