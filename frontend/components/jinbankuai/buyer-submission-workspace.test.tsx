import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import { BuyerSubmissionWorkspace } from "./buyer-submission-workspace"
import { submittedBuyerAssetUrl } from "@/lib/jinbankuai/buyer-media"
import type { BuyerSubmissionDraft } from "@/lib/jinbankuai/buyer-submission-drafts"

const user = { open_id: "buyer", name: "买手", allowed_actions: ["buyer-submissions:edit"] }
const sha256 = "a".repeat(64)
const url = `/api/jinbankuai/buyer-assets/${sha256}`

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }))
vi.mock("@/components/jinbankuai/auth-session", () => ({
  useAuthSession: () => ({ state: { status: "authenticated", user }, recheck: async () => user }),
}))
vi.mock("@/components/jinbankuai/activity-log", () => ({ ActivityLogButton: () => null }))
vi.mock("@/components/jinbankuai/supplier-picker", () => ({ SupplierPicker: () => null }))
vi.mock("@/lib/jinbankuai/api", () => ({
  uploadBuyerSubmissionImage: async () => ({ sha256, url }),
  createBuyerSubmissionDraft: async () => ({ draft_uuid: "server-id", revision: 1 }),
  submitBuyerSubmission: async () => ({ state: "submitted", source_record_uuid: "source-id" }),
}))
vi.mock("@/lib/jinbankuai/buyer-submission-drafts", async (original) => {
  const lib = await original<typeof import("@/lib/jinbankuai/buyer-submission-drafts")>()
  const draft = () => ({
    id: "local", name: "红色女鞋", buyer: user, text: "", revision: 1, image_count: 1,
    images: [{ id: "shoe", name: "shoe.jpg", blob: new Blob(["shoe"]), size: 4, type: "image/jpeg" }],
    created_at: "", updated_at: "",
  })
  return {
    ...lib,
    listUnassignedBuyerDrafts: async () => [],
    listBuyerSubmissionDrafts: async () => [draft()],
    getBuyerSubmissionDraft: async () => draft(),
    saveBuyerSubmissionDraft: async (_: string, value: BuyerSubmissionDraft) => ({
      ...value, revision: value.revision + 1,
    }),
  }
})

afterEach(() => {
  cleanup()
  user.allowed_actions = ["buyer-submissions:edit"]
  vi.unstubAllGlobals()
})

test("default readers can view the drafts list without editing, submitting or deleting", async () => {
  user.allowed_actions = []
  render(<BuyerSubmissionWorkspace scope="test" environment="测试" />)
  expect(await screen.findByText("红色女鞋")).toBeInTheDocument()
  for (const name of ["新建草稿", "删除草稿 红色女鞋", "保存本机草稿", "提交待选款"]) {
    expect(screen.getByRole("button", { name })).toBeDisabled()
  }
})

test("uses local drafts until submission, then requests the protected thumbnail and original", async () => {
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:local"
    static revokeObjectURL = () => {}
  })
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
  HTMLDialogElement.prototype.close ??= function () { this.open = false }
  render(<BuyerSubmissionWorkspace scope="test" environment="测试" />)
  fireEvent.click(await screen.findByText("红色女鞋"))
  expect(await screen.findByAltText("shoe.jpg")).toHaveAttribute("src", "blob:local")
  fireEvent.click(screen.getByRole("button", { name: "提交待选款" }))
  await screen.findByText("已提交待选款")
  expect(screen.getByAltText("shoe.jpg")).toHaveAttribute("src", `${url}?thumbnail=true`)
  fireEvent.click(screen.getByRole("button", { name: "放大图片 shoe.jpg" }))
  const dialog = screen.getByRole("dialog", { name: "shoe.jpg" })
  expect(within(dialog).getByRole("img")).toHaveAttribute("src", url)
  fireEvent.click(screen.getByRole("button", { name: "关闭图片预览" }))
  fireEvent.error(screen.getByAltText("shoe.jpg"))
  expect(await screen.findByAltText("shoe.jpg")).toHaveAttribute("src", "blob:local")
})

test("only uses submitted, environment-specific, same-origin buyer image addresses", () => {
  const record = {
    state: "submitted" as const, server_id: "id", request_id: "request",
    asset_urls: [url, "https://example.invalid/photo", `${url}?Signature=private`],
  }
  expect(submittedBuyerAssetUrl(record, 0)).toBe(url)
  expect(submittedBuyerAssetUrl(record, 1)).toBeNull()
  expect(submittedBuyerAssetUrl(record, 2)).toBeNull()
  expect(submittedBuyerAssetUrl({ ...record, legacy: true }, 0)).toBeNull()
  expect(submittedBuyerAssetUrl({ ...record, state: "pending" }, 0)).toBeNull()
})
