import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import type { PickingCompletion, PickingDecision } from "@/lib/jinbankuai/types"
import { OwnerBadge } from "./owner-badges"

/** 完成记录只读服务端实际记录，不从负责人或当前登录账号代填。 */
export function PickingCompletionRecord({
  decision,
  completion,
  showTime = true,
}: ({ decision: PickingDecision; completion?: never } | {
  decision?: never
  completion: PickingCompletion
}) & { showTime?: boolean }) {
  const anonymous = decision
    ? decision.actor.type === "anonymous"
    : completion.actor.id_type === "anonymous"
  const name = anonymous
    ? "匿名"
    : (decision ? decision.actor.name : completion.actor.name)?.trim()
  const avatar = completion?.actor.avatar_url
  const time = decision ? decision.decided_at : completion.decided_at
  return (
    <dl className="grid min-w-0 gap-2 text-xs" aria-label="选款完成记录">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">完成人</dt>
        <dd className="min-w-0">
          {name ? <OwnerBadge name={name} avatarUrl={avatar} /> : "未记录"}
        </dd>
      </div>
      {showTime && <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">完成时间</dt>
        <dd className="tabular">
          {time ? <time dateTime={time}>{showRecordTime(time)}</time> : "未记录"}
        </dd>
      </div>}
      {anonymous && (
        <div>
          <dt className="sr-only">记录说明</dt>
          <dd className="text-muted-foreground">
            历史匿名记录，之后登录不会改记为本人
          </dd>
        </div>
      )}
    </dl>
  )
}
