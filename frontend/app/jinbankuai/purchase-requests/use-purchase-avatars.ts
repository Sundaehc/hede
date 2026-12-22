"use client"

import { useCallback, useMemo } from "react"
import { confirmationSubmitter, getStockingProgress, submissionAvatarFromProgress, type StockingProgress } from "@/lib/jinbankuai/api"
import { useApplicantAvatars } from "@/lib/jinbankuai/use-applicant-avatars"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import type { CurrentUser } from "@/lib/jinbankuai/types"
import type { Demand, View } from "./demand-list"

export function usePurchaseAvatars(view: View, rows: Demand[] | undefined, user: CurrentUser) {
  const confirmations = useMemo(() => view === "confirmations"
    ? rows?.filter(line => "confirmation_action" in line) : undefined, [rows, view])
  const submitters = useMemo(() => confirmations?.map(line => {
    const person = confirmationSubmitter(line)
    return { applicant_open_id: person.openId ?? "", applicant_avatar_url: person.avatarUrl }
  }), [confirmations])
  const avatarForAccount = useApplicantAvatars(view === "pending" ? rows : submitters, user)

  const loadHistorical = useCallback(async (signal: AbortSignal) => {
    const avatars = new Map<string, string>()
    const requests = new Map<string, Promise<StockingProgress>>()
    const readSignal = AbortSignal.any([signal, AbortSignal.timeout(6000)])
    await Promise.allSettled((confirmations ?? []).map(async line => {
      const { openId, avatarUrl } = confirmationSubmitter(line)
      if (line.source !== "stocking_request" || openId || avatarUrl) return
      let progress = requests.get(line.request_id)
      if (!progress) {
        progress = getStockingProgress(line, readSignal)
        requests.set(line.request_id, progress)
      }
      const url = submissionAvatarFromProgress(line, await progress)
      if (url) avatars.set(`${line.request_id}:${line.line_no}`, url)
    }))
    return avatars
  }, [confirmations])
  const { result } = useReadResult(loadHistorical)

  return (line: Demand) => {
    if (view !== "confirmations" || !("confirmation_action" in line)) return avatarForAccount(line)
    const { openId, avatarUrl } = confirmationSubmitter(line)
    return avatarForAccount({ applicant_open_id: openId ?? "", applicant_avatar_url: avatarUrl }) ??
      (result.status === "success" ? result.data.get(`${line.request_id}:${line.line_no}`) : null)
  }
}
