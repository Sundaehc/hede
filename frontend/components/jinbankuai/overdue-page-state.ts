import type { FlowStatus, StyleWorkflowVersion } from "@/lib/jinbankuai/types"
import type { StyleListMode } from "./style-list-view"
import { normalizeNodeName } from "@/lib/jinbankuai/fields"

export interface OverdueFilters {
  styleNo: string
  node: string
  owner: string
  status: FlowStatus | ""
}

export interface OverdueQuery extends OverdueFilters {
  workflowVersion: StyleWorkflowVersion
  page: number
}

interface OverduePageState {
  mode: StyleListMode
  query: OverdueQuery
  draft: OverdueFilters
  scrollY: number
}

// Navigation memory only; refreshing the page clears the saved conditions.
let state: OverduePageState | undefined

export function readOverduePageState(): OverduePageState | undefined {
  if (typeof window === "undefined" || !state) return undefined
  return {
    query: { ...state.query, node: normalizeNodeName(state.query.node) },
    draft: { ...state.draft, node: normalizeNodeName(state.draft.node) },
    mode: state.mode,
    scrollY: state.scrollY,
  }
}

export function saveOverduePageState(next: OverduePageState): void {
  if (typeof window === "undefined") return
  state = {
    query: { ...next.query },
    draft: { ...next.draft },
    mode: next.mode,
    scrollY: next.scrollY,
  }
}
