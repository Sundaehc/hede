"use client"

import { useCallback } from "react"
import { getPersonByOpenId } from "./api"
import { styleImageUrl } from "./style-image"
import type { CurrentUser } from "./types"
import { useReadResult } from "./use-read-result"

type Applicant = { applicant_open_id: string; applicant_avatar_url?: string | null }

function avatarUrl(value: unknown) {
  return typeof value === "string" ? styleImageUrl(value) : null
}

export function useApplicantAvatars(items: readonly Applicant[] | undefined, user: CurrentUser | null) {
  const sessionId = user?.open_id
  const sessionAvatar = avatarUrl(user?.avatar_url)
  const load = useCallback(async (signal: AbortSignal) => {
    const avatars = new Map<string, string>()
    if (!sessionId) return avatars
    const ids = new Set<string>()
    for (const item of items ?? []) {
      const id = item.applicant_open_id
      if (id && !avatarUrl(item.applicant_avatar_url) && !(id === sessionId && sessionAvatar)) ids.add(id)
    }
    if (ids.size) {
      const lookupSignal = AbortSignal.any([signal, AbortSignal.timeout(6000)])
      await Promise.allSettled(Array.from(ids, async id => {
        const person = await getPersonByOpenId(id, lookupSignal)
        const url = avatarUrl(person?.avatar_url)
        if (url) avatars.set(id, url)
      }))
    }
    return avatars
  }, [items, sessionId, sessionAvatar])
  const { result } = useReadResult(load)

  return (item: Applicant) => avatarUrl(item.applicant_avatar_url) ??
    (item.applicant_open_id === sessionId ? sessionAvatar : null) ??
    (result.status === "success" ? result.data.get(item.applicant_open_id) : null)
}
