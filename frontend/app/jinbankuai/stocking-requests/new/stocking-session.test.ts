import { expect, test } from "vitest"
import { emptyFields, prepareStockingLines, readDraft, reusableRequestId, splitDraft } from "./stocking-session"

const line = { goodsNo: "AB01", quantity: "6", expectedArrival: "2027-01-03" }
const later = { ...line, quantity: "12", expectedArrival: "2027-01-10" }
const other = { ...line, goodsNo: "CD02" }

test("同一货号可以分批申请，旧草稿中的其他货号留到下一份", () => {
  const draft = splitDraft({ ...emptyFields, lines: [line, other, later] })
  expect(draft.lines).toEqual([line, later])
  expect(draft.remaining?.lines).toEqual([other])
  expect(prepareStockingLines(draft.lines)).toEqual([
    { goods_no: "AB01", quantity: 6, expected_arrival_date: "2027-01-03" },
    { goods_no: "AB01", quantity: 12, expected_arrival_date: "2027-01-10" },
  ])
  expect(prepareStockingLines([line, other])).toMatch(/一个货号/)
  sessionStorage.setItem("batch", JSON.stringify(draft))
  expect(readDraft("batch", "owner")).toEqual(draft)
  sessionStorage.removeItem("batch")
})

test("仅同一申请人和完全相同的批次复用待核对编号", () => {
  const body = { ...emptyFields, expected_applicant_open_id: "owner", request_id: "request",
    lines: [{ goods_no: "AB01", quantity: 6, expected_arrival_date: "2027-01-03" }] }
  expect(reusableRequestId(body, body)).toBe("request")
  expect(reusableRequestId({ ...body, expected_applicant_open_id: "other" }, body)).toBeUndefined()
  expect(reusableRequestId({ ...body, lines: [{ ...body.lines[0], quantity: 7 }] }, body)).toBeUndefined()
})
