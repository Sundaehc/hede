"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Check, Info } from "lucide-react"
import { OwnerBadge } from "@/components/jinbankuai/owner-badges"
import { PickingDecisionSummary } from "@/components/jinbankuai/picking-decision-summary"
import { Badge } from "@/components/jinbankuai/ui/badge"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import {
  ApiError,
  FEISHU_LOGIN_URL,
  decideBuyerSource,
  getBuyerSource,
  getCurrentUser,
  getPickingRequest,
  getStyle,
} from "@/lib/jinbankuai/api"
import {
  hasCurrentPickingDecision,
  pickingUnavailableReason,
  rememberPickingDecision,
  samePickingDecisionTime,
} from "@/lib/jinbankuai/buyer-picking"
import {
  newPickingRequestId,
  type PendingPickingWrite,
  type PickingSourceReference,
} from "@/lib/jinbankuai/picking-pending"
import { show } from "@/lib/jinbankuai/fields"
import { assertStyleDetail } from "@/lib/jinbankuai/style-detail"
import type {
  BuyerSourceDetail,
  CurrentUser,
  PickingDecisionResult,
} from "@/lib/jinbankuai/types"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"

function PickingActor({
  onChange,
  locked,
}: {
  onChange: (user: CurrentUser | null) => void
  locked: boolean
}) {
  const load = useCallback(async (signal: AbortSignal) => {
    try {
      return await getCurrentUser({ signal })
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null
      throw error
    }
  }, [])
  const { result, refresh } = useReadResult(load)
  useEffect(() => {
    onChange(result.status === "success" ? result.data : null)
  }, [result, onChange])
  return (
    <div className="border-border flex flex-wrap items-center gap-2 border-b pb-4 text-sm">
      <span className="text-muted-foreground">操作账号</span>
      {result.status === "loading" ? (
        <span role="status">正在检查账号…</span>
      ) : result.status === "error" ? (
        <>
          <span role="alert" className="text-danger">
            账号状态暂不可用
          </span>
          <Button variant="outline" disabled={locked} onClick={refresh}>
            重新检查
          </Button>
        </>
      ) : result.data ? (
        <>
          <OwnerBadge
            name={result.data.name.trim() || "飞书用户"}
            avatarUrl={result.data.avatar_url}
          />
          <span className="text-muted-foreground text-xs">
            同意后以此飞书账号记录完成人，完成时间由系统记录
          </span>
        </>
      ) : (
        <>
          <Badge variant="outline">未登录</Badge>
          <span className="text-muted-foreground text-xs">
            可以浏览资料，同意选款需先登录飞书
          </span>
          {!locked && (
            <a href={FEISHU_LOGIN_URL} className="underline underline-offset-4">
              使用飞书登录
            </a>
          )}
        </>
      )}
      {result.status === "success" && result.data && !locked && (
        <Button variant="ghost" onClick={refresh}>
          重新检查账号
        </Button>
      )}
    </div>
  )
}

type Stage =
  | "loading"
  | "ready"
  | "blocked"
  | "error"
  | "submitting"
  | "uncertain"
  | "saved"
  | "already"
type Entry = {
  source: PickingSourceReference
  detail?: BuyerSourceDetail
  stage: Stage
  message?: string
  pending?: PendingPickingWrite
  response?: PickingDecisionResult
}

function assertSource(
  detail: BuyerSourceDetail,
  snapshot: PickingSourceReference,
) {
  if (
    detail.source_record_uuid !== snapshot.source_record_uuid ||
    detail.source_key !== snapshot.source_key
  )
    throw new ApiError("返回的来源与当前资料不一致，请刷新后重新核对", 409)
  if (
    detail.source_revision !== snapshot.source_revision ||
    detail.permanent_style_id !== snapshot.permanent_style_id
  )
    throw new ApiError("资料版本或身份号已变化，请刷新后重新核对", 409)
  if (!Array.isArray(detail.media))
    throw new ApiError("资料图片数据不完整，请刷新后重新核对", 502)
}

function knownRejection(error: unknown) {
  return (
    error instanceof ApiError &&
    [400, 401, 403, 404, 409, 422, 429].includes(error.status)
  )
}

