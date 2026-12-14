import type { StyleListQuery } from "./types"
import { normalizeNodeName, STYLE_PROGRESS_NODE_OPTIONS } from "./fields"

interface StylesPageState {
  query: StyleListQuery
  draft: StyleListQuery
  scrollY: number
  mode: "table" | "cards"
  tableScrollTop?: number
  tableScrollLeft?: number
}

// Browser memory only: navigation keeps filters; a full refresh starts fresh.
let state: StylesPageState | undefined

function restoreQuery(query: StyleListQuery): StyleListQuery {
  const node = query.node ? normalizeNodeName(query.node) : undefined
  if (query.node && !STYLE_PROGRESS_NODE_OPTIONS.some((option) => option.value === node)) {
    return { ...query, node: undefined, page: 1 }
  }
  return { ...query, node }
}

export function readStylesPageState(): StylesPageState | undefined {
  if (typeof window === "undefined" || !state) return undefined
  return {
    query: restoreQuery(state.query),
    draft: restoreQuery(state.draft),
    scrollY: state.scrollY,
    mode: state.mode,
    tableScrollTop: state.tableScrollTop,
    tableScrollLeft: state.tableScrollLeft,
  }
}

export function saveStylesPageState(next: StylesPageState): void {
  if (typeof window === "undefined") return
  state = {
    query: { ...next.query },
    draft: { ...next.draft },
    scrollY: next.scrollY,
    mode: next.mode,
    tableScrollTop: next.tableScrollTop ?? state?.tableScrollTop,
    tableScrollLeft: next.tableScrollLeft ?? state?.tableScrollLeft,
  }
}
