"use client"

import { useEffect } from "react"
import { usePathname } from "next/navigation"

import { useSessionQueryState } from "@/lib/session-query-state"

const EMPTY_TITLES: Record<string, string> = {}

export function useJinbankuaiTabTitles() {
  return useSessionQueryState("jinbankuai:tab-titles", EMPTY_TITLES)
}

export function useWorkspaceTabHref(path: string) {
  const [query] = useSessionQueryState("jinbankuai:tab-query:" + path, "")
  return query ? path + "?" + query : path
}

export function useRememberTabQuery(path: string, search: string) {
  const [, setQuery] = useSessionQueryState("jinbankuai:tab-query:" + path, "")
  useEffect(() => {
    setQuery(search)
  }, [search, setQuery])
}

export function useWorkspaceTabTitle(title: string | null) {
  const path = usePathname()
  const [, setTitles] = useJinbankuaiTabTitles()
  useEffect(() => {
    if (!title) return
    // Keep detail titles until the detail tab is closed or the account session ends.
    setTitles((previous) => previous[path] === title ? previous : { ...previous, [path]: title })
  }, [path, title, setTitles])
}