/** 每条独立提交；未知写入结果只回读，保留稳定 request_id，绝不重发 POST。 */
export function BuyerPickingReview({
  sources,
  pendingWrites,
  recoveryOnly = false,
  approvalRemark,
  onClose,
  onInspect,
  onPending,
  onSaved,
}: {
  sources: PickingSourceReference[]
  pendingWrites: PendingPickingWrite[]
  recoveryOnly?: boolean
  approvalRemark?: string | null
  onClose: () => void
  onInspect: (uuid: string) => void
  onPending: (pending: PendingPickingWrite, remove?: boolean) => void
  onSaved: (sources: BuyerSourceDetail[]) => Promise<void>
}) {
  const [entries, setEntries] = useState<Entry[]>(() =>
    sources.map((source) => {
      const pending = pendingWrites.find(
        (item) => item.source_record_uuid === source.source_record_uuid,
      )
      return {
        source,
        stage: pending ? "uncertain" : "loading",
        pending,
        message: pending
          ? "有待核对的提交结果，请先回读核对，不能重复同意"
          : undefined,
      }
    }),
  )
  const entriesRef = useRef(entries)
  const [actor, setActor] = useState<CurrentUser | null>(null)
  const [accountError, setAccountError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [attempted, setAttempted] = useState(recoveryOnly || pendingWrites.length > 0)
  const submitting = useRef(false)
  const mounted = useRef(true)
  const patch = useCallback((index: number, value: Partial<Entry>) => {
    const next = entriesRef.current.map((item, position) =>
      index === position ? { ...item, ...value } : item,
    )
    entriesRef.current = next
    if (mounted.current) setEntries(next)
  }, [])

  useEffect(() => {
    mounted.current = true
    const controller = new AbortController()
    void Promise.all(
      sources.map(async (snapshot, index) => {
        if (entriesRef.current[index].pending) return
        try {
          const detail = await getBuyerSource(snapshot.source_record_uuid, {
            signal: controller.signal,
          })
          if (controller.signal.aborted) return
          assertSource(detail, snapshot)
          const decision = rememberPickingDecision(
            snapshot.decision ?? undefined,
            detail.decision,
          )
          if (decision && !detail.decision) {
            patch(index, {
              detail,
              stage: "blocked",
              message: "本次未返回先前的同意结论，请刷新后重新核对",
            })
            return
          }
          const reason =
            pickingUnavailableReason(detail) ??
            (detail.media.some((media) => media.is_current === true)
              ? null
              : "当前版本没有图片，请先核实")
          patch(index, {
            detail,
            stage: hasCurrentPickingDecision(detail)
              ? "already"
              : reason
                ? "blocked"
                : "ready",
            message: hasCurrentPickingDecision(detail)
              ? undefined
              : (reason ?? undefined),
          })
        } catch (error) {
          if (!controller.signal.aborted)
            patch(index, {
              stage: "error",
              message:
                error instanceof Error
                  ? error.message
                  : "资料读取失败，请重新核对",
            })
        }
      }),
    )
    return () => {
      mounted.current = false
      controller.abort()
    }
  }, [sources, patch])

  const uncertain = entries.some((entry) => entry.stage === "uncertain")
  const locked = busy || uncertain || listError !== null
  useEffect(() => {
    if (!locked) return
    const preventLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", preventLeave)
    return () => window.removeEventListener("beforeunload", preventLeave)
  }, [locked])

  async function syncList() {
    const saved = entriesRef.current.flatMap((entry) =>
      (entry.stage === "saved" || entry.stage === "already") && entry.detail
        ? [entry.detail]
        : [],
    )
    if (saved.length === 0) return
    try {
      await onSaved(saved)
      for (let index = 0; index < entriesRef.current.length; index++) {
        const entry = entriesRef.current[index]
        if (
          (entry.stage === "saved" || entry.stage === "already") &&
          entry.pending
        ) {
          onPending(entry.pending, true)
          patch(index, { pending: undefined })
        }
      }
      setListError(null)
    } catch {
      setListError("结论已回读，但列表刷新失败，请回读核对，不能重复提交")
    }
  }

  async function reconcile(index: number) {
    const entry = entriesRef.current[index]
    try {
      if (!entry.pending) throw new Error("缺少待核对请求，请联系管理员核实")
      const recorded = await getPickingRequest(entry.pending.body.request_id)
      const decision = recorded.decision
      if (
        recorded.request_id !== entry.pending.body.request_id ||
        recorded.source_key !== entry.pending.source_key ||
        recorded.status !== "done" ||
        decision?.decision !== "accept" ||
        decision.source_revision !== entry.pending.body.expected_revision ||
        decision.permanent_style_id !== entry.pending.body.expected_permanent_style_id
      )
        throw new Error("请求记录与原提交不一致，请联系管理员核对")

      const detail = await getBuyerSource(entry.source.source_record_uuid)
      const revised = detail.source_key === entry.source.source_key &&
        detail.source_record_uuid === entry.source.source_record_uuid &&
        detail.source_revision > decision.source_revision
      if (!revised) {
        assertSource(detail, entry.source)
        if (
          !hasCurrentPickingDecision(detail) ||
          !samePickingDecisionTime(decision.decided_at, detail.decision?.decided_at) ||
          decision.actor?.type !== detail.decision?.actor.type ||
          decision.actor?.open_id !== detail.decision?.actor.open_id ||
          (decision.remark ?? null) !== (detail.decision?.remark ?? null)
        )
          throw new Error("请求记录与来源结论不一致，请联系管理员核对")
        if (detail.decision?.style_no) {
          const style = await getStyle(detail.decision.style_no)
          assertStyleDetail(style, detail.decision.style_no)
        }
      }
      patch(index, {
        detail,
        stage: "saved",
        message: revised ? `已核对版本 ${decision.source_revision} 的同意记录，请重新查看当前资料。` : undefined,
      })
    } catch (error) {
      patch(index, {
        stage: "uncertain",
        message:
          error instanceof Error
            ? error.message
            : "回读失败，请继续核对，暂勿重发",
      })
    }
  }

  async function submit() {
    if (
      submitting.current ||
      recoveryOnly ||
      attempted ||
      !actor ||
      accountError ||
      entries.some((entry) => !["ready", "already"].includes(entry.stage))
    )
      return
    submitting.current = true
    setBusy(true)
    setAccountError(null)
    // 预览账号不作审计依据；写前再次核对 session，防止跨标签页登出/换号。
    try {
      const current = await getCurrentUser()
      if (!current.open_id || current.open_id !== actor.open_id)
        throw new Error("飞书账号已变化，请重新打开核对窗口后再同意")
      if (current.picking_role !== undefined && current.picking_role !== "product_group")
        throw new Error("当前账号没有商品组选款权限")
    } catch (error) {
      setAccountError(
        error instanceof ApiError && error.status === 401
          ? "飞书登录已失效，请登录后重新核对；本次未提交"
          : error instanceof Error
            ? error.message
            : "飞书账号核对失败，本次未提交",
      )
      submitting.current = false
      setBusy(false)
      return
    }
    setAttempted(true)
    for (let index = 0; index < entriesRef.current.length; index++) {
      const entry = entriesRef.current[index]
      if (entry.stage !== "ready") continue
      let detail: BuyerSourceDetail
      try {
        const current = await getCurrentUser()
        if (!current.open_id || current.open_id !== actor.open_id)
          throw new Error("飞书账号已变化，请重新登录并核对；剩余资料未提交")
        if (current.picking_role !== undefined && current.picking_role !== "product_group")
          throw new Error("当前账号没有商品组选款权限")
        detail = await getBuyerSource(entry.source.source_record_uuid)
        assertSource(detail, entry.source)
        if (hasCurrentPickingDecision(detail)) {
          patch(index, { detail, stage: "already", message: undefined })
          continue
        }
        if (entry.detail?.decision && !detail.decision)
          throw new Error("未返回已有结论，请刷新后重新核对")
        const reason = pickingUnavailableReason(detail)
        if (reason) throw new Error(reason)
        if (!detail.media.some((media) => media.is_current === true))
          throw new Error("当前版本没有图片，请先核实")
      } catch (error) {
        patch(index, {
          stage: "blocked",
          message:
            error instanceof Error
              ? error.message
              : "写前核对失败，请刷新后重新核对",
        })
        // 写前检查失败即停止本轮，避免会话失效后继续逐条提交。
        break
      }
      let pending: PendingPickingWrite
      try {
        if (!detail.permanent_style_id) throw new Error("缺少永久身份号")
        pending = {
          source_key: detail.source_key,
          source_record_uuid: detail.source_record_uuid,
          body: {
            decision: "accept",
            expected_revision: detail.source_revision,
            expected_permanent_style_id: detail.permanent_style_id,
            request_id: newPickingRequestId(),
          },
        }
        onPending(pending)
      } catch {
        patch(index, {
          stage: "error",
          message:
            "无法保存待核对请求，本次尚未提交，请检查浏览器存储权限后重新核对",
        })
        continue
      }
      patch(index, { stage: "submitting", pending, detail, message: undefined })
      let response: PickingDecisionResult
      try {
        response = await decideBuyerSource(
          pending.source_record_uuid,
          { ...pending.body, remark: approvalRemark },
        )
      } catch (error) {
        if (knownRejection(error)) {
          try {
            onPending(pending, true)
          } catch {
            patch(index, {
              stage: "uncertain",
              message: "拒绝结果的待核对记录未能清理，请联系管理员核对",
            })
            break
          }
          const message =
            error instanceof ApiError && error.status === 409
              ? "刷新后重新核对"
              : error instanceof Error
                ? error.message
                : "同意未成功"
          patch(index, { stage: "error", pending: undefined, message })
          if (error instanceof ApiError && [401, 403].includes(error.status)) {
            for (let rest = index + 1; rest < entriesRef.current.length; rest++)
              if (entriesRef.current[rest].stage === "ready")
                patch(rest, {
                  stage: "blocked",
                  message: "本轮已停止提交，请处理登录或写入权限后重新核对",
                })
            break
          }
          continue
        }
        patch(index, {
          stage: "uncertain",
          message: "提交结果待核实，正在回读；不会自动重发",
        })
        await reconcile(index)
        if (entriesRef.current[index].stage === "uncertain") break
        continue
      }
      if (
        response?.source_key !== pending.source_key ||
        response.decision?.decision !== "accept" ||
        response.decision.source_revision !== pending.body.expected_revision ||
        response.decision.permanent_style_id !==
          pending.body.expected_permanent_style_id ||
        !response.decision.actor ||
        typeof response.decision.actor.type !== "string" ||
        !response.decision.decided_at ||
        // 幂等命中必须展示原完成人，不能改记为当前登录人。
        (response.created &&
          (response.decision.actor.type !== "feishu" ||
            response.decision.actor.open_id !== actor.open_id ||
            (approvalRemark !== undefined && (response.decision.remark ?? null) !== approvalRemark)))
      ) {
        patch(index, {
          stage: "uncertain",
          message: "提交返回的来源、身份或完成记录不一致，请联系后端核对，不要重发",
        })
        break
      }
      patch(index, { response, stage: "uncertain" })
      await reconcile(index)
      if (entriesRef.current[index].stage === "uncertain") break
    }
    await syncList()
    submitting.current = false
    setBusy(false)
  }

  async function review() {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    for (let index = 0; index < entriesRef.current.length; index++) {
      if (entriesRef.current[index].stage === "uncertain")
        await reconcile(index)
    }
    await syncList()
    submitting.current = false
    setBusy(false)
  }

  function close() {
    if (locked || submitting.current) return
    onClose()
  }

  const ready = entries.filter((entry) => entry.stage === "ready").length
  const saved = entries.filter((entry) => entry.stage === "saved").length
  const already = entries.filter((entry) => entry.stage === "already").length
  const failed = entries.filter((entry) =>
    ["error", "blocked"].includes(entry.stage),
  ).length
  const canSubmit =
    !attempted &&
    Boolean(actor?.open_id) &&
    !accountError &&
    ready > 0 &&
    entries.every((entry) => ["ready", "already"].includes(entry.stage))

  return (
    <ConfirmationDialog open title="核对选款" busy={locked} onClose={close}>
      <div className="space-y-5">
        <PickingActor onChange={setActor} locked={busy || attempted} />
        {accountError && (
          <p role="alert" className="text-danger text-sm">
            {accountError}。请关闭窗口后重新核对。
          </p>
        )}
        <p className="text-sm leading-relaxed">
          同意后记录「商品组选款通过」，沿用原永久身份号；仍在选款阶段的款进入后续流程。尚无正式款号时以“未建档”显示，款号在建档时填写。
        </p>
        {approvalRemark && (
          <dl className="space-y-1 text-sm">
            <dt className="text-muted-foreground">商品组备注</dt>
            <dd className="break-words whitespace-pre-wrap">{approvalRemark}</dd>
          </dl>
        )}
        <p role="status" className="text-muted-foreground text-xs">
          {attempted
            ? `本次已确认 ${saved} 条 · 原已同意 ${already} 条 · 未提交或被拒绝 ${failed} 条 · 待核实 ${entries.filter((entry) => entry.stage === "uncertain").length} 条 · 尚未提交 ${ready} 条`
            : `待同意 ${ready} 条 · 已同意 ${already} 条`}
        </p>
        <ul
          className="border-border max-h-80 divide-y overflow-y-auto rounded-lg border"
          aria-label="勾选资料核对"
        >
          {entries.map((entry) => {
            const source = entry.detail
            const decision = rememberPickingDecision(
              entry.source.decision ?? undefined,
              source?.decision,
            )
            return (
              <li
                key={entry.source.source_record_uuid}
                className="space-y-2 px-3 py-3 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {source
                      ? `买手 ${show(source.buyer_label)}`
                      : `来源 ${entry.source.source_record_uuid.slice(0, 8)}`}
                  </span>
                  <Button
                    variant="ghost"
                    className="min-h-8 px-2 text-xs"
                    disabled={locked || attempted}
                    onClick={() => onInspect(entry.source.source_record_uuid)}
                  >
                    核对图文
                  </Button>
                </div>
                {source && (
                  <p className="line-clamp-2 break-words whitespace-pre-wrap">
                    {show(source.remark)}
                  </p>
                )}
                {source && (
                  <p className="text-muted-foreground text-xs">
                    版本 {source.source_revision} · 当前图片{" "}
                    {
                      source.media.filter((media) => media.is_current === true)
                        .length
                    }{" "}
                    张
                  </p>
                )}
                {source && decision && (
                  <PickingDecisionSummary
                    source={source}
                    known={decision}
                  />
                )}
                {entry.stage === "loading" && (
                  <p role="status" className="text-muted-foreground text-xs">
                    正在读取资料…
                  </p>
                )}
                {entry.stage === "submitting" && (
                  <p role="status" className="text-muted-foreground text-xs">
                    正在提交…
                  </p>
                )}
                {entry.stage === "saved" && (
                  <p className="text-success text-xs">已回读确认同意记录</p>
                )}
                {entry.stage === "saved" && entry.response?.node_result && (
                  <p className="text-muted-foreground text-xs">
                    {entry.response.node_result.status === "recorded"
                      ? "结论已保存，待关联正式款号"
                      : entry.response.node_result.status === "done"
                        ? "商品组选款已通过，节点状态已回读"
                        : "同意已保存，节点状态请查看商品进度"}
                  </p>
                )}
                {entry.message && (
                  <p role={entry.stage === "saved" ? "status" : "alert"}
                    className={entry.stage === "saved" ? "text-muted-foreground text-xs" : "text-danger text-xs"}>
                    {entry.message}
                  </p>
                )}
                {entry.pending && (
                  <p className="text-muted-foreground text-xs break-all">
                    待核对请求 {entry.pending.body.request_id}
                  </p>
                )}
              </li>
            )
          })}
        </ul>
        {listError && (
          <p role="alert" className="text-danger text-sm">
            {listError}
          </p>
        )}
        {uncertain && (
          <p className="bg-muted text-muted-foreground flex items-start gap-2 rounded-lg px-3 py-3 text-sm leading-relaxed">
            <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>
              结果未明时只能回读核对，不会再次提交。刷新页面后也会保留待核对请求。
            </span>
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={locked} onClick={close}>
            {attempted ? "完成核对" : "继续核对"}
          </Button>
          {(uncertain || listError) && (
            <Button disabled={busy} onClick={() => void review()}>
              {busy ? "正在核对…" : "回读核对"}
            </Button>
          )}
          {!attempted && (
            <Button disabled={!canSubmit || busy} onClick={() => void submit()}>
              <Check aria-hidden="true" className="size-4" />
              同意选款（{ready} 条）
            </Button>
          )}
        </div>
      </div>
    </ConfirmationDialog>
  )
}
