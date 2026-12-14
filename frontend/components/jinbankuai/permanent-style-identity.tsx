/** 只展示后端已有的永久身份，不用款号、来源编号或前端随机数补造。 */
export function PermanentStyleIdentity({
  value,
  compact = false,
}: {
  value?: string | null
  compact?: boolean
}) {
  if (!value)
    return (
      <span className="text-muted-foreground block text-xs">永久身份号待关联</span>
    )
  return (
    <span
      className={`text-muted-foreground block min-w-0 text-xs break-all ${compact ? "md:max-w-64 md:truncate" : ""}`}
      title={`永久身份号：${value}`}
      aria-label={`永久身份号：${value}`}
    >
      UUID <span className="font-mono select-text">{value}</span>
    </span>
  )
}
