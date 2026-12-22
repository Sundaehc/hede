// 只用于校验和核对。传给服务端的申请时间始终使用接口原文。
export function stockingMicros(value: unknown): bigint | null {
  if (typeof value !== "string") return null
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value)
  if (!match || value.startsWith("0000")) return null
  const [, local, fraction = "", zone] = match

  // Date 只处理整秒。按原日历字段回查，拒绝 2 月 30 日、24 时等自动进位的输入。
  const wallTime = new Date(`${local}Z`)
  if (!Number.isFinite(wallTime.getTime()) || wallTime.toISOString().slice(0, 19) !== local) return null
  const offsetMinutes = zone === "Z" ? 0 :
    (zone[0] === "+" ? 1 : -1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4)))
  return BigInt(wallTime.getTime() - offsetMinutes * 60_000) * BigInt(1000) + BigInt(fraction.padEnd(6, "0"))
}

export function isStockingTime(value: unknown): value is string {
  return stockingMicros(value) !== null
}

export function sameStockingTime(left: unknown, right: unknown): boolean {
  const time = stockingMicros(left)
  return time !== null && time === stockingMicros(right)
}
