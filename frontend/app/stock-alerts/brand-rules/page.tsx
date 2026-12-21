import { BrandRulesPage } from "@/components/stock-alerts/brand-rules-page"

export default async function BrandRulesRoute({
  searchParams,
}: {
  searchParams: Promise<{ brand?: string }>
}) {
  const { brand } = await searchParams
  return <BrandRulesPage key={brand} initialBrand={brand} />
}
