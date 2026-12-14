"use client"

import { useEffect, useRef, useState, type ComponentPropsWithoutRef } from "react"
import { createPortal } from "react-dom"

type Zoom = { source: string; fallback: string; rect: DOMRect; host: HTMLElement }
type Props = ComponentPropsWithoutRef<"img"> & { previewSrc?: string | null }

/** Hover keeps the existing click action and shows only a larger copy of the image. */
export function ZoomableImage({ previewSrc, onPointerEnter, onPointerLeave, onPointerDown, onError, ...props }: Props) {
  const [zoom, setZoom] = useState<Zoom | null>(null)
  const delay = useRef<number | null>(null)

  function close() {
    if (delay.current !== null) window.clearTimeout(delay.current)
    delay.current = null
    setZoom(null)
  }

  useEffect(() => {
    setZoom(null)
    return () => {
      if (delay.current !== null) window.clearTimeout(delay.current)
    }
  }, [props.src, previewSrc])

  useEffect(() => {
    if (!zoom) return
    const dismiss = () => setZoom(null)
    const dismissOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") dismiss() }
    window.addEventListener("scroll", dismiss, true)
    window.addEventListener("resize", dismiss)
    window.addEventListener("blur", dismiss)
    window.addEventListener("keydown", dismissOnEscape)
    return () => {
      window.removeEventListener("scroll", dismiss, true)
      window.removeEventListener("resize", dismiss)
      window.removeEventListener("blur", dismiss)
      window.removeEventListener("keydown", dismissOnEscape)
    }
  }, [zoom])

  return (
    <>
      <img
        {...props}
        onPointerEnter={(event) => {
          onPointerEnter?.(event)
          if (event.pointerType !== "mouse" || event.buttons !== 0 || event.defaultPrevented) return
          const element = event.currentTarget
          if (!element.complete || element.naturalWidth === 0) return
          delay.current = window.setTimeout(() => {
            delay.current = null
            if (!element.isConnected || !element.matches(":hover")) return
            const fallback = element.currentSrc || element.src
            setZoom({
              source: previewSrc || fallback,
              fallback,
              rect: element.getBoundingClientRect(),
              host: element.closest<HTMLElement>("dialog[open], [data-auth-workspace]") ?? document.body,
            })
          }, 125)
        }}
        onPointerLeave={(event) => { close(); onPointerLeave?.(event) }}
        onPointerDown={(event) => { close(); onPointerDown?.(event) }}
        onError={(event) => { close(); onError?.(event) }}
      />
      {zoom && createPortal(<HoverWindow zoom={zoom} />, zoom.host)}
    </>
  )
}

function HoverWindow({ zoom }: { zoom: Zoom }) {
  const { rect, source, fallback } = zoom
  const windowRef = useRef<HTMLDivElement>(null)
  const [url, setUrl] = useState<string | null>(source)
  const [loaded, setLoaded] = useState(false)
  const gap = 12
  const width = Math.min(380, window.innerWidth - 2 * gap)
  const height = Math.min(330, window.innerHeight - 2 * gap)
  const horizontal = rect.right + width + gap <= window.innerWidth - gap
    ? rect.right + gap
    : rect.left - width - gap >= gap ? rect.left - width - gap : gap
  const proposedTop = horizontal === gap && rect.bottom + height + gap <= window.innerHeight - gap
    ? rect.bottom + gap
    : rect.top + rect.height / 2 - height / 2
  const top = Math.min(Math.max(proposedTop, gap), window.innerHeight - height - gap)

  useEffect(() => {
    const element = windowRef.current
    if (typeof element?.showPopover !== "function") return
    element.showPopover()
    return () => { if (element.matches(":popover-open")) element.hidePopover() }
  }, [])

  if (!url) return null
  return (
    <div
      ref={windowRef}
      popover={typeof HTMLElement.prototype.showPopover === "function" ? "manual" : undefined}
      aria-hidden="true"
      data-image-hover=""
      className="bg-card border-border pointer-events-none fixed right-auto bottom-auto z-[100] m-0 overflow-hidden rounded-xl border p-1 shadow-xl"
      style={{ top, left: horizontal, width, height, opacity: loaded ? 1 : 0 }}
    >
      <img
        key={url}
        src={url}
        alt=""
        decoding="async"
        className="size-full object-contain"
        onLoad={() => setLoaded(true)}
        onError={() => setUrl(url === fallback ? null : fallback)}
      />
    </div>
  )
}
