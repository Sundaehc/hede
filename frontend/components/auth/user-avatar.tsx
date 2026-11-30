"use client"

import { useState, type ReactNode } from "react"

export function UserAvatar({ url, fallback }: { url?: string | null; fallback: ReactNode }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  if (!url || url === failedUrl) return fallback

  // Fetch the Feishu image in the browser so the server does not proxy external URLs.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt="" referrerPolicy="no-referrer" className="size-full rounded-[inherit] object-cover"
    onError={() => setFailedUrl(url)} />
}
