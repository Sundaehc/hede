"use client"

import { useState, type ComponentPropsWithoutRef, type ReactNode } from "react"
import { Check, ImageOff, LayoutGrid, Table2 } from "lucide-react"
import { ZoomableImage } from "@/components/jinbankuai/ui/zoomable-image"
import { styleImageCandidates, type StyleImageCandidate } from "@/lib/jinbankuai/style-image"
import type { StyleImage } from "@/lib/jinbankuai/types"
import { cn } from "@/lib/jinbankuai/utils"
import "@/app/jinbankuai/product-card.css"

export type StyleListMode = "table" | "cards"

export function StyleViewToggle({ mode, onChange, disabled }: {
  mode: StyleListMode
  onChange: (mode: StyleListMode) => void
  disabled?: boolean
}) {
  return (
    <div role="group" aria-label="款式视图" className="border-border bg-card inline-flex self-start rounded-lg border p-0.5">
      {([
        ["table", "列表视图", Table2],
        ["cards", "卡片视图", LayoutGrid],
      ] as const).map(([value, label, Icon]) => (
        <button key={value} type="button" onClick={() => onChange(value)} disabled={disabled}
          aria-pressed={mode === value}
          className={`focus-visible:ring-ring flex min-h-9 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50 ${mode === value ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50"}`}>
          <Icon className="size-4" aria-hidden="true" />{label}
        </button>
      ))}
    </div>
  )
}

export function StyleCardGrid({ children, label = "款式卡片", className }: { children: ReactNode; label?: string; className?: string }) {
  return <section aria-label={label} className={cn("product-card-grid", className)}>{children}</section>
}

type CardStatusTone = "neutral" | "success" | "warning" | "danger"

const statusColors: Record<CardStatusTone, string> = {
  neutral: "border-border text-foreground",
  success: "border-success/40 text-success-text",
  warning: "border-warning/60 text-warning-text",
  danger: "border-danger/40 text-danger-text",
}

export function ProductCardStatus({ children, tone = "neutral", dashed, pulse }: {
  children: ReactNode; tone?: CardStatusTone; dashed?: boolean; pulse?: boolean
}) {
  return (
    <span className={cn("bg-card inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium wrap-anywhere", statusColors[tone], dashed && "border-dashed")}>
      {pulse ? <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full motion-safe:animate-pulse", tone === "danger" ? "bg-danger" : "bg-warning")} />
        : tone === "success" && <Check className="size-3 shrink-0" aria-hidden="true" />}
      {children}
    </span>
  )
}

/** Record cards without a photo omit the image area. Cards with independent controls use article semantics. */
export function StyleListCard({ title, media, status, subtitle, fields, actions, selected, activation, footerClassName }: {
  title: ReactNode
  media?: ReactNode
  status?: ReactNode
  subtitle?: ReactNode
  fields?: ReadonlyArray<readonly [string, ReactNode]>
  actions?: ReactNode
  selected?: boolean
  /** Use only when the card's content contains no nested buttons or links. */
  activation?: Omit<ComponentPropsWithoutRef<"button">, "type" | "children" | "className">
  footerClassName?: string
}) {
  const Block = activation ? "span" : "div"
  const Heading = activation ? "span" : "h3"
  const FieldList = activation ? "span" : "dl"
  const Term = activation ? "span" : "dt"
  const Value = activation ? "span" : "dd"
  const content = (
    <>
      <Block className="product-card-main" data-has-media={Boolean(media)}>
        {media && (
          <Block className="product-card-media">
            {media}
            {status && <span className="product-card-status">{status}</span>}
          </Block>
        )}
        <Block className="product-card-body">
          <Block className="flex min-w-0 flex-wrap items-start justify-between gap-2">
            <Heading className="min-w-0 font-mono text-sm leading-tight font-semibold wrap-anywhere">{title}</Heading>
            {!media && status}
          </Block>
          {subtitle && <Block className="text-muted-foreground mt-1 block min-w-0 text-xs wrap-anywhere">{subtitle}</Block>}
          {!!fields?.length && (
            <FieldList className="mt-2 grid gap-1 text-xs">
              {fields.map(([label, value]) => (
                <Block key={label} className="flex min-w-0 justify-between gap-2">
                  <Term className="text-muted-foreground max-w-1/2 shrink-0 wrap-anywhere">{label}</Term>
                  <Value className="tabular min-w-0 text-right wrap-anywhere">{value}</Value>
                </Block>
              ))}
            </FieldList>
          )}
        </Block>
      </Block>
      {actions && <Block className={cn("product-card-footer", footerClassName)}>{actions}</Block>}
    </>
  )

  return activation ? (
    <button {...activation} type="button" data-selected={selected} className="product-card focus-visible:ring-ring cursor-pointer focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-wait disabled:opacity-60">{content}</button>
  ) : <article className="product-card" data-selected={selected}>{content}</article>
}

export function ProductCardImage({ image, ...props }: { image?: StyleImage | null; label: string; disabled?: boolean; onPreview?: (url: string) => void }) {
  const candidates = styleImageCandidates(image)
  return <ProductCardPhoto key={JSON.stringify(candidates)} candidates={candidates} {...props} />
}

export function ProductCardImagePlaceholder({ children = "暂无鞋图" }: { children?: ReactNode }) {
  return <span className="text-muted-foreground flex flex-col items-center justify-center gap-1.5 px-1 text-center text-xs">
    <ImageOff className="size-5" aria-hidden="true" />{children}
  </span>
}

function ProductCardPhoto({ candidates, label, disabled, onPreview }: {
  candidates: StyleImageCandidate[]; label: string; disabled?: boolean; onPreview?: (url: string) => void
}) {
  const [index, setIndex] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const candidate = candidates[index]
  if (!candidate) return <ProductCardImagePlaceholder>{candidates.length ? "鞋图加载失败" : "暂无鞋图"}</ProductCardImagePlaceholder>

  const image = <ZoomableImage key={candidate.src} src={candidate.src} previewSrc={candidate.previewUrl}
    alt={onPreview ? "" : label} width={320} height={240} loading="lazy" decoding="async"
    className="block size-full object-contain" onLoad={() => setLoaded(true)}
    onError={() => { setLoaded(false); setIndex((previous) => previous === index ? index + 1 : previous) }} />

  return onPreview ? <button type="button" disabled={disabled || !loaded} aria-label={`放大查看 ${label}`}
    className="focus-visible:ring-ring block min-h-0 min-w-0 cursor-zoom-in focus-visible:ring-2 focus-visible:ring-inset focus-visible:outline-none disabled:cursor-default"
    onClick={() => onPreview(candidate.previewUrl)}>{image}</button> : image
}
