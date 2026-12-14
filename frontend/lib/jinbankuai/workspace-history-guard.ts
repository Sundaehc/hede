type HistoryGuard = (event: PopStateEvent) => void
type NavigationGuard = (proceed: () => void) => void

let activeGuard: HistoryGuard | undefined
let activeNavigationGuard: NavigationGuard | undefined

export function guardWorkspaceHistory(event: PopStateEvent) {
  activeGuard?.(event)
}

export function registerWorkspaceHistoryGuard(guard: HistoryGuard) {
  activeGuard = guard
  return () => {
    if (activeGuard === guard) activeGuard = undefined
  }
}

export function navigateWorkspace(proceed: () => void) {
  if (activeNavigationGuard) activeNavigationGuard(proceed)
  else proceed()
}

export function registerWorkspaceNavigationGuard(guard: NavigationGuard) {
  activeNavigationGuard = guard
  return () => {
    if (activeNavigationGuard === guard) activeNavigationGuard = undefined
  }
}
