const SESSION_CHECK_EVENT = "hede:session-check"
const SESSION_REVOKED_KEY = "hede:session-revoked:v1"

export function requestSessionCheck(userId?: number) {
  if (typeof window === "undefined") return
  window.dispatchEvent(new CustomEvent(SESSION_CHECK_EVENT, { detail: userId ?? null }))
  if (userId !== undefined) {
    try {
      window.localStorage.setItem(SESSION_REVOKED_KEY, `${userId}:${Date.now()}`)
    } catch { /* The originating tab still checks its session. */ }
  }
}

export function subscribeSessionChecks(userId: number, check: () => void) {
  function onCheck(event: Event) {
    const target = (event as CustomEvent<number | null>).detail
    if (target === null || target === userId) check()
  }
  function onStorage(event: StorageEvent) {
    if (event.key === SESSION_REVOKED_KEY && event.newValue?.startsWith(`${userId}:`)) check()
  }
  window.addEventListener(SESSION_CHECK_EVENT, onCheck)
  window.addEventListener("storage", onStorage)
  return () => {
    window.removeEventListener(SESSION_CHECK_EVENT, onCheck)
    window.removeEventListener("storage", onStorage)
  }
}
