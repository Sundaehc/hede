import type { PageData } from "./types"

export interface SupplierOption {
  id: string
  name: string
  factory_code: string | null
}

export type SupplierOptionsPage = PageData<SupplierOption>
