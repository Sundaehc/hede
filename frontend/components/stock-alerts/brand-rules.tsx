import { useState, type ReactNode } from "react"
import {
  ChevronDown,
  CirclePause,
  CircleAlert,
  SlidersHorizontal,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { Input } from "@/components/ui/input"
import { Select } from "@/components/ui/select"
import type {
  BrandRuleValues,
  ReplenishmentItem,
} from "@/lib/stock-replenishment"
import type { PlanFilters, StockPlan } from "@/lib/stock-planning"

function describeRules(brand: string, r: BrandRuleValues) {
  if (brand === "cbanner_mens")
    return [
      [
        "原等级决定能否补单",
        "原 S/A/B 可测算。C–F、清仓店有销售、取消或停产均停补。测试款与资料不全款交采购复核。",
      ],
      [
        "经营等级仅试评",
        `S 要求常规周销 ≥${r.s_sales}、上周总销 ≥${r.s_prev}、原毛利率 ≥${r.s_margin}%。A 要求周销 ≥${r.a_sales}、原毛利率 ≥${r.a_margin}%。另核反季、新品、价格和核心码。`,
      ],
      [
        "到货后最大缺口",
        `默认交期 ${r.lead} 天，原 S 目标 ${r.s_horizon} 天，其他 ${r.horizon} 天，均含交期。${r.minimum} 双起订，每箱 ${r.box} 双。到货前缺货优先催交或调拨。`,
      ],
    ]
  if (brand === "cbanner_womens") {
    const turnover = (key: string) => {
      const [trigger, target, limit] = r[key] as number[]
      return `近 7 天 ≥${r[key + "_sales"]} 双且 ≥${r[key + "_days"]} 天出单。周转 ≤${trigger} 天触发，补至 ${target} 天，上限 ${limit} 天。`
    }
    return [
      ["好卖", turnover("hot")],
      ["一般", turnover("active") + "较差款不追单。"],
      [
        "先整款，后分码",
        `同货号同色 ${r.minimum} 双起订，正价期 ≤${r.stop_days} 天停补。按分码净销预配，须核实齐码销售日。近 3 天日销下降 ≥${r.trend}% 暂缓。`,
      ],
    ]
  }
  if (brand === "eblan") {
    const [rank, sell, days, returns] = r.weights as number[]
    const [s, a, b, c] = r.cutoffs as number[]
    return [
      [
        "四项加权评分",
        `贡献 ${rank}%、净售罄 ${sell}%、可售天数 ${days}%、退货率 ${returns}%。上市前 ${r.test_days} 天标测试 T。退货率高出均值 ${r.return_diff} 个百分点降一级。`,
      ],
      [
        `S ≥${s} · A ≥${a} · B ≥${b}`,
        `C ≥${c}，D <${c}，C/D 停补。近 14 天日均净销 ≥${r.daily}，售罄 ≥${r.min_sell}% 或核心齐码 <${r.core}%，剩余销售期 >${r.stop_days} 天且可售 <${r.cover} 天。`,
      ],
      [
        `交期 ${r.lead} 天 + 安全 ${r.safety} 天`,
        "扣可用和采购在途。春、夏、秋、冬分别至 5/31、8/31、11/30、次年 1/31。核心 36–38 码。",
      ],
    ]
  }
  return []
}

export function BrandRules({
  brand,
  label,
  values,
}: {
  brand: string
  label: string
  values: BrandRuleValues
}) {
  return (
    <section
      aria-label={label + "补单规则"}
      className="space-y-3 rounded-2xl border bg-card p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">{label}分级与补单规则</h2>
        <span className="text-xs text-muted-foreground">
          点货号复核参数与分码 · 仅供试算，不生成采购单
        </span>
      </div>
      <div className="grid gap-4 text-xs leading-5 md:grid-cols-3">
        {describeRules(brand, values).map(([title, body]) => (
          <div key={title}>
            <strong>{title}</strong>
            <p className="mt-1 text-muted-foreground">{body}</p>
          </div>
        ))}
      </div>
    </section>
  )
}

export function SizeAllocation({
  item,
  brand,
}: {
  item: ReplenishmentItem
  brand: string
}) {
  const rows = item.size_details
  const smiley = brand === "smiley"
  const total = rows.reduce((sum, row) => sum + row.suggested_quantity, 0)
  if (!item.suggested_quantity || item.blocked_reason) {
    if (
      smiley &&
      item.suggested_quantity == null &&
      !item.blocked_reason &&
      item.pending_reasons.length
    )
      return <span className="text-muted-foreground">配码待确认</span>
    return <span className="text-muted-foreground">—</span>
  }
  if (
    (!smiley && !item.allocation && !item.preview_allocation) ||
    total !== item.suggested_quantity
  ) {
    return (
      <div className="space-y-1 text-muted-foreground">
        <p className="font-medium text-foreground">配码待确认</p>
        <p>
          {item.pending_reasons.find((reason) =>
            /库存|在仓|尺码|分码|发货|模板|样本|核心码|订单占用/.test(reason)
          ) ?? "请核对分码库存、配比及补量"}
        </p>
      </div>
    )
  }
  const missing =
    brand === "cbanner_mens" ? rows.filter((row) => row.ratio === 0) : []
  const held = rows.filter((row) => row.order_shortage)
  const columns =
    rows.length > 10 ||
    (rows.length > 5 &&
      rows.some((row) => row.name.length > 4 || row.suggested_quantity > 999))
      ? Math.min(5, Math.ceil(rows.length / 2))
      : rows.length
  return (
    <div
      role="group"
      aria-label={item.sku + " 建议配码"}
      className="space-y-1.5 tabular-nums"
    >
      <dl
        className="grid gap-px overflow-hidden rounded-lg border bg-border text-center"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
      >
        {rows.map((row) => (
          <div
            key={row.name}
            className="min-w-0 bg-card"
            title={`${row.name} 码 · 在仓 ${row.available_quantity} 双 · 计入在途 ${row.purchase_in_transit} 双 · 建议补 ${row.suggested_quantity} 双`}
          >
            <dt className="bg-muted/70 py-1 text-[11px] text-muted-foreground">
              {row.name}
            </dt>
            <dd
              className={cn(
                "py-1 font-semibold",
                row.suggested_quantity
                  ? "text-primary"
                  : "font-normal text-muted-foreground"
              )}
            >
              {row.suggested_quantity}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap justify-between gap-1 text-[11px] text-muted-foreground">
        <span>
          {item.allocation_basis ??
            (smiley ? "笑脸固定配比" : "按整款建议量预配")}
        </span>
        <span>合计 {total} 双</span>
      </div>
      {held.length > 0 && (
        <p className="text-[11px] text-muted-foreground">
          已含订单欠货{" "}
          {held
            .map((row) => `${row.name} 码 ${row.order_shortage} 双`)
            .join("、")}
        </p>
      )}
      {missing.length > 0 && (
        <p className="text-[11px] text-muted-foreground">
          {missing.map((row) => row.name).join("、")}{" "}
          码无发货记录，需核对应售尺码
        </p>
      )}
    </div>
  )
}

export function BrandCells({
  item,
  brand,
  open,
}: {
  item: ReplenishmentItem
  brand: string
  open?: () => void
}) {
  return (
    <>
      <td className="px-3 py-3 text-right tabular-nums">
        <p>{item.daily_sales ?? "—"} 双/天</p>
        <p className="mt-1 text-muted-foreground">
          周转 {item.stock_days ?? "—"} 天
        </p>
      </td>
      <td className="px-3 py-3">
        <strong className="text-sm">{item.grade ?? "待核对"}</strong>
        {brand === "cbanner_mens" && (
          <p className="mt-1 text-muted-foreground">
            原 {item.original_grade || "待核"}
          </p>
        )}
      </td>
      <td className="px-3 py-3 leading-5">
        {item.blocked_reason || item.replenishment_reason}
        {!!item.rule_notes?.length && (
          <details className="mt-1 text-muted-foreground">
            <summary className="cursor-pointer text-primary">
              {item.rule_notes[0]}
            </summary>
            {item.rule_notes.slice(1).map((text) => (
              <p key={text}>{text}</p>
            ))}
          </details>
        )}
      </td>
      <td className="px-3 py-3 text-right tabular-nums">
        <strong className="text-sm">
          {item.suggested_quantity == null
            ? "—"
            : item.suggested_quantity.toLocaleString("zh-CN") + " 双"}
        </strong>
        {open && (
          <button
            type="button"
            className="mt-1 block w-full text-right text-primary hover:underline"
            onClick={open}
          >
            复核与配码
          </button>
        )}
      </td>
      <td className="px-3 py-3">
        <SizeAllocation item={item} brand={brand} />
      </td>
      <td className="px-3 py-3 leading-5 text-muted-foreground">
        {item.pending_reasons.length
          ? item.pending_reasons.join("，")
          : item.suggested_quantity
            ? "按品牌规则试算，采购确认后执行"
            : "—"}
      </td>
    </>
  )
}

export function readTrial(form: HTMLFormElement): PlanFilters {
  const values = new FormData(form)
  const options: PlanFilters = {}
  for (const key of [
    "remaining",
    "minimum",
    "lead",
    "box",
    "safety",
    "backlog",
    "daily",
    "sell",
    "horizon",
    "recoverable",
    "factor",
    "margin",
  ] as const) {
    if (values.get(key)) options[key] = Number(values.get(key))
  }
  for (const key of ["core", "template", "style_sku", "avg_check"] as const) {
    if (values.get(key)) options[key] = String(values.get(key))
  }
  for (const key of [
    "exception",
    "verified",
    "gross",
    "regular_style",
    "first",
    "two_weeks_below",
  ] as const) {
    if (values.has(key)) options[key] = true
  }
  return options
}

export const planningField =
  "flex min-w-0 flex-col gap-1.5 text-xs leading-4 font-medium text-muted-foreground [&_input]:min-w-0 [&_input]:font-normal [&_input]:text-foreground [&_input]:tabular-nums [&_select]:min-w-0 [&_select]:truncate [&_select]:font-normal [&_select]:text-foreground @max-[22rem]:[&_:is(input,select)]:px-2 @max-[22rem]:[&_:is(input,select)]:text-[13px]"
const check =
  "flex cursor-pointer items-center gap-2 rounded-md py-1 text-[13px] leading-5 text-foreground/85 transition-colors hover:text-foreground has-checked:font-medium has-checked:text-foreground [&_input]:size-4 [&_input]:shrink-0 [&_input]:cursor-pointer [&_input]:accent-primary [&_input]:focus-visible:outline-2 [&_input]:focus-visible:outline-offset-2 [&_input]:focus-visible:outline-ring"

export function TrialFields({
  brand,
  values,
  sizes,
  children,
}: {
  brand: string
  values?: BrandRuleValues | null
  sizes: string[]
  children: ReactNode
}) {
  const mens = brand === "cbanner_mens"
  const matchesRange = (count: number) =>
    sizes.length === count &&
    Array.from({ length: count }, (_, i) => i).every(
      (i) =>
        sizes.includes(String(240 + 5 * i)) || sizes.includes(String(38 + i))
    )
  const womens = brand === "cbanner_womens"
  const minimum = values?.minimum ?? (mens ? 40 : 60)
  const sHorizon = Number(values?.s_horizon ?? 30)
  const horizon = Number(values?.horizon ?? 21)
  return (
    <fieldset className="min-w-0">
      <legend className="mb-3 flex w-full flex-wrap items-center gap-2 text-sm font-semibold">
        <SlidersHorizontal
          aria-hidden="true"
          className="size-4 text-muted-foreground"
        />
        试算参数
        <span className="text-xs font-normal text-muted-foreground">
          仅本次生效
        </span>
      </legend>
      <div
        className={cn(
          "grid min-w-0 grid-cols-1 items-end gap-3 @max-[22rem]:gap-2.5",
          womens
            ? "@min-[15rem]:grid-cols-2 @min-[46rem]:grid-cols-[1fr_1fr_0.85fr_1.5fr_1.1fr] @max-[46rem]:[&>label:last-child]:col-span-full"
            : mens
              ? "@min-[15rem]:grid-cols-2 @min-[46rem]:grid-cols-4 @min-[48rem]:grid-cols-[1fr_1fr_1.2fr_1fr_1fr]"
              : "@min-[15rem]:grid-cols-2 @min-[46rem]:grid-cols-5 @max-[46rem]:[&>label:last-child]:col-span-full"
        )}
      >
        <label className={planningField}>
          {womens ? "剩余正价天数" : "剩余销售天数"}
          <Input
            type="number"
            name="remaining"
            inputMode="numeric"
            min={0}
            max={730}
            placeholder={mens || womens ? "待确认" : "按季末估算"}
          />
        </label>
        {(mens || womens) && (
          <label className={planningField}>
            同款起订（双）
            <Input
              type="number"
              name="minimum"
              inputMode="numeric"
              min={1}
              max={womens ? 300 : 1000000}
              placeholder={mens ? String(minimum) : `${minimum} 或 100–300`}
            />
          </label>
        )}
        {mens && (
          <>
            <label className={cn(planningField, "@max-[22rem]:col-span-full")}>
              目标期（含交期）
              <Select name="horizon">
                <option value="">
                  S {sHorizon} 天 / 其他 {horizon} 天
                </option>
                <option value={sHorizon}>原 S {sHorizon} 天</option>
                <option value={horizon}>其他 {horizon} 天</option>
              </Select>
            </label>
            {[
              ["lead", "交期（天）", String(values?.lead ?? 15)],
              ["box", "箱规（双）", String(values?.box ?? 1)],
              ["safety", "期末安全量", "0"],
              ["backlog", "额外欠单（不含占用）", "0"],
              ["daily", "核实日销", "近7天参考"],
              ["margin", "原毛利率（%）", "待核实"],
            ].map(([name, label, hint]) => (
              <label key={name} className={planningField}>
                {label}
                <Input
                  type="number"
                  name={name}
                  max={name === "lead" ? 90 : undefined}
                  step={["margin", "daily"].includes(name) ? "any" : 1}
                  min={
                    name === "margin"
                      ? -1000
                      : ["safety", "backlog", "daily"].includes(name)
                        ? 0
                        : 1
                  }
                  placeholder={hint}
                />
              </label>
            ))}
            <label className={planningField}>
              核心码
              <Select name="core">
                <option value="">待核</option>
                <option value="full">至少3码且齐</option>
                <option value="missing">不足3码或缺码</option>
              </Select>
            </label>
            <label className={planningField}>
              周成交均价（缺失时）
              <Select name="avg_check">
                <option value="">待核实</option>
                <option value="low">低于原成本 2 倍</option>
                <option value="safe">达到原成本 2 倍</option>
              </Select>
            </label>
            <label className={cn(planningField, "@max-[22rem]:col-span-full")}>
              同主款参考货号
              <Input
                name="style_sku"
                maxLength={100}
                placeholder="同款样本不足时用"
              />
            </label>
            <label className={planningField}>
              补单配码模板
              <Select name="template">
                <option value="">按实际发货</option>
                {matchesRange(10) ? (
                  <option value="extended">特大码 240–285</option>
                ) : (
                  matchesRange(7) && (
                    <>
                      <option value="standard">标准 38–44</option>
                      <option value="cotton">棉鞋 38–44</option>
                    </>
                  )
                )}
              </Select>
            </label>
          </>
        )}
        {brand === "eblan" && (
          <>
            <label className={planningField}>
              核实净售罄率（%）
              <Input
                type="number"
                min={0}
                max={100}
                step="any"
                name="sell"
                placeholder="按入库量估算"
              />
            </label>
            <label className={planningField}>
              季节或生命周期系数
              <Select name="factor" defaultValue="1">
                {["1", "1.1", "1.2", "0.9", "0.8", "0.7"].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </Select>
            </label>
            <label className={planningField}>
              预计可回流退货（双）
              <Input type="number" min={0} name="recoverable" placeholder="0" />
            </label>
          </>
        )}

        {children}
      </div>
      <div className="mt-2.5 grid items-center gap-x-4 gap-y-0.5 @min-[34rem]:grid-cols-2 @min-[44rem]:flex @min-[44rem]:flex-wrap @min-[44rem]:gap-x-6">
        {mens && (
          <>
            <label className={check}>
              <input type="checkbox" name="gross" />
              输入日销未扣退，按 55% 折算
            </label>
            <label className={check}>
              <input type="checkbox" name="regular_style" />
              已确认非特殊款
            </label>
          </>
        )}
        {brand === "eblan" && (
          <label className={check}>
            <input type="checkbox" name="two_weeks_below" />
            连续两周未达标
          </label>
        )}
        {womens ? (
          <label className={check}>
            <input type="checkbox" name="verified" />
            已核实样本为正常齐码销售日
          </label>
        ) : (
          <label className={check}>
            <input type="checkbox" name="first" />
            {mens ? "温州首单查表" : "品类首单配码"}（需填总量）
          </label>
        )}
        <label className={check}>
          <input type="checkbox" name="exception" />
          {mens
            ? "清仓店有销售或停补"
            : womens
              ? "活动、断码或异常退货影响销量"
              : "下架或核心码无潜力"}
        </label>
      </div>
    </fieldset>
  )
}

export function TrialSummary({ plan }: { plan: StockPlan }) {
  const [expanded, setExpanded] = useState(false)
  const risks =
    plan.size_details?.filter(
      (s) => s.at_risk || s.variance || s.order_shortage
    ) ?? []
  const pending = plan.pending_reasons ?? []
  const notes = plan.rule_notes ?? []
  const blocked = Boolean(plan.blocked_reason)
  const metrics = [
    ["试算补量", plan.recommended_total?.toLocaleString("zh-CN"), "双"],
    ["在仓库存", plan.warehouse_stock?.toLocaleString("zh-CN"), "双"],
    ["日销", plan.daily_sales, "双"],
    ["周转", plan.stock_days, "天"],
  ] as const
  return (
    <div className="mt-3 space-y-2">
      <dl className="grid grid-cols-2 gap-y-1.5 rounded-xl bg-muted/60 py-2.5 tabular-nums @min-[25rem]:grid-cols-4 @min-[25rem]:py-3">
        {metrics.map(([label, value, unit]) => (
          <div
            key={label}
            className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-1 px-2.5 even:border-l @min-[25rem]:block @min-[25rem]:px-3 @min-[25rem]:not-first:border-l @min-[35rem]:px-5"
          >
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="flex flex-wrap items-baseline gap-x-1 text-base leading-6 font-semibold wrap-anywhere @min-[25rem]:mt-1 @min-[25rem]:gap-x-1.5 @min-[25rem]:text-lg @min-[35rem]:text-xl">
              {value ?? "—"}
              {value != null && (
                <span className="text-xs font-normal text-muted-foreground">
                  {unit}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-start gap-x-1.5 gap-y-1.5 text-xs leading-5 @min-[17rem]:gap-x-3 @min-[17rem]:text-[13px]">
        <span className="inline-flex items-center gap-1.5 text-xs leading-5">
          {plan.original_grade && (
            <span className="text-muted-foreground">
              原等级 {plan.original_grade}
            </span>
          )}
          <strong className="rounded-md border bg-card px-2 font-medium">
            {plan.original_grade ? "试评 " : ""}
            {plan.grade || "待核对"}
          </strong>
        </span>
        {blocked ? (
          <div
            role="status"
            className="flex min-w-0 flex-[1_1_12rem] items-start gap-1.5"
          >
            <CirclePause
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-destructive"
            />
            <p className="wrap-anywhere">
              <strong className="mr-2 font-medium text-destructive">
                暂停补单
              </strong>
              {plan.blocked_reason}
            </p>
          </div>
        ) : (
          <span className="min-w-0 flex-[1_1_12rem] wrap-anywhere">
            {plan.replenishment_reason}
          </span>
        )}
        {(notes.length > 0 || plan.grade_end) && (
          <div className="flex flex-wrap items-center gap-x-3 text-xs leading-5 text-muted-foreground">
            {plan.grade_end && <span>销售截至 {plan.grade_end}</span>}
            {notes.length > 0 && (
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
                className="inline-flex cursor-pointer items-center gap-1 rounded font-medium text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              >
                计算依据
                <ChevronDown
                  aria-hidden="true"
                  className={cn(
                    "size-3.5 transition-transform",
                    expanded && "rotate-180"
                  )}
                />
              </button>
            )}
          </div>
        )}
      </div>
      {expanded && notes.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-xs leading-5 wrap-anywhere text-muted-foreground marker:text-muted-foreground/60">
          {notes.map((note, index) => (
            <li key={index}>{note}</li>
          ))}
        </ul>
      )}
      {pending.length > 0 && (
        <div className="flex items-start gap-2 text-xs leading-5">
          <CircleAlert
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          />
          <p className="text-muted-foreground">
            <strong className="mr-2 font-medium text-foreground">待核对</strong>
            {pending.join("。")}
          </p>
        </div>
      )}
      {risks.map((s) => (
        <p key={s.name} className="text-xs leading-5">
          <strong className="mr-2">{s.name} 码</strong>
          {s.order_shortage
            ? `订单欠货 ${s.order_shortage} 双，优先保留该码补量。 `
            : null}
          {s.at_risk &&
            (s.shortage
              ? "预计缺 " + s.shortage + " 双，优先调拨或催交"
              : "刚好覆盖，核对交期")}
          {s.variance ? " 补后与目标相差 " + s.variance + " 双" : null}
        </p>
      ))}
    </div>
  )
}
