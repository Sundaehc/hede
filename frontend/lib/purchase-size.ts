export const MILLIMETER_TO_EU_SIZE: Record<string, string> = {
  "220": "34",
  "225": "35",
  "230": "36",
  "235": "37",
  "240": "38",
  "245": "39",
  "250": "40",
  "255": "41",
  "260": "42",
  "265": "43",
  "270": "44",
  "275": "45",
  "280": "46",
  "285": "47",
}
export const EU_TO_MILLIMETER_SIZE = Object.fromEntries(
  Object.entries(MILLIMETER_TO_EU_SIZE).map(([millimeter, eu]) => [eu, millimeter]),
) as Record<string, string>

/** Match the purchase detail size columns, including paired sizes such as 35-36. */
export function formatPurchaseSize(size: string, format: string) {
  if (format !== "EUR" && format !== "CHN") return size
  const parts = size.trim().split(/\s*[-–—~～/]\s*/)
  if (parts.length > 2 || parts.some((part) => !/^\d{2,3}$/.test(part))) return ""
  const converted = parts.map((part) => {
    if (format === "EUR") return MILLIMETER_TO_EU_SIZE[part] ?? (EU_TO_MILLIMETER_SIZE[part] && part)
    return EU_TO_MILLIMETER_SIZE[part] ?? (MILLIMETER_TO_EU_SIZE[part] && part)
  })
  return converted.every(Boolean) ? converted.join("-") : ""
}
