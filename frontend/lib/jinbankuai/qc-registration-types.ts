import type { FeishuOwner, PageData, StyleImage } from "./types"

export type QcRegistrationSort =
  "procurement_completed_at_asc" | "procurement_completed_at_desc"

export type QcRegistrationStatus = "pending" | "assigned"

export interface QcRegistrationQuery {
  page?: number
  page_size?: number
  style_no?: string
  permanent_style_id?: string
  sort?: QcRegistrationSort
  registration_status?: QcRegistrationStatus
}

export interface QcPersonQuery {
  page?: number
  page_size?: number
  q?: string
}

export interface QcDepartment {
  id: string
  name: string | null
}

export interface QcPerson extends FeishuOwner {
  id: string
  id_type: "open_id"
  job_title?: string | null
  status: number | null
  primary_department_id: string | null
  departments: QcDepartment[]
  contact_synced_at: string | null
}

export interface QcPersonnelScope {
  status: "available" | "unavailable" | "ambiguous" | "invalid_configuration"
  source: "configured_departments" | "unique_qc_department"
  departments: QcDepartment[]
  employment_status: 1
  include_descendants: false
  assignee_count: 1
  factory_default: null
  eligible_person_count: number
}

export interface QcPersonPage extends PageData<QcPerson> {
  scope: QcPersonnelScope
}

/** Older node facts can have just the operator ID and name. */
export type QcActor = Partial<FeishuOwner>

export interface QcNodeState {
  status: string
  revision: number | null
  entered_at: string | null
  completed_at: string | null
  actor: QcActor | null
}

export interface QcRegistrationItem {
  image?: StyleImage | null
  permanent_style_id: string | null
  style_no: string
  brand_code: string
  factory: string | null
  factory_no: string | null
  current_node: string | null
  flow_status: string | null
  workflow_version: number
  migration_required: boolean
  procurement: QcNodeState
  registration: QcNodeState
  assignment_scope: "style"
  valid_purchase_detail_count: number
  is_candidate: boolean
  can_assign: boolean
  unavailable_reasons: string[]
  assigned_person: QcPerson | null
}

export interface QcRegistrationPage extends PageData<QcRegistrationItem> {
  sort: QcRegistrationSort
  history_policy: "independent_v2_facts_only"
}

export interface QcPurchaseContext {
  token: string
  detail_count: number
  valid_detail_count: number
  order_count: number
  valid_order_count: number
  suppliers: string[]
  assignment_scope: "style"
}

export interface QcAssignmentHistory {
  request_id: string
  revision: number
  actor: QcActor | null
  occurred_at: string
  qc?: QcPerson | null
  payload: {
    evidence?: string
    correction?: { reason: string; before: { qc?: QcPerson | null } }
  }
}

export interface QcRegistrationDetail extends QcRegistrationItem {
  can_correct?: boolean
  purchase_context: QcPurchaseContext
  personnel_scope: QcPersonnelScope
  history: QcAssignmentHistory[]
}

export interface QcAssignRequest {
  request_id: string
  expected_revision: number
  expected_purchase_token: string
  qc_open_id: string
  evidence: string
  correction_reason?: string
}

export interface QcAssignmentResult {
  request_id: string
  style_no: string
  permanent_style_id: string
  event_type: "qc_assigned"
  node: "登记QC"
  status: "passed"
  revision: number
  occurred_at: string
  actor: QcActor
  current_node: string | null
  replayed: boolean
  evidence: string
  correction_reason?: string
  qc: QcPerson
  purchase_context: QcPurchaseContext
}
