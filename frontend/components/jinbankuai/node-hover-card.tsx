"use client"

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import { X } from "lucide-react"

/** 用 portal 避开流程横向滚动容器的裁切，支持鼠标、键盘和触屏。 */
export function NodeHoverCard({
  name,
  label,
  current,
  overdue = false,
  marker,
  markerClassName,
  open,
  locked,
  onOpenChange,
  children,
}: {
  name: string
  label: string
  current?: boolean
  overdue?: boolean
  marker: ReactNode
  markerClassName: string
  open: boolean
  locked: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const ignoreFocus = useRef(false)
  const busy = useRef(locked)
  busy.current = locked
  const [mounted, setMounted] = useState(open)
  const [position, setPosition] = useState({
    left: 0,
    top: 0,
    maxHeight: 480,
    ready: false,
    below: true,
    originX: 176,
  })

  // 关闭时先退出动效，随即撤掉 portal；总览收起则立即隐藏，不残留浮卡。
  useEffect(() => {
    if (open && !locked) {
      setMounted(true)
      return
    }
    if (locked) {
      cancelOpen()
      cancelClose()
      setMounted(false)
      return
    }
    if (!mounted) return
    const exitTimer = setTimeout(() => setMounted(false), 180)
    return () => clearTimeout(exitTimer)
  }, [open, locked, mounted])

  useEffect(() => {
    const element = trigger.current
    if (!current || !element) return
    let visible = false
    const update = () => {
      element.dataset.beaconVisible = String(visible && !document.hidden)
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      update()
    })
    observer.observe(element)
    document.addEventListener("visibilitychange", update)
    return () => {
      observer.disconnect()
      document.removeEventListener("visibilitychange", update)
      delete element.dataset.beaconVisible
    }
  }, [current])

  function cancelClose() {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }
  function cancelOpen() {
    if (openTimer.current) clearTimeout(openTimer.current)
    openTimer.current = null
  }
  function openImmediately(focusPanel = false) {
    cancelOpen()
    cancelClose()
    onOpenChange(true)
    if (focusPanel)
      requestAnimationFrame(() => panel.current?.focus({ preventScroll: true }))
  }
  function scheduleClose() {
    cancelOpen()
    cancelClose()
    timer.current = setTimeout(() => {
      if (
        busy.current ||
        document.activeElement === trigger.current ||
        panel.current?.contains(document.activeElement)
      )
        return
      onOpenChange(false)
    }, 220)
  }
  function close(restoreFocus = false) {
    if (busy.current) return
    cancelOpen()
    cancelClose()
    if (restoreFocus) {
      ignoreFocus.current = true
      trigger.current?.focus({ preventScroll: true })
      ignoreFocus.current = false
    }
    onOpenChange(false)
  }
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
      if (openTimer.current) clearTimeout(openTimer.current)
    },
    [],
  )

  useLayoutEffect(() => {
    if (!mounted || locked) return
    const anchor = trigger.current
    const card = panel.current
    if (!anchor || !card) return
    let frame = 0
    const measure = () => {
      const rect = anchor.getBoundingClientRect()
      // 浮卡的视觉缩放不参与锚点计算，避免动画过程中反复移动。
      const width = card.offsetWidth
      const desiredHeight = Math.min(
        card.scrollHeight,
        480,
        window.innerHeight - 24,
      )
      const below = window.innerHeight - rect.bottom - 12
      const above = rect.top - 12
      const down = below >= desiredHeight || below >= above
      const height = Math.min(
        desiredHeight,
        Math.max(120, down ? below : above),
      )
      const left = Math.max(
        12,
        Math.min(
          rect.left + rect.width / 2 - width / 2,
          window.innerWidth - width - 12,
        ),
      )
      setPosition({
        left,
        top: Math.max(
          12,
          Math.min(
            down ? rect.bottom + 8 : rect.top - height - 8,
            window.innerHeight - height - 12,
          ),
        ),
        maxHeight: height,
        ready: true,
        below: down,
        originX: Math.max(
          24,
          Math.min(rect.left + rect.width / 2 - left, width - 24),
        ),
      })
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(card)
    observer.observe(anchor)
    window.addEventListener("resize", schedule)
    window.addEventListener("scroll", schedule, true)
    measure()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener("resize", schedule)
      window.removeEventListener("scroll", schedule, true)
    }
  }, [mounted, locked])

  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (busy.current || !(event.target instanceof Node)) return
      if (
        !panel.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        onOpenChange(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || busy.current) return
      event.preventDefault()
      close(true)
    }
    document.addEventListener("pointerdown", outside)
    document.addEventListener("keydown", escape)
    return () => {
      document.removeEventListener("pointerdown", outside)
      document.removeEventListener("keydown", escape)
    }
  })

  return (
    <div className="flow-node flex flex-col items-center px-1 py-2 text-center">
      <span
        className={`flow-node-title flex h-7 items-center justify-center text-xs leading-tight ${current ? "font-semibold" : "font-medium"}`}
      >
        {name}
      </span>
      <button
        ref={trigger}
        type="button"
        data-flow-marker
        data-overdue={current && overdue ? "true" : undefined}
        disabled={locked}
        aria-current={current ? "step" : undefined}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onPointerEnter={(event) => {
          if (event.pointerType === "touch" || locked) return
          cancelClose()
          cancelOpen()
          openTimer.current = setTimeout(() => {
            openTimer.current = null
            if (!busy.current) onOpenChange(true)
          }, 90)
        }}
        onPointerLeave={scheduleClose}
        onFocus={() => {
          if (!ignoreFocus.current && !locked) openImmediately()
        }}
        onBlur={(event) => {
          if (!panel.current?.contains(event.relatedTarget)) scheduleClose()
        }}
        onClick={() => openImmediately(true)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return
          event.preventDefault()
          openImmediately(true)
        }}
        className={`flow-node-trigger focus-visible:outline-ring relative my-1 flex size-12 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-[6px] disabled:cursor-wait ${current ? "flow-current-beacon" : ""}`}
      >
        <span
          aria-hidden="true"
          className={`flow-node-face relative flex size-full items-center justify-center rounded-full border ${markerClassName}`}
        >
          {marker}
        </span>
      </button>
      {mounted &&
        !locked &&
        createPortal(
          <div
            ref={panel}
            id={id}
            role="dialog"
            aria-label={`${name}节点详情`}
            aria-hidden={!open}
            inert={!open}
            data-open={open && position.ready}
            data-placement={position.below ? "below" : "above"}
            tabIndex={-1}
            onPointerEnter={cancelClose}
            onPointerLeave={scheduleClose}
            onFocusCapture={cancelClose}
            onBlurCapture={(event) => {
              if (
                !event.currentTarget.contains(event.relatedTarget) &&
                event.relatedTarget !== trigger.current
              )
                scheduleClose()
            }}
            className="flow-node-popover bg-card text-foreground focus-visible:outline-ring fixed z-40 w-[min(352px,calc(100vw-24px))] overflow-y-auto overscroll-contain rounded-2xl text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
            style={{
              left: position.left,
              top: position.top,
              maxHeight: position.maxHeight,
              visibility: position.ready ? "visible" : "hidden",
              transformOrigin: `${position.originX}px ${position.below ? "top" : "bottom"}`,
            }}
          >
            <button
              type="button"
              aria-label={`关闭${name}详情`}
              disabled={locked}
              onClick={() => close(true)}
              className="text-muted-foreground hover:bg-muted focus-visible:ring-ring absolute top-3 right-3 flex size-7 items-center justify-center rounded-md focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
            {children}
          </div>,
          trigger.current?.closest("[data-auth-workspace]") ?? document.body,
        )}
    </div>
  )
}
