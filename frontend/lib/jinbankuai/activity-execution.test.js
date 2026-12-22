import assert from "node:assert/strict"
import { test } from "vitest"
import { executionDetails, executionLabels } from "./activity-execution"

test("执行方式使用后端分类，人工仅显示有依据的姓名", () => {
  assert.deepEqual(executionLabels, {
    manual: "人工操作", automatic: "系统自动", history: "历史同步", unknown: "未知",
  })
  const row = { execution_type: "manual", operator_name: " 测试甲 ", operator_open_id: "ou_test", source: "系统记录" }
  assert.equal(executionDetails(row).actor, "操作人 测试甲")
  for (const value of ["", null, "ou_test", "ou_other", "dev_test:测试甲", "system:example"]) {
    assert.equal(executionDetails({ ...row, operator_name: value }).actor, "操作人未记录")
  }
})

test("自动办理只标注明确的触发人并保留执行依据，避免重复动作或来源", () => {
  const row = { execution_type: "automatic", operator_name: "旧姓名", trigger_name: "测试乙",
    source: "系统记录", label: "推进节点", execution_basis: "前序小环节全部完成" }
  assert.deepEqual(executionDetails(row), { type: "automatic", actor: "触发人 测试乙", basis: row.execution_basis })
  for (const value of [undefined, null, "ou_test", "system:example"]) {
    assert.equal(executionDetails({ ...row, trigger_name: value }).actor, null)
  }
  for (const value of [row.source, row.label, null, "  "]) {
    assert.equal(executionDetails({ ...row, execution_basis: value }).basis, null)
  }
})

test("历史记录不把原负责人列作执行人，缺少可靠分类时显示未知", () => {
  const row = { operator_name: "原负责人", operator_open_id: "system:batch", source: "飞书历史" }
  assert.deepEqual(executionDetails({ ...row, execution_type: "history" }), { type: "history", actor: null, basis: null })
  for (const value of ["unknown", undefined, null, "other", "constructor"]) {
    assert.deepEqual(executionDetails({ ...row, execution_type: value }), { type: "unknown", actor: null, basis: null })
  }
})
