"use client"

import { useLayoutEffect, useRef, type ReactNode } from "react"

/** Keep the page header below whichever workspace bar is already sticky. */
export function MobilePageHeader({ children }: { children: ReactNode }) {
  const header = useRef<HTMLElement>(null)

  useLayoutEffect(() => {
    const element = header.current
    const page = element?.closest(".app-page")
    const main = page?.closest(".workspace-main")
    const sidebar = main?.parentElement?.querySelector<HTMLElement>(".workspace-sidebar")
    const topbar = main?.querySelector(".workspace-topbar")
    const menu = sidebar?.querySelector("#workspace-menu")
    if (!element || !page || !sidebar || !topbar || !menu) return

    const desktop = window.matchMedia("(min-width: 768px)")
    const shortLandscape = window.matchMedia("(max-width: 767px) and (max-height: 500px) and (orientation: landscape)")
    const updateLayout = () => {
      if (shortLandscape.matches) {
        // Exclude the scrollable list so opening it does not change its own height budget.
        // Keep the title visible before scrolling, when the account bar and page padding still take space.
        const fixedNavigation = sidebar.getBoundingClientRect().height - menu.getBoundingClientRect().height
        const pagePadding = parseFloat(getComputedStyle(page).paddingBlockStart)
        const reserved = Math.ceil(fixedNavigation + topbar.getBoundingClientRect().height +
          pagePadding + element.getBoundingClientRect().height)
        sidebar.style.setProperty("--sidebar-nav-reserved-height", `${reserved}px`)
      } else {
        sidebar.style.removeProperty("--sidebar-nav-reserved-height")
      }

      const bar = desktop.matches ? topbar : sidebar
      element.style.setProperty("--mobile-page-header-offset", `${bar.getBoundingClientRect().height}px`)
    }

    let frame = 0
    const queueLayout = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        updateLayout()
      })
    }

    const observer = new ResizeObserver(queueLayout)
    observer.observe(sidebar)
    observer.observe(topbar)
    observer.observe(element)
    desktop.addEventListener("change", queueLayout)
    shortLandscape.addEventListener("change", queueLayout)
    updateLayout()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      desktop.removeEventListener("change", queueLayout)
      shortLandscape.removeEventListener("change", queueLayout)
      sidebar.style.removeProperty("--sidebar-nav-reserved-height")
    }
  }, [])

  return <header ref={header} className="page-header mobile-page-header">{children}</header>
}
